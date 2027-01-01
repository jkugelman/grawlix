'use strict';

// ─── App view ─────────────────────────────────────────────────────────────────

import { MERGED_ID } from '../core/constants.js';
import { parseRanges } from '../engine/range.js';
import { lsSave, lsDel } from '../data/storage.js';
import { defaultScoreRange } from '../data/serialize.js';
import { ToolStack } from './tool-stack.js';
import { markInvalid } from './focus.js';
import { repositionAllHistogramRects } from './histogram-view.js';
import { reconcileSort } from './entries-header.js';
import { chainSortTier, defaultSortFor } from '../engine/sort.js';
import { getEntriesScroller } from './rendering.js';
import { collecting, currentTheme, updateTheme } from '../data/themes.js';

export const scopeKey = scope => scope === MERGED_ID ? MERGED_ID : scope.dbKey;

let _navigate = () => {};
export function configureAppView({ navigate }) { _navigate = navigate; }

export function activeScoreRange() { return AppView.scoreRange; }

// '' whenever the filter is inert, so a disabled control can't reach the worker: the
// value stays in the URL and in the field, and every downstream consumer — rows,
// counts, histogram — sees no filter at all rather than a greyed one still biting.
export function activeLengthRange() { return lengthFilterDisabled() ? '' : AppView.lengthRange; }

// A tuple's lanes are simultaneous — one solution needs all of them — so no reading of
// "is this row 7 letters" holds. Derived from the stack, not the worker's laneKind, so
// the control greys the moment the tool is added rather than a run later.
export function lengthFilterDisabled() {
  return chainSortTier(ToolStack.shownStack()) === 'tuple';
}

export function normalizeRangeInput(value, inputId) {
  const trimmed = (value || '').trim();
  const intervals = trimmed === '' ? null : parseRanges(trimmed);
  const inp = document.getElementById(inputId);
  if (inp) markInvalid(inp, trimmed !== '' && intervals === null);
  return (trimmed && intervals) ? trimmed : '';
}

export const AppView = (() => {
  // View-private state. Read externally via the getters in the returned
  // object; written either through the handlers below or through
  // `applyURLState` (Router) / `restoreScoreRange` (boot). The sort is two
  // lists: `pick`, what the user chose (a header click or the URL), and
  // `list`, what's in effect — the pick reconciled against the current
  // stack (`reconcileSort`), so an axis the stack lacks for a while returns
  // with the tool instead of being forgotten.
  // Search query / match mode are *not* here — they live in the permanent
  // Search bar's ToolStack row params; the getters below read them from it.
  let _scoreRange      = '';
  let _lengthRange     = '';
  // `picked` is false until a header click or a URL `sort=`: an unpicked sort follows
  // the stack's default, so a tool with a default sort of its own can apply it.
  const newSort = (pick, picked) => ({ list: pick, pick, picked });
  const _results = newSort([{ key: 'entry', dir: 'asc' }], false);
  let _collection = null;
  function sorting() {
    if (!collecting()) return _results;
    const { id, sort } = currentTheme();
    if (_collection?.id !== id) _collection = { id, ...newSort(copySort(sort ?? [{ key: 'rating', dir: 'desc' }]), true) };
    return _collection;
  }

  function show() {
    // Reposition once the bars are laid out: rect positioning reads live
    // offsetLeft/offsetWidth, and a write before layout would silently bake a
    // 0-based position into the saved rect.
    repositionAllHistogramRects();
  }

  function onScoreRange(value) {
    _scoreRange = normalizeRangeInput(value, 'score-range-input');
    persistScoreRange();
    getEntriesScroller()?.setScoreRange(_scoreRange);
    repositionAllHistogramRects();
  }

  // URL-backed, not localStorage-backed like the score range: a length is a query
  // ("what fits this slot"), not a standing preference, and it means the same thing on
  // any setup — see design.md § Out of scope for the URL.
  function onLengthRange(value) {
    _lengthRange = normalizeRangeInput(value, 'length-range-input');
    _navigate();
    getEntriesScroller()?.setLengthRange(activeLengthRange());
  }

  function clearRanges() {
    onScoreRange('');
    onLengthRange('');
    for (const id of ['score-range-input', 'length-range-input']) document.getElementById(id).value = '';
    refreshScoreRangeButtons();
  }

  function restoreLengthRange(range) { _lengthRange = range; }

  // Stores '' too (not lsDel on blank): absence means "apply the default", so a
  // cleared filter must persist explicitly or reload re-applies it. See restoreScoreRange.
  function persistScoreRange() {
    lsSave('scoreRange', _scoreRange);
  }

  // Reset drops the stored key (not lsSave) so an untouched user keeps following
  // defaultScoreRange(); persisting the value would freeze them if the default moves.
  function resetScoreRange() {
    _scoreRange = defaultScoreRange();
    lsDel('scoreRange');
    getEntriesScroller()?.setScoreRange(_scoreRange);
    repositionAllHistogramRects();
  }
  // No filter call in either write — the scroller re-applies sort itself; these
  // just hold the source of truth the getters and URL read.
  const copySort = list => list.length ? list.map(s => ({ ...s })) : [{ key: 'entry', dir: 'asc' }];
  const pickFor = (sorts, list, picked) => Object.assign(sorts, { pick: copySort(list), list: copySort(list), picked });
  function pickSortList(list) {
    pickFor(sorting(), list, true);
    if (collecting()) updateTheme(currentTheme().id, { sort: copySort(list) });
  }
  function setSortList(list) { sorting().list = copySort(list); }

  // Bulk-apply URL sort state at boot, after Router has set the tool stack.
  // legacyDir carries an old `sort-dir=` that arrived with no `sort=` — the
  // default axis at that direction — so an old shared link keeps its direction.
  function applyURLState({ sortList, legacyDir }) {
    const stack = ToolStack.getStack();
    if (sortList && sortList.length) pickFor(_results, sortList, true);
    else if (legacyDir) pickFor(_results, [{ key: defaultSortFor(stack).key, dir: legacyDir }], true);
    else pickFor(_results, [defaultSortFor(stack)], false);
    reconcileSort(ToolStack.shownStack());
  }

  // Score-range is the lone state field that's localStorage-backed — a single
  // global filter (a standing preference, not a shared URL parameter — see
  // design.md § Out of scope for the URL). Boot hands the validated range here.
  function restoreScoreRange(range) { _scoreRange = range; }

  return {
    show,
    onScoreRange, resetScoreRange,
    onLengthRange, restoreLengthRange, clearRanges,
    pickSortList, setSortList, applyURLState, restoreScoreRange,
    get searchQuery()     { return ToolStack.getSearchBarRow().params.pattern || ''; },
    get scoreRange()      { return _scoreRange; },
    get lengthRange()     { return _lengthRange; },
    get sortKey()         { return sorting().list[0].key; },
    get sortDir()         { return sorting().list[0].dir; },
    get sortList()        { return sorting().list.map(s => ({ ...s })); },
    get sortPick()        { return sorting().pick.map(s => ({ ...s })); },
    get sortPicked()      { return sorting().picked; },
    get resultsSort()     { return _results.list; },
  };
})();

// ─── Score-range clear / reset button ─────────────────────────────────────────

function scoreRangeButtonMode(value) {
  return (value || '').trim() === defaultScoreRange() ? 'clear' : 'reset';
}

export function buildScoreRangeButtonHTML(value) {
  const reset = scoreRangeButtonMode(value) === 'reset';
  const label = reset ? `Reset to ${defaultScoreRange()}` : 'Clear';
  return `<button type="button" class="score-range-btn" data-mode="${reset ? 'reset' : 'clear'}" tabindex="-1"` +
    ` title="${label}" aria-label="${label}">` +
    `<svg width="10" height="10" aria-hidden="true"><use href="#icon-${reset ? 'reset' : 'x'}"/></svg></button>`;
}

export function syncScoreRangeButton(input) {
  const btn = input.closest('.clearable-input')?.querySelector('.score-range-btn');
  if (!btn) return;
  const reset = scoreRangeButtonMode(input.value) === 'reset';
  const label = reset ? `Reset to ${defaultScoreRange()}` : 'Clear';
  btn.dataset.mode = reset ? 'reset' : 'clear';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.querySelector('use').setAttribute('href', `#icon-${reset ? 'reset' : 'x'}`);
}

export function refreshScoreRangeButtons() {
  document.querySelectorAll('#score-range-input').forEach(syncScoreRangeButton);
}

export function mountScoreRangeControl() {
  document.addEventListener('input', e => {
    if (e.target.id === 'score-range-input') syncScoreRangeButton(e.target);
  });
  document.addEventListener('click', e => {
    const btn = e.target.closest('.score-range-btn');
    if (!btn) return;
    const input = btn.closest('.clearable-input').querySelector('input');
    if (btn.dataset.mode === 'reset') {
      AppView.resetScoreRange();
      input.value = AppView.scoreRange;
    } else {
      AppView.onScoreRange('');
      input.value = '';
    }
    input.focus();
    syncScoreRangeButton(input);
  });
}
