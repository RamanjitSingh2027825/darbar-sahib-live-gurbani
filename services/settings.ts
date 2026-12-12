import { useEffect, useState } from 'react';

export type StreamQuality = 'auto' | 'high' | 'standard' | 'low';

/** A: Android speech (light, default) · B: Whisper on this phone · C: Whisper on your server. */
export type RecognitionEngine = 'android' | 'whisper-device' | 'whisper-server';
/** Listen to the live kirtan stream automatically (default) or to the user reciting. */
export type RecognitionSource = 'live' | 'mic';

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
  /** Only put a recognised shabad on screen at or above this confidence (0–1). */
  minConfidence: number;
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

  recognitionEngine: RecognitionEngine;
  recognitionSource: RecognitionSource;
  /** Seconds per listening window (never less than 15). */
  listenSeconds: number;
  /** Whisper model for engine B (Hugging Face id, ONNX). */
  whisperDeviceModel: string;
  /** Engine C endpoint, e.g. https://you-darbar.hf.space/transcribe */
  whisperServerUrl: string;
  whisperServerKey: string;
  /** Model name sent to OpenAI-compatible endpoints (ignored by server/app.py). */
  whisperServerModel: string;
  /** Keep identifying and following lines while the TV/projector view is open. */
  autoFollow: boolean;
  display: DisplaySettings;
}

export const MIN_LISTEN_SECONDS = 15;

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
  minConfidence: 0.7,
};

const KEY = 'darbar_settings_v1';
const DEFAULTS: AppSettings = {
  streamQuality: 'auto',
  lowDataMode: false,
  followedRagis: [],
  dutyAlerts: 'off',
  alertMinutesBefore: 10,
  recognitionEngine: 'android',
  recognitionSource: 'live',
  listenSeconds: MIN_LISTEN_SECONDS,
  whisperDeviceModel: 'onnx-community/whisper-base',
  whisperServerUrl: '',
  whisperServerKey: '',
  whisperServerModel: 'whisper-large-v3-turbo',
  autoFollow: true,
  display: DEFAULT_DISPLAY,
};

export const getSettings = (): AppSettings => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const merged: AppSettings = { ...DEFAULTS, ...saved, display: { ...DEFAULT_DISPLAY, ...(saved.display || {}) } };
    merged.listenSeconds = Math.max(MIN_LISTEN_SECONDS, Math.min(60, Number(merged.listenSeconds) || MIN_LISTEN_SECONDS));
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
