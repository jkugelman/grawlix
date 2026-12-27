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
export const longestFirst = rows => [...rows].sort((a, b) => rowLength(b) - rowLength(a) || b.stars - a.stars);

export const themeRowLabel = row => row.atoms.map(a => a.entry).join(', ');

// The Share popover's results format, so both paste alike.
export function themeCopyText(rows) {
  return rows.map(row => row.atoms.map(({ entry, glyph }, i) => {
    const text = `${toNorm(entry).length} ${entry.toUpperCase()}`;
    return glyph ? ` ${glyph} ${text}` : (i ? ', ' : '') + text;
  }).join('')).join('\n');
}

// One line per row for a spreadsheet: each entry with its length, then the rating and note.
export function themeTable(rows, { header = false, cell = v => String(v).replace(/[\t\r\n]+/g, ' '), sep = '\t' } = {}) {
  const wide = rows.reduce((n, r) => Math.max(n, r.atoms.length), 1);
  const cols = Array.from({ length: wide }, (_, i) => i);
  const lines = rows.map(r => [
    ...cols.flatMap(i => (r.atoms[i] ? [r.atoms[i].entry, toNorm(r.atoms[i].entry).length] : ['', ''])), r.stars, r.note ?? '',
  ]);
  if (header) lines.unshift([...cols.flatMap(i => (wide > 1 ? [`entry_${i + 1}`, `length_${i + 1}`] : ['entry', 'length'])), 'stars', 'note']);
  return lines.map(l => l.map(cell).join(sep)).join('\n');
}

export function isThemeRow(row) {
  return Array.isArray(row?.atoms) && row.atoms.length > 0 && row.atoms.every(a => typeof a?.entry === 'string' && toNorm(a.entry));
}
