'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The thumbs up and down on a result.
// A rating is a number: that many thumbs up, -1 for thumbs down, or 0 for unrated.

import { esc, pluralize } from '../core/util.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import {
  ratingOf, rate, isHidden, leavesView, ratingLevels, themeOpen,
} from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { announce } from './announce.js';
import { buildTipAttrs } from './control-tip.js';
import { RowSheet, usesSheet } from './row-sheet.js';
import { VoteStrip } from './vote-strip.js';
import { getEntriesScroller } from './rendering.js';
import { showUndoToast } from './toasts.js';

const MOST_THUMBS = 3;   // drawn in a stack; more than that are one and a number
export const levelLabel = rating => (!rating ? 'not rated' : rating < 0 ? 'thumbs down' : `thumbs up${rating > 1 ? ` ${rating}` : ''}`);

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
