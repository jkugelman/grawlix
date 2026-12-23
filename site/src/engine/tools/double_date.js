'use strict';

import { preferRow } from '../corpus.js';
import { displayOf, isUnspaced, splitWords, toNorm, wordBreaks } from '../norm.js';
import { SEARCH_KINDS } from '../search.js';
import { loadSpacingCorpus, spacingReader } from '../space-out.js';

const SUFFIXES = new Set(['s', 'es', 'd', 'ed', 'ing', 'r', 'er', 'ers', 'y', 'ly', 'ness', 'able']);
const PREFIXES = new Set(['re', 'un']);
const ARTICLE_RE = /^\P{L}*a\s/u;

const sideOf = v => (v === 'before' ? 'before' : 'after');

function parseDates(params) {
  const { first = '', second = '' } = params;
  return [
    { term: first || second, before: sideOf(params['first-side']) === 'before' },
    { term: second || first, before: sideOf(params['second-side']) === 'before' },
  ];
}

// A spaced compound must break where the word and the term meet, or NOW HERE would
// count as NO + WHERE.
async function indexCompounds({ term, before }, entries, y) {
  const compounds = new Map();
  const needsBreak = !before && SUFFIXES.has(term), needsSpace = before && PREFIXES.has(term);
  const noArticle = before && term === 'a';
  for (const entry of entries) {
    if (y.due()) await y.yield();
    const { norm } = entry;
    if (norm.length <= term.length || !(before ? norm.startsWith(term) : norm.endsWith(term))) continue;
    const join = before ? term.length : norm.length - term.length;
    const breaks = wordBreaks(entry);
    if ((needsBreak || breaks.length) && !breaks.includes(join)) continue;
    if (needsSpace && toNorm(displayOf(entry).split(/\s/)[0]) !== term) continue;
    if (noArticle && ARTICLE_RE.test(displayOf(entry))) continue;
    const word = before ? norm.slice(join) : norm.slice(0, join);
    const best = compounds.get(word);
    if (!best || preferRow(entry, best)) compounds.set(word, entry);
  }
  return compounds;
}

function secondWordStart(entry, pairsUp, spacing) {
  const { norm } = entry;
  const display = displayOf(entry);
  if (!isUnspaced(display)) {
    const words = splitWords(display).map(toNorm);
    return words.length === 2 && words[0] && words[1] && pairsUp(norm, words[0].length) ? words[0].length : 0;
  }
  // Reading an entry costs a segmenter pass, so rule it out on its compounds first.
  let possible = false;
  for (let at = 2; at <= norm.length - 2 && !possible; at++) possible = pairsUp(norm, at);
  if (!possible) return 0;
  const parts = spacing.best(norm);
  if (parts?.length !== 2) return 0;
  const at = toNorm(parts[0]).length;
  return at >= 2 && norm.length - at >= 2 && pairsUp(norm, at) ? at : 0;
}

const mark = (start, length, i) => [{ start, end: start + length, kind: SEARCH_KINDS[i] }];

function toLanes(entry, at, dates, compounds) {
  const words = [entry.norm.slice(0, at), entry.norm.slice(at)];
  return [
    { entry, highlights: [...mark(0, at, 0), ...mark(at, words[1].length, 1)] },
    ...dates.map(({ term, before }, i) => ({
      entry: compounds[i].get(words[i]),
      highlights: mark(before ? term.length : 0, words[i].length, i),
    })),
  ];
}

export default {
  name: 'Double date', icon: '🥂', category: 'phrases', released: '2026-12-15',
  desc: 'Two-word phrases where each word pairs with a partner',
  details: 'Type a partner for each word, or one for both. <svg width="14" height="14" role="img" aria-label="The swap button"><use href="#icon-swap"/></svg> puts it before or after its word.',
  keywords: 'compound partner shared word before after common',
  examples: [
    { in: '…ball + …chain', out: ['[fast] [1:food]'] },
    { in: 'blue… + blue…', out: ['[blood] [1:moon]'] },
    { in: '…house', out: ['[green] [1:light]'] },
  ],
  assets: ['unigrams'],
  params: [
    { key: 'first', placeholder: 'partner', norm: true },
    { key: 'first-side', type: 'side', of: 'first', label: '1st', default: 'after' },
    { key: 'second', placeholder: 'partner', norm: true },
    { key: 'second-side', type: 'side', of: 'second', label: '2nd', default: 'after' },
  ],
  kind: 'tuple',
  isInert: params => !params.first && !params.second,
  prepare: parseDates,
  async findTuples(pool, dates, ctx) {
    const { y, wordlist } = ctx;
    await loadSpacingCorpus();
    const compounds = [];
    for (const date of dates) compounds.push(await indexCompounds(date, wordlist.entries, y));
    const spacing = spacingReader(ctx);
    const pairsUp = (norm, at) => {
      const one = compounds[0].get(norm.slice(0, at)), two = compounds[1].get(norm.slice(at));
      // A phrase that is its own compound (FAST FOOD, for FOOD) pairs with nothing new.
      return !!one && !!two && one.norm !== norm && two.norm !== norm;
    };

    const phrases = new Map();
    for (const entry of pool) {
      if (y.due()) await y.yield();
      const at = secondWordStart(entry, pairsUp, spacing);
      if (!at) continue;
      const key = `${entry.norm}\0${at}`;
      const best = phrases.get(key);
      const spaced = !isUnspaced(displayOf(entry)), bestSpaced = best && !isUnspaced(displayOf(best.entry));
      if (!best || (spaced !== bestSpaced ? spaced : preferRow(entry, best.entry))) phrases.set(key, { entry, at });
    }
    const tuples = [];
    let pending = [];
    const flush = async () => {
      if (!ctx.onBatch || !pending.length) return;
      const batch = pending;
      pending = [];
      await ctx.onBatch(batch);
    };
    for (const { entry, at } of phrases.values()) {
      const lanes = toLanes(entry, at, dates, compounds);
      tuples.push(lanes);
      if (ctx.onBatch) pending.push(lanes);
      if (y.due()) { await flush(); await y.yield(); }
    }
    await flush();
    return { tuples, retained: true, truncated: false, capped: false };
  },
};
