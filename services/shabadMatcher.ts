/**
 * Finds which shabad a (noisy) transcript of kirtan belongs to.
 *
 * Speech recognisers make many mistakes on sung Gurbani: wrong matras, aspirated vs
 * plain letters, ਬ/ਵ, ਣ/ਨ, missing words, Hindi or Shahmukhi script, repeated lines.
 * The matcher is built to survive that:
 *
 *  1. Normalise   any script → Gurmukhi letters; drop matras; fold confusable letters
 *                 into sound classes; remove filler and recogniser hallucinations;
 *                 collapse immediate repeats (kirtan repeats words and lines).
 *  2. Retrieve    vote with letter-class trigrams of first letters across all ~141k
 *                 lines (with IDF weights, and across line boundaries) to get a
 *                 shortlist of shabads.
 *  3. Rescore     align the transcript words against every line of each shortlisted
 *                 shabad with a fuzzy, gap-tolerant local alignment (Smith-Waterman on
 *                 words, similarity = edit distance on sound-class skeletons). Several
 *                 parts of the transcript may match different lines of the same shabad,
 *                 which is what kirtan looks like.
 *  4. Combine     every recogniser alternative is scored (weighted by rank), and results
 *                 from successive 15 s windows are fused with decay, so one bad window
 *                 cannot flip the answer.
 *  5. Decide      a confidence from the absolute alignment quality *and* the margin to
 *                 the runner-up. Callers only treat the result as identified above a
 *                 threshold, and ask for another window otherwise.
 */

import { Corpus, baseLetter, lineWords, skeleton } from './gurbani';

// ---------------------------------------------------------------------------
// 1. Normalisation
// ---------------------------------------------------------------------------

/** Sound classes: letters a recogniser commonly confuses share a class. */
const CLASS: Record<string, string> = {
  'ਕ': 'K', 'ਖ': 'K', 'ਗ': 'G', 'ਘ': 'G', 'ਙ': 'N',
  'ਚ': 'C', 'ਛ': 'C', 'ਜ': 'J', 'ਝ': 'J', 'ਯ': 'J', 'ਞ': 'N',
  'ਟ': 'T', 'ਠ': 'T', 'ਤ': 'T', 'ਥ': 'T',
  'ਡ': 'D', 'ਢ': 'D', 'ਦ': 'D', 'ਧ': 'D', 'ੜ': 'R',
  'ਣ': 'N', 'ਨ': 'N',
  'ਪ': 'P', 'ਫ': 'P', 'ਬ': 'B', 'ਭ': 'B', 'ਵ': 'V',
  'ਮ': 'M', 'ਰ': 'R', 'ਲ': 'L', 'ਸ': 'S', 'ਹ': 'H',
  'ਅ': 'A', 'ੲ': 'I', 'ੳ': 'U',
};
const cls = (ch: string) => CLASS[ch] || ch;

/** Partial credit between classes that are still often confused. */
const NEAR = new Set(['BV', 'VB', 'AI', 'IA', 'AU', 'UA', 'IU', 'UI', 'JI', 'IJ', 'VU', 'UV', 'DR', 'RD', 'TD', 'DT', 'KG', 'GK', 'CJ', 'JC', 'PB', 'BP']);

const subCost = (a: string, b: string) => {
  if (a === b) return 0;
  const ca = cls(a), cb = cls(b);
  if (ca === cb) return 0.25;
  if (NEAR.has(ca + cb)) return 0.6;
  return 1;
};

// Letters are encoded as small integers so the hot loops avoid string work.
const LETTERS = [...new Set([...Object.keys(CLASS), 'ੲ', 'ੳ', 'ਅ'])];
const CODE = new Map(LETTERS.map((ch, i) => [ch, i + 1]));
const NL = LETTERS.length + 1;
const COST = new Float32Array(NL * NL).fill(1);
for (let i = 0; i < NL; i++) {
  for (let j = 0; j < NL; j++) {
    COST[i * NL + j] = i === j ? 0 : i && j ? subCost(LETTERS[i - 1], LETTERS[j - 1]) : 1;
  }
}
const encode = (skel: string) => Uint8Array.from([...skel].map((ch) => CODE.get(ch) || 0));

/** Devanagari → Gurmukhi is a fixed Unicode offset for almost every letter. */
const fromDevanagari = (s: string) =>
  s.replace(/[ऀ-ॿ]/g, (ch) => {
    const c = ch.charCodeAt(0);
    if (ch === 'ष') return 'ਸ';
    if (ch === 'ण') return 'ਣ';
    if (ch === 'ऋ') return 'ਰ';
    if (ch === '।' || ch === '॥') return ' ';
    const g = String.fromCharCode(c + 0x100);
    return /[਀-੿]/.test(g) ? g : '';
  });

/** Shahmukhi (Perso-Arabic Punjabi) consonants → Gurmukhi. Short vowels are not written. */
const SHAHMUKHI: Record<string, string> = {
  'ا': 'ਅ', 'آ': 'ਅ', 'ب': 'ਬ', 'پ': 'ਪ', 'ت': 'ਤ', 'ٹ': 'ਟ', 'ث': 'ਸ', 'ج': 'ਜ', 'چ': 'ਚ', 'ح': 'ਹ',
  'خ': 'ਖ', 'د': 'ਦ', 'ڈ': 'ਡ', 'ذ': 'ਜ', 'ر': 'ਰ', 'ڑ': 'ੜ', 'ز': 'ਜ', 'ژ': 'ਜ', 'س': 'ਸ', 'ش': 'ਸ',
  'ص': 'ਸ', 'ض': 'ਜ', 'ط': 'ਤ', 'ظ': 'ਜ', 'ع': 'ਅ', 'غ': 'ਗ', 'ف': 'ਫ', 'ق': 'ਕ', 'ک': 'ਕ', 'ك': 'ਕ',
  'گ': 'ਗ', 'ل': 'ਲ', 'م': 'ਮ', 'ن': 'ਨ', 'ں': 'ਂ', 'ݨ': 'ਣ', 'و': 'ਵ', 'ہ': 'ਹ', 'ھ': '੍ਹ', 'ه': 'ਹ',
  'ی': 'ੲ', 'ے': 'ੲ', 'ي': 'ੲ', 'ئ': 'ੲ',
};
const fromShahmukhi = (s: string) => s.replace(/[؀-ۿݐ-ݿ]/g, (ch) => SHAHMUKHI[ch] ?? '');

/** Latin transliteration ("hari mera") → rough Gurmukhi skeleton. */
const LATIN_MULTI: [RegExp, string][] = [
  [/chh/g, 'ਛ'], [/kh/g, 'ਖ'], [/gh/g, 'ਘ'], [/ch/g, 'ਚ'], [/jh/g, 'ਝ'], [/th/g, 'ਥ'], [/dh/g, 'ਧ'],
  [/ph/g, 'ਫ'], [/bh/g, 'ਭ'], [/sh/g, 'ਸ'], [/ng/g, 'ਂ'],
];
const LATIN_SINGLE: Record<string, string> = {
  k: 'ਕ', g: 'ਗ', c: 'ਕ', j: 'ਜ', t: 'ਤ', d: 'ਦ', n: 'ਨ', p: 'ਪ', b: 'ਬ', m: 'ਮ', y: 'ਯ', r: 'ਰ', l: 'ਲ',
  v: 'ਵ', w: 'ਵ', s: 'ਸ', h: 'ਹ', f: 'ਫ', z: 'ਜ', q: 'ਕ', x: 'ਖ',
};
const fromLatinWord = (w: string) => {
  let s = w.toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  let lead = '';
  if (/^[aeiou]/.test(s)) lead = /^[ie]/.test(s) ? 'ੲ' : /^[uo]/.test(s) ? 'ੳ' : 'ਅ';
  for (const [re, g] of LATIN_MULTI) s = s.replace(re, g);
  s = s.replace(/[aeiou]/g, '').replace(/[a-z]/g, (ch) => LATIN_SINGLE[ch] || '');
  return lead + s;
};

/** Phrases recognisers invent on music/silence. */
const HALLUCINATIONS = [
  /thank(s| you)( for watching)?/gi, /subscribe/gi, /please like/gi, /ਸਬਸਕ੍ਰਾਈਬ/g, /ਧੰਨਵਾਦ/g, /music/gi,
  /\[[^\]]*\]/g, /\([^)]*\)/g,
];
/** Words so common in kirtan that they carry no information about which shabad it is. */
const STOP = new Set(['ਵਾਹਿਗੁਰੂ', 'ਵਾਹੇਗੁਰੂ', 'ਜੀ', 'ਹੈ', 'ਦੇ', 'ਕਾ', 'ਕੀ', 'ਕੇ', 'ਤੇ']);

export interface NormalisedTranscript {
  words: string[];        // Gurmukhi words (as recognised)
  skels: string[];        // base-letter skeletons
  letters: string;        // first letter per word, base letters
  /** All skeleton letters joined, ignoring word boundaries (recognisers split/merge words). */
  chars: string;
}

export const normaliseTranscript = (raw: string): NormalisedTranscript => {
  let t = raw;
  for (const re of HALLUCINATIONS) t = t.replace(re, ' ');
  t = fromShahmukhi(fromDevanagari(t));
  const tokens = t.split(/[\s,.;:!?"'“”‘’\-–—|।॥*]+/).filter(Boolean);
  const gurmukhiTokens = tokens.filter((x) => /[\u0a00-\u0a7f]/.test(x)).length;
  // Mostly Gurmukhi: Latin-only tokens are recogniser junk ("exploring"), drop them.
  const latinIsJunk = gurmukhiTokens >= tokens.length * 0.5;
  const words: string[] = [];
  for (const tok of tokens) {
    const hasG = /[\u0a00-\u0a7f]/.test(tok);
    let w: string;
    if (hasG) {
      // Stray Latin letters inside a Gurmukhi word ("ਦਰsਨ"): map them letter by letter.
      w = tok.replace(/[a-z]/gi, (ch) => LATIN_SINGLE[ch.toLowerCase()] || '').replace(/[^\u0a00-\u0a7f]/g, '');
    } else if (/[a-z]/i.test(tok)) {
      if (latinIsJunk) continue;
      w = fromLatinWord(tok);
    } else continue;
    if (!w || STOP.has(w)) continue;
    if (!skeleton(w)) continue;
    // Collapse immediate repeats ("ਹਰਿ ਹਰਿ ਹਰਿ" in the transcript is one sung phrase
    // repeated, but the source line may genuinely contain "ਹਰਿ ਹਰਿ" - keep max two).
    const n = words.length;
    if (n >= 2 && words[n - 1] === w && words[n - 2] === w) continue;
    words.push(w);
  }
  // Collapse repeated runs of 3+ words (a sung line repeated back-to-back).
  for (let len = Math.min(12, Math.floor(words.length / 2)); len >= 3; len--) {
    for (let i = 0; i + 2 * len <= words.length; i++) {
      const a = words.slice(i, i + len).join(' ');
      const b = words.slice(i + len, i + 2 * len).join(' ');
      if (a === b) { words.splice(i + len, len); i--; }
    }
  }
  const skels = words.map(skeleton);
  return { words, skels, letters: skels.map((s) => s[0] || '').join(''), chars: skels.join('') };
};

// ---------------------------------------------------------------------------
// Corpus index
// ---------------------------------------------------------------------------

interface Index {
  corpus: Corpus;
  vocab: Vocab;
  /** Word ids of every line. */
  lineIds: Int32Array[];
  wordPostings: Map<string, Int32Array>;
  simCache: Map<number, number>;
  lineSkels: string[][];
  postings: Map<string, Int32Array>;
  idf: Map<string, number>;
  /** Sound-class 4-grams of each line's letters, ignoring word boundaries. */
  charPostings: Map<string, Int32Array>;
  /** Encoded letters of each line (no spaces). */
  lineChars: Uint8Array[];
}

let indexCache: { corpus: Corpus; index: Index } | null = null;

const classKey = (letters: string, i: number) => cls(letters[i]) + cls(letters[i + 1]) + cls(letters[i + 2]);

/** Interned word skeletons shared by the corpus and transcripts. */
class Vocab {
  ids = new Map<string, number>();
  codes: Uint8Array[] = [];
  id(skel: string) {
    let id = this.ids.get(skel);
    if (id === undefined) { id = this.codes.length; this.ids.set(skel, id); this.codes.push(encode(skel)); }
    return id;
  }
}

export const buildIndex = (corpus: Corpus): Index => {
  if (indexCache?.corpus === corpus) return indexCache.index;
  const lineSkels = corpus.lines.map((l) => lineWords(l).map(skeleton).filter(Boolean));
  const lists = new Map<string, number[]>();
  const add = (key: string, line: number) => {
    let arr = lists.get(key);
    if (!arr) lists.set(key, (arr = []));
    if (arr[arr.length - 1] !== line) arr.push(line);
  };
  for (let i = 0; i < corpus.lines.length; i++) {
    const sk = lineSkels[i];
    // Include the first two words of the next line of the same shabad, so a transcript
    // that runs across a line break still produces matching trigrams.
    const nextSameShabad = i + 1 < corpus.lines.length && corpus.lineShabad[i + 1] === corpus.lineShabad[i];
    const tail = nextSameShabad ? lineSkels[i + 1].slice(0, 2) : [];
    const letters = [...sk, ...tail].map((s) => s[0]).join('');
    for (let k = 0; k + 2 < letters.length; k++) add(classKey(letters, k), i);
  }
  const postings = new Map<string, Int32Array>();
  const idf = new Map<string, number>();
  const N = corpus.lines.length;
  for (const [k, arr] of lists) {
    postings.set(k, Int32Array.from(arr));
    idf.set(k, Math.log(1 + N / arr.length));
  }
  const vocab = new Vocab();
  const lineIds = lineSkels.map((sk) => Int32Array.from(sk.map((w) => vocab.id(w))));
  // Second retrieval channel: whole words by sound-class skeleton (rare words are very telling).
  const wl = new Map<string, number[]>();
  lineSkels.forEach((sk, i) => {
    for (const w of sk) {
      if (w.length < 2) continue;
      const k = [...w].map(cls).join('');
      let arr = wl.get(k);
      if (!arr) wl.set(k, (arr = []));
      if (arr[arr.length - 1] !== i) arr.push(i);
    }
  });
  const wordPostings = new Map<string, Int32Array>();
  for (const [k, arr] of wl) if (arr.length <= 4000) wordPostings.set(k, Int32Array.from(arr));
  const cl = new Map<string, number[]>();
  const lineChars: Uint8Array[] = new Array(lineSkels.length);
  lineSkels.forEach((sk, i) => {
    const str = sk.join('');
    lineChars[i] = encode(str);
    const c = [...str].map(cls).join('');
    for (let k = 0; k + 3 < c.length; k++) {
      const key = c.slice(k, k + 4);
      let arr = cl.get(key);
      if (!arr) cl.set(key, (arr = []));
      if (arr[arr.length - 1] !== i) arr.push(i);
    }
  });
  const charPostings = new Map<string, Int32Array>();
  for (const [k, arr] of cl) if (arr.length <= 5000) charPostings.set(k, Int32Array.from(arr));
  const index = { corpus, vocab, lineIds, wordPostings, simCache: new Map<number, number>(), lineSkels, postings, idf, charPostings, lineChars };
  indexCache = { corpus, index };
  return index;
};

// ---------------------------------------------------------------------------
// 2 + 3. Retrieval and alignment
// ---------------------------------------------------------------------------

const dpPrev = new Float32Array(64);
const dpCur = new Float32Array(64);

const codeSim = (a: Uint8Array, b: Uint8Array) => {
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  if (m >= 63 || n >= 63) return a[0] === b[0] ? 0.5 : 0;
  let prev = dpPrev, cur = dpCur;
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    const ai = a[i - 1] * NL;
    for (let j = 1; j <= m; j++) {
      const del = prev[j] + 1, ins = cur[j - 1] + 1, sub = prev[j - 1] + COST[ai + b[j - 1]];
      cur[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
    }
    const t = prev; prev = cur; cur = t;
  }
  // First letters carry the most information in Gurbani search; weight them.
  const firstPenalty = COST[a[0] * NL + b[0]] * 0.5;
  const sim = 1 - (prev[m] + firstPenalty) / ((n > m ? n : m) + 0.5);
  return sim > 0 ? sim : 0;
};

const wordSim = (ix: Index, a: number, b: number) => {
  if (a === b) return 1;
  const key = a * 4194304 + b;
  let v = ix.simCache.get(key);
  if (v === undefined) {
    v = codeSim(ix.vocab.codes[a], ix.vocab.codes[b]);
    if (ix.simCache.size > 2_000_000) ix.simCache.clear();
    ix.simCache.set(key, v);
  }
  return v;
};

interface Alignment { score: number; tStart: number; tEnd: number; matched: number; strong: number; }

/** Smith-Waterman local alignment of transcript words against one line's words. */
const alignLine = (ix: Index, t: Int32Array, l: Int32Array): Alignment => {
  const GAP = -0.45;
  const n = t.length, m = l.length;
  let best: Alignment = { score: 0, tStart: 0, tEnd: 0, matched: 0, strong: 0 };
  const H = new Float32Array((n + 1) * (m + 1));
  const S = new Int32Array((n + 1) * (m + 1)); // start index in t
  const C = new Int16Array((n + 1) * (m + 1)); // matched word count
  const X = new Int16Array((n + 1) * (m + 1)); // near-exact word count
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sim = wordSim(ix, t[i - 1], l[j - 1]);
      const match = 2 * sim - 1; // > 0 when the words are more alike than not
      const d = H[(i - 1) * (m + 1) + (j - 1)] + match;
      const u = H[(i - 1) * (m + 1) + j] + GAP;
      const lft = H[i * (m + 1) + (j - 1)] + GAP;
      let v = 0, s = i - 1, c = 0, x = 0;
      const dg = (i - 1) * (m + 1) + (j - 1), up = (i - 1) * (m + 1) + j, lf = i * (m + 1) + (j - 1);
      if (d > v) {
        v = d;
        const cont = H[dg] > 0;
        s = cont ? S[dg] : i - 1;
        c = (cont ? C[dg] : 0) + (sim > 0.5 ? 1 : 0);
        x = (cont ? X[dg] : 0) + (sim >= 0.8 ? 1 : 0);
      }
      if (u > v) { v = u; s = S[up]; c = C[up]; x = X[up]; }
      if (lft > v) { v = lft; s = S[lf]; c = C[lf]; x = X[lf]; }
      const here = i * (m + 1) + j;
      H[here] = v; S[here] = s; C[here] = c; X[here] = x;
      if (v > best.score) best = { score: v, tStart: s, tEnd: i, matched: c, strong: x };
    }
  }
  return best;
};

export interface ShabadCandidate {
  shabad: number;
  /** 0–1 quality: share of transcript words explained by this shabad. */
  quality: number;
  /** Share of transcript words that match a word of the shabad almost exactly. */
  strong: number;
  /** Line that matched best (for highlighting / following). */
  line: number;
  raw: number;
}

/**
 * Letter-level local alignment of the whole transcript against a shabad's letters,
 * repeated on the uncovered part of the transcript (kirtan revisits lines). Robust to
 * words split or merged by the recogniser.
 */
const charAlign = (t: Uint8Array, s: Uint8Array) => {
  const n = t.length, m = s.length;
  const H = new Float32Array((n + 1) * (m + 1));
  const ST = new Int32Array((n + 1) * (m + 1));
  let best = 0, bi = 0, bs = 0;
  for (let i = 1; i <= n; i++) {
    const ti = t[i - 1];
    for (let j = 1; j <= m; j++) {
      const c = ti === 0 ? 1 : COST[ti * NL + s[j - 1]];
      const match = c === 0 ? 1 : c <= 0.25 ? 0.7 : c <= 0.6 ? 0.1 : -0.7;
      const dg = (i - 1) * (m + 1) + (j - 1);
      let v = H[dg] + match, st = H[dg] > 0 ? ST[dg] : i - 1;
      const up = H[(i - 1) * (m + 1) + j] - 0.8;
      if (up > v) { v = up; st = ST[(i - 1) * (m + 1) + j]; }
      const lf = H[i * (m + 1) + j - 1] - 0.8;
      if (lf > v) { v = lf; st = ST[i * (m + 1) + j - 1]; }
      if (v < 0) { v = 0; st = i; }
      H[i * (m + 1) + j] = v; ST[i * (m + 1) + j] = st;
      if (v > best) { best = v; bi = i; bs = st; }
    }
  }
  return { score: best, start: bs, end: bi };
};

/**
 * In 15–30 s, kirtan covers a few neighbouring lines plus the rahao. Scoring a shabad on
 * its best such block (instead of all its lines) stops long banis winning by chance.
 */
const WINDOW_LINES = 3;

const blocksOf = (ix: Index, shabad: number) => {
  const [, , , first, count] = ix.corpus.meta.shabads[shabad];
  const rahao: number[] = [];
  for (let i = first; i < first + count; i++) {
    if (ix.corpus.lines[i].includes('ਰਹਾਉ')) { if (i > first) rahao.push(i - 1); rahao.push(i); }
  }
  const blocks: number[][] = [];
  const last = Math.max(first, first + count - WINDOW_LINES);
  for (let k = first; k <= last; k++) {
    const set = new Set<number>(rahao);
    for (let i = k; i < Math.min(first + count, k + WINDOW_LINES); i++) set.add(i);
    blocks.push([...set].sort((x, y) => x - y));
  }
  return blocks;
};

const charScore = (ix: Index, shabad: number, t: Uint8Array) => {
  let best = 0;
  for (const block of blocksOf(ix, shabad)) {
    let len = 0;
    for (const i of block) len += ix.lineChars[i].length + 1;
    const s = new Uint8Array(len);
    let p = 0;
    for (const i of block) { s.set(ix.lineChars[i], p); p += ix.lineChars[i].length + 1; } // 0 separates lines
    let remaining = t;
    let total = 0;
    for (let round = 0; round < 3; round++) {
      const a = charAlign(remaining, s);
      if (a.score < 4) break;
      total += a.score;
      remaining = remaining.slice();
      remaining.fill(0, a.start, a.end); // mask: 0 never matches
    }
    if (total > best) best = total;
  }
  return t.length ? best / t.length : 0; // ~ share of letters explained
};

const scoreShabad = (ix: Index, shabad: number, t: Int32Array): ShabadCandidate => {
  const [, , , first, count] = ix.corpus.meta.shabads[shabad];
  const perLine = new Map<number, Alignment>();
  for (let i = first; i < first + count; i++) {
    const l = ix.lineIds[i];
    if (!l.length) continue;
    const a = alignLine(ix, t, l);
    if (a.score > 0.8 && a.matched >= 2) perLine.set(i, a);
  }
  let best: ShabadCandidate = { shabad, quality: 0, strong: 0, line: first, raw: 0 };
  for (const block of blocksOf(ix, shabad)) {
    // Greedy cover inside the block: the rahao, a line, then the rahao again.
    const alns = block.filter((i) => perLine.has(i)).map((i) => ({ a: perLine.get(i)!, line: i }));
    if (!alns.length) continue;
    alns.sort((x, y) => y.a.score - x.a.score);
    const used = new Uint8Array(t.length);
    let total = 0, explained = 0, strong = 0;
    for (const { a } of alns) {
      let overlap = 0;
      for (let k = a.tStart; k < a.tEnd; k++) overlap += used[k];
      if (overlap > (a.tEnd - a.tStart) * 0.3) continue;
      for (let k = a.tStart; k < a.tEnd; k++) used[k] = 1;
      total += a.score;
      explained += a.matched;
      strong += a.strong;
    }
    if (total > best.raw) {
      best = {
        shabad,
        raw: total,
        line: alns[0].line,
        quality: t.length ? Math.min(1, explained / t.length) : 0,
        strong: t.length ? Math.min(1, strong / t.length) : 0,
      };
    }
  }
  return best;
};

/** Source weighting: Darbar Sahib kirtan is overwhelmingly from Sri Guru Granth Sahib Ji. */
const SOURCE_PRIOR: Record<string, number> = { SGGS: 1, VBGJ: 0.92, GZNL: 0.9, GJNL: 0.9, JBNL: 0.85, ZNNL: 0.85, KSBG: 0.85, SDGR: 0.85, ARDS: 0.6 };

export const rankShabads = (ix: Index, tr: NormalisedTranscript, opts: { restrictTo?: number; shortlist?: number } = {}): ShabadCandidate[] => {
  if (tr.skels.length < 3) return [];
  const t = Int32Array.from(tr.skels.map((w) => ix.vocab.id(w)));
  const c = ix.corpus;
  let shortlist: number[];
  if (opts.restrictTo !== undefined) {
    shortlist = [opts.restrictTo];
  } else {
    const lineScore = new Map<number, number>();
    const seenKeys = new Set<string>();
    for (let k = 0; k + 2 < tr.letters.length; k++) {
      const key = classKey(tr.letters, k);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const p = ix.postings.get(key);
      if (!p || p.length > 6000) continue; // too common to help
      const w = ix.idf.get(key)!;
      for (let i = 0; i < p.length; i++) lineScore.set(p[i], (lineScore.get(p[i]) || 0) + w);
    }
    const N = c.lines.length;
    const cc = [...tr.chars].map(cls).join('');
    const seenChar = new Set<string>();
    for (let k = 0; k + 3 < cc.length; k++) {
      const key = cc.slice(k, k + 4);
      if (seenChar.has(key)) continue;
      seenChar.add(key);
      const p = ix.charPostings.get(key);
      if (!p) continue;
      const wgt = Math.log(1 + N / p.length) * 0.6;
      for (let i = 0; i < p.length; i++) lineScore.set(p[i], (lineScore.get(p[i]) || 0) + wgt);
    }
    const seenWords = new Set<string>();
    for (const w of tr.skels) {
      if (w.length < 2) continue;
      const k = [...w].map(cls).join('');
      if (seenWords.has(k)) continue;
      seenWords.add(k);
      const p = ix.wordPostings.get(k);
      if (!p) continue;
      const wgt = Math.log(1 + N / p.length) * 0.8;
      for (let i = 0; i < p.length; i++) lineScore.set(p[i], (lineScore.get(p[i]) || 0) + wgt);
    }
    const shabadScore = new Map<number, number[]>();
    for (const [line, s] of lineScore) {
      const sh = c.lineShabad[line];
      const arr = shabadScore.get(sh) || [];
      arr.push(s);
      shabadScore.set(sh, arr);
    }
    const ranked = [...shabadScore.entries()]
      .map(([sh, arr]) => [sh, arr.sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0)] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, opts.shortlist ?? 60);
    shortlist = ranked.map(([sh]) => sh);
  }
  const src = (sh: number) => c.meta.sections[c.meta.shabads[sh][1]]?.src;
  const tc = encode(tr.chars);
  return shortlist
    .map((sh) => {
      const r = scoreShabad(ix, sh, t);
      const cq = charScore(ix, sh, tc);
      // Word alignment is precise when word boundaries are right; letter alignment
      // survives split/merged words. Use whichever explains the transcript better.
      const charRaw = cq * t.length * 1.1;
      return charRaw > r.raw
        ? { ...r, raw: charRaw, quality: Math.max(r.quality, Math.min(1, cq)), strong: Math.max(r.strong, Math.min(1, cq * 0.9)) }
        : r;
    })
    .map((r) => ({ ...r, raw: r.raw * (SOURCE_PRIOR[src(r.shabad)] ?? 0.85) }))
    .filter((r) => r.raw > 0)
    .sort((a, b) => b.raw - a.raw);
};

// ---------------------------------------------------------------------------
// 4 + 5. Fusion across alternatives and windows, confidence
// ---------------------------------------------------------------------------

export interface MatchResult {
  shabad: number;
  line: number;
  confidence: number;   // 0–1
  quality: number;
  runnersUp: { shabad: number; confidence: number }[];
  transcript: string;
  windows: number;
}

export class ShabadMatcher {
  private evidence = new Map<number, { score: number; line: number; quality: number; strong: number }>();
  private windows = 0;
  debug: { strong: number; margin: number; quality: number; score: number } | null = null;
  private lastTranscript = '';

  constructor(private ix: Index) {}

  reset() { this.evidence.clear(); this.windows = 0; this.lastTranscript = ''; }

  /**
   * Adds one listening window. `alternatives` are the recogniser's n-best transcripts
   * for that window, best first.
   */
  addWindow(alternatives: string[], opts: { restrictTo?: number } = {}): MatchResult | null {
    // Older windows fade so a change of shabad is picked up within a couple of windows.
    for (const [k, v] of this.evidence) {
      v.score *= 0.55;
      if (v.score < 0.05) this.evidence.delete(k);
    }
    this.windows++;
    const weights = [1, 0.6, 0.45, 0.35, 0.3];
    alternatives.slice(0, weights.length).forEach((alt, i) => {
      const tr = normaliseTranscript(alt);
      if (i === 0) this.lastTranscript = tr.words.join(' ');
      for (const r of rankShabads(this.ix, tr, opts).slice(0, 8)) {
        const e = this.evidence.get(r.shabad) || { score: 0, line: r.line, quality: 0, strong: 0 };
        e.score += r.raw * weights[i] * (0.4 + r.quality);
        if (i === 0 || r.quality > e.quality) { e.line = r.line; e.quality = Math.max(e.quality, r.quality); }
        e.strong = Math.max(e.strong, r.strong);
        this.evidence.set(r.shabad, e);
      }
    });
    return this.result();
  }

  result(): MatchResult | null {
    const ranked = [...this.evidence.entries()].sort((a, b) => b[1].score - a[1].score);
    if (!ranked.length) return null;
    const [best, e] = ranked[0];
    const second = ranked[1]?.[1].score ?? 0;
    const margin = e.score > 0 ? (e.score - second) / e.score : 0;     // 0..1
    // Calibrated on simulated noisy transcripts across the corpus: the margin over the
    // runner-up separates right from wrong far better than absolute similarity, which is
    // high for any shabad sharing common words. ≥0.7 ⇔ margin ≳ 0.3 with good word matches:
    // kept 86 % of correct answers in one window and 0 of the wrong ones.
    const clamp = (x: number) => Math.max(0, Math.min(1, x));
    const confidence = clamp(0.75 * clamp(margin / 0.45) + 0.25 * clamp(e.strong / 0.6));
    this.debug = { strong: e.strong, margin, quality: e.quality, score: e.score };
    return {
      shabad: best,
      line: e.line,
      confidence,
      quality: e.quality,
      runnersUp: ranked.slice(1, 4).map(([s, v]) => ({ shabad: s, confidence: e.score ? Math.min(1, v.score / e.score) * confidence : 0 })),
      transcript: this.lastTranscript,
      windows: this.windows,
    };
  }
}

export const createMatcher = (corpus: Corpus) => new ShabadMatcher(buildIndex(corpus));

/** For first-letter folding used by callers that want the same normalisation. */
export const foldLetter = baseLetter;

/** Debug helper (tests only): component scores of one shabad for a transcript. */
export const _explain = (corpus: Corpus, raw: string, shabad: number) => {
  const ix = buildIndex(corpus);
  const tr = normaliseTranscript(raw);
  const t = Int32Array.from(tr.skels.map((w) => ix.vocab.id(w)));
  const w = scoreShabad(ix, shabad, t);
  return { words: tr.words.join(' '), chars: tr.chars, wordRaw: w.raw, quality: w.quality, charQ: charScore(ix, shabad, encode(tr.chars)), letters: tr.chars.length, shabadLines: corpus.meta.shabads[shabad][4] };
};
