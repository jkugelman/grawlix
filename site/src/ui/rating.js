'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which ratings and tags show.
// A rating is a number: -1 is a thumb down, 1 and up are that many thumbs up, and 0 is unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  ratingOf, rate, isHidden, levelCounts, ratingLevels, showLevel, UNTAGGED, tagChoices, showTags, themeOpen,
} from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { announce } from './announce.js';
import { toggleMenu, isMenuOpen, closeMenus, buildMenuCaretHTML, buildTagIconHTML } from './components.js';
import { keepFocus } from './focus.js';
import { TagPopup } from './tag-popup.js';
import { ThemeBar } from './theme-bar.js';
import { VoteStrip } from './vote-strip.js';
import { getEntriesScroller } from './rendering.js';
import { showUndoToast } from './toasts.js';

export const TOP_LEVEL = 3;
export const levelLabel = rating => (!rating ? 'not rated' : rating < 0 ? 'thumbs down' : `thumbs up${rating > 1 ? ` ${rating}` : ''}`);

// Temporary: the Thumbs switch in Options.
const buildEmojiHTML = (size, down) => `<span class="thumbs thumbs-${size} emoji${down ? ' emoji-down' : ''}" aria-hidden="true">${
  Array.from({ length: size }, (_, i) => `<i style="--back:${size - 1 - i}">${down ? '👎' : '👍'}</i>`).join('')}</span>`;

export function buildFaceHTML(rating) {
  const size = Math.min(Math.max(rating, 1), TOP_LEVEL);
  if (document.documentElement.dataset.thumbs === 'emoji') return `<span class="rate-face${rating ? '' : ' rate-off'}">${buildEmojiHTML(size, rating < 0)}${rating > TOP_LEVEL ? `<small>${rating}</small>` : ''}</span>`;
  return `<span class="rate-face${rating ? '' : ' rate-off'}"><svg class="thumbs thumbs-${size}${rating < 0 ? ' thumbs-down' : ''}" aria-hidden="true"><use href="#icon-thumb-${size}"/></svg>${rating > TOP_LEVEL ? `<small>${rating}</small>` : ''}</span>`;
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

const stepped = (rating, by) => (by > 0 ? Math.max(rating, Math.min(TOP_LEVEL, Math.max(rating, -1) + 1)) : Math.min(rating, Math.max(-1, rating - 1)));

export function stepRows(rows, by) {
  const next = rating => stepped(rating, by), hides = rows.some(row => isHidden(next(ratingOf(row))));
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

export function clickRate(btn, row, { detail, pointerType }) {
  if (getEntriesScroller()?.ratingsHeld) return;
  if (btn.matches('.rate-tag')) { TagPopup.open([row], btn); return; }
  if (pointerType !== 'mouse' || !detail || ratingOf(row)) { VoteStrip.open([row], btn, { focus: !detail }); return; }
  pressThumb([row], 1, btn);
  VoteStrip.rest(btn);
}

// ── The filter ──

// The strip has a single thumb down, but older ratings can go lower, and count as one here.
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

function levelSummary() {
  const levels = shownLevels(), shown = levels.filter(n => !isHidden(n));
  const min = shown.at(-1);
  if (shown.length === levels.length) return null;
  if (!shown.length) return 'No ratings';
  if (min > 0 && shown.length === levels.filter(n => n >= min).length) return `${buildFaceHTML(min)}+`;
  if (min === 0 && shown.length === levels.filter(n => n >= 0).length) return null;
  if (shown.length === 1) return levelName(min);
  return `${shown.length} of ${levels.length}`;
}

function tagSummary() {
  const choices = tagChoices(), shown = choices.filter(c => c.shown);
  if (shown.length === choices.length) return null;
  if (!shown.length) return 'No tags';
  if (shown.length === 1) return tagName(shown[0].tag);
  if (shown.length === choices.length - 1 && !choices.at(-1).shown) return 'Tagged';
  return `${shown.length} of ${choices.length}`;
}

const wide = globalThis.matchMedia?.('(min-width: 760px)');
const tagsApart = () => wide.matches;

const chipHTML = text => (text ? `<span class="theme-bar-filter">${FUNNEL}<span>${text}</span></span>` : '');

const isOff = btn => btn.getAttribute('aria-disabled') === 'true';

export function paintFilterButtons(count, tagsBtn, upCount, off) {
  const levels = levelSummary() ?? '', tags = esc(tagSummary() ?? ''), apart = tagsApart();
  count.innerHTML = `${buildFaceHTML(1)} ${upCount.toLocaleString()}${chipHTML(levels + (tags && !apart ? ` ${tags}` : ''))}${buildMenuCaretHTML()}`;
  count.setAttribute('aria-label', `${upCount.toLocaleString()} rated thumbs up. ${filterLabel(hiddenLevels().concat(apart ? [] : hiddenTagNames()))}`);
  tagsBtn.hidden = !apart || !tagChoices().length;
  tagsBtn.innerHTML = `${buildTagIconHTML()}${chipHTML(tags) || 'Tags'}${buildMenuCaretHTML()}`;
  tagsBtn.setAttribute('aria-label', `Tags. ${filterLabel(hiddenTagNames())}`);
  for (const btn of [count, tagsBtn]) btn.setAttribute('aria-disabled', String(off));
}
const FUNNEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18l-7 9v7l-4-2.500V13z"/></svg>';

const hiddenLevels = () => shownLevels().filter(isHidden).map(levelLabel);
const hiddenTagNames = () => tagChoices().filter(c => !c.shown).map(c => (c.tag === UNTAGGED ? 'untagged' : `tag ${c.tag}`));
const filterLabel = hidden => `Theme filter: ${hidden.length ? `hiding ${hidden.join(', ')}` : 'showing all'}`;

let filterMenu;
let menuFor = null;   // the button that opened it

function renderFilterMenu() {
  const counts = levelCounts(), tags = tagChoices(), allTags = tags.every(c => c.shown);
  const item = (key, on, label, count) =>
    `<button type="button" role="menuitemcheckbox" aria-checked="${on}" data-key="${esc(key)}">${label}<small>${count ? count.toLocaleString() : ''}</small></button>`;
  keepFocus(filterMenu, () => {
    const forTags = menuFor.matches('.theme-bar-tags');
    filterMenu.setAttribute('aria-label', forTags ? 'Tags to show' : tagsApart() ? 'Ratings to show' : 'Ratings and tags to show');
    filterMenu.innerHTML = (forTags ? '' : '<div class="split-btn-menu-header">Ratings</div>'
      + shownLevels().map(n => item(`level:${n}`, !isHidden(n), levelName(n), levelCount(counts, n))).join(''))
      + (!forTags && tagsApart() ? '' : `<div class="split-btn-menu-header">Tags${tags.length ? `<button type="button" role="menuitem" data-key="all-tags">${allTags ? 'Uncheck all' : 'Check all'}</button>` : ''}</div>`
      + (tags.map(c => item(`tag:${c.tag}`, c.shown, `<span class="theme-filter-tag">${esc(tagName(c.tag))}</span>`, c.count)).join('')
        || `<p>None yet. Click ${buildTagIconHTML()} beside a result to add one.</p>`));
  });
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
    const btn = e.target.closest?.('.theme-bar-count, .theme-bar-tags');
    if (!btn || isOff(btn)) return;
    menuFor = btn;
    renderFilterMenu();
    toggleMenu(filterMenu, btn, { align: 'left', offset: 4, flip: true, stayOpen: true });
  });
}
