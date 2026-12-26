'use strict';

import { candidates } from './morphology.js';
import { stripAccents } from './norm.js';
import { cmuKey, cmuSpelling, hasCmuDict, lettersOf, pronsOf, wordCache } from './cmu-dict.js';
import { bareOf, codeOf, foldVowels, isVowel, LETTER_NAMES } from './phones.js';

// ─── Sounds of a word ────────────────────────────────────────────────────────

const SOUND_CACHE_MAX = 200_000;

export function wordLookup(build, { inflect = false } = {}) {
  const cache = wordCache();
  return word => {
    if (!hasCmuDict()) return null;
    if (cache.size > SOUND_CACHE_MAX) cache.clear();
    const spelled = cmuSpelling(word);
    let found = cache.get(spelled);
    if (found !== undefined) return found;
    const key = lettersOf(spelled);
    const prons = key ? pronsOf(spelled) : null;
    const said = prons ? citationProns(key, prons) : key && inflect ? inflectedProns(key) : null;
    found = said ? build(said) : null;
    cache.set(spelled, found);
    return found;
  };
}

// Raw, stress kept: a fold here would be one the query's displayed sounds don't
// show, and pasting them would stop giving the same results (phone-query.js).
export const soundsOf = wordLookup(soundsOfProns, { inflect: true });

function soundsOfProns(prons) {
  return [...new Set(prons)].map(pron => soundOf(pron.split(' ')));
}

export const soundOf = toks => ({ toks, phones: toks.map(bareOf), code: toks.map(codeOf).join('') });

export const stressedSoundsOf = wordLookup(prons => {
  const seen = new Set();
  const sounds = [];
  for (const pron of prons) {
    const phones = foldVowels(pron.split(' '));
    const key = phones.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    sounds.push({ phones });
  }
  return sounds;
});

// ─── Inflections CMU lacks ───────────────────────────────────────────────────

const VOICELESS = new Set(['P', 'T', 'K', 'F', 'TH', 'S', 'SH', 'CH']);
const HISSING = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH']);

const lastPhoneOf = pron => bareOf(pron.slice(pron.lastIndexOf(' ') + 1));

function endingAfter(word, last) {
  if (word.endsWith('ing')) return 'IH0 NG';
  if (word.endsWith('d')) return last === 'T' || last === 'D' ? 'IH0 D' : VOICELESS.has(last) ? 'T' : 'D';
  return HISSING.has(last) ? 'IH0 Z' : VOICELESS.has(last) ? 'S' : 'Z';
}

// The longest stem first: DIMED is DIME plus D, not DIM plus D.
function inflectedProns(key) {
  const word = key.toLowerCase();
  const stems = [...candidates(word)].filter(stem => stem !== word).sort((a, b) => b.length - a.length);
  for (const stem of stems) {
    const prons = pronsOf(stem);
    if (!prons) continue;
    return citationProns(cmuKey(stem), prons).map(pron => {
      return `${pron} ${endingAfter(word, lastPhoneOf(pron))}`;
    });
  }
  return null;
}

// CMU's weak forms of common words, stress stripped. Each is a sound or two found
// all over the wordlist, so searching the word would flood: ARE as "er" finds every
// BUTCHER, TO as "tuh" every SELECTED. Weak forms missing here are kept on purpose:
// A as "uh" and THE as "thee" are how the words are ordinarily said, and a phrase
// searched with them has to meet A LOT and THE APPLE.
const WEAK_FORMS = {
  ARE: ['ER'], OR: ['ER'], FOR: ['F ER', 'F R ER'], TO: ['T IH', 'T AH'], INTO: ['IH N T AH'],
  AND: ['AH N D'], HIM: ['IH M'], THAT: ['DH AH T'], THAN: ['DH AH N'], THEM: ['DH AH M'],
  WAS: ['W AH Z'], CAN: ['K AH N'], WILL: ['W AH L'], HAS: ['HH AH Z'], BEEN: ['B AH N'],
  JUST: ['JH IH S T'], DOES: ['D IH Z'], GOOD: ['G IH D'], YEARS: ['Y ER Z'], YOURS: ['Y ER Z'],
};

const isWeakForm = (key, pron) => !!WEAK_FORMS[key]?.includes(pron.replace(/\d/g, ''));

function citationProns(key, prons) {
  const kept = prons.filter(pron => !isWeakForm(key, pron));
  return kept.length ? kept : prons;
}

// ─── Words spelled out ───────────────────────────────────────────────────────

const spelledCache = wordCache();

// `plural` because the letters are already lowercase: MVPs and MVPS look alike here.
export function spelledSoundsOf(letters, plural = false) {
  const key = plural ? letters + '+' : letters;
  let found = spelledCache.get(key);
  if (found !== undefined) return found;
  if (spelledCache.size > SOUND_CACHE_MAX) spelledCache.clear();
  const named = [...(plural ? letters.slice(0, -1) : letters)].map(ch => LETTER_NAMES[ch]);
  let pron = named.join(' ');
  if (plural) pron += ' ' + endingAfter('s', lastPhoneOf(pron));
  found = named.includes(undefined) ? null : soundsOfProns([pron]);
  spelledCache.set(key, found);
  return found;
}

// ─── Words in a phrase ───────────────────────────────────────────────────────

// One-syllable words a phrase says unstressed, though CMU, listing each word alone,
// stresses them all: without this, WHERE YOU AT meets SARUMAN and HAPPY meets
// AT EASE. A word on its own keeps CMU's stress. A contraction is written with its
// apostrophe where the bare letters are another word: ILL and WELL stay stressed.
const UNSTRESSED_IN_PHRASE = new Set(`a an the of and or nor but to for from in on at by with as
is are was were am be been it its i you he she we they me him her us them my your his our their do does did
has have had can could would should will shall may might must im ive i'll i'd youre youve youll youd hes he'll
hed shes she'll she'd we'll weve we'd theyre theyve theyll theyd 'em`.split(/\s+/));

export const isUnstressedInPhrase = word => {
  const spelled = stripAccents(cmuSpelling(word)).toLowerCase();
  return UNSTRESSED_IN_PHRASE.has(spelled) || UNSTRESSED_IN_PHRASE.has(spelled.replaceAll("'", ''));
};

// A backtick spelling is two words (pronsOf), and only one may go unstressed: I'LL, not ILL.
export const spellingsOf = word => (word.includes('`') ? [word.replaceAll('`', "'"), word.replaceAll('`', '')] : [word]);

// THE is "thee" only before a vowel sound: THE APPLE and THE HOUR, not THE RACE or THE
// UNIVERSITY. It keeps every reading at the end or before a word that can't be read
// (null). `words` are { letters, sounds: [{ phones }] }.
export function settleThe(words) {
  words.forEach((word, i) => {
    const next = words[i + 1];
    if (word?.letters !== 'the' || !next || next.sounds.some(({ phones }) => isVowel(phones[0]))) return;
    const kept = word.sounds.filter(({ phones }) => !phones.at(-1).startsWith('IY'));
    if (kept.length) word.sounds = kept;
  });
}

// Yod coalescence across a word break: GOT YOU is said "gotchoo", CATCH YOU "catchoo".
// Only into YOU and its forms, which are said unstressed; a stressed Y word keeps its
// Y, or JAW finds SCOTLAND YARD.
const INTO_Y = { T: 'CH', D: 'JH', S: 'SH', Z: 'ZH', CH: 'CH', JH: 'JH', SH: 'SH', ZH: 'ZH' };
const YOU_FORMS = new Set(['you', 'your', 'youre', 'yours', 'yourself', 'yourselves', 'youd', 'youll', 'youve']);
const coalescedWithY = (phone, word) => (YOU_FORMS.has(word) ? INTO_Y[phone] ?? null : null);

// ─── Readings of a phrase ────────────────────────────────────────────────────

// Every way to take one of each list in turn, the first-listed first, at most `max`.
export function picksOf(lists, max) {
  let picks = [[]];
  for (const list of lists) {
    const next = [];
    for (const pick of picks) for (const one of list) if (next.length < max) next.push([...pick, one]);
    picks = next;
  }
  return picks;
}

const MAX_READINGS = 16;

// Every way the words are said together, a sound per word and null for one that can't
// be read. CATCH YOU's "catchoo" is a reading of its own, the merged sound ending the
// first word.
export function saidTogether(items) {
  let readings = [[]];
  for (const item of items) {
    const next = [];
    for (const sounds of readings) {
      for (const sound of item?.sounds ?? [null]) {
        next.push([...sounds, sound]);
        const before = sounds.at(-1);
        const merged = sound && before && sound.toks[0] === 'Y' && sound.toks.length > 1 && coalescedWithY(before.toks.at(-1), item.letters);
        if (merged) next.push([...sounds.slice(0, -1), soundOf([...before.toks.slice(0, -1), merged]), soundOf(sound.toks.slice(1))]);
      }
    }
    readings = next.slice(0, MAX_READINGS);
  }
  return readings;
}
