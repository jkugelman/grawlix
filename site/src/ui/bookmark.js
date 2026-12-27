'use strict';

// ─── Bookmarks ────────────────────────────────────────────────────────────────
// The button on a result that puts it in the current theme.

import { themeRowLabel } from '../engine/theme-rows.js';
import { isBookmarked, setBookmarked } from '../data/themes.js';
import { announce } from './announce.js';

export const buildBookmarkIconHTML = () =>
  '<svg class="bookmark-icon" aria-hidden="true" viewBox="0 0 12 15"><use href="#icon-bookmark"/></svg>';

// `inListbox`: the results listbox keeps focus on itself, and has its own key for this.
export const buildBookmarkHTML = ({ inListbox = false } = {}) =>
  `<button type="button" class="bookmark"${inListbox ? ' tabindex="-1"' : ''} title="Bookmark${inListbox ? ' (B)' : ''}">${buildBookmarkIconHTML()}</button>`;

export function paintBookmark(btn, row) {
  const on = isBookmarked(row);
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', `Bookmark ${themeRowLabel(row)}`);
  return on;
}

export function toggleBookmarks(rows) {
  if (!rows.length) return;
  const on = !rows.every(isBookmarked);
  if (setBookmarked(rows, on)) announce('bookmark', on ? 'Bookmarked' : 'Bookmark removed');
}
