'use strict';

import { SAMPLE, searchOf } from '../core/constants.js';
import { toNorm } from '../engine/norm.js';
import { showToast } from '../ui/toasts.js';
import { AppView, normalizeRangeInput } from '../ui/app-view.js';
import { defaultSortFor, isValidSortAxis } from '../engine/sort.js';
import { withoutThemeSort } from '../engine/theme-sort.js';
import { EntryPanel, entryPanelRouteValue } from '../ui/entry-panel.js';
import { ToolStack } from '../ui/tool-stack.js';
import { encodeRow, decodeRows } from './url-codec.js';
import { openThemeFor, saveTabQuery, tabQuery, selectTheme, createTheme, collecting, setCollecting, ratingsReady } from '../data/themes.js';
import { RowSheet } from '../ui/row-sheet.js';
import { FloatField } from '../ui/float-field.js';
import { showNewStack } from '../ui/rendering.js';

// ─── Router ───────────────────────────────────────────────────────────────────
// Keeps the URL in sync with the tool stack via history.replaceState. URL shape:
//   bare URL    → no query state
//   ?<query>    → the pipeline encoded in the query string
// The bare-URL form is used when there's no query, so the most-shared case stays
// short.
//
// Query encoding: each pipeline row in order — its tool name carries the
// first param's value (`tool=value`), and each successive param is its own
// adjacent key (a bare key for a true checkbox, `key=value` for a non-empty
// text param, omitted at default). The permanent Search bar is the final
// row, and the length filter rides a reserved `length=` key. See docs/design.md
// § URL state. The score filter is intentionally *not* in the URL — it's per-user
// (scores aren't portable across wordlist setups) and lives in localStorage;
// length means the same thing on any setup, so it travels.
export const Router = (() => {
  // A deep-linked entry param, held from applyURL until openPendingEntry opens the
  // panel. buildQuery must read it so boot's navigate() doesn't strip the param off
  // the URL before the panel claims it.
  let pendingEntry = null;

  // `invert` is a row flag, not a param, so it needs its own clause here or an
  // inverted-but-empty bar elides to a bare URL and loses the mode on reload.
  function rowIsDefault(row) {
    return !row.invert && row.def.params.every(p => !row.params[p.key]);
  }

  function buildQuery({ withEntry = true } = {}) {
    // The full pipeline — user tools plus the permanent Search bar as its
    // last row. Each row serializes via encodeRow; empty values are kept
    // (`anagram=`) so an added-but-unfilled row survives reload. The lone
    // exception is the Search bar: its keys are elided when it's at default
    // state *and* not preceded by another Search row, so an untouched app
    // stays at a bare URL while an added Search tool still round-trips.
    const stack = ToolStack.getStack();
    const parts = [];
    const entry = withEntry && (entryPanelRouteValue() ?? pendingEntry);
    if (entry) parts.push('entry=' + encodeURIComponent(entry));   // leads, for shareable `?entry=BAGEL&…`
    // AppView.lengthRange, not activeLengthRange(): a tuple stack makes the filter
    // inert, but dropping it from the URL would erase the user's value the moment
    // they add a Umiaq row, instead of restoring it when they take it back off.
    if (AppView.lengthRange) parts.push('length=' + encodeURIComponent(AppView.lengthRange));
    stack.forEach((row, i) => {
      const isBar = i === stack.length - 1;
      if (isBar && rowIsDefault(row) && stack[i - 1]?.tool !== 'search') return;
      parts.push(...encodeRow(row));
    });
    const def = defaultSortFor(stack);
    const list = AppView.resultsSort;
    const isDefault = list.length === 1 && list[0].key === def.key && list[0].dir === def.dir;
    if (!isDefault) {
      const enc = list.map(s => s.dir === 'asc' ? s.key : `${s.key}:${s.dir}`).join(',');
      parts.push('sort=' + enc);
    }
    return parts.join('&');
  }

  function buildSearch() {
    return searchOf(withoutThemeSort(buildQuery()));
  }

  function navigate({ push = false } = {}) {
    saveTabQuery(buildQuery({ withEntry: false }));
    const target = location.pathname + buildSearch();
    // Replace preserves history.state: the entry panel tags its pushed entry there
    // (EntryPanel.open) to drive close-time history, and a stray replace while it's
    // open must not silently wipe that tag.
    if (push) history.pushState(null, '', target);
    else if (location.pathname + location.search !== target) history.replaceState(history.state, '', target);
  }

  // Old links carried one axis in `sort=` and its direction in a separate
  // `sort-dir=`; that legacy direction rides out as `legacyDir` so a pre-multi-sort
  // shared link still decodes to the same order instead of silently dropping it.
  function parseSortParam(sortRaw, legacyDir) {
    if (!sortRaw) return null;
    const list = [];
    for (const tok of sortRaw.split(',')) {
      const [key, dir] = tok.split(':');
      if (!isValidSortAxis(key)) continue;
      list.push({ key, dir: dir === 'desc' ? 'desc' : 'asc' });
    }
    if (!list.length) return null;
    if (legacyDir && !sortRaw.includes(':')) list[0].dir = legacyDir;
    return list;
  }

  // Applies URL state (tool stack, search, length filter) as a side effect. The
  // score filter is loaded from localStorage in init() and doesn't participate.
  function applyURL() {
    const params = new URLSearchParams(location.search);
    params.delete('sample');
    pendingEntry = params.get('entry') || null;
    AppView.restoreLengthRange(normalizeRangeInput(params.get('length') || '', 'length-range-input'));
    let sortRaw = null;
    let legacyDir = null;
    for (const [key, value] of params) {
      if (key === 'sort')          sortRaw = value;
      else if (key === 'sort-dir') { if (value === 'asc' || value === 'desc') legacyDir = value; }
    }
    const sortList = parseSortParam(sortRaw, legacyDir);
    const { rows, droppedUnknown } = decodeRows(params);
    // The decoded rows are the full pipeline; ToolStack keeps the trailing
    // Search row as the permanent bar (appending an empty one if absent).
    // Stack is set first so applyURLState can derive the current atom count
    // when picking the sort default (a stacked-output URL with no explicit
    // sort= should pick min-score, not the 1-atom default entry).
    ToolStack.setStack(rows);
    AppView.applyURLState({ sortList, legacyDir });
    if (droppedUnknown) {
      // Defer: showToast appends to the toast container which may not be in
      // the DOM yet during initial load.
      setTimeout(() => showToast("That link references a tool that's no longer available."), 0);
    }
  }

  // Safe to call before the worker's corpus is built: the panel renders from this
  // param alone, and each worker-fed block (edit seed, provenance, Related) holds
  // its un-ready reply and refills on the build.
  function openPendingEntry() {
    if (!pendingEntry) return;
    const display = pendingEntry;
    pendingEntry = null;
    EntryPanel.openFromRoute({ norm: toNorm(display), display });
  }

  // Before the first applyURL.
  function restoreTheme() {
    const params = new URLSearchParams(location.search), entry = params.get('entry');
    params.delete('entry');
    params.delete('sample');
    openThemeFor(SAMPLE ? '' : params.toString());
    const same = new URLSearchParams(withoutThemeSort(tabQuery())).toString() === params.toString();
    if (!same) return;
    const query = [entry && `entry=${encodeURIComponent(entry)}`, tabQuery()].filter(Boolean).join('&');
    history.replaceState(history.state, '', location.pathname + searchOf(query) + location.hash);
  }

  // Closing one saves what's typed, which belongs to the theme that's still open.
  const saveOpenFields = () => { RowSheet.close(); FloatField.close(); };
  function showRows() {
    if (collecting()) window.scrollTo(0, 0);
    showNewStack(ratingsReady());
  }
  function openTheme(id) { saveOpenFields(); if (selectTheme(id)) showRows(); }
  function newTheme(name) {
    saveOpenFields();
    if (!createTheme(name)) return;
    setCollecting(false);
    showRows();
  }
  function showCollection(on) {
    if (on === collecting()) return;
    saveOpenFields();
    setCollecting(on);
    showRows();
  }

  return { navigate, applyURL, openPendingEntry, restoreTheme, openTheme, newTheme, showCollection, showRows };
})();
