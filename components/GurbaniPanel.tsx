import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Search, Mic, Radio, MonitorPlay, ChevronLeft, Loader2, AlertCircle, Sparkles, BookOpen } from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { useSettings } from '../services/settings';
import { Corpus, SearchHit, detectSearchMode, loadCorpus, search, shabadInfo, transliterate } from '../services/gurbani';
import { identifyOnce, selectShabad, stopFollowing, useShabadSession, setCurrentLine, isConfident } from '../services/shabadSession';
import { ENGINE_INFO, MIC_DENIED_MESSAGE, openAppSettings } from '../services/recognition';
import { GurbaniLineView, Gurmukhi } from './GurbaniText';

interface Props {
  onClose: () => void;
  onOpenStage: () => void;
  /** Live stream URL when the live kirtan is playing. */
  liveUrl?: string;
}

const MODE_HINT: Record<string, string> = {
  'first-letters': 'First letters',
  words: 'Words',
  ang: 'Ang',
};

export const progressText = (p?: { phase: string; seconds?: number; total?: number; detail?: string; window?: number }) => {
  if (!p) return '';
  const win = p.window && p.window > 1 ? ` · try ${p.window}` : '';
  switch (p.phase) {
    case 'listening': return `Listening${p.detail ? ` ${p.detail}` : ''} ${p.seconds ?? 0}/${p.total ?? 15}s${win}`;
    case 'transcribing': return `Understanding the words${win}`;
    case 'matching': return 'Finding the shabad';
    case 'downloading-model': return `Downloading speech model ${p.detail ?? ''}`;
    default: return p.detail || 'Preparing';
  }
};

const GurbaniPanel: React.FC<Props> = ({ onClose, onOpenStage, liveUrl }) => {
  const { theme } = useTheme();
  const [settings] = useSettings();
  const session = useShabadSession();
  const [corpus, setCorpus] = useState<Corpus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'search' | 'shabad'>(session.shabad ? 'shabad' : 'search');
  const activeRef = useRef<HTMLDivElement>(null);

  useEffect(() => { loadCorpus().then(setCorpus).catch((e) => setLoadError(String(e?.message || e))); }, []);

  const hits: SearchHit[] = useMemo(() => (corpus && query.trim() ? search(corpus, query) : []), [corpus, query]);
  const mode = detectSearchMode(query);

  // Jump to the shabad view whenever recognition finds something.
  useEffect(() => { if (session.shabad && session.status !== 'identifying') setView('shabad'); }, [session.shabad?.index, session.status]);
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [session.current, view]);

  const source = settings.recognitionSource === 'live' && liveUrl ? 'live' : 'mic';
  const busy = session.status === 'identifying';
  const identify = () => {
    if (busy) { stopFollowing(); return; }
    identifyOnce({ source, streamUrl: liveUrl });
  };

  const panel = `border ${theme.colors.cardBg} ${theme.colors.cardBorder}`;
  const confident = isConfident(session);

  return (
    <div className={`absolute inset-0 z-50 flex flex-col animate-in fade-in ${theme.colors.appBg} ${theme.colors.textMain}`}>
      <div className={`pt-safe px-4 pb-3 border-b ${theme.colors.cardBg} ${theme.colors.cardBorder}`}>
        <div className="flex items-center justify-between gap-2 pt-3">
          {view === 'shabad' ? (
            <button onClick={() => setView('search')} className={`p-2 -ml-2 rounded-full ${theme.colors.textSub}`} aria-label="Back to search"><ChevronLeft className="w-5 h-5" /></button>
          ) : <BookOpen className={`w-5 h-5 ${theme.colors.accent}`} />}
          <h2 className="text-lg font-bold flex-1">Gurbani</h2>
          {view === 'shabad' && session.shabad && (
            <button onClick={onOpenStage} className={`px-3 py-2 rounded-full text-xs font-bold flex items-center gap-1.5 text-white ${theme.colors.accentBg}`}>
              <MonitorPlay className="w-4 h-4" /> Show on TV
            </button>
          )}
          <button onClick={onClose} className={`p-2 rounded-full ${theme.colors.iconBg} ${theme.colors.textSub}`} aria-label="Close"><X className="w-5 h-5" /></button>
        </div>

        {view === 'search' && (
          <div className="mt-3 space-y-2">
            <div className={`flex items-center gap-2 rounded-xl px-3 ${panel}`}>
              <Search className={`w-4 h-4 shrink-0 ${theme.colors.textSub}`} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ਹਮਨ · hmn · words · Ang"
                className="flex-1 bg-transparent py-3 outline-none text-base"
                lang="pa"
                aria-label="Search Gurbani"
              />
              {query && <span className={`text-[10px] uppercase tracking-wider ${theme.colors.textSub}`}>{MODE_HINT[mode]}</span>}
            </div>
            <button onClick={identify} className={`w-full flex items-center gap-3 rounded-xl px-3 py-3 text-left ${panel}`}>
              <span className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${busy ? 'bg-red-500 text-white animate-pulse' : `${theme.colors.accentBg} text-white`}`}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : source === 'live' ? <Radio className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold">
                  {busy ? progressText(session.progress) : source === 'live' ? 'Which shabad is playing?' : 'Recite a line to find it'}
                </span>
                <span className={`block text-[11px] truncate ${theme.colors.textSub}`}>
                  {busy ? 'Tap to stop' : `${ENGINE_INFO[settings.recognitionEngine].label} · ${settings.listenSeconds}s`}
                  {!busy && settings.recognitionSource === 'live' && !liveUrl ? ' · play Live to use the stream' : ''}
                </span>
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
        {loadError && <p className="p-4 text-sm text-red-400">Could not load Gurbani: {loadError}</p>}
        {!corpus && !loadError && <p className={`p-6 text-sm flex items-center gap-2 ${theme.colors.textSub}`}><Loader2 className="w-4 h-4 animate-spin" /> Loading Gurbani…</p>}

        {session.status === 'error' && session.error && view === 'search' && (
          <div className="m-4 p-3 rounded-xl border border-red-500/30 bg-red-500/10 text-sm flex gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div>
              <p>{session.error}</p>
              {session.error === MIC_DENIED_MESSAGE && (
                <button onClick={() => openAppSettings()} className="mt-2 px-3 py-1.5 rounded-lg bg-red-500/20 text-xs font-semibold">Open app settings</button>
              )}
              {session.heard && <p className={`mt-1 text-xs ${theme.colors.textSub}`}>Heard: “{session.heard}”</p>}
            </div>
          </div>
        )}

        {view === 'search' && corpus && (
          <div className="p-3 space-y-2">
            {!query && !session.candidates.length && (
              <div className={`p-4 rounded-xl text-sm space-y-2 ${panel}`}>
                <p className="font-semibold">Search Gurbani</p>
                <ul className={`text-xs space-y-1 ${theme.colors.textSub}`}>
                  <li>First letters: <span lang="pa">ਹਮਨ</span> or <b>hmn</b></li>
                  <li>Words: <span lang="pa">ਸਭਿ ਗੁਣ ਤੇਰੇ</span></li>
                  <li>Ang number: <b>673</b></li>
                </ul>
                <p className={`text-[10px] pt-1 ${theme.colors.textSub}`}>{corpus.meta.credit}</p>
              </div>
            )}
            {session.candidates.length > 0 && !query && (
              <div className="space-y-2">
                <p className={`text-xs px-1 flex items-center gap-1 ${theme.colors.textSub}`}><Sparkles className="w-3 h-3" /> Not sure yet. Is it one of these?</p>
                {session.candidates.map((c) => (
                  <button key={c.shabad.index} onClick={() => { selectShabad(c.shabad.index); setView('shabad'); }} className={`w-full text-left p-3 rounded-xl ${panel}`}>
                    <p className="text-base" lang="pa"><Gurmukhi text={c.firstLine} vishraam={false} larivaar={false} /></p>
                    <p className={`text-[11px] mt-1 ${theme.colors.textSub}`}>{Math.round(c.confidence * 100)}% · {c.shabad.sourceName}</p>
                  </button>
                ))}
              </div>
            )}
            {hits.map((h) => {
              const info = shabadInfo(corpus, h.shabad);
              const ang = corpus.angs[h.line];
              return (
                <button key={h.shabad} onClick={() => { selectShabad(h.shabad, h.line); setView('shabad'); }} className={`w-full text-left p-3 rounded-xl ${panel}`}>
                  <p className="text-base leading-relaxed" lang="pa"><Gurmukhi text={corpus.lines[h.line]} vishraam={false} larivaar={false} /></p>
                  <p className={`text-[11px] mt-1 truncate ${theme.colors.textSub}`}>{transliterate(corpus.lines[h.line])}</p>
                  <p className={`text-[10px] mt-1 uppercase tracking-wider ${theme.colors.textSub}`}>
                    {info.sourceName}{ang ? ` · Ang ${ang}` : ''}{info.author ? ` · ${info.author}` : ''}
                  </p>
                </button>
              );
            })}
            {query && corpus && !hits.length && <p className={`p-4 text-sm ${theme.colors.textSub}`}>No match. Try fewer letters.</p>}
          </div>
        )}

        {view === 'shabad' && session.shabad && session.lines && (
          <div className="p-3 pb-10">
            <div className={`px-3 pb-3 text-[11px] uppercase tracking-wider flex flex-wrap gap-x-2 ${theme.colors.textSub}`}>
              <span>{session.shabad.sourceName}</span>
              {session.lines[0]?.ang ? <span>· Ang {session.lines[0].ang}</span> : null}
              {session.shabad.section ? <span>· {session.shabad.section}</span> : null}
              {session.shabad.author ? <span>· {session.shabad.author}</span> : null}
              {!session.manual && <span className={confident ? 'text-emerald-400' : 'text-amber-400'}>· {Math.round(session.confidence * 100)}% sure</span>}
            </div>
            {session.lines.map((l, i) => (
              <div key={l.index} ref={i === session.current ? activeRef : undefined}>
                <GurbaniLineView line={l} display={settings.display} variant="list" active={i === session.current} onClick={() => setCurrentLine(i)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default GurbaniPanel;
