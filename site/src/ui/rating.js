'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which ratings and tags show. A rating
// goes up and down a step at a time with no end either way, and 0 is unrated.

import { isMobile } from '../core/platform.js';
import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  starsOf, rate, isHidden, levelCounts, ratingLevels, showLevel, UNTAGGED, tagChoices, showTags,
} from '../data/themes.js';
import { announce } from './announce.js';
import { toggleMenu, isMenuOpen, closeMenus, buildMenuCaretHTML, buildTagIconHTML } from './components.js';
import { keepFocus } from './focus.js';
import { RatePopup } from './rate-popup.js';
import { ThemeBar } from './theme-bar.js';
import { getEntriesScroller } from './rendering.js';
import { showToast, showUndoToast } from './toasts.js';

// One either way is the bare icon, and more add the number.
export function buildFaceHTML(stars) {
  const size = Math.abs(stars);
  const icon = `<span class="rate-icon">${stars < 0 ? '👎' : '👍'}</span>`;
  return `<span class="rate-face${stars ? '' : ' rate-off'}">${icon}${size > 1 ? `<small>${size}</small>` : ''}</span>`;
}

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for these.
export function buildRateHTML({ inListbox = false } = {}) {
  const tab = inListbox ? ' tabindex="-1"' : '';
  return `<span class="rate"><button type="button" class="rate-down"${tab}></button>`
    + `<button type="button" class="rate-up"${tab}></button>`
    + `<button type="button" class="rate-tag"${tab}>${buildTagIconHTML()}</button></span>`;
}

export function paintRate(el, row) {
  const stars = starsOf(row);
  const label = themeRowLabel(row);
  const [down, up, tag] = el.children;
  up.innerHTML = buildFaceHTML(Math.max(stars, 0));
  down.innerHTML = stars < 0 ? buildFaceHTML(stars) : OFF_DOWN;
  up.setAttribute('aria-pressed', String(stars > 0));
  down.setAttribute('aria-pressed', String(stars < 0));
  up.setAttribute('aria-label', `Thumbs up, ${label}${stars > 0 ? `, ${stars}` : ''}`);
  down.setAttribute('aria-label', `Thumbs down, ${label}${stars < 0 ? `, ${-stars}` : ''}`);
  tag.setAttribute('aria-label', `Tag ${label}`);
}
const OFF_DOWN = '<span class="rate-face rate-off"><span class="rate-icon">👎</span></span>';

// Going through results one by one would pile these up, so a new one replaces the last.
let dismissLast = null;
export function offerUndo(msg, undo) {
  dismissLast?.();
  dismissLast = showUndoToast(msg, undo);
}

export async function rateRows(rows, by) {
  const fresh = rows.filter(row => !starsOf(row)).length;
  const undo = await rate(rows, by);
  if (!undo) return;
  if (rows.length > 1) offerUndo(`${by > 0 ? '👍' : '👎'} ${pluralize(fresh || rows.length, 'result', 'results')}`, undo);
  else if (isHidden(starsOf(rows[0]))) offerUndo(`${by > 0 ? '👍' : '👎'} <b>${esc(themeRowLabel(rows[0]))}</b> is hidden`, undo);
  else announce('rating', `${themeRowLabel(rows[0])}, ${starsOf(rows[0]) || 'not rated'}`);
}

// The thumbs always rate, so the number on one is what opens the popup by itself.
export function clickRate(btn, row, target) {
  if (getEntriesScroller()?.ratingsHeld) return;
  const stars = starsOf(row);
  if (btn.matches('.rate-tag')) { RatePopup.open([row], btn, { focus: 'tags' }); return; }
  if (target.closest('small')) { RatePopup.open([row], btn); return; }
  const by = btn.classList.contains('rate-up') ? 1 : -1;
  rateRows([row], by);
  if (!stars && by > 0) fly(btn);
  const gone = isHidden(stars + by);
  if (stars + by > 0 && by > 0 && !gone) RatePopup.open([row], btn);
  else if (gone || !RatePopup.isFor(row)) RatePopup.close();
}

// Shows where a new like went.
function fly(from) {
  const to = ThemeBar.likeTarget();
  if (!to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  const el = document.createElement('span');
  el.className = 'rate-fly';
  el.innerHTML = buildFaceHTML(1);
  document.body.append(el);
  const [x0, y0] = [a.left + a.width / 2, a.top + a.height / 2];
  const [x1, y1] = [b.left + b.width / 2, b.top + b.height / 2];
  const at = (x, y, scale) => `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale})`;
  el.animate([
    { transform: at(x0, y0, 1), easing: 'ease-out' },
    { transform: at((x0 * 3 + x1) / 4 + 50, Math.min(y0, (y0 + y1) / 2) - 24, 1.8), offset: 0.35, easing: 'ease-in' },
    { transform: at(x1, y1, 0.9) },
  ], { duration: 650 }).finished.finally(() => {
    el.remove();
    to.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 220 });
  });
}

// ── The filter ──

const levelName = n => (n ? buildFaceHTML(n) : 'Unrated');
const tagName = tag => (tag === UNTAGGED ? 'Untagged' : tag);

const HIDE_DOWN_LABEL = 'Hide 👎';
function levelSummary() {
  const levels = ratingLevels(), shown = levels.filter(n => !isHidden(n));
  const min = shown.at(-1);
  if (shown.length === levels.length) return null;
  if (!shown.length) return 'No ratings';
  if (min > 0 && shown.length === levels.filter(n => n >= min).length) return `👍 ${min}+`;
  if (min === 0 && shown.length === levels.filter(n => n >= 0).length) return HIDE_DOWN_LABEL;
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

const NOT_IN_GROUPS = 'Ratings and tags don’t show in grouped results.';
const isOff = btn => btn.getAttribute('aria-disabled') === 'true';

export function paintFilterButtons(count, tagsBtn, starred, grouped) {
  const levels = grouped ? null : levelSummary(), tags = grouped ? '' : esc(tagSummary() ?? ''), apart = tagsApart();
  const own = levels && levels !== HIDE_DOWN_LABEL ? levels : '';
  count.innerHTML = `${buildFaceHTML(1)} ${starred.toLocaleString()}${chipHTML(own + (tags && !apart ? ` ${tags}` : ''))}${buildMenuCaretHTML()}`;
  count.setAttribute('aria-label', `${starred.toLocaleString()} rated thumbs up. ${filterLabel(hiddenLevels().concat(apart ? [] : hiddenTagNames()))}`);
  tagsBtn.hidden = !apart || !tagChoices().length;
  tagsBtn.innerHTML = `${buildTagIconHTML()}${chipHTML(tags) || 'Tags'}${buildMenuCaretHTML()}`;
  tagsBtn.setAttribute('aria-label', `Tags. ${filterLabel(hiddenTagNames())}`);
  for (const btn of [count, tagsBtn]) {
    btn.setAttribute('aria-disabled', String(grouped));
    btn.title = grouped ? NOT_IN_GROUPS : '';
  }
  if (!grouped) return;
  count.setAttribute('aria-label', `${starred.toLocaleString()} rated thumbs up. ${NOT_IN_GROUPS}`);
  tagsBtn.setAttribute('aria-label', `Tags. ${NOT_IN_GROUPS}`);
}
const FUNNEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18l-7 9v7l-4-2.500V13z"/></svg>';

const hiddenLevels = () => ratingLevels().filter(isHidden).map(n => (n ? `thumbs ${n > 0 ? 'up' : 'down'}${Math.abs(n) > 1 ? ` ${Math.abs(n)}` : ''}` : 'unrated'));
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
      + ratingLevels().map(n => item(`level:${n}`, !isHidden(n), levelName(n), counts.get(n))).join(''))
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
    const btn = e.target.closest?.('.theme-bar-count, .theme-bar-tags');
    if (!btn) return;
    if (isOff(btn)) { if (isMobile()) showToast(NOT_IN_GROUPS); return; }
    menuFor = btn;
    renderFilterMenu();
    toggleMenu(filterMenu, btn, { align: 'left', offset: 4, flip: true, stayOpen: true });
  });
}
