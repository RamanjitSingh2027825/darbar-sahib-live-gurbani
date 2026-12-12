/**
 * The shabad currently on screen, shared by the player card, the Gurbani panel, the
 * full-screen TV/projector view and the second-screen (HDMI / wireless display) output.
 *
 * Two ways a shabad gets here:
 *  - recognised from audio (identify once, or "follow" which keeps listening), or
 *  - chosen by hand from search (then recognition never replaces it until resumed).
 */
import { useEffect, useState } from 'react';
import { Corpus, GurbaniLine, ShabadInfo, getShabadLines, loadCorpus, shabadInfo } from './gurbani';
import { IdentifyOptions, Progress, MIC_DENIED_MESSAGE, RecognitionError, cancelRecognition, identifyShabad } from './recognition';
import { getSettings } from './settings';
import { ShabadMatcher, createMatcher } from './shabadMatcher';

export type SessionStatus = 'idle' | 'identifying' | 'following' | 'error';

export interface SessionState {
  status: SessionStatus;
  progress?: Progress;
  error?: string;
  shabad?: ShabadInfo;
  lines?: GurbaniLine[];
  /** Index into `lines` of the line being sung (or selected). */
  current: number;
  confidence: number;
  /** Chosen by hand: shown regardless of confidence, not replaced by recognition. */
  manual: boolean;
  /** Last transcript (for "what did it hear?"). */
  heard?: string;
  /** Other possibilities when not confident. */
  candidates: { shabad: ShabadInfo; firstLine: string; confidence: number }[];
}

let state: SessionState = { status: 'idle', current: 0, confidence: 0, manual: false, candidates: [] };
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

/** Is this result good enough to put on a shared screen? */
export const isConfident = (s: SessionState = state) => s.manual || s.confidence >= getSettings().display.minConfidence;

const showShabad = async (shabad: number, line: number | undefined, confidence: number, manual: boolean) => {
  const c = await getCorpus();
  const info = shabadInfo(c, shabad);
  const sameShabad = state.shabad?.index === shabad && state.lines;
  const lines = sameShabad ? state.lines! : await getShabadLines(c, shabad);
  const current = line !== undefined ? Math.max(0, lines.findIndex((l) => l.index === line)) : sameShabad ? state.current : 0;
  set({ shabad: info, lines, current, confidence, manual, candidates: [] });
};

/** Pick a shabad by hand (from search, or from the candidates list). */
export const selectShabad = (shabad: number, line?: number) => showShabad(shabad, line, 1, true);

export const setCurrentLine = (i: number) => {
  if (!state.lines) return;
  set({ current: Math.max(0, Math.min(state.lines.length - 1, i)) });
};

export const clearShabad = () => set({ shabad: undefined, lines: undefined, current: 0, confidence: 0, manual: false, candidates: [] });

const describeCandidates = async (ids: { shabad: number; confidence: number }[]) => {
  const c = await getCorpus();
  return ids.map(({ shabad, confidence }) => {
    const info = shabadInfo(c, shabad);
    return { shabad: info, firstLine: c.lines[info.firstLine], confidence };
  });
};

let controller: AbortController | null = null;
let followMatcher: ShabadMatcher | null = null;

const errorText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return m.includes('MIC_DENIED') ? MIC_DENIED_MESSAGE : m;
};

/** One-off identification (a "What is this shabad?" tap). */
export const identifyOnce = async (o: Pick<IdentifyOptions, 'source' | 'streamUrl'>) => {
  stopFollowing();
  controller = new AbortController();
  set({ status: 'identifying', error: undefined, progress: { phase: 'loading' }, candidates: [] });
  try {
    const r = await identifyShabad({ ...o, signal: controller.signal, onProgress: (p) => set({ progress: p }) });
    set({ heard: r.transcripts.join(' … ') });
    if (!r.match) {
      set({ status: 'error', error: r.transcripts.length ? 'Could not match what was heard to a shabad' : 'Nothing recognisable was heard' });
      return;
    }
    await showShabad(r.match.shabad, r.match.line, r.match.confidence, false);
    const candidates = r.match.confidence < getSettings().display.minConfidence ? await describeCandidates([{ shabad: r.match.shabad, confidence: r.match.confidence }, ...r.match.runnersUp]) : [];
    set({ status: 'idle', progress: undefined, candidates });
  } catch (e) {
    if (isCancel(e)) set({ status: 'idle', progress: undefined });
    else set({ status: 'error', error: errorText(e), progress: undefined });
  } finally {
    controller = null;
  }
};

/**
 * Keeps listening to the live stream window after window: identifies the shabad, then
 * follows the line being sung, and moves to a new shabad once the evidence for it is
 * strong (evidence from older windows fades, so a change is picked up in ~2 windows).
 */
export const startFollowing = async (getStreamUrl: () => string | undefined) => {
  if (state.status === 'following') return;
  stopFollowing();
  const ctl = new AbortController();
  controller = ctl;
  // Its own matcher, so evidence carries over between windows (the index is shared).
  followMatcher = followMatcher ?? createMatcher(await getCorpus());
  set({ status: 'following', error: undefined, progress: { phase: 'loading' } });
  let failures = 0;
  while (!ctl.signal.aborted) {
    try {
      const url = getStreamUrl();
      if (!url) throw new RecognitionError('Start the live kirtan first');
      const r = await identifyShabad({
        source: 'live', streamUrl: url, maxWindows: 1, matcher: followMatcher, signal: ctl.signal,
        onProgress: (p) => !ctl.signal.aborted && set({ progress: p }),
      });
      failures = 0;
      if (r.transcripts.length) set({ heard: r.transcripts[0] });
      const m = r.match;
      if (!m || state.manual) continue;
      const min = getSettings().display.minConfidence;
      if (m.shabad === state.shabad?.index) {
        // Same shabad: follow the line, and keep confidence fresh.
        await showShabad(m.shabad, m.line, Math.max(m.confidence, state.confidence * 0.9), false);
      } else if (m.confidence >= min || !state.shabad) {
        await showShabad(m.shabad, m.line, m.confidence, false);
      } else if (state.shabad) {
        // Another shabad is gaining evidence but is not there yet: lower our confidence.
        set({ confidence: state.confidence * 0.8 });
      }
    } catch (e) {
      if (ctl.signal.aborted || isCancel(e)) break;
      failures++;
      set({ error: errorText(e) });
      if (failures >= 3) { set({ status: 'error' }); break; }
      await new Promise((res) => setTimeout(res, 3000));
    }
  }
  if (controller === ctl) controller = null;
  if ((getSession().status as SessionStatus) === 'following') set({ status: 'idle', progress: undefined });
};

export const stopFollowing = () => {
  controller?.abort();
  controller = null;
  cancelRecognition();
  if (state.status === 'following' || state.status === 'identifying') set({ status: 'idle', progress: undefined });
};

/** Hand control back to recognition after a manual choice. */
export const resumeAuto = () => set({ manual: false });

function isCancel(e: unknown): boolean {
  const x = e as { code?: string; message?: string };
  return x?.code === 'cancelled' || x?.message === 'cancelled';
}
