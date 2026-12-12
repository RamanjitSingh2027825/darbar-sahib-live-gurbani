import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { allDuties, DutyRoster, formatLocalTime } from './dutyService';
import { getSettings } from './settings';

// IDs 41000-41999 are reserved for duty alerts so they can be replaced as a set.
const ID_BASE = 41000;
const MAX_ALERTS = 60; // Android limits pending alarms; 60 covers the roster window.

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

// One request at a time: two overlapping requests make Android drop the dialog.
let permissionRequest: Promise<boolean> | null = null;
export const ensureNotificationPermission = (): Promise<boolean> => {
  if (!Capacitor.isNativePlatform()) return Promise.resolve(false);
  if (!permissionRequest) {
    permissionRequest = (async () => {
      let p = await LocalNotifications.checkPermissions();
      if (p.display !== 'granted') p = await LocalNotifications.requestPermissions();
      return p.display === 'granted';
    })().finally(() => { permissionRequest = null; });
  }
  return permissionRequest;
};

/**
 * Replaces all pending duty alerts with ones for the current roster and settings.
 * Called on app start, after the roster refreshes and when alert settings change.
 */
export const rescheduleDutyAlerts = async (roster: DutyRoster | null) => {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const pending = await LocalNotifications.getPending();
    const ours = pending.notifications.filter((n) => n.id >= ID_BASE && n.id < ID_BASE + 1000);
    if (ours.length) await LocalNotifications.cancel({ notifications: ours.map((n) => ({ id: n.id })) });

    const { dutyAlerts, followedRagis, alertMinutesBefore } = getSettings();
    if (dutyAlerts === 'off' || !roster) return;
    const followed = new Set(followedRagis.map(normalize));
    const now = Date.now();

    const upcoming = allDuties(roster)
      .filter((d) => d.startsAt.getTime() - alertMinutesBefore * 60_000 > now)
      .filter((d) => dutyAlerts === 'all' || followed.has(normalize(d.ragi)))
      .slice(0, MAX_ALERTS);

    if (!upcoming.length) return;
    if (!(await ensureNotificationPermission())) return;

    await LocalNotifications.schedule({
      notifications: upcoming.map((d, i) => ({
        id: ID_BASE + i,
        title: `${d.ragi} · ${d.slot.label}`,
        body: alertMinutesBefore > 0
          ? `Kirtan duty starts at ${formatLocalTime(d.startsAt)} (in ${alertMinutesBefore} min). Tap to listen live.`
          : `Kirtan duty starting now at Sri Harmandir Sahib. Tap to listen live.`,
        schedule: { at: new Date(d.startsAt.getTime() - alertMinutesBefore * 60_000), allowWhileIdle: true },
        extra: { action: 'play-live' },
      })),
    });
  } catch (e) {
    console.warn('Could not schedule duty alerts', e);
  }
};

/** Tapping a duty alert opens the app and starts the live stream. */
export const onDutyAlertTapped = (cb: () => void) => {
  if (!Capacitor.isNativePlatform()) return () => {};
  const h = LocalNotifications.addListener('localNotificationActionPerformed', (e) => {
    if (e.notification.extra?.action === 'play-live') cb();
  });
  return () => { h.then((x) => x.remove()); };
};
