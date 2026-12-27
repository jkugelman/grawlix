'use strict';

// ─── Stars ────────────────────────────────────────────────────────────────────
// The button on a result that saves it, with a rating of one to five.

import { themeRowLabel } from '../engine/theme-rows.js';
import { starsOf, setStars } from '../data/themes.js';
import { announce } from './announce.js';
import { toggleChoiceMenu } from './components.js';

export const MAX_STARS = 5;
const CHOICES = [5, 4, 3, 2, 1].map(n => ({ value: String(n), label: '★'.repeat(n) }));

export const buildStarsHTML = n => (n ? `★${n > 1 ? `<small>${n}</small>` : ''}` : '☆');

// `inListbox`: the results listbox keeps focus on itself, and has its own keys for this.
export const buildBookmarkHTML = ({ inListbox = false } = {}) =>
  `<button type="button" class="bookmark"${inListbox ? ' tabindex="-1"' : ''} title="Star${inListbox ? ' (1 to 5)' : ''}">☆</button>`;

export function paintBookmark(btn, row) {
  const stars = starsOf(row);
  btn.innerHTML = buildStarsHTML(stars);
  btn.setAttribute('aria-pressed', String(stars > 0));
  btn.setAttribute('aria-label', `Star ${themeRowLabel(row)}${stars ? `, ${stars} of ${MAX_STARS}` : ''}`);
  return stars > 0;
}

export function rate(rows, stars) {
  if (rows.length && setStars(rows, stars)) announce('bookmark', stars ? `Rated ${stars}` : 'Star removed');
}

export function clickStar(btn, row) {
  const stars = starsOf(row);
  if (!stars) { rate([row], 1); return; }
  toggleChoiceMenu(btn, {
    choices: [...CHOICES, { value: '0', label: 'Remove' }],
    current: String(stars),
    onPick: n => rate([row], Number(n)),
  });
}
