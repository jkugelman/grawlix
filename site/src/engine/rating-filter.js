'use strict';

// ─── Rating filter ────────────────────────────────────────────────────────────
// Leaves out the results the open theme hides. A view filter like score and
// length, but set apart from a run: ratings change far more often than the tools do.

import { chainThemeRow, tupleThemeRow, entryRowKey, themeRowKey } from './theme-rows.js';
import { displayOf } from './norm.js';
import { setRowFilter } from './range.js';

// `keys` as ratingFilter (data/themes.js) writes it.
export function configureRatingFilter({ keys, collection = false }) {
  if (!keys) { setRowFilter(null); return; }
  const only = keys[0] === '+';
  const set = new Set(keys.slice(1).split('\n'));
  const okKey = key => set.has(key) === only;
  const ok = row => okKey(themeRowKey(row));
  setRowFilter({
    collection,
    chain: chain => (chain.atoms ? ok(chainThemeRow(chain)) : okKey(entryRowKey(displayOf(chain)))),
    entry: e => okKey(entryRowKey(displayOf(e))),
    tuple: chains => ok(tupleThemeRow({ chains })),
    lanes: entries => ok({ atoms: entries.map(e => ({ entry: displayOf(e) })) }),
  });
}
