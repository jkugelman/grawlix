'use strict';

// ─── The sounds ──────────────────────────────────────────────────────────────
// ARPABET as CMU writes it, a vowel carrying its stress as a digit, and the folds that
// undo CMU's arbitrary spellings. Every sound tool folds through here: a fold written
// twice drifts, and two tools then disagree about a word with nothing to show for it.

export const CONSONANTS = ['B', 'CH', 'D', 'DH', 'F', 'G', 'HH', 'JH', 'K', 'L', 'M', 'N', 'NG', 'P', 'R', 'S', 'SH', 'T', 'TH', 'V', 'W', 'Y', 'Z', 'ZH'];
export const VOWELS = ['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'];

export const isVowel = phone => 'AEIOU'.includes(phone[0]);
export const bareOf = phone => phone.replace(/\d$/, '');

// ─── Codes ───────────────────────────────────────────────────────────────────
// Exactly one code unit per phone and stress, so a regex character class is a set
// of sounds and a match can never land partway through a phone.

// Under 0x100, so engines store a string of codes at one byte a sound.
export const CODES = new Map();
{
  let next = 0x80;
  for (const c of CONSONANTS) CODES.set(c, String.fromCharCode(next++));
  for (const v of VOWELS) for (const s of '012') CODES.set(v + s, String.fromCharCode(next++));
}
export const codeOf = phone => CODES.get(phone) ?? CODES.get(phone + '1');

// Numbers without stress, for the pair scorers' tables.
export const PHONES = [...CONSONANTS, ...VOWELS];
const PHONE_IDS = new Map([...PHONES, ...CODES.keys()].map(phone => [phone, PHONES.indexOf(bareOf(phone))]));
export const idOf = phone => PHONE_IDS.get(phone);
export const isVowelId = id => id >= CONSONANTS.length;

// ─── Folds ───────────────────────────────────────────────────────────────────
// Each takes one word's phones: a fold sees only inside its word, or SAW RED would
// lose the cot–caught merger to an R that colors nothing before it.

// The vowels that weaken to a schwa when unstressed. OW isn't one: CMU writes a reduced
// O as AH, so OW0 is a full "oh", and reducing it has BELLOW find BELLA and AVOCADO
// rhyme with PRADA.
export const REDUCED = ['AA', 'AE', 'AH', 'AO', 'EH', 'IH', 'UH'];
const REDUCED0 = new Set(REDUCED.map(v => v + '0'));
export const isReduced = phone => REDUCED0.has(phone);

// The cot–caught merger, deliberate: CMU records the AO/AA split arbitrarily —
// CAUGHT both ways, GONE only AO, DON only AA, ON both — so honoring it tears one
// family in half along a coin flip in the dictionary, GONE PRO off DON HO with ON
// AUX left in each. Never before R, where no dialect merges them and folding
// rhymes CARD with CORD, BARB with ORB, CARD PLAYERS with BOARD GAMERS.
// Before R, CMU splits IY from IH and UW from UH just as arbitrarily — HERE IY R
// but NEAR IH R, POOR UW R but TOUR UH R — so those fold too, or HERE stops
// rhyming with NEAR and BIER can't find BEER. The SQUARE vowel too, EY into EH:
// SHARE is EH R but PLOWSHARE EY R. Only on an R that closes the syllable — before
// a vowel the R starts the next one, and PAYROLL would read as "pehroll".
export const BEFORE_R = { IY: 'IH', UW: 'UH', EY: 'EH' };
export const squareMerges = (phones, i) => !isVowel(phones[i + 2] ?? '-');

export function foldVowel(phones, i, beforeR = true) {
  const phone = phones[i];
  if (!isVowel(phone)) return phone;
  const bare = phone.slice(0, 2);
  if (phones[i + 1] === 'R') {
    const folds = beforeR && bare in BEFORE_R && (bare !== 'EY' || squareMerges(phones, i));
    return folds ? BEFORE_R[bare] + phone.slice(2) : phone;
  }
  return bare === 'AO' ? 'AA' + phone.slice(2) : phone;
}
export const foldVowels = (phones, beforeR) => phones.map((_, i) => foldVowel(phones, i, beforeR));

// CMU writes the R after AY and AW as its own syllable or not on a whim — TIRE
// AY ER, SPIRE AY R, WIRE both — so that ER folds into R, or SPIRE doesn't rhyme
// with TIRE and PYRE can't find PIRATE.
export const afterGlide = (phones, i) => /^A[YW]\d$/.test(phones[i - 1] ?? '');
export const smoothR = phones => phones.map((phone, i) => (phone === 'ER0' && afterGlide(phones, i) ? 'R' : phone));

// The American flap: a T between a vowel (or R) and an unstressed vowel is said
// as D, so PUTTING finds PUDDING and METAL finds MEDAL. Not before a syllabic N,
// where it's a glottal stop: BURTON isn't BURDEN.
export const flapsAt = (phones, i) => (isVowel(phones[i - 1] ?? '-') || phones[i - 1] === 'R') && phones[i + 1]?.endsWith('0')
  && !(phones[i + 2] === 'N' && !(phones[i + 3] && isVowel(phones[i + 3])));
export const flapT = phones => phones.map((phone, i) => (phone === 'T' && flapsAt(phones, i) ? 'D' : phone));

// ─── Letter names ────────────────────────────────────────────────────────────

export const LETTER_NAMES = {
  a: 'EY1', b: 'B IY1', c: 'S IY1', d: 'D IY1', e: 'IY1', f: 'EH1 F', g: 'JH IY1', h: 'EY1 CH', i: 'AY1',
  j: 'JH EY1', k: 'K EY1', l: 'EH1 L', m: 'EH1 M', n: 'EH1 N', o: 'OW1', p: 'P IY1', q: 'K Y UW1', r: 'AA1 R',
  s: 'EH1 S', t: 'T IY1', u: 'Y UW1', v: 'V IY1', w: 'D AH1 B AH0 L Y UW0', x: 'EH1 K S', y: 'W AY1', z: 'Z IY1',
};
