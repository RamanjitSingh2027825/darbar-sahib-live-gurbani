import { getSettings, StreamQuality } from './settings';

// SGPC live streams (Shoutcast, MP3). Source: sgpc.net "Live Kirtan" pages.
export const LIVE_STREAMS: Record<Exclude<StreamQuality, 'auto'>, { url: string; kbps: number; label: string }> = {
  high: { url: 'https://live.sgpc.net:8443/;', kbps: 128, label: 'High (128 kbps)' },
  standard: { url: 'https://live.sgpc.net:8442/;', kbps: 40, label: 'Standard (40 kbps)' },
  low: { url: 'https://live.sgpc.net:8444/;', kbps: 24, label: 'Low data (24 kbps)' },
};

export const HUKAMNAMA_AUDIO_URL = 'https://hs.sgpc.net/uploadhukamnama/hukamnama.mp3';
export const KATHA_AUDIO_URL = 'https://hs.sgpc.net/uploadkatha/katha.mp3';

export const isLiveUrl = (url: string) => Object.values(LIVE_STREAMS).some((s) => s.url === url);

/** Picks a live bitrate from settings and, for "auto", the current connection. */
export const resolveLiveQuality = (): Exclude<StreamQuality, 'auto'> => {
  const { streamQuality, lowDataMode } = getSettings();
  if (lowDataMode) return 'low';
  if (streamQuality !== 'auto') return streamQuality;
  const conn = (navigator as any).connection;
  if (conn?.saveData) return 'low';
  const type: string | undefined = conn?.effectiveType;
  if (type === 'slow-2g' || type === '2g') return 'low';
  if (type === '3g') return 'standard';
  return 'high';
};

export const resolveLiveStream = () => LIVE_STREAMS[resolveLiveQuality()];
