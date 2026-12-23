'use strict';

// Maps each entry to a "family key" so inflectional relatives (cat/cats,
// eat/ate/eaten) share a key and sort adjacent. Anchored against the wordlist's
// own vocabulary, not a fixed dictionary, so out-of-dictionary crossword fill
// still reduces to a base that actually appears in the list.

import { toNorm, splitWords } from './norm.js';
import { WORDNET_IRREGULARS } from './irregulars-data.js';

// ─── Irregulars ──────────────────────────────────────────────────────────────
const IRREGULARS = new Map();
const IRREGULARS_REVERSE = new Map();
function addIrregular(form, base) {
  IRREGULARS.set(form, base);
  let forms = IRREGULARS_REVERSE.get(base);
  if (!forms) IRREGULARS_REVERSE.set(base, forms = new Set([base]));
  forms.add(form);
}
for (const line of WORDNET_IRREGULARS.trim().split('\n')) {
  const sp = line.indexOf(' ');
  addIrregular(line.slice(0, sp), line.slice(sp + 1));
}
// Forms WordNet's exception lists omit: the suppletions it models as separate
// lemmas (people, women) and a couple of irregular plurals it lacks. Without
// these they silently split from their singulars. being/doing look regular, but
// the -ing rule's silent-e restoration outranks the bare stem on length: bee, doe.
// upped/upping: consonant doubling skips two-letter stems.
for (const [base, forms] of Object.entries({
  woman: ['women'], person: ['people'], die: ['dice'], bacterium: ['bacteria'],
  be: ['being'], do: ['doing'], up: ['upped', 'upping'],
})) {
  for (const form of forms) addIrregular(form, base);
}

// Non-inflections whose false base is a real word, so no rule below can refuse it
// (`upstairs` → `upstair`, `pudding` → `pud`); each silently joins a stranger's family.
const NOT_INFLECTED = new Set([
  'deed', 'downstairs', 'genus', 'herring', 'kansas', 'overseas', 'pilates',
  'pudding', 'sideways', 'species', 'tweed', 'upstairs', 'wretched',
]);

// Injected by the worker (the only place families are computed) rather than
// imported, so the ~80 KB word list rides the worker bundle alone and not the
// main bundle, which pulls morphology transitively but never reduces a token.
let commonWords = new Set();
let lemmaBases = new Set();
export function configureCommonWords(words, bases) {
  commonWords = new Set(words.trim().split('\n'));
  lemmaBases = new Set(bases.trim().split('\n'));
}

// Other spellings of one word, each mapped to the one its family is keyed by
// (`colour` → `color`). Injected for the same reason as the common words.
let spellings = new Map();
let spellingsReverse = new Map();
let spellingStarts = new Set();
export function configureSpellings(text) {
  spellings = new Map(text.trim().split('\n').map(line => line.split(' ')));
  spellingsReverse = new Map();
  spellingStarts = new Set([...spellings.keys()].map(form => form.slice(0, LISTED_MIN)));
  for (const [form, main] of spellings) {
    if (!spellingsReverse.has(main)) spellingsReverse.set(main, []);
    spellingsReverse.get(main).push(form);
  }
}

export const isDictWord = w => commonWords.has(w) || lemmaBases.has(w);

const ARTICLES = new Set(['a', 'an', 'the']);

// ─── Reduction ───────────────────────────────────────────────────────────────

function undouble(s) {
  return /([bcdfghjklmnpqrstvwxz])\1$/.test(s) ? s.slice(0, -1) : s;
}

export function candidates(word) {
  const set = new Set([word]);
  const add = s => { if (s && s.length >= 2) set.add(s); };
  if (word.endsWith('ies') && word.length > 4) { add(word.slice(0, -3) + 'y'); add(word.slice(0, -2)); }
  if (word.endsWith('ied') && word.length > 4) add(word.slice(0, -3) + 'y');
  if (word.endsWith('es') && word.length > 3) { add(word.slice(0, -2)); add(word.slice(0, -1)); }
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 2) add(word.slice(0, -1));
  if (word.endsWith('ed') && word.length > 3) { add(word.slice(0, -2)); add(word.slice(0, -1)); add(undouble(word.slice(0, -2))); }
  if (word.endsWith('ing') && word.length > 4) { add(word.slice(0, -3)); add(word.slice(0, -3) + 'e'); add(undouble(word.slice(0, -3))); }
  return set;
}

// ─── Spellings ───────────────────────────────────────────────────────────────

// [ending, what its base ends in instead], for the forms of a listed spelling.
const INFLECTED = [['s', ''], ['ed', ''], ['ed', 'e'], ['ing', ''], ['ing', 'e'], ['ly', ''], ['ness', '']];
const inflectedAs = (base, ending) =>
  (/^[ei]/.test(ending) && base.endsWith('e') ? base.slice(0, -1) : base) + ending;

// `manoeuvring` → `maneuvering`, by way of the listed `manoeuvre` → `maneuver`.
export function respellListed(word, table = spellings, minStem = 0) {
  if (table.has(word)) return table.get(word);
  for (const [ending, restored] of INFLECTED) {
    if (!word.endsWith(ending)) continue;
    const stem = word.slice(0, -ending.length) + restored;
    if (stem.length < Math.max(minStem, ending === 's' ? 0 : 4)) continue;   // `tiling` is not `til` + `ing`
    const main = table.get(stem);
    if (main !== undefined) return inflectedAs(main, ending);
  }
  return word;
}

const ISE = /(?<=.{3})([iy])s(?=(?:e|es|ed|er|ers|ing|ings|ingly|able|ability|ation|ations)$)/;

// The word with any listed spelling inside it respelled: `microfibre`, or a run-together
// `occupationlicence`. The starts keep this from slicing every part of every word.
const LISTED_MIN = 5;
function respellWithin(word) {
  for (let i = 0; i + LISTED_MIN <= word.length; i++) {
    if (!spellingStarts.has(word.slice(i, i + LISTED_MIN))) continue;
    for (let j = word.length; j >= i + LISTED_MIN; j--) {
      const part = word.slice(i, j);
      const main = j === word.length ? respellListed(part, spellings, LISTED_MIN) : spellings.get(part) ?? part;
      if (main !== part && !insideWord(word, i, j)) return word.slice(0, i) + main + respellWithin(word.slice(j));
    }
  }
  return word;
}

// Whether a longer word covers the span: `cigarette` over `cigaret`, `vegetable` over
// `getable`. An overlap doesn't count, or `althea` would block `nationaltheatre`.
function insideWord(word, start, end) {
  for (let i = 0; i <= start; i++) {
    for (let j = end; j <= word.length; j++) {
      const over = word.slice(i, j);
      if (spellingsReverse.has(over) || (commonWords.has(over) && respellListed(over) === over)) return true;
    }
  }
  return false;
}

// `snorkeller` → `snorkeler`, for the words WordNet lacks. The base must have one `l`,
// or `filler` would join `filer`.
function respellDoubledL(word, vocab) {
  const [, base, ending] = word.match(/^(.*[aeiou]l)l(ed|ers?|ings?)$/) ?? [];
  const single = base + ending;
  return base && vocab.has(single) && vocab.has(base) && !vocab.has(`${base}l`) && !vocab.has(`${base}le`) ? single : word;
}

// `monologue` → `monolog` and `pharmacopoeia` → `pharmacopeia`, for the words WordNet
// lacks. In a short word or an ending, `shoed` would join `shed` and `commandoes` `commands`.
function respellClassical(word, vocab) {
  if (spellingsReverse.has(word)) return word;
  let other = word.replace(/logue(?=s?$)/, 'log');
  if (word.length >= 9) other = other.replace(/[ao]e(?!$|[sd]$)/g, 'e');
  return vocab.has(other) ? other : word;
}

// Only toward a spelling the list has, or `wises` and `exercise` would gain a `z`.
function respell(word, vocab) {
  if (IRREGULARS.has(word)) return word;
  const listed = respellClassical(respellDoubledL(respellWithin(respellListed(word)), vocab), vocab);
  const ize = listed.replace(ISE, '$1z');
  return ize !== listed && vocab.has(ize) ? ize : listed;
}

// The text's norm with every word in its family's spelling, inflections kept.
export function respellText(text, vocab) {
  return text.split(/[\s-]+/).map(w => respell(toNorm(w), vocab)).join('');
}

// Gates the irregulars lookup only: that table is keyed on whole words, and the
// strip can forge one ("we're" → were → be). Suffix reduction stays open to
// contractions — it only ever shortens, and is gated on the list's own vocab.
const ELIDING_APOSTROPHE = /['’](?=\p{L})/u;

const writtenLowercase = raw => {
  const letter = raw.match(/\p{L}/u)?.[0];
  return !letter || letter === letter.toLowerCase();
};

// Irregulars resolve to base first; without that, men/ate have no shorter
// candidate and silently split from man/eat.
function reduceOnce(word, vocab, raw = word) {
  if (NOT_INFLECTED.has(word)) return null;
  const base = ELIDING_APOSTROPHE.test(raw) ? undefined : IRREGULARS.get(word);
  if (base !== undefined) return base;
  // A lowercase base outranks one the list only capitalizes, else a surname one
  // letter longer than the true base captures it (`goaded` → `Goade`). A common
  // word takes only a lowercase base that is common or a lemma, else it keys to a
  // junk fragment (`nothing` → `Noth`, `speed` → `spee`).
  const lower = vocab.writesLowercase(word) ?? writtenLowercase(raw);
  const guarded = commonWords.has(word);
  // A common candidate outranks a longer one, else a spurious longer stem in the
  // list (French `calle` for `called`) beats the true base `call` on length and
  // silently splits the paradigm. An all-uncommon set falls back to longest, so
  // out-of-dictionary fill still anchors against the list's own vocabulary.
  let best = null, bestLower = false, bestCommon = false;
  for (const cand of candidates(word)) {
    if (cand === word || cand.length >= word.length || !vocab.has(cand)) continue;
    const candLower = !lower || !vocab.capitalized.has(cand);
    const common = commonWords.has(cand);
    if (guarded && !(candLower && (common || lemmaBases.has(cand)))) continue;
    if (best === null || (candLower !== bestLower ? candLower
        : common !== bestCommon ? common : cand.length > best.length)) {
      best = cand;
      bestLower = candLower;
      bestCommon = common;
    }
  }
  return best;
}

// A plural keys with its singular, which may reduce again: WARNINGS stops at WARNING,
// WARNING at WARN. No other form goes twice, or DIVING reaches DIVA by way of DIVE.
function reduceToken(word, vocab, raw = word) {
  const base = reduceOnce(word, vocab, raw);
  return base !== null && word === `${base}s` ? reduceOnce(base, vocab) ?? base : base;
}

// Respelled before reducing, so both spellings reduce as one word (`synthesises`
// alone would key to `synthesis`), and after, for a base only its inflections led to.
function tokenKey(word, vocab, raw = word) {
  const whole = respell(word, vocab);
  const spelled = whole === word && raw.includes('-') ? respellText(raw, vocab) : whole;
  const base = (spelled === word ? null : reduceToken(spelled, vocab)) ?? reduceToken(word, vocab, raw);
  return base === null ? spelled : respell(base, vocab);
}

// ─── Family key ──────────────────────────────────────────────────────────────

// Spaces only, not splitWords: a hyphen splitting the token orphans the solid↔hyphen
// plural pairs (ack-ack ↔ ackacks) — see pipeline.md § *Sort axes per tier*.
const familySplit = text => text.split(/\s+/);

function familyWords(text) {
  const words = familySplit(text).map(raw => ({ raw, norm: toNorm(raw) })).filter(w => w.norm);
  while (words.length > 1 && ARTICLES.has(words[0].norm)) words.shift();
  return words;
}

// Joined without spaces so a phrase and its run-together spelling (`accounts
// payable` / `accountpayable`) share a family: spacing an entry must not move it.
export function familyKey(text, vocab) {
  const words = familyWords(text);
  if (!words.length) return text.toLowerCase();
  return words.map(w => tokenKey(w.norm, vocab, w.raw)).join('');
}

// Equals familyKey(norm) only because a norm is one lowercase [a-z0-9] token;
// widen toNorm and this (and addNorm) silently diverge from the general path.
export function bareFamilyKey(norm, vocab) {
  return tokenKey(norm, vocab);
}

// ─── Name relatives ──────────────────────────────────────────────────────────
//
// Links an entry to the fuller names that contain it (Menchú ↔ Rigoberta Menchú,
// Medicine Hat ↔ Medicine Hat, Alberta). Purely structural: the caller supplies
// the proper-noun judgement, since corpus.js imports this module and reaching
// back for casePart would close an import cycle.

// What the collapsed list shows per anchor, not a section total: a name anchors on
// each of its parts independently, so a three-part name may show this many via each.
// Matches past it are flagged, not dropped — they wait behind the panel's "+N more".
export const NAME_RELATIVE_CAP = 3;

// Deliberately only i/v/x. Admitting m/d/l/c matches ordinary words — `mix` is
// M+IX, and so are `dim`, `lid`, `mimi`, `dix` — silently costing real names,
// while regnal numerals past XXXIX never appear.
const ROMAN_NUMERAL = /^(?=[ivx]+$)(xx{0,2}|x?)(ix|iv|v?i{0,3})$/;

// Always capitalized by grammar rather than by naming anything, so they would
// otherwise anchor hundreds of links apiece.
const NON_NAMES = new Set(['im', 'ive', 'id', 'mr', 'mrs', 'ms', 'dr', 'tv']);

const canAnchor = t => t.length > 1 && !ROMAN_NUMERAL.test(t) && !NON_NAMES.has(t);

// Each word paired with its norm token, dropping the same slots from both so the
// two stay index-aligned (`Rock & Roll` norms to two tokens, not three). The word
// is kept because toNorm discards the case the relation is judged on.
//
// Plain words — not familyKey, whose leading-article strip would collapse the
// band `The The` back to a lone `the` and whose lemma reduction would let
// `Williams` stand in for `William`.
export function nameParts(text) {
  const parts = [];
  for (const word of splitWords(String(text ?? ''))) {
    const token = toNorm(word);
    if (token) parts.push({ token, word });
  }
  return parts;
}

const capitalized = word => {
  for (const ch of word) {
    if (/\p{L}/u.test(ch)) return /\p{Lu}/u.test(ch);
  }
  return null;                                  // no letters — neither capitalized nor not
};

// A run reads as a name only where it is written as one. Judging the run in the
// LONGER entry too is what separates Rigoberta Menchú from `iced tea`: both hold
// their anchor as a whole word, but only one capitalizes it. A bare row's display
// is its lowercase norm (`displayForRaw`), so all-uppercase wordlists contribute
// no capitals here and cannot flood the list.
function readsAsName(parts) {
  let sawLetter = false;
  for (const { word } of parts) {
    const c = capitalized(word);
    if (c === false) return false;
    if (c === true) sawLetter = true;
  }
  return sawLetter;
}

// The shorter side's tokens when it occurs as a CONTIGUOUS run inside the longer,
// else null. Contiguity is load-bearing: under mere token containment the band
// `The The` matches every title that says "the" twice — 15K relatives from one row.
export function nameAnchorRun(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= long.length || !short.length) return null;
  if (!short.every(p => canAnchor(p.token)) || !readsAsName(short)) return null;
  for (let i = 0; i <= long.length - short.length; i++) {
    let hit = true;
    for (let j = 0; j < short.length; j++) {
      if (long[i + j].token !== short[j].token) { hit = false; break; }
    }
    if (hit && readsAsName(long.slice(i, i + short.length))) return short.map(p => p.token);
  }
  return null;
}

// A word the list only ever capitalizes is a name, not a base for its lowercase
// words. A second set because it's ~5% of the words; a per-word flag in a Map
// costs ~6 MB more on a full merge.
class Vocab {
  words = new Set();
  capitalized = new Set();

  has(word) { return this.words.has(word); }

  add(raw) {
    const norm = toNorm(raw);
    if (!norm) return;
    if (writtenLowercase(raw)) this.capitalized.delete(norm);
    else if (!this.words.has(norm)) this.capitalized.add(norm);
    this.words.add(norm);
  }

  addNorm(norm) {
    if (!norm) return;
    this.capitalized.delete(norm);
    this.words.add(norm);
  }

  writesLowercase(word) {
    return this.words.has(word) ? !this.capitalized.has(word) : undefined;
  }
}

export function collectVocab(texts) {
  const vocab = new Vocab();
  for (const text of texts) {
    for (const raw of familySplit(text)) vocab.add(raw);
  }
  return vocab;
}

export function collectRowVocab(rows) {
  const vocab = new Vocab();
  for (const { norm, display } of rows) {
    if (display == null) vocab.addNorm(norm);
    else for (const raw of familySplit(display)) vocab.add(raw);
  }
  return vocab;
}

// ─── Inflection generation ─────────────────────────────────────────────────────

const isVowel = c => 'aeiou'.includes(c ?? '');

// suffixReduce undoubles, so without this chipped finds chip but chip misses chipped.
// Three letters minimum: two-letter stems double into strangers (it → sitting, ad → added).
const DOUBLES_FINAL = /(?:^|[^aeiou])[aeiou][bcdfghjklmnpqrstvz]$/;
const doubles = stem => stem.length >= 3 && DOUBLES_FINAL.test(stem);

function suffixReduce(word) {
  const out = [];
  const add = s => { if (s && s.length >= 2) out.push(s); };
  if (word.endsWith('ies') && word.length > 4) { add(word.slice(0, -3) + 'y'); add(word.slice(0, -2)); }
  if (word.endsWith('ied') && word.length > 4) add(word.slice(0, -3) + 'y');
  if (word.endsWith('es') && word.length > 3) { add(word.slice(0, -2)); add(word.slice(0, -1)); }
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 2) add(word.slice(0, -1));
  if (word.endsWith('ed') && word.length > 3) { add(word.slice(0, -2)); add(word.slice(0, -1)); add(undouble(word.slice(0, -2))); }
  if (word.endsWith('ing') && word.length > 4) { add(word.slice(0, -3)); add(word.slice(0, -3) + 'e'); add(undouble(word.slice(0, -3))); }
  return out;
}

function suffixExpand(stem, mayDouble) {
  const out = [stem + 's', stem + 'es', stem + 'ed', stem + 'ing'];
  if (stem.endsWith('e')) out.push(stem.slice(0, -1) + 'ed', stem.slice(0, -1) + 'ing', stem + 'd');
  if (stem.endsWith('y') && !isVowel(stem.at(-2))) out.push(stem.slice(0, -1) + 'ies', stem.slice(0, -1) + 'ied');
  if (mayDouble && doubles(stem)) out.push(stem + stem.at(-1) + 'ed', stem + stem.at(-1) + 'ing');
  return out;
}

export function inflectForms(word) {
  const forms = new Set([word]);
  const stems = new Set([word]);
  const irBase = IRREGULARS.get(word);
  if (irBase) stems.add(irBase);
  for (const s of suffixReduce(word)) stems.add(s);
  // Only stems whose spelling is certain may double. Stripping -ed/-ing/-es can shed a
  // silent e, and doubling that clipped stem lands on a stranger (waged → wag → wagging,
  // lobes → lob → lobbing); a doubled -ed/-ing already reaches its base by undoubling.
  const mayDouble = new Set([word, irBase]);
  if (/[^s]s$/.test(word)) mayDouble.add(word.slice(0, -1));
  for (const stem of stems) {
    forms.add(stem);
    for (const f of IRREGULARS_REVERSE.get(stem) ?? []) forms.add(f);
    for (const f of suffixExpand(stem, mayDouble.has(stem))) forms.add(f);
  }
  for (const form of [...forms]) {
    const main = respellListed(form);
    forms.add(main);
    for (const other of spellingsReverse.get(main) ?? []) forms.add(other);
  }
  return [...forms];
}

export function generateRelativeNorms(text, { maxChanged = 2, cap = 5000 } = {}) {
  const words = familySplit(text).map(w => w.toLowerCase()).filter(Boolean);
  const norms = new Set();
  if (!words.length) return norms;
  const variants = words.map(inflectForms);
  const selfNorm = toNorm(text);
  let count = 0, overCap = false;
  const walk = (i, changed, acc) => {
    if (overCap) return;
    if (i === words.length) {
      if (++count > cap) { overCap = true; return; }
      const n = toNorm(acc.join(''));
      if (n && n !== selfNorm) norms.add(n);
      return;
    }
    acc.push(words[i]); walk(i + 1, changed, acc); acc.pop();
    if (changed < maxChanged) {
      for (const f of variants[i]) {
        if (f === words[i]) continue;
        acc.push(f); walk(i + 1, changed + 1, acc); acc.pop();
      }
    }
  };
  walk(0, 0, []);
  return norms;
}
