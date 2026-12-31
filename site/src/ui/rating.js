'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which ratings and tags show.
// A rating is a number: that many thumbs up, or down if it's below 0, and 0 is unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  ratingOf, rate, isHidden, levelCounts, ratingLevels, showLevel, UNTAGGED, tagChoices, showTags, themeOpen,
} from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { announce } from './announce.js';
import { toggleMenu, isMenuOpen, closeMenus, buildMenuCaretHTML, buildTagIconHTML } from './components.js';
import { keepFocus } from './focus.js';
import { TagPopup, usesSheet } from './tag-popup.js';
import { ThemeBar } from './theme-bar.js';
import { VoteStrip } from './vote-strip.js';
import { getEntriesScroller } from './rendering.js';
import { showUndoToast } from './toasts.js';

export const TOP_LEVEL = 3;
export const levelLabel = rating => (!rating ? 'not rated' : `thumbs ${rating < 0 ? 'down' : 'up'}${Math.abs(rating) > 1 ? ` ${Math.abs(rating)}` : ''}`);

export function buildFaceHTML(rating) {
  const count = Math.abs(rating), size = Math.min(Math.max(count, 1), TOP_LEVEL);
  return `<span class="rate-face${rating ? '' : ' rate-off'}"><svg class="thumbs thumbs-${size}${rating < 0 ? ' thumbs-down' : ''}" aria-hidden="true"><use href="#icon-thumb-${size}"/></svg>${count > TOP_LEVEL ? `<small>${count}</small>` : ''}</span>`;
}

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for these.
export function buildThemeCellsHTML({ inListbox = false } = {}) {
  if (!themeOpen()) return '';
  const tab = inListbox ? ' tabindex="-1"' : '';
  return `<span class="rate"><button type="button" class="rate-thumb"${tab}></button>`
    + `<button type="button" class="rate-tag"${tab}>${buildTagIconHTML()}</button></span><span class="tags-cell"></span><span class="clue-cell"></span>`;
}

export function paintRate(el, row) {
  const rating = ratingOf(row), label = themeRowLabel(row);
  const [thumb, tag] = el.children;
  thumb.innerHTML = buildFaceHTML(rating);
  thumb.setAttribute('aria-label', `Rate ${label}, ${levelLabel(rating)}`);
  tag.setAttribute('aria-label', `Tag ${label}`);
}

export function stepRows(rows, by) {
  const next = rating => rating + by, hides = rows.some(row => isHidden(next(ratingOf(row))));
  TagPopup.close();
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

export const rowKeysWork = () => !isMobile() && !!getEntriesScroller()?.takesRowKeys();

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
  const undo = await rate(rows, next);
  if (!undo) return;
  const label = themeRowLabel(rows[0]);
  if (rows.length > 1) {
    const results = pluralize(changed.length, 'result', 'results');
    if (!same) offerUndo(`${to > changed[0] ? 'Raised' : 'Lowered'} the ratings of ${results}`, undo);
    else offerUndo(to ? `Rated ${results} ${buildFaceHTML(to)}` : `Cleared the ratings from ${results}`, undo);
  } else if (isHidden(to)) offerUndo(`${to ? `${buildFaceHTML(to)} ` : ''}<b>${esc(label)}</b> is hidden`, undo);
  else announce('rating', `${label}, ${levelLabel(to)}`);
}

// Only a pick from the strip changes a rating that already goes this way, or a stack of thumbs.
export function pressThumb(rows, by, anchor, { choices = false, ...opts } = {}) {
  const ratings = rows.map(ratingOf);
  TagPopup.close();
  if (ratings.every(rating => rating * by > 0) || (rows.length === 1 && ratings[0] > 1)) {
    VoteStrip.open(rows, anchor, opts);
    return false;
  }
  const next = rating => (rating * by > 0 ? rating : by), gone = ratings.some(rating => isHidden(next(rating)));
  rateRows(rows, next);
  if (choices && !gone) VoteStrip.open(rows, anchor, opts); else VoteStrip.close();
  return gone;
}

export function clickRate(btn, row, { detail, byMouse }) {
  if (getEntriesScroller()?.ratingsHeld) return;
  const clicked = byMouse && detail > 0;
  if (btn.matches('.rate-tag') || (!clicked && usesSheet())) { TagPopup.open([row], btn); return; }
  if (!clicked || ratingOf(row)) { VoteStrip.open([row], btn, { focus: !detail }); return; }
  pressThumb([row], 1, btn);
  VoteStrip.rest(btn);
}

// ── The choices ──

const NO_VOTE = '<svg class="no-vote" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M6 18 18 6"/></svg>';

export function buildVotesHTML(rows) {
  const ratings = new Set(rows.map(ratingOf)), lit = ratings.size === 1 ? [...ratings][0] : null;
  const down = Math.min(lit, -1), key = k => (rowKeysWork() ? ` (${k})` : '');
  const titles = { [down]: `Thumbs down${key('-')}`, 0: 'No vote', 1: `Thumbs up${key('+')}` };
  return [down, ...Array(TOP_LEVEL + 1).keys(), ...(lit > TOP_LEVEL ? [lit] : [])].map(n =>
    `<button type="button" data-level="${n}" aria-pressed="${n === lit}" aria-label="${n ? levelLabel(n) : 'No vote'}"${titles[n] ? ` title="${titles[n]}"` : ''}>${n ? buildFaceHTML(n) : NO_VOTE}</button>`).join('');
}

export const pickLevel = (rows, level) => rateRows(rows, level < 0 ? rating => Math.min(rating, level) : () => level);

// ── The filter ──

const shownLevels = () => ratingLevels().filter(n => n >= -1);
function levelCount(counts, level) {
  if (level >= 0) return counts.get(level);
  return [...counts].reduce((sum, [n, count]) => sum + (n < 0 ? count : 0), 0);
}
function showShownLevel(level, on) {
  const levels = level < 0 ? ratingLevels().filter(n => n < 0) : [level];
  for (const n of levels) showLevel(n, on);
}

const levelName = n => (n ? buildFaceHTML(n) : 'Unrated');
const tagName = tag => (tag === UNTAGGED ? 'Untagged' : tag);

function buildShownHTML() {
  const ups = ratingLevels().filter(n => n > 0), shown = ups.filter(n => !isHidden(n)), least = shown.at(-1) ?? 1;
  const mark = (rating, on) => `<span class="bar-level${on ? '' : ' hides'}">${buildFaceHTML(rating)}</span>`;
  const gaps = shown.length && shown.length < ups.filter(n => n >= least).length;
  return mark(-1, !isHidden(-1)) + mark(0, !isHidden(0)) + mark(least, shown.length > 0)
    + (gaps ? `<span class="theme-bar-subset">${shown.length} of ${ups.length}</span>` : '');
}

function tagSummary() {
  const choices = tagChoices(), shown = choices.filter(c => c.shown);
  if (shown.length === choices.length) return null;
  if (shown.length === 1) return tagName(shown[0].tag);
  const tags = choices.length - 1, tagsShown = shown.filter(c => c.tag !== UNTAGGED).length;
  return tagsShown === tags && !choices.at(-1).shown ? 'Tagged' : `${tagsShown} of ${pluralize(tags, 'tag', 'tags')}`;
}

const wide = globalThis.matchMedia?.('(min-width: 640px)');
const tagsApart = () => wide.matches;

const isOff = btn => btn.getAttribute('aria-disabled') === 'true';

export function paintFilterButtons(ratingsBtn, tagsBtn, off) {
  const tags = tagSummary(), apart = tagsApart();
  ratingsBtn.innerHTML = buildShownHTML() + (tags && !apart ? buildTagIconHTML() : '') + buildMenuCaretHTML();
  describe(ratingsBtn, apart ? 'Show ratings' : 'Show ratings and tags', shownLevels().map(n => [levelLabel(n), !isHidden(n)]).concat(apart ? [] : tagStates()));
  tagsBtn.hidden = !apart || !tagChoices().length;
  tagsBtn.innerHTML = `${buildTagIconHTML()}${tags ? `<span class="theme-bar-subset">${esc(tags)}</span>` : 'Tags'}${buildMenuCaretHTML()}`;
  describe(tagsBtn, 'Show tags', tagStates());
  for (const btn of [ratingsBtn, tagsBtn]) btn.setAttribute('aria-disabled', String(off));
}

const tagStates = () => tagChoices().map(c => [c.tag === UNTAGGED ? 'untagged' : c.tag, c.shown]);

function describe(btn, what, states) {
  const [shown, hidden] = [true, false].map(on => states.filter(s => s[1] === on).map(s => s[0]).join(', '));
  const lines = [what, ...(hidden ? [`Showing ${shown || 'nothing'}`, `Hiding ${hidden}`] : ['Showing all'])];
  btn.title = what;
  btn.setAttribute('aria-label', lines.join('. '));
}

let filterMenu, drawnMenu;
let menuFor = null;   // the button that opened it

function renderFilterMenu() {
  const counts = levelCounts(), tags = tagChoices(), allTags = tags.every(c => c.shown);
  const item = (key, on, label, count) =>
    `<button type="button" role="menuitemcheckbox" aria-checked="${on}" data-key="${esc(key)}">${label}<small>${count ? count.toLocaleString() : ''}</small></button>`;
  const forTags = menuFor.matches('.theme-bar-tags');
  filterMenu.setAttribute('aria-label', forTags ? 'Show tags' : tagsApart() ? 'Show ratings' : 'Show ratings and tags');
  const html = (forTags ? '' : '<div class="split-btn-menu-header">Show ratings</div>'
    + shownLevels().map(n => item(`level:${n}`, !isHidden(n), levelName(n), levelCount(counts, n))).join(''))
    + (!forTags && tagsApart() ? '' : `<div class="split-btn-menu-header">Show tags${tags.length ? `<button type="button" role="menuitem" data-key="all-tags">${allTags ? 'Hide all' : 'Show all'}</button>` : ''}</div>`
    + (tags.map(c => item(`tag:${c.tag}`, c.shown, `<span class="theme-filter-tag">${esc(tagName(c.tag))}</span>`, c.count)).join('')
      || `<p>None yet. Click ${buildTagIconHTML()} beside a result to add one.</p>`));
  // Drawing it again as results arrive would lose a click that's under way.
  if (html === drawnMenu) return;
  drawnMenu = html;
  keepFocus(filterMenu, () => { filterMenu.innerHTML = html; });
}

function onFilterMenu(e) {
  const btn = e.target.closest('button');
  if (!btn) return;
  const { key } = btn.dataset, on = btn.getAttribute('aria-checked') !== 'true';
  if (key === 'all-tags') { const tags = tagChoices(); showTags(tags.map(c => c.tag), !tags.every(c => c.shown)); }
  else if (key.startsWith('tag:')) showTags([key.slice(4)], on);
  else showShownLevel(Number(key.slice(6)), on);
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
    const btn = e.target.closest?.('.theme-bar-ratings, .theme-bar-tags');
    if (!btn || isOff(btn)) return;
    menuFor = btn;
    renderFilterMenu();
    toggleMenu(filterMenu, btn, { align: 'right', offset: 4, flip: true, stayOpen: true });
  });
}
