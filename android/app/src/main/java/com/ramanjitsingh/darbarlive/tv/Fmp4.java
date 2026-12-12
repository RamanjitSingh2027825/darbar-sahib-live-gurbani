package com.ramanjitsingh.darbarlive.tv;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Minimal fragmented-MP4 writer: one H.264 video track (id 1, 90 kHz) and one
 * AAC-LC audio track (id 2). Produces an init segment (ftyp + moov) and then
 * moof + mdat fragments, which a TV plays as one endless progressive MP4.
 */
final class Fmp4 {
    static final int VTS = 90000;

    static final class Sample { final byte[] data; final long time; final boolean key;
        Sample(byte[] d, long t, boolean k) { data = d; time = t; key = k; } }

    // ------------------------------------------------------------------ init
    static byte[] init(byte[] sps, byte[] pps, int w, int h, int rate, int ch, byte[] asc) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        write(o, box("ftyp", cat(str("isom"), u32(0x200), str("isom"), str("iso6"), str("avc1"), str("mp41"))));
        byte[] mvhd = full("mvhd", 0, 0, cat(u32(0), u32(0), u32(1000), u32(0), u32(0x00010000), u16(0x0100), new byte[10],
                matrix(), new byte[24], u32(3)));
        byte[] mvex = box("mvex", cat(trex(1), trex(2)));
        write(o, box("moov", cat(mvhd, videoTrak(sps, pps, w, h), audioTrak(rate, ch, asc), mvex)));
        return o.toByteArray();
    }

    private static byte[] trex(int id) { return full("trex", 0, 0, cat(u32(id), u32(1), u32(0), u32(0), u32(0))); }

    private static byte[] videoTrak(byte[] sps, byte[] pps, int w, int h) {
        byte[] tkhd = full("tkhd", 0, 3, cat(u32(0), u32(0), u32(1), u32(0), u32(0), new byte[8], u16(0), u16(0), u16(0), u16(0),
                matrix(), u32(w << 16), u32(h << 16)));
        byte[] avcC = box("avcC", cat(new byte[] { 1, sps[1], sps[2], sps[3], (byte) 0xFF, (byte) 0xE1 }, u16(sps.length), sps,
                new byte[] { 1 }, u16(pps.length), pps));
        byte[] avc1 = box("avc1", cat(new byte[6], u16(1), new byte[16], u16(w), u16(h), u32(0x00480000), u32(0x00480000),
                u32(0), u16(1), new byte[32], u16(0x18), u16(0xFFFF), avcC));
        byte[] stbl = stbl(avc1);
        byte[] minf = box("minf", cat(full("vmhd", 0, 1, new byte[8]), dinf(), stbl));
        byte[] mdia = box("mdia", cat(mdhd(VTS), hdlr("vide", "Video"), minf));
        return box("trak", cat(tkhd, mdia));
    }

    private static byte[] audioTrak(int rate, int ch, byte[] asc) {
        byte[] tkhd = full("tkhd", 0, 3, cat(u32(0), u32(0), u32(2), u32(0), u32(0), new byte[8], u16(0), u16(1), u16(0x0100), u16(0),
                matrix(), u32(0), u32(0)));
        // esds: ES_Descriptor > DecoderConfigDescriptor > DecoderSpecificInfo (AudioSpecificConfig)
        byte[] dsi = cat(new byte[] { 0x05, (byte) asc.length }, asc);
        byte[] dcd = cat(new byte[] { 0x04, (byte) (13 + dsi.length), 0x40, 0x15, 0, 0, 0 }, u32(128000), u32(128000), dsi);
        byte[] sl = { 0x06, 0x01, 0x02 };
        byte[] es = cat(new byte[] { 0x03, (byte) (3 + dcd.length + sl.length), 0, 2, 0 }, dcd, sl);
        byte[] esds = full("esds", 0, 0, es);
        byte[] mp4a = box("mp4a", cat(new byte[6], u16(1), new byte[8], u16(ch), u16(16), u16(0), u16(0), u32(rate << 16), esds));
        byte[] minf = box("minf", cat(full("smhd", 0, 0, new byte[4]), dinf(), stbl(mp4a)));
        byte[] mdia = box("mdia", cat(mdhd(rate), hdlr("soun", "Audio"), minf));
        return box("trak", cat(tkhd, mdia));
    }

    private static byte[] stbl(byte[] entry) {
        return box("stbl", cat(full("stsd", 0, 0, cat(u32(1), entry)), full("stts", 0, 0, u32(0)), full("stsc", 0, 0, u32(0)),
                full("stsz", 0, 0, cat(u32(0), u32(0))), full("stco", 0, 0, u32(0))));
    }

    private static byte[] mdhd(int ts) { return full("mdhd", 0, 0, cat(u32(0), u32(0), u32(ts), u32(0), u16(0x55C4), u16(0))); }
    private static byte[] hdlr(String type, String name) {
        return full("hdlr", 0, 0, cat(u32(0), str(type), new byte[12], name.getBytes(StandardCharsets.US_ASCII), new byte[1]));
    }
    private static byte[] dinf() { return box("dinf", full("dref", 0, 0, cat(u32(1), full("url ", 0, 1, new byte[0])))); }
    private static byte[] matrix() { return cat(u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)); }

    // ------------------------------------------------------------------ fragments
    /**
     * One fragment with both tracks. Times are in each track's timescale; the
     * duration of the last sample of each track is given separately.
     */
    static byte[] fragment(int seq, List<Sample> video, long videoEnd, List<Sample> audio, int audioDur) {
        List<byte[]> trafs = new ArrayList<>();
        // Build with placeholder offsets, measure, then build again with real offsets.
        int moofSize = moof(seq, video, videoEnd, audio, audioDur, 0, 0).length;
        int vBytes = 0; for (Sample s : video) vBytes += s.data.length;
        int aBytes = 0; for (Sample s : audio) aBytes += s.data.length;
        byte[] moof = moof(seq, video, videoEnd, audio, audioDur, moofSize + 8, moofSize + 8 + vBytes);
        ByteArrayOutputStream mdat = new ByteArrayOutputStream(vBytes + aBytes);
        for (Sample s : video) write(mdat, s.data);
        for (Sample s : audio) write(mdat, s.data);
        return cat(moof, box("mdat", mdat.toByteArray()));
    }

    private static byte[] moof(int seq, List<Sample> video, long videoEnd, List<Sample> audio, int audioDur, int vOff, int aOff) {
        byte[] mfhd = full("mfhd", 0, 0, u32(seq));
        List<byte[]> parts = new ArrayList<>();
        parts.add(mfhd);
        if (!video.isEmpty()) parts.add(traf(1, video, videoEnd, vOff, true));
        if (!audio.isEmpty()) parts.add(traf(2, audio, audio.get(audio.size() - 1).time + audioDur, aOff, false));
        return box("moof", cat(parts.toArray(new byte[0][])));
    }

    private static byte[] traf(int track, List<Sample> s, long end, int dataOffset, boolean video) {
        byte[] tfhd = full("tfhd", 0, 0x020000, u32(track));                 // default-base-is-moof
        byte[] tfdt = full("tfdt", 1, 0, u64(s.get(0).time));
        // trun: data offset, duration, size, flags per sample
        ByteArrayOutputStream e = new ByteArrayOutputStream();
        for (int i = 0; i < s.size(); i++) {
            long next = i + 1 < s.size() ? s.get(i + 1).time : end;
            write(e, u32((int) Math.max(1, next - s.get(i).time)));
            write(e, u32(s.get(i).data.length));
            int flags = !video ? 0x02000000 : s.get(i).key ? 0x02000000 : 0x01010000;
            write(e, u32(flags));
        }
        byte[] trun = full("trun", 0, 0x000701, cat(u32(s.size()), u32(dataOffset), e.toByteArray()));
        return box("traf", cat(tfhd, tfdt, trun));
    }

    // ------------------------------------------------------------------ H.264 helpers
    /** Splits Annex-B into NAL units (without start codes). */
    static List<byte[]> nals(byte[] b) {
        List<byte[]> out = new ArrayList<>();
        int i = 0, start = -1;
        while (i + 3 <= b.length) {
            boolean sc3 = b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1;
            if (sc3) {
                if (start >= 0) {
                    int end = i;
                    if (end > start && b[end - 1] == 0) end--;              // 4-byte start code
                    out.add(java.util.Arrays.copyOfRange(b, start, end));
                }
                i += 3; start = i;
            } else i++;
        }
        if (start >= 0 && start < b.length) out.add(java.util.Arrays.copyOfRange(b, start, b.length));
        return out;
    }

    /** Annex-B access unit to length-prefixed (AVCC) picture data, dropping SPS/PPS/AUD. */
    static byte[] avcc(byte[] annexB) {
        ByteArrayOutputStream o = new ByteArrayOutputStream(annexB.length + 16);
        for (byte[] n : nals(annexB)) {
            if (n.length == 0) continue;
            int type = n[0] & 0x1F;
            if (type == 7 || type == 8 || type == 9) continue;
            write(o, u32(n.length));
            write(o, n);
        }
        return o.toByteArray();
    }

    // ------------------------------------------------------------------ bytes
    static byte[] box(String type, byte[] body) { return cat(u32(body.length + 8), str(type), body); }
    static byte[] full(String type, int version, int flags, byte[] body) {
        return box(type, cat(new byte[] { (byte) version, (byte) (flags >> 16), (byte) (flags >> 8), (byte) flags }, body));
    }
    static byte[] str(String s) { return s.getBytes(StandardCharsets.US_ASCII); }
    static byte[] u16(int v) { return new byte[] { (byte) (v >> 8), (byte) v }; }
    static byte[] u32(int v) { return new byte[] { (byte) (v >> 24), (byte) (v >> 16), (byte) (v >> 8), (byte) v }; }
    static byte[] u64(long v) { return cat(u32((int) (v >>> 32)), u32((int) v)); }
    static byte[] cat(byte[]... parts) {
        int n = 0; for (byte[] p : parts) n += p.length;
        byte[] r = new byte[n]; int o = 0;
        for (byte[] p : parts) { System.arraycopy(p, 0, r, o, p.length); o += p.length; }
        return r;
    }
    private static void write(ByteArrayOutputStream o, byte[] b) { o.write(b, 0, b.length); }
}
