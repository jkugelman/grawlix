'use strict';

import { splitWords } from './norm.js';
import { cmuKey, hasCmuDict, pronsOf } from './cmu-dict.js';
import { isUnstressedInPhrase, picksOf, settleThe, spellingsOf, wordLookup } from './phonetics.js';
import { bareOf, flapT, foldVowel, foldVowels, isReduced, isVowel, smoothR } from './phones.js';

// ─── Last-word rhyme ─────────────────────────────────────────────────────────

const spokenWords = text => splitWords(text.replaceAll('&', ' and '));
const lastWord = text => spokenWords(text).at(-1) ?? '';

export function lastWordKey(text) {
  return cmuKey(lastWord(text));
}

export function hasPronunciation(text) {
  return hasCmuDict() && !!pronsOf(lastWord(text));
}

// 'loose' anchors the rhyme on the last stress of either rank, 'strict' only on the
// primary — so cumberbatch's secondary -batch rhymes with match under loose, not strict.
// Stress stripped so a secondary anchor still matches a primary under loose (dynamite ~ kite).
export function rhymingPart(pron, mode = 'loose') {
  const toks = flapT(smoothR(pron.split(' ')));
  let start = -1;
  for (let i = toks.length - 1; i >= 0; i--) {
    const last = toks[i][toks[i].length - 1];
    if (last === '1' || (mode !== 'strict' && last === '2')) { start = i; break; }
  }
  const tail = start >= 0 ? toks.slice(start) : toks;
  return foldVowels(tail).map(phone => (isReduced(phone) ? 'AX' : bareOf(phone))).join(' ');
}

export function rhymingPartsOf(text, mode = 'loose') {
  if (!hasCmuDict()) return [];
  if (mode === 'whole') return wholeEntryParts(text);
  const prons = pronsOf(lastWord(text));
  if (!prons) return [];
  const parts = new Set();
  for (const pron of prons) parts.add(rhymingPart(pron, mode));
  return [...parts];
}

// ─── Syllables & whole-entry rhyme ───────────────────────────────────────────

// Onsets English allows word-initially, kept to the native clusters. CMU also
// attests loanword ones (SH W, S V, K N, T S); admitting them would pull a
// consonant off a coda word-internally — ASH-ley read as A-shley — silently
// dropping a coda the whole-entry rhyme is keyed on.
const LEGAL_ONSETS = new Set([
  'P R', 'B R', 'T R', 'D R', 'K R', 'G R',
  'P L', 'B L', 'K L', 'G L',
  'T W', 'D W', 'K W', 'G W',
  'P Y', 'B Y', 'T Y', 'D Y', 'K Y', 'G Y',
  'F R', 'F L', 'TH R', 'SH R', 'TH W', 'HH W',
  'F Y', 'V Y', 'HH Y', 'M Y', 'N Y',
  'S P', 'S T', 'S K', 'S M', 'S N', 'S L', 'S W', 'S F',
  'S P R', 'S T R', 'S K R', 'S P L', 'S K W', 'S K Y', 'S P Y', 'S T Y',
]);

// The checked (lax) vowels, which English does not let end a stressed syllable:
// BAREST has no /ˈbɛ.rəst/ reading, only /ˈbɛr.əst/. Maximal Onset alone would hand
// that R to the next onset, where the key drops it — collapsing every
// C-EH-C-schwa-S-T word onto one key and rhyming BAREST with CHEMIST and DENTIST.
const CHECKED = new Set(['AA', 'AE', 'AH', 'AO', 'EH', 'IH', 'UH']);
const isStressed = vowel => /[12]$/.test(vowel);

export function splitCluster(cons, nucleus) {
  const least = cons.length && isStressed(nucleus) && CHECKED.has(bareOf(nucleus)) ? 1 : 0;
  for (let i = least; i <= cons.length; i++) {
    const onset = cons.slice(i);
    if (onset.length <= 1 || LEGAL_ONSETS.has(onset.join(' '))) return [cons.slice(0, i), onset];
  }
  return [cons, []];
}

// Maximal Onset over ONE word's pronunciation. Per word, never across a boundary:
// let it span one and D R is a legal onset, so ROAD RAGE reads as roa-drage and
// stops rhyming with CODE PAGE.
export function syllabify(toks) {
  const vowels = [];
  for (let i = 0; i < toks.length; i++) if (isVowel(toks[i])) vowels.push(i);
  if (!vowels.length) return [];
  const sylls = [];
  let onset = toks.slice(0, vowels[0]);
  for (let s = 0; s < vowels.length; s++) {
    const v = vowels[s];
    const nextV = vowels[s + 1];
    let coda, nextOnset;
    if (nextV === undefined) { coda = toks.slice(v + 1); nextOnset = []; }
    else [coda, nextOnset] = splitCluster(toks.slice(v + 1, nextV), toks[v]);
    sylls.push({ onset, nucleus: toks[v], coda });
    onset = nextOnset;
  }
  return sylls;
}

// Unstressed vowels neutralize toward schwa, which is what marries ANNE BOLEYN's
// OW0 to MANDOLIN's AH0. ER0, IY0, UW0 and the diphthongs resist reduction and
// stay distinct — collapse those too and any two entries sharing a stress shape
// match, CZECHOSLOVAKIA against ENERGY POLICY.
// An unstressed OW reduces here alone (phones.js REDUCED).
//
// Own coda, never the next syllable's onset: SAW RED has to keep folding, since a
// word-initial R colors nothing before it.
function nucleusKey(vowel, coda, reduce = true) {
  const folded = foldVowel([vowel, ...coda], 0);
  return reduce && (isReduced(folded) || folded === 'OW0') ? 'AX' : bareOf(folded);
}

const MAX_WHOLE_KEYS = 16;

// A coda repeating the next onset is held once, not twice — TIME MACHINE is said
// ti-ma-chine, which is what lets it meet LIMA BEAN. Both readings are kept: drop
// the undegeminated one and CLIMB A BEAN stops meeting TIME MACHINE.
function syllableKeys(sylls) {
  const forms = sylls.map(({ nucleus, coda }, i) => {
    const nextOnset = sylls[i + 1]?.onset || [];
    const nuc = nucleusKey(nucleus, coda);
    const said = [[nuc, ...coda].join(' ')];
    if (coda.length && nextOnset.length && coda[coda.length - 1] === nextOnset[0]) {
      said.push([nuc, ...coda.slice(0, -1)].join(' '));
    }
    return said;
  });
  return picksOf(forms, MAX_WHOLE_KEYS).map(keys => keys.join(' | '));
}

// Every syllable of the entry rhymes with its counterpart, onsets free throughout,
// so a 3-syllable phrase can meet a 3-syllable word however their words divide up.
// One unreadable word and there is no reading at all — unlike the last-word modes,
// which only ever needed the tail.
function wholeEntryParts(text) {
  return [...wholeEntryReadings(text).keys()];
}

// Each key maps to { stressed, lead }: its stressed-syllable count, the higher
// where two readings give the key, and how many unstressed syllables open it.
export function wholeEntryReadings(text) {
  const out = new Map();
  if (!hasCmuDict()) return out;
  const words = [];
  for (const word of spokenWords(text)) {
    const prons = pronsOf(word);
    if (!prons) return out;
    words.push({ letters: cmuKey(word).toLowerCase(), sounds: prons.map(pron => ({ phones: pron.split(' ') })) });
  }
  settleThe(words);
  for (const said of picksOf(words.map(({ sounds }) => sounds), MAX_WHOLE_KEYS)) {
    const sylls = said.flatMap(({ phones }) => syllabify(flapT(smoothR(phones))));
    const stressed = sylls.filter(({ nucleus }) => isStressed(nucleus)).length;
    const lead = Math.max(0, sylls.findIndex(({ nucleus }) => isStressed(nucleus)));
    if (sylls.length) for (const key of syllableKeys(sylls)) {
      const had = out.get(key);
      out.set(key, { stressed: Math.max(had?.stressed ?? 0, stressed), lead: Math.min(had?.lead ?? lead, lead) });
    }
  }
  return out;
}

// ─── Vowel & consonant skeletons ─────────────────────────────────────────────

// Each vowel folded against its own coda, as Whole rhyme does: HERO keeps its IY,
// since its R opens the next syllable. A coda R colors the vowel, so it stays in
// the key, or ERA's "air" is VET's EH. A reduced vowel before R is ER, which CMU
// writes either way: MARQUEE is AA0 R, FORGET ER0.
// Stress is stressed or not, primary and secondary alike: CMU's secondaries are
// unreliable, EVACUATION's AE2 in one reading and AE1 in the other.
function vowelSkeletonOf(phones, mode, unstressed = false) {
  return syllabify(smoothR(phones)).map(({ nucleus, coda }) => {
    const said = unstressed ? bareOf(nucleus) + '0' : nucleus;
    const vowel = nucleusKey(said, coda, mode === 'loose');
    const r = coda[0] === 'R';
    if (vowel === 'AX') return r ? 'ER0' : 'AX';
    return vowel + (r ? 'R' : '') + (isStressed(said) ? '1' : '0');
  });
}

const VOICELESS_OF = { B: 'P', D: 'T', G: 'K', V: 'F', DH: 'TH', Z: 'S', ZH: 'SH', JH: 'CH' };

// ER is a vowel to CMU but carries an R the ear hears: without it BIRD meets BUD.
// No flap: Strict keeps every consonant as CMU writes it, so BUTTER isn't BUDDER.
function consonantSkeletonOf(phones, mode) {
  const out = [];
  for (const ph of phones) {
    if (bareOf(ph) === 'ER') out.push('R');
    else if (!isVowel(ph)) out.push(mode === 'loose' ? VOICELESS_OF[ph] ?? ph : ph);
  }
  return out;
}

const SKELETONS = { vowels: vowelSkeletonOf, consonants: consonantSkeletonOf };

const skeletonsOfProns = unstressed => prons => prons.map(pron => {
  const out = { phones: pron.split(' ') };
  for (const [kind, of] of Object.entries(SKELETONS)) {
    out[kind] = {};
    for (const mode of ['strict', 'loose']) out[kind][mode] = of(out.phones, mode, unstressed).join(' ');
  }
  return out;
});
const skeletonsOf = wordLookup(skeletonsOfProns(false));
const unstressedSkeletonsOf = wordLookup(skeletonsOfProns(true));

// An empty skeleton is no key, or a typed OH would find every all-vowel entry
// while All mode, whose bucketize drops an empty key, shows no such group.
export function soundSkeletonsOf(text, kind, mode = 'loose') {
  if (!hasCmuDict()) return [];
  const split = spokenWords(text);
  const words = [];
  for (const word of split) {
    const sounds = spellingsOf(word).flatMap(spelled =>
      (split.length > 1 && isUnstressedInPhrase(spelled) ? unstressedSkeletonsOf : skeletonsOf)(spelled) ?? []);
    if (!sounds.length) return [];
    words.push({ letters: cmuKey(word).toLowerCase(), sounds });
  }
  settleThe(words);
  let keys = [''];
  for (const { sounds } of words) {
    const next = new Set();
    for (const key of keys) {
      for (const sound of sounds) {
        const f = sound[kind][mode];
        if (next.size < MAX_WHOLE_KEYS) next.add(key && f ? key + ' ' + f : key + f);
      }
    }
    keys = [...next];
  }
  return keys.filter(Boolean);
}
