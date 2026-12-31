'use strict';

// ─── Vote strip ───────────────────────────────────────────────────────────────
// The ratings to pick from. It opens over a row's own thumb, with 👍 right under the mouse, or
// above the selection bar.

import { isHidden, ratingOf } from '../data/themes.js';
import { onViewportMove } from './components.js';
import { moveFocus } from './focus.js';
import { buildVotesHTML, pickLevel } from './rating.js';

const HOVER_MS = 100, AWAY_MS = 250, BAR_AWAY_MS = 600;
// The strip opens with 👍 under the mouse, so the second click of a pair would turn a 👍👍👍 into it.
const SETTLE_MS = 400;

export const VoteStrip = (() => {
  let el, rows = null, anchor = null, onHidden = null, away = 0, stopFollowing = null;
  let hoverTimer = 0, settled = 0, quiet = null;

  const isOpen = () => !!rows;

  function refresh() {
    if (!isOpen()) return;
    el.querySelector('div').innerHTML = buildVotesHTML(rows);
  }

  function place() {
    const bar = anchor.closest('.selection-bar'), at = (bar ?? anchor.closest('.rate')).getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    el.style.left = el.style.maxWidth = '';
    el.classList.remove('grows-up');
    if (bar) {
      const { width, height } = el.getBoundingClientRect();
      el.style.left = `${Math.max(4, Math.min(at.left + (at.width - width) / 2, clientWidth - width - 4))}px`;
      el.style.top = `${at.top - height - 8}px`;
      return;
    }
    const thumbAt = within => within.querySelector('.thumbs').getBoundingClientRect().left;
    const up = el.querySelector('[data-level="1"]');
    const left = Math.max(4, thumbAt(anchor.closest('.rate')) - (thumbAt(up) - el.getBoundingClientRect().left));
    el.style.left = `${left}px`;
    el.style.maxWidth = `${clientWidth - left - 4}px`;
    const { height } = el.getBoundingClientRect(), row = up.offsetHeight + 2, top = at.top + (at.height - row) / 2;
    const growsUp = top + height > clientHeight - 4;
    el.classList.toggle('grows-up', growsUp);
    el.style.top = `${growsUp ? top + row - height : top}px`;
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
    pickLevel(picked, level);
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
    document.body.insertAdjacentHTML('beforeend', `<div id="vote-strip" role="group" aria-label="Rating" hidden><div class="votes"></div></div>`);
    el = document.getElementById('vote-strip');
    el.addEventListener('mousedown', e => e.preventDefault());   // the results keep focus, and their keys
    el.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (btn) pick(Number(btn.dataset.level));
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
