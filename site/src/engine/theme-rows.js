'use strict';

// ─── Theme rows ───────────────────────────────────────────────────────────────
// A bookmarked result, as a theme stores it: `{ atoms: [{ entry, glyph? }] }`, top to bottom
// as the table shows it. An atom without a glyph starts a new lane, so a tuple keeps its lanes.
// Stored entries carry no score: the panel looks up the current one.

import { displayOf, toNorm } from './norm.js';
import { contentAtoms } from './executor.js';

const chainAtoms = chain => Array.from(contentAtoms(chain), ({ wlEntry, glyph }) =>
  glyph ? { entry: displayOf(wlEntry), glyph } : { entry: displayOf(wlEntry) });

export const entryThemeRow = entry => ({ atoms: [{ entry }] });
export const chainThemeRow = chain => ({ atoms: chainAtoms(chain) });
export const tupleThemeRow = tuple => ({ atoms: tuple.chains.flatMap(chainAtoms) });

// Any glyph is as good as another: a mirrored pair's → becomes ↔ partway through a run.
export const themeRowKey = row => row.atoms.map(({ entry, glyph }) => `${glyph ? '>' : ''}\0${entry}`).join('\0\0');
export const entryRowKey = entry => `\0${entry}`;
export const themeRowOfKey = key => ({
  atoms: key.split('\0\0').map(atom => {
    const [glyph, entry] = atom.split('\0');
    return glyph ? { entry, glyph: '→' } : { entry };
  }),
});

const rowLength = row => toNorm(row.atoms[0].entry).length;
const byText = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
const bySize = (a, b) => rowLength(b) - rowLength(a) || b.stars - a.stars;
const ROW_SORTS = {
  length: bySize,
  rating: (a, b) => b.stars - a.stars || bySize(a, b),
  entry: (a, b) => byText(a.atoms[0].entry, b.atoms[0].entry),
  tag: (a, b) => !a.tags - !b.tags || byText(a.tags?.join(', ') ?? '', b.tags?.join(', ') ?? '') || bySize(a, b),
};
// `added` is the order they're kept in, turned around.
export const sortRows = (rows, sort) => (sort === 'added' ? [...rows].reverse() : [...rows].sort(ROW_SORTS[sort] ?? bySize));

// → [{ key, rows }], in order. A row with several tags is under each of them.
export function groupRows(rows, by) {
  const keysOf = { tag: r => (r.tags?.length ? r.tags : ['']), length: r => [rowLength(r)], rating: r => [r.stars] }[by];
  if (!keysOf) return [{ key: null, rows }];
  const groups = new Map();
  for (const row of rows) for (const key of keysOf(row)) groups.set(key, [...(groups.get(key) ?? []), row]);
  const sorted = [...groups].sort(([a], [b]) => (by === 'tag' ? !a - !b || byText(a, b) : b - a));
  return sorted.map(([key, members]) => ({ key, rows: members }));
}

export const themeRowLabel = row => row.atoms.map(a => a.entry).join(', ');

// The Share popover's results format, so both paste alike.
export function themeCopyText(rows) {
  return rows.map(row => row.atoms.map(({ entry, glyph }, i) => {
    const text = `${toNorm(entry).length} ${entry.toUpperCase()}`;
    return glyph ? ` ${glyph} ${text}` : (i ? ', ' : '') + text;
  }).join('')).join('\n');
}

// How a rating reads in a spreadsheet: above 0 for thumbs up, below for thumbs down, blank for neither.
export const RATING_COLUMNS = ['rating', 'tags', 'note'];
export const ratingCells = kept => [kept?.stars || '', kept?.tags?.join(', ') ?? '', kept?.note ?? ''];

// One line per row for a spreadsheet: each entry with its length, then the rating, tags and note.
export function themeTable(rows, { header = false, cell = v => String(v).replace(/[\t\r\n]+/g, ' '), sep = '\t' } = {}) {
  const wide = rows.reduce((n, r) => Math.max(n, r.atoms.length), 1);
  const cols = Array.from({ length: wide }, (_, i) => i);
  const lines = rows.map(r => [
    ...cols.flatMap(i => (r.atoms[i] ? [r.atoms[i].entry, toNorm(r.atoms[i].entry).length] : ['', ''])), ...ratingCells(r),
  ]);
  if (header) lines.unshift([...cols.flatMap(i => (wide > 1 ? [`entry_${i + 1}`, `length_${i + 1}`] : ['entry', 'length'])), ...RATING_COLUMNS]);
  return lines.map(l => l.map(cell).join(sep)).join('\n');
}

export function isThemeRow(row) {
  return Array.isArray(row?.atoms) && row.atoms.length > 0 && row.atoms.every(a => typeof a?.entry === 'string' && toNorm(a.entry));
}
