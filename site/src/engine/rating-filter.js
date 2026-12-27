'use strict';

// ─── Rating filter ────────────────────────────────────────────────────────────
// Hides results by the stars the open list gives them. A view filter like score and
// length, but set apart from a run: ratings change far more often than the tools do.

import { chainThemeRow, tupleThemeRow, entryRowKey, themeRowKey } from './theme-rows.js';
import { displayOf } from './norm.js';
import { setRowFilter } from './range.js';

// `keys`: one a line, or empty for none. `keep`: show only those rows, instead of hiding them.
export function configureRatingFilter({ keys, keep }) {
  if (!keys && !keep) { setRowFilter(null); return; }
  const set = new Set(keys.split('\n'));
  const okKey = key => set.has(key) === keep;
  const ok = row => okKey(themeRowKey(row));
  setRowFilter({
    chain: chain => (chain.atoms ? ok(chainThemeRow(chain)) : okKey(entryRowKey(displayOf(chain)))),
    entry: e => okKey(entryRowKey(displayOf(e))),
    tuple: chains => ok(tupleThemeRow({ chains })),
    lanes: entries => ok({ atoms: entries.map(e => ({ entry: displayOf(e) })) }),
  });
}
