import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';

/**
 * Why this exists: the old recorder kept the whole recording in memory and then
 * turned it into one giant base64 string to save it. A 2-minute full-HD Status video
 * was ~120 MB of video (~160 MB of text) and Android killed the app.
 * This writer appends each second of data to the file as it is produced, so memory
 * use stays flat no matter how long the recording runs.
 */
export class ChunkedFileWriter {
  private failed: unknown = null;
  bytes = 0;

  private constructor(public path: string) {}

  static async create(path: string) {
    await Filesystem.writeFile({ path, data: '', directory: Directory.Documents, recursive: true });
    return new ChunkedFileWriter(path);
  }

  private queue: Blob[] = [];
  private writing: Promise<void> | null = null;

  /**
   * Queues a chunk. Chunks that arrive while a write is in flight are merged into the
   * next write, so a slow bridge never builds an unbounded backlog.
   */
  append(blob: Blob) {
    if (!blob.size) return;
    this.bytes += blob.size;
    this.queue.push(blob);
    if (!this.writing) this.writing = this.drain();
  }

  private async drain() {
    try {
      while (this.queue.length && !this.failed) {
        const batch = new Blob(this.queue.splice(0));
        const data = await blobToBase64(batch);
        await Filesystem.appendFile({ path: this.path, data, directory: Directory.Documents });
      }
    } catch (e) {
      this.failed = e;
    } finally {
      this.writing = null;
    }
  }

  async flush() {
    while (this.writing) await this.writing;
    if (this.failed) throw this.failed;
  }

  async renameTo(newPath: string) {
    await this.flush();
    if (newPath !== this.path) {
      await Filesystem.rename({ from: this.path, to: newPath, directory: Directory.Documents });
      this.path = newPath;
    }
  }

  async discard() {
    this.queue = [];
    await this.flush().catch(() => {});
    await Filesystem.deleteFile({ path: this.path, directory: Directory.Documents }).catch(() => {});
  }
}

const blobToBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onloadend = () => { const s = String(r.result); const i = s.indexOf('base64,'); resolve(i >= 0 ? s.slice(i + 7) : ''); };
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

// ---------------------------------------------------------------------------
// Audio capture
// ---------------------------------------------------------------------------

export interface AudioCapture {
  stream: MediaStream;
  audio: HTMLAudioElement;
  stop: () => void;
}

/**
 * Plays `src` in a hidden element and routes it only into a MediaStream (silent on
 * the speaker), so it can be recorded while the user keeps listening to the native
 * player. `src` must be CORS-enabled or same-origin, otherwise the capture is silent.
 */
export const startAudioCapture = async (src: string, startAtSec = 0, crossOrigin = true): Promise<AudioCapture> => {
  const audio = new Audio();
  if (crossOrigin) audio.crossOrigin = 'anonymous';
  audio.src = src;
  audio.preload = 'auto';
  const Ctx: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
  const ctx = new Ctx();
  const source = ctx.createMediaElementSource(audio);
  const dest = ctx.createMediaStreamDestination();
  source.connect(dest); // not connected to ctx.destination: no double audio
  await new Promise<void>((resolve) => {
    const done = () => { audio.removeEventListener('loadedmetadata', done); resolve(); };
    audio.addEventListener('loadedmetadata', done);
    audio.addEventListener('error', done);
    setTimeout(done, 8000);
  });
  if (startAtSec > 0 && Number.isFinite(audio.duration)) audio.currentTime = startAtSec;
  await ctx.resume().catch(() => {});
  await audio.play().catch(() => {});
  return {
    stream: dest.stream,
    audio,
    stop: () => {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      ctx.close().catch(() => {});
    },
  };
};

/** URL usable by the hidden capture element for a file in Documents/Cache. */
export const webUrlFor = async (path: string, directory: Directory) => {
  const { uri } = await Filesystem.getUri({ path, directory });
  return Capacitor.convertFileSrc(uri);
};

// ---------------------------------------------------------------------------
// Status video
// ---------------------------------------------------------------------------

export type StatusMode = 'cinematic' | 'reactive' | 'minimal' | 'ultra';

export const STATUS_MAX_SECONDS = 60;

const pickVideoMime = () => {
  const options = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8', 'video/webm'];
  return options.find((m) => (window as any).MediaRecorder?.isTypeSupported?.(m)) || 'video/webm';
};

const pickAudioMime = () => {
  const options = ['audio/webm;codecs=opus', 'audio/webm'];
  return options.find((m) => (window as any).MediaRecorder?.isTypeSupported?.(m)) || 'audio/webm';
};

export interface StatusRecordingOptions {
  mode: StatusMode;
  imageUrl: string;
  title: string;
  accent: string;
  audioStream: MediaStream | null;
  /** Current position/duration for the on-video progress bar. */
  getProgress: () => { current: number; total: number };
  writer: ChunkedFileWriter;
  onTick?: (elapsedSec: number) => void;
  onAutoStop?: () => void;
}

export interface ActiveRecording {
  stop: () => Promise<void>;
}

const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = reject;
  img.src = src;
});

/**
 * Records a 720x1280 Status video. Compared with the old version:
 * 720p instead of 1080p, VP8 at 2.5 Mbps instead of VP9 at 8 Mbps, blur effects drawn
 * once up front instead of on every frame, written to disk in chunks, and stopped
 * automatically at 60 seconds (the WhatsApp Status limit).
 */
export const startStatusRecording = async (o: StatusRecordingOptions): Promise<ActiveRecording> => {
  const W = 1080, H = 1920;           // drawing coordinates (kept from the original design)
  const OUT_W = 720, OUT_H = 1280;    // encoded resolution
  const canvas = document.createElement('canvas');
  canvas.width = OUT_W;
  canvas.height = OUT_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not supported');
  ctx.scale(OUT_W / W, OUT_H / H);

  const img = await loadImage(o.imageUrl);

  // Pre-render the expensive blurred glow once.
  const glow = document.createElement('canvas');
  glow.width = 360; glow.height = Math.round(360 * (img.height / img.width)) || 360;
  const g = glow.getContext('2d')!;
  try { g.filter = 'blur(12px)'; } catch { /* old WebViews: unblurred glow */ }
  g.drawImage(img, 0, 0, glow.width, glow.height);

  const stream = canvas.captureStream(24);
  o.audioStream?.getAudioTracks().forEach((t) => stream.addTrack(t));

  const recorder = new MediaRecorder(stream, { mimeType: pickVideoMime(), videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 96_000 });
  recorder.ondataavailable = (e) => o.writer.append(e.data);

  const start = performance.now();
  let raf = 0;
  let stopped = false;
  let lastTick = -1;

  const fmt = (s: number) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');

  const draw = () => {
    if (stopped) return;
    const t = (performance.now() - start) / 1000;
    const sec = Math.floor(t);
    if (sec !== lastTick) {
      lastTick = sec;
      o.onTick?.(sec);
      if (sec >= STATUS_MAX_SECONDS) { o.onAutoStop?.(); return; }
    }

    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, W, H);

    if (o.mode === 'cinematic' || o.mode === 'ultra') {
      if (o.mode === 'ultra') {
        ctx.save();
        ctx.translate(W / 2, H / 2 - 120);
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = o.accent;
        for (let i = 0; i < 14; i++) {
          const a = (Math.PI * 2 * i) / 14 + t * 0.15;
          ctx.beginPath(); ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * 1900, Math.sin(a) * 1900);
          ctx.lineTo(Math.cos(a + 0.08) * 1900, Math.sin(a + 0.08) * 1900);
          ctx.closePath(); ctx.fill();
        }
        ctx.restore();
        ctx.globalAlpha = 1;
      }
      const zoom = (o.mode === 'ultra' ? 1.12 : 1.08) + Math.sin(t * 0.15) * 0.03;
      const w = W * zoom, h = w * (img.height / img.width);
      const x = W / 2 - w / 2 + Math.sin(t * 0.12) * 35;
      const y = H / 2 - h / 2 - 140 + Math.cos(t * 0.1) * 45;
      ctx.globalAlpha = 0.35; ctx.drawImage(glow, x - 60, y - 60, w + 120, h + 120); ctx.globalAlpha = 1;
      ctx.drawImage(img, x, y, w, h);
      for (let i = 0; i < 24; i++) {
        const px = ((i * 200 + t * 40) % (W + 200)) - 100;
        const py = ((i * 120 + t * 25) % (H + 200)) - 100;
        ctx.fillStyle = `rgba(255, 215, 120, ${0.05 + Math.sin(t + i) * 0.04})`;
        ctx.beginPath(); ctx.arc(px, py, 16 + Math.sin(t * 0.4 + i) * 6, 0, Math.PI * 2); ctx.fill();
      }
    } else if (o.mode === 'reactive') {
      const w = W * 1.05, h = w * (img.height / img.width);
      ctx.globalAlpha = 0.4; ctx.drawImage(glow, 0, 0, W, H); ctx.globalAlpha = 1;
      ctx.drawImage(img, W / 2 - w / 2, 260, w, h);
      const bars = 48, bw = W / bars;
      for (let i = 0; i < bars; i++) {
        const ph = t * 3 + i * 0.4;
        const bh = 40 + (Math.sin(ph) + 1) * 55;
        ctx.fillStyle = `rgba(56, 189, 248, ${0.4 + 0.4 * Math.sin(ph + 1)})`;
        ctx.fillRect(i * bw + 2, H - bh - 300, bw - 4, bh);
      }
    } else {
      const s = Math.min((W * 0.8) / img.width, (H * 0.7) / img.height);
      const w = img.width * s, h = img.height * s;
      ctx.globalAlpha = 0.25; ctx.drawImage(glow, W / 2 - w / 2 - 80, H / 2 - h / 2 - 160, w + 160, h + 160); ctx.globalAlpha = 1;
      ctx.drawImage(img, W / 2 - w / 2, H / 2 - h / 2 - 80, w, h);
    }

    // Title + progress
    ctx.textAlign = 'center';
    ctx.font = 'bold 46px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fillText(o.title.length > 38 ? `${o.title.slice(0, 36)}…` : o.title, W / 2, H - 210);
    const { current, total } = o.getProgress();
    const bx = 160, by = H - 170, bw2 = W - 320;
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(bx, by, bw2, 16);
    ctx.fillStyle = o.accent; ctx.fillRect(bx, by, total > 0 ? bw2 * Math.min(1, current / total) : bw2, 16);
    ctx.font = '28px monospace'; ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillText(total > 0 ? `${fmt(current)} / ${fmt(total)}` : 'LIVE · Sri Harmandir Sahib', W / 2, H - 125);

    raf = requestAnimationFrame(draw);
  };

  recorder.start(1000);
  draw();

  return {
    stop: () => new Promise<void>((resolve) => {
      if (stopped) { resolve(); return; }
      stopped = true;
      cancelAnimationFrame(raf);
      let done = false;
      const finish = () => { if (done) return; done = true; stream.getTracks().forEach((t) => t.stop()); resolve(); };
      recorder.onstop = finish;
      // Some WebViews never fire onstop once the canvas stops producing frames.
      setTimeout(finish, 3000);
      if (recorder.state !== 'inactive') { try { recorder.requestData(); } catch { /* ignore */ } recorder.stop(); } else finish();
    }),
  };
};

/** Audio-only clip from a capture stream (archive tracks and saved recordings). */
export const startAudioClipRecording = (audioStream: MediaStream, writer: ChunkedFileWriter): ActiveRecording => {
  const recorder = new MediaRecorder(audioStream, { mimeType: pickAudioMime(), audioBitsPerSecond: 128_000 });
  recorder.ondataavailable = (e) => writer.append(e.data);
  recorder.start(1000);
  return {
    stop: () => new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
      setTimeout(resolve, 3000);
      if (recorder.state !== 'inactive') recorder.stop(); else resolve();
    }),
  };
};
