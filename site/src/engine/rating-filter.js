'use strict';

// ─── Rating filter ────────────────────────────────────────────────────────────
// Hides results by the stars the open list gives them. A view filter like score and
// length, but set apart from a run: ratings change far more often than the tools do.

import { chainThemeRow, tupleThemeRow, entryThemeRow, themeRowKey } from './theme-rows.js';
import { displayOf } from './norm.js';
import { setRowFilter } from './range.js';

// `keep`: show only the rows with these keys, instead of hiding them.
export function configureRatingFilter({ keys, keep }) {
  if (!keys.length && !keep) { setRowFilter(null); return; }
  const set = new Set(keys);
  const ok = row => set.has(themeRowKey(row)) === keep;
  setRowFilter({
    chain: chain => ok(chain.atoms ? chainThemeRow(chain) : entryThemeRow(displayOf(chain))),
    entry: e => ok(entryThemeRow(displayOf(e))),
    tuple: chains => ok(tupleThemeRow({ chains })),
    lanes: entries => ok({ atoms: entries.map(e => ({ entry: displayOf(e) })) }),
  });
}
