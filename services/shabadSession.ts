/**
 * The shabad currently presented, shared by the player card, the Gurbani panel, the
 * full-screen TV/projector view, the second screen (HDMI / wireless display) and the
 * Chromecast verse video. A shabad is chosen by hand from search; the operator then
 * moves line by line.
 */
import { useEffect, useState } from 'react';
import { Corpus, GurbaniLine, ShabadInfo, getShabadLines, loadCorpus, shabadInfo } from './gurbani';

export interface SessionState {
  shabad?: ShabadInfo;
  lines?: GurbaniLine[];
  /** Index into `lines` of the line on screen. */
  current: number;
}

let state: SessionState = { current: 0 };
const listeners = new Set<(s: SessionState) => void>();
const set = (patch: Partial<SessionState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l(state));
};
export const getSession = () => state;
export const subscribeSession = (cb: (s: SessionState) => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export const useShabadSession = () => {
  const [s, setS] = useState(state);
  useEffect(() => subscribeSession(setS), []);
  return s;
};

let corpus: Corpus | null = null;
const getCorpus = async () => (corpus ??= await loadCorpus());

/** Present a shabad (from search), optionally starting at a given line. */
export const selectShabad = async (shabad: number, line?: number) => {
  const c = await getCorpus();
  const info = shabadInfo(c, shabad);
  const lines = await getShabadLines(c, shabad);
  const current = line !== undefined ? Math.max(0, lines.findIndex((l) => l.index === line)) : 0;
  set({ shabad: info, lines, current });
};

export const setCurrentLine = (i: number) => {
  if (!state.lines) return;
  set({ current: Math.max(0, Math.min(state.lines.length - 1, i)) });
};

export const clearShabad = () => set({ shabad: undefined, lines: undefined, current: 0 });
