// Candidate prefilter: throws out entries whose letters are too different from the
// query's to score under the cutoff, so the aligner runs on the survivors only.
// Computes the letter measures of scripts/twins/filter/feats.mjs.
import { THRESHOLDS } from './twins-thresholds.js';

const CUTS = Object.keys(THRESHOLDS).map(Number).sort((a, b) => a - b);
const LB = 36 * 36;
const ch36 = (c) => (c <= 57 ? c - 48 + 26 : c - 97);

// Thresholds for the smallest calibrated cutoff at or above maxLoose; null
// above the largest, where the filter would let nearly everything through.
function thresholdsFor(maxLoose) {
  const cut = CUTS.find((c) => c >= maxLoose - 1e-9);
  return cut === undefined ? null : THRESHOLDS[cut];
}

function letterIndex(c) {
  const codes = new Uint16Array(Math.max(0, c.length - 1));
  for (let i = 0; i + 1 < c.length; i++) codes[i] = ch36(c.charCodeAt(i)) * 36 + ch36(c.charCodeAt(i + 1));
  return codes;
}
const scratchL = new Uint8Array(LB);

// Sum of min(query count, entry count) over the entry's codes, using
// `used` as a scratch tally that is reset before returning.
function common(qCount, codes, used) {
  let cm = 0;
  for (const x of codes) if (used[x] < qCount[x]) { used[x]++; cm++; }
  for (const x of codes) used[x] = 0;
  return cm;
}

// A test of one entry's norm, or null when no filter applies.
export function letterFilter(q, maxLoose) {
  const th = thresholdsFor(maxLoose);
  if (!th) return null;
  const [la, lb] = th, qn = q.norm.length, qm = q.c.length, qh = q.hist;
  const qL = letterIndex(q.c), qLCount = new Uint8Array(LB);
  for (const x of qL) qLCount[x]++;
  const h = new Int8Array(36);
  return (norm) => {
    const c = norm.replace(/(.)\1+/g, '$1'), L = Math.min(qn, norm.length);
    if (Math.abs(qm - c.length) / L > la) return false;
    h.set(qh);
    for (let i = 0; i < c.length; i++) h[ch36(c.charCodeAt(i))]--;
    let hd = 0;
    for (let k = 0; k < 36; k++) hd += h[k] < 0 ? -h[k] : h[k];
    if (hd / L > la) return false;
    const codes = letterIndex(c), cm = common(qLCount, codes, scratchL);
    return Math.max(qL.length - cm, codes.length - cm) / L <= lb;
  };
}
