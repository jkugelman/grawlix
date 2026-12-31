'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which ratings and tags show.
// A rating goes up and down a step at a time with no end either way, and 0 is unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  ratingOf, rate, isHidden, levelCounts, ratingLevels, showLevel, UNTAGGED, tagChoices, showTags, themeOpen,
} from '../data/themes.js';
import { announce } from './announce.js';
import { toggleMenu, isMenuOpen, closeMenus, buildMenuCaretHTML, buildTagIconHTML } from './components.js';
import { keepFocus } from './focus.js';
import { RatePopup } from './rate-popup.js';
import { ThemeBar } from './theme-bar.js';
import { VoteStrip } from './vote-strip.js';
import { getEntriesScroller } from './rendering.js';
import { showUndoToast } from './toasts.js';

export const TOP_LEVEL = 3;

function buildStackHTML(rating, down) {
  const size = down ? 1 : Math.min(Math.max(rating, 1), TOP_LEVEL);
  return `<span class="rate-face${rating ? '' : ' rate-off'}"><svg class="thumbs thumbs-${size}${down ? ' thumbs-down' : ''}" aria-hidden="true"><use href="#icon-thumb-${size}"/></svg>${rating > TOP_LEVEL ? `<small>${rating}</small>` : ''}</span>`;
}

// One either way is the bare icon, and more add the number.
export function buildFaceHTML(rating, { down = rating < 0 } = {}) {
  if (togglesVotes()) return buildStackHTML(rating, down);
  const size = Math.abs(rating);
  const icon = `<span class="rate-icon">${down ? '👎' : '👍'}</span>`;
  return `<span class="rate-face${rating ? '' : ' rate-off'}">${icon}${size > 1 ? `<small>${size}</small>` : ''}</span>`;
}

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for these.
export function buildThemeCellsHTML({ inListbox = false } = {}) {
  if (!themeOpen()) return '';
  const tab = inListbox ? ' tabindex="-1"' : '';
  return `<span class="rate"><button type="button" class="rate-down"${tab}></button>`
    + `<button type="button" class="rate-up"${tab}></button>`
    + `<button type="button" class="rate-tag"${tab}>${buildTagIconHTML()}</button></span><span class="tags-cell"></span><span class="clue-cell"></span>`;
}

export function paintRate(el, row) {
  const rating = ratingOf(row);
  const label = themeRowLabel(row);
  const [down, up, tag] = el.children;
  tag.setAttribute('aria-label', `Tag ${label}`);
  if (hasOneThumb()) {
    up.innerHTML = buildFaceHTML(rating);
    up.setAttribute('aria-pressed', String(rating !== 0));
    up.setAttribute('aria-label', `Rate ${label}, ${rating > 0 ? `thumbs up ${rating}` : rating ? 'thumbs down' : 'not rated'}`);
    return;
  }
  up.innerHTML = buildFaceHTML(Math.max(rating, 0));
  down.innerHTML = buildFaceHTML(Math.min(rating, 0), { down: true });
  up.setAttribute('aria-pressed', String(rating > 0));
  down.setAttribute('aria-pressed', String(rating < 0));
  up.setAttribute('aria-label', `Thumbs up, ${label}${rating > 0 ? `, ${rating}` : ''}`);
  down.setAttribute('aria-label', `Thumbs down, ${label}${rating < 0 ? `, ${-rating}` : ''}`);
}

// Going through results one by one would pile these up, so a new one replaces the last.
let dismissLast = null;
export function offerUndo(msg, undo) {
  dismissLast?.();
  dismissLast = showUndoToast(msg, undo);
}

// Temporary: the Voting switch in Options.
const voting = () => document.documentElement.dataset.voting;
export const togglesVotes = () => ['toggle', 'strip', 'one'].includes(voting());
export const clearsInStrip = () => ['strip', 'one'].includes(voting());
export const hasOneThumb = () => voting() === 'one';

function toggled(rows, by) {
  if (rows.every(row => ratingOf(row) * by > 0)) return () => 0;
  return rating => (rating * by > 0 ? rating : by);
}

const thumbName = rating => (rating > TOP_LEVEL ? `👍 ${rating}` : rating > 0 ? '👍'.repeat(rating) : '👎');

// `careful`: a single press may lose a rating above one, so there's an Undo for that.
export async function rateRows(rows, next, { careful = false } = {}) {
  const was = rows.map(ratingOf), changed = was.filter(rating => next(rating) !== rating);
  if (!changed.length) return;
  const to = next(changed[0]), face = to > changed[0] ? '👍' : '👎';
  const undo = await rate(rows, next);
  if (!undo) return;
  const label = themeRowLabel(rows[0]), [from] = was, cleared = !to && togglesVotes();
  if (rows.length > 1) {
    const results = pluralize(changed.length, 'result', 'results');
    offerUndo(cleared ? `Cleared the ratings from ${results}` : togglesVotes() ? `Rated ${results} ${thumbName(to)}` : `${face} ${results}`, undo);
  }
  else if (isHidden(to)) offerUndo(`${cleared ? '' : `${face} `}<b>${esc(label)}</b> is hidden`, undo);
  else if (careful && Math.abs(from) > 1) offerUndo(cleared ? `Cleared ${thumbName(from)} from <b>${esc(label)}</b>` : `<b>${esc(label)}</b> went from ${thumbName(from)} to ${thumbName(to)}`, undo);
  else announce('rating', `${label}, ${to || 'not rated'}`);
}

// Among several, the ones without a rating go first, and the rest stay put: picking out a few
// and then rating everything down spares the few. Returns whether that hides them.
function countThumb(rows, by, anchor) {
  const firsts = rows.some(row => !ratingOf(row)), next = rating => (firsts && rating ? rating : rating + by);
  const single = rows.length === 1, to = next(ratingOf(rows[0])), gone = isHidden(single ? to : by);
  rateRows(rows, next);
  if (anchor && single && !gone && by > 0 && to > 0) RatePopup.open(rows, anchor);
  else if (gone || !single || !RatePopup.isFor(rows[0])) RatePopup.close();
  return gone;
}

function stripThumb(rows, by, anchor, keysAt, stripOpts) {
  const asks = rows.every(row => ratingOf(row) * by > 0) || (rows.length === 1 && ratingOf(rows[0]) > 1);
  if (!asks) return toggleThumb(rows, by, anchor, stripOpts);
  RatePopup.close();
  VoteStrip.open(rows, anchor ?? keysAt, { ...stripOpts, focus: !anchor || stripOpts.focus });
  return false;
}

function toggleThumb(rows, by, anchor, stripOpts) {
  const asks = anchor && rows.length === 1 && ratingOf(rows[0]) > 1;
  const next = asks ? rating => rating : toggled(rows, by), gone = rows.some(row => isHidden(next(ratingOf(row))));
  RatePopup.close();
  rateRows(rows, next, { careful: true });
  if (anchor && !gone) VoteStrip.open(rows, anchor, stripOpts); else VoteStrip.close();
  return gone;
}

export function pressThumb(rows, by, { popupAt = null, stripAt = null, ...stripOpts } = {}) {
  if (clearsInStrip() && (stripAt || popupAt)) return stripThumb(rows, by, stripAt, popupAt, stripOpts);
  return togglesVotes() ? toggleThumb(rows, by, stripAt, stripOpts) : countThumb(rows, by, popupAt);
}

// The thumbs always rate, so the number on one is what opens the popup by itself.
export function clickRate(btn, row, { target, detail, pointerType }) {
  if (getEntriesScroller()?.ratingsHeld) return;
  if (btn.matches('.rate-tag')) { RatePopup.open([row], btn, { focus: 'tags' }); return; }
  if (target.closest('small') && !togglesVotes()) { RatePopup.open([row], btn); return; }
  if (hasOneThumb() && (pointerType !== 'mouse' || !detail || ratingOf(row))) { VoteStrip.open([row], btn, { focus: !detail }); return; }
  pressThumb([row], btn.matches('.rate-up') ? 1 : -1, { popupAt: btn, stripAt: btn, focus: !detail });
}

// ── The filter ──

// On and off has a single thumbs down, and any lower ones saved by Counts up go by it.
const shownLevels = () => (togglesVotes() ? ratingLevels().filter(n => n >= -1) : ratingLevels());
function levelCount(counts, level) {
  if (!togglesVotes() || level >= 0) return counts.get(level);
  return [...counts].reduce((sum, [n, count]) => sum + (n < 0 ? count : 0), 0);
}
function showShownLevel(level, on) {
  const levels = togglesVotes() && level < 0 ? ratingLevels().filter(n => n < 0) : [level];
  for (const n of levels) showLevel(n, on);
}

const levelName = n => (n ? buildFaceHTML(n) : 'Unrated');
const tagName = tag => (tag === UNTAGGED ? 'Untagged' : tag);

function levelSummary() {
  const levels = shownLevels(), shown = levels.filter(n => !isHidden(n));
  const min = shown.at(-1);
  if (shown.length === levels.length) return null;
  if (!shown.length) return 'No ratings';
  if (min > 0 && shown.length === levels.filter(n => n >= min).length) return togglesVotes() ? `${buildFaceHTML(min)}+` : `👍 ${min}+`;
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

const hiddenLevels = () => shownLevels().filter(isHidden).map(n => (n ? `thumbs ${n > 0 ? 'up' : 'down'}${Math.abs(n) > 1 ? ` ${Math.abs(n)}` : ''}` : 'unrated'));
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
