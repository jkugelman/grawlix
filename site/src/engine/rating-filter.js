'use strict';

// ─── Rating filter ────────────────────────────────────────────────────────────
// Leaves out the results the open list hides. A view filter like score and
// length, but set apart from a run: ratings change far more often than the tools do.

import { chainThemeRow, tupleThemeRow, entryRowKey, themeRowKey } from './theme-rows.js';
import { displayOf } from './norm.js';
import { setRowFilter } from './range.js';

// One key a line, or empty for none.
export function configureRatingFilter({ keys }) {
  if (!keys) { setRowFilter(null); return; }
  const set = new Set(keys.split('\n'));
  const okKey = key => !set.has(key);
  const ok = row => okKey(themeRowKey(row));
  setRowFilter({
    chain: chain => (chain.atoms ? ok(chainThemeRow(chain)) : okKey(entryRowKey(displayOf(chain)))),
    entry: e => okKey(entryRowKey(displayOf(e))),
    tuple: chains => ok(tupleThemeRow({ chains })),
    lanes: entries => ok({ atoms: entries.map(e => ({ entry: displayOf(e) })) }),
  });
}
