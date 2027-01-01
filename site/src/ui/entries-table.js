'use strict';

// ─── Entries table ─────────────────────────────────────────────────────────────
//
// The results table itself: the rows it shows and caches, selection, keyboard
// navigation, find, and streaming.
//
// The scroller *instance* plus createScroller/refreshMergedScroller live in the
// sibling rendering module (the cycle is define-only); this module exports the
// class. The router callback can't be imported (it lives in app/main), so it
// arrives via configureEntriesTable.

import { signal } from '../core/signals.js';
import { ROW_HEIGHT, VS_BUFFER, MERGED_ID, MERGED_NAME } from '../core/constants.js';
import { esc, pluralize } from '../core/util.js';
import { isMobile, hasShortcutMod } from '../core/platform.js';
import { displayOf, projectRangesToDisplay, toNorm } from '../engine/norm.js';
import { entriesAtNorms } from '../engine/edit-plan.js';
import { parseRanges } from '../engine/range.js';
import { renderHighlightedText } from '../engine/search.js';
import { FIND_MATCH_CAP } from '../engine/find.js';
import { rowLastEntry, distinctEntryRows, rowSetAtoms } from '../engine/executor.js';
import { chainThemeRow, entryThemeRow, themeRowKey, tupleThemeRow } from '../engine/theme-rows.js';
import { activeGroupColumns, activeGroupAnchorLabel, isMultiLaneTier } from '../engine/sort.js';
import { state, getEditsWordlist } from '../data/state.js';
import { mergedEntryCount, mergedWidthBound } from '../data/merge.js';
import { buildScoreCellHTML } from '../model/score-display.js';
import { showToast, showProgressToast } from './toasts.js';
import { announce } from './announce.js';
import { AppView, activeLengthRange, activeScoreRange } from './app-view.js';
import { ToolStack } from './tool-stack.js';
import { EntryPeek } from './entry-peek.js';
import { collectedCounts, collecting, leavesView, ratingFilter, ratingOf, rowOf, shownScope, themeOpen } from '../data/themes.js';
import { buildThemeCellsHTML, paintRate, clickRate, pickLevel, ratingStep, stepRows } from './rating.js';
import { RowSheet, usesSheet } from './row-sheet.js';
import { FloatField } from './float-field.js';
import { buildCellsHTML, editCell, refreshColumns } from './theme-columns.js';
import { VoteStrip } from './vote-strip.js';
import { SelectionBar } from './selection-bar.js';
import { getEntriesScroller, reprojectMergedScroller, setScope } from './rendering.js';
import {
  fetchWorkerRows, fetchWorkerAllRows, lastCompletedRunId, fetchWorkerEditSeeds, askOnceCommitted,
  sendViewport, findInResult, locateInResult,
} from './pipeline-worker.js';
import { BaseVirtualScroller } from './virtual-scroller.js';
import { GroupMorePopover } from './group-more-popover.js';
import { EntryPanel, seedFromWinnerRow, editBaselineFor } from './entry-panel.js';
import { scoreQuickPickable, ScorePicker, optionForDigit, buildScoreOptions } from './score-picker.js';
import { SortMenu, rebuildEntryHeaders, applyToolColumnLayout, toolCellHTML } from './entries-header.js';
import {
  sortableHeaderPx, measureMonoChPx, measureAtomGlyphPx, badgeWidthPx, sourceColMaxPx,
  sourceMatrixSlots, buildGroupChainHTML, buildSourcesMatrixHTML, estimateChainWidth,
  buildGroupAnchorHTML, measureTextWidth, headerLabelPx,
} from './entry-row.js';

export let _navigate              = () => {};

// One batch at a time: each starts from the scores the one before it wrote.
let batchTurn = Promise.resolve();
function runBatch(message, work) {
  const clearProgress = showProgressToast(message);
  batchTurn = batchTurn.then(work)
    .catch(err => console.error('batch edit failed', err))
    .finally(clearProgress);
}

let countTimer = null;

// Counts each time the worker-shipped re-bind answer is consumed, so the rebind
// A/B oracle can prove it isn't silently no-oping.
let rebindAnswersConsumed = 0;
export function rebindAnswersConsumedDebug() { return rebindAnswersConsumed; }
export function resetRebindAnswersConsumedForTest() { rebindAnswersConsumed = 0; }

let _groupWindowUnderfill = 0;
export function groupWindowUnderfillDebug() { return _groupWindowUnderfill; }
export function resetGroupWindowUnderfillForTest() { _groupWindowUnderfill = 0; }

export function windowedFlatDebug() {
  const s = getEntriesScroller();
  if (!s) return { error: 'no entries scroller mounted' };
  return {
    isFlatTier: s._flat,
    scoreFilterActive: !!(s.scoreRange && parseRanges(s.scoreRange)),
    sortTier: s.sortTier,
    winCacheSize: s._cache.size,
    richRowsConsumed: s._richRowsConsumed,
  };
}

export function workerGroupsDebug() {
  const s = getEntriesScroller();
  if (!s || s.sortTier !== 'group') return null;
  return s._view.rows.map(g => ({
    key: g.key,
    count: g._count,
    residentChains: g.chains.map(c => c.atoms.map(a => a.wlEntry.norm)),
  }));
}

export function workerGroupListDebug() {
  const s = getEntriesScroller();
  if (!s || s.sortTier !== 'group') return null;
  return {
    groupCount: s._view.total,
    residentKeys: s._view.rows.map(g => g.key),
  };
}

export function workerSummariesDebug() {
  const s = getEntriesScroller();
  if (!s) return { error: 'no entries scroller mounted' };
  const { stats, histogramCounts } = s._view;
  return {
    hasWorkerStats: stats != null,
    hasWorkerHistogramCounts: histogramCounts != null,
    workerStats: stats,
    workerHistogramCounts: histogramCounts && [...histogramCounts],
  };
}

export function existsInScopeDebug() {
  const s = getEntriesScroller();
  if (!s) return { error: 'no entries scroller mounted' };
  return { existsInScope: s._view.existsInScope };
}

export function configureEntriesTable({ navigate }) {
  if (navigate)              _navigate = navigate;
}

export function streamToScroller(view) {
  getEntriesScroller()?.appendStreamBatch(view);
}

export function reprojectToScroller(view) {
  getEntriesScroller()?.ingestReproject(view);
}

const ENTRY_SLOT_CAP = 28;

// ─── Results table ────────────────────────────────────────────────────────────

// What the table shows of a run, as the worker's encodeView ships it. `rows` is only the
// shipped window; `total` counts them all.
const EMPTY_VIEW = {
  tier: null,             // 'flat' | 'transform' | 'group'; tuples are 'group'
  rows: [],
  total: 0,
  chainCount: 0,          // 'group' only: the entries across every group
  repeats: null,          // rows that repeat an entry; null when no tool shows one twice
  capped: false,
  widthHints: null,
  stats: null,
  histogramCounts: null,
  existsInScope: null,
  rebindQuery: null,
  rebindEntry: null,
  rebindExists: null,
};

const EMPTY_REVEAL_DELAY_MS = 450;

const STREAM_SORT_TIER = { flat: 'single', transform: 'multi', group: 'tuple' };

// Rows kept beyond the viewport on each side. Under VS_BUFFER, eviction discards rows the
// next scroll is about to need, a re-fetch thrash that shows only as scroll jank.
const WINDOW_CACHE_KEEP = VS_BUFFER * 6;

class WindowCache {
  runId = null;
  _rows = new Map();
  _seq = 0;
  _outstanding = 0;

  get size() { return this._rows.size; }
  has(i) { return this._rows.has(i); }
  get(i) { return this._rows.get(i) ?? null; }
  values() { return this._rows.values(); }
  entries() { return this._rows.entries(); }

  put(start, rows) {
    rows.forEach((row, k) => this._rows.set(start + k, row));
  }

  reset(runId, start = 0, rows = []) {
    this.runId = runId;
    this._rows.clear();
    this.put(start, rows);
  }

  // The keep-window strictly contains [start, end): the render reads those rows, so one
  // evicted there blanks silently.
  evict(start, end) {
    if (this.size <= (end - start) + WINDOW_CACHE_KEEP * 3) return;
    for (const i of this._rows.keys()) {
      if (i < start - WINDOW_CACHE_KEEP || i >= end + WINDOW_CACHE_KEEP) this._rows.delete(i);
    }
  }

  // Null when a newer fetch, or dropFetches, superseded this one.
  async fetch(runId, lo, hi) {
    const seq = ++this._seq;
    this._outstanding++;
    const reply = await fetchWorkerRows(runId, lo, hi);
    this._outstanding--;
    return seq === this._seq ? reply : null;
  }

  dropFetches() { this._seq++; }

  idle(timeout = 5000) {
    if (this._outstanding === 0) return Promise.resolve();
    return new Promise(resolve => {
      const deadline = performance.now() + timeout;
      const tick = () => {
        if (this._outstanding === 0 || performance.now() >= deadline) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
}

const LONG_PRESS_MS = 450;
const MOST_ROWS_SHOWN = 1000;
const CHAIN_GAP = 18;   // .group-chains in app.css

// ─── What a row can fill a column with ────────────────────────────────────────

const madeFrom = ({ atoms }) => (atoms.some(a => a.glyph) ? displayOf(atoms.at(-1).wlEntry) : '');

function matchedIn({ atoms }) {
  const end = atoms.findIndex(a => a.glyph), { wlEntry } = atoms[0];
  const found = atoms.slice(0, end < 0 ? atoms.length : end).flatMap(a => a.highlights ?? [])
    .map(r => toNorm((r.coord === 'display' ? displayOf(wlEntry) : wlEntry.norm).slice(r.start, r.end)));
  return [...new Set(found.filter(Boolean))].join(', ');
}

// How many tools made the grouped results on screen, or 0 if they aren't grouped. Undefined
// while they're still the last theme's: 0 there would say the new theme's can be rated.
export const groupingTools$ = signal(undefined);

// The theme bar covers the bottom of the window.
const viewBottom = () => (themeOpen() ? document.getElementById('theme-bar').getBoundingClientRect().top : window.innerHeight);

export class EntriesScroller extends BaseVirtualScroller {
  constructor(host) {
    super(host, 'entries-table-rows');
    // `atomCount` is the (static, catalog-derived) atom count every row in the pipeline
    // shares — the row's height in lines. `sortTier` picks the sort axes.
    this.atomCount = 1;
    this.sortTier = 'single';
    this._view = EMPTY_VIEW;
    this._cache = new WindowCache();
    this._richRowsConsumed = 0;
    // The ResizeObserver renders the empty scroller before the first updateEntries,
    // so the footer needs to tell pending from empty — false until a run lands.
    this._resolved = false;
    this.scoreRange = AppView.scoreRange;
    this.lengthRange = activeLengthRange();
    this._onSave = null;
    this._onDeleteRow = null;
    this._onBatchRescore = null;
    this._onBatchDelete = null;
    this._sentViewport = null;
    this.onFilterChange = null;

    this._find = null;
    this._findBar = null;
    this._findInput = null;
    this._findSeq = 0;
    this._findDebounce = null;
    this._installFindKey();

    this._pendingReveal = null;
    this._revealToken = 0;

    // Selection is keyed on an atom's (norm, display) identity, never a row index:
    // the flat scroller windows, so an index silently names a different entry after
    // a scroll or re-ingest. The cursor also carries a cached index (for nav/scroll/
    // aria), re-derived from its identity on a result change. Flat tier only.
    this._selection = new Map();   // idKey -> { norm, display }
    this._cursor = null;           // { norm, display } | null
    this._cursorIndex = -1;
    this._openIndex = -1;   // the row showing its phrases
    this._anchor = null;           // range-select base identity
    this._anchorIndex = -1;
    this._navToken = 0;            // supersedes a stale async cursor move
    this._dragAnchorIndex = -1;
    this._dragLastIndex = -1;
    this._suppressClick = false;
    // Don't "simplify" _render back to clear-and-rebuild: wiping the sizer each frame
    // swaps a row's node out between a click's mousedown and mouseup mid-stream, so the
    // click fires on the sizer and silently resolves to nothing.
    this._mounted = new Map();

    // The in-flight run a mid-stream fetch must name — lastCompletedRunId() only
    // advances at completion, so a fetch keyed off it would target the prior run
    // and serve wrong rows. Null when not streaming; the terminal result clears it.
    this._streamRunId = null;
    this._streamPending = false;
    this.ratingsHeld = false;
    // The current sorted-snapshot version; a fetched window whose version no
    // longer matches names a snapshot the order has moved past, so it's dropped
    // rather than painted into the live (newer) snapshot — see _fetchWindow.
    this._streamVersion = null;
    this._streamStatsRaf = 0;

    // Here, not on a run path: the header shows from mount, and any run path
    // that skips the seed ellipsizes "Length" until its result lands.
    this._seedFlatHeaderFloors();

    this.sizer.tabIndex = -1;
    this.sizer.setAttribute('role', 'listbox');
    this.sizer.setAttribute('aria-multiselectable', 'true');
    this.sizer.setAttribute('aria-label', 'Entries');
    this.sizer.addEventListener('keydown', e => this._onListboxKeydown(e));

    this.sizer.addEventListener('mousedown', e => this._onRowMouseDown(e));
    this._installLongPress();

    this.sizer.addEventListener('pointerover', e => {
      const btn = e.pointerType === 'mouse' && !e.buttons && !this.ratingsHeld && e.target.closest('.rate-thumb');
      if (btn && FloatField.isOpen()) VoteStrip.rest(btn);
      else if (btn) VoteStrip.hover(btn, () => this._ratedRow(btn));
    });

    // iPhone Safari calls the click from a tap a mouse's, so go by the press before it.
    let byMouse = false;
    this.sizer.addEventListener('pointerdown', e => { byMouse = e.pointerType === 'mouse'; }, true);
    // With a mouse only what's written counts, so the rest of the cell selects the row.
    const markCell = e => {
      const cell = themeOpen() && e.target.closest('.theme-cell');
      const counts = !byMouse || e.target.closest('.cell-text, .mark-add') || (this._selection.size > 1 && e.target.closest('.selected'));
      return counts ? cell : null;
    };

    this.sizer.addEventListener('click', e => {
      // A click that ends a drag-select must not fall through and re-select one row.
      if (this._suppressClick) { this._suppressClick = false; return; }
      const rateBtn = e.target.closest('.rate button');
      if (rateBtn) {
        const row = this._ratedRow(rateBtn);
        if (row) clickRate(rateBtn, row, { detail: e.detail, byMouse });
        return;
      }
      if (this._isTouchSelecting() && e.target.closest('.entry-row')) {
        this._toggleSelectionAt(parseInt(e.target.closest('.entry-row').dataset.idx, 10));
        return;
      }
      // The first click brought this up under the mouse, so the browser sends no dblclick.
      if (this._selectable && byMouse && e.detail === 2 && e.target.closest('.mark-add')) { this._openCursorPanel(); return; }
      const cell = markCell(e);
      if (cell && !(this._selectable && (e.shiftKey || e.ctrlKey || e.metaKey))) {
        const row = !this.ratingsHeld && this._ratedRow(cell);
        if (!row) return;
        const rowEl = cell.closest('.entry-row, .group-row');
        const several = this._selectable && this._selection.size > 1 && rowEl.matches('.selected');
        if (this._selectable && byMouse && !several) this._selectSingleAt(parseInt(rowEl.dataset.idx, 10));
        if (usesSheet()) RowSheet.open(row);
        else editCell(several ? this._targets() : [row], row, rowEl, cell.dataset.col);
        return;
      }
      const moreBtn = e.target.closest('.group-more');
      if (moreBtn) {
        const gr = moreBtn.closest('.group-row');
        const g = this._groupAt(gr.dataset.idx);
        if (g) GroupMorePopover.toggle(g, moreBtn, this);
        return;
      }
      if (this._selectable) {
        const rowEl = e.target.closest('.entry-row');
        if (rowEl && !rowEl.classList.contains('skeleton')) {
          const idx = parseInt(rowEl.dataset.idx, 10);
          const focus = () => this.sizer.focus({ preventScroll: true });
          if (e.shiftKey)             { focus(); this._extendSelectionByClick(idx); return; }
          if (e.ctrlKey || e.metaKey) { focus(); this._toggleSelectionAt(idx);      return; }
          const onEntry = e.target.closest('.atom-entry');
          if (!this._flat && onEntry) { if (!isMobile()) { focus(); this._selectSingleAt(idx); } }
          else if (!e.target.closest('.atom-score')) {
            // Touch can't double-click, drag, or reach multi-select (it's keyboard-fed),
            // so a lone tap opens the panel rather than selecting a row it can't act on.
            // View-first — don't pop the keyboard until a field is tapped.
            if (isMobile()) {
              const wlEntry = this._cache.get(idx)?.atoms?.[0]?.wlEntry;
              if (wlEntry) EntryPanel.open(wlEntry, rowEl, this, null);
              return;
            }
            // Selecting as well as opening keeps the table selection and the panel in sync.
            if (onEntry) {
              focus(); this._selectSingleAt(idx); this._openCursorPanel(); return;
            }
            focus(); this._selectSingleAt(idx); return;
          }
        }
      }
      const resolved = this._resolveAtomTarget(e.target);
      if (!resolved) return;
      const { row, wlEntry, field, anchor } = resolved;
      if (field === 'score' && scoreQuickPickable()) {
        ScorePicker.open(wlEntry, row, this, anchor);
        return;
      }
      EntryPanel.open(wlEntry, row, this, field === 'entry' ? null : field);
    });

    // The single clicks preceding a double-click already selected + cursored the row,
    // so this just opens on it. The score badge keeps its quick-pick, so it's exempt.
    this.sizer.addEventListener('dblclick', e => {
      if (!this._selectable) return;
      if (markCell(e) || e.target.closest('.atom-score, .group-more, .rate')) return;
      const rowEl = e.target.closest('.entry-row');
      if (!rowEl || rowEl.classList.contains('skeleton')) return;
      // WebKit's default double-click word-select lands on the just-focused panel
      // input, so it opens with the entry text selected instead of a caret.
      e.preventDefault();
      const idx = parseInt(rowEl.dataset.idx, 10);
      this._cursorIndex = idx;
      this._cursor = this._rowIdentity(idx);
      this._openCursorPanel(this._flat ? 0 : parseInt(e.target.closest('.atom')?.dataset.atom ?? 0, 10));
    });
  }

  _ratedRow(node) {
    const cached = this._groupAt(node.closest('.entry-row, .group-row')?.dataset.idx);
    if (!cached) return null;
    return cached.atoms ? chainThemeRow(cached) : tupleThemeRow(cached);
  }

  entryCellsOf(keys) {
    return [...this._mounted.values()].flatMap(({ node }) => {
      const row = node.querySelector('.rate') && this._ratedRow(node);
      return row && keys.has(themeRowKey(row)) ? [{ cell: node.querySelector('.atom-entry'), row }] : [];
    });
  }

  _paintRatings(rowEl) {
    const el = rowEl.querySelector('.rate'), row = el && this._ratedRow(el);
    if (!row) return;
    const kept = rowOf(row);
    paintRate(el, row);
    rowEl.classList.toggle('rated-down', ratingOf(row) < 0);
    const cells = rowEl.querySelector('.cols-in'), html = buildCellsHTML(kept);
    if (cells._drawn !== html) cells.innerHTML = cells._drawn = html;
  }

  previewCells(id, text) {
    for (const cells of this.sizer.querySelectorAll('.entry-row.selected .cols-in')) {
      cells.querySelector(`[data-col="${CSS.escape(id)}"]`).innerHTML = `<i class="cell-preview">${esc(text)}</i>`;
      cells._drawn = null;
    }
  }

  refreshRatings() {
    refreshColumns();
    if (this._hasThemeCells !== themeOpen()) {
      if (this._mounted.size) { this._render(); return; }
    }
    for (const { node } of this._mounted.values()) this._paintRatings(node);
  }

  // The worker holds the whole selection; only its rows near the viewport are cached here.
  // A flat row is one entry, so its identity is all a rating needs.
  _targets() {
    const ids = this._selection.size ? this._selectedEntries() : [this._cursor ?? this._rowIdentity(this._cursorIndex)].filter(Boolean);
    return ids.map(id => entryThemeRow(displayOf(id)));
  }

  selectedPicks() { return this._selectable ? [...this._selection.values()] : []; }

  selectionCount() { return this._selectable ? this._selection.size : 0; }
  clearSelection() { this._clearSelection(); }

  // Drawn on every scroll, so a huge selection doesn't get its shared rating looked up.
  selectedRowsToShow() { return this._selection.size > MOST_ROWS_SHOWN ? [] : this._targets(); }
  selectedRects() { return [...this.sizer.querySelectorAll('.entry-row.selected')].map(row => row.getBoundingClientRect()); }

  // Another theme is open, but these are still the last one's rows, and rating or tagging
  // one would silently save it to the wrong theme.
  holdRatings() {
    this.ratingsHeld = true;
    groupingTools$.set(undefined);
    this._panel()?.classList.add('ratings-held');
    this.resetSelectionForViewChange();
  }

  _releaseRatings() {
    if (!this.ratingsHeld) return;
    this.ratingsHeld = false;
    this._panel()?.classList.remove('ratings-held');
    this._resetSelectionState();
    GroupMorePopover.close();
  }

  takesRowKeys() { return this._selectable && !this.ratingsHeld; }

  // The cursor keeps its place and lets go of its row, so it lands on the next one.
  _letGoOfRows() {
    this._selection.clear();
    this._cursor = this._anchor = null;
    SelectionBar.refresh();
  }

  rateSelection(level) {
    if (this.ratingsHeld) return;
    const rows = this._targets(), leaves = rows.some(row => leavesView(row, level));
    pickLevel(rows, level);
    if (leaves) this._letGoOfRows();
  }

  // With nothing selected, the cursor's row only counts while the table has the focus and shows it.
  stepSelection(by) {
    if (!this.takesRowKeys() || !(this._selection.size || this.sizer.contains(document.activeElement))) return;
    const rows = this._targets();
    if (rows.length && stepRows(rows, by)) this._letGoOfRows();
  }

  cellSelection() {
    const rows = this._targets();
    if (this.ratingsHeld || !rows.length) return;
    if (usesSheet()) { if (rows.length === 1) RowSheet.open(rows[0], { toField: true }); return; }
    const onScreen = () => {
      const at = this._mounted.get(this._cursorIndex)?.node;
      return at?.matches(this._selection.size ? '.selected' : '*') ? at : this.sizer.querySelector('.entry-row.selected');
    };
    if (!onScreen()) { this._scrollCursorIntoView(); this._render(); }
    const rowEl = onScreen(), row = rowEl && this._ratedRow(rowEl);
    if (row) editCell(rows, row, rowEl);
  }

  // Press and hold starts selecting on a phone, where a tap opens the entry. After that a
  // tap adds or drops a row, until none are left.
  _installLongPress() {
    let timer = 0, from = null;
    const stop = () => clearTimeout(timer);
    this.sizer.addEventListener('pointerdown', e => {
      stop();
      const rowEl = e.target.closest('.entry-row');
      if (e.pointerType !== 'touch' || !this._selectable || !themeOpen() || !rowEl || e.target.closest('.rate')) return;
      this._suppressClick = false;
      from = [e.clientX, e.clientY];
      timer = setTimeout(() => {
        this._suppressClick = true;   // the finger's still down, and lifting it clicks
        navigator.vibrate?.(15);
        this._toggleSelectionAt(parseInt(rowEl.dataset.idx, 10));
      }, LONG_PRESS_MS);
    });
    this.sizer.addEventListener('pointermove', e => {
      if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) stop();
    });
    for (const type of ['pointerup', 'pointercancel']) this.sizer.addEventListener(type, stop);
    this.sizer.addEventListener('contextmenu', e => { if (this._suppressClick || this._isTouchSelecting()) e.preventDefault(); });
  }

  _isTouchSelecting() { return isMobile() && this._selectable && this._selection.size > 0 && themeOpen(); }

  _resolveAtomTarget(node) {
    const target = node.closest?.('.atom-entry, .atom-score');
    if (!target) return null;
    let row, wlEntry;
    const groupRow = target.closest('.group-row');
    if (groupRow) {
      const atomEl = target.closest('.atom');
      if (!atomEl) return null;
      row = groupRow;
      const g = this._groupAt(groupRow.dataset.idx);
      if (atomEl.dataset.atomRole === 'anchor') {
        wlEntry = g?.anchor || null;
      } else {
        const chainEl = target.closest('.group-chain');
        if (!chainEl) return null;
        wlEntry = g?.chains[parseInt(chainEl.dataset.chain, 10)]
                  ?.atoms[parseInt(atomEl.dataset.atom, 10)]?.wlEntry;
      }
    } else {
      row = target.closest('.entry-row');
      const atomEl = target.closest('.atom');
      if (!row || !atomEl) return null;
      wlEntry = this._flat
        ? row._wlEntry
        : this._cache.get(parseInt(row.dataset.idx, 10))?.atoms[parseInt(atomEl.dataset.atom, 10)]?.wlEntry;
    }
    if (!wlEntry) return null;
    const field = target.classList.contains('atom-score') ? 'score' : 'entry';
    return { row, wlEntry, field, anchor: target };
  }

  // ─── Selection & keyboard navigation (flat tier) ──────────────────────────

  // A row, not an entry: an entry shown once per marking (executor.js) selects row by
  // row. Edits are per entry, so they go through _selectedEntries.
  _idKey(id) { return this._entryKey(id) + (id.marking ? '\x00' + id.marking : '') + (id.made ? '\x00>' + id.made : ''); }
  _entryKey(id) { return id.norm + '\x00' + (id.display ?? ''); }

  _selectedEntries() {
    return [...new Map([...this._selection.values()].map(id => [this._entryKey(id), id])).values()];
  }

  _rowIdentity(idx) {
    const row = this._cache.get(idx);
    return row && this._identityOf(row);
  }

  _identityOf(row) {
    const { norm, display } = row.atoms[0].wlEntry;
    return { norm, display: display ?? null, marking: row.marking ?? 0, ...(themeOpen() && { made: madeFrom(row), matched: matchedIn(row) }) };
  }

  // A transform chain row holds several atoms and the panel can open on any of
  // them, so the walk matches every atom (not just atoms[0]) and returns the
  // column, letting a step stay in it. Flat rows have one atom, so atom is 0.
  // An id without a marking (the panel's) names an entry and matches its first row.
  _locateIdentity(id) {
    const key = this._entryKey(id);
    for (const [i, decoded] of this._cache.entries()) {
      const atoms = decoded.atoms;
      const first = this._flat ? !decoded.before : !decoded.marking;
      if (!atoms || !(id.marking == null ? first : (decoded.marking ?? 0) === id.marking)) continue;
      if (id.made && madeFrom(decoded) !== id.made) continue;
      for (let atom = 0; atom < atoms.length; atom++) {
        const wl = atoms[atom].wlEntry;
        if (wl && this._entryKey(wl) === key) return { row: i, atom };
      }
    }
    return { row: -1, atom: 0 };
  }

  _indexOfIdentity(id) { return this._locateIdentity(id).row; }

  _setSelection(ids) {
    this._selection.clear();
    for (const id of ids) if (id) this._selection.set(this._idKey(id), id);
  }

  // A rename swaps an atom's (norm, display), which would drop the entry from the
  // identity-keyed selection. Carry it over — old→next in the set and on the cursor/
  // anchor — so a selected entry stays selected as it re-sorts to its new spot.
  renameInSelection(oldId, nextId) {
    const oldKey = this._entryKey(oldId);
    const renamed = id => (id && this._entryKey(id) === oldKey
      ? { ...id, norm: nextId.norm, display: nextId.display ?? null } : id);
    this._setSelection([...this._selection.values()].map(renamed));
    this._cursor = renamed(this._cursor);
    this._anchor = renamed(this._anchor);
  }

  _selectSingleAt(idx) {
    const id = this._rowIdentity(idx);
    this._cursorIndex = idx; this._cursor = id;
    this._anchorIndex = idx; this._anchor = id;
    this._setSelection(id ? [id] : []);
    this._render();
    if (idx === this._openIndex) this._scrollCursorIntoView();
  }

  _toggleSelectionAt(idx) {
    const id = this._rowIdentity(idx);
    if (id) {
      const key = this._idKey(id);
      if (this._selection.has(key)) this._selection.delete(key);
      else this._selection.set(key, id);
    }
    this._cursorIndex = idx; this._cursor = id;
    this._anchorIndex = idx; this._anchor = id;
    this._render();
  }

  async _extendSelectionByClick(idx) {
    const base = this._anchorIndex < 0 ? idx : this._anchorIndex;
    this._cursorIndex = idx; this._cursor = this._rowIdentity(idx);
    await this._selectRange(base, idx);
    this._render();
  }

  async _selectAllRows() {
    const n = this._renderRowCount();
    if (n === 0) return;
    const reply = await fetchWorkerAllRows(this._currentStreamRunId());
    if (!reply) return;
    this._setSelection(reply.rows.map(r => this._identityOf(r)));
    this._render();
  }

  _onRowMouseDown(e) {
    if (!this._selectable || e.button !== 0) return;
    if (e.target.closest('.group-more, .rate')) return;
    const rowEl = e.target.closest('.entry-row');
    if (!rowEl || rowEl.classList.contains('skeleton')) return;
    // Kill the native text selection a drag would start — WebKit ignores the rows'
    // user-select:none for a drag, so preventDefault is the portable stop. The click
    // still fires (edit/select), and focus is set explicitly, so nothing is lost.
    e.preventDefault();
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;   // modifier gestures live on click
    this._dragAnchorIndex = parseInt(rowEl.dataset.idx, 10);
    this._dragLastIndex = -1;
    const onMove = ev => this._onRowDragMove(ev);
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (this._dragLastIndex >= 0) this._suppressClick = true;
      this._dragAnchorIndex = -1;
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  _onRowDragMove(e) {
    if (this._dragAnchorIndex < 0) return;
    const idx = this._rowIndexAtPoint(e.clientY);
    if (idx == null || idx === this._dragLastIndex) return;
    if (this._dragLastIndex < 0 && idx === this._dragAnchorIndex) return;   // not yet a drag
    this._dragLastIndex = idx;
    this.sizer.focus({ preventScroll: true });
    this._cursorIndex = idx; this._cursor = this._rowIdentity(idx);
    this._anchorIndex = this._dragAnchorIndex; this._anchor = this._rowIdentity(this._dragAnchorIndex);
    this._selectRange(this._dragAnchorIndex, idx).then(() => this._render());
  }

  _rowIndexAtPoint(clientY) {
    const n = this._renderRowCount();
    if (n === 0) return null;
    const y = clientY - this.host.getBoundingClientRect().top;
    const past = this._openIndex >= 0 && y >= this._rowTop(this._openIndex) + this._rowStride();
    const idx = past
      ? Math.max(this._openIndex, Math.floor((y - ROW_HEIGHT) / this._rowStride()))
      : Math.floor(y / this._rowStride());
    return Math.max(0, Math.min(n - 1, idx));
  }

  _clearSelection() {
    if (this._selection.size === 0) return false;
    this._selection.clear();
    this._render();
    return true;
  }

  _resetSelectionState() {
    this._selection.clear();
    this._cursor = null; this._cursorIndex = -1;
    this._anchor = null; this._anchorIndex = -1;
  }

  // A search, tool, score-range, or wordlist-config edit changes which entries the
  // result holds, so the selection is dropped — a row now out of sight must not stay a
  // live Alt+digit/Delete target. A sort (reorder-only) or edit refresh keeps it instead.
  resetSelectionForViewChange() {
    if (this._selection.size === 0 && !this._cursor && !this._anchor) return;
    this._resetSelectionState();
    this._render();
  }

  // Membership is identity-keyed, so it survives a re-ingest untouched; only the
  // cursor/anchor *indices* are re-derived here.
  _reconcileSelectionCursor() {
    if (!this._selectable) { this._resetSelectionState(); return false; }
    const n = this._renderRowCount();
    if (n === 0) { this._resetSelectionState(); return false; }
    const before = this._cursorIndex;
    if (this._cursor) {
      const idx = this._indexOfIdentity(this._cursor);
      this._cursorIndex = idx >= 0 ? idx : Math.min(Math.max(0, this._cursorIndex), n - 1);
    } else if (this._cursorIndex >= 0) {
      this._selectSingleAt(Math.min(this._cursorIndex, n - 1));
      return true;
    }
    if (this._anchor) {
      const idx = this._indexOfIdentity(this._anchor);
      this._anchorIndex = idx >= 0 ? idx : Math.min(Math.max(0, this._anchorIndex), n - 1);
    }
    return this._cursorIndex !== before;
  }

  // Only the window just shipped: the cache also holds older windows, whose copy of
  // the row is at its old place.
  _followSelection(start, count) {
    const indexOf = id => {
      const key = id && this._idKey(id);
      for (let i = start; key && i < start + count; i++) if (this._idKey(this._rowIdentity(i)) === key) return i;
      return -1;
    };
    const cursor = indexOf(this._cursor), anchor = indexOf(this._anchor);
    if (cursor >= 0) this._cursorIndex = cursor;
    if (anchor >= 0) this._anchorIndex = anchor;
  }

  rescoreSelectionByDigit(digit) {
    if (!this._flat || !scoreQuickPickable() || this._selection.size === 0) return false;
    const opt = optionForDigit(buildScoreOptions(), digit);
    if (!opt) return false;
    this._batchRescoreSelection(opt.score);
    return true;
  }

  // The worker resolves every target — even a visible, cached one — rather than
  // reading the cached row: a second seed path would silently drift from the single-
  // rescore one, writing subtly wrong scores/comments only for batches.
  _batchRescoreSelection(score) {
    const ids = this._selectedEntries();
    if (ids.length) runBatch(`Rescoring ${pluralize(ids.length, 'entry', 'entries')}…`, () => this._batchRescore(ids, score));
  }

  async _batchRescore(ids, score) {
    const edits = getEditsWordlist();
    const winners = await askOnceCommitted(() => fetchWorkerEditSeeds(ids));
    if (!winners) { showToast('Couldn’t save those edits. Reload and try again.'); return; }
    const mine = entriesAtNorms(edits?.rawEntries ?? [], ids.map(id => id.norm));
    const targets = [];
    winners.forEach((winner, i) => {
      if (!winner) return;
      const src = state.sources.find(s => s.dbKey === winner.sourceId) || null;
      const seed = seedFromWinnerRow(
        { norm: ids[i].norm, display: ids[i].display ?? null, score: winner.score, comment: winner.comment, wordlist: src },
        edits != null && src === edits, mine.get(ids[i].norm));
      if (seed.score === score) return;
      targets.push({ clicked: editBaselineFor(seed, mine.get(seed.norm)), raw: seed.entry, comment: seed.comment });
    });
    if (targets.length) await this._onBatchRescore?.(targets, score);
  }

  _deleteAllowed() {
    const edits = getEditsWordlist();
    return this._flat && edits != null && shownScope() === edits && this._selection.size > 0;
  }

  _deleteSelection() {
    const targets = this._selectedEntries().map(id => ({ norm: id.norm, display: id.display ?? id.norm }));
    if (!targets.length) return;
    this._selection.clear();
    this._render();
    runBatch(`Deleting ${pluralize(targets.length, 'entry', 'entries')}…`, () => this._onBatchDelete?.(targets));
  }

  // Focus the entry field as a caret (no selection, so typing appends).
  _openCursorPanel(atom = 0) {
    if (this._cursorIndex < 0) return;
    const wlEntry = this._cache.get(this._cursorIndex)?.atoms?.[atom]?.wlEntry;
    if (!wlEntry) return;
    const rowEl = this._mounted.get(this._cursorIndex)?.node ?? null;
    // ≥2, not ≥1: a lone selected row walks the table rather than dead-ending as a
    // one-member walk with nothing to step to.
    const picked = this._selectedEntries();
    if (picked.length >= 2) EntryPanel.openSelectionWalk(picked, wlEntry, rowEl, this);
    else EntryPanel.open(wlEntry, rowEl, this, 'entry', 'edit', false);
  }

  // The panel suppresses the scroller's own key nav while modal, so the walk must
  // drive the cursor from here rather than through _onListboxKeydown. Anchor on the
  // panel's active identity, not _cursorIndex: not every open sets the cursor (a touch
  // tap and a Related-entry click don't) — and the transform tier never does, so its
  // walk relies entirely on locating the active atom here.
  // The cursor wins when it already sits on that entry: locating finds only its first
  // row, so a step off a later one would land back where it started.
  _walkBase(fromId) {
    const atom = fromId ? (this._cache.get(this._cursorIndex)?.atoms ?? [])
      .findIndex(a => this._entryKey(a.wlEntry) === this._entryKey(fromId)) : -1;
    if (atom >= 0) return { row: this._cursorIndex, atom };
    const loc = fromId ? this._locateIdentity(fromId) : { row: -1, atom: 0 };
    return loc.row >= 0 ? loc : { row: this._cursorIndex, atom: loc.atom };
  }

  // The panel walks entries, so a step leaves from the near edge of the entry's rows.
  _walkEdge(row, delta) {
    const { before = 0, after = 0 } = this._cache.get(row) ?? {};
    return row + (delta > 0 ? after : -before);
  }

  async stepPanelCursor(delta, fromId) {
    const n = this._renderRowCount();
    const { row: base, atom } = this._walkBase(fromId);
    if (n === 0 || base < 0) return null;
    const target = this._walkEdge(base, delta) + delta;
    if (target < 0 || target >= n) return null;
    // Flat 'replace' tracks the walked row in the table selection (a visible anchor,
    // and Esc-then-Enter reopens it); the transform tier has no selection, so 'move'
    // just cursors + scrolls the row into view.
    await this._moveCursor(target, this._selectable ? 'replace' : 'move');
    const atoms = this._cache.get(this._cursorIndex)?.atoms;
    return atoms?.[Math.min(atom, atoms.length - 1)]?.wlEntry ?? null;
  }

  // Cursor-only ('move', not 'replace'): a multi-select walk moves the cursor to the
  // current member but leaves the picked set selected — 'replace' would collapse the
  // selection to the current row as you step. Best-effort if the member is off-window.
  async setPanelCursor(id) {
    const idx = this._indexOfIdentity(id);
    if (idx >= 0) await this._moveCursor(idx, 'move');
  }

  panelWalkEdges(fromId) {
    const n = this._renderRowCount();
    const base = this._walkBase(fromId).row;
    return { atFirst: this._walkEdge(base, -1) <= 0, atLast: this._walkEdge(base, 1) >= n - 1 };
  }

  // The walk steps the cursor, then the panel adopts the new active identity; re-
  // render so the .active row highlight (keyed off that identity) follows. In the
  // transform tier that highlight is the only anchor — no selection — so without
  // this the walked row scrolls in unhighlighted.
  repaintActiveRow() { this._render(); }

  _stickyOffsetPx() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pinned-h')) || 0;
  }

  _pageRows() {
    return Math.max(1, Math.floor((viewBottom() - this._stickyOffsetPx()) / this._rowStride()));
  }

  _firstVisibleIndex() {
    const rect = this.host.getBoundingClientRect();
    const visTop = Math.max(0, this._stickyOffsetPx() - rect.top);
    return Math.max(0, Math.min(this._renderRowCount() - 1, Math.round(visTop / this._rowStride())));
  }

  _scrollCursorIntoView() { this._scrollIndexIntoView(this._cursorIndex); }

  // Scrolls the document, not an inner box: the flat scroller windows against the
  // page, so scrollIntoView on an off-window (unmounted) row would no-op.
  _scrollIndexIntoView(i) {
    if (i < 0) return;
    const height = this._rowSpan(i);
    const rowTop = this.host.getBoundingClientRect().top + this._rowTop(i);
    const top = this._stickyOffsetPx();
    if (rowTop < top) window.scrollBy({ top: rowTop - top - 4 });
    else if (rowTop + height > viewBottom()) window.scrollBy({ top: rowTop + height - viewBottom() + 8 });
  }

  _scrollIndexToCenter(i) {
    if (i < 0) return;
    const height = this._rowSpan(i);
    const rowTop = this.host.getBoundingClientRect().top + this._rowTop(i);
    const top = this._stickyOffsetPx();
    if (rowTop >= top && rowTop + height <= viewBottom()) return;
    window.scrollBy({ top: (rowTop + height / 2) - (top + (viewBottom() - top) / 2) });
  }

  // ─── Find in page ── see docs/design.md ─────────────────────────────────────
  _installFindKey() {
    this._onFindKey = e => {
      // Escape closes an open find from anywhere — focus may have left the input
      // (a nav step, or the revealed group popover), so the input's own handler
      // isn't enough.
      if (e.key === 'Escape') {
        if (this._findBar && !this._findBar.hidden) { e.preventDefault(); this.closeFind(); }
        return;
      }
      const mod = hasShortcutMod(e) && !e.altKey;
      const open = mod && !e.shiftKey && (e.key === 'f' || e.key === 'F');
      const step = (mod && (e.key === 'g' || e.key === 'G'))
        || (e.key === 'F3' && !e.metaKey && !e.ctrlKey && !e.altKey);
      if (!open && !step) return;
      if (document.querySelector('dialog[open]')) return;   // a modal owns the keyboard
      if (EntryPanel.isOpen()) return;                      // …as does the entry panel (a modal div, not a <dialog>)
      if (!this.host.offsetParent) return;                  // entries view not on screen
      e.preventDefault();
      if (open || !this._findBar || this._findBar.hidden) this.openFind();
      else if (e.shiftKey) this.findPrev();
      else this.findNext();
    };
    document.addEventListener('keydown', this._onFindKey);
  }

  // The scroller is torn down + rebuilt on some view swaps (rendering.js), so the
  // document-level find key and the bar must be released, or a stale instance's
  // openFind fires and a dead bar accumulates.
  destroy() {
    super.destroy();
    document.removeEventListener('keydown', this._onFindKey);
    clearTimeout(this._findDebounce);
    this._findBar?.remove();
  }

  openFind() {
    const bar = this._ensureFindBar();
    const wasHidden = bar.hidden;
    bar.hidden = false;
    if (wasHidden && !this._findInput.value) {
      const seed = String(window.getSelection?.() ?? '').trim();
      if (seed && seed.length <= 64) this._findInput.value = seed;
    }
    this._findInput.focus();
    this._findInput.select();
    if (this._findInput.value) this._runFind(this._findInput.value);
  }

  // refocus:false when the entry panel is taking over: refocusing would land focus
  // on the table sizer behind the panel's scrim, where it's invisible and stranded.
  closeFind({ refocus = true } = {}) {
    if (!this._findBar || this._findBar.hidden) return;
    this._findSeq++;                     // supersede any in-flight worker reply
    clearTimeout(this._findDebounce);
    const had = !!this._find;
    this._find = null;
    this._findBar.hidden = true;
    GroupMorePopover.close();
    if (had) this._render();
    if (refocus) this.sizer.focus({ preventScroll: true });
  }

  _ensureFindBar() {
    if (this._findBar) return this._findBar;
    const bar = document.createElement('div');
    bar.className = 'find-bar';
    bar.hidden = true;
    const caret = up => `<svg class="entry-walk-caret${up ? ' entry-walk-caret--up' : ''}" viewBox="0 0 8 5" aria-hidden="true"><use href="#icon-chevron"/></svg>`;
    bar.innerHTML =
      `<span class="find-input-wrap">` +
        `<input type="text" class="find-input" aria-label="Find in results">` +
        `<span class="find-count" aria-live="polite"></span>` +
      `</span>` +
      `<button type="button" class="find-prev" aria-label="Previous match" title="Previous (Shift+Enter)">${caret(true)}</button>` +
      `<button type="button" class="find-next" aria-label="Next match" title="Next (Enter)">${caret(false)}</button>` +
      `<button type="button" class="find-close" aria-label="Close find" title="Close (Esc)">✕</button>`;
    document.querySelector('#app .sticky-stack').appendChild(bar);
    const input = bar.querySelector('.find-input');
    input.addEventListener('input', () => this._runFind(input.value));
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? this.findPrev() : this.findNext(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.closeFind(); }
      else if ((e.key === 'f' || e.key === 'F') && hasShortcutMod(e) && !e.altKey) { e.preventDefault(); e.stopPropagation(); input.select(); }
    });
    bar.querySelector('.find-prev').addEventListener('click', () => { this.findPrev(); input.focus(); });
    bar.querySelector('.find-next').addEventListener('click', () => { this.findNext(); input.focus(); });
    bar.querySelector('.find-close').addEventListener('click', () => this.closeFind());
    this._findBar = bar;
    this._findInput = input;
    return bar;
  }

  _runFind(query, navigate = true) {
    clearTimeout(this._findDebounce);
    if (!query) {
      this._findSeq++;
      this._find = null;
      this._updateFindBar();
      this._render();
      return;
    }
    this._findDebounce = setTimeout(() => this._doFind(query, navigate), 120);
  }

  async _doFind(query, navigate = true) {
    const seq = ++this._findSeq;
    const reply = await findInResult(this._currentStreamRunId(), query);
    if (seq !== this._findSeq) return;                     // superseded by a newer keystroke or close
    const matches = (reply?.matches ?? []).filter(m => m.field !== 'comment' || this.sortTier === 'group' || !themeOpen());
    const byRow = new Map();
    for (const m of matches) {
      const arr = byRow.get(m.row);
      if (arr) arr.push(m); else byRow.set(m.row, [m]);
    }
    this._find = { query, matches, capped: reply?.capped ?? false, current: -1, byRow };
    this._find.current = this._pickInitialFindMatch();
    this._updateFindBar();
    if (navigate && this._find.current >= 0) this._navigateToCurrentFind();
    else this._render();
  }

  _pickInitialFindMatch() {
    const matches = this._find.matches;
    if (!matches.length) return -1;
    const top = this._firstVisibleIndex();
    for (let k = 0; k < matches.length; k++) if (matches[k].row >= top) return k;
    return 0;
  }

  findNext() { this._stepFind(1); }
  findPrev() { this._stepFind(-1); }
  _stepFind(dir) {
    if (!this._find || !this._find.matches.length) return;
    const n = this._find.matches.length;
    this._find.current = (this._find.current + dir + n) % n;
    this._updateFindBar();
    this._navigateToCurrentFind();
  }

  async _navigateToCurrentFind() {
    const m = this._find?.matches[this._find.current];
    if (!m) { this._render(); return; }
    this._scrollIndexToCenter(m.row);
    this._render();
    await this.windowIdle();
    if (!this._find || this._find.matches[this._find.current] !== m) return;   // closed / moved on while awaiting
    // Adopt the match as cursor+selection so Esc lands edit-ready. Flat-tier only:
    // _selectSingleAt reads the flat-only _rowIdentity; non-flat rows aren't selectable.
    if (this._selectable) this._selectSingleAt(m.row);
    else this._render();
    this._revealGroupMatch(m);
  }

  // A member's chain node is in the row exactly when it's visible (already lit by
  // the render); its absence means it's behind "+N more" — the only case to reveal.
  _revealGroupMatch(m) {
    if (!isMultiLaneTier(this.sortTier) || m.member == null || m.member < 0) return;
    const rowNode = this._mounted.get(m.row)?.node;
    if (!rowNode || rowNode.querySelector(`.group-chain[data-chain="${m.member}"]`)) return;
    const moreBtn = rowNode.querySelector('.group-more');
    const g = this._groupAt(m.row);
    if (!moreBtn || moreBtn.hidden || !g) return;
    GroupMorePopover.revealMember(g, moreBtn, this, m.member, this._groupMemberFind(this._find.byRow.get(m.row), m.member));
  }

  // ─── Route reveal ─────────────────────────────────────────────────────────
  // Scrolls a URL-opened entry's row into view — it has no clicked row to have
  // scrolled there already. Latched rather than run inline because boot opens the
  // panel as soon as the worker can seed it, which is before the first pipeline
  // result exists to locate a row in (renderMergedDetail signals firstPaint ahead
  // of awaiting its run).
  revealRouteEntry(id) {
    this._pendingReveal = id;
    if (this._resolved) this._consumePendingReveal();
  }

  async _consumePendingReveal() {
    const id = this._pendingReveal;
    if (!id) return;
    this._pendingReveal = null;
    const token = ++this._revealToken;
    const runId = this._currentStreamRunId();
    const row = await locateInResult(runId, id.norm, id.display ?? null);
    if (row < 0 || token !== this._revealToken || runId !== this._currentStreamRunId()) return;
    if (!this._rowInView(row)) this._scrollIndexToCenter(row);
    this._render();
    await this.windowIdle();
    if (token !== this._revealToken) return;
    if (this._selectable) this._selectSingleAt(row);
    else this._render();
  }

  _rowInView(i) {
    const height = this._rowSpan(i);
    const rowTop = this.host.getBoundingClientRect().top + this._rowTop(i);
    return rowTop >= this._stickyOffsetPx() && rowTop + height <= viewBottom();
  }

  _updateFindBar() {
    if (!this._findBar) return;
    const count = this._findBar.querySelector('.find-count');
    const prev = this._findBar.querySelector('.find-prev');
    const next = this._findBar.querySelector('.find-next');
    const find = this._find;
    if (!find || !find.query) {
      count.textContent = '';
      this._findInput.classList.remove('find-nomatch');
      prev.disabled = next.disabled = true;
      return;
    }
    const total = find.matches.length;
    if (!total) {
      count.textContent = 'No results';
      this._findInput.classList.add('find-nomatch');
      prev.disabled = next.disabled = true;
      return;
    }
    this._findInput.classList.remove('find-nomatch');
    count.textContent = `${find.current + 1}/${find.capped ? FIND_MATCH_CAP + '+' : total}`;
    prev.disabled = next.disabled = false;
  }

  // A fresh run reindexes rows, so stale coords would light the wrong ones — drop
  // them and re-scan the new result when the bar is open.
  _refreshFindForNewResult() {
    this._find = null;
    if (this._findBar && !this._findBar.hidden && this._findInput.value) this._runFind(this._findInput.value, false);
  }

  async _rangeIdentities(lo, hi) {
    const cached = [];
    for (let i = lo; i <= hi; i++) {
      const id = this._rowIdentity(i);
      if (!id) { cached.length = 0; break; }
      cached.push(id);
    }
    if (cached.length === hi - lo + 1) return cached;
    const reply = await fetchWorkerRows(this._currentStreamRunId(), lo, hi + 1);
    return reply ? reply.rows.map(r => this._identityOf(r)) : [];
  }

  async _selectRange(a, b) {
    this._setSelection(await this._rangeIdentities(Math.min(a, b), Math.max(a, b)));
  }

  // mode 'move' (Ctrl+arrow) advances the cursor while leaving the selection intact —
  // the cursor and selection set are meant to diverge here, not a bug to "fix".
  async _moveCursor(target, mode) {
    const n = this._renderRowCount();
    if (n === 0) return;
    target = Math.max(0, Math.min(n - 1, target));
    const token = ++this._navToken;
    this._cursorIndex = target;
    this._scrollCursorIntoView();
    this._render();
    if (!this._cache.has(target)) await this.windowIdle();
    if (token !== this._navToken) return;
    const id = this._rowIdentity(target);
    this._cursorIndex = target;   // a streamed batch may have put it back on the old row
    if (id) this._cursor = id;
    if (mode === 'replace') {
      this._anchorIndex = target; this._anchor = id;
      this._setSelection(id ? [id] : []);
      this._settleOpenRow();
      this._scrollCursorIntoView();
    } else if (mode === 'extend') {
      await this._selectRange(this._anchorIndex < 0 ? target : this._anchorIndex, target);
      if (token !== this._navToken) return;
    }
    this._render();
  }

  _onListboxKeydown(e) {
    // Alt+Up/Down move the cursor like plain Up/Down; every other Alt combo still
    // falls through to the global Alt+digit/letter handler (don't broaden this bail).
    const altArrow = e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown');
    if (!this._selectable || EntryPanel.isOpen() || (e.altKey && !altArrow)) return;
    const n = this._renderRowCount();
    if (n === 0) return;
    const mod = e.ctrlKey || e.metaKey;

    if ((e.key === 'a' || e.key === 'A') && mod) { e.preventDefault(); this._selectAllRows(); return; }
    if (e.key === 'Escape') { if (this._clearSelection()) e.preventDefault(); return; }
    if (e.key === 'Enter') { if (this._cursorIndex >= 0) { e.preventDefault(); this._openCursorPanel(); } return; }
    if (e.key === ' ' || e.key === 'Spacebar') { if (this._cursorIndex >= 0) { e.preventDefault(); this._toggleSelectionAt(this._cursorIndex); } return; }
    if (themeOpen() && !mod) {
      const by = ratingStep(e);
      // A held key would thumb down one row after another, as each one hides.
      if (by) { e.preventDefault(); if (!e.repeat) this.stepSelection(by); return; }
      if (e.key.toLowerCase() === 'c') { e.preventDefault(); this.cellSelection(); return; }
    }
    if (e.key === 'Delete') { if (this._deleteAllowed()) { e.preventDefault(); this._deleteSelection(); } return; }

    if (this._cursorIndex < 0 && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault(); this._moveCursor(this._firstVisibleIndex(), 'replace'); return;
    }
    const cur = this._cursorIndex;
    const page = Math.max(1, this._pageRows() - 1);
    let target;
    switch (e.key) {
      case 'ArrowDown': target = cur + 1; break;
      case 'ArrowUp':   target = cur - 1; break;
      case 'PageDown':  target = cur + page; break;
      case 'PageUp':    target = cur - page; break;
      case 'Home':      target = 0; break;
      case 'End':       target = n - 1; break;
      default: return;
    }
    e.preventDefault();
    this._moveCursor(target, e.shiftKey ? 'extend' : mod ? 'move' : 'replace');
  }

  _applyListboxRole() {
    if (this._selectable) {
      this.sizer.tabIndex = 0;
      this.sizer.setAttribute('role', 'listbox');
      this.sizer.setAttribute('aria-multiselectable', 'true');
    } else {
      this.sizer.tabIndex = -1;
      this.sizer.removeAttribute('role');
      this.sizer.removeAttribute('aria-multiselectable');
      this.sizer.removeAttribute('aria-activedescendant');
    }
  }

  _applyRowSelection(row, i) {
    row.id = 'entry-opt-' + i;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-setsize', this._renderRowCount());
    row.setAttribute('aria-posinset', i + 1);
    const id = this._rowIdentity(i);
    const selected = !!(id && this._selection.has(this._idKey(id)));
    row.classList.toggle('selected', selected);
    row.classList.toggle('takes-keys', selected && this._selection.size === 1 && !isMobile());
    row.setAttribute('aria-selected', selected ? 'true' : 'false');
    row.classList.toggle('cursor', i === this._cursorIndex);
  }

  _announceCount() {
    clearTimeout(countTimer);
    if (!this._resolved) return;
    countTimer = setTimeout(() => {
      const grouped = this.sortTier === 'group';
      const n = this._renderRowCount();
      const results = this.sortTier === 'tuple' || this._view.repeats != null;
      announce('results', !n ? 'No matches'
        : (results ? pluralize(n, 'result', 'results') : pluralize(n, 'entry', 'entries'))
          + (grouped ? ` in ${pluralize(this._view.total, 'group', 'groups')}` : ''));
    }, 500);
  }

  updateEntries(result, atomCount = this.atomCount, sortTier = this.sortTier, toolCount = 0) {
    ScorePicker.close();
    SortMenu.close();
    this._setChainShape(atomCount, sortTier, toolCount);
    this._ingestResult(result);
    this._renderResult();
    // Must follow _renderResult: it reseeds the window cache, which
    // _reconcileSelectionCursor scans — run before, and it maps identities against
    // the prior run's window and silently lands the cursor on the wrong row.
    if (this._reconcileSelectionCursor()) this._render();
    EntryPanel.rebindEntry(this);
    this._consumePendingReveal();
  }

  _startStream(atomCount, sortTier) {
    GroupMorePopover.close();
    ScorePicker.close();
    SortMenu.close();
    this._cancelStreamStatsRefresh();
    this._setChainShape(atomCount, sortTier);
    this._panel()?.classList.add('pipeline-streaming');
  }

  // Empties the table to the tuple-streaming shape with the dots up, ahead of the
  // first batch. Leaves _streamRunId null on purpose: the first batch re-inits off the
  // mismatch, and the terminal result settles a no-result run.
  beginStreamPending() {
    this._releaseRatings();
    this._startStream(this.atomCount || 1, 'tuple');
    // An empty table reads as "searching" (dots, no quip), not "No matches", until the
    // first batch/result.
    this._resolved = false;
    this._streamPending = true;
    this._streamRunId = null;
    this._streamVersion = null;
    this._view = EMPTY_VIEW;
    this._cache.reset(null);
    this._renderResult();
  }

  // Each batch is a SORTED snapshot, not an append: positions reshuffle as better
  // matches arrive. The worker ships the viewport window at windowStart.
  appendStreamBatch(view) {
    const fresh = this._streamRunId !== view.runId;
    if (fresh) {
      this._releaseRatings();
      this._startStream(view.atomCount, STREAM_SORT_TIER[view.tier]);
      this._streamPending = false;
      this._streamRunId = view.runId;
      // A continuing run keeps its windows, so a scrolled-away position holds its rows
      // (stale-while-revalidate) instead of blanking to a skeleton each batch.
      this._cache.reset(view.runId);
    }
    this._streamVersion = view.version;
    this._view = { ...EMPTY_VIEW, ...view };
    this._cache.put(view.windowStart, view.rows);
    if (this._selectable) this._followSelection(view.windowStart, view.rows.length);
    this._renderResult();
    // First batch: paint the dots + initial readouts synchronously so the panel
    // class and the dots can't disagree mid-frame; later batches coalesce to rAF.
    if (fresh) this.onFilterChange?.();
    else this._scheduleStreamStatsRefresh();
  }

  // Settled, a reprojected snapshot must NOT flow through _ingestResult — that clears the
  // stream scalars and strobes skeletons — so refresh the view in place. It carries no
  // rebind answer or `capped`: those stay the run's own.
  ingestReproject(view) {
    if (view.runId !== this._currentStreamRunId()) return;
    if (this._streamRunId === view.runId) { this.appendStreamBatch(view); return; }
    this._view = { ...this._view, ...view };
    this._cache.reset(view.runId, view.windowStart, view.rows);
    this._renderResult();
  }

  _panel() {
    return this.host.closest('#entries-table-panel');
  }

  _scheduleStreamStatsRefresh() {
    if (this._streamStatsRaf) return;
    this._streamStatsRaf = requestAnimationFrame(() => {
      this._streamStatsRaf = 0;
      this.onFilterChange?.();
    });
  }

  _cancelStreamStatsRefresh() {
    if (!this._streamStatsRaf) return;
    cancelAnimationFrame(this._streamStatsRaf);
    this._streamStatsRaf = 0;
  }

  _ingestResult(result) {
    this._releaseRatings();
    // Clear the streaming scalars or a completed result keeps keying fetches off the
    // stream's runId forever.
    if (this.isStreaming()) {
      // The seq guard is the only thing left to drop an in-flight fetch caching a stale row.
      this._cache.dropFetches();
      this._cancelStreamStatsRefresh();
      this._panel()?.classList.remove('pipeline-streaming');
    }
    this._streamRunId = null;
    this._streamPending = false;
    this._streamVersion = null;
    this._view = { ...EMPTY_VIEW, ...result };
    // Every tier paints final order while streaming and completion adopts that order, so
    // KEEP the stream's cache: a scrolled-away viewport would otherwise blank to skeletons.
    if (result.errored || this._cache.runId !== result.runId) {
      this._cache.reset(result.runId, 0, this._view.rows);
    }
  }

  _setChainShape(atomCount, sortTier, toolCount = 0) {
    const tierChanged = sortTier !== this.sortTier;
    this.atomCount = atomCount;
    this.sortTier = sortTier;
    // Unlike the score range, the EFFECTIVE length changes with no setLengthRange
    // call: entering a tuple tier makes the filter inert. Re-read it here or this
    // describes a filter the worker was never sent.
    this.lengthRange = activeLengthRange();
    this._resolved = true;
    if (tierChanged) rebuildEntryHeaders();
    groupingTools$.set(sortTier === 'group' ? toolCount : 0);
  }

  // Sort and score-range are VIEW ops: the worker re-derives the view over its retained
  // join (reprojectMergedScroller) rather than re-running the join. Main holds no
  // comparator to reorder locally, so the reprojected snapshot ships the new window.
  setScoreRange(range) {
    const next = range || '';
    if (next === this.scoreRange) return;
    this.scoreRange = next;
    this.resetSelectionForViewChange();
    reprojectMergedScroller();
  }

  setLengthRange(range) {
    const next = range || '';
    if (next === this.lengthRange) return;
    this.lengthRange = next;
    this.resetSelectionForViewChange();
    reprojectMergedScroller();
  }

  applySort(key, dir) { this.applySortList([{ key, dir }]); }

  applySortList(list) {
    AppView.pickSortList(list);
    reprojectMergedScroller();
    _navigate();
  }

  _renderResult() {
    this._revealEmpty = false;
    clearTimeout(this._emptyRevealTimer);
    this._emptyRevealTimer = null;
    this._refreshFindForNewResult();
    this._computeSlotWidths();
    this._render();
    this._announceCount();
    // Not a suppression: while streaming the stats bar still refreshes, but via
    // _scheduleStreamStatsRefresh's rAF coalesce — firing it here too would
    // rebuild the histogram on every partial.
    if (this._streamRunId == null) this.onFilterChange?.();
    // _sizerHeightFor parks the no-match quip below the fold while a search
    // input is focused. Reveal it after a typing pause — debounced so the quip
    // settles on the final query rather than re-rolling each keystroke (blur,
    // via _onFocusOut, reveals immediately).
    if (this._view.total === 0 && this._isReservationActive()) {
      this._emptyRevealTimer = setTimeout(() => {
        this._emptyRevealTimer = null;
        this._revealEmpty = true;
        this._render();
      }, EMPTY_REVEAL_DELAY_MS);
    }
  }

  // Slot widths derived from the longest values across the full result set, then
  // fixed during scroll. Capping the entry slot at ENTRY_SLOT_CAP keeps one outlier
  // from blowing out layout for every other row; longer entries truncate with an
  // ellipsis (EntryPeek shows the rest on hover). Min widths floor each
  // track to its column-header label so the sticky headers fit. Vars are written
  // to #detail-panel so both .entry-row and the .entry-headers (which lives in
  // .sticky-stack, a sibling of the scroller's host) inherit the same values.
  _computeSlotWidths() {
    applyToolColumnLayout();
    refreshColumns();
    if (!this._view.widthHints) return;   // errored, or nothing streamed yet
    if (isMultiLaneTier(this.sortTier)) this._computeGroupSlotWidths();
    else this._computeRowSlotWidths();
  }

  // Only fills unset vars: a content-sized track already floors to the same
  // label px and must stick, so a remount doesn't shrink it back.
  _seedFlatHeaderFloors() {
    const target = this.host.closest('#detail-panel') || this.sizer;
    const seed = (name, px) => {
      if (!target.style.getPropertyValue(name)) target.style.setProperty(name, `${px}px`);
    };
    seed('--entry-w', sortableHeaderPx('Entry'));
    seed('--len-w', sortableHeaderPx('Length'));
    seed('--score-w', sortableHeaderPx('Score'));
  }

  _computeRowSlotWidths() {
    // The merged corpus's maxes floor every column so the table holds one width
    // across scopes/filters/streams; a result that truly exceeds the floor (a
    // multiplying tool, a disabled-list scope) still grows past it.
    const floor = mergedWidthBound();
    const countCeil = Math.max(this._view.total, mergedEntryCount());
    const countDigits = countCeil > 0 ? String(countCeil).length : 1;
    const ch = measureMonoChPx();
    const h = this._view.widthHints;
    const maxDisplayLen = Math.max(h.maxDisplayLen, floor?.maxDisplayLen ?? 0);
    const maxLenDigits = Math.max(h.maxLenDigits, floor?.maxLenDigits ?? 1);
    const maxScoreDigits = Math.max(h.maxScoreDigits, floor?.maxScoreDigits ?? 1);
    // The worker ships the widest glyph atom's text length apart from the overall
    // widest (it can't measure the glyph prefix); add the measured glyph width back
    // and max the two, or a glyph row's prefix drops out of the entry slot.
    const glyphCh = this._flat ? 0 : measureAtomGlyphPx() / ch;
    const maxLen = Math.max(maxDisplayLen, h.maxGlyphDisplayLen > 0 ? h.maxGlyphDisplayLen + glyphCh : 0);

    // The +1 char is rounding slack: a <mark> splits a highlighted entry into
    // separately pixel-rounded text runs whose widths can overshoot the bare string
    // and trip a false ellipsis. Reserved unconditionally (not just when a search
    // highlights) so the column holds one width browse vs search.
    const entryContentW = Math.ceil((Math.min(maxLen, ENTRY_SLOT_CAP + glyphCh) + 1) * ch) + 1;
    const target = this.host.closest('#detail-panel') || this.sizer;
    target.style.setProperty('--count-w', `${(countDigits + 1) * ch}px`);
    target.style.setProperty('--entry-w', `${Math.max(entryContentW, sortableHeaderPx('Entry'))}px`);
    target.style.setProperty('--len-w', `${Math.max(maxLenDigits * ch, sortableHeaderPx('Length'))}px`);
    target.style.setProperty('--score-w', `${Math.max(badgeWidthPx(maxScoreDigits), sortableHeaderPx('Score'))}px`);
    target.style.setProperty('--source-max', `${sourceColMaxPx(sourceMatrixSlots().length)}px`);
  }

  _groupAt(idx) {
    return this._cache.get(parseInt(idx, 10));
  }

  _rowStride() {
    return this.atomCount * ROW_HEIGHT;
  }

  _rowTop(i) { return i * this._rowStride() + (this._openIndex >= 0 && i > this._openIndex ? ROW_HEIGHT : 0); }
  _rowSpan(i) { return this._rowStride() + (i === this._openIndex ? ROW_HEIGHT : 0); }

  // An unfetched row keeps the line open, or paging through rows would flap it.
  _settleOpenRow() {
    const i = this._flat && this._selection.size === 1 ? this._cursorIndex : -1;
    const row = this._cache.get(i);
    const opens = row ? row.phrases?.total && this._selection.has(this._idKey(this._rowIdentity(i))) : this._openIndex >= 0;
    this._openIndex = i >= 0 && opens ? i : -1;
  }

  _applyPhrases(row, i) {
    const phrases = i === this._openIndex ? this._cache.get(i)?.phrases : null;
    row.classList.toggle('open', i === this._openIndex);
    let line = row.querySelector('.row-phrases');
    if (!phrases) { line?.remove(); return; }
    const sig = JSON.stringify(phrases) + row.clientWidth;
    if (line?._sig === sig) return;
    line?.remove();
    line = document.createElement('div');
    line.className = 'row-phrases';
    line._sig = sig;
    line.innerHTML = phrases.phrases.map(p => `<span class="row-phrase">${renderHighlightedText(p.text, p.ranges)}</span>`).join('') +
      '<span class="row-phrases-more"></span>';
    row.appendChild(line);
    const shown = [...line.querySelectorAll('.row-phrase')], more = line.lastChild;
    const label = () => {
      const hidden = phrases.total - shown.length;
      more.textContent = hidden > 0 ? `+${hidden.toLocaleString()} more` : '';
    };
    label();
    while (shown.length > 1 && line.scrollWidth > line.clientWidth) { shown.pop().remove(); label(); }
    line.classList.toggle('single', shown.length === 1);
  }

  isStreaming() {
    return this._streamRunId != null || this._streamPending;
  }

  get _flat() { return this._view.tier === 'flat'; }

  // A changed row, `A → B`, is selected for its theme columns. Its keys would be vague about
  // which entry to rescore or delete.
  get _selectable() { return this._flat || (this._view.tier === 'transform' && themeOpen()); }

  // The entries listed, which for grouped rows isn't the rows laid out (`_view.total`).
  _renderRowCount() {
    return this.sortTier === 'group' ? this._view.chainCount : this._view.total;
  }

  // Using lastCompletedRunId() during a stream would name the prior run and serve
  // its rows — the in-flight stream's runId must win while one is active.
  _currentStreamRunId() {
    return this._streamRunId ?? lastCompletedRunId();
  }

  // Tell the worker which window to ship in each streaming snapshot. Deduped so a
  // batch-driven re-render at an unchanged scroll position doesn't re-post; only
  // active while streaming (a settled result serves scrolls via fetch).
  _reportViewport(start, end) {
    const runId = this._streamRunId;
    if (runId == null) return;
    const v = this._sentViewport;
    if (v && v.runId === runId && v.start === start && v.end === end) return;
    this._sentViewport = { runId, start, end };
    sendViewport(runId, start, end);
  }

  _render() {
    this._hasThemeCells = themeOpen();
    const plan = this._renderPlan();
    const n = this._view.total;
    this._renderFooter(n);

    const { start, end } = this._visibleRange(n);
    this._reportViewport(start, end);

    this._settleOpenRow();
    this.sizer.style.height = this._sizerHeightFor(this._rowTop(n)) + 'px';

    const ctx = plan.buildRenderCtx();
    let nextActiveRow = null;
    let minMiss = -1, maxMiss = -1;
    let prev = null;
    for (let i = start; i < end; i++) {
      const decoded = this._cache.get(i);
      let cls, html, built = null;
      if (decoded) {
        built = plan.buildRow(decoded, i, ctx);
        html = built.html;
        cls = plan.rowClass;
      } else {
        html = plan.skeletonHTML(i);
        cls = plan.skeletonClass;
        if (minMiss < 0) minMiss = i;
        maxMiss = i;
      }
      const sig = cls + '\0' + html;

      const mounted = this._mounted.get(i);
      let node;
      if (mounted && mounted.sig === sig) {
        node = mounted.node;
      } else {
        if (mounted) mounted.node.remove();
        node = document.createElement('div');
        node.className = cls;
        node.dataset.idx = i;
        node.innerHTML = html;
        this._mounted.set(i, { node, sig });
      }

      // Re-derived every render even on a kept node — position, active, and the
      // family bracket key off stride/active-entry/neighbors, not row content.
      node.style.top = this._rowTop(i) + 'px';
      if (built) {
        if (built.dataEntry !== undefined) node.dataset.entry = built.dataEntry;
        if (built.wlEntry !== undefined) node._wlEntry = built.wlEntry;
      }
      node.classList.toggle('active', !!built?.active);
      plan.decorateRow(node, i);
      this._paintRatings(node);
      if (built?.active) nextActiveRow = node;

      if (prev ? prev.nextSibling !== node : this.sizer.firstChild !== node) {
        prev ? prev.after(node) : this.sizer.prepend(node);
      }
      prev = node;
    }
    if (this._flat) for (const [i, m] of this._mounted) this._applyPhrases(m.node, i);

    for (const [i, m] of this._mounted) {
      if (i < start || i >= end) { m.node.remove(); this._mounted.delete(i); }
    }

    if (nextActiveRow) EntryPanel.rebindRow(nextActiveRow);
    EntryPeek.refresh();

    SelectionBar.refresh();
    this._applyListboxRole();
    if (this._selectable && this._cursorIndex >= start && this._cursorIndex < end) {
      this.sizer.setAttribute('aria-activedescendant', 'entry-opt-' + this._cursorIndex);
    } else if (this._selectable) {
      this.sizer.removeAttribute('aria-activedescendant');
    }

    if (minMiss >= 0) {
      const lo = Math.max(0, minMiss - VS_BUFFER);
      const hi = Math.min(n, maxMiss + 1 + VS_BUFFER);
      this._fetchWindow(lo, hi);
    }
    this._cache.evict(start, end);
  }

  _renderPlan() {
    if (this.sortTier === 'group') return this._groupRenderPlan();
    if (this.sortTier === 'tuple') return this._tupleRenderPlan();
    return this._chainRenderPlan();
  }

  _chainRenderPlan() {
    const activeNorm = EntryPanel.activeNorm(this);
    return {
      rowClass: 'entry-row entry-row-font',
      skeletonClass: 'entry-row entry-row-font skeleton',
      buildRenderCtx: () => {
        this._sourceSlots = sourceMatrixSlots();
        return { activeNorm };
      },
      buildRow: (chainRow, i, ctx) =>
        this._buildChainRow(chainRow, i, ctx.activeNorm),
      skeletonHTML: i => `<span class="atom-count">${i + 1}.</span>`,
      decorateRow: (row, i) => {
        if (this._flat) this._applyRunBracket(row, i);
        if (this._selectable) this._applyRowSelection(row, i);
      },
    };
  }

  _groupRenderPlan() {
    const activeNorm = EntryPanel.activeNorm(this);
    const stack = ToolStack.shownStack();
    const columns = activeGroupColumns(stack);
    const hasAnchor = !!activeGroupAnchorLabel(stack);
    return {
      rowClass: 'group-row entry-row-font',
      skeletonClass: 'group-row entry-row-font skeleton',
      buildRenderCtx: () => ({
        activeNorm, columns, hasAnchor,
        monoCh: this._groupMonoCh || measureMonoChPx(),
        glyphPx: this._groupGlyphPx || 0,
        slot: Math.max(0, this.host.clientWidth - (this._groupChromeWidth || 0)),
      }),
      buildRow: (g, i, ctx) => ({
        html: this._renderGroupRowHTML(g, i, ctx.columns, ctx.hasAnchor, ctx),
        active: !!(ctx.activeNorm && (
          (g.anchor && g.anchor.norm === ctx.activeNorm) ||
          g.chains.some(c => c.atoms.some(a => a.wlEntry.norm === ctx.activeNorm))
        )),
      }),
      skeletonHTML: i => `<span class="group-rownum">${i + 1}.</span>`,
      decorateRow: () => {},
    };
  }

  // A tuple shares the grouped result's window machinery (cache, fetch, count) but
  // renders as bare fixed-N lanes: no key/anchor/columns and never an overflow
  // chip — every lane of a solution must show, so unlike a group row it can't clip.
  _tupleRenderPlan() {
    const activeNorm = EntryPanel.activeNorm(this);
    return {
      rowClass: 'group-row tuple-row entry-row-font',
      skeletonClass: 'group-row entry-row-font skeleton',
      buildRenderCtx: () => ({
        activeNorm,
        monoCh: this._groupMonoCh || measureMonoChPx(),
        glyphPx: this._groupGlyphPx || 0,
      }),
      buildRow: (tuple, i, ctx) => ({
        html: this._renderTupleRowHTML(tuple, i),
        active: !!(ctx.activeNorm &&
          tuple.chains.some(c => c.atoms.some(a => a.wlEntry.norm === ctx.activeNorm))),
      }),
      skeletonHTML: i => `<span class="group-rownum">${i + 1}.</span>`,
      decorateRow: () => {},
    };
  }

  _renderTupleRowHTML(tuple, rowIdx) {
    const rowMatches = this._find?.byRow.get(rowIdx) || null;
    const chainsHTML = tuple.chains
      .map((c, ci) => buildGroupChainHTML(c, ci, this._groupMemberFind(rowMatches, ci))).join('');
    return `<span class="group-rownum">${rowIdx + 1}.</span>` +
      `<div class="group-chains">${chainsHTML}</div>${buildThemeCellsHTML()}`;
  }

  // Reads each row's runStart flag off the cached chain (worker-stamped under a
  // bracketing sort), so the bracket renders mid-stream too. Any other sort ships
  // no flag → bail. A miss on the next row (off-window) defers the end cap to the
  // render that caches it — a transient, not a wrong run.
  _applyRunBracket(row, i) {
    row.classList.remove('run-member', 'run-start', 'run-end');
    const cur = this._cache.get(i);
    if (!cur || cur.runStart === undefined) return;
    const next = this._cache.get(i + 1);
    const isStart = cur.runStart === true;
    const isEnd = i + 1 >= this._renderRowCount() || next?.runStart === true;
    if (isStart && isEnd) return;
    row.classList.add('run-member');
    if (isStart) row.classList.add('run-start');
    if (isEnd) row.classList.add('run-end');
  }

  async _fetchWindow(lo, hi) {
    const runId = this._currentStreamRunId();
    const reply = await this._cache.fetch(runId, lo, hi);
    if (!reply || runId !== this._currentStreamRunId()) return;
    // Mid-stream the sort reshuffles per snapshot; a window served at a version
    // we've moved past would paint stale-order rows mixed into the live snapshot.
    if (this._streamRunId != null && reply.version !== this._streamVersion) return;
    this._richRowsConsumed += reply.rows.length;
    this._cache.put(reply.start, reply.rows);
    if (this._selectable) this._followSelection(reply.start, reply.rows.length);
    this._render();
  }

  windowIdle() { return this._cache.idle(); }

  // Identity compare against the current match — `byRow` must hold the SAME
  // objects as `matches`, or the find-current style silently never applies.
  _findRanges(rowMatches, pred) {
    if (!rowMatches) return null;
    const cur = this._find.matches[this._find.current];
    let out = null;
    for (const m of rowMatches) {
      if (!pred(m)) continue;
      (out ??= []).push({ start: m.start, end: m.end, kind: m === cur ? 'find-current' : 'find' });
    }
    return out;
  }

  _groupMemberFind(rowMatches, member) {
    if (!rowMatches) return null;
    const cur = this._find.matches[this._find.current];
    let map = null;
    for (const m of rowMatches) {
      if (m.member !== member) continue;
      const range = { start: m.start, end: m.end, kind: m === cur ? 'find-current' : 'find' };
      map ??= new Map();
      const arr = map.get(m.atom);
      if (arr) arr.push(range); else map.set(m.atom, [range]);
    }
    return map;
  }

  _buildChainRow(chainRow, i, activeNorm) {
    const atoms = chainRow.atoms;
    const rowMatches = this._find?.byRow.get(i) || null;
    let active = false;
    let html = `<span class="atom-count">${i + 1}.</span>`;
    atoms.forEach((atom, ai) => {
      const { highlights, glyph } = atom;
      const { wlEntry } = atom;
      const { norm } = wlEntry;
      if (activeNorm && norm === activeNorm) active = true;
      const displayed = displayOf(wlEntry);
      const projected = projectRangesToDisplay(highlights, wlEntry);
      // Flat stacks its atom lines on one shared entry, so a hit (scanned at atom 0)
      // lights every line; transform lanes are distinct, so it's filtered to its atom.
      const entryFind = this._findRanges(rowMatches, m => m.field === 'entry' && (this._flat || m.atom === ai));
      const glyphHTML = glyph ? `<span class="atom-glyph">${glyph} </span>` : '';
      const entryCell =
        `<span class="atom-entry">${glyphHTML}${renderHighlightedText(displayed, entryFind ? [...(projected || []), ...entryFind] : projected)}</span>`;
      const scoreInner = buildScoreCellHTML(wlEntry);
      const commentText = wlEntry.comment || '';
      const commentFind = this._findRanges(rowMatches, m => m.field === 'comment' && (this._flat || m.atom === ai));
      const commentInner = commentFind ? renderHighlightedText(commentText, commentFind) : esc(commentText);
      const sourceCell = buildSourcesMatrixHTML(wlEntry.sourceIds, wlEntry.activeIds, this._sourceSlots);
      html += `<span class="atom" data-atom="${ai}">` +
        entryCell +
        `<span class="atom-len">${norm.length}</span>` +
        `<span class="atom-score">${scoreInner}</span>` +
        (ai === 0 && chainRow.columnValue !== undefined ? toolCellHTML(chainRow.columnValue) : '') +
        `${ai === 0 ? buildThemeCellsHTML({ inListbox: this._selectable }) : ''}<span class="atom-comment"${commentText ? ` title="${esc(commentText)}"` : ''}>${commentInner}</span>` +
        sourceCell +
        `</span>`;
    });

    return {
      html, active,
      dataEntry: rowLastEntry(chainRow).norm,
      wlEntry: this._flat ? atoms[0].wlEntry : undefined,
    };
  }

  _renderGroupRowHTML(group, rowIdx, columns, hasAnchor, ctx) {
    const chains = group.chains;
    // _count is the group's true size (the badge / "+N more" count); chains.length
    // is the resident window the collapsed row lays out from.
    const total = group._count;
    let leftEdge = 0;
    let visibleCount = 0;
    for (let ci = 0; ci < chains.length; ci++) {
      if (visibleCount > 0 && leftEdge >= ctx.slot) break;
      leftEdge += (ci > 0 ? CHAIN_GAP : 0) + estimateChainWidth(chains[ci], ctx);
      visibleCount = ci + 1;
    }
    // Tripwire: GROUP_FIRST_WINDOW must over-cover the slot. If the layout runs the
    // resident window dry mid-slot while more chains exist, the collapsed row
    // silently under-shows — a test asserts this never fires rather than letting a
    // short row ship on an ultra-wide display the constant didn't anticipate.
    if (visibleCount === chains.length && chains.length < total && leftEdge < ctx.slot) {
      _groupWindowUnderfill++;
    }
    const hidden = total - visibleCount;
    const rowMatches = this._find?.byRow.get(rowIdx) || null;
    const chainsHTML = [];
    for (let ci = 0; ci < visibleCount; ci++) {
      chainsHTML.push(buildGroupChainHTML(chains[ci], ci, this._groupMemberFind(rowMatches, ci)));
    }
    const anchorCell = hasAnchor
      ? buildGroupAnchorHTML(group.anchor, this._findRanges(rowMatches, m => m.member === -1))
      : '';
    const colCells = columns.map(c =>
      `<span class="group-col" data-col="${esc(c.key)}">${esc(String(c.value(group)))}</span>`
    ).join('');
    return `<span class="group-rownum">${rowIdx + 1}.</span>` +
      `<span class="group-count">${total}</span>` +
      anchorCell +
      colCells +
      `<div class="group-chains${hidden > 0 ? ' is-clipped' : ''}">${chainsHTML.join('')}</div>` +
      `<button type="button" class="group-more"${hidden > 0 ? `>+${hidden} more` : ' hidden>'}</button>`;
  }

  _renderFooter(n) {
    const empty = n === 0 && this._resolved;
    const scoped = shownScope() !== MERGED_ID;
    const missing = collecting() && !this.ratingsHeld && !activeScoreRange() && !activeLengthRange() ? collectedCounts().passing - n : 0;
    const existing = this.host.querySelector('.entries-footer');
    const { shown, left } = collecting() ? collectedCounts() : {};
    if (!empty && !scoped && !left && !(missing > 0)) { existing?.remove(); return; }

    // While a search/tool input is focused an empty result is usually transient —
    // hold the parked footer (below the fold) rather than rebuild it each keystroke;
    // _renderResult's reveal timer un-parks it on the typing pause.
    if (empty && existing && this._isReservationActive() && !this._revealEmpty) return;

    const rated = this.sortTier !== 'group' && !!ratingFilter();
    const key = `${empty}|${scoped}|${rated}|${shown}|${left}|${missing}`;
    if (existing && existing.dataset.key === key) return;

    const el = existing || document.createElement('div');
    el.className = 'entries-footer';
    el.dataset.key = key;
    const switchBtn = `<button type="button" class="entries-footer-btn">Switch to ${MERGED_NAME}</button>`;
    el.innerHTML =
      (empty ? shown === 0 ? '<p>Nothing collected yet. Rate a result to add it here.</p>' : `<p>No matches.${rated ? ' Some may be hidden by your theme’s filter.' : ''}</p>` : '')
      + (left ? `<p>${pluralize(left, 'result', 'results')} made of several entries can’t be shown here yet.</p>` : '')
      + (missing > 0 ? `<p>${pluralize(missing, 'collected entry isn’t', 'collected entries aren’t')} in your wordlists.</p>` : '')
      + (scoped ? `<p>Expecting more? ${switchBtn}</p>` : '');
    if (scoped) el.querySelector('.entries-footer-btn').onclick = () => setScope(MERGED_ID);

    if (!existing) this.host.appendChild(el);
  }

  _computeGroupSlotWidths() {
    const hints = this._view.widthHints;
    const target = this.host.closest('#detail-panel') || this.sizer;
    const countW = Math.max(
      measureTextWidth(String(hints.maxCount), 'entry-headers-font'),
      sortableHeaderPx('Count'));
    // Floor the row-number width at the merged-corpus size, as the flat tier does
    // for --count-w, so it doesn't widen as the streamed count climbs 1 -> 10 -> 100.
    const rownumCeil = Math.max(hints.groupCount, mergedEntryCount());
    const rownumW = measureTextWidth(rownumCeil + '.', 'entry-headers-font');
    target.style.setProperty('--group-count-w', `${countW}px`);
    target.style.setProperty('--group-rownum-w', `${rownumW}px`);
    const stack = ToolStack.shownStack();
    const monoCh = measureMonoChPx();
    const anchorLabel = activeGroupAnchorLabel(stack);
    let anchorW = 0;
    if (anchorLabel) {
      const maxEntryW = hints.maxAnchorDisplayLen * monoCh;
      const maxBadgeW = hints.maxAnchorScoreDigits > 0 ? badgeWidthPx(hints.maxAnchorScoreDigits) : 0;
      anchorW = Math.max(maxEntryW + 5 + maxBadgeW, sortableHeaderPx(anchorLabel));
      target.style.setProperty('--group-anchor-w', `${anchorW}px`);
    }
    const columns = activeGroupColumns(stack);
    let columnsW = 0;
    for (const col of columns) {
      const widest = hints.columnWidestByKey[col.key] ?? '';
      const maxColW = measureTextWidth(widest, 'entry-headers-font');
      const colLabelW = col.sort === false ? headerLabelPx(col.label) : sortableHeaderPx(col.label);
      const colW = Math.max(maxColW, colLabelW);
      target.style.setProperty(`--group-col-${col.key}-w`, `${colW}px`);
      columnsW += colW;
    }
    const flexChildren = 2 + (anchorLabel ? 1 : 0) + columns.length;
    this._groupChromeWidth = 32 + rownumW + countW + anchorW + columnsW + 14 * flexChildren;
    this._groupMonoCh = monoCh;
    if (hints.maxTupleLanes) {
      const lane = 5 + badgeWidthPx(3) + CHAIN_GAP;
      const lanesW = Math.ceil((hints.maxTupleDisplayLen + hints.maxTupleLanes) * monoCh + hints.maxTupleLanes * lane);
      target.style.setProperty('--tuple-w', `${Math.max(lanesW, sortableHeaderPx('Entries'))}px`);
    }
    this._groupGlyphPx = measureAtomGlyphPx();
  }

  // Resolves null when the worker can't supply the rows; an empty list would download as
  // an empty file that looks like a good one.
  async exportRows() {
    // Name the in-flight run, not lastCompletedRunId(): mid-stream the latter points
    // at the prior run, whose snapshot the worker dropped, so the export silently empties.
    const runId = this._currentStreamRunId();
    const reply = await fetchWorkerAllRows(runId);
    return reply && this._exportable(reply);
  }

  _exportable({ tier, rows }) {
    if (tier === 'transform') return distinctEntryRows(rows);
    return tier === 'flat' ? rows.filter(r => !r.before) : rows;
  }

  // Flat and transform are corpus-sized, so both bound: a full fetch+format for a few
  // preview lines stalls. Grouped/tuple are few enough that exportRows stays cheap.
  async exportPreviewRows(n) {
    if (isMultiLaneTier(this.sortTier)) return await this.exportRows() ?? [];
    let rows = [];
    for (let size = n; rows.length < n; size *= 4) {
      const reply = await fetchWorkerRows(this._currentStreamRunId(), 0, size);
      if (!reply) return [];
      rows = this._exportable(reply);
      if (reply.rows.length < size) break;
    }
    return rows.slice(0, n);
  }

  exportRowCount() { return this._renderRowCount() - (this._view.repeats ?? 0); }

  // The match guard is load-bearing: the shipped answer resolves whatever target
  // rode this run's dispatch, so on a mismatch (the panel re-targeted between
  // dispatch and rebind) it names the wrong entry. Post-flip there's no local
  // corpus to fall back to, so a mismatch returns the not-found answer and the
  // panel reconciles on the next run's rebindEntry.
  _rebindAnswerApplies(norm, display) {
    const query = this._view.rebindQuery;
    const applies = !!query && query.norm === norm && (query.display ?? null) === (display ?? null);
    if (applies) rebindAnswersConsumed++;
    return applies;
  }

  resultHasEntry(wlEntry) {
    // Only the grouped tier searches its cached rows: the panel opens on a rendered, hence
    // cached, group. For the rest the worker ships the answer.
    if (!isMultiLaneTier(this.sortTier)) {
      if (this._rebindAnswerApplies(wlEntry.norm, wlEntry.display ?? null)) return this._view.rebindExists;
      return false;
    }
    for (const a of rowSetAtoms(this._cache.values())) {
      if (a.wlEntry === wlEntry) return true;
    }
    return false;
  }

  findResultEntry(norm, display) {
    if (!isMultiLaneTier(this.sortTier)) {
      if (this._rebindAnswerApplies(norm, display)) return this._view.rebindEntry;
      return null;
    }
    for (const a of rowSetAtoms(this._cache.values())) {
      if (a.wlEntry.norm === norm && a.wlEntry.display === display) return a.wlEntry;
    }
    return null;
  }
}

export function buildEntriesTablePanelHTML() {
  return `<div id="entries-table-panel">
      <div class="pipeline-spinner" aria-hidden="true"></div>
      <svg class="progress-ring" viewBox="0 0 36 36" aria-hidden="true">
        <circle class="progress-ring-track" cx="18" cy="18" r="16"></circle>
        <circle class="progress-ring-fill" cx="18" cy="18" r="16"></circle>
      </svg>
      <div id="vs-host"></div>
    </div>`;
}

export function setPipelineProgress(fraction) {
  const panel = document.getElementById('entries-table-panel');
  if (!panel) return;
  panel.classList.add('has-progress');
  panel.style.setProperty('--progress', String(Math.max(0, Math.min(1, fraction))));
}

export function resetPipelineProgress() {
  const panel = document.getElementById('entries-table-panel');
  if (!panel) return;
  panel.classList.remove('has-progress');
  panel.style.removeProperty('--progress');
}
