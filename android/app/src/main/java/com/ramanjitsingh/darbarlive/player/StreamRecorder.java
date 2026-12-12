package com.ramanjitsingh.darbarlive.player;

import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Records an MP3 stream by saving its bytes straight to disk.
 * No re-encoding and no buffering in memory, so it can run for hours without
 * crashing, and keeps recording with the screen off. Reconnects on network drops.
 *
 * Live streams are recorded as they arrive. For archive files (startFraction >= 0)
 * it starts at the listener's current position using an HTTP Range request and is
 * throttled to real-time speed, so the clip matches what was heard.
 */
final class StreamRecorder {
    private static final String TAG = "DarbarRecorder";

    private final String url;
    private final File file;
    private final double startFraction;   // < 0 for live
    private final double durationSec;     // archive file duration, for the byte rate
    private volatile boolean running = true;
    private volatile long bytes = 0;
    /** "aac" or "mp3", detected from the first bytes (SGPC live streams are ADTS AAC). */
    private volatile String format = "mp3";
    private boolean sniffed = false;
    private Thread thread;
    private HttpURLConnection current;

    StreamRecorder(String url, File file) {
        this(url, file, -1, 0);
    }

    StreamRecorder(String url, File file, double startFraction, double durationSec) {
        this.url = url;
        this.file = file;
        this.startFraction = startFraction;
        this.durationSec = durationSec;
    }

    /** Total size of a remote file, or -1. */
    static long contentLength(String url) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestProperty("Range", "bytes=0-0");
            c.setConnectTimeout(15000);
            c.setReadTimeout(15000);
            String cr = c.getHeaderField("Content-Range"); // bytes 0-0/12345
            if (cr != null && cr.contains("/")) return Long.parseLong(cr.substring(cr.lastIndexOf('/') + 1).trim());
            return c.getContentLengthLong();
        } catch (Exception e) {
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Downloads `seconds` of an archive MP3 starting at `fraction` of the file. */
    static long downloadSegment(String url, File out, double fraction, double durationSec, double seconds) throws Exception {
        long total = contentLength(url);
        if (total <= 0 || durationSec <= 0) throw new IllegalStateException("Unknown file size");
        double rate = total / durationSec;
        long start = (long) (Math.max(0, Math.min(1, fraction)) * total);
        long end = Math.min(total - 1, start + (long) (seconds * rate));
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("Range", "bytes=" + start + "-" + end);
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        long n = 0;
        File parent = out.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(out, false)) {
            byte[] buf = new byte[16 * 1024];
            int r;
            while ((r = in.read(buf)) != -1) { o.write(buf, 0, r); n += r; }
        } finally {
            c.disconnect();
        }
        return n;
    }

    void start() {
        thread = new Thread(this::run, "StreamRecorder");
        thread.start();
    }

    long stop() {
        running = false;
        HttpURLConnection c = current;
        if (c != null) c.disconnect();
        try { if (thread != null) thread.join(3000); } catch (InterruptedException ignored) { }
        return bytes;
    }

    long getBytes() { return bytes; }
    String getFormat() { return format; }

    private void sniff(byte[] b, int n) {
        for (int i = 0; i + 1 < n; i++) {
            if ((b[i] & 0xFF) == 0xFF && ((b[i + 1] & 0xF0) == 0xF0 || (b[i + 1] & 0xE0) == 0xE0)) {
                // ADTS sync word with layer bits 00 => AAC; otherwise MPEG audio (MP3).
                format = ((b[i + 1] & 0x06) == 0 && (b[i + 1] & 0xF0) == 0xF0) ? "aac" : "mp3";
                sniffed = true;
                return;
            }
        }
    }
    File getFile() { return file; }

    private void run() {
        File parent = file.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        boolean archive = startFraction >= 0;
        long startByte = 0;
        double byteRate = 0;
        if (archive) {
            long total = contentLength(url);
            if (total > 0 && durationSec > 0) {
                byteRate = total / durationSec;
                startByte = (long) (Math.min(1, startFraction) * total);
            }
        }
        long t0 = System.currentTimeMillis();
        try (OutputStream out = new FileOutputStream(file, true)) {
            byte[] buf = new byte[16 * 1024];
            while (running) {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    current = c;
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(20000);
                    // No "Icy-MetaData" header, so the server sends pure MP3 frames.
                    c.setRequestProperty("User-Agent", "DarbarSahibLive/1.0 (Android)");
                    if (archive) c.setRequestProperty("Range", "bytes=" + (startByte + bytes) + "-");
                    try (InputStream in = c.getInputStream()) {
                        int n;
                        while (running && (n = in.read(buf)) != -1) {
                            if (!sniffed) sniff(buf, n);
                            out.write(buf, 0, n);
                            bytes += n;
                            // Archive: don't run ahead of real time (keep ~2s headroom).
                            while (running && byteRate > 0 && bytes > ((System.currentTimeMillis() - t0) / 1000.0 + 2) * byteRate) {
                                Thread.sleep(200);
                            }
                        }
                        if (archive && running) { running = false; } // reached end of file
                    } finally {
                        c.disconnect();
                    }
                } catch (Exception e) {
                    if (!running) break;
                    Log.w(TAG, "Recorder connection dropped, retrying", e);
                    try { Thread.sleep(2000); } catch (InterruptedException ie) { break; }
                }
            }
            out.flush();
        } catch (Exception e) {
            Log.e(TAG, "Recorder failed", e);
        }
    }
}
