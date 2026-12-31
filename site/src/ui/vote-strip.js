'use strict';

// ─── Vote strip ───────────────────────────────────────────────────────────────
// The thumbs to pick a rating from, beside the ones in the results or above the selection bar.

import { isHidden, ratingOf } from '../data/themes.js';
import { buildTagIconHTML, onViewportMove } from './components.js';
import { moveFocus } from './focus.js';
import { TOP_LEVEL, buildFaceHTML, clearsInStrip, hasOneThumb, rateRows } from './rating.js';
import { RatePopup } from './rate-popup.js';

const AWAY_MS = 600, HOVER_MS = 100, HOVER_AWAY_MS = 250;
// The strip opens with 👍 under the mouse, so the second click of a pair would turn a 👍👍👍 into it.
const SETTLE_MS = 400;
const NO_VOTE = '<svg class="no-vote" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M6 18 18 6"/></svg>';

export const VoteStrip = (() => {
  let el, rows = null, anchor = null, onHidden = null, away = 0, stopFollowing = null;
  let hoverTimer = 0, settled = 0, stays = false, quiet = null;

  const isOpen = () => !!rows;

  function refresh() {
    if (!isOpen()) return;
    const lit = current();
    const button = n => {
      const name = `Thumbs ${n > 0 ? 'up' : 'down'}${n > 1 ? ` ${n}` : ''}`;
      return `<button type="button" data-level="${n}" aria-pressed="${n === lit}" aria-label="${name}">${buildFaceHTML(n)}</button>`;
    };
    el.querySelector('div').innerHTML = `${button(-1)}${clearsInStrip() ? `<button type="button" data-level="0" aria-pressed="${lit === 0}" aria-label="No vote" title="No vote">${NO_VOTE}</button>` : '<i></i>'}${Array.from({ length: TOP_LEVEL }, (_, i) => button(i + 1)).join('')}`;
  }

  function current() {
    const levels = new Set(rows.map(row => Math.max(-1, ratingOf(row))));
    return levels.size === 1 ? [...levels][0] : null;
  }

  function place() {
    const bar = anchor.closest('.selection-bar'), at = (bar ?? anchor.closest('.rate')).getBoundingClientRect();
    const { width, height } = el.getBoundingClientRect(), room = document.documentElement.clientWidth;
    const right = at.right + 2;
    const left = bar ? at.left + (at.width - width) / 2 : right + width + 8 <= room ? right : at.left - width - 2;
    const mark = !bar && hasOneThumb() && anchor.querySelector('.thumbs');
    const lined = mark ? mark.getBoundingClientRect().left - (el.querySelector('[data-level="1"] .thumbs').getBoundingClientRect().left - el.getBoundingClientRect().left) : left;
    el.style.left = `${Math.max(4, Math.min(lined, room - width - 4))}px`;
    el.style.top = `${bar ? at.top - height - 8 : at.top + (at.height - height) / 2}px`;
  }

  function open(forRows, from, { focus = false, hidden = null } = {}) {
    clearTimeout(away);
    clearTimeout(hoverTimer);
    away = 0;
    rows = forRows;
    anchor = from;
    onHidden = hidden;
    stays = hasOneThumb() && !focus && !from.closest('.selection-bar') && matchMedia('(hover: hover)').matches;
    settled = stays && ratingOf(rows[0]) ? performance.now() + SETTLE_MS : 0;
    el.hidden = false;
    document.documentElement.classList.toggle('rating-selection', !!from.closest('.selection-bar'));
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
    const was = current(), picked = rows, hidden = onHidden;
    if (level === 1 && performance.now() < settled) return;
    settled = 0;
    const to = was === level && !clearsInStrip() ? 0 : level;
    if (!stays || isHidden(to)) close();
    rateRows(picked, () => to);
    if (isHidden(to)) hidden?.();
  }

  function hover(btn, getRow) {
    if (!hasOneThumb() || btn === quiet || (isOpen() && anchor === btn)) return;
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
      RatePopup.open(tagged, from, { focus: 'tags' });
    });
    document.addEventListener('pointerdown', e => {
      clearTimeout(hoverTimer);
      if (isOpen() && !e.target.closest?.('#vote-strip, .rate, .selection-up, .selection-down')) close();
    }, true);
    document.addEventListener('keydown', e => {
      if (!isOpen() || (el.contains(e.target) && e.key !== 'Escape')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
      quiet = anchor;
      close();
    }, true);
    document.addEventListener('pointermove', e => {
      if (quiet && !quiet.contains(e.target)) quiet = null;
      if (!isOpen() || e.pointerType === 'touch') return;
      const near = el.contains(e.target) || (anchor.closest('.selection-bar') ?? anchor.closest('.rate')).contains(e.target);
      if (near) { clearTimeout(away); away = 0; }
      else away ||= setTimeout(close, stays ? HOVER_AWAY_MS : AWAY_MS);
    });
  }

  return { mount, open, close, refresh, hover };
})();
