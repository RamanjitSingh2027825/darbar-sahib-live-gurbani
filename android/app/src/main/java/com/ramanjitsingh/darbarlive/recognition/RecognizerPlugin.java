package com.ramanjitsingh.darbarlive.recognition;

import android.Manifest;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;

/**
 * Audio for shabad recognition.
 *
 *  captureStream   records N seconds of a live/archive stream and decodes it to 16 kHz mono WAV
 *  captureMic      records N seconds from the microphone to 16 kHz mono WAV
 *  recognize       Android's built-in speech recognition (Punjabi) — the light engine.
 *                  From a WAV file on Android 13+, otherwise from the microphone.
 *
 * Whisper engines (on device / server) only need the WAV from capture*.
 */
@CapacitorPlugin(
    name = "Recognizer",
    permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class RecognizerPlugin extends Plugin {
    private static final int RATE = 16000;
    private static final String UA = "DarbarSahibLive/1.0 (Android)";
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean cancelled;
    private SpeechRecognizer recognizer;

    // ------------------------------------------------------------------ capture

    @PluginMethod
    public void captureStream(PluginCall call) {
        String url = call.getString("url");
        int seconds = Math.max(5, Math.min(60, call.getInt("seconds", 15)));
        if (url == null) { call.reject("url is required"); return; }
        cancelled = false;
        new Thread(() -> {
            File raw = new File(getContext().getCacheDir(), "rec_stream.bin");
            File wav = new File(getContext().getCacheDir(), "rec_stream.wav");
            try {
                downloadFor(url, raw, seconds);
                if (cancelled) { call.reject("cancelled"); return; }
                float[] pcm = decodeToMono16k(raw.getAbsolutePath());
                // Shoutcast servers send a burst of buffered audio first: keep the most recent N s.
                int keep = Math.min(pcm.length, seconds * RATE);
                float[] tail = new float[keep];
                System.arraycopy(pcm, pcm.length - keep, tail, 0, keep);
                writeWav(wav, tail);
                call.resolve(result(wav, keep));
            } catch (Exception e) {
                call.reject("Could not capture the stream: " + e.getMessage());
            } finally {
                raw.delete();
            }
        }, "rec-capture").start();
    }

    @PluginMethod
    public void captureMic(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micThenCapture");
            return;
        }
        doCaptureMic(call);
    }

    @PermissionCallback
    private void micThenCapture(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) { call.reject("MIC_DENIED", "MIC_DENIED"); return; }
        doCaptureMic(call);
    }

    private void doCaptureMic(PluginCall call) {
        int seconds = Math.max(3, Math.min(60, call.getInt("seconds", 15)));
        cancelled = false;
        new Thread(() -> {
            AudioRecord rec = null;
            try {
                int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(min, RATE));
                short[] all = new short[seconds * RATE];
                int got = 0;
                rec.startRecording();
                short[] buf = new short[RATE / 10];
                while (got < all.length && !cancelled) {
                    int n = rec.read(buf, 0, Math.min(buf.length, all.length - got));
                    if (n <= 0) break;
                    System.arraycopy(buf, 0, all, got, n);
                    got += n;
                    if (got % RATE < n) notifyListeners("progress", new JSObject().put("seconds", got / RATE));
                }
                float[] pcm = new float[got];
                for (int i = 0; i < got; i++) pcm[i] = all[i] / 32768f;
                File wav = new File(getContext().getCacheDir(), "rec_mic.wav");
                writeWav(wav, pcm);
                call.resolve(result(wav, got));
            } catch (SecurityException e) {
                call.reject("MIC_DENIED", "MIC_DENIED");
            } catch (Exception e) {
                call.reject("Could not record from the microphone: " + e.getMessage());
            } finally {
                if (rec != null) { try { rec.stop(); } catch (Exception ignored) {} rec.release(); }
            }
        }, "rec-mic").start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        main.post(() -> { if (recognizer != null) { recognizer.cancel(); recognizer.destroy(); recognizer = null; } });
        call.resolve();
    }

    private JSObject result(File wav, int samples) {
        JSObject o = new JSObject();
        o.put("path", "file://" + wav.getAbsolutePath());
        o.put("seconds", samples / (double) RATE);
        o.put("sampleRate", RATE);
        return o;
    }

    private void downloadFor(String url, File out, int seconds) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("User-Agent", UA);
        c.setRequestProperty("Icy-MetaData", "0");
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        long end = System.currentTimeMillis() + seconds * 1000L + 1500;
        try (InputStream in = new BufferedInputStream(c.getInputStream()); OutputStream os = new FileOutputStream(out)) {
            byte[] buf = new byte[16384];
            int n;
            long sent = 0;
            while (!cancelled && System.currentTimeMillis() < end && (n = in.read(buf)) > 0) {
                os.write(buf, 0, n);
                long elapsed = seconds * 1000L + 1500 - (end - System.currentTimeMillis());
                long sec = elapsed / 1000;
                if (sec != sent) { sent = sec; notifyListeners("progress", new JSObject().put("seconds", Math.min(seconds, sec))); }
            }
        } finally {
            c.disconnect();
        }
    }

    /** Decodes any audio file Android understands (ADTS AAC, MP3, …) to 16 kHz mono floats. */
    static float[] decodeToMono16k(String path) throws IOException {
        MediaExtractor ex = new MediaExtractor();
        ex.setDataSource(path);
        int track = -1;
        MediaFormat fmt = null;
        for (int i = 0; i < ex.getTrackCount(); i++) {
            MediaFormat f = ex.getTrackFormat(i);
            String mime = f.getString(MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith("audio/")) { track = i; fmt = f; break; }
        }
        if (track < 0) throw new IOException("no audio track");
        ex.selectTrack(track);
        MediaCodec codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
        codec.configure(fmt, null, null, 0);
        codec.start();
        int srcRate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
        int channels = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
        List<float[]> parts = new ArrayList<>();
        int total = 0;
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        boolean inDone = false, outDone = false;
        try {
            while (!outDone) {
                if (!inDone) {
                    int ii = codec.dequeueInputBuffer(10000);
                    if (ii >= 0) {
                        ByteBuffer b = codec.getInputBuffer(ii);
                        int n = ex.readSampleData(b, 0);
                        if (n < 0) { codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true; }
                        else { codec.queueInputBuffer(ii, 0, n, ex.getSampleTime(), 0); ex.advance(); }
                    }
                }
                int oi = codec.dequeueOutputBuffer(info, 10000);
                if (oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    srcRate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    channels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                } else if (oi >= 0) {
                    ByteBuffer ob = codec.getOutputBuffer(oi);
                    if (ob != null && info.size > 0) {
                        ob.position(info.offset).limit(info.offset + info.size);
                        java.nio.ShortBuffer sb = ob.order(ByteOrder.nativeOrder()).asShortBuffer();
                        int frames = sb.remaining() / channels;
                        float[] mono = new float[frames];
                        for (int f = 0; f < frames; f++) {
                            float s = 0;
                            for (int ch = 0; ch < channels; ch++) s += sb.get();
                            mono[f] = s / channels / 32768f;
                        }
                        parts.add(mono);
                        total += frames;
                    }
                    codec.releaseOutputBuffer(oi, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true;
                }
            }
        } finally {
            codec.stop(); codec.release(); ex.release();
        }
        float[] src = new float[total];
        int p = 0;
        for (float[] a : parts) { System.arraycopy(a, 0, src, p, a.length); p += a.length; }
        if (srcRate == RATE) return src;
        int n = (int) ((long) total * RATE / srcRate);
        float[] out = new float[n];
        double step = (double) srcRate / RATE;
        for (int i = 0; i < n; i++) {
            double x = i * step;
            int i0 = (int) x;
            int i1 = Math.min(i0 + 1, total - 1);
            double fr = x - i0;
            out[i] = (float) (src[i0] * (1 - fr) + src[i1] * fr);
        }
        return out;
    }

    static void writeWav(File f, float[] pcm) throws IOException {
        // Normalise quiet recordings so recognisers get a usable level.
        float peak = 0;
        for (float v : pcm) peak = Math.max(peak, Math.abs(v));
        float gain = peak > 0 && peak < 0.5f ? Math.min(4f, 0.9f / peak) : 1f;
        int dataLen = pcm.length * 2;
        ByteBuffer b = ByteBuffer.allocate(44 + dataLen).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + dataLen).put("WAVE".getBytes());
        b.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2)
            .putShort((short) 2).putShort((short) 16);
        b.put("data".getBytes()).putInt(dataLen);
        for (float v : pcm) b.putShort((short) Math.max(-32768, Math.min(32767, Math.round(v * gain * 32767))));
        try (FileOutputStream os = new FileOutputStream(f)) { os.write(b.array()); }
    }

    // --------------------------------------------------------- Android recognition

    @PluginMethod
    public void isRecognitionAvailable(PluginCall call) {
        JSObject o = new JSObject();
        o.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()));
        o.put("onDevice", Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext()));
        o.put("fileInput", Build.VERSION.SDK_INT >= 33);
        call.resolve(o);
    }

    /**
     * Android speech recognition in Punjabi. With `path` (Android 13+) the WAV is fed directly;
     * otherwise listens on the microphone for `seconds`. Resolves with { segments: string[][] },
     * each segment holding up to 5 alternatives, best first.
     */
    @PluginMethod
    public void recognize(PluginCall call) {
        String path = call.getString("path");
        // Android's speech service checks RECORD_AUDIO on the caller even when it
        // reads a recorded file, so ask for it in every mode.
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micThenRecognize");
            return;
        }
        main.post(() -> startRecognition(call));
    }

    /** Ask for the microphone if needed. Resolves {granted}. */
    @PluginMethod
    public void ensureMicrophone(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            JSObject r = new JSObject(); r.put("granted", true); call.resolve(r); return;
        }
        requestPermissionForAlias("microphone", call, "micResult");
    }

    @PermissionCallback
    private void micResult(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", getPermissionState("microphone") == PermissionState.GRANTED);
        call.resolve(r);
    }

    /** Opens this app's page in Android Settings (for a permission blocked for good). */
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.fromParts("package", getContext().getPackageName(), null));
        i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    @PermissionCallback
    private void micThenRecognize(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) { call.reject("MIC_DENIED", "MIC_DENIED"); return; }
        main.post(() -> startRecognition(call));
    }

    private void startRecognition(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("Speech recognition is not available on this phone (install or enable the Google app)");
            return;
        }
        String path = call.getString("path");
        String lang = call.getString("language", "pa-IN");
        int seconds = Math.max(5, Math.min(60, call.getInt("seconds", 15)));
        boolean fromFile = path != null && Build.VERSION.SDK_INT >= 33;
        if (path != null && !fromFile) { call.reject("FILE_INPUT_UNSUPPORTED"); return; }
        cancelled = false;
        final int[] attempt = { 0 };
        final int attempts = fromFile ? 3 : 1;

        List<List<String>> segments = new ArrayList<>();
        final List<String>[] partial = new List[] { new ArrayList<>() };
        final long deadline = System.currentTimeMillis() + seconds * 1000L;
        final boolean[] done = { false };

        Runnable finish = () -> {
            if (done[0]) return;
            done[0] = true;
            if (recognizer != null) { recognizer.destroy(); recognizer = null; }
            if (segments.isEmpty() && !partial[0].isEmpty()) segments.add(partial[0]);
            JSArray arr = new JSArray();
            for (List<String> s : segments) { JSArray a = new JSArray(); for (String t : s) a.put(t); arr.put(a); }
            call.resolve(new JSObject().put("segments", arr));
        };

        final ParcelFileDescriptor[][] pipeHolder = new ParcelFileDescriptor[1][];

        // Android ends a session at the first pause, so we keep restarting it until the
        // listening time is used up and collect every segment.
        final Runnable[] startOne = new Runnable[1];
        startOne[0] = () -> {
            if (cancelled || done[0]) { finish.run(); return; }
            if (recognizer != null) recognizer.destroy();
            // Recorded audio: Google's online service rejects it (as ERROR_NETWORK), so try
            // the on-device engine first, then the Google app, then the phone's default.
            recognizer = fromFile ? createRecognizerFor(attempt[0]) : createRecognizer();
            if (recognizer == null) { attempt[0]++; if (attempt[0] < attempts) { main.post(startOne[0]); } else { done[0] = true; call.reject("FILE_INPUT_UNSUPPORTED"); } return; }
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 4000);
            i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 4000);
            if (fromFile) {
                try {
                    ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
                    pipeHolder[0] = pipe;
                    i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0]);
                    i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1);
                    i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT);
                    i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE);
                    i.putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE);
                } catch (IOException e) { call.reject("pipe: " + e.getMessage()); done[0] = true; return; }
            }
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {
                    if (fromFile) feedPipe(path.replace("file://", ""), pipeHolder[0][1]);
                }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onError(int error) {
                    if (done[0]) return;
                    if (!partial[0].isEmpty()) { segments.add(partial[0]); partial[0] = new ArrayList<>(); }
                    boolean timeLeft = System.currentTimeMillis() < deadline - 1500;
                    boolean retryable = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                    if (!fromFile && timeLeft && retryable) { main.postDelayed(startOne[0], 150); return; }
                    if (fromFile && segments.isEmpty() && !retryable && error != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS
                            && attempt[0] + 1 < attempts && !cancelled) {
                        attempt[0]++;
                        main.postDelayed(startOne[0], 150);
                        return;
                    }
                    if (segments.isEmpty() && !retryable) {
                        done[0] = true;
                        // Every engine refused the recording: let the app fall back to the microphone.
                        if (fromFile && error != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                            if (recognizer != null) { recognizer.destroy(); recognizer = null; }
                            call.reject("FILE_INPUT_UNSUPPORTED", String.valueOf(error));
                            return;
                        }
                        if (recognizer != null) { recognizer.destroy(); recognizer = null; }
                        call.reject(errorText(error), String.valueOf(error));
                        return;
                    }
                    finish.run();
                }
                @Override public void onResults(Bundle results) {
                    addResults(results, segments);
                    partial[0] = new ArrayList<>();
                    if (!fromFile && System.currentTimeMillis() < deadline - 1500) main.postDelayed(startOne[0], 100);
                    else finish.run();
                }
                @Override public void onSegmentResults(Bundle results) { addResults(results, segments); }
                @Override public void onEndOfSegmentedSession() { finish.run(); }
                @Override public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> r = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (r != null && !r.isEmpty() && !r.get(0).trim().isEmpty()) {
                        partial[0] = new ArrayList<>(r);
                        notifyListeners("partial", new JSObject().put("text", r.get(0)));
                    }
                }
                @Override public void onEvent(int eventType, Bundle params) {}
            });
            recognizer.startListening(i);
        };
        startOne[0].run();
        // Hard stop for microphone mode once the listening time is over.
        main.postDelayed(() -> {
            if (!done[0] && !fromFile && recognizer != null) recognizer.stopListening();
        }, seconds * 1000L);
        main.postDelayed(() -> { if (!done[0]) finish.run(); }, seconds * 1000L + (fromFile ? 30000 : 8000));
    }

    /** The Google app's recogniser supports Punjabi on most phones; prefer it when present. */
    private static final ComponentName GOOGLE_RECOGNIZER = new ComponentName(
        "com.google.android.googlequicksearchbox", "com.google.android.voicesearch.serviceapi.GoogleRecognitionService");

    private SpeechRecognizer createRecognizer() {
        try {
            getContext().getPackageManager().getServiceInfo(GOOGLE_RECOGNIZER, 0);
            return SpeechRecognizer.createSpeechRecognizer(getContext(), GOOGLE_RECOGNIZER);
        } catch (PackageManager.NameNotFoundException e) {
            return SpeechRecognizer.createSpeechRecognizer(getContext());
        }
    }

    /** 0 = on-device engine, 1 = Google app, 2 = phone default. Null when not available. */
    private SpeechRecognizer createRecognizerFor(int n) {
        if (n == 0) {
            if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext()))
                return SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            return null;
        }
        if (n == 1) {
            try {
                getContext().getPackageManager().getServiceInfo(GOOGLE_RECOGNIZER, 0);
                return SpeechRecognizer.createSpeechRecognizer(getContext(), GOOGLE_RECOGNIZER);
            } catch (PackageManager.NameNotFoundException e) { return null; }
        }
        return SpeechRecognizer.createSpeechRecognizer(getContext());
    }

    private static void addResults(Bundle b, List<List<String>> segments) {
        ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (r != null && !r.isEmpty() && !r.get(0).trim().isEmpty()) segments.add(new ArrayList<>(r));
    }

    private void feedPipe(String wavPath, ParcelFileDescriptor write) {
        new Thread(() -> {
            try (RandomAccessFile f = new RandomAccessFile(wavPath, "r");
                 OutputStream os = new ParcelFileDescriptor.AutoCloseOutputStream(write)) {
                f.seek(44);
                byte[] buf = new byte[RATE]; // 0.5 s
                int n;
                while (!cancelled && (n = f.read(buf)) > 0) os.write(buf, 0, n);
            } catch (IOException ignored) {
            }
        }, "rec-feed").start();
    }

    private static String errorText(int e) {
        switch (e) {
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "Google speech could not be reached. Check that the Google app is installed, updated and signed in, or choose Whisper (B or C) in Settings.";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "MIC_DENIED";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED:
            case SpeechRecognizer.ERROR_SERVER:
            case SpeechRecognizer.ERROR_CLIENT:
                return "Punjabi speech recognition is not available on this phone. Install or update the Google app, or choose Whisper (B or C) in Settings.";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "Speech recognition is busy, try again";
            case SpeechRecognizer.ERROR_AUDIO: return "Could not read the audio";
            default: return "Speech recognition failed (" + e + ")";
        }
    }
}
