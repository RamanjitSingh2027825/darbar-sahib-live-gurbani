package com.ramanjitsingh.darbarlive.tv;

import android.graphics.Canvas;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaDataSource;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.util.Log;
import android.view.Surface;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Free "verses on Chromecast": the phone turns the Gurbani stage plus the live
 * kirtan into a small HLS video stream and serves it on the local Wi-Fi.
 * Google's Default Media Receiver plays it like any live video, so no paid
 * custom receiver is needed. Verse changes are just new frames: the audio on
 * the TV is never reloaded.
 *
 * Starts when the live stream is cast, stops by itself once the TV stops
 * asking for segments.
 */
public final class TvStream {
    private static final String TAG = "TvStream";
    private static final int FPS = 15, SEG_US = 2_000_000, KEEP = 10, LIST = 6;
    private static final int RATE = 44100, CH = 2;
    private static final long PTS_OFFSET_90K = 90000L * 2;

    private static TvStream instance;
    private static final TvFrameRenderer renderer = new TvFrameRenderer();
    /** Turned off from the app's settings; on by default. */
    public static volatile boolean enabled = true;

    public static synchronized TvStream get() {
        if (instance == null) instance = new TvStream();
        return instance;
    }

    /** Latest line from the app (same payload as the HDMI screen). */
    public static void setPayload(JSONObject d) { renderer.setPayload(d); }

    // ---- state ----
    private volatile boolean running;
    private volatile int gen;
    private boolean alive(int g) { return running && gen == g; }
    private String source;
    private String url;
    private long t0Us;
    private volatile long lastRequest;
    private ServerSocket server;
    private MediaCodec venc, aenc;
    private Surface vsurf;
    private final TsMuxer mux = new TsMuxer();
    private ByteArrayOutputStream seg;
    private long segStartUs = -1, segSeq = 0;
    private final ArrayDeque<Segment> segments = new ArrayDeque<>();
    private byte[] avcConfig;
    private final BlockingQueue<short[]> pcm = new ArrayBlockingQueue<>(64);

    private static final class Segment {
        final long seq; final byte[] data; final double dur;
        Segment(long seq, byte[] data, double dur) { this.seq = seq; this.data = data; this.dur = dur; }
    }

    /** Starts (or keeps) the stream for this kirtan URL. Returns the playlist URL, or null. */
    public synchronized String start(String sourceUrl) {
        if (running && sourceUrl.equals(source)) return url;
        stop();
        String ip = wifiAddress();
        if (ip == null) { Log.w(TAG, "no Wi-Fi address"); return null; }
        try {
            server = null;
            for (int port = 8765; port < 8775 && server == null; port++) {
                try { server = new ServerSocket(port); } catch (IOException ignored) {}
            }
            if (server == null) return null;
            source = sourceUrl;
            url = "http://" + ip + ":" + server.getLocalPort() + "/live.m3u8";
            running = true;
            final int g = ++gen;
            lastRequest = System.currentTimeMillis() + 60_000;   // grace period while the TV connects
            t0Us = System.nanoTime() / 1000;
            startVideo(g);
            startAudio(g);
            final ServerSocket ss = server;
            thread("tv-http", () -> serve(ss, g));
            thread("tv-watchdog", () -> watchdog(g));
            Log.i(TAG, "serving " + url + " from " + sourceUrl);
            return url;
        } catch (Exception e) {
            Log.w(TAG, "start failed", e);
            stop();
            return null;
        }
    }

    public synchronized void stop() {
        if (!running && server == null) return;
        running = false;
        gen++;
        try { if (server != null) server.close(); } catch (IOException ignored) {}
        server = null;
        pcm.clear();
        synchronized (mux) { segments.clear(); seg = null; segStartUs = -1; }
        // Codecs are released by their own threads when they see running == false.
        source = null;
        Log.i(TAG, "stopped");
    }

    public synchronized boolean isServing(String u) { return running && u != null && u.equals(url); }

    // ------------------------------------------------------------------ video
    private void startVideo(final int g) throws IOException {
        MediaFormat f = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, TvFrameRenderer.W, TvFrameRenderer.H);
        f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        f.setInteger(MediaFormat.KEY_BIT_RATE, 1_200_000);
        f.setInteger(MediaFormat.KEY_FRAME_RATE, FPS);
        f.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
        venc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        venc.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        vsurf = venc.createInputSurface();
        venc.start();
        final MediaCodec enc = venc;
        final Surface surf = vsurf;
        thread("tv-draw", () -> {
            long frame = 0;
            while (alive(g)) {
                try {
                    if (frame % FPS == 0) {   // a keyframe every second keeps segments ~2 s
                        android.os.Bundle p = new android.os.Bundle();
                        p.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
                        try { enc.setParameters(p); } catch (Exception ignored) {}
                    }
                    Canvas c = surf.lockHardwareCanvas();
                    renderer.draw(c);
                    surf.unlockCanvasAndPost(c);
                } catch (Exception e) { Log.w(TAG, "draw", e); }
                frame++;
                long due = t0Us + frame * 1_000_000L / FPS;
                long wait = (due - System.nanoTime() / 1000) / 1000;
                if (wait > 0) sleep(wait);
            }
            try { enc.signalEndOfInputStream(); } catch (Exception ignored) {}
        });
        thread("tv-venc", () -> {
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            while (alive(g)) {
                int i;
                try { i = enc.dequeueOutputBuffer(info, 100_000); } catch (Exception e) { break; }
                if (i < 0) continue;
                ByteBuffer b = enc.getOutputBuffer(i);
                byte[] data = new byte[info.size];
                if (b != null) { b.position(info.offset); b.get(data); }
                boolean config = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                long pts = info.presentationTimeUs - t0Us;
                enc.releaseOutputBuffer(i, false);
                if (config) { avcConfig = data; continue; }
                if (key && avcConfig != null) {
                    byte[] withCfg = new byte[avcConfig.length + data.length];
                    System.arraycopy(avcConfig, 0, withCfg, 0, avcConfig.length);
                    System.arraycopy(data, 0, withCfg, avcConfig.length, data.length);
                    data = withCfg;
                }
                onVideo(data, Math.max(0, pts), key, g);
            }
            release(enc);
            surf.release();
        });
    }

    // ------------------------------------------------------------------ audio
    private void startAudio(final int g) throws IOException {
        MediaFormat f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, CH);
        f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
        f.setInteger(MediaFormat.KEY_BIT_RATE, 128_000);
        f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384);
        aenc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
        aenc.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        aenc.start();
        final MediaCodec enc = aenc;
        final String src = source;

        // 1) Network -> decoder -> PCM queue (44.1 kHz stereo).
        thread("tv-decode", () -> {
            while (alive(g)) {
                try { decodeStream(src, g); } catch (Exception e) { Log.w(TAG, "audio source", e); }
                if (alive(g)) sleep(1500);   // reconnect
            }
        });

        // 2) PCM queue -> AAC encoder, paced to real time; silence fills any gap
        //    so the TV never stalls when the kirtan stream hiccups.
        thread("tv-aenc-in", () -> {
            long samples = 0;
            short[] silence = new short[1024 * CH];
            while (alive(g)) {
                long wallUs = System.nanoTime() / 1000 - t0Us;
                long audioUs = samples * 1_000_000L / RATE;
                if (audioUs > wallUs + 300_000) { sleep(20); continue; }   // stay near real time
                short[] chunk = null;
                try { chunk = pcm.poll(audioUs < wallUs - 400_000 ? 0 : 60, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
                if (chunk == null) {
                    if (audioUs < wallUs - 200_000) chunk = silence; else continue;
                }
                if (!feed(enc, chunk, audioUs, g)) break;
                samples += chunk.length / CH;
            }
        });

        // 3) AAC frames -> TS.
        thread("tv-aenc-out", () -> {
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            long frames = 0;
            while (alive(g)) {
                int i;
                try { i = enc.dequeueOutputBuffer(info, 100_000); } catch (Exception e) { break; }
                if (i < 0) continue;
                boolean config = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                if (!config && info.size > 0) {
                    ByteBuffer b = enc.getOutputBuffer(i);
                    byte[] out = new byte[info.size + 7];
                    System.arraycopy(TsMuxer.adts(info.size, RATE, CH), 0, out, 0, 7);
                    if (b != null) { b.position(info.offset); b.get(out, 7, info.size); }
                    onAudio(out, frames * 1024L * 1_000_000L / RATE, g);
                    frames++;
                }
                enc.releaseOutputBuffer(i, false);
            }
            release(enc);
        });
    }

    private boolean feed(MediaCodec enc, short[] chunk, long ptsUs, int g) {
        try {
            int i;
            do { i = enc.dequeueInputBuffer(50_000); } while (i < 0 && alive(g));
            if (i < 0) return false;
            ByteBuffer b = enc.getInputBuffer(i);
            if (b == null) return false;
            b.clear();
            b.order(java.nio.ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(chunk);
            enc.queueInputBuffer(i, 0, chunk.length * 2, ptsUs, 0);
            return true;
        } catch (Exception e) { return false; }
    }

    /** Compressed audio packets plus their format, from whichever reader suits the stream. */
    private interface Packets {
        MediaFormat format();
        /** Writes one packet into b; returns its size or -1 at the end. */
        int next(ByteBuffer b) throws IOException;
        void close();
    }

    /** Decodes the live stream and pushes 44.1 kHz stereo PCM. Returns when the connection ends. */
    private void decodeStream(String src, int g) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(src).openConnection();
        c.setConnectTimeout(10_000);
        c.setReadTimeout(15_000);
        c.setRequestProperty("Icy-MetaData", "0");
        c.setRequestProperty("User-Agent", "DarbarSahibLive");
        java.io.BufferedInputStream in = new java.io.BufferedInputStream(c.getInputStream(), 65536);
        MediaCodec dec = null;
        Packets src2 = null;
        try {
            // MP3 / ADTS-AAC (what Shoutcast serves): split frames ourselves, no slow sniffing.
            src2 = FrameReader.open(in);
            if (src2 == null) src2 = extractorPackets(in);
            MediaFormat inF = src2.format();
            dec = MediaCodec.createDecoderByType(inF.getString(MediaFormat.KEY_MIME));
            dec.configure(inF, null, null, 0);
            dec.start();
            int inRate = inF.getInteger(MediaFormat.KEY_SAMPLE_RATE), inCh = inF.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean eos = false;
            double resamplePos = 0;
            long inPts = 0;
            while (alive(g)) {
                if (!eos) {
                    int i = dec.dequeueInputBuffer(10_000);
                    if (i >= 0) {
                        ByteBuffer b = dec.getInputBuffer(i);
                        int n = b == null ? -1 : src2.next(b);
                        if (n < 0) { dec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); eos = true; }
                        else { dec.queueInputBuffer(i, 0, n, inPts, 0); inPts += 20_000; }
                    }
                }
                int o = dec.dequeueOutputBuffer(info, 10_000);
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = dec.getOutputFormat();
                    inRate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    inCh = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                } else if (o >= 0) {
                    ByteBuffer b = dec.getOutputBuffer(o);
                    if (b != null && info.size > 0) {
                        b.position(info.offset);
                        short[] in16 = new short[info.size / 2];
                        b.order(java.nio.ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(in16);
                        int frames = in16.length / Math.max(1, inCh);
                        // Linear resample to 44.1 kHz, any channel count to stereo.
                        double step = inRate / (double) RATE;
                        int outFrames = (int) Math.floor((frames - resamplePos) / step);
                        if (outFrames > 0) {
                            short[] out = new short[outFrames * CH];
                            for (int k = 0; k < outFrames; k++) {
                                double x = resamplePos + k * step;
                                int a0 = (int) x; int b0 = Math.min(frames - 1, a0 + 1); double fr = x - a0;
                                for (int ch = 0; ch < CH; ch++) {
                                    int sc = Math.min(ch, inCh - 1);
                                    out[k * CH + ch] = (short) (in16[a0 * inCh + sc] * (1 - fr) + in16[b0 * inCh + sc] * fr);
                                }
                            }
                            resamplePos = resamplePos + outFrames * step - frames;
                            while (alive(g) && !pcm.offer(out)) sleep(20);
                        } else resamplePos -= frames;
                    }
                    dec.releaseOutputBuffer(o, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                }
            }
        } finally {
            release(dec);
            if (src2 != null) src2.close();
            try { in.close(); } catch (IOException ignored) {}
            c.disconnect();
        }
    }

    /** Any other format: Android's extractor (slower to start, sniffs the stream first). */
    private static Packets extractorPackets(InputStream in) throws IOException {
        final LiveSource ds = new LiveSource(in);
        final MediaExtractor ex = new MediaExtractor();
        ex.setDataSource(ds);
        int track = -1;
        for (int t = 0; t < ex.getTrackCount(); t++) {
            String m = ex.getTrackFormat(t).getString(MediaFormat.KEY_MIME);
            if (m != null && m.startsWith("audio/")) { track = t; break; }
        }
        if (track < 0) { ex.release(); throw new IOException("no audio track"); }
        ex.selectTrack(track);
        final MediaFormat f = ex.getTrackFormat(track);
        return new Packets() {
            public MediaFormat format() { return f; }
            public int next(ByteBuffer b) { int n = ex.readSampleData(b, 0); if (n >= 0) ex.advance(); return n; }
            public void close() { ex.release(); ds.close(); }
        };
    }

    /** Splits an MP3 or ADTS-AAC byte stream into frames. */
    private static final class FrameReader implements Packets {
        private final InputStream in;
        private final boolean aac;
        private final MediaFormat format;
        private final byte[] hdr = new byte[7];

        private FrameReader(InputStream in, int[] f) {
            this.in = in; this.aac = f[3] == 1;
            format = MediaFormat.createAudioFormat(aac ? MediaFormat.MIMETYPE_AUDIO_AAC : MediaFormat.MIMETYPE_AUDIO_MPEG, f[1], f[2]);
            if (aac) {
                // The decoder takes raw AAC plus an AudioSpecificConfig, like MediaExtractor gives it.
                int asc = ((f[4] + 1) << 11) | (f[5] << 7) | (f[6] << 3);
                format.setByteBuffer("csd-0", ByteBuffer.wrap(new byte[] { (byte) (asc >> 8), (byte) asc }));
            }
        }

        /** Looks at the start of the stream; null if it is neither MP3 nor ADTS. */
        static FrameReader open(java.io.BufferedInputStream in) throws IOException {
            in.mark(65536);
            byte[] h = new byte[7];
            for (int skipped = 0; skipped < 16384; skipped++) {
                in.mark(65536);
                if (readFully(in, h, 0, 7) < 7) break;
                int[] f = parse(h);
                if (f != null) {
                    // Confirm with the next frame header before trusting it.
                    byte[] skip = new byte[Math.max(0, f[0] - 7)];
                    byte[] h2 = new byte[7];
                    if (readFully(in, skip, 0, skip.length) == skip.length && readFully(in, h2, 0, 7) == 7) {
                        int[] f2 = parse(h2);
                        if (f2 != null && f2[3] == f[3]) { in.reset(); return new FrameReader(in, f); }
                    }
                }
                in.reset();
                if (in.read() < 0) break;
            }
            in.reset();
            return null;
        }

        /** {frameLength, sampleRate, channels, isAac} or null. */
        static int[] parse(byte[] h) {
            int b0 = h[0] & 0xFF, b1 = h[1] & 0xFF, b2 = h[2] & 0xFF, b3 = h[3] & 0xFF;
            if (b0 != 0xFF || (b1 & 0xE0) != 0xE0) return null;
            int layer = (b1 >> 1) & 3;
            if (layer == 0 && (b1 & 0xF0) == 0xF0) {                         // ADTS
                int[] rates = { 96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350 };
                int sf = (b2 >> 2) & 0xF;
                if (sf >= rates.length) return null;
                int ch = ((b2 & 1) << 2) | (b3 >> 6);
                int len = ((b3 & 3) << 11) | ((h[4] & 0xFF) << 3) | ((h[5] & 0xFF) >> 5);
                int profile = b2 >> 6, headLen = (b1 & 1) == 0 ? 9 : 7;         // CRC adds 2 bytes
                return len < headLen ? null : new int[] { len, rates[sf], Math.max(1, ch), 1, profile, sf, ch, headLen };
            }
            if (layer != 1) return null;                                       // MPEG audio layer III only
            int ver = (b1 >> 3) & 3;                                           // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
            if (ver == 1) return null;
            int bri = (b2 >> 4) & 0xF, sri = (b2 >> 2) & 3, pad = (b2 >> 1) & 1;
            if (bri == 0 || bri == 15 || sri == 3) return null;
            int[] br1 = { 0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320 };
            int[] br2 = { 0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160 };
            int[] sr = { 44100, 48000, 32000 };
            int rate = sr[sri] / (ver == 3 ? 1 : ver == 2 ? 2 : 4);
            int kbps = ver == 3 ? br1[bri] : br2[bri];
            int len = (ver == 3 ? 144000 : 72000) * kbps / rate + pad;
            int ch = ((b3 >> 6) & 3) == 3 ? 1 : 2;
            return new int[] { len, rate, ch, 0, 0, 0, 0, 4 };
        }

        public MediaFormat format() { return format; }

        public int next(ByteBuffer b) throws IOException {
            while (true) {
                if (readFully(in, hdr, 0, 4) < 4) return -1;
                if (aac && readFully(in, hdr, 4, 3) < 3) return -1;
                int[] f = parse(hdr);
                if (f == null || f[3] != (aac ? 1 : 0)) {
                    // Lost sync (e.g. a network glitch): slide forward one byte at a time.
                    int n = aac ? 7 : 4;
                    int i = 1;
                    while (i < n && !((hdr[i] & 0xFF) == 0xFF)) i++;
                    if (i < n) { byte[] rest = java.util.Arrays.copyOfRange(hdr, i, n); pushback = rest; }
                    continue;
                }
                b.clear();
                if (aac) {
                    // Drop the ADTS header (and CRC): the decoder wants the raw frame.
                    byte[] rest = new byte[f[0] - 7];
                    if (readFully(in, rest, 0, rest.length) < rest.length) return -1;
                    int skip = f[7] - 7;
                    b.put(rest, skip, rest.length - skip);
                    return rest.length - skip;
                }
                b.put(hdr, 0, 4);
                byte[] body = new byte[f[0] - 4];
                if (readFully(in, body, 0, body.length) < body.length) return -1;
                b.put(body);
                return f[0];
            }
        }

        private byte[] pushback;

        private int readFully(InputStream s, byte[] d, int off, int len) throws IOException {
            int got = 0;
            if (pushback != null) {
                int n = Math.min(len, pushback.length);
                System.arraycopy(pushback, 0, d, off, n);
                pushback = n < pushback.length ? java.util.Arrays.copyOfRange(pushback, n, pushback.length) : null;
                got = n;
            }
            while (got < len) { int n = s.read(d, off + got, len - got); if (n < 0) break; got += n; }
            return got;
        }

        private static int readFully(java.io.BufferedInputStream s, byte[] d, int off, int len) throws IOException {
            int got = 0;
            while (got < len) { int n = s.read(d, off + got, len - got); if (n < 0) break; got += n; }
            return got;
        }

        public void close() {}
    }

    // ------------------------------------------------------------------ segments
    private void onVideo(byte[] au, long ptsUs, boolean key, int g) {
        synchronized (mux) {
            if (!alive(g)) return;
            if (key && (seg == null || ptsUs - segStartUs >= SEG_US)) {
                if (seg != null) {
                    segments.addLast(new Segment(segSeq++, seg.toByteArray(), (ptsUs - segStartUs) / 1e6));
                    while (segments.size() > KEEP) segments.removeFirst();
                    mux.notifyAll();
                }
                seg = new ByteArrayOutputStream(512 * 1024);
                segStartUs = ptsUs;
                mux.setOutput(seg);
                mux.writeTables();
            }
            if (seg == null) return;
            mux.writeVideo(au, ptsUs * 9 / 100 + PTS_OFFSET_90K, key);
        }
    }

    private void onAudio(byte[] adts, long ptsUs, int g) {
        synchronized (mux) {
            if (!alive(g) || seg == null) return;
            mux.writeAudio(adts, ptsUs * 9 / 100 + PTS_OFFSET_90K);
        }
    }

    private String playlist() {
        synchronized (mux) {
            long until = System.currentTimeMillis() + 20_000;
            // Hold the first request until there is enough to start smoothly.
            while (running && segments.size() < 3 && System.currentTimeMillis() < until) {
                try { mux.wait(500); } catch (InterruptedException ignored) {}
            }
            double max = 2;
            for (Segment g : segments) max = Math.max(max, g.dur);
            StringBuilder s = new StringBuilder("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:" + (int) Math.ceil(max) + "\n");
            int skip = Math.max(0, segments.size() - LIST);
            int n = 0;
            for (Segment g : segments) {
                if (n++ < skip) continue;
                if (s.indexOf("#EXT-X-MEDIA-SEQUENCE") < 0) s.append("#EXT-X-MEDIA-SEQUENCE:").append(g.seq).append('\n');
                s.append(String.format(Locale.US, "#EXTINF:%.3f,\nseg%d.ts\n", g.dur, g.seq));
            }
            return s.toString();
        }
    }

    private byte[] segment(long seq) {
        synchronized (mux) { for (Segment g : segments) if (g.seq == seq) return g.data; }
        return null;
    }

    // ------------------------------------------------------------------ http
    private void serve(ServerSocket ss, int g) {
        while (alive(g) && ss != null && !ss.isClosed()) {
            try {
                Socket s = ss.accept();
                thread("tv-req", () -> handle(s));
            } catch (IOException e) { break; }
        }
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(10_000);
            InputStream in = sock.getInputStream();
            String req = readLine(in);
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) { /* skip headers */ }
            if (req == null) return;
            String[] parts = req.split(" ");
            String method = parts[0], path = parts.length > 1 ? parts[1] : "/";
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            lastRequest = System.currentTimeMillis();
            OutputStream out = sock.getOutputStream();
            if ("OPTIONS".equals(method)) { respond(out, 204, "text/plain", new byte[0]); return; }
            if (path.endsWith(".m3u8")) {
                respond(out, 200, "application/vnd.apple.mpegurl", playlist().getBytes(StandardCharsets.UTF_8));
            } else if (path.startsWith("/seg") && path.endsWith(".ts")) {
                byte[] d = null;
                try { d = segment(Long.parseLong(path.substring(4, path.length() - 3))); } catch (NumberFormatException ignored) {}
                if (d == null) respond(out, 404, "text/plain", "gone".getBytes(StandardCharsets.UTF_8));
                else respond(out, 200, "video/mp2t", d);
            } else respond(out, 404, "text/plain", "not found".getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
        }
    }

    private static void respond(OutputStream out, int code, String type, byte[] body) throws IOException {
        String status = code == 200 ? "OK" : code == 204 ? "No Content" : "Not Found";
        String h = "HTTP/1.1 " + code + " " + status + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-cache\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Access-Control-Allow-Headers: *\r\n"
                + "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
                + "Connection: close\r\n\r\n";
        out.write(h.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private static String readLine(InputStream in) throws IOException {
        StringBuilder b = new StringBuilder();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') b.append((char) c);
            if (b.length() > 4096) break;
        }
        return c == -1 && b.length() == 0 ? null : b.toString();
    }

    private void watchdog(int g) {
        while (alive(g)) {
            sleep(5000);
            if (alive(g) && System.currentTimeMillis() - lastRequest > 45_000) {
                Log.i(TAG, "TV stopped asking; stopping");
                synchronized (this) { if (gen == g) stop(); }
            }
        }
    }

    // ------------------------------------------------------------------ helpers
    static String wifiAddress() {
        try {
            String fallback = null;
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                    String n = ni.getName();
                    if (n.startsWith("wlan") || n.startsWith("eth") || n.startsWith("ap") || n.startsWith("swlan")) return a.getHostAddress();
                    if (fallback == null) fallback = a.getHostAddress();
                }
            }
            return fallback;
        } catch (Exception e) { return null; }
    }

    private static void release(MediaCodec c) {
        if (c == null) return;
        try { c.stop(); } catch (Exception ignored) {}
        try { c.release(); } catch (Exception ignored) {}
    }

    private static void sleep(long ms) { try { Thread.sleep(ms); } catch (InterruptedException ignored) {} }

    private static void thread(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        t.start();
    }

    /** Feeds an endless network stream to MediaExtractor, keeping a sliding window. */
    private static final class LiveSource extends MediaDataSource {
        private final InputStream in;
        private byte[] buf = new byte[1 << 20];
        private long base = 0;      // stream offset of buf[0]
        private int len = 0;
        private boolean eof;

        LiveSource(InputStream in) { this.in = in; }

        @Override public synchronized int readAt(long position, byte[] dst, int off, int size) throws IOException {
            if (position < base) position = base;             // asked for data already dropped
            // Extractors treat a short read as the end, so wait for the whole request.
            while (!eof && position + size > base + len) {
                if (len == buf.length) {
                    int drop = (int) Math.max(0, Math.min(len, position - base - 65536));
                    if (drop == 0) buf = java.util.Arrays.copyOf(buf, buf.length * 2);
                    else { System.arraycopy(buf, drop, buf, 0, len - drop); len -= drop; base += drop; }
                }
                int n = in.read(buf, len, buf.length - len);
                if (n < 0) { eof = true; break; }
                len += n;
            }
            long avail = base + len - position;
            if (avail <= 0) return -1;
            int n = (int) Math.min(size, avail);
            System.arraycopy(buf, (int) (position - base), dst, off, n);
            return n;
        }

        @Override public long getSize() { return -1; }
        @Override public void close() { try { in.close(); } catch (IOException ignored) {} }
    }
}
