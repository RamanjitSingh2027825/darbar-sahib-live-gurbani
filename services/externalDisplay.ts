/**
 * Mirrors the shabad session onto a second screen (HDMI / wireless display) through the
 * native ExternalDisplay plugin, and onto Chromecast through the media title.
 * The same "only when sure" rule as the in-app stage applies.
 */
import { useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin, PluginListenerHandle } from '@capacitor/core';
import { displayWords, transliterate } from './gurbani';
import { getSettings, useSettings } from './settings';
import { isConfident, useShabadSession } from './shabadSession';
import { PAUSE_COLORS } from '../components/GurbaniText';

interface ExternalDisplayPlugin {
  getDisplays(): Promise<{ count: number; names: string[]; showing: boolean }>;
  update(o: Record<string, unknown>): Promise<{ shown: boolean }>;
  hide(): Promise<void>;
  addListener(e: 'displaysChanged', cb: (d: { count: number; names: string[] }) => void): Promise<PluginListenerHandle>;
}
const External = registerPlugin<ExternalDisplayPlugin>('ExternalDisplay');

export const useExternalDisplays = () => {
  const [info, setInfo] = useState<{ count: number; names: string[] }>({ count: 0, names: [] });
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let sub: PluginListenerHandle | undefined;
    External.getDisplays().then(setInfo).catch(() => {});
    External.addListener('displaysChanged', setInfo).then((s) => { sub = s; });
    return () => { sub?.remove(); };
  }, []);
  return info;
};

const BG: Record<string, string> = { black: '#000000', 'deep-blue': '#07101F', theme: '#0B1221' };

interface Options {
  enabled: boolean;
  isLive: boolean;
  ragi?: string;
  slot?: string;
  /** Called with a short Gurmukhi line for the cast/notification title (or undefined to restore). */
  onTitle?: (title: string | undefined) => void;
}

/** Keeps the second screen (and cast title) in step with the session. */
export const useGurbaniOutputs = ({ enabled, isLive, ragi, slot, onTitle }: Options) => {
  const session = useShabadSession();
  const [settings] = useSettings();
  const displays = useExternalDisplays();
  const lastTitle = useRef<string | undefined>();

  useEffect(() => {
    const d = settings.display;
    const confident = !!session.shabad && !!session.lines && isConfident(session);
    const line = confident ? session.lines![session.current] : undefined;
    const next = confident ? session.lines![session.current + 1] : undefined;

    // Chromecast / notification title: the first words of the line being sung.
    const title = enabled && line ? displayWords(line.gurmukhi).map((w) => w.text).join(' ').replace(/[॥੦-੯]+/g, '').trim() : undefined;
    if (title !== lastTitle.current) {
      lastTitle.current = title;
      onTitle?.(title);
    }

    // Always send on Android: the plugin draws on an HDMI / wireless display and also
    // forwards to a Chromecast running our receiver (it ignores what isn't connected).
    if (!Capacitor.isNativePlatform()) return;
    if (!enabled) { External.hide().catch(() => {}); return; }
    const footer = d.sourceInfo && confident && session.shabad
      ? [session.shabad.sourceName, line?.ang ? `Ang ${line.ang}` : '', session.shabad.section, session.shabad.author].filter(Boolean).join(' · ')
      : '';
    const payload = line
      ? {
          mode: 'shabad',
          words: displayWords(line.gurmukhi),
          larivaar: d.larivaar,
          heavyPause: d.vishraam ? PAUSE_COLORS.heavy : '',
          lightPause: d.vishraam ? PAUSE_COLORS.light : '',
          translit: d.transliteration ? transliterate(line.gurmukhi) : '',
          en: d.translationEn ? line.en || '' : '',
          pa: d.teekaPa ? line.pa || '' : '',
          next: d.nextLine && next ? next.gurmukhi.replace(/[;.,]/g, '') : '',
          footer,
        }
      : { mode: 'idle', gurmukhi: 'ੴ', translit: '', en: '', pa: '', next: 'ਸ੍ਰੀ ਹਰਿਮੰਦਰ ਸਾਹਿਬ', footer: '' };
    External.update({
      ...payload,
      ragi: d.ragiInfo && isLive ? [ragi || 'Live Kirtan', slot, 'Sri Harmandir Sahib'].filter(Boolean).join(' · ') : '',
      fontScale: d.fontScale,
      chromecastVerses: d.chromecastVerses,
      background: BG[d.background] || '#000000',
      accent: '#FBBF24',
    }).catch(() => {});
  }, [enabled, session, settings.display, displays.count, isLive, ragi, slot]);

  // Stop drawing when the feature is turned off or the component goes away.
  useEffect(() => () => { if (Capacitor.isNativePlatform()) External.hide().catch(() => {}); }, []);

  return displays;
};

export const minConfidenceLabel = () => `${Math.round(getSettings().display.minConfidence * 100)}%`;
