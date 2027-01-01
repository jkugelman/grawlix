'use strict';

// ─── Theme columns ────────────────────────────────────────────────────────────
// The open theme's own columns, right of the ratings: their cells and headings, and adding,
// renaming, moving and deleting them. When they don't all fit they scroll sideways together,
// and everything through Rating stays put.

import { esc, pluralize } from '../core/util.js';
import {
  fillCells, themeColumns, cellCounts, isProse, setCells, rowOf, addColumn, renameColumn, moveColumn, deleteColumn,
} from '../data/themes.js';
import { cellsOf, entryThemeRow, themeRowLabel } from '../engine/theme-rows.js';
import { displayOf } from '../engine/norm.js';
import { AppView } from './app-view.js';
import { announce } from './announce.js';
import { buildMenuCaretHTML, toggleMenu } from './components.js';
import { buildTipAttrs } from './control-tip.js';
import { showConfirm } from './dialogs/confirm.js';
import { headerLabelPx, measureTextWidth } from './entry-row.js';
import { rebuildEntryHeaders } from './entries-header.js';
import { FloatField } from './float-field.js';
import { getEntriesScroller } from './rendering.js';
import { offerUndo } from './rating.js';

const GAP = 14, SQUEEZED_W = 150, WIDEST = 700, LEAST_W = 70;
const MEASURED = 20;

// ── Drawing ──

export const buildCellsHTML = kept => {
  const cells = cellsOf(kept);
  return themeColumns().map(({ id, name }, i) => `<span class="theme-cell" data-col="${esc(id)}">`
    + (cells[id] ? `<span class="cell-text">${esc(cells[id])}</span>` : `<span class="mark-add" aria-hidden="true" title="${esc(name)}">Add${i ? '' : '<kbd>C</kbd>'}</span>`) + '</span>').join('');
};

export const buildColumnHeadsHTML = hdr => `<span class="cols"><span class="cols-in">${themeColumns().map(({ id, name }) =>
  `<span class="col-own" data-col="${esc(id)}">${hdr(name, [id], id)}<button type="button" class="col-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(name)} column"${buildTipAttrs('Fill, rename, move or delete')}>${buildMenuCaretHTML()}</button></span>`).join('')}</span></span>
  <button type="button" class="col-add" aria-label="Add a column"${buildTipAttrs('Add a column')}>+</button>`;

const headOf = id => document.querySelector(`.sticky-stack .col-own[data-col="${CSS.escape(id)}"]`);

function widthsOf({ id, name }) {
  const head = headerLabelPx(`${name} ↓`) + 26;
  const longest = [...cellCounts(id).keys()].sort((a, b) => b.length - a.length).slice(0, MEASURED);
  const widest = Math.max(head, LEAST_W, ...longest.map(v => measureTextWidth(v, 'theme-cell') + 4));
  return { least: Math.ceil(Math.max(head, Math.min(widest, SQUEEZED_W))), most: Math.ceil(Math.min(widest, WIDEST)) };
}

let bar, scrolled = 0;

export function layoutColumns() {
  const panel = document.getElementById('detail-panel'), columns = themeColumns();
  if (!panel || !columns.length) { if (bar) bar.hidden = true; return; }
  const widths = columns.map(widthsOf);
  const least = widths.reduce((n, w) => n + w.least, GAP * (widths.length - 1));
  panel.style.setProperty('--cols', widths.map(w => `minmax(${w.least}px, ${Math.max(w.least, w.most)}px)`).join(' '));
  panel.style.setProperty('--cols-least', `${least}px`);
  placeBar(least);
}

function placeBar(least = parseFloat(document.getElementById('detail-panel')?.style.getPropertyValue('--cols-least'))) {
  const cols = document.querySelector('.sticky-stack .cols'), at = cols?.getBoundingClientRect();
  const over = !!at?.width && least > at.width + 1;
  bar.hidden = !over;
  if (over) {
    Object.assign(bar.style, { left: `${at.left}px`, width: `${at.width}px` });
    bar.firstElementChild.style.width = `${least}px`;
  }
  scrollTo(over ? bar.scrollLeft : 0);
}

function scrollTo(x) {
  if (x === scrolled) return;
  scrolled = x;
  document.getElementById('detail-panel')?.style.setProperty('--cols-x', `${x}px`);
}

function reveal(id) {
  const at = headOf(id)?.getBoundingClientRect(), view = headOf(id)?.closest('.cols').getBoundingClientRect();
  if (!at || bar.hidden) return;
  if (at.left < view.left) bar.scrollLeft -= view.left - at.left;
  else if (at.right > view.right) bar.scrollLeft += Math.min(at.right - view.right, at.left - view.left);
  scrollTo(bar.scrollLeft);
}

// ── Typing in a cell ──

// `rows` all get what's typed. `rowEl` is the one typed in, and holds `row`.
export function editCell(rows, row, rowEl, id = themeColumns()[0]?.id) {
  const column = themeColumns().find(c => c.id === id);
  if (!column) return;
  reveal(id);
  const scroller = getEntriesScroller(), results = pluralize(rows.length, 'result', 'results');
  FloatField.open({
    anchor: () => rowEl.querySelector(`.theme-cell[data-col="${CSS.escape(id)}"]`),
    value: cellsOf(rowOf(row))[id] ?? '',
    label: `${column.name} for ${rows.length > 1 ? results : themeRowLabel(row)}`,
    placeholder: column.name,
    suggestions: () => (isProse(id) ? [] : cellCounts(id)),
    onType: text => { if (rows.length > 1) scroller.previewCells(id, text); },
    onClose: () => scroller.refreshRatings(),
    save: async value => {
      const undo = await setCells(rows, id, value);
      if (undo && rows.length > 1) offerUndo(`${value ? 'Set' : 'Cleared'} <b>${esc(column.name)}</b> on ${results}`, undo);
    },
    next: by => {
      const columns = themeColumns(), to = columns[columns.findIndex(c => c.id === id) + by];
      if (to) editCell(rows, row, rowEl, to.id);
    },
  });
}

// ── Changing the columns ──

function typeName(anchor, value, save) {
  FloatField.open({ anchor, value, label: 'Column name', placeholder: 'Column name', save: name => { if (name) save(name); } });
}

const rename = id => typeName(() => headOf(id), themeColumns().find(c => c.id === id).name, name => renameColumn(id, name));

export function createColumn(name) {
  const { id } = addColumn(name);
  reveal(id);
  announce('theme', `Added ${name}`);
  return id;
}

function add() {
  bar.scrollLeft = bar.scrollWidth;
  typeName(() => document.querySelector('.sticky-stack .col-add'), '', createColumn);
}

export async function removeColumn(id) {
  const { name } = themeColumns().find(c => c.id === id);
  const count = [...cellCounts(id).values()].reduce((a, n) => a + n, 0);
  const html = `Delete the <strong>${esc(name)}</strong> column?<br>You’ll lose what you typed in it for ${pluralize(count, 'result', 'results')}.`;
  if (count && !await showConfirm('', { confirmText: 'Delete', html })) return;
  const undo = deleteColumn(id);
  if (AppView.sortList.some(s => s.key === id)) {
    const rest = AppView.sortList.filter(s => s.key !== id);
    getEntriesScroller()?.applySortList(rest.length ? rest : [{ key: 'rating', dir: 'desc' }]);
  }
  offerUndo(`Deleted the <b>${esc(name)}</b> column`, undo);
}

// ── Filling from the tools' results ──

const FILLS = { made: 'Changed word', matched: 'Matched letters' };

function buildFillHTML() {
  const picks = getEntriesScroller()?.selectedPicks() ?? [];
  const items = Object.entries(FILLS).flatMap(([what, label]) => {
    const example = picks.find(p => p[what])?.[what];
    return example ? `<button type="button" role="menuitem" data-fill="${what}">${label}<small>${esc(example)}</small></button>` : [];
  });
  return items.length ? `<div class="split-btn-menu-header">Fill ${pluralize(picks.length, 'selected result', 'selected results')}</div>${items.join('')}<div class="theme-menu-line" role="separator"></div>` : '';
}

async function fill(id, what) {
  const picks = getEntriesScroller().selectedPicks().filter(p => p[what]);
  const undo = await fillCells(picks, id, p => entryThemeRow(displayOf(p)), p => p[what]);
  getEntriesScroller().sizer.focus({ preventScroll: true });
  if (undo) offerUndo(`Filled <b>${esc(themeColumns()[indexOf(id)].name)}</b> on ${pluralize(picks.length, 'result', 'results')}`, undo);
}

const MENU = { rename, left: id => moveBy(id, -1), right: id => moveBy(id, 1), remove: removeColumn };
const indexOf = id => themeColumns().findIndex(c => c.id === id);
const moveBy = (id, by) => moveColumn(id, indexOf(id) + by);

// ── Dragging a heading ──

function startDrag(e, head) {
  const id = head.dataset.col, from = e.clientX;
  const line = document.getElementById('col-drop');
  let to = null, chip = null;
  const move = ev => {
    if (!chip && Math.abs(ev.clientX - from) < 5) return;
    if (!chip) { chip = line.nextElementSibling; chip.textContent = themeColumns()[indexOf(id)].name; line.hidden = chip.hidden = false; }
    const heads = [...document.querySelectorAll('.sticky-stack .col-own')].map(el => el.getBoundingClientRect());
    to = heads.filter(r => ev.clientX > (r.left + r.right) / 2).length;
    const view = document.querySelector('.sticky-stack .cols').getBoundingClientRect();
    const x = to < heads.length ? heads[to].left - GAP / 2 : heads.at(-1).right + GAP / 2;
    Object.assign(line.style, { left: `${Math.max(view.left - 4, Math.min(x, view.right + 2))}px`, top: `${view.top}px` });
    Object.assign(chip.style, { left: `${ev.clientX - 20}px`, top: `${view.top}px` });
  };
  const stop = ev => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', stop);
    document.removeEventListener('pointercancel', stop);
    line.hidden = line.nextElementSibling.hidden = true;
    if (!chip) return;
    // The press was a drag, so its click mustn't sort too.
    const swallow = c => c.stopImmediatePropagation();
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true));
    const at = indexOf(id);
    if (ev.type === 'pointerup' && to !== at && to !== at + 1) moveColumn(id, to > at ? to - 1 : to);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', stop);
  document.addEventListener('pointercancel', stop);
}

export function mountThemeColumns() {
  document.body.insertAdjacentHTML('beforeend', `<div id="cols-scroll" aria-hidden="true" hidden><div></div></div>
    <div id="col-drop" hidden></div><div id="col-chip" class="entry-headers-font" hidden></div>
    <div class="split-btn-menu choice-menu col-menu" popover="manual" role="menu" aria-label="Column"></div>`);
  bar = document.getElementById('cols-scroll');
  bar.addEventListener('scroll', () => scrollTo(bar.hidden ? 0 : bar.scrollLeft));
  window.addEventListener('resize', () => placeBar());
  document.addEventListener('wheel', e => {
    const x = e.deltaX || (e.shiftKey ? e.deltaY : 0);
    if (bar.hidden || Math.abs(x) < Math.abs(e.shiftKey ? 0 : e.deltaY) || !e.target.closest?.('#detail-panel')) return;
    e.preventDefault();
    bar.scrollLeft += x;
  }, { passive: false });

  const menu = document.querySelector('.col-menu');
  let menuFor = null;
  menu.addEventListener('click', e => {
    const { do: action, fill: what } = e.target.closest('button')?.dataset ?? {};
    if (what) fill(menuFor, what);
    else if (action) MENU[action](menuFor);
  });
  document.addEventListener('click', e => {
    if (e.target.closest?.('.col-add')) { add(); return; }
    const btn = e.target.closest?.('.col-menu-btn');
    if (!btn) return;
    menuFor = btn.closest('.col-own').dataset.col;
    const at = indexOf(menuFor), item = (action, label, off) => `<button type="button" role="menuitem" data-do="${action}"${off ? ' disabled' : ''}>${label}</button>`;
    menu.innerHTML = buildFillHTML() + item('rename', 'Rename') + item('left', 'Move left', !at) + item('right', 'Move right', at === themeColumns().length - 1) + item('remove', 'Delete column');
    toggleMenu(menu, btn, { align: 'right', offset: 6 });
  });
  document.addEventListener('pointerdown', e => {
    const head = e.button === 0 && e.target.closest?.('.col-own .col-sort');
    if (head && e.pointerType === 'mouse') startDrag(e, head.closest('.col-own'));
  });
}

export function refreshColumns() {
  rebuildEntryHeaders();
  layoutColumns();
}
