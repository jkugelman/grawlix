'use strict';

// ─── Theme menus ──────────────────────────────────────────────────────────────
// The Ratings and Columns menus on the theme bar. Both pick which results show; Columns also
// adds, renames, reorders and deletes the theme's columns. Each column folds to one line.

import { esc } from '../core/util.js';
import {
  isHidden, levelCounts, ratingLevels, showLevel, showOnlyLevel, showAllLevels,
  themeColumns, columnFilter, showCells, showOnlyCells, showAllCells, renameColumn, moveColumn, BLANK, FILLED,
} from '../data/themes.js';
import {
  toggleMenu, isMenuOpen, closeMenus, placeOpenMenu, buildMenuCaretHTML, buildTrashIconHTML, buildDragHandleHTML, makeReorderable,
} from './components.js';
import { keepFocus, moveFocus } from './focus.js';
import { buildFaceHTML, levelLabel } from './rating.js';
import { createColumn, removeColumn } from './theme-columns.js';

const COLUMNS_ICON = '<svg class="note-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4.500h18v15H3zM9 4.500v15M15 4.500v15"/></svg>';

// ── The buttons ──

const levelName = n => (n ? buildFaceHTML(n) : 'Unrated');

const buildLevelHTML = (rating, on) => `<span class="bar-level${on ? '' : ' hides'}">${buildFaceHTML(rating)}</span>`;

function buildUpHTML() {
  const all = ratingLevels().filter(n => n > 0), shown = all.filter(n => !isHidden(n)), lowest = shown.at(-1);
  const gaps = shown.length < all.filter(n => n >= lowest).length;
  return buildLevelHTML(lowest ?? 1, shown.length > 0)
    + (gaps ? `<span class="theme-bar-subset">${shown.length} of ${all.length}</span>` : '');
}

const buildShownHTML = () => buildLevelHTML(-1, !isHidden(-1)) + buildLevelHTML(0, !isHidden(0)) + buildUpHTML();

const columnsNow = () => themeColumns().map(c => ({ ...c, ...columnFilter(c.id) }));
const shownCount = c => c.values.filter(v => v.shown).length;
const isFiltering = c => !!c.values && (!c.blank || shownCount(c) < c.values.length);

function shownLabel(c) {
  if (!c.values) return 'Empty';
  const shown = shownCount(c), total = c.values.length;
  if (shown === total) return c.blank ? 'All' : 'Filled in';
  if (!shown) return c.blank ? 'Blank' : 'None';
  return `${shown + c.blank} of ${total + 1}`;
}

const isOff = btn => btn.getAttribute('aria-disabled') === 'true';

export function paintFilterButtons(ratingsBtn, columnsBtn, off) {
  const by = columnsNow().filter(isFiltering);
  ratingsBtn.innerHTML = buildShownHTML() + buildMenuCaretHTML();
  describe(ratingsBtn, 'Show ratings', ratingLevels().map(n => [levelLabel(n), !isHidden(n)]));
  columnsBtn.innerHTML = `${COLUMNS_ICON}<span class="theme-bar-label">Columns</span>`
    + (by.length ? `<span class="theme-bar-subset">${by.length > 1 ? by.length : esc(by[0].name)}</span>` : '') + buildMenuCaretHTML();
  columnsBtn.classList.toggle('filtering', by.length > 0);
  describe(columnsBtn, 'Filter, add or change columns', [], by.map(c => `${c.name}: ${shownLabel(c)}`));
  for (const btn of [ratingsBtn, columnsBtn]) btn.setAttribute('aria-disabled', String(off));
}

function describe(btn, what, states, filters = []) {
  const [shown, hidden] = [true, false].map(on => states.filter(s => s[1] === on).map(s => s[0]).join(', '));
  const lines = [what, ...(hidden ? [`Showing ${shown || 'nothing'}`, `Hiding ${hidden}`] : filters.length ? [] : ['Showing all']), ...filters];
  btn.dataset.tip = what;
  btn.setAttribute('aria-label', lines.join('. '));
}

// ── The menu ──

let menu, drawn;
let menuFor = null;   // the button that opened it
let unfolded = null;  // the id of the one column whose values show
let query = '';       // typed to narrow those down
let naming = null;    // { id, text } while a column's name is typed; a new one has no id
const SEARCH_FROM = 9;

const forColumns = () => menuFor.matches('.theme-bar-columns');

const filterItem = (key, on, label, count, name, alone) =>
  `<div class="theme-filter-row" role="none"><button type="button" role="menuitemcheckbox" aria-checked="${on}" data-key="${esc(key)}">${label}<small>${count ? count.toLocaleString() : ''}</small></button>`
  + `<button type="button" class="menu-aside" role="menuitem" tabindex="-1" data-just="${alone ? 'all' : 'only'}" data-key="${esc(key)}" aria-label="${alone ? 'Show all' : `Show only ${esc(name)}`}">${alone ? 'all' : 'only'}</button></div>`;

function buildRatingsHTML() {
  const counts = levelCounts(), levels = ratingLevels(), one = levels.filter(n => !isHidden(n)).length === 1;
  return '<div class="split-btn-menu-header">Show ratings</div>'
    + levels.map(n => filterItem(`level:${n}`, !isHidden(n), levelName(n), counts.get(n), levelLabel(n), one && !isHidden(n))).join('');
}

function buildValuesHTML(c) {
  const { id, values, blank } = c, one = !blank && shownCount(c) === 1;
  const found = values.filter(v => v.value.toLowerCase().includes(query.trim().toLowerCase()));
  return found.map(v => filterItem(`cell:${id}:${v.value}`, v.shown, `<span class="theme-filter-value" title="${esc(v.value)}">${esc(v.value)}</span>`, v.count, v.value, one && v.shown)).join('')
    || '<p>No matches</p>';
}

function buildChoicesHTML(c) {
  if (!c.values) return '<p>Nothing typed in it yet</p>';
  const shown = shownCount(c), filled = shown === c.values.length || (shown ? 'mixed' : false);
  return filterItem(`cell:${c.id}:${FILLED}`, filled, 'Filled in', c.filled, 'filled in', filled === true && !c.blank) + filterItem(`cell:${c.id}:${BLANK}`, c.blank, 'Blank', 0, 'blank', c.blank && !shown)
    + (c.values.length >= SEARCH_FROM ? `<input type="text" class="menu-search" aria-label="Find in ${esc(c.name)}" placeholder="Find" value="${esc(query)}" autocomplete="off" autocapitalize="off" spellcheck="false">` : '')
    + `<div class="theme-filter-values" role="group" aria-label="Values">${buildValuesHTML(c)}</div>`;
}

const buildNameHTML = () =>
  `<input type="text" class="menu-naming" aria-label="Column name" placeholder="Column name" value="${esc(naming.text)}" autocomplete="off" spellcheck="false">`;

function buildColumnHTML(c, movable) {
  const open = c.id === unfolded, key = esc(c.id);
  const line = naming?.id === c.id ? buildNameHTML()
    : `<button type="button" class="theme-filter-column${isFiltering(c) ? ' filtering' : ''}" role="menuitem" aria-expanded="${open}" data-key="column:${key}"><span class="theme-filter-value">${esc(c.name)}</span><small>${shownLabel(c)}</small>${buildMenuCaretHTML()}</button>`;
  return `<div class="theme-column-line" role="none" data-col="${key}">${movable ? buildDragHandleHTML() : ''}${line}</div>`
    + (open ? `<div class="theme-filter-choices" role="group" aria-label="${esc(c.name)}">${buildChoicesHTML(c)}<div class="theme-column-actions" role="none">`
      + `<button type="button" role="menuitem" data-key="rename:${key}">Rename</button><button type="button" role="menuitem" data-key="remove:${key}">${buildTrashIconHTML()}Delete</button></div></div>` : '');
}

function buildColumnsHTML() {
  const columns = columnsNow();
  return columns.map(c => buildColumnHTML(c, columns.length > 1)).join('')
    + `<div class="theme-column-new" role="none">${naming && !naming.id ? buildNameHTML()
      : '<button type="button" role="menuitem" data-key="new:"><svg aria-hidden="true"><use href="#icon-plus"/></svg>New column</button>'}</div>`;
}

const buildMenuHTML = () => (forColumns() ? buildColumnsHTML() : buildRatingsHTML());

function render() {
  menu.setAttribute('aria-label', forColumns() ? 'Columns' : 'Show ratings');
  const html = buildMenuHTML();
  // Drawing it again as results arrive would lose a click that's under way.
  if (html === drawn) return;
  drawn = html;
  const values = () => menu.querySelector('.theme-filter-values'), scrolled = values()?.scrollTop ?? 0;
  keepFocus(menu, () => { menu.innerHTML = html; });
  if (values()) values().scrollTop = scrolled;
}

const lineOf = id => menu.querySelector(`[data-key="column:${CSS.escape(id ?? '')}"]`);

function unfold(id) {
  unfolded = id;
  query = '';
  render();
  const values = menu.querySelector('.theme-filter-values');
  if (values) values.scrollTop = 0;
  placeOpenMenu();
  lineOf(id)?.scrollIntoView({ block: 'nearest' });
}

// ── Naming a column ──

function startNaming(id) {
  naming = { id, text: themeColumns().find(c => c.id === id)?.name ?? '' };
  render();
  const field = menu.querySelector('.menu-naming');
  field.focus();
  field.select();
}

function endNaming(save) {
  if (!naming) return;
  const { id, text } = naming, name = text.trim();
  naming = null;
  if (save && name) {
    if (id) renameColumn(id, name);
    else { unfolded = createColumn(name); query = ''; }
  }
  if (!isMenuOpen(menu)) return;
  render();
  placeOpenMenu();
  if (!menu.contains(document.activeElement)) moveFocus(lineOf(id ?? unfolded) ?? menu.querySelector('[data-key="new:"]'));
}

function onNamingKey(e) {
  if (!e.target.matches('.menu-naming') || e.isComposing) return;
  e.stopPropagation();
  if (!['Enter', 'Tab', 'Escape'].includes(e.key)) return;
  e.preventDefault();
  endNaming(e.key !== 'Escape');
}

// ── Picking ──

const PICKS = {
  column: id => unfold(unfolded === id ? null : id),
  rename: startNaming,
  new: () => startNaming(),
  remove: id => { closeMenus(); removeColumn(id); },
  cell: (id, value, on) => showCells(id, value, on),
  level: (n, _, on) => showLevel(Number(n), on),
};
const ONLY = { cell: showOnlyCells, level: n => showOnlyLevel(Number(n)) };
const ALL = { cell: showAllCells, level: showAllLevels };

function onPick(e) {
  if (e.target.closest('.menu-naming')) return;
  const btn = e.target.closest('button'), { just, key } = btn?.dataset ?? {};
  endNaming(true);
  if (!btn) return;
  const [kind, id] = key.split(':', 2), value = key.slice(kind.length + id.length + 2);
  (just === 'all' ? ALL : just ? ONLY : PICKS)[kind](id, value, btn.getAttribute('aria-checked') !== 'true');
}

function onInput(e) {
  if (e.target.matches('.menu-naming')) { naming.text = e.target.value; return; }
  query = e.target.value;
  menu.querySelector('.theme-filter-values').innerHTML = buildValuesHTML(columnsNow().find(c => c.id === unfolded));
  drawn = buildMenuHTML();
  placeOpenMenu();
}

export function syncFilterMenu() {
  if (!isMenuOpen(menu)) return;
  if (menuFor.hidden || isOff(menuFor)) closeMenus(); else render();
}

function moveLine(line, before) {
  const ids = themeColumns().map(c => c.id), { col } = line.dataset;
  const rest = ids.filter(id => id !== col);
  moveColumn(col, before ? rest.indexOf(before.dataset.col) : rest.length);
}

export function mountThemeMenus() {
  menu = document.createElement('div');
  menu.className = 'split-btn-menu choice-menu theme-filter-menu';
  menu.setAttribute('popover', 'manual');
  menu.setAttribute('role', 'menu');
  menu.addEventListener('click', onPick);
  menu.addEventListener('input', onInput);
  menu.addEventListener('keydown', onNamingKey);
  menu.addEventListener('beforetoggle', e => { if (e.newState === 'closed') endNaming(true); });
  makeReorderable(menu, { handleSelector: '.drag-handle', itemSelector: '.theme-column-line', onReorder: moveLine });
  document.body.append(menu);
  document.addEventListener('click', e => {
    const btn = e.target.closest?.('.theme-bar-ratings, .theme-bar-columns');
    if (!btn || isOff(btn)) return;
    menuFor = btn;
    if (!isMenuOpen(menu)) { unfolded = themeColumns()[0]?.id; query = ''; }
    render();
    toggleMenu(menu, btn, { align: 'right', offset: 4, flip: true, stayOpen: true });
  });
}
