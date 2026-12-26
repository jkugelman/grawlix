// When two entries are the same words in other forms, for Twins to drop or charge for:
// inflections, shared prefixes and suffixes, moved word breaks.
import { familyKey } from './morphology.js';
import { toNorm } from './norm.js';

export const STOP = new Set('a an the and of in on to for at by or is it as with from'.split(' '));
export const PREFIXES = new Set('in un re de dis mis non pre sub super over under anti co ex en em im ir il'.split(' '));

export const collapse = (s) => s.replace(/(.)\1+/g, '$1');

// Without the family key, FIBER-OPTIC / OPTICAL FIBRE and DRUMMER / DRUM
// pass as swaps of different words.
export const sameKey = (text, vocab) => collapse(vocab ? familyKey(text, vocab) : text);

const SUFFIXES = ['s', 'es', 'ed', 'd', 'ing', 'er', 'ers', 'ly', 'y'];
function inflects(short, long) {
  if (long === short + 'n' && short.endsWith('a')) return true;
  for (const suf of SUFFIXES) {
    if (!long.endsWith(suf)) continue;
    const stem = long.slice(0, -suf.length);
    if (stem === short || stem + 'e' === short || stem.slice(0, -1) === short && /(.)\1$/.test(stem)
        || (suf !== 'y' && stem.endsWith('i') && stem.slice(0, -1) + 'y' === short)) return true;
  }
  return false;
}

// Two words' keys (sameKey).
export const sameWord = (a, b) => a === b || inflects(...(a.length <= b.length ? [a, b] : [b, a])) || affixed(a, b);

const AFFIX_SUFFIXES = new Set(['', 's', 'es', 'ed', 'ing', 'er', 'ers', 'ly', 'ness', 'ment', 'ments', 'ism', 'isms', 'ist', 'ists',
  'ian', 'ial', 'al', 'ize', 'ise', 'ized', 'ised', 'izes', 'ises', 'ation', 'ations', 'ity', 'ive', 'able', 'ably', 'ous', 'ously', 'ic', 'ical']);
const AFFIX_STEM = 4;

const DILUTE_PREFIXES = ['under', 'super', 'over', 'anti', 'non', 'dis', 'mis', 'pre', 'sub', 'un', 're', 'de', 'in', 'im'];
const DILUTE_SUFFIXES = ['ations', 'ation', 'ments', 'ment', 'liest', 'iest', 'ness', 'ings', 'ists', 'izes', 'ises', 'ized', 'ised', 'ions', 'able', 'ible',
  'ing', 'ers', 'est', 'ion', 'ity', 'ism', 'ist', 'ous', 'ive', 'ize', 'ise', 'ial', 'ed', 'er', 'es', 'ly', 'al', 's'];
export function sharedAffixLen(a, b, min = 1) {
  const pre = DILUTE_PREFIXES.find((x) => x.length >= min && a.startsWith(x) && b.startsWith(x)) ?? '';
  const suf = DILUTE_SUFFIXES.find((x) => x.length >= min && a.endsWith(x) && b.endsWith(x)) ?? '';
  return Math.min(pre.length + suf.length, Math.min(a.length, b.length) - 2);
}

export function affixed(a, b) {
  for (let k = Math.min(a.length, b.length); k >= AFFIX_STEM; k--)
    if (a.slice(0, k) === b.slice(0, k) && AFFIX_SUFFIXES.has(a.slice(k)) && AFFIX_SUFFIXES.has(b.slice(k))) return true;
  for (let k = Math.min(a.length, b.length); k >= AFFIX_STEM; k--)
    if (a.slice(-k) === b.slice(-k) && [a, b].every((x) => k === x.length || PREFIXES.has(x.slice(0, -k)))) return true;
  return false;
}

const normBreaks = (e) => {
  const out = new Set();
  let n = 0;
  for (const w of e.spaced.split(/[\s\-\/&]+/)) { n += toNorm(w).length; out.add(n); }
  out.delete(n);
  return out;
};
// A pair whose word breaks sit at different places inside the shorter
// side is a pun on spacing, not an inflection: SEETHING / SEE THINGS.
export const realRespace = (q, e) => {
  if ((q.word && e.ownSpaced) || (e.word && q.ownSpaced)) return true;
  const [s, l] = q.norm.length <= e.norm.length ? [q, e] : [e, q];
  if (!l.norm.startsWith(s.norm)) return false;
  const bs = normBreaks(s), bl = normBreaks(l);
  for (const b of bl) if (b < s.norm.length && !bs.has(b)) return true;
  for (const b of bs) if (!bl.has(b)) return true;
  return false;
};

// 'forms' when the two are one entry in other forms; 'words' when one's
// content words all appear in the other, which a spoonerism survives, since
// its trade makes different words (TOO TRUE / TRUE TO, TO being a stop word).
export function boring(q, e) {
  if (q.fam === e.fam || q.variant === e.variant) return 'forms';
  if (q.norm.replace(/[0-9]+/g, '#') === e.norm.replace(/[0-9]+/g, '#')) return 'forms';
  const infl = (s, l) => inflects(s.norm, l.norm) || inflects(s.variant, l.variant);
  if (!realRespace(q, e) && (q.norm.length <= e.norm.length && infl(q, e) || e.norm.length <= q.norm.length && infl(e, q))) return 'forms';
  const A = q.content, B = e.content;
  if (!A.length || !B.length) return false;
  return A.every((w) => B.includes(w)) || B.every((w) => A.includes(w)) ? 'words' : false;
}
