'use strict';

// ─── Theme rows ───────────────────────────────────────────────────────────────
// A result, as a theme stores it: `{ atoms: [{ entry }] }`, with an atom for each lane. A
// lane is known by the entry it started from, whatever the tools made of it.

import { displayOf, toNorm } from './norm.js';

const startOf = chain => ({ entry: displayOf(chain.atoms[0].wlEntry) });

export const entryThemeRow = entry => ({ atoms: [{ entry }] });
export const chainThemeRow = chain => ({ atoms: [startOf(chain)] });
export const tupleThemeRow = tuple => ({ atoms: tuple.chains.map(startOf) });

export const themeRowKey = row => startingAtoms(row.atoms).map(({ entry }) => `\0${entry}`).join('\0\0');
export const entryRowKey = entry => `\0${entry}`;
export const themeRowOfKey = key => ({ atoms: key.split('\0\0').map(atom => ({ entry: atom.slice(1) })) });
export const isOneEntry = row => row.atoms.length === 1;

// Rows used to be stored with what the tools made of them, marked by a glyph, or in a key by a `>`.
export const startingAtoms = atoms => atoms.filter(a => !a.glyph);
export const startingKey = key => key.split('\0\0').filter(atom => !atom.startsWith('>')).join('\0\0');
export const hasMadeEntries = ({ rated = [], bare = {} }) =>
  rated.some(row => row.atoms.some(a => a.glyph)) || Object.values(bare).some(keys => keys.includes('\0\0>'));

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
