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

// The view can hide any of an entry's rows, its first included, so a repeat is a row
// after another of the same entry, not one with a marking. An entry's rows are neighbors.
export function countRepeats(codes) {
  let n = 0;
  for (let i = 1; i < codes.length; i++) if (codeIndex(codes[i]) === codeIndex(codes[i - 1])) n++;
  return n;
}

export function neighborRows(codes, i) {
  const index = codeIndex(codes[i]);
  let lo = i, hi = i;
  while (lo > 0 && codeIndex(codes[lo - 1]) === index) lo--;
  while (hi < codes.length - 1 && codeIndex(codes[hi + 1]) === index) hi++;
  return { before: i - lo, after: hi - i };
}

export class FlatJoin {
  codes = [];
  needs = null;
  get length() { return this.codes.length; }
  add(code, needs) {
    if (needs) (this.needs ??= [])[this.codes.length] = needs;
    this.codes.push(code);
  }
  needsAt(i) { return this.needs?.[i]; }
}
