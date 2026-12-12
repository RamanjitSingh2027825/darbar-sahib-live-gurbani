/**
 * Shabad recognition: capture audio → transcribe with the engine chosen in Settings →
 * match against Gurbani (services/shabadMatcher.ts).
 *
 *   A  android          Android's built-in Punjabi speech recognition (light, default)
 *   B  whisper-device   Whisper running in the app (downloads a model once)
 *   C  whisper-server   Whisper on a server you run (server/ in this repo)
 *
 * Source: the live kirtan stream (default) or the microphone ("recite to search").
 * Each window is at least 15 s. When a window is not conclusive another one is taken
 * and the evidence is fused, up to `maxWindows`.
 */
import { Capacitor, registerPlugin, PluginListenerHandle } from '@capacitor/core';
import { AppSettings, MIN_LISTEN_SECONDS, RecognitionEngine, getSettings } from './settings';
import { loadCorpus } from './gurbani';
import { MatchResult, ShabadMatcher, createMatcher } from './shabadMatcher';

interface CaptureResult { path: string; seconds: number; sampleRate: number; }
interface RecognizerPlugin {
  captureStream(o: { url: string; seconds: number }): Promise<CaptureResult>;
  captureMic(o: { seconds: number }): Promise<CaptureResult>;
  recognize(o: { path?: string; seconds: number; language?: string }): Promise<{ segments: string[][] }>;
  isRecognitionAvailable(): Promise<{ available: boolean; onDevice: boolean; fileInput: boolean }>;
  cancel(): Promise<void>;
  ensureMicrophone(): Promise<{ granted: boolean }>;
  openAppSettings(): Promise<void>;
  addListener(e: 'progress', cb: (d: { seconds: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'partial', cb: (d: { text: string }) => void): Promise<PluginListenerHandle>;
}
const Native = registerPlugin<RecognizerPlugin>('Recognizer');
const Player = registerPlugin<{ setAudioFocusHandling(o: { enabled: boolean }): Promise<void> }>('NativePlayer');
const isNative = Capacitor.isNativePlatform();

export type Phase = 'loading' | 'listening' | 'transcribing' | 'matching' | 'downloading-model';
export interface Progress { phase: Phase; seconds?: number; total?: number; detail?: string; window?: number; }

export interface IdentifyOptions {
  source: 'live' | 'mic';
  /** Live stream URL (required for source "live"). */
  streamUrl?: string;
  settings?: AppSettings;
  /** Extra windows to take when the first is not conclusive. */
  maxWindows?: number;
  /** Search only inside this shabad (following a shabad already identified). */
  restrictTo?: number;
  matcher?: ShabadMatcher;
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
}

export interface IdentifyResult { match: MatchResult | null; transcripts: string[]; engine: RecognitionEngine; }

/** Shown when the microphone permission is off; the UI adds an "Open settings" button. */
export const MIC_DENIED_MESSAGE = 'Microphone permission is needed to recognise the shabad. Allow it in the app settings.';
export const openAppSettings = () => (isNative ? Native.openAppSettings().catch(() => {}) : Promise.resolve());

export class RecognitionError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

const capture = async (o: IdentifyOptions, seconds: number): Promise<CaptureResult> => {
  if (!isNative) throw new RecognitionError('Recognition from audio needs the Android app');
  const sub = await Native.addListener('progress', (d) => o.onProgress?.({ phase: 'listening', seconds: d.seconds, total: seconds }));
  try {
    if (o.source === 'live') {
      if (!o.streamUrl) throw new RecognitionError('Start the live kirtan first');
      return await Native.captureStream({ url: o.streamUrl, seconds });
    }
    return await Native.captureMic({ seconds });
  } finally {
    sub.remove();
  }
};

const readWav = async (path: string): Promise<{ bytes: ArrayBuffer; pcm: Float32Array }> => {
  const r = await fetch(Capacitor.convertFileSrc(path));
  const bytes = await r.arrayBuffer();
  const view = new DataView(bytes);
  const n = (bytes.byteLength - 44) / 2;
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = view.getInt16(44 + i * 2, true) / 32768;
  return { bytes, pcm };
};

// ---------------------------------------------------------------------------
// Engines
// ---------------------------------------------------------------------------

/** A — Android speech. Returns alternatives (best first), one string per alternative. */
const transcribeAndroid = async (o: IdentifyOptions, seconds: number): Promise<string[]> => {
  if (!isNative) throw new RecognitionError('Android speech recognition needs the Android app');
  const avail = await Native.isRecognitionAvailable();
  if (!avail.available) throw new RecognitionError('Speech recognition is not available on this phone. Install the Google app, or pick another engine in Settings.');
  let segments: string[][];
  const MIC_FALLBACK = 'through the microphone';
  const viaMic = async (detail?: string) => {
    o.onProgress?.({ phase: 'listening', seconds: 0, total: seconds, detail });
    const t0 = Date.now();
    const tick = setInterval(() => o.onProgress?.({ phase: 'listening', seconds: Math.round((Date.now() - t0) / 1000), total: seconds, detail }), 1000);
    // Listening to the speaker: keep the kirtan playing while the recogniser holds the mic.
    const keepPlaying = detail === MIC_FALLBACK;
    if (keepPlaying) await Player.setAudioFocusHandling({ enabled: false }).catch(() => {});
    try { return (await Native.recognize({ seconds, language: 'pa-IN' })).segments; } finally {
      clearInterval(tick);
      if (keepPlaying) Player.setAudioFocusHandling({ enabled: true }).catch(() => {});
    }
  };
  if (o.source === 'mic') {
    segments = await viaMic();
  } else if (!avail.fileInput || fileInputRefused) {
    // This phone's speech engine will not take a recording: let the microphone hear
    // the kirtan from the phone's speaker instead (works online with the Google app).
    segments = await viaMic(MIC_FALLBACK);
  } else {
    const cap = await capture(o, seconds);
    o.onProgress?.({ phase: 'transcribing' });
    try {
      segments = (await Native.recognize({ path: cap.path, seconds: Math.ceil(cap.seconds), language: 'pa-IN' })).segments;
    } catch (e) {
      if ((e as Error)?.message !== 'FILE_INPUT_UNSUPPORTED') throw e;
      fileInputRefused = true;
      segments = await viaMic(MIC_FALLBACK);
    }
  }
  // Join segments into full-window alternatives: alt k = k-th choice of every segment.
  const alts: string[] = [];
  for (let k = 0; k < 5; k++) {
    const parts = segments.map((s) => s[Math.min(k, s.length - 1)]).filter(Boolean);
    if (parts.length) alts.push(parts.join(' '));
  }
  return [...new Set(alts)];
};

/** Set once the phone's engines refuse recorded audio, so later windows go straight to the mic. */
let fileInputRefused = false;

// B — Whisper in the WebView (transformers.js + ONNX Runtime). Loaded only when chosen.
let whisperPipe: { model: string; run: Promise<(audio: Float32Array, opts: object) => Promise<{ text: string } | { text: string }[]>> } | null = null;

const getWhisper = (model: string, onProgress?: (p: Progress) => void) => {
  if (whisperPipe?.model !== model) {
    whisperPipe = {
      model,
      run: (async () => {
        const { pipeline, env } = await import('@huggingface/transformers');
        env.allowLocalModels = false;
        const files = new Map<string, number>();
        const asr = await pipeline('automatic-speech-recognition', model, {
          dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } as never,
          device: 'wasm',
          progress_callback: (p: { status: string; file?: string; progress?: number }) => {
            if (p.status === 'progress' && p.file) {
              files.set(p.file, p.progress ?? 0);
              const avg = [...files.values()].reduce((a, b) => a + b, 0) / files.size;
              onProgress?.({ phase: 'downloading-model', detail: `${Math.round(avg)}%` });
            }
          },
        });
        return asr as unknown as (audio: Float32Array, opts: object) => Promise<{ text: string }>;
      })().catch((e) => { whisperPipe = null; throw e; }),
    };
  }
  return whisperPipe.run;
};

const transcribeWhisperDevice = async (o: IdentifyOptions, s: AppSettings, seconds: number): Promise<string[]> => {
  const asrP = getWhisper(s.whisperDeviceModel, o.onProgress);
  const cap = await capture(o, seconds);
  const { pcm } = await readWav(cap.path);
  o.onProgress?.({ phase: 'loading', detail: 'Preparing Whisper' });
  const asr = await asrP;
  o.onProgress?.({ phase: 'transcribing' });
  const out = await asr(pcm, {
    language: 'punjabi',
    task: 'transcribe',
    chunk_length_s: 30,
    // No prompt and no conditioning on earlier text: on sung kirtan both make Whisper
    // repeat itself (found while testing on the live stream).
    no_repeat_ngram_size: 4,
  });
  const text = Array.isArray(out) ? out.map((x) => x.text).join(' ') : out.text;
  return text?.trim() ? [text] : [];
};

/** C — Whisper on a server. Works with server/app.py, whisper.cpp's server or any OpenAI-compatible endpoint. */
const transcribeWhisperServer = async (o: IdentifyOptions, s: AppSettings, seconds: number): Promise<string[]> => {
  const url = s.whisperServerUrl.trim();
  if (!url) throw new RecognitionError('Add your Whisper server address in Settings first');
  const cap = await capture(o, seconds);
  const { bytes } = await readWav(cap.path);
  o.onProgress?.({ phase: 'transcribing' });
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'audio.wav');
  form.append('language', 'pa');
  form.append('model', s.whisperServerModel || 'whisper-1');
  form.append('response_format', 'json');
  const headers: Record<string, string> = {};
  if (s.whisperServerKey) headers.Authorization = `Bearer ${s.whisperServerKey}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120_000);
  o.signal?.addEventListener('abort', () => ctl.abort());
  try {
    const r = await fetch(url, { method: 'POST', body: form, headers, signal: ctl.signal });
    if (!r.ok) throw new RecognitionError(`Server error ${r.status}`);
    const d = await r.json();
    const text: string = d.text ?? '';
    return text.trim() ? [text] : [];
  } catch (e) {
    if (e instanceof RecognitionError) throw e;
    throw new RecognitionError(ctl.signal.aborted ? 'The server took too long' : 'Could not reach your Whisper server');
  } finally {
    clearTimeout(timer);
  }
};

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

let sharedMatcher: Promise<ShabadMatcher> | null = null;
export const getMatcher = () => {
  if (!sharedMatcher) sharedMatcher = loadCorpus().then(createMatcher).catch((e) => { sharedMatcher = null; throw e; });
  return sharedMatcher;
};

/** Confidence needed before another window is no longer useful. */
const CONCLUSIVE = 0.8;

export const identifyShabad = async (o: IdentifyOptions): Promise<IdentifyResult> => {
  const s = o.settings ?? getSettings();
  const seconds = Math.max(MIN_LISTEN_SECONDS, s.listenSeconds);
  o.onProgress?.({ phase: 'loading', detail: 'Loading Gurbani' });
  const matcherP = o.matcher ? Promise.resolve(o.matcher) : getMatcher();
  // Fresh evidence for a new search; a follower passes its own matcher to keep history.
  const matcher = await matcherP;
  if (!o.matcher) matcher.reset();

  // Android speech needs the microphone permission even for recorded audio,
  // and "Me reciting" always does. Ask now, before any listening starts.
  if (isNative && (s.recognitionEngine === 'android' || o.source === 'mic')) {
    const { granted } = await Native.ensureMicrophone().catch(() => ({ granted: false }));
    if (!granted) throw new RecognitionError(MIC_DENIED_MESSAGE, 'mic-denied');
  }

  const transcripts: string[] = [];
  let match: MatchResult | null = null;
  const maxWindows = o.maxWindows ?? (o.source === 'live' ? 3 : 2);
  for (let w = 1; w <= maxWindows; w++) {
    if (o.signal?.aborted) throw new RecognitionError('cancelled', 'cancelled');
    o.onProgress?.({ phase: 'listening', seconds: 0, total: seconds, window: w });
    let alts: string[];
    if (s.recognitionEngine === 'whisper-device') alts = await transcribeWhisperDevice(o, s, seconds);
    else if (s.recognitionEngine === 'whisper-server') alts = await transcribeWhisperServer(o, s, seconds);
    else alts = await transcribeAndroid(o, seconds);
    if (o.signal?.aborted) throw new RecognitionError('cancelled', 'cancelled');
    o.onProgress?.({ phase: 'matching', window: w });
    if (alts.length) {
      transcripts.push(alts[0]);
      match = matcher.addWindow(alts, { restrictTo: o.restrictTo });
    }
    if (match && match.confidence >= CONCLUSIVE) break;
    // Reciting: one retry is enough; the user can tap again.
    if (o.source === 'mic' && w >= 2) break;
  }
  return { match, transcripts, engine: s.recognitionEngine };
};

export const cancelRecognition = () => (isNative ? Native.cancel().catch(() => {}) : Promise.resolve());

export const ENGINE_INFO: Record<RecognitionEngine, { label: string; short: string; hint: string }> = {
  android: {
    label: 'Light · Android speech',
    short: 'A',
    hint: "Uses the phone's own Punjabi speech recognition. No download. Best for reciting; live kirtan needs Android 13+.",
  },
  'whisper-device': {
    label: 'On this phone · Whisper',
    short: 'B',
    hint: 'Runs OpenAI Whisper inside the app. One-time model download (≈80 MB for base). Works offline afterwards; slower on older phones.',
  },
  'whisper-server': {
    label: 'Your server · Whisper',
    short: 'C',
    hint: 'Sends the audio to a Whisper server you host (free on Hugging Face Spaces, or your own PC). Most accurate with large models.',
  },
};
