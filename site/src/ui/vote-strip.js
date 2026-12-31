'use strict';

// ─── Vote strip ───────────────────────────────────────────────────────────────
// The thumbs to pick a rating from, beside the ones in the results or above the selection bar.

import { isHidden, ratingLevels, ratingOf } from '../data/themes.js';
import { buildTagIconHTML, onViewportMove } from './components.js';
import { moveFocus } from './focus.js';
import { buildFaceHTML, rateRows } from './rating.js';
import { RatePopup } from './rate-popup.js';

const AWAY_MS = 600;

export const VoteStrip = (() => {
  let el, rows = null, anchor = null, onHidden = null, away = 0, stopFollowing = null;

  const isOpen = () => !!rows;

  function refresh() {
    if (!isOpen()) return;
    const levels = ratingLevels(), top = Math.max(3, levels[0] + 1), bottom = Math.min(-2, levels.at(-1) - 1);
    const lit = current();
    const button = n => {
      const name = `Thumbs ${n > 0 ? 'up' : 'down'}${Math.abs(n) > 1 ? ` ${Math.abs(n)}` : ''}`;
      return `<button type="button" data-level="${n}" aria-pressed="${n === lit}" aria-label="${name}">${buildFaceHTML(n)}</button>`;
    };
    const run = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => button(from + i)).join('');
    el.querySelector('div').innerHTML = `${run(bottom, -1)}<i></i>${run(1, top)}`;
  }

  function current() {
    const first = ratingOf(rows[0]);
    return rows.every(row => ratingOf(row) === first) ? first : null;
  }

  function place() {
    const bar = anchor.closest('.selection-bar'), at = (bar ?? anchor.closest('.rate')).getBoundingClientRect();
    const { width, height } = el.getBoundingClientRect(), room = document.documentElement.clientWidth;
    const right = at.right + 2;
    const left = bar ? at.left + (at.width - width) / 2 : right + width + 8 <= room ? right : at.left - width - 2;
    el.style.left = `${Math.max(4, left)}px`;
    el.style.top = `${bar ? at.top - height - 8 : at.top + (at.height - height) / 2}px`;
  }

  function open(forRows, from, { focus = false, hidden = null } = {}) {
    clearTimeout(away);
    away = 0;
    rows = forRows;
    anchor = from;
    onHidden = hidden;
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
    const to = current() === level ? 0 : level, picked = rows, hidden = onHidden;
    close();
    rateRows(picked, () => to);
    if (isHidden(to)) hidden?.();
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
      if (isOpen() && !e.target.closest?.('#vote-strip, .rate, .selection-up, .selection-down')) close();
    }, true);
    document.addEventListener('keydown', e => {
      if (!isOpen() || (el.contains(e.target) && e.key !== 'Escape')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
      close();
    }, true);
    document.addEventListener('pointermove', e => {
      if (!isOpen() || e.pointerType === 'touch') return;
      const near = el.contains(e.target) || (anchor.closest('.selection-bar') ?? anchor.closest('.rate')).contains(e.target);
      if (near) { clearTimeout(away); away = 0; }
      else away ||= setTimeout(close, AWAY_MS);
    });
  }

  return { mount, open, close, refresh };
})();
