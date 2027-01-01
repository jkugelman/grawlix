'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which results show.
// A rating is a number: that many thumbs up, -1 for thumbs down, or 0 for unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  ratingOf, rate, isHidden, leavesView, levelCounts, ratingLevels, showLevel, themeColumns, columnFilter, showCells, showOnlyCells, showAllCells, showOnlyLevel, showAllLevels, BLANK, FILLED, themeOpen,
} from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { announce } from './announce.js';
import { buildTipAttrs } from './control-tip.js';
import { toggleMenu, isMenuOpen, closeMenus, placeOpenMenu, buildMenuCaretHTML } from './components.js';
import { keepFocus } from './focus.js';
import { RowSheet, usesSheet } from './row-sheet.js';
import { ThemeBar } from './theme-bar.js';
import { VoteStrip } from './vote-strip.js';
import { getEntriesScroller } from './rendering.js';
import { showUndoToast } from './toasts.js';

const MOST_THUMBS = 3;   // drawn in a stack; more than that are one and a number
const levelLabel = rating => (!rating ? 'not rated' : rating < 0 ? 'thumbs down' : `thumbs up${rating > 1 ? ` ${rating}` : ''}`);

export function buildFaceHTML(rating) {
  const size = rating > MOST_THUMBS ? 1 : Math.max(rating, 1);
  return `<span class="rate-face${rating ? '' : ' rate-off'}"><svg class="thumbs thumbs-${size}${rating < 0 ? ' thumbs-down' : ''}" aria-hidden="true"><use href="#icon-thumb-${size}"/></svg>${rating > MOST_THUMBS ? `<small>×${rating}</small>` : ''}</span>`;
}

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for these.
export function buildThemeCellsHTML({ inListbox = false } = {}) {
  if (!themeOpen()) return '';
  const tab = inListbox ? ' tabindex="-1"' : '';
  return `<span class="rate"><button type="button" class="rate-thumb"${tab}></button></span><span class="cols"><span class="cols-in"></span></span>`;
}

export function paintRate(el, row) {
  const rating = ratingOf(row), label = themeRowLabel(row);
  const [thumb] = el.children;
  thumb.innerHTML = buildFaceHTML(rating);
  thumb.setAttribute('aria-label', `Rate ${label}, ${levelLabel(rating)}`);
}

export function stepRows(rows, by) {
  const next = rating => Math.max(rating + by, -1), hides = rows.some(row => leavesView(row, next(ratingOf(row))));
  RowSheet.close();
  VoteStrip.close();
  rateRows(rows, next);
  return hides;
}

// Option on a Mac types another character, and which key has + or - varies by layout, so this
// goes by the character: ± and ≠ are Option with + and =, and the dashes are Option with -.
export function ratingStep(e) {
  if (e.ctrlKey || e.metaKey) return 0;
  if (e.code === 'NumpadAdd') return 1;
  if (e.code === 'NumpadSubtract') return -1;
  if (['+', '='].includes(e.key) || (e.altKey && ['±', '≠'].includes(e.key))) return 1;
  return e.key === '-' || (e.altKey && !e.shiftKey && ['–', '—'].includes(e.key)) ? -1 : 0;
}

const rowKeysWork = () => !isMobile() && !!getEntriesScroller()?.takesRowKeys();

// Going through results one by one would pile these up, so a new one replaces the last.
let dismissLast = null;
export function offerUndo(msg, undo) {
  dismissLast?.();
  dismissLast = showUndoToast(msg, undo);
}

export async function rateRows(rows, next) {
  const was = rows.map(ratingOf), changed = was.filter(rating => next(rating) !== rating);
  if (!changed.length) return;
  const to = next(changed[0]), same = changed.every(rating => next(rating) === to);
  const hides = leavesView(rows[0], to);
  const undo = await rate(rows, next);
  if (!undo) return;
  const label = themeRowLabel(rows[0]);
  if (rows.length > 1) {
    const results = pluralize(changed.length, 'result', 'results');
    if (!same) offerUndo(`${to > changed[0] ? 'Raised' : 'Lowered'} the ratings of ${results}`, undo);
    else offerUndo(to ? `Rated ${results} ${buildFaceHTML(to)}` : `Cleared the ratings from ${results}`, undo);
  } else if (hides) offerUndo(!isHidden(to) ? `Removed <b>${esc(label)}</b>` : `${to ? `${buildFaceHTML(to)} ` : ''}<b>${esc(label)}</b> is hidden`, undo);
  else announce('rating', `${label}, ${levelLabel(to)}`);
}

export function clickRate(btn, row, { detail, byMouse }) {
  if (getEntriesScroller()?.ratingsHeld) return;
  const clicked = byMouse && detail > 0;
  if (!clicked && usesSheet()) { RowSheet.open(row); return; }
  if (!clicked || ratingOf(row)) { VoteStrip.open([row], btn, { focus: !detail }); return; }
  VoteStrip.close();
  pickLevel([row], 1);
  VoteStrip.rest(btn);
}

// ── The choices ──

const NO_VOTE = '<svg class="no-vote" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M6 18 18 6"/></svg>';

export function buildVotesHTML(rows) {
  const ratings = new Set(rows.map(ratingOf)), lit = ratings.size === 1 ? [...ratings][0] : null;
  const top = Math.max(MOST_THUMBS, 1 + Math.max(...ratingLevels())), key = k => (rowKeysWork() ? k : '');
  const tips = { [-1]: buildTipAttrs('Thumbs down', key('-')), 0: buildTipAttrs('No vote'), 1: buildTipAttrs('Thumbs up', key('+')) };
  return [-1, ...Array(top + 1).keys()].map(n =>
    `<button type="button" data-level="${n}" aria-pressed="${n === lit}" aria-label="${n ? levelLabel(n) : 'No vote'}"${tips[n] ?? ''}>${n ? buildFaceHTML(n) : NO_VOTE}</button>`).join('');
}

export const pickLevel = (rows, level) => rateRows(rows, () => level);

// ── The filter ──

const levelName = n => (n ? buildFaceHTML(n) : 'Unrated');

const buildLevelHTML = (rating, on) => `<span class="bar-level${on ? '' : ' hides'}">${buildFaceHTML(rating)}</span>`;

function buildUpHTML() {
  const all = ratingLevels().filter(n => n > 0), shown = all.filter(n => !isHidden(n)), lowest = shown.at(-1);
  const gaps = shown.length < all.filter(n => n >= lowest).length;
  return buildLevelHTML(lowest ?? 1, shown.length > 0)
    + (gaps ? `<span class="theme-bar-subset">${shown.length} of ${all.length}</span>` : '');
}

const buildShownHTML = () => buildLevelHTML(-1, !isHidden(-1)) + buildLevelHTML(0, !isHidden(0)) + buildUpHTML();

const filterColumns = () => themeColumns().map(c => ({ ...c, ...columnFilter(c.id) })).filter(c => c.values);
const shownCount = c => c.values.filter(v => v.shown).length;
const isFiltering = c => !c.blank || shownCount(c) < c.values.length;

function shownLabel(c) {
  const shown = shownCount(c), total = c.values.length;
  if (shown === total) return c.blank ? 'All' : 'Filled in';
  if (!shown) return c.blank ? 'Blank' : 'None';
  return `${shown + c.blank} of ${total + 1}`;
}

const wide = globalThis.matchMedia?.('(min-width: 640px)');
const columnsApart = () => wide.matches;

const isOff = btn => btn.getAttribute('aria-disabled') === 'true';

export function paintFilterButtons(ratingsBtn, columnsBtn, off) {
  const columns = filterColumns(), by = columns.filter(isFiltering), apart = columnsApart();
  const named = by.length ? `<span class="theme-bar-subset">${by.length > 1 ? by.length : esc(by[0].name)}</span>` : '';
  const filters = by.map(c => `${c.name}: ${shownLabel(c)}`);
  ratingsBtn.innerHTML = buildShownHTML() + (apart ? '' : named) + buildMenuCaretHTML();
  describe(ratingsBtn, apart ? 'Show ratings' : 'Show ratings and columns', ratingLevels().map(n => [levelLabel(n), !isHidden(n)]), apart ? [] : filters);
  columnsBtn.hidden = !apart || !columns.length;
  columnsBtn.innerHTML = `Columns${named}${buildMenuCaretHTML()}`;
  describe(columnsBtn, 'Filter by column', [], filters);
  for (const btn of [ratingsBtn, columnsBtn]) btn.setAttribute('aria-disabled', String(off));
}

function describe(btn, what, states, filters) {
  const [shown, hidden] = [true, false].map(on => states.filter(s => s[1] === on).map(s => s[0]).join(', '));
  const lines = [what, ...(hidden ? [`Showing ${shown || 'nothing'}`, `Hiding ${hidden}`] : filters.length ? [] : ['Showing all']), ...filters];
  btn.dataset.tip = what;
  btn.setAttribute('aria-label', lines.join('. '));
}

let filterMenu, drawnMenu;
let menuFor = null;   // the button that opened it
const RATINGS = 'ratings';
let unfolded = null;  // the id of the one column whose values show, or RATINGS
let query = '';       // typed to narrow those down
const SEARCH_FROM = 9;

const filterItem = (key, on, label, count, name, alone) =>
  `<div class="theme-filter-row" role="none"><button type="button" role="menuitemcheckbox" aria-checked="${on}" data-key="${esc(key)}">${label}<small>${count ? count.toLocaleString() : ''}</small></button>`
  + `<button type="button" class="menu-aside" role="menuitem" tabindex="-1" data-just="${alone ? 'all' : 'only'}" data-key="${esc(key)}" aria-label="${alone ? 'Show all' : `Show only ${esc(name)}`}">${alone ? 'all' : 'only'}</button></div>`;

function buildValuesHTML(c) {
  const { id, values, blank } = c, one = !blank && shownCount(c) === 1;
  const found = values.filter(v => v.value.toLowerCase().includes(query.trim().toLowerCase()));
  return found.map(v => filterItem(`cell:${id}:${v.value}`, v.shown, `<span class="theme-filter-value" title="${esc(v.value)}">${esc(v.value)}</span>`, v.count, v.value, one && v.shown)).join('')
    || '<p>No matches</p>';
}

function buildChoicesHTML(c) {
  const shown = shownCount(c), filled = shown === c.values.length || (shown ? 'mixed' : false);
  return `<div class="theme-filter-choices" role="group" aria-label="${esc(c.name)}">`
    + filterItem(`cell:${c.id}:${FILLED}`, filled, 'Filled in', c.filled, 'filled in', filled === true && !c.blank) + filterItem(`cell:${c.id}:${BLANK}`, c.blank, 'Blank', 0, 'blank', c.blank && !shown)
    + (c.values.length >= SEARCH_FROM ? `<input type="text" class="menu-search" aria-label="Find in ${esc(c.name)}" placeholder="Find" value="${esc(query)}" autocomplete="off" autocapitalize="off" spellcheck="false">` : '')
    + `<div class="theme-filter-values" role="group" aria-label="Values">${buildValuesHTML(c)}</div></div>`;
}

function buildFoldHTML(id, name, label, filtering, choicesHTML) {
  const open = id === unfolded;
  return `<button type="button" class="theme-filter-column${filtering ? ' filtering' : ''}" role="menuitem" aria-expanded="${open}" data-key="column:${esc(id)}"><span class="theme-filter-value">${esc(name)}</span><small>${label}</small>${buildMenuCaretHTML()}</button>${open ? choicesHTML() : ''}`;
}

const buildColumnFoldHTML = c => buildFoldHTML(c.id, c.name, shownLabel(c), isFiltering(c), () => buildChoicesHTML(c));

function buildFilterMenuHTML() {
  const counts = levelCounts(), levels = ratingLevels(), shown = levels.filter(n => !isHidden(n)).length, columns = filterColumns();
  const levelsHTML = () => levels.map(n => filterItem(`level:${n}`, !isHidden(n), levelName(n), counts.get(n), levelLabel(n), shown === 1 && !isHidden(n))).join('');
  const header = what => `<div class="split-btn-menu-header">Show ${esc(what)}</div>`;
  if (menuFor.matches('.theme-bar-columns')) return columns.length === 1 ? header(columns[0].name) + buildChoicesHTML(columns[0]) : columns.map(buildColumnFoldHTML).join('');
  if (columnsApart() || !columns.length) return header('ratings') + levelsHTML();
  const all = shown === levels.length;
  return buildFoldHTML(RATINGS, 'Rating', all ? 'All' : `${shown} of ${levels.length}`, !all,
    () => `<div class="theme-filter-choices" role="group" aria-label="Rating">${levelsHTML()}</div>`) + columns.map(buildColumnFoldHTML).join('');
}

function renderFilterMenu() {
  filterMenu.setAttribute('aria-label', menuFor.matches('.theme-bar-columns') ? 'Filter by column' : 'Show ratings');
  const html = buildFilterMenuHTML();
  // Drawing it again as results arrive would lose a click that's under way.
  if (html === drawnMenu) return;
  drawnMenu = html;
  const scrolled = filterMenu.querySelector('.theme-filter-values')?.scrollTop ?? 0;
  keepFocus(filterMenu, () => { filterMenu.innerHTML = html; });
  const values = filterMenu.querySelector('.theme-filter-values');
  if (values) values.scrollTop = scrolled;
}

function unfold(id) {
  unfolded = id;
  query = '';
  renderFilterMenu();
  const values = filterMenu.querySelector('.theme-filter-values');
  if (values) values.scrollTop = 0;
  placeOpenMenu();
  filterMenu.querySelector(`[data-key="column:${CSS.escape(id ?? '')}"]`)?.scrollIntoView({ block: 'nearest' });
}

function onFilterMenu(e) {
  const btn = e.target.closest('button');
  if (!btn) return;
  const { just, key } = btn.dataset, on = btn.getAttribute('aria-checked') !== 'true';
  const [kind, id] = key.split(':', 2), value = key.slice(kind.length + id.length + 2);
  if (just === 'all') kind === 'cell' ? showAllCells(id) : showAllLevels();
  else if (just) kind === 'cell' ? showOnlyCells(id, value) : showOnlyLevel(Number(id));
  else if (kind === 'column') unfold(unfolded === id ? null : id);
  else if (kind === 'cell') showCells(id, value, on);
  else showLevel(Number(id), on);
}

function onFilterSearch(e) {
  query = e.target.value;
  const columns = filterColumns(), column = columns.length === 1 ? columns[0] : columns.find(c => c.id === unfolded);
  filterMenu.querySelector('.theme-filter-values').innerHTML = buildValuesHTML(column);
  drawnMenu = buildFilterMenuHTML();
  placeOpenMenu();
}

export function syncFilterMenu() {
  if (!isMenuOpen(filterMenu)) return;
  if (menuFor.hidden || isOff(menuFor)) closeMenus(); else renderFilterMenu();
}

export function mountRatings() {
  filterMenu = document.createElement('div');
  filterMenu.className = 'split-btn-menu choice-menu theme-filter-menu';
  filterMenu.setAttribute('popover', 'manual');
  filterMenu.setAttribute('role', 'menu');
  filterMenu.addEventListener('click', onFilterMenu);
  filterMenu.addEventListener('input', onFilterSearch);
  document.body.append(filterMenu);
  wide.addEventListener('change', () => ThemeBar.refresh());
  document.addEventListener('click', e => {
    const btn = e.target.closest?.('.theme-bar-ratings, .theme-bar-columns');
    if (!btn || isOff(btn)) return;
    menuFor = btn;
    if (!isMenuOpen(filterMenu)) { unfolded = btn.matches('.theme-bar-ratings') ? RATINGS : filterColumns()[0]?.id; query = ''; }
    renderFilterMenu();
    toggleMenu(filterMenu, btn, { align: 'right', offset: 4, flip: true, stayOpen: true });
  });
}
