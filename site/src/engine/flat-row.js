'use strict';

// ─── Flat row codes ──────────────────────────────────────────────────────────
// A flat result keeps one number per row: the entry's corpus index in the low 32
// bits and its marking (executor.js) above them. Marking 0 leaves the bare index,
// so decoding is a no-op for every ordinary result. The codes outgrow an Int32Array,
// which would silently wrap one marking's rows onto another's.

const MARKING = 2 ** 32;

export const rowCode = (index, marking = 0) => index + marking * MARKING;
export const codeIndex = code => code >>> 0;
export const codeMarking = code => Math.floor(code / MARKING);
export const entryAt = (entries, code) => entries[code >>> 0];
export const FlatRowCodes = Float64Array;

export function countRepeats(codes) {
  let n = 0;
  for (let i = 0; i < codes.length; i++) if (codes[i] >= MARKING) n++;
  return n;
}
