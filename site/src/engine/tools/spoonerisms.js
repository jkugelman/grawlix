'use strict';

import { hashOf } from '../byte-keys.js';
import { hasCmuDict } from '../cmu-dict.js';
import { SPACING_PASS } from '../space-out.js';
import { displayOf } from '../norm.js';
import { canon, phoneticSpacing, prepReading, readEntry, tableSplits } from '../phone-reading.js';
import { makeTrades } from '../spoonerisms.js';
import { WORDS_PASS, prepareSwaps, replaySwaps, swapsOf, phrasesOf } from '../spoonerize.js';
import { savedIndex } from './shared.js';
import { buildHelpHTML } from '../../core/util.js';

// ─── Pairs ───────────────────────────────────────────

const TIERS = { exact: 0, inner: 1, partial: 2, loose: 3 };
const TRADES = { loose: makeTrades(TIERS, { onsets: true }), strict: makeTrades(TIERS, { strict: true, onsets: true }) };

function isPair(a, b, mode) {
  const [x, y] = a.norm < b.norm ? [a, b] : [b, a];
  if (x.norm === y.norm || Math.min(x.norm.length, y.norm.length) < 3) return false;
  if (x.words === y.words) return false;   // the same words in another order
  const tier = TRADES[mode].pair(x, y);
  return tier !== Infinity && !(tier > TIERS.exact && (x.sound.spelled || y.sound.spelled));
}

// ─── Pair index ──────────────────────────────────────

const INDEX_KEY = 'spoonerisms/index';
const READ_PASS = { key: 'spoonerisms/read', artifact: INDEX_KEY, weight: 20 };
const PAIR_PASS = { key: INDEX_KEY, weight: 7 };
const BYTES_PER_PAIR_SLOT = 64;

const bagHash = (full) => hashOf(full.slice().sort());

function readerOf(spacing) {
  const splits = tableSplits(spacing);
  return {
    entry({ norm, display }) {
      const read = hasCmuDict() ? readEntry(display, splits) : null;
      return read && { norm, words: read.letters.sort().join(' '), sound: prepReading(read) };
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
    const partners = new Map();
    for (const key of set) {
      const [a, b] = key.split('|');
      for (const [norm, partner] of [[a, b], [b, a]]) {
        const found = partners.get(norm);
        if (found) found.push(partner);
        else partners.set(norm, [partner]);
        bytes += BYTES_PER_PAIR_SLOT + 2 * (norm.length + partner.length);
      }
    }
    return partners;
  };
  const index = { loose: byNorm(pairs.loose), strict: byNorm(pairs.strict) };
  return { index, bytes };
}

const isDiy = (params) => params.match === 'diy';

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
  kind: params => (isDiy(params) ? 'filter' : 'transform'),
  matchOn: 'both', marksMany: true,
  input: params => (isDiy(params) ? 'highlight' : 'plain'), output: 'plain',
  passes: params => [SPACING_PASS, ...(isDiy(params) ? [WORDS_PASS] : [READ_PASS, PAIR_PASS])],
  async prepare(params, ctx) {
    if (isDiy(params)) return prepareSwaps(ctx);
    const reader = readerOf(await phoneticSpacing(ctx));
    const { strict, loose } = await pairIndex(ctx, reader);
    return { partners: params.match === 'strict' ? strict : loose };
  },
  replay: (params, ctx) => replaySwaps(ctx),
  held: ({ words }) => words,
  // Both directions of a pair, which `unify` folds into one ↔ row.
  run: (wlEntry, prepared) => (prepared.partners
    ? prepared.partners.get(wlEntry.norm)?.map(entry => ({ entry }))
    : swapsOf(wlEntry, prepared)),
  phrases: phrasesOf,
};
