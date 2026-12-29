'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The like and hide buttons on a result. How they look isn't settled, so it's all in LOOKS
// and the `rate-apart` class, and the sidebar can switch both.

import { esc, pluralize } from '../core/util.js';
import { signal } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import { starsOf, setStars, addLike, isShown } from '../data/themes.js';
import { announce } from './announce.js';
import { RatePopup } from './rate-popup.js';
import { Sidebar } from './sidebar.js';
import { showUndoToast } from './toasts.js';

// `faces` are the first levels; past the last, it carries the number.
export const LOOKS = {
  hearts: { faces: ['❤️', '💖', '💎'], off: '♡', hide: '✕' },
  thumbs: { faces: ['👍', '👍👍'], off: '👍', hide: '👎' },
  stars: { faces: ['★', '★★', '★★★'], last: '★', off: '☆', hide: '✕' },
};

export const look$ = signal('hearts');
export const apart$ = signal(false);
export function restoreLook() {
  if (LOOKS[lsLoad('rateLook')]) look$.set(lsLoad('rateLook'));
  apart$.set(lsLoad('rateApart') === '1');
}
export function setLook(name) { lsSave('rateLook', name); look$.set(name); }
export function setApart(on) { lsSave('rateApart', on ? '1' : '0'); apart$.set(on); }

export function buildFaceHTML(stars) {
  const { faces, last, off, hide } = LOOKS[look$.peek()];
  if (stars === 0) return `<span class="rate-face">${hide}</span>`;
  if (!stars) return `<span class="rate-face rate-off">${off}</span>`;
  if (stars <= faces.length) return `<span class="rate-face">${faces[stars - 1]}</span>`;
  return `<span class="rate-face">${last ?? [...faces.at(-1)][0]}<small>${stars}</small></span>`;
}

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for these.
export function buildRateHTML({ inListbox = false } = {}) {
  const tab = inListbox ? ' tabindex="-1"' : '';
  const key = k => (inListbox ? ` (${k})` : '');
  return `<span class="rate"><button type="button" class="rate-like"${tab} title="Like${key('L')}"></button>`
    + `<button type="button" class="rate-hide"${tab} title="Hide${key('X')}"></button></span>`;
}

export function paintRate(el, row) {
  const stars = starsOf(row);
  const label = themeRowLabel(row);
  const [like, hide] = el.children;
  like.innerHTML = buildFaceHTML(stars || null);
  like.setAttribute('aria-pressed', String(stars > 0));
  like.setAttribute('aria-label', stars > 0 ? `Liked ${label}, ${stars}` : `Like ${label}`);
  hide.innerHTML = buildFaceHTML(0);
  hide.setAttribute('aria-pressed', String(stars === 0));
  hide.setAttribute('aria-label', `Hide ${label}`);
  return stars;
}

const describe = rows => (rows.length === 1 ? esc(themeRowLabel(rows[0])) : pluralize(rows.length, 'result', 'results'));

// Going through results one by one would pile these up, so a new one replaces the last.
let dismissLast = null;
export function offerUndo(msg, undo) {
  dismissLast?.();
  dismissLast = showUndoToast(msg, undo);
}

function tell(what, rows, undo) {
  if (undo) offerUndo(`${what} ${describe(rows)}`, undo);
}

export async function hideRows(rows) {
  const undo = await setStars(rows, 0);
  if (rows.length > 1 || !isShown(0)) tell('Hid', rows, undo);
}

export async function likeRows(rows) {
  const undo = await addLike(rows, 1);
  if (rows.length > 1) tell('Liked', rows, undo);
  else if (undo) announce('rating', `Liked, ${starsOf(rows[0])}`);
}

// Taking the last like away takes the row out, along with anything written on it.
export async function unlikeRow(row, written) {
  const undo = await addLike([row], -1);
  if (written && starsOf(row) === null) tell('Removed', [row], undo);
}

// The first press likes. Later ones only add to it while the popup is up, so coming back to
// an entry to read or edit what's on it doesn't raise its rating.
export function clickRate(btn, row) {
  const stars = starsOf(row);
  if (btn.classList.contains('rate-hide')) {
    RatePopup.close();
    if (stars === 0) setStars([row], null);
    else hideRows([row]);
    return;
  }
  if (!stars) { likeRows([row]); fly(btn); }
  else if (RatePopup.isFor(row)) likeRows([row]);
  RatePopup.open([row], btn);
}

// Shows where a new like went.
function fly(from) {
  const to = Sidebar.likeTarget();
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
