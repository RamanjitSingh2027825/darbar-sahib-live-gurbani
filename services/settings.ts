import { useEffect, useState } from 'react';

export type StreamQuality = 'auto' | 'high' | 'standard' | 'low';

/** What appears on the TV / projector / Gurbani screen. */
export interface DisplaySettings {
  transliteration: boolean;
  translationEn: boolean;
  teekaPa: boolean;
  nextLine: boolean;
  vishraam: boolean;
  larivaar: boolean;
  sourceInfo: boolean;
  ragiInfo: boolean;
  /** Cast the live kirtan as a video with the verses on it (works with any Chromecast). */
  chromecastVerses: boolean;
  background: 'black' | 'theme' | 'deep-blue';
  fontScale: number;
}

export interface AppSettings {
  streamQuality: StreamQuality;
  /** Low-data mode: lowest live bitrate, no slideshow/background downloads. */
  lowDataMode: boolean;
  /** Ragi names (as printed in the SGPC duty PDF) the user wants duty alerts for. */
  followedRagis: string[];
  /** Notify for every duty slot ("all"), only followed ragis, or never. */
  dutyAlerts: 'off' | 'followed' | 'all';
  alertMinutesBefore: number;

  display: DisplaySettings;
}

export const DEFAULT_DISPLAY: DisplaySettings = {
  transliteration: true,
  translationEn: true,
  teekaPa: false,
  nextLine: true,
  vishraam: true,
  larivaar: false,
  sourceInfo: true,
  ragiInfo: true,
  chromecastVerses: true,
  background: 'black',
  fontScale: 1,
};

const KEY = 'darbar_settings_v1';
const DEFAULTS: AppSettings = {
  streamQuality: 'auto',
  lowDataMode: false,
  followedRagis: [],
  dutyAlerts: 'off',
  alertMinutesBefore: 10,
  display: DEFAULT_DISPLAY,
};

export const getSettings = (): AppSettings => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const merged: AppSettings = { ...DEFAULTS, ...saved, display: { ...DEFAULT_DISPLAY, ...(saved.display || {}) } };
    return merged;
  } catch {
    return DEFAULTS;
  }
};

export const updateSettings = (patch: Partial<AppSettings>) => {
  const next = { ...getSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent('settings-changed', { detail: next }));
  return next;
};

export const useSettings = (): [AppSettings, (p: Partial<AppSettings>) => void] => {
  const [s, setS] = useState(getSettings);
  useEffect(() => {
    const h = (e: Event) => setS((e as CustomEvent<AppSettings>).detail);
    window.addEventListener('settings-changed', h);
    return () => window.removeEventListener('settings-changed', h);
  }, []);
  return [s, updateSettings];
};
