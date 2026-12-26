'use strict';

import { hasUnigramCorpus, rankedSplits, SPACE_OUT_WINDOWS } from './segmenter.js';
import { buildNormToDisplay, stripAccents, toNorm, WORD_BREAK_RE } from './norm.js';
import { alignmentOf, lettersForPhones } from './phone-align.js';
import { loadCmuDict, wordCache } from './cmu-dict.js';
import { flapT, foldVowels, idOf, isReduced, smoothR } from './phones.js';
import { picksOf, settleThe, soundsOf, soundsOfProns, spelledPron } from './phonetics.js';
import { buildSpacingTable, loadSpacingCorpus } from './space-out.js';
import { wordKinds } from './rule-query.js';

// ─── Reading an entry aloud ──────────────────────────────────────────────────
// `lookup` answers null, never [], for an unknown word: an empty list passes as a
// word read with no sounds at all, and the segmenter is never asked to split it.
// A whole token's lookup gets its letters with their apostrophes (`said`: WE'LL isn't
// WELL), then without them, case and accents intact in both, then whether it's an
// initial: a lone letter beside a period, always said as its name (U.S.A.'s A, not "uh").

// Apostrophes join, or DON'T reads as DON plus a letter-name T. A digit makes the
// token unreadable, as in phonetics.js cmuSpelling, and "&" is a token of its own, AND.
export function tokensOf(display) {
  const tokens = [];
  let cur = null, broke = false, quotes = '';
  const open = () => {
    cur ??= { letters: '', said: '', at: [], digits: false, wordStart: broke };
    cur.said += quotes;
    quotes = '';
    broke = false;
  };
  const close = () => {
    if (cur) tokens.push({ ...cur, said: cur.said + quotes, initial: cur.letters.length === 1 && [display[cur.at[0] - 1], display[cur.at[0] + 1]].includes('.') });
    cur = null;
    quotes = '';
  };
  for (let i = 0; i < display.length; i++) {
    const ch = display[i];
    if (ch === '\'' || ch === '’') { quotes += "'"; continue; }
    if (ch === '&') {
      close();
      tokens.push({ letters: 'and', said: 'and', at: [i, i, i], digits: false, wordStart: broke });
      broke = false;
      continue;
    }
    const folded = stripAccents(ch).toLowerCase();
    let letter = false;
    for (const c of folded) {
      if (c >= 'a' && c <= 'z') {
        open();
        cur.letters += c;
        cur.at.push(i);
        letter = true;
      } else if (c >= '0' && c <= '9') {
        open();
        cur.digits = true;
        letter = true;
      }
    }
    if (letter) {
      cur.said += ch;
    } else {
      close();
      if (WORD_BREAK_RE.test(ch)) broke = true;
    }
  }
  close();
  return tokens;
}

// A split may have one lone letter, said as its name (GEORGECSCOTT, FSTOP). Two, or one at
// the end, is the segmenter's escape hatch: DEFOGGERS → DEFOGGE R S would hear ARE in it.
const isLoneLetter = part => part.length === 1 && part !== 'a' && part !== 'i';
const saysLetters = parts => !isLoneLetter(parts.at(-1)) && parts.filter(isLoneLetter).length === 1;

// Run-together letters lost their apostrophes too. IM is hardly ever its own word, nor
// EM past the start of an entry. The rest could be either word except at the end, so
// both are read: a list with no spaces or apostrophes has every WE'LL as WELL, and a
// miss there shows nowhere.
const EITHER = {
  ill: "i'll", were: "we're", id: "i'd", well: "we'll", hell: "he'll", shell: "she'll", wed: "we'd", shed: "she'd",
};

const spellingsOf = (part, i, parts) => {
  if (part === 'im') return ["i'm"];
  if (part === 'em' && i > 0) return ["'em"];
  return i < parts.length - 1 && EITHER[part] ? [EITHER[part], part] : [part];
};

function unitsOfParts(token, parts, lookup) {
  const units = [];
  let off = 0;
  // The segmenter spells some words out (I, I'M, IT'S): unfolded, "I" counts as a lone
  // letter and an apostrophe shifts every later highlight.
  const norms = parts.map(toNorm), letters = saysLetters(norms);
  for (const [i, spelled] of parts.entries()) {
    const part = norms[i];
    const spellings = spellingsOf(spelled, i, parts);
    const sounds = letters || !isLoneLetter(part) ? spellings.flatMap(word => lookup(word) ?? []) : [];
    units.push(sounds.length ? { letters: part, spellings, at: token.at.slice(off, off + part.length), sounds } : null);
    off += part.length;
  }
  return units;
}

// The first split read in full, or else the first read in part: an unknown word doesn't
// hide the ones around it, run together (SELFMADEMILLIONAIRES) or spaced.
function unitsOf(token, splitsOf, lookup, display) {
  if (token.digits || !token.letters) return null;
  const sounds = lookup(token.said, token.at.map(i => display[i]).join(''), token.initial);
  if (sounds) return [{ letters: token.letters, spellings: [token.said], at: token.at, sounds }];
  let partial = null;
  for (const parts of splitsOf(token.letters)) {
    const units = unitsOfParts(token, parts, lookup);
    if (!units.includes(null)) return units;
    if (units.some(Boolean)) partial ??= units;
  }
  return partial;
}

// What every sound tool loads before it reads: the dictionaries, and the spacing of
// entries written run together.
export async function phoneticSpacing(ctx) {
  try {
    await loadCmuDict();
  } catch {
    throw new Error('Couldn’t load the pronunciation dictionary — check your connection.');
  }
  await loadSpacingCorpus();
  return buildSpacingTable(ctx);
}

// ─── Splitting a word CMU doesn't know ───────────────────────────────────────
// Generators, so the ranked walk below only runs when the table's guess can't be
// read, not for every word CMU doesn't know.

export const tableSplits = spacing => function* (letters) {
  const guess = spacing?.guess(letters);
  if (guess) yield guess;
};

// The typed input gets Rhymes' wider window: an input that can't be read is a
// dead end with nothing on screen to say why.
export const widerSplits = spacing => function* (letters) {
  yield* tableSplits(spacing)(letters);
  if (!hasUnigramCorpus()) return;
  for (const parts of rankedSplits(letters, SPACE_OUT_WINDOWS.many, spacing.vocab).slice(0, 20)) {
    if (parts.length > 1) yield parts;
  }
};

// ─── Initialisms ─────────────────────────────────────────────────────────────

// Past five letters, the all-caps words CMU lacks are mostly said as words: CAPTCHA,
// README, QWERTY, CRISPR. Shorter ones are mostly spelled out; the supplement lists the
// ones that aren't, like COVID.
const MAX_SPELLED = 5;

// `lookup`, then the word's letters by name if it's written as an initialism. After CMU, so
// NASA keeps its word reading; before the segmenter, which would read NCAA as anything but
// its letters.
export function orSpelled(lookup, build) {
  const cache = wordCache();
  const spell = (letters, plural) => {
    const key = plural ? letters + '+' : letters;
    if (!cache.has(key)) {
      const pron = spelledPron(letters, plural);
      cache.set(key, pron && build([pron], ''));
    }
    return cache.get(key);
  };
  return (said, written, initial = false) => {
    if (initial) return spell(toNorm(said), false);
    const sounds = lookup(said);
    if (sounds || !written || !wordKinds(written).includes('initialism')) return sounds;
    const letters = toNorm(said);
    const plural = written.endsWith('s') && written !== written.toUpperCase();
    return letters.length - plural <= MAX_SPELLED ? spell(letters, plural) : null;
  };
}

export const soundsOrSpelled = orSpelled(soundsOf, soundsOfProns);

// ─── Reading ─────────────────────────────────────────────────────────────────

// One item per word read: { letters, spellings, at, sounds }, or null for a word that can't be.
// An item boundary isn't always a word break: tokens split at every punctuation mark
// so U.S.A. reads as three letters, but Whole word must agree with Search that U.S.A.
// is one word. starts[k] marks a WORD_BREAK_RE gap or a split inside a token.
export function itemsOf(display, splitsOf, lookup) {
  const items = [], starts = [];
  for (const token of tokensOf(display)) {
    const units = unitsOf(token, splitsOf, lookup, display) ?? [null];
    units.forEach((unit, i) => {
      items.push(unit);
      starts.push(i > 0 || token.wordStart);
    });
  }
  settleThe(items);
  return { items, starts };
}

// An entry of the list, or what the user typed, which gets the wider search for a spacing.
export const readAloud = (display, spacing, lookup, typed = false) => itemsOf(display, (typed ? widerSplits : tableSplits)(spacing), lookup);

// ─── Reading a pair to compare ───────────────────────────────────────────────

const MAX_VARIANTS = 6;

// An entry read as Phone search reads it, for Twins and Spoonerisms to line up against
// another. Null when any word is unreadable; else { letters, variants: [{ words }],
// spelled }: its words' letters, the ways their pronunciations combine, and whether a
// word was spelled out.
export function readEntry(text, splits) {
  const { items } = itemsOf(text, splits, soundsOrSpelled);
  if (!items.length || items.includes(null)) return null;
  return {
    letters: items.map(({ letters }) => letters),
    variants: picksOf(items.map(({ sounds }) => sounds), MAX_VARIANTS).map(said => ({ words: said.map(({ toks }) => toks) })),
    spelled: items.some(({ letters }) => !soundsOf(letters)),
  };
}

// The phones (`p`, phones.js idOf) and stresses (`s`) of words, folded. `reduce` false
// folds only what one accent never tells apart, the cot–caught merger and TIRE's R.
export function canon(words, reduce = true) {
  const phones = words.flatMap(word => {
    if (!reduce) return foldVowels(smoothR(word), false);
    return foldVowels(flapT(smoothR(word))).map(phone => (isReduced(phone) ? 'AH0' : phone));
  });
  const p = new Uint8Array(phones.length), s = new Uint8Array(phones.length);
  phones.forEach((phone, i) => {
    p[i] = idOf(phone);
    s[i] = +phone[2] || 0;
  });
  return { p, s };
}

export function prepReading(read) {
  if (!read) return null;
  // Spoonerisms match on `full`, without reductions, flaps or vowels folded
  // before R: else WADE IN matches DAY ONE, COTTAGE matches DOCKAGE and
  // PEERING matches RIPPING, all of which John rated down.
  return { vs: read.variants.map(v => ({ ...canon(v.words), full: canon(v.words, false).p, wl: v.words.map(w => w.length) })), spelled: !!read.spelled };
}

// ─── Marking letters ─────────────────────────────────────────────────────────

export const lengthOf = (reading, k) => reading.sounds[k]?.phones.length ?? 1;

export function rangesForHit(items, reading, a, b) {
  const out = [];
  let off = 0;
  for (let k = 0; k < items.length && off < b; k++) {
    const item = items[k];
    const len = lengthOf(reading, k);
    const lo = Math.max(a, off) - off, hi = Math.min(b, off + len) - off;
    if (item && lo < hi) {
      const [s, e] = lettersForPhones(alignmentOf(item.letters, reading.sounds[k].phones), lo, hi, item.letters.length);
      out.push({ start: item.at[s], end: item.at[e - 1] + 1 });
    }
    off += len;
  }
  return out;
}

// Norm coordinates: the executor emits every spelling of the norm, and display
// marks would land misplaced on a differently spaced one (THEIRS / THE IRS).
export function toNormRanges(display, ranges) {
  const map = buildNormToDisplay(display);
  const at = x => { let i = 0; while (i < map.length && map.charCodeAt(i) < x) i++; return i; };
  return ranges
    .map(r => ({ ...r, start: at(r.start), end: at(r.end), coord: 'norm' }))
    .filter(r => r.start < r.end);
}
