import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Play, Pause, Radio, Loader2, Moon, Mic, Square,
  ListMusic, SkipBack, SkipForward, Repeat,
  Repeat1, WifiOff, Globe, Search, X, Heart, Cast, RefreshCw, CalendarClock, ChevronRight, BookOpen, MonitorPlay, ScanSearch,
} from 'lucide-react';
import RecordingsList from './RecordingsList';
import KirtanExplorer from './KirtanExplorer';
import FavoritesList from './FavoritesList';
import DutySchedule from './DutySchedule';
import SettingsPanel from './SettingsPanel';
import GurbaniPanel, { progressText } from './GurbaniPanel';
import StageView from './StageView';
import { Gurmukhi } from './GurbaniText';
import { useShabadSession, identifyOnce, stopFollowing, isConfident } from '../services/shabadSession';
import { useGurbaniOutputs } from '../services/externalDisplay';
import { useDutyRoster } from './useDutyRoster';
import { DirectoryEntry, findTrackUrlByTitle } from '../services/sgpcService';
import { useTheme } from '../contexts/ThemeContext';
import { getPlayerEngine, EngineState, QueueItem, RepeatMode } from '../services/playerEngine';
import { FavoriteItem, isFavorite, toggleFavorite, loadFavorites, migrateFavorites, isRemoteHttpUrl } from '../services/favorites';
import { LIVE_STREAMS, resolveLiveStream, HUKAMNAMA_AUDIO_URL, KATHA_AUDIO_URL } from '../services/streams';
import { useSettings, getSettings } from '../services/settings';
import { formatLocalTime } from '../services/dutyService';
import { rescheduleDutyAlerts, onDutyAlertTapped } from '../services/dutyNotifications';
import {
  ChunkedFileWriter, startAudioCapture, startStatusRecording, startAudioClipRecording,
  ActiveRecording, AudioCapture, StatusMode, STATUS_MAX_SECONDS, webUrlFor,
} from '../services/recorder';

import { Filesystem, Directory, FileInfo } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';
import { Toast } from '@capacitor/toast';
import { MIC_DENIED_MESSAGE, openAppSettings } from '../services/recognition';

// --- AUTO-IMPORT IMAGES ---
const imagesGlob = import.meta.glob('../assets/darbar-sahib-pics/*.{jpg,jpeg,png,webp}', { eager: true });
// @ts-ignore
const localImages: string[] = Object.values(imagesGlob).map((img) => img.default);
const FALLBACK_IMAGE = 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/94/Golden_Temple_India.jpg/800px-Golden_Temple_India.jpg';

type PlayerMode = 'live' | 'local' | 'remote';
type Panel = null | 'favorites' | 'explorer' | 'recordings' | 'duties' | 'settings' | 'gurbani' | 'stage';

const isNative = Capacitor.isNativePlatform();
const toast = (text: string, duration: 'short' | 'long' = 'short') => Toast.show({ text, duration }).catch(() => {});
const isUserFile = (f: FileInfo) => !f.name.startsWith('.') && /\.(webm|mp3|aac|m4a)$/i.test(f.name);
const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(Math.floor(s % 60)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

/** Overlays render into <body> so they cover the whole screen on any device size. */
const Overlay: React.FC<{ children: React.ReactNode }> = ({ children }) => createPortal(<div className="fixed inset-0 z-50">{children}</div>, document.body);

const ScrollingTitle: React.FC<{ text: string; className?: string }> = ({ text, className }) => {
  const long = text.length > 22;
  return (
    <div className="w-full overflow-hidden relative flex justify-center" style={long ? { WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 8%, black 92%, transparent 100%)' } : undefined}>
      <style>{`@keyframes marquee { 0% { transform: translateX(0); } 100% { transform: translateX(-50%); } }`}</style>
      <div className={`whitespace-nowrap flex gap-12 px-4 ${className}`} style={long ? { animation: 'marquee 25s linear infinite', width: 'max-content' } : undefined}>
        <span>{text}</span>
        {long && <span aria-hidden="true">{text}</span>}
      </div>
    </div>
  );
};

interface PendingSave {
  tmpPath: string;          // relative to Documents
  ext: '.mp3' | '.aac' | '.webm';
  writer?: ChunkedFileWriter;
}

const AudioPlayer: React.FC = () => {
  const { theme } = useTheme();
  const engine = getPlayerEngine();
  const [settings] = useSettings();
  const duty = useDutyRoster();

  const [ps, setPs] = useState<EngineState>(engine.getState());
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [activeMode, setActiveMode] = useState<PlayerMode>('live');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [localRecordings, setLocalRecordings] = useState<FileInfo[]>([]);
  const [loopMode, setLoopMode] = useState<RepeatMode>('off');
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [liked, setLiked] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Recording
  const [recKind, setRecKind] = useState<null | 'audio' | 'status'>(null);
  const [recSeconds, setRecSeconds] = useState(0);
  const recRef = useRef<{ active?: ActiveRecording; capture?: AudioCapture; pending: PendingSave } | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null);
  const [saveName, setSaveName] = useState('');

  // Slideshow
  const [imageIndex, setImageIndex] = useState(0);
  const [slideshowPaused, setSlideshowPaused] = useState(false);
  const lastTapRef = useRef(0);
  const singleTapRef = useRef<number | undefined>();
  const touchStartX = useRef(0);
  const currentImage = localImages.length ? localImages[imageIndex % localImages.length] : FALLBACK_IMAGE;

  const current = queue[ps.index] as QueueItem | undefined;
  const title = activeMode === 'live' ? 'Sri Harmandir Sahib' : current?.title || 'Unknown Track';
  const position = dragValue ?? ps.positionSec;

  // ------------------------------------------------------------------
  // Engine + lifecycle
  // ------------------------------------------------------------------

  useEffect(() => engine.subscribe(setPs), [engine]);

  useEffect(() => {
    loadLocalRecordings();
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    migrateFavorites(findTrackUrlByTitle).then(syncCatalog);
    const offTap = onDutyAlertTapped(() => playLive());
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); offTap(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Header "Status" button. Registered once; uses a ref so it always sees fresh state.
  const statusHandlerRef = useRef<(mode: StatusMode) => void>(() => {});
  useEffect(() => {
    const h = (e: Event) => statusHandlerRef.current((e as CustomEvent).detail?.mode || 'cinematic');
    window.addEventListener('start-video-status', h);
    return () => window.removeEventListener('start-video-status', h);
  }, []);

  // Header buttons open panels.
  useEffect(() => {
    const open = (e: Event) => setPanel((e as CustomEvent<Panel>).detail);
    window.addEventListener('open-panel', open);
    return () => window.removeEventListener('open-panel', open);
  }, []);

  // Duty alerts follow the roster and the alert settings.
  useEffect(() => { rescheduleDutyAlerts(duty.roster); },
    [duty.roster, settings.dutyAlerts, settings.followedRagis.join('|'), settings.alertMinutesBefore]);

  // Show the ragi on duty in the notification / lock screen / car display.
  const ragiLine = duty.current ? `${duty.current.ragi} · ${duty.current.slot.label}` : 'Amritsar, Punjab';
  useEffect(() => {
    if (activeMode === 'live' && ps.index >= 0) engine.updateMetadata('Live Kirtan · Sri Harmandir Sahib', ragiLine).catch(() => {});
    if ('mediaSession' in navigator && activeMode === 'live') {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'Live Kirtan · Sri Harmandir Sahib', artist: ragiLine });
    }
  }, [ragiLine, activeMode, ps.index >= 0]);

  // Gurbani: second screen (HDMI / wireless display) and the cast / lock-screen title.
  const shabadSession = useShabadSession();
  const gurbaniTitle = useRef<string | undefined>();
  useGurbaniOutputs({
    enabled: true,
    isLive: activeMode === 'live',
    ragi: duty.current?.ragi,
    slot: duty.current?.slot.label,
    // Only remember the line. Pushing it to the player re-loads the stream on
    // Chromecast (a live item cannot change metadata without a reload), which
    // made the audio re-buffer on every verse change.
    onTitle: (t) => { gurbaniTitle.current = t; },
  });

  // Switch live bitrate when quality / low-data settings change.
  const liveUrlRef = useRef<string | null>(null);
  useEffect(() => {
    syncCatalog();
    if (activeMode !== 'live' || !liveUrlRef.current) return;
    if (resolveLiveStream().url !== liveUrlRef.current && ps.playWhenReady) playLive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.streamQuality, settings.lowDataMode]);

  useEffect(() => { engine.setRepeatMode(loopMode); }, [loopMode]);

  useEffect(() => {
    const id = favoriteId();
    setLiked(!!id && isFavorite(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMode, current?.id]);

  // Slideshow (paused in low-data mode)
  useEffect(() => {
    if (localImages.length <= 1 || slideshowPaused || settings.lowDataMode) return;
    const t = window.setInterval(() => setImageIndex((i) => (i + 1) % localImages.length), 10000);
    return () => clearInterval(t);
  }, [slideshowPaused, settings.lowDataMode]);

  // Recording timer
  useEffect(() => {
    if (!recKind) return;
    const start = Date.now();
    const t = window.setInterval(() => setRecSeconds(Math.floor((Date.now() - start) / 1000)), 500);
    return () => clearInterval(t);
  }, [recKind]);

  const loadLocalRecordings = async () => {
    try {
      const result = await Filesystem.readdir({ path: '', directory: Directory.Documents });
      setLocalRecordings(result.files.filter(isUserFile).sort((a, b) => (b.mtime || 0) - (a.mtime || 0)));
    } catch (e) { console.warn(e); }
  };

  // ------------------------------------------------------------------
  // Android Auto catalog
  // ------------------------------------------------------------------

  const syncCatalog = useCallback(() => {
    const live = resolveLiveStream();
    const favs = loadFavorites();
    engine.setCatalog({
      liveUrl: live.url,
      liveArtist: 'Sri Harmandir Sahib, Amritsar',
      live: Object.entries(LIVE_STREAMS).map(([k, s]) => ({ id: `live:${k}`, url: s.url, title: `Live Kirtan · ${s.label}` })),
      liked: favs.filter((f) => f.type === 'remote' && isRemoteHttpUrl(f.url)).map((f) => ({ id: f.url, url: f.url, title: f.title, artist: 'SGPC Archive' })),
      daily: [
        { id: 'daily:hukamnama', url: HUKAMNAMA_AUDIO_URL, title: "Today's Hukamnama", artist: 'Sri Harmandir Sahib' },
        { id: 'daily:katha', url: KATHA_AUDIO_URL, title: "Today's Hukamnama Katha", artist: 'Sri Harmandir Sahib' },
      ],
    }).catch(() => {});
  }, [engine]);

  useEffect(() => {
    window.addEventListener('favorites-changed', syncCatalog);
    return () => window.removeEventListener('favorites-changed', syncCatalog);
  }, [syncCatalog]);

  // ------------------------------------------------------------------
  // Playback
  // ------------------------------------------------------------------

  const stopRecordingIfAny = async () => { if (recRef.current) await stopRecording(); };

  const playLive = async () => {
    await stopRecordingIfAny();
    const live = resolveLiveStream();
    liveUrlRef.current = live.url;
    const item: QueueItem = { id: `live:${live.url}`, url: live.url, title: 'Live Kirtan · Sri Harmandir Sahib', artist: ragiLine, isLive: true };
    setActiveMode('live');
    setQueue([item]);
    await engine.setQueue([item], 0, 0);
  };

  const localUrl = async (name: string) => {
    const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Documents });
    // Native player needs a real file:// URI; the browser needs a WebView-served URL.
    return isNative ? uri : Capacitor.convertFileSrc(uri);
  };

  const playLocalFile = async (index: number, files = localRecordings) => {
    if (index < 0 || index >= files.length) return;
    await stopRecordingIfAny();
    const items: QueueItem[] = await Promise.all(files.map(async (f) => { const url = await localUrl(f.name); return { id: url, url, title: f.name, artist: 'Saved recording' }; }));
    setActiveMode('local');
    setQueue(items);
    await engine.setQueue(items, index, 0);
  };

  /** Archive tracks now stream directly (no full download first), so they start quickly. */
  const playRemoteTrack = async (url: string, name: string, playlist: DirectoryEntry[]) => {
    await stopRecordingIfAny();
    const list = playlist.length ? playlist : [{ name, url, is_file: true, is_mp3: true }];
    const items: QueueItem[] = list.map((p) => ({ id: p.url, url: p.url, title: decodeURIComponent(p.name).replace(/\.mp3$/i, ''), artist: 'SGPC Archive' }));
    const idx = Math.max(0, items.findIndex((i) => i.url === url));
    setActiveMode('remote');
    setQueue(items);
    setPanel(null);
    await engine.setQueue(items, idx, 0);
  };

  const togglePlay = () => {
    if (ps.index < 0) return playLive();
    if (ps.error && !ps.reconnecting) return engine.retry();
    return ps.playWhenReady ? engine.pause() : engine.play();
  };

  // ------------------------------------------------------------------
  // Favorites
  // ------------------------------------------------------------------

  const favoriteId = () => {
    if (activeMode === 'live') return 'live_stream';
    if (!current) return '';
    return activeMode === 'local' ? current.title : current.url; // remote: the real SGPC URL
  };

  const toggleLike = () => {
    const id = favoriteId();
    if (!id) return;
    const nowLiked = toggleFavorite({
      id,
      title: activeMode === 'live' ? 'Sri Harmandir Sahib Live' : current?.title || '',
      type: activeMode,
      url: activeMode === 'live' ? 'live' : activeMode === 'remote' ? current!.url : current!.title,
    });
    setLiked(nowLiked);
    toast(nowLiked ? 'Added to Liked' : 'Removed from Liked');
  };

  const playFavorite = async (item: FavoriteItem) => {
    setPanel(null);
    if (item.type === 'live') return playLive();
    if (item.type === 'local') {
      const idx = localRecordings.findIndex((f) => f.name === item.id);
      if (idx !== -1) return playLocalFile(idx);
      return toast('This recording was deleted from the phone.', 'long');
    }
    if (item.broken || !isRemoteHttpUrl(item.url)) {
      return toast('This old like could not be restored. Please find it in the archive and like it again.', 'long');
    }
    return playRemoteTrack(item.url, item.title, []);
  };

  // ------------------------------------------------------------------
  // Recording
  // ------------------------------------------------------------------

  /** Audio source for the hidden capture element. */
  const captureSource = async (): Promise<{ src: string; cors: boolean; startAt: number } | null> => {
    if (!current) return null;
    if (activeMode === 'live') return { src: current.url, cors: true, startAt: 0 };
    if (activeMode === 'local') return { src: await webUrlFor(current.title, Directory.Documents), cors: false, startAt: ps.positionSec };
    // Archive: sgpc.net does not allow cross-origin audio capture, so fetch a local copy.
    // On Android only the next ~70 s are fetched (about 1 MB) instead of the whole file.
    setBusy('Preparing audio…');
    try {
      const path = `status_src_${Date.now()}.mp3`;
      if (engine.native && engine.downloadSegment && ps.durationSec > 0) {
        const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
        await engine.downloadSegment(current.url, uri, ps.positionSec, ps.durationSec, STATUS_MAX_SECONDS + 10);
        return { src: await webUrlFor(path, Directory.Cache), cors: false, startAt: 0 };
      }
      await Filesystem.downloadFile({ url: current.url, path, directory: Directory.Cache });
      return { src: await webUrlFor(path, Directory.Cache), cors: false, startAt: ps.positionSec };
    } finally {
      setBusy(null);
    }
  };

  const tmpName = (ext: string) => `.rec_tmp_${Date.now()}${ext}`;

  const startAudioRecording = async () => {
    if (!ps.isPlaying) return toast('Play audio first');
    if (activeMode === 'local') return toast('This is already a saved recording');
    try {
      if (engine.native && engine.startStreamRecording && current) {
        // Android: save the MP3 bytes directly (live stream, or archive file from the
        // current position at real-time speed). Constant memory, works with screen off.
        const pending: PendingSave = { tmpPath: tmpName('.mp3'), ext: '.mp3' };
        const { uri } = await Filesystem.getUri({ path: pending.tmpPath, directory: Directory.Documents });
        await engine.startStreamRecording(current.url, uri, activeMode === 'remote' ? { positionSec: ps.positionSec, durationSec: ps.durationSec } : undefined);
        recRef.current = { pending };
      } else {
        const src = await captureSource();
        if (!src) return;
        const writer = await ChunkedFileWriter.create(tmpName('.webm'));
        const capture = await startAudioCapture(src.src, src.startAt, src.cors);
        const active = startAudioClipRecording(capture.stream, writer);
        recRef.current = { active, capture, pending: { tmpPath: writer.path, ext: '.webm', writer } };
      }
      setRecSeconds(0);
      setRecKind('audio');
    } catch (e) {
      console.error(e);
      toast('Could not start recording', 'long');
      recRef.current = null;
    }
  };

  const startStatus = async (mode: StatusMode) => {
    if (recRef.current) return stopRecording();
    if (!ps.isPlaying) return toast('Please play audio first!');
    try {
      const src = await captureSource();
      const writer = await ChunkedFileWriter.create(tmpName('.webm'));
      const capture = src ? await startAudioCapture(src.src, src.startAt, src.cors) : undefined;
      const active = await startStatusRecording({
        mode,
        imageUrl: currentImage,
        title: activeMode === 'live' ? 'Sri Harmandir Sahib • Live Kirtan' : title,
        accent: ({ royal: '#fbbf24', bliss: '#f97316', harmandir: '#eab308', midnight: '#818cf8' } as Record<string, string>)[theme.id] || '#fbbf24',
        audioStream: capture?.stream || null,
        getProgress: () => (activeMode === 'live' ? { current: 0, total: 0 } : { current: engine.getState().positionSec, total: engine.getState().durationSec }),
        writer,
        onAutoStop: () => { toast(`Status reached ${STATUS_MAX_SECONDS} seconds and was stopped`); stopRef.current(); },
      });
      recRef.current = { active, capture, pending: { tmpPath: writer.path, ext: '.webm', writer } };
      setRecSeconds(0);
      setRecKind('status');
      toast(`Recording Status (max ${STATUS_MAX_SECONDS}s). Tap the red badge to stop.`);
    } catch (e) {
      console.error('Status error', e);
      toast('Failed to start Status recording', 'long');
      recRef.current = null;
    }
  };
  statusHandlerRef.current = startStatus;

  const stopRecording = async () => {
    const rec = recRef.current;
    if (!rec) return;
    recRef.current = null;
    const kind = recKind;
    setRecKind(null);
    try {
      if (rec.active) await rec.active.stop();
      else if (engine.stopStreamRecording) {
        const res = await engine.stopStreamRecording();
        // SGPC live streams are AAC even though they are served as audio/mpeg.
        if (res.format === 'aac') rec.pending.ext = '.aac';
      }
      rec.capture?.stop();
      await rec.pending.writer?.flush();
    } catch (e) {
      console.error(e);
    }
    const d = new Date();
    const p2 = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}`;
    setSaveName(kind === 'status' ? `Darbar_Status_${stamp}` : `Darbar_${activeMode === 'live' ? 'Live' : 'Clip'}_${stamp}`);
    setPendingSave(rec.pending);
  };

  const stopRef = useRef(stopRecording);
  stopRef.current = stopRecording;

  const confirmSave = async () => {
    if (!pendingSave || !saveName.trim()) return;
    const clean = saveName.trim().replace(/[\\/:*?"<>|]/g, '_');
    const finalName = clean.toLowerCase().endsWith(pendingSave.ext) ? clean : `${clean}${pendingSave.ext}`;
    try {
      if (pendingSave.writer) await pendingSave.writer.renameTo(finalName);
      else await Filesystem.rename({ from: pendingSave.tmpPath, to: finalName, directory: Directory.Documents });
      toast('Saved to Documents');
      setPendingSave(null);
      loadLocalRecordings();
    } catch (e) {
      console.error(e);
      toast('Could not save the file', 'long');
    }
  };

  const discardSave = async () => {
    if (!pendingSave) return;
    if (pendingSave.writer) await pendingSave.writer.discard();
    else await Filesystem.deleteFile({ path: pendingSave.tmpPath, directory: Directory.Documents }).catch(() => {});
    setPendingSave(null);
    toast('Recording discarded');
  };

  // ------------------------------------------------------------------
  // Slideshow gestures
  // ------------------------------------------------------------------

  const step = (d: number) => localImages.length && setImageIndex((i) => (i + d + localImages.length) % localImages.length);
  const onImageTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      clearTimeout(singleTapRef.current);
      setSlideshowPaused((p) => !p);
    } else {
      singleTapRef.current = window.setTimeout(() => step(1), 300);
    }
    lastTapRef.current = now;
  };

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------

  const iconBtn = `p-2 rounded-full transition-colors ${theme.colors.iconBg} ${theme.colors.textSub} ${theme.colors.hover}`;
  const sleepLeft = ps.sleepAtMs ? Math.max(0, Math.ceil((ps.sleepAtMs - Date.now()) / 60000)) : 0;
  const cycleSleep = () => {
    const opts = [0, 15, 30, 60, 90];
    const cur = opts.reduce((best, o) => (Math.abs(o - sleepLeft) < Math.abs(best - sleepLeft) ? o : best), 0);
    const next = opts[(opts.indexOf(cur) + 1) % opts.length];
    engine.setSleepTimer(next);
    toast(next ? `Sleep timer: ${next} min` : 'Sleep timer off');
  };

  const showRetry = !!ps.error && !ps.reconnecting && ps.index >= 0;
  const loading = ps.buffering && ps.playWhenReady;

  return (
    <div className={`w-full max-w-md mx-auto border rounded-3xl p-4 sm:p-6 shadow-2xl relative overflow-hidden flex flex-col transition-colors duration-300 ${theme.colors.cardBg} ${theme.colors.cardBorder}`}>

      {/* --- OVERLAYS --- */}
      {pendingSave && (
        <Overlay>
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 p-4 animate-in fade-in">
            <div className={`border rounded-2xl p-6 w-full max-w-sm shadow-2xl space-y-4 ${theme.colors.appBg} ${theme.colors.cardBorder}`}>
              <div className="flex justify-between items-center">
                <h3 className={`text-lg font-bold ${theme.colors.textMain}`}>Save Recording</h3>
                <button onClick={discardSave} className={theme.colors.textSub} aria-label="Discard"><X className="w-5 h-5" /></button>
              </div>
              <label className={`block text-xs ml-1 uppercase font-bold tracking-wider ${theme.colors.textSub}`}>
                File Name
                <input type="text" value={saveName} onChange={(e) => setSaveName(e.target.value)} className={`w-full border rounded-lg px-4 py-3 outline-none mt-1 bg-transparent normal-case font-normal text-base ${theme.colors.textMain} ${theme.colors.cardBorder}`} autoFocus />
              </label>
              <div className="flex gap-3 pt-2">
                <button onClick={discardSave} className={`flex-1 py-3 rounded-xl font-medium ${theme.colors.iconBg} ${theme.colors.textSub}`}>Discard</button>
                <button onClick={confirmSave} className={`flex-1 py-3 rounded-xl font-bold text-white ${theme.colors.accentBg}`}>Save</button>
              </div>
            </div>
          </div>
        </Overlay>
      )}

      {recKind === 'status' && createPortal(
        <button onClick={stopRecording}
          style={{ bottom: "calc(var(--sab, 0px) + 1.5rem)" }} className="fixed left-1/2 -translate-x-1/2 z-40 bg-red-500 text-white px-4 py-2 rounded-full text-xs font-bold animate-pulse flex items-center gap-2 shadow-lg whitespace-nowrap">
          <span className="w-2 h-2 bg-white rounded-full" />
          Status {fmt(recSeconds)} / {fmt(STATUS_MAX_SECONDS)} · Tap to stop
        </button>,
        document.body,
      )}

      {busy && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 bg-black/70 text-white px-4 py-1 rounded-full text-xs flex items-center gap-2">
          <Loader2 className="w-3 h-3 animate-spin" /> {busy}
        </div>
      )}

      {panel === 'favorites' && <Overlay><FavoritesList onClose={() => setPanel(null)} onPlay={playFavorite} /></Overlay>}
      {panel === 'recordings' && (
        <Overlay>
          <RecordingsList
            onClose={() => setPanel(null)}
            onPlayRecording={(name) => { const files = localRecordings; const idx = files.findIndex((f) => f.name === name); playLocalFile(idx >= 0 ? idx : 0, files); setPanel(null); }}
            currentPlayingUrl={current?.url || null}
            isPlayerPaused={!ps.isPlaying}
            onFilesChanged={loadLocalRecordings}
          />
        </Overlay>
      )}
      {panel === 'explorer' && <Overlay><KirtanExplorer onClose={() => setPanel(null)} onPlayTrack={playRemoteTrack} /></Overlay>}
      {panel === 'duties' && (
        <Overlay>
          <DutySchedule roster={duty.roster} loading={duty.loading} onRefresh={() => duty.refresh(true)} onClose={() => setPanel(null)} onListenLive={() => { setPanel(null); playLive(); }} now={duty.now} />
        </Overlay>
      )}
      {panel === 'gurbani' && (
        <Overlay>
          <GurbaniPanel onClose={() => setPanel(null)} onOpenStage={() => setPanel('stage')} liveUrl={activeMode === 'live' && ps.playWhenReady ? liveUrlRef.current || undefined : undefined} />
        </Overlay>
      )}
      {panel === 'stage' && createPortal(
        <StageView
          onClose={() => setPanel(null)}
          isLive={activeMode === 'live' && ps.playWhenReady}
          liveUrl={liveUrlRef.current || undefined}
          ragi={duty.current?.ragi}
          slot={duty.current?.slot.label}
        />,
        document.body,
      )}
      {panel === 'settings' && <Overlay><SettingsPanel onClose={() => setPanel(null)} onCast={engine.showCastPicker ? () => engine.showCastPicker!().catch(() => toast('Cast is not available on this device', 'long')) : undefined} /></Overlay>}

      {/* Soft glow: a radial gradient instead of a 60px CSS blur (much cheaper to draw). */}
      <div className="absolute -top-16 left-1/2 -translate-x-1/2 w-72 h-72 rounded-full pointer-events-none"
        style={{ background: `radial-gradient(circle, ${recKind ? 'rgba(239,68,68,0.22)' : activeMode === 'live' ? 'rgba(245,158,11,0.14)' : 'rgba(59,130,246,0.2)'} 0%, transparent 65%)` }} />

      <div className="relative z-10 flex flex-col items-center w-full">

        {/* --- TOP ROW --- */}
        <div className="w-full flex justify-between items-center gap-2 mb-4">
          <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border shrink-0
            ${activeMode === 'live' ? 'bg-green-500/10 text-green-600 border-green-500/20' : activeMode === 'local' ? 'bg-blue-500/10 text-blue-600 border-blue-500/20' : 'bg-purple-500/10 text-purple-600 border-purple-500/20'}`}>
            {activeMode === 'live' ? <Radio className="w-3 h-3" /> : activeMode === 'local' ? <ListMusic className="w-3 h-3" /> : <Globe className="w-3 h-3" />}
            <span className="uppercase">{ps.isCasting ? 'Casting' : activeMode}</span>
          </div>
          <div className="flex gap-1.5 flex-wrap justify-end">
            {activeMode !== 'live' && <button onClick={playLive} className={iconBtn} aria-label="Back to live"><Radio className="w-5 h-5" /></button>}
            <button onClick={() => setPanel('favorites')} className={iconBtn} aria-label="Liked"><Heart className="w-5 h-5" /></button>
            <button onClick={() => setPanel('explorer')} className={iconBtn} aria-label="Search archive"><Search className="w-5 h-5" /></button>
            <button onClick={() => setPanel('recordings')} className={iconBtn} aria-label="Saved recordings"><ListMusic className="w-5 h-5" /></button>
            <button onClick={() => setPanel('gurbani')} className={iconBtn} aria-label="Gurbani"><BookOpen className="w-5 h-5" /></button>
            {engine.showCastPicker && (
              <button onClick={() => engine.showCastPicker!().catch(() => toast('Cast is not available on this device', 'long'))} className={`${iconBtn} ${ps.isCasting ? theme.colors.accent : ''}`} aria-label="Cast to TV">
                <Cast className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>

        {/* --- ARTWORK --- */}
        <div className="w-full flex flex-col items-center justify-center mb-4 relative">
          <div
            className={`relative w-44 h-44 sm:w-56 sm:h-56 [@media(max-height:680px)]:w-36 [@media(max-height:680px)]:h-36 rounded-3xl overflow-hidden shadow-2xl transition-shadow duration-1000 ${ps.isPlaying ? 'shadow-[0_0_40px_rgba(251,191,36,0.3)]' : ''}`}
            onTouchStart={(e) => { touchStartX.current = e.targetTouches[0].clientX; }}
            onTouchEnd={(e) => { const d = touchStartX.current - e.changedTouches[0].clientX; if (Math.abs(d) > 50) step(d > 0 ? 1 : -1); touchStartX.current = 0; }}
            onClick={onImageTap}
          >
            <img key={imageIndex} src={currentImage} alt="Darbar Sahib" className="w-full h-full object-cover animate-in fade-in" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent pointer-events-none" />
            {slideshowPaused && <div className="absolute top-2 right-2 bg-black/40 p-1.5 rounded-full"><Pause className="w-3 h-3 text-white/80" /></div>}
          </div>
          <div className="absolute -bottom-3 w-full flex justify-center z-10">
            {ps.reconnecting ? (
              <div className="flex items-center gap-2 bg-black/60 text-amber-300 px-3 py-1 rounded-full text-[10px] font-bold tracking-wider"><Loader2 className="w-3 h-3 animate-spin" /> RECONNECTING…</div>
            ) : loading ? (
              <div className={`flex items-center gap-2 ${theme.colors.accent} bg-black/50 px-3 py-1 rounded-full`}><Loader2 className="w-3 h-3 animate-spin" /><span className="text-[10px] font-bold tracking-wider">LOADING…</span></div>
            ) : !isOnline ? (
              <div className="flex items-center gap-2 bg-black/60 text-red-300 px-3 py-1 rounded-full text-[10px] font-bold"><WifiOff className="w-3 h-3" /> OFFLINE</div>
            ) : null}
          </div>
        </div>

        {/* --- TITLE --- */}
        <div className="w-full flex items-center gap-2 mb-2 px-1">
          <div className="flex-1 min-w-0">
            <ScrollingTitle text={title} className={`text-xl sm:text-2xl font-serif font-medium tracking-wide ${theme.colors.textMain}`} />
            <p className={`text-center text-[11px] uppercase tracking-[0.2em] opacity-80 mt-1 ${theme.colors.textSub}`}>
              {activeMode === 'live' ? 'Amritsar, Punjab' : activeMode === 'local' ? 'Saved Recording' : 'SGPC Archive'}
            </p>
          </div>
          <button onClick={toggleLike} className={`p-2 rounded-full ${theme.colors.hover}`} aria-label={liked ? 'Unlike' : 'Like'}>
            <Heart className={`w-6 h-6 ${liked ? 'fill-red-500 text-red-500' : theme.colors.textSub}`} />
          </button>
        </div>

        {/* --- RAGI ON DUTY (live) --- */}
        {activeMode === 'live' && (
          <button onClick={() => setPanel('duties')} className={`w-full mb-4 px-3 py-2 rounded-xl border flex items-center gap-3 text-left ${theme.colors.iconBg} ${theme.colors.cardBorder}`}>
            <CalendarClock className={`w-5 h-5 shrink-0 ${theme.colors.accent}`} />
            <div className="flex-1 min-w-0">
              {duty.current ? (
                <p className={`text-sm font-medium truncate ${theme.colors.textMain}`}>{duty.current.ragi}<span className={`font-normal ${theme.colors.textSub}`}> · {duty.current.slot.label}</span></p>
              ) : (
                <p className={`text-sm truncate ${theme.colors.textMain}`}>{duty.roster ? 'No kirtan duty right now' : duty.loading ? 'Loading duty list…' : 'Kirtan duty list'}</p>
              )}
              {duty.next && (
                <p className={`text-[11px] truncate ${theme.colors.textSub}`}>Next: {duty.next.ragi} at {formatLocalTime(duty.next.startsAt)}</p>
              )}
            </div>
            <ChevronRight className={`w-4 h-4 shrink-0 ${theme.colors.textSub}`} />
          </button>
        )}

        {/* --- SHABAD NOW (live) --- */}
        {activeMode === 'live' && (
          <ShabadNowCard
            session={shabadSession}
            theme={theme}
            onIdentify={() => {
              if (shabadSession.status === 'identifying' || shabadSession.status === 'following') { stopFollowing(); return; }
              if (!ps.playWhenReady) { toast('Play the live kirtan first'); return; }
              const s = getSettings();
              identifyOnce({ source: s.recognitionSource, streamUrl: liveUrlRef.current || undefined });
            }}
            onOpen={() => setPanel('gurbani')}
            onStage={() => setPanel('stage')}
          />
        )}

        {/* --- PROGRESS --- */}
        <div className="w-full px-1 mb-4">
          <div className={`flex justify-between text-[10px] font-medium mb-2 ${theme.colors.textSub}`}>
            <span className={activeMode === 'live' ? 'text-red-500 font-bold' : ''}>{activeMode === 'live' ? '● LIVE' : fmt(position)}</span>
            <span>{activeMode === 'live' ? (settings.lowDataMode ? 'LOW DATA · 24 kbps' : `${resolveLiveStream().kbps} kbps`) : fmt(ps.durationSec)}</span>
          </div>
          <div className="relative h-6 flex items-center">
            <input
              type="range" min={0} max={activeMode === 'live' ? 100 : ps.durationSec || 100} step={1}
              value={activeMode === 'live' ? 100 : position}
              disabled={activeMode === 'live'}
              aria-label="Seek"
              onChange={(e) => setDragValue(parseFloat(e.target.value))}
              onMouseUp={() => { if (dragValue != null) engine.seek(dragValue); setDragValue(null); }}
              onTouchEnd={() => { if (dragValue != null) engine.seek(dragValue); setDragValue(null); }}
              onKeyUp={() => { if (dragValue != null) engine.seek(dragValue); setDragValue(null); }}
              className={`w-full h-1.5 rounded-full appearance-none ${activeMode === 'live' ? 'cursor-not-allowed [&::-webkit-slider-thumb]:hidden' : `cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:${theme.colors.accentBg}`} ${theme.colors.sliderTrack}`}
            />
            <div className={`absolute left-0 h-1.5 rounded-full pointer-events-none ${activeMode === 'live' ? 'bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.5)]' : theme.colors.accentBg}`}
              style={{ width: activeMode === 'live' ? '100%' : `${ps.durationSec ? (position / ps.durationSec) * 100 : 0}%` }} />
          </div>
        </div>

        {/* --- RETRY BANNER --- */}
        {showRetry && (
          <button onClick={() => engine.retry()} className="w-full mb-4 py-2 rounded-xl bg-red-500/15 border border-red-500/30 text-red-400 text-sm font-medium flex items-center justify-center gap-2">
            <RefreshCw className="w-4 h-4" /> Stream interrupted · Tap to reconnect
          </button>
        )}

        {/* --- CONTROLS --- */}
        <div className="flex items-center justify-between w-full px-2">
          {activeMode === 'live' ? (
            <button onClick={cycleSleep} className={`flex flex-col items-center gap-1 w-12 ${sleepLeft ? theme.colors.accent : theme.colors.textSub}`} aria-label="Sleep timer">
              <Moon className="w-5 h-5" /> <span className="text-[10px]">{sleepLeft ? `${sleepLeft}m` : 'Sleep'}</span>
            </button>
          ) : (
            <button onClick={() => setLoopMode((l) => (l === 'off' ? 'all' : l === 'all' ? 'one' : 'off'))} className={`w-12 flex justify-center ${loopMode !== 'off' ? theme.colors.accent : theme.colors.textSub}`} aria-label="Repeat">
              {loopMode === 'one' ? <Repeat1 className="w-5 h-5" /> : <Repeat className="w-5 h-5" />}
            </button>
          )}

          {activeMode !== 'live' && <button onClick={() => engine.previous()} className={`p-2 ${theme.colors.textSub} rounded-full`} aria-label="Previous"><SkipBack className="w-7 h-7 fill-current" /></button>}

          <button onClick={togglePlay} className={`w-16 h-16 rounded-full flex items-center justify-center shadow-xl active:scale-95 transition-all ${theme.type === 'dark' ? 'bg-white text-black' : 'bg-black text-white'}`} aria-label={ps.playWhenReady ? 'Pause' : 'Play'}>
            {showRetry ? <RefreshCw className="w-7 h-7" /> : loading ? <Loader2 className="w-7 h-7 animate-spin" /> : ps.playWhenReady ? <Pause className="w-8 h-8 fill-current" /> : <Play className="w-8 h-8 fill-current ml-1" />}
          </button>

          {activeMode !== 'live' && <button onClick={() => engine.next()} className={`p-2 ${theme.colors.textSub} rounded-full`} aria-label="Next"><SkipForward className="w-7 h-7 fill-current" /></button>}

          <button
            onClick={() => (recKind === 'audio' ? stopRecording() : startAudioRecording())}
            disabled={activeMode === 'local' || recKind === 'status'}
            className={`flex flex-col items-center gap-1 w-12 ${activeMode === 'local' || recKind === 'status' ? 'opacity-30' : ''} ${recKind === 'audio' ? 'text-red-500' : theme.colors.textSub}`}
            aria-label={recKind === 'audio' ? 'Stop recording' : 'Record'}
          >
            {recKind === 'audio' ? <Square className="w-5 h-5 fill-current" /> : <Mic className="w-5 h-5" />}
            <span className="text-[10px]">{recKind === 'audio' ? fmt(recSeconds) : 'Rec'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/** Compact "which shabad is this" card under the ragi card. */
const ShabadNowCard: React.FC<{
  session: ReturnType<typeof useShabadSession>;
  theme: ReturnType<typeof useTheme>['theme'];
  onIdentify: () => void;
  onOpen: () => void;
  onStage: () => void;
}> = ({ session, theme, onIdentify, onOpen, onStage }) => {
  const busy = session.status === 'identifying' || session.status === 'following';
  const sure = session.shabad && isConfident(session);
  const line = session.lines?.[session.current];
  return (
    <div className={`w-full -mt-2 mb-4 px-3 py-2 rounded-xl border flex items-center gap-3 ${theme.colors.iconBg} ${theme.colors.cardBorder}`}>
      <button onClick={onIdentify} className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${busy ? 'bg-red-500 text-white' : `${theme.colors.accentBg} text-white`}`} aria-label={busy ? 'Stop listening' : 'Identify shabad'}>
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanSearch className="w-4 h-4" />}
      </button>
      <button onClick={onOpen} className="flex-1 min-w-0 text-left">
        {busy ? (
          <p className={`text-sm truncate ${theme.colors.textMain}`}>{progressText(session.progress)}</p>
        ) : line ? (
          <>
            <p className={`text-sm truncate ${theme.colors.textMain}`} lang="pa"><Gurmukhi text={line.gurmukhi} vishraam={false} larivaar={false} /></p>
            <p className={`text-[11px] truncate ${sure ? theme.colors.textSub : 'text-amber-500'}`}>
              {session.manual ? 'Chosen by you' : sure ? `${Math.round(session.confidence * 100)}% sure` : `Not sure (${Math.round(session.confidence * 100)}%) · tap to check`}
              {line.ang ? ` · Ang ${line.ang}` : ''}
            </p>
          </>
        ) : session.status === 'error' ? (
          <p className="text-sm truncate text-amber-500">{session.error === MIC_DENIED_MESSAGE ? 'Allow microphone to identify' : session.error}</p>
        ) : (
          <p className={`text-sm truncate ${theme.colors.textMain}`}>Which shabad is this?<span className={`text-[11px] ${theme.colors.textSub}`}> · tap to identify</span></p>
        )}
      </button>
      <button onClick={onStage} className={`p-1.5 rounded-lg shrink-0 ${theme.colors.textSub}`} aria-label="Show on TV or projector"><MonitorPlay className="w-5 h-5" /></button>
    </div>
  );
};

export default AudioPlayer;
