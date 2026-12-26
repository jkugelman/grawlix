'use strict';

import { hasCmuDict } from '../phonetics.js';
import { SPACING_PASS } from '../space-out.js';
import { displayOf } from '../norm.js';
import { prep, prepServices, boring } from '../twins.js';
import { readEntry, canon } from '../twins-sound.js';
import { tableSplits } from '../phone-reading.js';
import { makeTrades } from '../spoonerisms.js';
import { WORDS_PASS, prepareSwaps, replaySwaps, swapsOf, phrasesOf } from '../spoonerize.js';
import { phoneticSpacing, savedIndex } from './shared.js';
import { buildHelpHTML } from '../../core/util.js';

// ─── Pairs ───────────────────────────────────────────

const TIERS = { exact: 0, inner: 1, partial: 2, loose: 3 };
const TRADES = { loose: makeTrades(TIERS, { onsets: true }), strict: makeTrades(TIERS, { strict: true, onsets: true }) };

function isPair(a, b, mode) {
  const [x, y] = a.norm < b.norm ? [a, b] : [b, a];
  if (x.norm === y.norm || Math.min(x.norm.length, y.norm.length) < 3) return false;
  if ((x.words && x.words === y.words) || boring(x, y) === 'forms') return false;
  const tier = TRADES[mode].pair(x, y);
  return tier !== Infinity && !(tier > TIERS.exact && (x.sound.spelled || y.sound.spelled));
}

// ─── Pair index ──────────────────────────────────────

const INDEX_KEY = 'spoonerisms/index';
const READ_PASS = { key: 'spoonerisms/read', artifact: INDEX_KEY, weight: 20 };
const PAIR_PASS = { key: INDEX_KEY, weight: 7 };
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
    entry({ norm, display }) {
      const sound = hasCmuDict() ? svc.sound(display) : null;
      return sound && { ...prep({ norm, display }, svc), sound };
    },
    // prepReading's `full` alone, skipping its reduced form: read any other way,
    // the bags no longer match `entry`'s and pairs silently go missing.
    phones(display) {
      const read = hasCmuDict() ? readEntry(display, splits) : null;
      return read ? read.variants.map((v) => canon(v.words, false).p) : [];
    },
  };
}

// A trade only moves phones, so a pair always holds the same phones in some
// order: comparing only entries that share a bag of sorted phones misses none.
async function sharedBags(ctx, reader) {
  const { entries } = ctx.wordlist, ents = [], bags = [], keys = [];
  await ctx.forEach(entries, (wlEntry, i) => {
    for (const full of reader.phones(displayOf(wlEntry))) { ents.push(i); bags.push(bagHash(full)); keys.push(hashOf(full)); }
  }, READ_PASS);
  const order = Uint32Array.from(bags.keys()).sort((i, j) => bags[i] - bags[j]);
  const shared = [];
  for (let lo = 0, hi; lo < order.length; lo = hi) {
    let differ = false;
    for (hi = lo + 1; hi < order.length && bags[order[hi]] === bags[order[lo]]; hi++) differ ||= keys[order[hi]] !== keys[order[lo]];
    if (differ) shared.push(Array.from(order.subarray(lo, hi), (k) => entries[ents[k]]));
  }
  return shared;
}

const pairIndex = (ctx, reader) => savedIndex(ctx, INDEX_KEY, [READ_PASS, PAIR_PASS], () => buildPairIndex(ctx, reader));

async function buildPairIndex(ctx, reader) {
  const read = new Map();
  const entryOf = (wlEntry) => {
    if (!read.has(wlEntry)) read.set(wlEntry, reader.entry({ norm: wlEntry.norm, display: displayOf(wlEntry) }));
    return read.get(wlEntry);
  };
  const pairs = { loose: new Set(), strict: new Set() };
  await ctx.forEach(await sharedBags(ctx, reader), (rows) => {
    const members = [...new Set(rows)].map(entryOf).filter(Boolean);
    members.forEach((x, a) => {
      for (const y of members.slice(a + 1)) {
        if (!isPair(x, y, 'loose')) continue;
        const key = [x.norm, y.norm].sort().join('|');
        pairs.loose.add(key);
        if (isPair(x, y, 'strict')) pairs.strict.add(key);
      }
    });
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
  const index = { loose: byNorm(pairs.loose), strict: byNorm(pairs.strict) };
  return { index, bytes };
}

// ─── Tool ────────────────────────────────────────────

export default {
  name: 'Spoonerisms', icon: '🥄', category: 'phonetics', released: '2026-12-24',
  desc: 'Entries that trade their opening sounds',
  details: 'Compares sounds, not spelling. Strict swaps the opening sounds of two words. Loose is more playful: sounds can also swap inside a word, or the spaces can move. DIY finds phrases you could spoonerize yourself: each row marks two words that make new words when they swap opening sounds. Join the pieces of one color to hear them.',
  keywords: 'diy invent generate new swap switch exchange consonant sound phonetic slip tongue',
  examples: [
    { out: ['light rain · right lane', 'cat flap · flat cap', 'gas main · mass gain'] },
    { out: ['demo · meadow'], note: 'loose, inside a word' },
    { out: ['tree pose · Pete Rose'], note: 'loose, spaces move' },
    { out: ['lettuce · tell us'], note: 'loose' },
    { out: ['[1:f][ace] [p][1:ainting]'], note: 'DIY: pace fainting' },
  ],
  assets: ['cmudict', 'cmuSupplement', 'unigrams'],
  params: [
    { key: 'match', type: 'range', default: 'diy',
      help: buildHelpHTML([
        ['Strict', 'two words swap their opening sounds: light rain → right lane'],
        ['Loose', 'also swaps sounds inside a word (demo → meadow) or across the spaces (tree pose → Pete Rose)'],
        ['DIY', 'phrases to spoonerize yourself. Matching colors make the new words: face painting (pace fainting)'],
      ], { cols: 1 }),
      choices: [
        { value: 'strict', label: 'Strict' },
        { value: 'loose', label: 'Loose' },
        { value: 'diy', label: 'DIY' },
      ] },
  ],
  kind: (params, grouped) => (grouped ? 'group' : 'filter'),
  matchOn: 'both', input: 'highlight', marksMany: true,
  groupedWhen: params => params.match !== 'diy',
  passes: [SPACING_PASS, WORDS_PASS],
  prepare: (params, ctx) => prepareSwaps(ctx),
  replay: (params, ctx) => replaySwaps(ctx),
  held: ({ words }) => words,
  run: swapsOf,
  phrases: phrasesOf,
  group: {
    passes: [SPACING_PASS, READ_PASS, PAIR_PASS],
    weights: { keys: 0.5, groups: 0.5 },
    async prepare(params, ctx) {
      const reader = readerOf(ctx, await phoneticSpacing(ctx));
      return { keysByNorm: (await pairIndex(ctx, reader))[params.match === 'loose' ? 'loose' : 'strict'] };
    },
    key: (norm, { keysByNorm }) => keysByNorm.get(norm) ?? [],
  },
};
