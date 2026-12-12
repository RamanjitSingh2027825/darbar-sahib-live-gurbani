import React from 'react';
import { GurbaniLine, displayWords, transliterate } from '../services/gurbani';
import { DisplaySettings } from '../services/settings';

/** Vishraam colours: soft enough not to distract, distinct enough to guide reading. */
export const PAUSE_COLORS = { heavy: '#F59E0B', light: '#34D399' };

export const Gurmukhi: React.FC<{ text: string; vishraam: boolean; larivaar: boolean; className?: string }> = ({ text, vishraam, larivaar, className }) => {
  const words = displayWords(text);
  return (
    <span className={className} lang="pa">
      {words.map((w, i) => (
        <React.Fragment key={i}>
          <span style={vishraam && w.pause ? { color: PAUSE_COLORS[w.pause] } : undefined}>{w.text}</span>
          {!larivaar && i < words.length - 1 ? ' ' : ''}
        </React.Fragment>
      ))}
    </span>
  );
};

interface LineProps {
  line: GurbaniLine;
  display: DisplaySettings;
  /** 'list' for reading in the app, 'stage' for TV/projector. */
  variant: 'list' | 'stage';
  active?: boolean;
  onClick?: () => void;
}

/** One line of Gurbani with the extras the user chose to show. */
export const GurbaniLineView: React.FC<LineProps> = ({ line, display, variant, active, onClick }) => {
  const stage = variant === 'stage';
  return (
    <div
      onClick={onClick}
      className={stage ? 'text-center space-y-[1.2vh]' : `px-3 py-3 rounded-xl transition-colors ${onClick ? 'cursor-pointer' : ''} ${active ? 'bg-amber-400/15 ring-1 ring-amber-400/50' : ''}`}
    >
      <p className={stage ? 'font-bold leading-snug text-white' : `text-lg leading-relaxed ${active ? 'font-semibold' : ''}`}
         style={stage ? { fontSize: `calc(min(6.4vw, 9vh) * ${display.fontScale})` } : undefined}>
        <Gurmukhi text={line.gurmukhi} vishraam={display.vishraam} larivaar={display.larivaar} />
      </p>
      {display.transliteration && (
        <p className={stage ? 'italic text-white/75' : 'text-xs italic opacity-60'}
           style={stage ? { fontSize: `calc(min(2.6vw, 3.8vh) * ${display.fontScale})` } : undefined}>
          {transliterate(line.gurmukhi)}
        </p>
      )}
      {display.translationEn && line.en && (
        <p className={stage ? 'text-white/90' : 'text-sm opacity-80'}
           style={stage ? { fontSize: `calc(min(2.7vw, 4vh) * ${display.fontScale})` } : undefined}>
          {line.en}
        </p>
      )}
      {display.teekaPa && line.pa && (
        <p className={stage ? 'text-white/75' : 'text-sm opacity-65'} lang="pa"
           style={stage ? { fontSize: `calc(min(2.4vw, 3.6vh) * ${display.fontScale})` } : undefined}>
          {line.pa}
        </p>
      )}
    </div>
  );
};
