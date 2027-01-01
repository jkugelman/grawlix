'use strict';

// ─── Theme rows ───────────────────────────────────────────────────────────────
// A result, as a theme stores it: `{ atoms: [{ entry, glyph? }] }`, top to bottom
// as the table shows it. An atom without a glyph starts a new lane, so a tuple keeps its lanes.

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

export const themeRowLabel = row => row.atoms.map(a => a.entry).join(', ');

// How a rating reads in a spreadsheet: above 0 for thumbs up, below for thumbs down, blank for neither.
export const ratingHeads = columns => ['rating', ...columns.map(c => c.name)];
export const ratingCells = (kept, columns) => [kept?.stars || '', ...columns.map(c => cellsOf(kept)[c.id] ?? '')];

// What's in a row's columns, by column id. Before there were columns, a row had tags and a
// clue. Those stay stored as they were, and read as columns until one of its cells changes.
export const TAG_COLUMN = { id: 'tag', name: 'Tag' }, CLUE_COLUMN = { id: 'clue', name: 'Clue' };
const NO_CELLS = {};
export function cellsOf(kept) {
  if (!kept) return NO_CELLS;
  return kept.cells ?? { ...(kept.tags?.length && { tag: kept.tags.join(', ') }), ...(kept.clue && { clue: kept.clue }) };
}

export function isThemeRow(row) {
  return Array.isArray(row?.atoms) && row.atoms.length > 0 && row.atoms.every(a => typeof a?.entry === 'string' && toNorm(a.entry));
}
