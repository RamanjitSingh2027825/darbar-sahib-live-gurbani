// Pure parser for SGPC's "List of Kirtan Duties of Ragis" PDF text layer.
// Kept free of browser/pdf.js imports so it can be unit-tested in Node.

export interface PdfTextItem { str: string; x: number; y: number; w: number; }

export interface DutyDay {
  /** ISO date, e.g. 2026-12-01 */
  date: string;
  /** 8 entries; index 0 = column "1" in the PDF. */
  ragis: string[];
}

export interface DutyRoster {
  from: string;
  to: string;
  days: DutyDay[];
  fetchedAt: number;
}

const DATE_RE = /^(\d{2})\.(\d{2})\.(\d{4})$/;
const toIso = (m: RegExpMatchArray) => `${m[3]}-${m[2]}-${m[1]}`;

const splitCells = (items: PdfTextItem[], expected: number): string[] => {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  // 1) Split on large horizontal gaps.
  const byGap: PdfTextItem[][] = [];
  let prevEnd = -Infinity;
  for (const it of sorted) {
    if (it.x - prevEnd > 12 || byGap.length === 0) byGap.push([]);
    byGap[byGap.length - 1].push(it);
    prevEnd = it.x + it.w;
  }
  const join = (cells: PdfTextItem[][]) => cells.map((c) => c.map((i) => i.str.trim()).join(' ').replace(/\s+/g, ' ').trim());
  if (byGap.length === expected) return join(byGap);
  // 2) Fallback: every honorific starts a new cell.
  const byWord: PdfTextItem[][] = [];
  for (const it of sorted) {
    if (/^(Bhai|Bibi|Giani|Sant|Prof\.?|Dr\.?)$/i.test(it.str.trim()) || byWord.length === 0) byWord.push([]);
    byWord[byWord.length - 1].push(it);
  }
  const cells = join(byWord);
  while (cells.length < expected) cells.push('');
  return cells.slice(0, expected);
};

// The PDF often splits one word into fragments ("K" + "uldeep", "16.12.2" + "026").
// Merge fragments that touch horizontally into whole words.
const mergeFragments = (rowItems: PdfTextItem[]): PdfTextItem[] => {
  const out: PdfTextItem[] = [];
  for (const it of [...rowItems].sort((a, b) => a.x - b.x)) {
    const last = out[out.length - 1];
    if (last && it.x - (last.x + last.w) < 1.5 && !/\s$/.test(last.str) && !/^\s/.test(it.str)) {
      out[out.length - 1] = { ...last, str: last.str + it.str, w: it.x + it.w - last.x };
    } else {
      out.push({ ...it });
    }
  }
  return out;
};

export const parseDutyItems = (raw: PdfTextItem[]): DutyRoster | null => {
  const items = raw.filter((i) => i.str.trim());
  // Group into rows by y.
  const rows: { y: number; items: PdfTextItem[] }[] = [];
  for (const it of [...items].sort((a, b) => b.y - a.y)) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= 3);
    if (row) row.items.push(it); else rows.push({ y: it.y, items: [it] });
  }
  rows.forEach((r) => { r.items = mergeFragments(r.items); });

  const days = new Map<string, string[]>();
  let tableOffset = -1; // 0 for columns 1-4, 4 for columns 5-8
  for (const row of rows) {
    const strs = row.items.map((i) => i.str.trim());
    const numerals = strs.filter((s) => /^[1-8]$/.test(s));
    if (numerals.length >= 3 && numerals.length === strs.length) {
      tableOffset = Math.min(...numerals.map(Number)) - 1;
      continue;
    }
    const dateItem = row.items.find((i) => DATE_RE.test(i.str.trim()));
    if (!dateItem || tableOffset < 0) continue;
    const iso = toIso(dateItem.str.trim().match(DATE_RE)!);
    const cells = splitCells(row.items.filter((i) => i !== dateItem && i.x > dateItem.x), 4);
    const ragis = days.get(iso) || new Array(8).fill('');
    cells.forEach((c, i) => { ragis[tableOffset + i] = c; });
    days.set(iso, ragis);
  }
  if (days.size === 0) return null;
  const list = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, ragis]) => ({ date, ragis }));
  return { from: list[0].date, to: list[list.length - 1].date, days: list, fetchedAt: Date.now() };
};
