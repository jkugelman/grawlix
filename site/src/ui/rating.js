'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which results show.
// A rating is a number: that many thumbs up, -1 for thumbs down, or 0 for unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  ratingOf, rate, isHidden, leavesView, levelCounts, ratingLevels, showLevel, themeColumns, columnChoices, showCells, BLANK, FILLED, themeOpen,
} from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { announce } from './announce.js';
import { buildTipAttrs } from './control-tip.js';
import { toggleMenu, isMenuOpen, closeMenus, buildMenuCaretHTML } from './components.js';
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
const valueName = value => ({ [BLANK]: 'Blank', [FILLED]: 'Filled in' })[value] ?? value;

const buildLevelHTML = (rating, on) => `<span class="bar-level${on ? '' : ' hides'}">${buildFaceHTML(rating)}</span>`;

function buildUpHTML() {
  const all = ratingLevels().filter(n => n > 0), shown = all.filter(n => !isHidden(n)), lowest = shown.at(-1);
  const gaps = shown.length < all.filter(n => n >= lowest).length;
  return buildLevelHTML(lowest ?? 1, shown.length > 0)
    + (gaps ? `<span class="theme-bar-subset">${shown.length} of ${all.length}</span>` : '');
}

const buildShownHTML = () => buildLevelHTML(-1, !isHidden(-1)) + buildLevelHTML(0, !isHidden(0)) + buildUpHTML();

const filterColumns = () => themeColumns().map(c => ({ ...c, choices: columnChoices(c.id) })).filter(c => c.choices.length);
const isFiltering = c => c.choices.some(v => !v.shown);

const wide = globalThis.matchMedia?.('(min-width: 640px)');
const columnsApart = () => wide.matches;

const isOff = btn => btn.getAttribute('aria-disabled') === 'true';

export function paintFilterButtons(ratingsBtn, columnsBtn, off) {
  const columns = filterColumns(), by = columns.filter(isFiltering), apart = columnsApart();
  const named = by.length ? `<span class="theme-bar-subset">${by.length > 1 ? by.length : esc(by[0].name)}</span>` : '';
  const states = columns.flatMap(c => c.choices.map(v => [`${c.name} ${valueName(v.value)}`, v.shown]));
  ratingsBtn.innerHTML = buildShownHTML() + (apart ? '' : named) + buildMenuCaretHTML();
  describe(ratingsBtn, apart ? 'Show ratings' : 'Show ratings and columns', ratingLevels().map(n => [levelLabel(n), !isHidden(n)]).concat(apart ? [] : states));
  columnsBtn.hidden = !apart || !columns.length;
  columnsBtn.innerHTML = `Columns${named}${buildMenuCaretHTML()}`;
  describe(columnsBtn, 'Filter by column', states);
  for (const btn of [ratingsBtn, columnsBtn]) btn.setAttribute('aria-disabled', String(off));
}

function describe(btn, what, states) {
  const [shown, hidden] = [true, false].map(on => states.filter(s => s[1] === on).map(s => s[0]).join(', '));
  const lines = [what, ...(hidden ? [`Showing ${shown || 'nothing'}`, `Hiding ${hidden}`] : ['Showing all'])];
  btn.dataset.tip = what;
  btn.setAttribute('aria-label', lines.join('. '));
}

let filterMenu, drawnMenu;
let menuFor = null;   // the button that opened it

function renderFilterMenu() {
  const counts = levelCounts(), forColumns = menuFor.matches('.theme-bar-columns');
  const item = (key, on, label, count) =>
    `<button type="button" role="menuitemcheckbox" aria-checked="${on}" data-key="${esc(key)}">${label}<small>${count ? count.toLocaleString() : ''}</small></button>`;
  const columnHTML = c => `<div class="split-btn-menu-header"><span>Show ${esc(c.name)}</span><button type="button" role="menuitem" data-key="all:${esc(c.id)}">${isFiltering(c) ? 'Show all' : 'Hide all'}</button></div>`
    + c.choices.map(v => item(`cell:${c.id}:${v.value}`, v.shown, `<span class="theme-filter-value">${esc(valueName(v.value))}</span>`, v.count)).join('');
  filterMenu.setAttribute('aria-label', forColumns ? 'Filter by column' : 'Show ratings');
  const html = (forColumns ? '' : '<div class="split-btn-menu-header">Show ratings</div>'
    + ratingLevels().map(n => item(`level:${n}`, !isHidden(n), levelName(n), counts.get(n))).join(''))
    + (!forColumns && columnsApart() ? '' : filterColumns().map(columnHTML).join(''));
  // Drawing it again as results arrive would lose a click that's under way.
  if (html === drawnMenu) return;
  drawnMenu = html;
  keepFocus(filterMenu, () => { filterMenu.innerHTML = html; });
}

function onFilterMenu(e) {
  const btn = e.target.closest('button');
  if (!btn) return;
  const { key } = btn.dataset, on = btn.getAttribute('aria-checked') !== 'true';
  const [kind, id] = key.split(':', 2);
  if (kind === 'all') { const choices = columnChoices(id); showCells(id, choices.map(c => c.value), !choices.every(c => c.shown)); }
  else if (kind === 'cell') showCells(id, [key.slice(id.length + 6)], on);
  else showLevel(Number(key.slice(6)), on);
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
  document.body.append(filterMenu);
  wide.addEventListener('change', () => ThemeBar.refresh());
  document.addEventListener('click', e => {
    const btn = e.target.closest?.('.theme-bar-ratings, .theme-bar-columns');
    if (!btn || isOff(btn)) return;
    menuFor = btn;
    renderFilterMenu();
    toggleMenu(filterMenu, btn, { align: 'right', offset: 4, flip: true, stayOpen: true });
  });
}
