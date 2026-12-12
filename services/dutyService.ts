import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { parseDutyItems, DutyRoster, PdfTextItem } from './dutyParser';

export type { DutyRoster } from './dutyParser';

// SGPC publishes the ragi duty roster as a PDF that is refreshed about every 15 days.
const DUTY_PDF_URL = Capacitor.getPlatform() === 'web'
  ? '/api/hs/kirtan_duty_english_pdf.php'
  : 'https://hs.sgpc.net/kirtan_duty_english_pdf.php';

const CACHE_KEY = 'darbar_duty_roster_v1';
const REFRESH_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * The 8 columns of the PDF. Each column's ragi jatha does one morning slot and one
 * afternoon/evening slot. Times are Indian Standard Time (UTC+5:30), as printed.
 */
export interface DutySlot {
  column: number; // 0-based column in the PDF
  start: string;  // "HH:MM" IST, 24h
  end: string;    // "HH:MM" IST, 24h
  label: string;
}

export const DUTY_SLOTS: DutySlot[] = [
  { column: 0, start: '03:00', end: '03:55', label: 'Amritvela Kirtan' },
  { column: 1, start: '03:55', end: '07:00', label: 'Asa di Vaar (Broadcast)' },
  { column: 2, start: '07:10', end: '08:00', label: 'Morning Kirtan' },
  { column: 3, start: '08:00', end: '09:00', label: 'Morning Kirtan' },
  { column: 4, start: '09:00', end: '10:00', label: 'Morning Kirtan' },
  { column: 5, start: '10:00', end: '11:00', label: 'Morning Kirtan' },
  { column: 6, start: '11:00', end: '12:00', label: 'Morning Kirtan' },
  { column: 7, start: '12:00', end: '13:10', label: 'Noon Kirtan' },
  { column: 0, start: '13:10', end: '14:20', label: 'Noon Kirtan' },
  { column: 2, start: '14:20', end: '15:20', label: 'Afternoon Kirtan' },
  { column: 3, start: '15:20', end: '16:20', label: 'Evening Kirtan' },
  { column: 4, start: '16:20', end: '17:40', label: 'So Dar (Broadcast)' },
  { column: 5, start: '18:00', end: '19:30', label: 'Aarti' },
  { column: 6, start: '19:30', end: '20:30', label: 'Night Kirtan' },
  { column: 7, start: '20:30', end: '22:00', label: 'Night Kirtan (till Sukhasan)' },
];

export interface ScheduledDuty {
  ragi: string;
  slot: DutySlot;
  startsAt: Date;
  endsAt: Date;
}

const IST_OFFSET_MIN = 330;

/** Absolute instant for an IST date ("2026-12-01") and time ("03:55"). */
const istToDate = (isoDate: string, hhmm: string): Date => {
  const [y, m, d] = isoDate.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MIN * 60_000);
};

/** Today's date in India, regardless of the phone's time zone. */
export const istToday = (now = new Date()): string => {
  const ist = new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
  return ist.toISOString().slice(0, 10);
};

export const dutiesForDate = (roster: DutyRoster, isoDate: string): ScheduledDuty[] => {
  const day = roster.days.find((d) => d.date === isoDate);
  if (!day) return [];
  return DUTY_SLOTS.map((slot) => ({
    ragi: day.ragis[slot.column] || 'To be announced',
    slot,
    startsAt: istToDate(isoDate, slot.start),
    endsAt: istToDate(isoDate, slot.end),
  }));
};

export const allDuties = (roster: DutyRoster): ScheduledDuty[] =>
  roster.days.flatMap((d) => dutiesForDate(roster, d.date));

export const nowAndNext = (roster: DutyRoster | null, now = new Date()) => {
  if (!roster) return { current: null, next: null };
  const all = allDuties(roster);
  const current = all.find((d) => d.startsAt <= now && now < d.endsAt) || null;
  const next = all.find((d) => d.startsAt > now) || null;
  return { current, next };
};

export const formatLocalTime = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------------------
// Fetching & caching
// ---------------------------------------------------------------------------

export const getCachedRoster = (): DutyRoster | null => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as DutyRoster) : null;
  } catch {
    return null;
  }
};

const base64ToBytes = (b64: string) => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

const downloadPdf = async (): Promise<Uint8Array> => {
  if (Capacitor.getPlatform() === 'web') {
    const res = await fetch(DUTY_PDF_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  const res = await CapacitorHttp.get({ url: DUTY_PDF_URL, responseType: 'arraybuffer' });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  // On native, binary bodies come back base64-encoded.
  return typeof res.data === 'string' ? base64ToBytes(res.data) : new Uint8Array(res.data);
};

const extractTextItems = async (data: Uint8Array): Promise<PdfTextItem[]> => {
  // Lazy-load pdf.js (legacy build, so it also runs on older Android WebViews).
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const workerUrl = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data }).promise;
  const items: PdfTextItem[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    for (const it of tc.items as any[]) {
      if (typeof it.str === 'string') items.push({ str: it.str, x: it.transform[4], y: it.transform[5] - p * 10000, w: it.width });
    }
  }
  return items;
};

/**
 * Returns the roster, refreshing from SGPC when the cache is old or no longer covers
 * today. Falls back to the cached copy when offline.
 */
export const loadRoster = async (force = false): Promise<DutyRoster | null> => {
  const cached = getCachedRoster();
  const today = istToday();
  const fresh = cached && cached.to >= today && Date.now() - cached.fetchedAt < REFRESH_AFTER_MS;
  if (fresh && !force) return cached;
  try {
    const roster = parseDutyItems(await extractTextItems(await downloadPdf()));
    if (!roster) throw new Error('Could not read duty PDF');
    localStorage.setItem(CACHE_KEY, JSON.stringify(roster));
    window.dispatchEvent(new CustomEvent('duty-roster-updated', { detail: roster }));
    return roster;
  } catch (e) {
    console.warn('Duty roster refresh failed', e);
    return cached;
  }
};
