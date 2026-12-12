import { useEffect, useState } from 'react';
import { DutyRoster, getCachedRoster, loadRoster, nowAndNext } from '../services/dutyService';

/** Roster + the current/next duty, re-evaluated every 30 seconds. */
export const useDutyRoster = () => {
  const [roster, setRoster] = useState<DutyRoster | null>(getCachedRoster);
  const [now, setNow] = useState(() => new Date());
  const [loading, setLoading] = useState(false);

  const refresh = async (force = false) => {
    setLoading(true);
    const r = await loadRoster(force);
    if (r) setRoster(r);
    setLoading(false);
  };

  useEffect(() => {
    refresh();
    const tick = window.setInterval(() => setNow(new Date()), 30_000);
    const onUpdate = (e: Event) => setRoster((e as CustomEvent<DutyRoster>).detail);
    window.addEventListener('duty-roster-updated', onUpdate);
    return () => { clearInterval(tick); window.removeEventListener('duty-roster-updated', onUpdate); };
  }, []);

  return { roster, loading, refresh, now, ...nowAndNext(roster, now) };
};
