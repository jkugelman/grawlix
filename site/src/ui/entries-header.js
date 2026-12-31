'use strict';

// ─── Entries table header ──────────────────────────────────────────────────────

import { esc } from '../core/util.js';
import { normalizeParams } from '../engine/tools.js';
import { isGroupChain } from '../engine/executor.js';
import {
  activeGroupColumns, activeGroupAnchorLabel, activeToolColumn, sortAxes, chainSortTier,
  defaultSortFor, firstSortDir,
} from '../engine/sort.js';
import { isThemeColumn } from '../engine/theme-sort.js';
import { themeOpen } from '../data/themes.js';
import { AppView } from './app-view.js';
import { ToolStack } from './tool-stack.js';
import { positionMenu } from './components.js';
import { getEntriesScroller } from './rendering.js';
import { ScorePicker } from './score-picker.js';
import { EntryPanel } from './entry-panel.js';
import { measureMonoChPx, sortableHeaderPx } from './entry-row.js';

// An axis with no counterpart in the new tier maps across rather than
// snapping to the tier default, so a sort survives a tier round-trip. Count is
// the deliberate odd one: group-only with no real twin, it maps to Length
// one-way — a different thing, but it keeps a magnitude sort alive rather than
// silently dropping to the tier default when the group dissolves.
const SORT_AXIS_TIER_MAP = {
  'score': 'min-score', 'min-score': 'score', 'max-score': 'score',
  'length': 'min-length', 'min-length': 'length', 'max-length': 'length',
  'count': 'length',
};

// Order is load-bearing: the first surviving axis is the column's canonical
// pick, consumed far away as nextSortForColumn's ownedAxes[0].
const COLUMN_AXIS_CANDIDATES = {
  'col-entry':     ['entry'],
  'col-len':       ['length', 'min-length', 'max-length'],
  'col-score':     ['score', 'min-score', 'max-score'],
  'col-comment':   ['comment'],
  'group-count':   ['count'],
  'group-anchor':  ['entry', 'length', 'score'],
  // 'entry' is conditional: an anchor owns the entry axis, so the group branch
  // drops it from this column then (see buildEntryHeadersHTML) — else both columns
  // double-own it.
  'group-entries': ['entry', 'min-score', 'max-score', 'min-length', 'max-length'],
};
export function columnSortAxes(colKind, tierAxes) {
  return (COLUMN_AXIS_CANDIDATES[colKind] || []).filter(k => k in tierAxes);
}
export function nextSortForColumn(ownedAxes, curKey, curDir) {
  if (ownedAxes.includes(curKey)) return { key: curKey, dir: curDir === 'asc' ? 'desc' : 'asc' };
  return { key: ownedAxes[0], dir: firstSortDir(ownedAxes[0]) };
}

export function extendSortList(sortList, key, siblingAxes) {
  const list = sortList.map(s => ({ ...s }));
  const at = list.findIndex(s => s.key === key);
  if (at >= 0) { list[at].dir = list[at].dir === 'asc' ? 'desc' : 'asc'; return list; }
  // Swap, not stack, a sibling axis of the same column: a column shows one arrow,
  // so two of its axes active at once would render an ambiguous sort state.
  const sib = list.findIndex(s => siblingAxes.includes(s.key));
  if (sib >= 0) list[sib] = { key, dir: firstSortDir(key) };
  else list.push({ key, dir: firstSortDir(key) });
  return list;
}

// Run synchronously on stack mutation and URL load: the sort tier follows
// the stack, and settling it lazily in the async render let the URL builder
// read a stale axis. Derives the sort in effect from the user's pick, never from
// the previous effective sort, so a level the stack drops comes back when its
// axis does. A real cross-tier counterpart (Score ⇄ Min score) keeps the user's
// direction; a fallback to the tier default resets it too.
export function reconcileSort(stack) {
  const tier = chainSortTier(stack);
  const axes = sortAxes(tier, stack);
  const out = [];
  const seen = new Set();
  for (let { key, dir } of AppView.sortPicked ? AppView.sortPick : []) {
    if (isThemeColumn(key) && !themeOpen()) continue;
    if (!(key in axes)) {
      const mapped = SORT_AXIS_TIER_MAP[key];
      if (mapped && mapped in axes) key = mapped;
      else continue;   // no counterpart in this tier — drop this level
    }
    if (seen.has(key)) continue;   // a tier mapping can collapse two levels onto one
    seen.add(key);
    out.push({ key, dir });
  }
  if (!out.length) out.push(defaultSortFor(stack));
  AppView.setSortList(out);
  // The header is built from exactly the stack and the sort settled here, so resync
  // it here: result-driven rebuilds miss changes no result path flags (a tool column
  // coming or going, a dropped sort), leaving the header naming a sort the rows lack.
  rebuildEntryHeaders();
}

export const SortMenu = (() => {
  let el = null;
  let anchorBtn = null;
  let options = [];      // [{ key, label, active }]
  let cursor = 0;        // keyboard cursor index
  let extendMode = false;   // opened via a modifier-click → picks extend the sort
  let menuAxisKeys = [];    // the column's sibling axes, for extend's swap-not-stack

  function ensureElement() {
    if (el) return el;
    el = document.createElement('div');
    el.id = 'sort-menu';
    el.setAttribute('hidden', '');
    el.addEventListener('click', e => {
      const opt = e.target.closest('.sort-menu-opt');
      if (opt) commit(opt.dataset.key, false);
    });
    el.addEventListener('mousemove', e => {
      const opt = e.target.closest('.sort-menu-opt');
      if (opt) setCursor(parseInt(opt.dataset.i, 10), false);
    });
    document.body.appendChild(el);
    return el;
  }

  function isOpen() { return el && !el.hasAttribute('hidden'); }

  function open(trigger, axisKeys, extend = false) {
    ScorePicker.close();
    EntryPanel.close();
    extendMode = extend;
    menuAxisKeys = axisKeys;
    const stack = ToolStack.getStack();
    const tierAxes = sortAxes(chainSortTier(stack), stack);
    // Label by axis name (Min score / Max score), never the column label, or the
    // active sub-axis stops being distinguishable — the gap this menu exists to close.
    options = axisKeys
      .filter(k => k in tierAxes)
      .map(k => ({ key: k, label: tierAxes[k].label, active: AppView.sortList.some(s => s.key === k) }));
    if (!options.length) return;

    const menu = ensureElement();
    anchorBtn = trigger;
    cursor = Math.max(0, options.findIndex(o => o.active));
    menu.innerHTML = renderHTML();
    menu.removeAttribute('hidden');
    // The mobile bottom-sheet is pinned by CSS; inline coords would override it.
    if (window.matchMedia('(max-width: 759px)').matches) {
      menu.style.top = menu.style.left = '';
    } else {
      positionMenu(menu, trigger, { offset: 4 });
    }
    menu.querySelector('.menu-list')?.focus();
    syncCursor(false);

    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKeydown, true);
  }

  function close(refocusTrigger = false) {
    if (!el || el.hasAttribute('hidden')) return;
    const btn = anchorBtn;
    el.setAttribute('hidden', '');
    anchorBtn = null;
    options = [];
    extendMode = false;
    menuAxisKeys = [];
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onKeydown, true);
    if (refocusTrigger) btn?.focus();
  }

  function renderHTML() {
    const opts = options.map((o, i) => {
      const inList = AppView.sortList.find(s => s.key === o.key);
      const arrow = inList ? (inList.dir === 'asc' ? '↑' : '↓') : '';
      return `<li id="sort-menu-opt-${i}" class="sort-menu-opt" role="option" data-key="${esc(o.key)}" data-i="${i}"`
        + ` aria-selected="${o.active}"><span class="sort-menu-label">${esc(o.label)}</span>`
        + `<span class="sort-menu-arrow">${arrow}</span></li>`;
    }).join('');
    return `<div class="menu-header">Sort by</div>`
      + `<ul class="menu-list" role="listbox" aria-label="Sort by" tabindex="-1">${opts}</ul>`;
  }

  function setCursor(i, scroll = true) {
    if (i === cursor) return;
    cursor = i;
    syncCursor(scroll);
  }

  function syncCursor(scroll = true) {
    const lis = el.querySelectorAll('.sort-menu-opt');
    lis.forEach((li, j) => li.classList.toggle('active', j === cursor));
    if (scroll) lis[cursor]?.scrollIntoView({ block: 'nearest' });
    el.querySelector('.menu-list')
      ?.setAttribute('aria-activedescendant', lis[cursor]?.id ?? '');
  }

  function commit(key, keyboard) {
    const o = options.find(x => x.key === key);
    const kind = anchorBtn?.dataset.sortCol;
    const extend = extendMode;
    const siblings = menuAxisKeys;
    close();
    if (!o) return;
    const scroller = getEntriesScroller();
    if (extend) {
      scroller?.applySortList(extendSortList(AppView.sortList, key, siblings));
    } else {
      const next = nextSortForColumn([key], AppView.sortKey, AppView.sortDir);
      scroller?.applySort(next.key, next.dir);
    }
    // applySort rebuilds the header, replacing the trigger — refocus the new one
    // so keyboard focus isn't dropped to <body>.
    if (keyboard && kind) document.querySelector(`.sticky-stack [data-sort-col="${CSS.escape(kind)}"]`)?.focus();
  }

  function onDocMouseDown(e) {
    if (!isOpen()) return;
    if (el.contains(e.target) || (anchorBtn && anchorBtn.contains(e.target))) return;
    close();
  }

  function onKeydown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      case 'Escape':    e.preventDefault(); close(true); break;
      case 'ArrowDown': e.preventDefault(); setCursor(Math.min(options.length - 1, cursor + 1)); break;
      case 'ArrowUp':   e.preventDefault(); setCursor(Math.max(0, cursor - 1)); break;
      case 'Home':      e.preventDefault(); setCursor(0); break;
      case 'End':       e.preventDefault(); setCursor(options.length - 1); break;
      case 'Enter':
      case ' ':         e.preventDefault(); commit(options[cursor]?.key, true); break;
    }
  }

  return { open, close, isOpen };
})();

// One header set for every chain shape — the Entry / Length / Score columns
// describe what each atom *line* contains, not the row as a whole, so they
// stay constant whether a row has one atom or many. Comment / Source surface
// on every chain shape when the viewport has room (gated by media query).
export function buildEntryHeadersHTML() {
  const stack = ToolStack.getStack();
  const tier = chainSortTier(stack);
  const tierAxes = sortAxes(tier, stack);
  const sortList = AppView.sortList;
  const hdr = (label, ownedAxes, colKind) => {
    if (!ownedAxes.length) return esc(label);
    const pos = sortList.findIndex(s => ownedAxes.includes(s.key));
    const active = pos >= 0;
    const asc = active && sortList[pos].dir === 'asc';
    const arrow = active ? (asc ? ' ↑' : ' ↓') : '';
    const ranked = active && sortList.length > 1;
    const badge = ranked ? `<span class="sort-rank">${pos + 1}</span>` : '';
    const state = active ? (asc ? ', ascending' : ', descending') : '';
    const rankAria = ranked ? `, sort priority ${pos + 1}` : '';
    const aria = ownedAxes.length > 1
      ? ` aria-haspopup="listbox" aria-label="Sort by ${esc(label)}"`
      : ` aria-label="Sort by ${esc(label)}${state}${rankAria}"`;
    return `<span class="col-sort" data-sort-axes="${ownedAxes.join(' ')}" data-sort-col="${esc(colKind)}"`
      + ` role="button" tabindex="0"${aria}>${esc(label)}${arrow}${badge}</span>`;
  };
  const themeHeads = themeOpen() ? `<span class="col-rate">${hdr('Rating', ['rating'], 'col-rate')}</span>
      <span class="col-tags">${hdr('Tag', ['tag'], 'col-tags')}</span>
      <span class="col-clue">${hdr('Clue', ['clue'], 'col-clue')}</span>` : '';
  if (tier === 'tuple') {
    return `<div class="group-headers tuple-headers entry-headers-font">
      <span class="group-rownum"></span>
      <span class="group-entries-label">${hdr('Entries', columnSortAxes('group-entries', tierAxes), 'group-entries')}</span>
      ${themeHeads}
    </div>`;
  }
  if (isGroupChain(stack)) {
    const cols = activeGroupColumns(stack);
    const anchorLabel = activeGroupAnchorLabel(stack);
    const countInner  = hdr('Count', columnSortAxes('group-count', tierAxes), 'group-count');
    const anchorInner = anchorLabel ? hdr(anchorLabel, columnSortAxes('group-anchor', tierAxes), 'group-anchor') : null;
    const anchorHeader = anchorInner != null ? `<span class="group-anchor">${anchorInner}</span>` : '';
    const colHeaders = cols.map(c => {
      const owned = (c.sort !== false && c.key in tierAxes) ? [c.key] : [];
      return `<span class="group-col" data-col="${esc(c.key)}">${hdr(c.label, owned, c.key)}</span>`;
    }).join('');
    // An anchor owns the entry axis, so the Entries column drops it (keeping just
    // its min/max-score axes) to avoid both columns offering an Entry sort.
    const entriesAxes = anchorLabel
      ? columnSortAxes('group-entries', tierAxes).filter(k => k !== 'entry')
      : columnSortAxes('group-entries', tierAxes);
    return `<div class="group-headers entry-headers-font">
      <span class="group-rownum"></span>
      <span class="group-count">${countInner}</span>
      ${anchorHeader}
      ${colHeaders}
      <span class="group-entries-label">${hdr('Entries', entriesAxes, 'group-entries')}</span>
    </div>`;
  }
  const toolCol = activeToolColumn(stack);
  return `<div class="entry-headers entry-headers-font">
      <span></span>
      <span class="col-entry">${hdr('Entry', columnSortAxes('col-entry', tierAxes), 'col-entry')}</span>
      <span class="col-len">${hdr('Length', columnSortAxes('col-len', tierAxes), 'col-len')}</span>
      <span class="col-score">${hdr('Score', columnSortAxes('col-score', tierAxes), 'col-score')}</span>
      ${toolCol ? `<span class="col-tool">${hdr(toolCol.label, toolCol.key in tierAxes ? [toolCol.key] : [], 'col-tool')}</span>` : ''}
      <span class="col-comment">${hdr('Comment', columnSortAxes('col-comment', tierAxes), 'col-comment')}</span>
      <span class="col-source">Sources</span>
      ${themeHeads}
    </div>`;
}

export function onSortHeaderActivate(e) {
  const cell = e.target.closest('[data-sort-axes]');
  if (!cell) return;
  if (e.type === 'keydown') {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
  }
  const extend = e.shiftKey || e.ctrlKey || e.altKey || e.metaKey;
  const owned = cell.dataset.sortAxes.split(' ');
  if (owned.length > 1) {
    SortMenu.open(cell, owned, extend);
    return;
  }
  const scroller = getEntriesScroller();
  if (extend) {
    scroller?.applySortList(extendSortList(AppView.sortList, owned[0], owned));
  } else {
    const { key, dir } = nextSortForColumn(owned, AppView.sortKey, AppView.sortDir);
    scroller?.applySort(key, dir);
  }
  // applySort rebuilds the header, destroying the activated cell — refocus its
  // replacement so keyboard focus isn't silently dropped to <body>.
  if (e.type === 'keydown') document.querySelector(`.sticky-stack [data-sort-col="${CSS.escape(cell.dataset.sortCol)}"]`)?.focus();
}

let toolColMeter = null;
export function toolCellHTML(value) {
  if (!toolColMeter) return `<span class="atom-tool">${esc(value)}</span>`;
  const { label, steps } = toolColMeter;
  if (typeof value === 'string') {
    return `<span class="atom-tool tool-meter tool-meter--special" role="img" aria-label="${esc(label)}: ${esc(value)}">`
      + '<i></i>'.repeat(steps) + '</span>';
  }
  const level = Number(value) || 0;
  return `<span class="atom-tool tool-meter" data-level="${level}" role="img" aria-label="${esc(label)} ${level} of ${steps}">`
    + '<i class="on"></i>'.repeat(level) + '<i></i>'.repeat(steps - level) + '</span>';
}

// The grid's tool track and the header's tool cell must switch together: either
// one alone wraps a header cell onto a second line until the next result lands.
export function applyToolColumnLayout() {
  const target = document.getElementById('detail-panel');
  if (!target) return;
  const col = activeToolColumn(ToolStack.getStack());
  toolColMeter = col?.meter ? { label: col.label, steps: col.meter } : null;
  target.classList.toggle('has-tool-col', !!col);
  if (!col) return;
  const contentW = Math.ceil(col.width(normalizeParams(col.row.params, col.row.def.params)) * measureMonoChPx()) + 1;
  target.style.setProperty('--toolcol-w', `${Math.max(contentW, sortableHeaderPx(col.label))}px`);
}

// rerenderRows rebuilds only the tool rows, so a stack edit that flips chain
// rows ⇄ group rows leaves the column headers stale until this runs.
export function rebuildEntryHeaders() {
  applyToolColumnLayout();
  const el = document.querySelector('.sticky-stack .entry-headers, .sticky-stack .group-headers');
  if (!el) return;
  const html = buildEntryHeadersHTML();
  if (el._builtHTML === html) return;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const fresh = tpl.content.firstElementChild;
  fresh._builtHTML = html;
  el.replaceWith(fresh);
}
