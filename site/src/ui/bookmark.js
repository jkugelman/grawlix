'use strict';

// ─── Stars ────────────────────────────────────────────────────────────────────
// The button on a result that rates it, from zero to five.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import { starsOf, setStars, isShown, storedRows, restoreRows, currentTheme } from '../data/themes.js';
import { announce } from './announce.js';
import { toggleChoiceMenu } from './components.js';
import { showUndoToast } from './toasts.js';

export const MAX_STARS = 5;
const UNRATE = 'unrate';
const CHOICES = [
  ...[5, 4, 3, 2, 1].map(n => ({ value: String(n), label: '★'.repeat(n) })),
  { value: '0', label: '0 stars' }, { value: UNRATE, label: 'Not rated' },
];

export const buildStarsHTML = n => (n === null ? '☆' : n === 0 ? '<span class="star-zero">0</span>' : `★${n > 1 ? `<small>${n}</small>` : ''}`);

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for this.
export const buildBookmarkHTML = ({ inListbox = false } = {}) =>
  `<button type="button" class="bookmark"${inListbox ? ' tabindex="-1"' : ''} title="Star${inListbox ? ' (0 to 5)' : ''}">☆</button>`;

export function paintBookmark(btn, row) {
  const stars = starsOf(row);
  btn.innerHTML = buildStarsHTML(stars);
  btn.setAttribute('aria-pressed', String(stars > 0));
  btn.setAttribute('aria-label', `Star ${themeRowLabel(row)}${stars === null ? '' : `, ${stars} of ${MAX_STARS}`}`);
  return stars > 0;
}

export function rate(rows, stars) {
  if (!rows.length) return;
  const { id } = currentTheme();
  const before = storedRows(rows);
  if (!setStars(rows, stars)) return;
  announce('bookmark', stars === null ? 'Rating removed' : `Rated ${stars}`);
  // Gone from the results, or a note gone with its row: offer the way back.
  if (isShown(stars) && !(stars === null && before.length)) return;
  const what = rows.length === 1 ? esc(themeRowLabel(rows[0])) : pluralize(rows.length, 'result', 'results');
  showUndoToast(stars === null ? `Removed ${what}` : `Hid ${what}`, () => restoreRows(rows, before, id));
}

export function clickStar(btn, row) {
  const stars = starsOf(row);
  if (stars === null) { rate([row], 1); return; }
  toggleChoiceMenu(btn, {
    choices: CHOICES,
    flip: true,
    current: String(stars),
    onPick: n => rate([row], n === UNRATE ? null : Number(n)),
  });
}
