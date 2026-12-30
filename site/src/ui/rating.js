'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result, and the filter that picks which ratings show. A rating
// goes up and down a step at a time with no end either way, and 0 is unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  starsOf, rate, isHidden, levelCounts, ratingLevels, showLevel,
} from '../data/themes.js';
import { announce } from './announce.js';
import { toggleMenu, buildMenuCaretHTML } from './components.js';
import { keepFocus } from './focus.js';
import { RatePopup } from './rate-popup.js';
import { ThemeBar } from './theme-bar.js';
import { buildHelpButtonHTML } from './theme-help.js';
import { showUndoToast } from './toasts.js';

// One either way is the bare icon, and more add the number.
export function buildFaceHTML(stars) {
  const size = Math.abs(stars);
  const icon = `<span class="rate-icon">${stars < 0 ? '👎' : '👍'}</span>`;
  return `<span class="rate-face${stars ? '' : ' rate-off'}">${icon}${size > 1 ? `<small>${size}</small>` : ''}</span>`;
}

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for these.
export function buildRateHTML({ inListbox = false, tag = true } = {}) {
  const tab = inListbox ? ' tabindex="-1"' : '';
  const key = k => (inListbox ? ` (${k})` : '');
  return `<span class="rate"><button type="button" class="rate-down"${tab} title="Thumbs down${key('D')}"></button>`
    + `<button type="button" class="rate-up"${tab} title="Thumbs up${key('L')}"></button>`
    + (tag ? `<button type="button" class="rate-tag"${tab} title="Tag${key('T')}">🏷️</button>` : '') + '</span>';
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
  tag?.setAttribute('aria-label', `Tag ${label}`);
  return stars;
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
  const stars = starsOf(row);
  if (btn.matches('.rate-tag')) { RatePopup.open([row], btn, { focusTags: true }); return; }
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

// It's with the other filters, and goes with the open list.
export function buildLevelFilterHTML() {
  return `<div class="stat range-filter level-filter"><span class="stat-label">Ratings${buildHelpButtonHTML('filter', 'About the Ratings filter')}</span>`
    + `<button type="button" class="level-btn" aria-haspopup="menu" aria-expanded="false" title="Pick which ratings to show">${levelBtnHTML()}</button></div>`;
}

const levelBtnHTML = () => `<span>${levelSummary()}</span>${buildMenuCaretHTML()}`;
const levelName = n => (n ? buildFaceHTML(n) : 'Unrated');

function levelSummary() {
  const levels = ratingLevels(), shown = levels.filter(n => !isHidden(n));
  const min = shown.at(-1);
  if (shown.length === levels.length) return 'All';
  if (!shown.length) return 'None';
  if (min > 0 && shown.length === levels.filter(n => n >= min).length) return `👍 ${min}+`;
  if (min === 0 && shown.length === levels.filter(n => n >= 0).length) return 'Hide 👎';
  if (shown.length === 1) return levelName(min);
  return `${shown.length} of ${levels.length}`;
}

let levelMenu;

function renderLevelMenu() {
  const counts = levelCounts();
  const item = (key, on, label, count) =>
    `<button type="button" role="menuitemcheckbox" aria-checked="${on}" data-key="${key}">${label}<small>${count ? count.toLocaleString() : ''}</small></button>`;
  keepFocus(levelMenu, () => {
    levelMenu.innerHTML = ratingLevels().map(n => item(n, !isHidden(n), levelName(n), counts.get(n))).join('');
  });
}

function onLevelMenu(e) {
  const btn = e.target.closest('button');
  if (!btn) return;
  showLevel(Number(btn.dataset.key), btn.getAttribute('aria-checked') !== 'true');
}

export function syncLevelFilter() {
  const btn = document.querySelector('#stats .level-btn');
  if (btn) btn.innerHTML = levelBtnHTML();
  if (levelMenu?.matches(':popover-open')) renderLevelMenu();
}

export function mountRatings() {
  levelMenu = document.createElement('div');
  levelMenu.className = 'split-btn-menu choice-menu level-menu';
  levelMenu.setAttribute('popover', 'manual');
  levelMenu.setAttribute('role', 'menu');
  levelMenu.setAttribute('aria-label', 'Ratings to show');
  levelMenu.addEventListener('click', onLevelMenu);
  document.body.append(levelMenu);
  document.addEventListener('click', e => {
    const btn = e.target.closest?.('.level-btn');
    if (!btn) return;
    renderLevelMenu();
    toggleMenu(levelMenu, btn, { align: 'left', offset: 4, stayOpen: true });
  });
}
