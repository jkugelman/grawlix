'use strict';

// ─── Vote strip ───────────────────────────────────────────────────────────────
// The ratings to pick from. It opens over a row's own thumb, with 👍 right under the mouse, or
// above the selection bar.

import { isHidden, ratingOf } from '../data/themes.js';
import { buildTagIconHTML, onViewportMove } from './components.js';
import { moveFocus } from './focus.js';
import { TOP_LEVEL, buildFaceHTML, levelLabel, rateRows, rowKeysWork } from './rating.js';
import { TagPopup } from './tag-popup.js';

const HOVER_MS = 100, AWAY_MS = 250, BAR_AWAY_MS = 600;
// The strip opens with 👍 under the mouse, so the second click of a pair would turn a 👍👍👍 into it.
const SETTLE_MS = 400;
const NO_VOTE = '<svg class="no-vote" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M6 18 18 6"/></svg>';

export const VoteStrip = (() => {
  let el, rows = null, anchor = null, onHidden = null, away = 0, stopFollowing = null;
  let hoverTimer = 0, settled = 0, quiet = null;

  const isOpen = () => !!rows;

  function refresh() {
    if (!isOpen()) return;
    const lit = current(), key = k => (rowKeysWork() ? ` (${k})` : '');
    const titles = { [Math.min(lit, -1)]: `Thumbs down${key('-')}`, 0: 'No vote', 1: `Thumbs up${key('+')}` };
    const button = n => `<button type="button" data-level="${n}" aria-pressed="${n === lit}" aria-label="${n ? levelLabel(n) : 'No vote'}"${titles[n] ? ` title="${titles[n]}"` : ''}>${n ? buildFaceHTML(n) : NO_VOTE}</button>`;
    el.querySelector('div').innerHTML = [Math.min(lit, -1), ...Array(TOP_LEVEL + 1).keys(), ...(lit > TOP_LEVEL ? [lit] : [])].map(button).join('');
  }

  function current() {
    const levels = new Set(rows.map(ratingOf));
    return levels.size === 1 ? [...levels][0] : null;
  }

  function place() {
    const bar = anchor.closest('.selection-bar'), at = (bar ?? anchor.closest('.rate')).getBoundingClientRect();
    const { width, height } = el.getBoundingClientRect(), room = document.documentElement.clientWidth;
    const thumbAt = within => within.querySelector('.thumbs').getBoundingClientRect().left;
    const left = bar ? at.left + (at.width - width) / 2 : thumbAt(anchor.closest('.rate')) - (thumbAt(el.querySelector('[data-level="1"]')) - el.getBoundingClientRect().left);
    el.style.left = `${Math.max(4, Math.min(left, room - width - 4))}px`;
    el.style.top = `${bar ? at.top - height - 8 : at.top + (at.height - height) / 2}px`;
  }

  function open(forRows, from, { focus = false, hidden = null } = {}) {
    clearTimeout(away);
    clearTimeout(hoverTimer);
    away = 0;
    rows = forRows;
    anchor = from;
    onHidden = hidden;
    const bar = !!from.closest('.selection-bar');
    settled = !bar && !focus && ratingOf(rows[0]) ? performance.now() + SETTLE_MS : 0;
    el.hidden = false;
    document.documentElement.classList.toggle('rating-selection', bar);
    refresh();
    place();
    stopFollowing ??= onViewportMove(el, close);
    if (focus) moveFocus(el.querySelector('[aria-pressed="true"]') ?? el.querySelector('[data-level="1"]'));
  }

  function close() {
    if (!isOpen()) return;
    clearTimeout(away);
    away = 0;
    stopFollowing();
    stopFollowing = null;
    if (el.contains(document.activeElement)) moveFocus(anchor);
    rows = anchor = onHidden = null;
    el.hidden = true;
    document.documentElement.classList.remove('rating-selection');
  }

  function pick(level) {
    if (level === 1 && performance.now() < settled) return;
    const picked = rows, hidden = onHidden;
    rest(anchor);
    close();
    rateRows(picked, level < 0 ? rating => Math.min(rating, level) : () => level);
    if (isHidden(level)) hidden?.();
  }

  function rest(btn) {
    clearTimeout(hoverTimer);
    quiet = btn;
  }

  function hover(btn, getRow) {
    if (btn === quiet || (isOpen() && anchor === btn)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      const row = btn.matches(':hover') && getRow();
      if (row) open([row], btn);
    }, HOVER_MS);
  }

  function mount() {
    document.body.insertAdjacentHTML('beforeend', `<div id="vote-strip" role="group" aria-label="Rating" hidden><div></div><button type="button" class="vote-tag" aria-label="Tag and clue">${buildTagIconHTML()}</button></div>`);
    el = document.getElementById('vote-strip');
    el.addEventListener('mousedown', e => e.preventDefault());   // the results keep focus, and their keys
    el.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.level) { pick(Number(btn.dataset.level)); return; }
      const tagged = rows, from = anchor;
      close();
      TagPopup.open(tagged, from);
    });
    document.addEventListener('pointerdown', e => {
      clearTimeout(hoverTimer);
      if (isOpen() && !e.target.closest?.('#vote-strip, .rate, .selection-up, .selection-down')) close();
    }, true);
    document.addEventListener('keydown', e => {
      if (!isOpen() || (el.contains(e.target) && e.key !== 'Escape')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
      rest(anchor);
      close();
    }, true);
    document.addEventListener('pointermove', e => {
      if (quiet && !quiet.contains(e.target)) quiet = null;
      if (!isOpen() || e.pointerType === 'touch') return;
      const near = el.contains(e.target) || (anchor.closest('.selection-bar') ?? anchor.closest('.rate')).contains(e.target);
      if (near) { clearTimeout(away); away = 0; }
      else away ||= setTimeout(close, anchor.closest('.selection-bar') ? BAR_AWAY_MS : AWAY_MS);
    });
  }

  return { mount, open, close, refresh, hover, rest };
})();
