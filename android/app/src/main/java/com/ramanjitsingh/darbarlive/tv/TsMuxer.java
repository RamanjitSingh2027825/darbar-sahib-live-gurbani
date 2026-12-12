package com.ramanjitsingh.darbarlive.tv;

import java.io.ByteArrayOutputStream;

/**
 * Minimal MPEG-TS writer for one H.264 video and one AAC (ADTS) audio stream:
 * enough for HLS on a Chromecast. Not thread-safe: callers synchronise.
 */
final class TsMuxer {
    static final int PID_PMT = 0x1000, PID_VIDEO = 0x100, PID_AUDIO = 0x101;
    private static final int PKT = 188;
    private final int[] cc = new int[0x2000];
    private ByteArrayOutputStream out;

    void setOutput(ByteArrayOutputStream o) { out = o; }

    /** PAT + PMT; written at the start of every segment so each one decodes alone. */
    void writeTables() {
        byte[] pat = { 0x00, 0x00, (byte) 0xB0, 0x0D, 0x00, 0x01, (byte) 0xC1, 0x00, 0x00,
                0x00, 0x01, (byte) (0xE0 | (PID_PMT >> 8)), (byte) PID_PMT };
        writeSection(0, pat);
        byte[] pmt = { 0x02, (byte) 0xB0, 0x17, 0x00, 0x01, (byte) 0xC1, 0x00, 0x00,
                (byte) (0xE0 | (PID_VIDEO >> 8)), (byte) PID_VIDEO, (byte) 0xF0, 0x00,
                0x1B, (byte) (0xE0 | (PID_VIDEO >> 8)), (byte) PID_VIDEO, (byte) 0xF0, 0x00,
                0x0F, (byte) (0xE0 | (PID_AUDIO >> 8)), (byte) PID_AUDIO, (byte) 0xF0, 0x00 };
        writeSection(PID_PMT, pmt);
    }

    private void writeSection(int pid, byte[] body) {
        byte[] p = new byte[PKT];
        java.util.Arrays.fill(p, (byte) 0xFF);
        p[0] = 0x47;
        p[1] = (byte) (0x40 | (pid >> 8));
        p[2] = (byte) pid;
        p[3] = (byte) (0x10 | next(pid));
        p[4] = 0; // pointer field
        System.arraycopy(body, 0, p, 5, body.length);
        int crc = crc32(body, 0, body.length);
        int o = 5 + body.length;
        p[o] = (byte) (crc >>> 24); p[o + 1] = (byte) (crc >>> 16); p[o + 2] = (byte) (crc >>> 8); p[o + 3] = (byte) crc;
        out.write(p, 0, PKT);
    }

    /** One video access unit (Annex-B), pts in 90 kHz ticks. */
    void writeVideo(byte[] au, long pts90, boolean key) {
        byte[] aud = { 0, 0, 0, 1, 0x09, (byte) 0xF0 };
        byte[] es = new byte[aud.length + au.length];
        System.arraycopy(aud, 0, es, 0, aud.length);
        System.arraycopy(au, 0, es, aud.length, au.length);
        writePes(PID_VIDEO, 0xE0, es, pts90, true, key);
    }

    /** AAC frames already wrapped in ADTS headers. */
    void writeAudio(byte[] adts, long pts90) { writePes(PID_AUDIO, 0xC0, adts, pts90, false, false); }

    private void writePes(int pid, int streamId, byte[] es, long pts, boolean pcr, boolean key) {
        int pesLen = es.length + 8;
        byte[] hdr = {
                0, 0, 1, (byte) streamId,
                (byte) (streamId == 0xE0 || pesLen > 0xFFFF ? 0 : pesLen >> 8),
                (byte) (streamId == 0xE0 || pesLen > 0xFFFF ? 0 : pesLen),
                (byte) 0x80, (byte) 0x80, 5,
                (byte) (0x21 | ((pts >> 29) & 0x0E)), (byte) (pts >> 22),
                (byte) (0x01 | ((pts >> 14) & 0xFE)), (byte) (pts >> 7),
                (byte) (0x01 | ((pts << 1) & 0xFE)) };
        byte[] data = new byte[hdr.length + es.length];
        System.arraycopy(hdr, 0, data, 0, hdr.length);
        System.arraycopy(es, 0, data, hdr.length, es.length);

        int pos = 0;
        boolean first = true;
        while (pos < data.length) {
            byte[] p = new byte[PKT];
            p[0] = 0x47;
            p[1] = (byte) ((first ? 0x40 : 0) | (pid >> 8));
            p[2] = (byte) pid;
            int remaining = data.length - pos;
            int o = 4;
            boolean withPcr = first && pcr;
            int afMin = withPcr ? 8 : (first && key ? 2 : 0);
            int space = PKT - 4 - afMin;
            if (afMin > 0 || remaining < PKT - 4) {
                int payload = Math.min(remaining, space);
                int afLen = PKT - 4 - payload - 1;          // adaptation_field_length
                if (afLen < 0) { payload--; afLen = 0; }
                p[3] = (byte) (0x30 | next(pid));
                p[o++] = (byte) afLen;
                if (afLen > 0) {
                    int flags = (first && key ? 0x40 : 0) | (withPcr ? 0x10 : 0);
                    p[o++] = (byte) flags;
                    int used = 1;
                    if (withPcr) {
                        long base = pts - 63000 > 0 ? pts - 63000 : 0;   // PCR a little before PTS
                        p[o++] = (byte) (base >> 25); p[o++] = (byte) (base >> 17);
                        p[o++] = (byte) (base >> 9); p[o++] = (byte) (base >> 1);
                        p[o++] = (byte) (((base & 1) << 7) | 0x7E); p[o++] = 0;
                        used += 6;
                    }
                    for (int i = used; i < afLen; i++) p[o++] = (byte) 0xFF;
                }
                System.arraycopy(data, pos, p, o, payload);
                pos += payload;
            } else {
                p[3] = (byte) (0x10 | next(pid));
                System.arraycopy(data, pos, p, o, PKT - 4);
                pos += PKT - 4;
            }
            out.write(p, 0, PKT);
            first = false;
        }
    }

    private int next(int pid) { int c = cc[pid]; cc[pid] = (c + 1) & 0x0F; return c; }

    private static int crc32(byte[] b, int off, int len) {
        int crc = 0xFFFFFFFF;
        for (int i = off; i < off + len; i++) {
            crc ^= (b[i] & 0xFF) << 24;
            for (int k = 0; k < 8; k++) crc = (crc & 0x80000000) != 0 ? (crc << 1) ^ 0x04C11DB7 : crc << 1;
        }
        return crc;
    }

    /** 7-byte ADTS header for one AAC-LC frame. */
    static byte[] adts(int frameLen, int sampleRate, int channels) {
        int[] rates = { 96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350 };
        int fi = 4;
        for (int i = 0; i < rates.length; i++) if (rates[i] == sampleRate) { fi = i; break; }
        int len = frameLen + 7;
        return new byte[] { (byte) 0xFF, (byte) 0xF1, (byte) ((1 << 6) | (fi << 2) | (channels >> 2)),
                (byte) (((channels & 3) << 6) | (len >> 11)), (byte) (len >> 3), (byte) (((len & 7) << 5) | 0x1F), (byte) 0xFC };
    }
}
