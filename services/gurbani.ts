/**
 * Offline Gurbani from the Shabad OS database (public/gurbani, built by
 * scripts/build-gurbani.py). The text is shown exactly as published: helpers here
 * only *read* it (search keys, transliteration); they never rewrite Gurbani.
 */

export interface GurbaniMeta {
  version: number;
  chunk: number;
  credit: string;
  sources: Record<string, { Guru?: string; Latn?: string; en?: string }>;
  sections: { id: string; name?: string; src: string }[];
  authors: { id: string; Guru?: string; Latn?: string }[];
  /** [id, sectionIdx, authorIdx, firstLine, lineCount] */
  shabads: [string, number, number, number, number][];
}

export interface GurbaniLine {
  index: number;
  gurmukhi: string;
  en?: string;
  pa?: string;
  ang?: number;
}

export interface ShabadInfo {
  index: number;
  id: string;
  source: string;
  sourceName: string;
  section?: string;
  author?: string;
  authorPa?: string;
  firstLine: number;
  lineCount: number;
}

export interface Corpus {
  meta: GurbaniMeta;
  lines: string[];
  angs: Int32Array;
  /** Shabad index for every line. */
  lineShabad: Int32Array;
  /** Normalised first letters of every line (one char per word). */
  firstLetters: string[];
}

// ---------------------------------------------------------------------------
// Letters
// ---------------------------------------------------------------------------

const VOWEL_CARRIER: Record<string, string> = {
  'ਅ': 'ਅ', 'ਆ': 'ਅ', 'ਐ': 'ਅ', 'ਔ': 'ਅ',
  'ਇ': 'ੲ', 'ਈ': 'ੲ', 'ਏ': 'ੲ', 'ੲ': 'ੲ',
  'ਉ': 'ੳ', 'ਊ': 'ੳ', 'ਓ': 'ੳ', 'ੳ': 'ੳ',
};
const NUKTA_BASE: Record<string, string> = {
  'ਸ਼': 'ਸ', 'ਖ਼': 'ਖ', 'ਗ਼': 'ਗ', 'ਜ਼': 'ਜ', 'ਫ਼': 'ਫ', 'ਲ਼': 'ਲ',
};

const isConsonant = (ch: string) => {
  const c = ch.charCodeAt(0);
  return (c >= 0x0a15 && c <= 0x0a39) || (c >= 0x0a59 && c <= 0x0a5e);
};
const isGurmukhiLetter = (ch: string) => isConsonant(ch) || !!VOWEL_CARRIER[ch] || ch === 'ੴ';

/** Base letter used for search: vowels fold to their carrier, nukta letters to their base. */
export const baseLetter = (ch: string) => NUKTA_BASE[ch] || VOWEL_CARRIER[ch] || ch;

/** Tokens that are not sung words: verse numbers, ॥, ਰਹਾਉ, headings markers. */
const NON_WORD = /^[॥।੦-੯0-9]+$|^ਰਹਾਉ|^ਸੁਧੁ$/;

/** Splits a line into words, dropping vishraam marks and verse numbering. */
export const lineWords = (line: string) =>
  line
    .replace(/[;.,]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[॥।੦-੯]/g, ''))
    .filter((w) => w && !NON_WORD.test(w) && isGurmukhiLetter(w[0]));

export const firstLettersOf = (line: string) =>
  lineWords(line).map((w) => (w[0] === 'ੴ' ? 'ੲ' : baseLetter(w[0]))).join('');

/** Consonant + vowel-carrier skeleton of a word (matras, tippi, addak dropped). */
export const skeleton = (word: string) => {
  let out = '';
  for (const ch of word) {
    if (isConsonant(ch) || VOWEL_CARRIER[ch]) out += baseLetter(ch);
    else if (ch === 'ੴ') out += 'ੲਕਅ';
  }
  return out;
};

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

let corpusPromise: Promise<Corpus> | null = null;
const chunkCache = new Map<string, Promise<string[]>>();

const fetchText = async (path: string) => {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`Could not load ${path} (${r.status})`);
  return r.text();
};

export const loadCorpus = () => {
  if (!corpusPromise) {
    corpusPromise = (async () => {
      const [meta, text, angText] = await Promise.all([
        fetch('/gurbani/meta.json').then((r) => r.json() as Promise<GurbaniMeta>),
        fetchText('/gurbani/gurmukhi.txt'),
        fetchText('/gurbani/ang.txt'),
      ]);
      const lines = text.split('\n');
      const angs = new Int32Array(lines.length);
      angText.split('\n').forEach((a, i) => { angs[i] = a ? Number(a) : 0; });
      const lineShabad = new Int32Array(lines.length);
      meta.shabads.forEach(([, , , first, count], s) => lineShabad.fill(s, first, first + count));
      const firstLetters = lines.map(firstLettersOf);
      return { meta, lines, angs, lineShabad, firstLetters };
    })().catch((e) => { corpusPromise = null; throw e; });
  }
  return corpusPromise;
};

const loadChunk = (lang: 'en' | 'pa', n: number) => {
  const key = `${lang}/${n}`;
  if (!chunkCache.has(key)) {
    chunkCache.set(key, fetchText(`/gurbani/${key}.txt`).then((t) => t.split('\n')).catch((e) => { chunkCache.delete(key); throw e; }));
  }
  return chunkCache.get(key)!;
};

export const shabadInfo = (c: Corpus, s: number): ShabadInfo => {
  const [id, sec, auth, firstLine, lineCount] = c.meta.shabads[s];
  const section = c.meta.sections[sec];
  const author = c.meta.authors[auth];
  const src = c.meta.sources[section?.src] || {};
  return {
    index: s, id, firstLine, lineCount,
    source: section?.src,
    sourceName: src.en || src.Latn || section?.src,
    section: section?.name,
    author: author?.Latn,
    authorPa: author?.Guru,
  };
};

/** Lines of a shabad with translations (loads only the chunks it needs). */
export const getShabadLines = async (c: Corpus, s: number, langs: ('en' | 'pa')[] = ['en', 'pa']): Promise<GurbaniLine[]> => {
  const [, , , first, count] = c.meta.shabads[s];
  const size = c.meta.chunk;
  const out: GurbaniLine[] = [];
  for (let i = first; i < first + count; i++) out.push({ index: i, gurmukhi: c.lines[i], ang: c.angs[i] || undefined });
  for (const lang of langs) {
    for (let n = Math.floor(first / size); n <= Math.floor((first + count - 1) / size); n++) {
      const chunk = await loadChunk(lang, n);
      for (const l of out) if (Math.floor(l.index / size) === n) l[lang] = chunk[l.index - n * size] || undefined;
    }
  }
  return out;
};

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** Latin initials typed on an English keyboard → Gurmukhi first letters. */
const LATIN_INITIAL: Record<string, string> = {
  a: 'ਅ', b: 'ਬ', c: 'ਚ', d: 'ਦ', e: 'ੲ', f: 'ਫ', g: 'ਗ', h: 'ਹ', i: 'ੲ', j: 'ਜ', k: 'ਕ', l: 'ਲ', m: 'ਮ',
  n: 'ਨ', o: 'ੳ', p: 'ਪ', q: 'ਕ', r: 'ਰ', s: 'ਸ', t: 'ਤ', u: 'ੳ', v: 'ਵ', w: 'ਵ', x: 'ਖ', y: 'ਯ', z: 'ਜ',
};

export type SearchMode = 'first-letters' | 'words' | 'ang';

export interface SearchHit { line: number; shabad: number; }

export const detectSearchMode = (q: string): SearchMode => {
  const t = q.trim();
  if (/^\d{1,4}$/.test(t)) return 'ang';
  if (/\s/.test(t)) return 'words';
  return 'first-letters';
};

export const search = (c: Corpus, query: string, mode: SearchMode = detectSearchMode(query), limit = 60): SearchHit[] => {
  const q = query.trim();
  if (!q) return [];
  const hits: SearchHit[] = [];
  const seen = new Set<number>();
  const push = (i: number) => {
    const s = c.lineShabad[i];
    if (seen.has(s)) return false;
    seen.add(s);
    hits.push({ line: i, shabad: s });
    return hits.length >= limit;
  };

  if (mode === 'ang') {
    const ang = Number(q);
    for (let i = 0; i < c.lines.length; i++) if (c.angs[i] === ang && push(i)) break;
    return hits;
  }

  if (mode === 'first-letters') {
    const key = /[a-z]/i.test(q)
      ? [...q.toLowerCase()].map((ch) => LATIN_INITIAL[ch] || '').join('')
      : [...q.replace(/\s/g, '')].map(baseLetter).join('');
    if (!key) return [];
    // Lines that *start* with the letters rank first, then lines that contain them.
    for (let i = 0; i < c.lines.length; i++) if (c.firstLetters[i].startsWith(key) && push(i)) return hits;
    for (let i = 0; i < c.lines.length; i++) if (c.firstLetters[i].includes(key) && push(i)) return hits;
    return hits;
  }

  const words = q.split(/\s+/).filter(Boolean);
  for (let i = 0; i < c.lines.length; i++) {
    const l = c.lines[i];
    if (words.every((w) => l.includes(w)) && push(i)) break;
  }
  return hits;
};

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

export interface DisplayWord { text: string; pause?: 'heavy' | 'light'; }

/** Words with Shabad OS vishraam marks turned into display hints (marks themselves hidden). */
export const displayWords = (line: string): DisplayWord[] =>
  line.split(/\s+/).filter(Boolean).map((w) => {
    if (w.endsWith(';')) return { text: w.slice(0, -1), pause: 'heavy' };
    if (w.endsWith('.')) return { text: w.slice(0, -1), pause: 'light' };
    if (w.endsWith(',')) return { text: w.slice(0, -1), pause: 'light' };
    return { text: w };
  });

export const isRahao = (line: string) => line.includes('ਰਹਾਉ');

// ---------------------------------------------------------------------------
// Transliteration (Gurmukhi → Latin), for sangat who cannot read Gurmukhi.
// ---------------------------------------------------------------------------

const CONS: Record<string, string> = {
  'ਕ': 'k', 'ਖ': 'kh', 'ਗ': 'g', 'ਘ': 'gh', 'ਙ': 'ng', 'ਚ': 'ch', 'ਛ': 'chh', 'ਜ': 'j', 'ਝ': 'jh', 'ਞ': 'ny',
  'ਟ': 't', 'ਠ': 'th', 'ਡ': 'd', 'ਢ': 'dh', 'ਣ': 'n', 'ਤ': 't', 'ਥ': 'th', 'ਦ': 'd', 'ਧ': 'dh', 'ਨ': 'n',
  'ਪ': 'p', 'ਫ': 'ph', 'ਬ': 'b', 'ਭ': 'bh', 'ਮ': 'm', 'ਯ': 'y', 'ਰ': 'r', 'ਲ': 'l', 'ਵ': 'v', 'ੜ': 'r',
  'ਸ': 's', 'ਹ': 'h', 'ਸ਼': 'sh', 'ਖ਼': 'kh', 'ਗ਼': 'g', 'ਜ਼': 'z', 'ਫ਼': 'f', 'ਲ਼': 'l',
};
const INDEP: Record<string, string> = {
  'ਅ': 'a', 'ਆ': 'aa', 'ਇ': 'i', 'ਈ': 'ee', 'ਉ': 'u', 'ਊ': 'oo', 'ਏ': 'e', 'ਐ': 'ai', 'ਓ': 'o', 'ਔ': 'au',
  'ੲ': '', 'ੳ': '',
};
const MATRA: Record<string, string> = {
  'ਾ': 'aa', 'ਿ': 'i', 'ੀ': 'ee', 'ੁ': 'u', 'ੂ': 'oo', 'ੇ': 'e', 'ੈ': 'ai', 'ੋ': 'o', 'ੌ': 'au',
};

const transliterateWord = (w: string) => {
  if (w === 'ੴ') return 'ik oankaar';
  const chars = [...w.normalize('NFC')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (CONS[ch] !== undefined) {
      let c = CONS[ch];
      if (next === '਼') { i++; }
      out += c;
      const after = chars[i + 1];
      if (after === '੍') continue; // half letter (pairi / subscript)
      if (after && MATRA[after] !== undefined) continue;
      const hasMore = chars.slice(i + 1).some((x) => CONS[x] !== undefined);
      if (hasMore) out += 'a';
    } else if (INDEP[ch] !== undefined) {
      out += INDEP[ch];
    } else if (MATRA[ch] !== undefined) {
      out += MATRA[ch];
    } else if (ch === 'ੰ' || ch === 'ਂ') {
      out += 'n';
    } else if (ch === 'ੱ') {
      const n = chars[i + 1];
      if (n && CONS[n]) out += CONS[n][0];
    } else if (ch === '੍') {
      // virama: next consonant follows directly
    }
  }
  return out;
};

export const transliterate = (line: string) =>
  line
    .replace(/[;.,]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (/^[॥।੦-੯]+$/.test(w) ? '||' : transliterateWord(w.replace(/[॥।]/g, ''))))
    .join(' ')
    .replace(/(\|\|\s*)+/g, '|| ')
    .trim();
