'use strict';

import { dataAsset } from './data-asset.js';
import { textHasher } from '../core/hash.js';
import { stripAccents } from './norm.js';

export const CMU_DICT_URL = 'https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict';

// ─── The dictionaries ────────────────────────────────────────────────────────

// Whatever is remembered about words read from the dictionaries goes when they do:
// left behind, it holds tens of megabytes nothing will read again.
const wordCaches = [];
export function wordCache() {
  const cache = new Map();
  wordCaches.push(cache);
  return cache;
}

// A word's pronunciations are stored as one string, phones space-joined and
// variants |-joined ('R EH1 D|R IY1 D'), not as arrays: structured-clone
// de-interns arrays across the IDB round-trip, and an array per word costs CMU
// and the supplement 14 MB of heap between them.
const pronouncingDict = where => dataAsset({
  ...where,
  recordOf: async resp => ({ spelled: parseCmuDict(await resp.text()) }),
  valueOf: record => record?.spelled ?? null,
  onChange: () => wordCaches.forEach(cache => cache.clear()),
});

export const cmuBase = pronouncingDict({
  key: 'cmudict', url: CMU_DICT_URL,
  dataIdbKey: 'cmu_dict_decoded', sizeIdbKey: 'cmu_dict_size',
});
export const cmuSupplement = pronouncingDict({
  key: 'cmuSupplement', shipped: 'cmu-supplement.dict',
  dataIdbKey: 'cmu_supplement_decoded', sizeIdbKey: 'cmu_supplement_size',
});

export function pronunciationsHash() {
  const hash = textHasher();
  for (const dict of [cmuBase, cmuSupplement]) for (const [word, prons] of dict.get() ?? []) { hash.add(word); hash.add(prons); }
  return hash.digest();
}

export function hasCmuDict() { return cmuBase.has() && cmuSupplement.has(); }

export async function loadCmuDict() {
  await Promise.all([cmuBase.load(), cmuSupplement.load()]);
}

const toMap = obj => new Map([...(obj instanceof Map ? obj : Object.entries(obj))]
  .map(([key, prons]) => [key, Array.isArray(prons) ? prons.join('|') : prons]));

export function setCmuDict(map, supplement = {}) {
  cmuBase.set(toMap(map));
  cmuSupplement.set(toMap(supplement));
}

// ─── Looking up a word ───────────────────────────────────────────────────────

// A listed word replaces CMU's whole list: merge the two and a bad CMU reading
// survives the fix meant to remove it.
const listed = key => cmuSupplement.get().get(key) ?? cmuBase.get().get(key);

// The accented spelling first: PÂTÉ has an entry of its own, PATE being another word.
// Without a closing quote second, for ROCK 'N' ROLL's 'N.
export const pronsOf = word => pronsOfSpelling(cmuSpelling(word));
export function pronsOfSpelling(written) {
  if (/^[A-Z]*$|\d/.test(written)) return listed(written)?.split('|');
  const spelled = stripAccents(written);
  const accented = spelled !== written && (listed(written) ?? listed(written.replace(/^'+|'+$/g, '')));
  if (accented) return accented.split('|');
  if (!spelled.includes("'")) return listed(spelled)?.split('|');
  return (listed(spelled) ?? listed(spelled.replace(/'$/, '')) ?? listed(lettersOf(spelled)))?.split('|');
}

// A word with a digit in it is looked up whole, signs and all (24/7, #1): dropping what
// isn't a letter reads H2O as "ho" and BUCK22 as "buck". The quotes of '80S and 1'S go, but
// not the one in 6'4.
const numberSpelling = word => stripAccents(word).toUpperCase().replace(/’/g, "'").replace(/(?<!\d)'|'(?!\d)/g, '');
export const cmuSpelling = word => (/^[A-Za-z]+$/.test(word) ? word.toUpperCase()
  : /\p{N}/u.test(word) ? numberSpelling(word)
  : word.normalize('NFC').toUpperCase().replace(/’/g, "'").replace(/[^\p{L}']/gu, ''));
export const lettersOf = spelled => /^[A-Z]*$|\d/.test(spelled) ? spelled : stripAccents(spelled).replace(/[^A-Z]/g, '');
export const cmuKey = word => lettersOf(cmuSpelling(word));

// ─── Parsing ─────────────────────────────────────────────────────────────────

// Keyed by letters alone, so DONT finds DON'T, unless a plain word has the same letters:
// WE'LL then keeps its apostrophe, or WELL reads as "weel" too, and IT IS NOT as "it
// eyes not" by way of I'S. A plural possessive says just what its plural does. An
// accented word is keyed by its accents alone, and never stands in for its letters.
export function parseCmuDict(text) {
  const plain = new Map(), marked = new Map(), accented = new Map();
  for (const line of text.split('\n')) {
    if (!line || line.startsWith(';;;')) continue;
    const hash = line.indexOf(' #');
    const body = (hash >= 0 ? line.slice(0, hash) : line).trim();
    const sp = body.indexOf(' ');
    if (sp < 0) continue;
    const spelled = cmuSpelling(body.slice(0, sp).replace(/\(\d+\)$/, ''));
    const pron = body.slice(sp + 1).trim();
    if (!lettersOf(spelled) || !pron) continue;
    const into = stripAccents(spelled) !== spelled ? accented : spelled.includes("'") ? marked : plain;
    const prons = into.get(spelled);
    if (!prons) into.set(spelled, [pron]);
    else if (!prons.includes(pron)) prons.push(pron);
  }
  const map = new Map([...plain, ...accented].map(([key, prons]) => [key, prons.join('|')]));
  for (const [spelled, prons] of marked) {
    const key = lettersOf(spelled), joined = prons.join('|');
    if (!plain.has(key)) map.set(key, [...new Set([...(map.get(key)?.split('|') ?? []), ...prons])].join('|'));
    else if (joined !== map.get(key) && !spelled.endsWith("S'")) map.set(spelled, joined);
  }
  return map;
}
