'use strict';

import { hasCmuDict } from '../phonetics.js';
import { SPACING_PASS } from '../space-out.js';
import { displayOf, toNorm } from '../norm.js';
import { prep, prepServices, boring } from '../twins.js';
import { readEntry, canon } from '../twins-sound.js';
import { tableSplits } from '../phone-reading.js';
import { makeTrades } from '../spoonerisms.js';
import { findRow, mergedRowsForNorm } from '../corpus.js';
import { phoneticSpacing } from './shared.js';
import { buildHelpHTML } from '../../core/util.js';

// ─── Pairs ───────────────────────────────────────────

const TIERS = { exact: 0, inner: 1, partial: 2, loose: 3 };
const TRADES = { loose: makeTrades(TIERS, { onsets: true }), strict: makeTrades(TIERS, { strict: true, onsets: true }) };
const modeOf = params => (params.match === 'loose' ? 'loose' : 'strict');

function isPair(a, b, mode) {
  const [x, y] = a.norm < b.norm ? [a, b] : [b, a];
  if (x.norm === y.norm || Math.min(x.norm.length, y.norm.length) < 3) return false;
  if ((x.words && x.words === y.words) || boring(x, y) === 'forms') return false;
  const tier = TRADES[mode].pair(x, y);
  return tier !== Infinity && !(tier > TIERS.exact && (x.sound.spelled || y.sound.spelled));
}

// ─── Sound index ─────────────────────────────────────

// A trade only moves phones, so a pair always holds the same phones in some
// order: a reading's sorted phones (its bag) narrow every search to the
// handful of entries sharing one, the only ones it can trade with.
const INDEX_KEY = 'spoonerisms/index';
const READ_PASS = { key: INDEX_KEY, weight: 20 };
const PAIRS_KEY = 'spoonerisms/pairs';
const PAIR_PASS = { key: PAIRS_KEY, weight: 7 };
const BYTES_PER_PAIR_SLOT = 64;

const hashOf = (phones) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < phones.length; i++) h = Math.imul(h ^ phones[i], 0x01000193);
  return h >>> 0;
};
const bagHash = (full) => hashOf(full.slice().sort());

function readerOf(ctx, spacing) {
  const svc = prepServices(ctx.vocab, spacing), splits = tableSplits(spacing);
  return {
    entry(display, norm, typed = false) {
      const sound = hasCmuDict() ? svc.sound(display, typed) : null;
      return sound && { ...prep({ norm, display }, svc), sound };
    },
    // prepReading's `full` alone, skipping its reduced form: read any other way,
    // the bags no longer match `entry`'s and pairs silently go missing.
    phones(display) {
      const read = hasCmuDict() ? readEntry(display, splits) : null;
      return read ? read.variants.map((v) => canon(v.words, false).p) : null;
    },
  };
}

// No patch: it holds indices into `ctx.wordlist.entries`, which an edit
// shifts, so a patched index would silently pair the wrong rows.
async function soundIndex(ctx, reader) {
  const cached = ctx.cache.get(INDEX_KEY);
  if (cached) return cached;
  const ents = [], bags = [], keys = [];
  await ctx.forEach(ctx.wordlist.entries, (wlEntry, i) => {
    for (const full of reader.phones(displayOf(wlEntry)) ?? []) { ents.push(i); bags.push(bagHash(full)); keys.push(hashOf(full)); }
  }, READ_PASS);
  const order = Uint32Array.from(bags.keys()).sort((i, j) => bags[i] - bags[j]);
  const index = {
    bags: Uint32Array.from(order, (i) => bags[i]),
    ents: Uint32Array.from(order, (i) => ents[i]),
    keys: Uint32Array.from(order, (i) => keys[i]),
  };
  ctx.cache.put(INDEX_KEY, index, index.bags.byteLength * 3);
  return index;
}

function bagRange(bags, h) {
  let lo = 0, hi = bags.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (bags[mid] < h) lo = mid + 1; else hi = mid; }
  let end = lo;
  while (end < bags.length && bags[end] === h) end++;
  return [lo, end];
}

// ─── Typed entry ─────────────────────────────────────

function matcher(text, ctx, spacing, index, mode) {
  const reader = readerOf(ctx, spacing), { wordlist } = ctx;
  // A listed entry is read as each of its listed spellings, as all-mode reads
  // them: typed text arrives lowercased, and lowercase CDE no longer reads as
  // letters, so reading the text itself would miss CDE / DEECE from one end.
  const norm = toNorm(text);
  const listed = mergedRowsForNorm(wordlist, norm);
  const qs = (listed.length ? listed.map((w) => reader.entry(displayOf(w), norm)) : [reader.entry(text, norm, true)]).filter(Boolean);
  const bags = new Set(qs.flatMap((q) => q.sound.vs.map((v) => bagHash(v.full))));
  const pairsWith = (row) => !!row && qs.some((q) => isPair(q, row, mode));
  const hits = new Set();
  if (qs.length && index) {
    const seen = new Set();
    for (const bag of bags) {
      const [lo, hi] = bagRange(index.bags, bag);
      for (let k = lo; k < hi; k++) {
        const i = index.ents[k];
        if (seen.has(i)) continue;
        seen.add(i);
        const wlEntry = wordlist.entries[i], display = displayOf(wlEntry);
        if (pairsWith(reader.entry(display, wlEntry.norm))) hits.add(display);
      }
    }
  }
  return (wlEntry) => {
    const display = displayOf(wlEntry);
    if (hits.has(display)) return true;
    const listedRow = wlEntry._i != null ? wordlist.entries[wlEntry._i] === wlEntry : !!findRow(wordlist, wlEntry.norm, wlEntry.display);
    if (listedRow) return false;
    // A row an upstream transform made (Space out's respacing) isn't in the
    // index, and a lookup alone would silently drop its pairs.
    const row = reader.entry(display, wlEntry.norm);
    return !!row && row.sound.vs.some((v) => bags.has(bagHash(v.full))) && pairsWith(row);
  };
}

// ─── All pairs ───────────────────────────────────────

async function pairIndex(ctx, reader, index) {
  const cached = ctx.cache.get(PAIRS_KEY);
  if (cached) return cached;
  const runs = [];
  for (let lo = 0; lo < index.bags.length;) {
    let hi = lo + 1;
    while (hi < index.bags.length && index.bags[hi] === index.bags[lo]) hi++;
    for (let k = lo + 1; k < hi; k++) if (index.keys[k] !== index.keys[lo]) { runs.push([lo, hi]); break; }
    lo = hi;
  }
  const entries = new Map();
  const entryAt = (i) => {
    if (!entries.has(i)) { const w = ctx.wordlist.entries[i]; entries.set(i, reader.entry(displayOf(w), w.norm)); }
    return entries.get(i);
  };
  const pairs = { loose: new Set(), strict: new Set() };
  await ctx.forEach(runs, ([lo, hi]) => {
    const members = [...new Set(index.ents.subarray(lo, hi))];
    for (let a = 0; a < members.length; a++) for (let b = a + 1; b < members.length; b++) {
      const x = entryAt(members[a]), y = entryAt(members[b]);
      if (!x || !y || x.norm === y.norm) continue;
      const key = x.norm < y.norm ? `${x.norm}|${y.norm}` : `${y.norm}|${x.norm}`;
      if (!isPair(x, y, 'loose')) continue;
      pairs.loose.add(key);
      if (isPair(x, y, 'strict')) pairs.strict.add(key);
    }
  }, PAIR_PASS);
  let bytes = 0;
  const byNorm = (set) => {
    const keysByNorm = new Map();
    for (const key of set) {
      for (const norm of key.split('|')) {
        const keys = keysByNorm.get(norm);
        if (keys) keys.push(key);
        else keysByNorm.set(norm, [key]);
        bytes += BYTES_PER_PAIR_SLOT + 2 * (key.length + norm.length);
      }
    }
    return keysByNorm;
  };
  const out = { loose: byNorm(pairs.loose), strict: byNorm(pairs.strict) };
  ctx.cache.put(PAIRS_KEY, out, bytes);
  return out;
}

// ─── Tool ────────────────────────────────────────────

async function readyIndex(ctx) {
  const spacing = await phoneticSpacing(ctx);
  const reader = readerOf(ctx, spacing);
  return { spacing, reader, index: await soundIndex(ctx, reader) };
}

export default {
  name: 'Spoonerisms', icon: '🥄', category: 'phonetics', released: '2026-12-24',
  desc: 'Entries that trade their opening sounds',
  details: 'Compares sounds, not spelling. Strict swaps the opening sounds of two words. Loose is more playful: sounds can also swap inside a word, or the spaces can move.',
  keywords: 'swap switch exchange consonant sound phonetic slip tongue',
  examples: [
    { in: 'light rain', out: ['right lane'] },
    { in: 'cat flap', out: ['flat cap'] },
    { in: 'gas main', out: ['mass gain'] },
    { in: 'demo', out: ['meadow'], note: 'loose, inside a word' },
    { in: 'tree pose', out: ['Pete Rose'], note: 'loose, spaces move' },
    { in: 'lettuce', out: ['tell us'], note: 'loose' },
  ],
  assets: ['cmudict', 'cmuSupplement', 'unigrams'],
  passes: [SPACING_PASS, READ_PASS],
  params: [
    { placeholder: 'entry' },
    { key: 'match', type: 'range', default: 'strict',
      help: buildHelpHTML([
        ['Strict', 'two words swap their opening sounds: light rain → right lane'],
        ['Loose', 'also swaps sounds inside a word (demo → meadow) or across the spaces (tree pose → Pete Rose)'],
      ], { cols: 1 }),
      choices: [
        { value: 'strict', label: 'Strict' },
        { value: 'loose', label: 'Loose' },
      ] },
  ],
  kind: 'filter', input: 'plain', output: 'plain',
  matchOn: 'both',
  isInert: params => !(params.entry || '').trim(),
  async prepare(params, ctx) {
    const { spacing, index } = await readyIndex(ctx);
    return { pairsWith: matcher((params.entry || '').trim(), ctx, spacing, index, modeOf(params)) };
  },
  run: (wlEntry, { pairsWith }) => pairsWith(wlEntry),
  group: {
    passes: [SPACING_PASS, READ_PASS, PAIR_PASS],
    weights: { keys: 0.5, groups: 0.5 },
    async prepare(params, ctx) {
      const { reader, index } = await readyIndex(ctx);
      return { keysByNorm: (await pairIndex(ctx, reader, index))[modeOf(params)] };
    },
    key: (norm, { keysByNorm }) => keysByNorm.get(norm) ?? [],
  },
};
