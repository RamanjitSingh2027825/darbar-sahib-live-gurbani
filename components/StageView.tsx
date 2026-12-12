/**
 * Full-screen Gurbani for a TV, projector or Android TV ("stage").
 *
 * Design rules (Gurbani on a shared screen):
 *  - Gurmukhi is always the largest element; nothing ever covers it.
 *  - Only show a recognised shabad when recognition is sure (Settings → confidence);
 *    otherwise a calm waiting screen. Wrong Gurbani in front of the sangat is worse than none.
 *  - No toasts, player controls, recording badges or flashy animation on the stage;
 *    lines change with a gentle cross-fade. Controls appear only on touch / remote and hide.
 *  - Black background by default: best contrast on projectors and no glare in a dark hall.
 *  - The text is shown exactly as in the Shabad OS database; vishraam is only colour.
 */
import React, { useEffect, useRef, useState } from 'react';
import { X, ChevronLeft, ChevronRight, Radio, Pause, Play, Type, Hand } from 'lucide-react';
import { useSettings, DisplaySettings } from '../services/settings';
import { useShabadSession, isConfident, setCurrentLine, startFollowing, stopFollowing, resumeAuto, SessionState } from '../services/shabadSession';
import { GurbaniLineView, Gurmukhi } from './GurbaniText';
import { progressText } from './GurbaniPanel';

interface Props {
  onClose: () => void;
  liveUrl?: string;
  ragi?: string;
  slot?: string;
  isLive: boolean;
}

const BACKGROUNDS: Record<DisplaySettings['background'], string> = {
  black: '#000000',
  'deep-blue': '#07101f',
  theme: '',
};

const StageView: React.FC<Props> = ({ onClose, liveUrl, ragi, slot, isLive }) => {
  const [settings, update] = useSettings();
  const d = settings.display;
  const session = useShabadSession();
  const [controls, setControls] = useState(true);
  const hideTimer = useRef<number>();
  const urlRef = useRef(liveUrl);
  urlRef.current = liveUrl;

  const poke = () => {
    setControls(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControls(false), 3500);
  };
  useEffect(() => { poke(); return () => window.clearTimeout(hideTimer.current); }, []);

  // Live + auto-follow: keep listening while the stage is open.
  const following = session.status === 'following';
  useEffect(() => {
    if (isLive && settings.autoFollow && settings.recognitionSource === 'live' && !session.manual) {
      startFollowing(() => urlRef.current);
    }
    return () => stopFollowing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive]);

  // TV remote / keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      poke();
      if (!session.lines) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); setCurrentLine(session.current + 1); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); setCurrentLine(session.current - 1); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [session.current, session.lines]);

  const show = !!session.shabad && !!session.lines && isConfident(session);
  const line = show ? session.lines![session.current] : undefined;
  const next = show ? session.lines![session.current + 1] : undefined;
  const bg = BACKGROUNDS[d.background];

  return (
    <div className={`fixed inset-0 z-[60] text-white select-none overflow-hidden ${bg ? '' : 'bg-gradient-to-b from-[#0b1221] to-black'}`}
         style={bg ? { background: bg } : undefined} onPointerDown={poke} onPointerMove={poke}>

      {/* Gurbani */}
      <div className="absolute inset-0 flex flex-col items-center justify-center px-[6vw] pb-[10vh]">
        {line ? (
          <div key={line.index} className="w-full max-w-[90vw] animate-in fade-in duration-700 space-y-[3vh]">
            <GurbaniLineView line={line} display={d} variant="stage" />
            {d.nextLine && next && (
              <p className="text-center text-white/35 pt-[2vh]" style={{ fontSize: `calc(min(2.6vw, 3.8vh) * ${d.fontScale})` }}>
                <Gurmukhi text={next.gurmukhi} vishraam={false} larivaar={d.larivaar} />
              </p>
            )}
          </div>
        ) : (
          <IdleScreen session={session} isLive={isLive} following={following} />
        )}
      </div>

      {/* Footer: source & who is singing. Small and low-contrast. */}
      <div className="absolute inset-x-0 bottom-0 pb-[3vh] px-[4vw] flex items-end justify-between gap-4 text-white/45" style={{ fontSize: 'min(1.6vw, 2.4vh)' }}>
        <div className="min-w-0 truncate">
          {d.sourceInfo && show && session.shabad && (
            <span>{session.shabad.sourceName}{line?.ang ? ` · Ang ${line.ang}` : ''}{session.shabad.section ? ` · ${session.shabad.section}` : ''}{session.shabad.author ? ` · ${session.shabad.author}` : ''}</span>
          )}
        </div>
        {d.ragiInfo && isLive && (
          <div className="text-right shrink-0">
            <span className="text-amber-300/80">{ragi || 'Live Kirtan'}</span>
            <span>{slot ? ` · ${slot}` : ''} · Sri Harmandir Sahib</span>
          </div>
        )}
      </div>

      {/* Controls: appear on touch/remote, then hide. */}
      <div className={`absolute inset-x-0 top-0 p-4 flex items-center justify-between gap-2 transition-opacity duration-500 ${controls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
        <button onClick={onClose} className="p-3 rounded-full bg-white/10 backdrop-blur-none" aria-label="Close"><X className="w-6 h-6" /></button>
        <div className="flex items-center gap-2 text-sm">
          {isLive && (
            <button onClick={() => (following ? stopFollowing() : (resumeAuto(), startFollowing(() => urlRef.current)))}
                    className={`px-4 py-2 rounded-full flex items-center gap-2 ${following ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10'}`}>
              {following ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {following ? (session.progress ? progressText(session.progress) : 'Following live') : 'Follow live'}
            </button>
          )}
          {session.manual && isLive && (
            <span className="px-3 py-2 rounded-full bg-white/10 flex items-center gap-1 text-white/70"><Hand className="w-4 h-4" /> Chosen by hand</span>
          )}
          <button onClick={() => update({ display: { ...d, fontScale: d.fontScale >= 1.3 ? 0.85 : +(d.fontScale + 0.15).toFixed(2) } })}
                  className="p-3 rounded-full bg-white/10" aria-label="Text size"><Type className="w-5 h-5" /></button>
        </div>
      </div>
      {show && (
        <>
          <button onClick={() => setCurrentLine(session.current - 1)} className={`absolute left-2 top-1/2 -translate-y-1/2 p-4 rounded-full bg-white/5 transition-opacity ${controls ? 'opacity-100' : 'opacity-0'}`} aria-label="Previous line"><ChevronLeft className="w-7 h-7" /></button>
          <button onClick={() => setCurrentLine(session.current + 1)} className={`absolute right-2 top-1/2 -translate-y-1/2 p-4 rounded-full bg-white/5 transition-opacity ${controls ? 'opacity-100' : 'opacity-0'}`} aria-label="Next line"><ChevronRight className="w-7 h-7" /></button>
        </>
      )}
    </div>
  );
};

const IdleScreen: React.FC<{ session: SessionState; isLive: boolean; following: boolean }> = ({ session, isLive, following }) => (
  <div className="text-center space-y-[3vh] animate-in fade-in duration-700">
    <p className="text-amber-300/90 font-bold" style={{ fontSize: 'min(14vw, 20vh)', lineHeight: 1 }} lang="pa">ੴ</p>
    <p className="text-white/80" style={{ fontSize: 'min(3vw, 4.4vh)' }} lang="pa">ਸ੍ਰੀ ਹਰਿਮੰਦਰ ਸਾਹਿਬ</p>
    <p className="text-white/40 flex items-center justify-center gap-2" style={{ fontSize: 'min(1.8vw, 2.6vh)' }}>
      {isLive && <Radio className="w-[1em] h-[1em]" />}
      {following
        ? (session.shabad ? 'Listening to confirm the shabad…' : 'Listening to identify the shabad…')
        : isLive ? 'Live Kirtan' : 'Choose a shabad from Gurbani search'}
    </p>
  </div>
);

export default StageView;
