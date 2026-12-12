import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Bell, BellOff, RefreshCw, ChevronLeft, ChevronRight, Radio } from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { useSettings } from '../services/settings';
import { dutiesForDate, istToday, formatLocalTime, DutyRoster } from '../services/dutyService';

interface Props {
  roster: DutyRoster | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onListenLive: () => void;
  now: Date;
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const prettyDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

const DutySchedule: React.FC<Props> = ({ roster, loading, onRefresh, onClose, onListenLive, now }) => {
  const { theme } = useTheme();
  const [settings, update] = useSettings();
  const [date, setDate] = useState(istToday());
  const duties = useMemo(() => (roster ? dutiesForDate(roster, date) : []), [roster, date]);
  const followed = new Set(settings.followedRagis);
  const liveRef = useRef<HTMLDivElement>(null);
  // Bring the slot that is on air (or the next one) into view when opening the panel.
  useEffect(() => { liveRef.current?.scrollIntoView({ block: 'center' }); }, [date, roster]);
  const focusIndex = duties.findIndex((d) => d.endsAt > now);

  const toggleFollow = (ragi: string) => {
    const next = followed.has(ragi) ? settings.followedRagis.filter((r) => r !== ragi) : [...settings.followedRagis, ragi];
    update({ followedRagis: next, dutyAlerts: settings.dutyAlerts === 'off' && next.length ? 'followed' : settings.dutyAlerts });
  };

  const showsLocal = new Date().getTimezoneOffset() !== -330;
  const btn = `p-2 rounded-full transition-colors ${theme.colors.iconBg} ${theme.colors.textSub} ${theme.colors.hover}`;

  return (
    <div className={`absolute inset-0 z-50 flex flex-col animate-in fade-in ${theme.colors.appBg}`}>
      <div className={`p-4 border-b flex items-center justify-between ${theme.colors.cardBg} ${theme.colors.cardBorder}`}>
        <div>
          <h2 className={`text-lg font-bold ${theme.colors.textMain}`}>Kirtan Duties</h2>
          <p className={`text-[11px] ${theme.colors.textSub}`}>
            {roster ? `SGPC roster ${prettyDate(roster.from)} – ${prettyDate(roster.to)}` : 'Loading SGPC roster…'}
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={onRefresh} className={btn} aria-label="Refresh roster"><RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} /></button>
          <button onClick={onClose} className={btn} aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
      </div>

      <div className="flex items-center justify-between px-4 py-3">
        <button onClick={() => setDate(addDays(date, -1))} className={btn} aria-label="Previous day"><ChevronLeft className="w-5 h-5" /></button>
        <span className={`font-semibold ${theme.colors.textMain}`}>{date === istToday() ? 'Today' : prettyDate(date)}</span>
        <button onClick={() => setDate(addDays(date, 1))} className={btn} aria-label="Next day"><ChevronRight className="w-5 h-5" /></button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-2">
        {!roster && !loading && (
          <p className={`text-center text-sm p-8 ${theme.colors.textSub}`}>Couldn't load the duty list. Check your connection and tap refresh.</p>
        )}
        {roster && duties.length === 0 && (
          <p className={`text-center text-sm p-8 ${theme.colors.textSub}`}>SGPC hasn't published duties for this date yet.</p>
        )}
        {duties.map((d, i) => {
          const live = d.startsAt <= now && now < d.endsAt;
          const past = d.endsAt <= now;
          return (
            <div key={i} ref={i === focusIndex ? liveRef : undefined} className={`flex items-center gap-3 p-3 rounded-xl border ${theme.colors.cardBg} ${live ? 'border-red-500/60' : theme.colors.cardBorder} ${past ? 'opacity-50' : ''}`}>
              <div className="w-20 shrink-0 text-center">
                <p className={`text-sm font-bold ${theme.colors.textMain}`}>{formatLocalTime(d.startsAt)}</p>
                {showsLocal && <p className={`text-[10px] ${theme.colors.textSub}`}>{d.slot.start} IST</p>}
              </div>
              <div className="flex-1 min-w-0">
                <p className={`text-sm font-medium truncate ${theme.colors.textMain}`}>{d.ragi}</p>
                <p className={`text-[11px] truncate ${theme.colors.textSub}`}>{d.slot.label}</p>
              </div>
              {live ? (
                <button onClick={onListenLive} className="flex items-center gap-1 px-2 py-1 rounded-full bg-red-500 text-white text-[10px] font-bold">
                  <Radio className="w-3 h-3" /> LIVE
                </button>
              ) : (
                <button onClick={() => toggleFollow(d.ragi)} className={btn} aria-label={followed.has(d.ragi) ? `Stop alerts for ${d.ragi}` : `Alert me for ${d.ragi}`}>
                  {followed.has(d.ragi) ? <Bell className={`w-4 h-4 ${theme.colors.accent} fill-current`} /> : <BellOff className="w-4 h-4" />}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className={`p-4 border-t space-y-3 pb-safe ${theme.colors.cardBg} ${theme.colors.cardBorder}`}>
        <div className="flex items-center justify-between gap-2">
          <span className={`text-xs font-bold uppercase tracking-wider ${theme.colors.textSub}`}>Duty alerts</span>
          <div className="flex gap-1">
            {(['off', 'followed', 'all'] as const).map((v) => (
              <button key={v} onClick={() => update({ dutyAlerts: v })}
                className={`px-3 py-1 rounded-full text-xs font-medium ${settings.dutyAlerts === v ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>
                {v === 'off' ? 'Off' : v === 'followed' ? `Followed (${settings.followedRagis.length})` : 'Every duty'}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className={`text-xs ${theme.colors.textSub}`}>Remind me before</span>
          <div className="flex gap-1">
            {[0, 5, 10, 15].map((m) => (
              <button key={m} onClick={() => update({ alertMinutesBefore: m })}
                className={`px-3 py-1 rounded-full text-xs ${settings.alertMinutesBefore === m ? `${theme.colors.accentBg} text-white` : `${theme.colors.iconBg} ${theme.colors.textSub}`}`}>
                {m === 0 ? 'At start' : `${m} min`}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default DutySchedule;
