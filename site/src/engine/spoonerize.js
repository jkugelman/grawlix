'use strict';

import { isUnstressedInPhrase, soundsOf, spellingsOf } from './phonetics.js';
import { displayOf } from './norm.js';
import { canon, PHONES } from './twins-sound.js';
import { itemsOf, soundsOrSpelled, tableSplits } from './phone-reading.js';
import { alignmentOf, lettersForPhones } from './phone-align.js';
import { spoonKey } from './spoonerisms.js';
import { spacingReader } from './space-out.js';
import { phoneticSpacing } from './tools/shared.js';

// ─── Words by sound ──────────────────────────────────

const WORDS_KEY = 'spoonerize/words';
export const WORDS_PASS = { key: WORDS_KEY, weight: 2 };
const BYTES_PER_SOUND = 160;

const phonesOf = (sounds) => {
  const byKey = new Map();
  for (const { toks, phones } of sounds) {
    const p = [...canon([toks], false).p];
    byKey.set(spoonKey(p), { p, phones });
  }
  return [...byKey.values()];
};

function addWord(words, norm) {
  const sounds = norm.length > 1 ? soundsOf(norm) : null;
  if (!sounds) return;
  for (const { p } of phonesOf(sounds)) {
    const key = spoonKey(p), list = words.get(key);
    if (list) list.push(norm); else words.set(key, [norm]);
  }
}

const isSpaced = (text) => /\s/.test(text);

// CMU knows DOI, but a wordlist whose only spelling is "do I" has no word that says "doy".
function wordCollector() {
  const words = new Map();
  let norm = null, solid = false;
  const finish = () => {
    if (solid) addWord(words, norm);
    return words;
  };
  return {
    finish,
    add(wlEntry) {
      if (wlEntry.norm !== norm) { finish(); norm = wlEntry.norm; solid = false; }
      solid ||= !isSpaced(displayOf(wlEntry));
    },
  };
}

async function wordsBySound(ctx) {
  const cached = ctx.cache.get(WORDS_KEY);
  if (cached) return cached;
  const { add, finish } = wordCollector();
  await ctx.forEach(ctx.vocab.entries, add, WORDS_PASS);
  const words = finish();
  ctx.cache.put(WORDS_KEY, words, words.size * BYTES_PER_SOUND);
  return words;
}

// ─── Swaps ───────────────────────────────────────────

const isVowelPhone = PHONES.map((p) => /^[AEIOU]/.test(p));
const openingOf = (p) => { let k = 0; while (k < p.length && !isVowelPhone[p[k]]) k++; return k; };

export async function prepareSwaps(ctx) {
  const spacing = await phoneticSpacing(ctx);
  return { splits: tableSplits(spacing), words: await wordsBySound(ctx) };
}

// The cache can refuse or drop the words, and repainting can't wait for a build.
export function replaySwaps(ctx) {
  let words = ctx.cache.get(WORDS_KEY);
  if (!words) {
    const collector = wordCollector();
    ctx.vocab.entries.forEach(collector.add);
    words = collector.finish();
  }
  return { splits: tableSplits(spacingReader(ctx)), words };
}

const union = (lists) => (lists.length > 1 ? [...new Set(lists.flat())] : lists[0]);

function tradeOf(a, b, sidesA, sidesB, words) {
  let shown = null;
  const news = [[], []], pairs = [];
  for (const x of sidesA) for (const y of sidesB) {
    const openX = x.p.slice(0, x.n), openY = y.p.slice(0, y.n);
    if (spoonKey(openX) === spoonKey(openY)) continue;
    const firsts = words.get(spoonKey([...openY, ...x.p.slice(x.n)]));
    if (!firsts || firsts.includes(a)) continue;
    const seconds = words.get(spoonKey([...openX, ...y.p.slice(y.n)]));
    if (!seconds || (firsts.includes(b) && seconds.includes(a))) continue;
    shown ??= [x, y];
    news[0].push(firsts);
    news[1].push(seconds);
    pairs.push([firsts, seconds]);
  }
  return shown && { shown, needs: news.map(union), pairs };
}

const STAYS = ['search:0', 'search:1'];

function rangesOf({ letters, at }, { phones, n }, side) {
  const [, cut] = lettersForPhones(alignmentOf(letters, phones), 0, n, letters.length);
  const range = (from, to, kind) => ({ start: at[from], end: at[to - 1] + 1, kind, coord: 'display' });
  const opening = range(0, cut, STAYS[1 - side]);
  return cut < letters.length ? [opening, range(cut, letters.length, STAYS[side])] : [opening];
}

export function swapsOf(wlEntry, { splits, words }) {
  const { items } = itemsOf(displayOf(wlEntry), splits, soundsOrSpelled);
  if (items.length < 2 || items.includes(null)) return false;
  const sides = items.map(({ letters, said }) => {
    if (letters.length < 2) return [];
    const sounds = spellingsOf(said).filter((word) => !isUnstressedInPhrase(word)).flatMap((word) => soundsOf(word) ?? []);
    return phonesOf(sounds).map((s) => ({ ...s, n: openingOf(s.p) })).filter((s) => s.n);
  });
  const out = [], spans = items.map(({ at }) => [at[0], at[at.length - 1] + 1]);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const trade = tradeOf(items[i].letters, items[j].letters, sides[i], sides[j], words);
    if (!trade) continue;
    const { shown: [x, y], needs, pairs } = trade;
    out.push({ ranges: [...rangesOf(items[i], x, 0), ...rangesOf(items[j], y, 1)], needs, swap: { spans, at: [i, j], pairs } });
  }
  return out.length > 0 && out;
}

// ─── New phrases ─────────────────────────────────────

const PHRASES_SHOWN = 8;

function phraseOf(display, { spans, at }, words) {
  let text = '', from = 0;
  const ranges = [];
  spans.forEach(([start, end], i) => {
    text += display.slice(from, start) || (i > 0 ? ' ' : '');
    const side = at.indexOf(i), word = side < 0 ? display.slice(start, end) : words[side];
    if (side >= 0) ranges.push({ start: text.length, end: text.length + word.length, kind: STAYS[side] });
    text += word;
    from = end;
  });
  return { text: text + display.slice(from), ranges };
}

const wordOf = (wlEntry) => (isSpaced(displayOf(wlEntry)) ? wlEntry.norm : displayOf(wlEntry));

// `lookup` gives the words of a list that the score filter lets through, best first.
export function phrasesOf(wlEntry, { swap }, lookup) {
  const found = new Map();
  let total = 0;
  for (const pair of swap.pairs) {
    const [firsts, seconds] = pair.map(lookup);
    total += firsts.length * seconds.length;
    for (const a of firsts.slice(0, PHRASES_SHOWN)) for (const b of seconds.slice(0, PHRASES_SHOWN)) {
      const key = `${a.norm} ${b.norm}`;
      if (found.has(key)) total--;
      else found.set(key, { words: [wordOf(a), wordOf(b)], low: Math.min(a.score, b.score), sum: a.score + b.score });
    }
  }
  const best = [...found.values()].sort((a, b) => b.low - a.low || b.sum - a.sum).slice(0, PHRASES_SHOWN);
  return { phrases: best.map(({ words }) => phraseOf(displayOf(wlEntry), swap, words)), total };
}
