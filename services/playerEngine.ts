import { Capacitor, registerPlugin, PluginListenerHandle } from '@capacitor/core';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QueueItem {
  /** Stable id. Live streams must start with "live:" (enables auto-reconnect). */
  id: string;
  /** Playable URL. On Android this must be http(s):// or file:// (not a WebView URL). */
  url: string;
  title: string;
  artist?: string;
  isLive?: boolean;
}

export type RepeatMode = 'off' | 'one' | 'all';

export interface EngineState {
  isPlaying: boolean;
  /** User wants playback (true while buffering/reconnecting). */
  playWhenReady: boolean;
  buffering: boolean;
  positionSec: number;
  durationSec: number;
  index: number;
  error: string | null;
  reconnecting: boolean;
  isCasting: boolean;
  sleepAtMs: number;
  recording: boolean;
  recordedBytes: number;
}

const initialState: EngineState = {
  isPlaying: false, playWhenReady: false, buffering: false, positionSec: 0, durationSec: 0, index: -1,
  error: null, reconnecting: false, isCasting: false, sleepAtMs: 0, recording: false, recordedBytes: 0,
};

export interface PlayerEngine {
  readonly native: boolean;
  setQueue(items: QueueItem[], startIndex?: number, startPositionSec?: number): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  retry(): Promise<void>;
  seek(sec: number): Promise<void>;
  skipTo(index: number): Promise<void>;
  next(): Promise<void>;
  previous(): Promise<void>;
  setRepeatMode(mode: RepeatMode): Promise<void>;
  setSleepTimer(minutes: number): Promise<void>;
  updateMetadata(title?: string, artist?: string): Promise<void>;
  setCatalog(catalog: unknown): Promise<void>;
  /**
   * Byte-exact MP3 recording to an absolute file path/URI. Live streams by default;
   * pass `archive` to start an archive file at the current position (real-time speed).
   */
  startStreamRecording?(url: string, path: string, archive?: { positionSec: number; durationSec: number }): Promise<void>;
  /** Saves `seconds` of an archive MP3 from the current position (Status video audio). */
  downloadSegment?(url: string, path: string, positionSec: number, durationSec: number, seconds: number): Promise<void>;
  stopStreamRecording?(): Promise<{ path: string; bytes: number; format: 'aac' | 'mp3' }>;
  showCastPicker?(): Promise<void>;
  getState(): EngineState;
  subscribe(cb: (s: EngineState) => void): () => void;
}

// ---------------------------------------------------------------------------
// Native (Android) engine: Media3 via NativePlayerPlugin
// ---------------------------------------------------------------------------

interface NativeState {
  ready: boolean; isPlaying: boolean; playWhenReady: boolean; playbackState: string; positionMs: number; durationMs: number;
  index: number; error: string | null; reconnecting: boolean; sleepAtMs: number; isCasting: boolean; recording: boolean; recordedBytes: number;
}

interface NativePlayerPlugin {
  setQueue(o: { items: QueueItem[]; startIndex: number; startPositionMs: number; playWhenReady: boolean }): Promise<void>;
  updateMetadata(o: { title?: string; artist?: string }): Promise<void>;
  play(): Promise<void>; pause(): Promise<void>; stop(): Promise<void>; retry(): Promise<void>;
  seekTo(o: { positionMs: number }): Promise<void>;
  skipTo(o: { index: number }): Promise<void>;
  next(): Promise<void>; previous(): Promise<void>;
  setRepeatMode(o: { mode: RepeatMode }): Promise<void>;
  setSleepTimer(o: { minutes: number }): Promise<void>;
  getState(): Promise<NativeState>;
  setCatalog(o: { catalog: unknown }): Promise<void>;
  startRecording(o: { url: string; path: string; startFraction?: number; durationSec?: number }): Promise<void>;
  downloadSegment(o: { url: string; path: string; startFraction: number; durationSec: number; seconds: number }): Promise<{ bytes: number }>;
  stopRecording(): Promise<{ path: string; bytes: number; format: 'aac' | 'mp3' }>;
  showCastPicker(): Promise<void>;
  addListener(event: 'state', cb: (s: NativeState) => void): Promise<PluginListenerHandle>;
}

const NativePlayer = registerPlugin<NativePlayerPlugin>('NativePlayer');

class NativeEngine implements PlayerEngine {
  readonly native = true;
  private state: EngineState = { ...initialState };
  private subs = new Set<(s: EngineState) => void>();

  constructor() {
    NativePlayer.addListener('state', (s) => this.apply(s));
    NativePlayer.getState().then((s) => this.apply(s)).catch(() => {});
  }

  private apply(s: NativeState) {
    if (!s.ready) return;
    this.state = {
      isPlaying: s.isPlaying,
      playWhenReady: s.playWhenReady,
      buffering: s.playbackState === 'buffering',
      positionSec: Math.max(0, s.positionMs / 1000),
      durationSec: s.durationMs > 0 ? s.durationMs / 1000 : 0,
      index: s.index,
      error: s.error,
      reconnecting: s.reconnecting,
      isCasting: s.isCasting,
      sleepAtMs: s.sleepAtMs,
      recording: s.recording,
      recordedBytes: s.recordedBytes,
    };
    this.subs.forEach((cb) => cb(this.state));
  }

  setQueue(items: QueueItem[], startIndex = 0, startPositionSec = 0) {
    return NativePlayer.setQueue({ items, startIndex, startPositionMs: Math.round(startPositionSec * 1000), playWhenReady: true });
  }
  play() { return NativePlayer.play(); }
  pause() { return NativePlayer.pause(); }
  retry() { return NativePlayer.retry(); }
  seek(sec: number) { return NativePlayer.seekTo({ positionMs: Math.round(sec * 1000) }); }
  skipTo(index: number) { return NativePlayer.skipTo({ index }); }
  next() { return NativePlayer.next(); }
  previous() { return NativePlayer.previous(); }
  setRepeatMode(mode: RepeatMode) { return NativePlayer.setRepeatMode({ mode }); }
  setSleepTimer(minutes: number) { return NativePlayer.setSleepTimer({ minutes }); }
  updateMetadata(title?: string, artist?: string) { return NativePlayer.updateMetadata({ title, artist }); }
  setCatalog(catalog: unknown) { return NativePlayer.setCatalog({ catalog }); }
  startStreamRecording(url: string, path: string, archive?: { positionSec: number; durationSec: number }) {
    return NativePlayer.startRecording(archive && archive.durationSec > 0
      ? { url, path, startFraction: archive.positionSec / archive.durationSec, durationSec: archive.durationSec }
      : { url, path });
  }
  async downloadSegment(url: string, path: string, positionSec: number, durationSec: number, seconds: number) {
    await NativePlayer.downloadSegment({ url, path, startFraction: durationSec > 0 ? positionSec / durationSec : 0, durationSec, seconds });
  }
  stopStreamRecording() { return NativePlayer.stopRecording(); }
  showCastPicker() { return NativePlayer.showCastPicker(); }
  getState() { return this.state; }
  subscribe(cb: (s: EngineState) => void) { this.subs.add(cb); cb(this.state); return () => { this.subs.delete(cb); }; }
}

// ---------------------------------------------------------------------------
// Web engine (browser / dev): HTMLAudioElement with auto-reconnect
// ---------------------------------------------------------------------------

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];

class WebEngine implements PlayerEngine {
  readonly native = false;
  private audio = new Audio();
  private queue: QueueItem[] = [];
  private index = -1;
  private repeat: RepeatMode = 'off';
  private wants = false;
  private attempt = 0;
  private retryTimer: number | undefined;
  private stallTimer: number | undefined;
  private sleepTimer: number | undefined;
  private state: EngineState = { ...initialState };
  private subs = new Set<(s: EngineState) => void>();

  constructor() {
    this.audio.preload = 'auto';
    const a = this.audio;
    const emit = () => this.emit();
    a.addEventListener('timeupdate', emit);
    a.addEventListener('durationchange', emit);
    a.addEventListener('playing', () => { this.attempt = 0; this.clearStall(); this.patch({ reconnecting: false, error: null, buffering: false }); });
    a.addEventListener('pause', emit);
    a.addEventListener('waiting', () => { this.patch({ buffering: true }); this.armStall(); });
    a.addEventListener('stalled', () => this.armStall());
    a.addEventListener('error', () => { this.patch({ error: 'NETWORK_ERROR' }); this.scheduleRetry(); });
    a.addEventListener('ended', () => {
      if (this.current()?.isLive) { this.scheduleRetry(); return; }
      if (this.repeat === 'one') { a.currentTime = 0; a.play().catch(() => {}); }
      else if (this.index < this.queue.length - 1) this.load(this.index + 1, 0);
      else if (this.repeat === 'all' && this.queue.length) this.load(0, 0);
      else { this.wants = false; emit(); }
    });
    window.addEventListener('online', () => { if (this.wants && (this.state.error || this.state.reconnecting)) { this.attempt = 0; this.doRetry(); } });
  }

  private current() { return this.queue[this.index]; }

  private armStall() {
    // Buffering for more than 12s while the user wants playback: reconnect.
    if (this.stallTimer || !this.wants) return;
    this.stallTimer = window.setTimeout(() => { this.stallTimer = undefined; if (this.wants && this.audio.readyState < 3) this.scheduleRetry(); }, 12000);
  }
  private clearStall() { if (this.stallTimer) { clearTimeout(this.stallTimer); this.stallTimer = undefined; } }

  private scheduleRetry() {
    if (!this.wants) return;
    clearTimeout(this.retryTimer);
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt++;
    this.patch({ reconnecting: true });
    this.retryTimer = window.setTimeout(() => this.doRetry(), delay);
  }

  private doRetry() {
    const item = this.current();
    if (!item || !this.wants) return;
    const pos = item.isLive ? 0 : this.audio.currentTime;
    this.load(this.index, pos);
  }

  private load(index: number, startSec: number) {
    const item = this.queue[index];
    if (!item) return;
    this.index = index;
    this.wants = true;
    // Cache-bust live URLs so the browser opens a fresh connection at the live edge.
    this.audio.src = item.isLive ? `${item.url}${item.url.includes('?') ? '&' : '?'}t=${Date.now()}` : item.url;
    if (startSec > 0) {
      const seek = () => { this.audio.currentTime = startSec; this.audio.removeEventListener('loadedmetadata', seek); };
      this.audio.addEventListener('loadedmetadata', seek);
    }
    this.audio.play().catch(() => this.scheduleRetry());
    this.emit();
  }

  private patch(p: Partial<EngineState>) { Object.assign(this.state, p); this.emit(); }

  private emit() {
    const a = this.audio;
    this.state = {
      ...this.state,
      isPlaying: !a.paused && !a.ended,
      playWhenReady: this.wants,
      positionSec: a.currentTime || 0,
      durationSec: Number.isFinite(a.duration) ? a.duration : 0,
      index: this.index,
    };
    this.subs.forEach((cb) => cb(this.state));
  }

  async setQueue(items: QueueItem[], startIndex = 0, startPositionSec = 0) {
    this.queue = items;
    this.attempt = 0;
    this.patch({ error: null, reconnecting: false });
    this.load(startIndex, startPositionSec);
  }
  async play() {
    this.wants = true;
    if (this.current()?.isLive || this.state.error) this.load(this.index, this.current()?.isLive ? 0 : this.audio.currentTime);
    else await this.audio.play().catch(() => this.scheduleRetry());
  }
  async pause() { this.wants = false; clearTimeout(this.retryTimer); this.clearStall(); this.audio.pause(); this.patch({ reconnecting: false }); }
  async retry() { this.attempt = 0; this.wants = true; this.doRetry(); }
  async seek(sec: number) { this.audio.currentTime = sec; }
  async skipTo(index: number) { this.load(index, 0); }
  async next() { if (this.queue.length) this.load((this.index + 1) % this.queue.length, 0); }
  async previous() { if (this.queue.length) this.load((this.index - 1 + this.queue.length) % this.queue.length, 0); }
  async setRepeatMode(mode: RepeatMode) { this.repeat = mode; }
  async setSleepTimer(minutes: number) {
    clearTimeout(this.sleepTimer);
    const at = minutes > 0 ? Date.now() + minutes * 60_000 : 0;
    if (at) this.sleepTimer = window.setTimeout(() => { this.pause(); this.patch({ sleepAtMs: 0 }); }, minutes * 60_000);
    this.patch({ sleepAtMs: at });
  }
  async updateMetadata() { /* Media Session API below handles browser metadata. */ }
  async setCatalog() { /* Android Auto only. */ }
  getState() { return this.state; }
  subscribe(cb: (s: EngineState) => void) { this.subs.add(cb); cb(this.state); return () => { this.subs.delete(cb); }; }
}

let engine: PlayerEngine | null = null;
export const getPlayerEngine = (): PlayerEngine => {
  if (!engine) engine = Capacitor.getPlatform() === 'android' ? new NativeEngine() : new WebEngine();
  return engine;
};
