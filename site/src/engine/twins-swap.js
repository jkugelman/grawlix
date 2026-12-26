// Phonetic word swaps for Twins: two entries of two content words each whose
// words match crosswise by sound, the first of one against the second of the
// other (FRESH MEAT / MEET IN THE FLESH, BLUE CARBON / CORBIN BLEU).
import { PHONES } from './twins-sound.js';
import { stripAccents } from './norm.js';
import { ByteKeys, grown } from './byte-keys.js';

// ─── Content words ───────────────────────────────────

const FUNCTION_WORDS = new Set(`a an the of and or nor but yet so for to too two in on at by with from into onto
upon off out up down over under about above below across after before against along among around as is it its
be been are was were am not no yes if than then that this these those there here my your his her our their me him
us them you he she we they who whom whose what which how why when where all any some each both one ones very just
do does did done has have had can could would shall should might must oh ah away back through thru like
via per vs`.split(/\s+/));
const MAX_TOKENS = 6;

// Only written word breaks count: the segmenter's splits of run-together
// entries made the swaps junk.
export function contentOf(display) {
  if (!/[\s-]/.test(display.trim())) return null;
  const toks = stripAccents(display).toLowerCase().replace(/[^a-z0-9' ]/g, ' ').trim().split(/\s+/)
    .map((t) => t.replace(/^'+|'+$/g, '').replace(/'s$/, '')).filter(Boolean);
  if (toks.length < 2 || toks.length > MAX_TOKENS) return null;
  let w1 = -1, w2 = -1;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.length < 3 || FUNCTION_WORDS.has(t) || t.includes("'") || /^\d+$/.test(t)) continue;
    if (w1 < 0) w1 = k;
    else if (w2 < 0) w2 = k;
    else return null;
  }
  if (w2 < 0) return null;
  return [toks[w1], toks[w2]];
}

// ─── Word table ──────────────────────────────────────

const IS_VOWEL = Uint8Array.from(PHONES, (p) => +/^[AEIOU]/.test(p));
const isVowel = (p) => IS_VOWEL[p] === 1;
const PREFIX = 3;

function rhymeStart(p) {
  let k = p.length - 1;
  while (k > 0 && !isVowel(p[k])) k--;
  return k;
}

function sameFrom(a, i, b, j) {
  if (a.length - i !== b.length - j) return false;
  for (; i < a.length; i++, j++) if (a[i] !== b[j]) return false;
  return true;
}

function sameConsonants(a, b) {
  for (let i = 0, j = 0; ; i++, j++) {
    while (i < a.length && isVowel(a[i])) i++;
    while (j < b.length && isVowel(b[j])) j++;
    if (i === a.length || j === b.length) return i === a.length && j === b.length;
    if (a[i] !== b[j]) return false;
  }
}

// Whether two words' phones share an opening, an ending from the last vowel, or
// all their consonants. Only such pairs are candidates, and the scorer scores no
// others: otherwise a pair could score that no query ever surfaces.
const soundsShareKey = (a, b) =>
  (a.length >= PREFIX && b.length >= PREFIX && a[0] === b[0] && a[1] === b[1] && a[2] === b[2])
  || sameFrom(a, rhymeStart(a), b, rhymeStart(b)) || sameConsonants(a, b);
export const shareKey = (a, b) => soundsShareKey(a.p, b.p);

const asWord = (text, p, s) => ({
  text, p, s, str: String.fromCharCode(...p), vowels: String.fromCharCode(...p.filter(isVowel)),
});

// Every content word with its phones and stresses, packed: as objects, a full
// list's fifty thousand words held 61 MB.
export class WordStore {
  #texts = new ByteKeys();
  #phones = new Uint8Array(1 << 12);
  #stresses = new Uint8Array(1 << 12);
  #ends = new Uint32Array(1 << 10);

  // contentOf leaves only ASCII.
  static key(text) {
    const key = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) key[i] = text.charCodeAt(i);
    return key;
  }

  find(text) { return this.#texts.find(WordStore.key(text)); }

  add(text, reading) {
    const id = this.#texts.add(WordStore.key(text)), from = this.#from(id), end = from + (reading?.p.length ?? 0);
    this.#ends = grown(this.#ends, id + 1);
    this.#ends[id] = end;
    this.#phones = grown(this.#phones, end);
    this.#stresses = grown(this.#stresses, end);
    if (reading) { this.#phones.set(reading.p, from); this.#stresses.set(reading.s, from); }
    return id;
  }

  #from(id) { return id ? this.#ends[id - 1] : 0; }
  phones(id) { return this.#phones.subarray(this.#from(id), this.#ends[id]); }

  word(id) {
    const from = this.#from(id), end = this.#ends[id];
    if (from === end) return null;
    return asWord(String.fromCharCode(...this.#texts.at(id)), this.#phones.slice(from, end), this.#stresses.slice(from, end));
  }

  get size() { return this.#texts.size; }
  get bytes() { return this.#texts.bytes + this.#phones.byteLength + this.#stresses.byteLength + this.#ends.byteLength; }
}

export function makeWordTable(readWord, store = new WordStore()) {
  const file = (text) => {
    const id = store.find(text);
    if (id >= 0) return id;
    const r = readWord(text);
    return store.add(text, r && r.p.length >= 2 ? r : null);
  };
  return {
    file,
    add: (text) => store.word(file(text)),
    has: (text) => store.find(text) >= 0,
    alike(w, dist, max) {
      const out = new Set();
      if (!w) return out;
      for (let id = 0; id < store.size; id++) {
        const p = store.phones(id);
        if (!p.length || !soundsShareKey(w.p, p)) continue;
        const x = store.word(id);
        if (dist(w, x) <= max) out.add(x.text);
      }
      return out;
    },
  };
}
