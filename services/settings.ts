import { useEffect, useState } from 'react';

export type StreamQuality = 'auto' | 'high' | 'standard' | 'low';

export interface AppSettings {
  streamQuality: StreamQuality;
  /** Low-data mode: lowest live bitrate, no slideshow/background downloads. */
  lowDataMode: boolean;
  /** Ragi names (as printed in the SGPC duty PDF) the user wants duty alerts for. */
  followedRagis: string[];
  /** Notify for every duty slot ("all"), only followed ragis, or never. */
  dutyAlerts: 'off' | 'followed' | 'all';
  alertMinutesBefore: number;
}

const KEY = 'darbar_settings_v1';
const DEFAULTS: AppSettings = {
  streamQuality: 'auto',
  lowDataMode: false,
  followedRagis: [],
  dutyAlerts: 'off',
  alertMinutesBefore: 10,
};

export const getSettings = (): AppSettings => {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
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
