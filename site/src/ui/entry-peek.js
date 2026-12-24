'use strict';

// ─── Entry peek ───────────────────────────────────────────────────────────────

import { onViewportMove } from './components.js';

const SHOW_DELAY = 250;
const EDGE = 8;

export const EntryPeek = (() => {
  let el, timer;
  let anchor = null;    // the cell the open peek covers
  let hovered = null;   // outlives a click's dismissal, so the peek stays away until the mouse leaves

  // Fractional widths: rounded ones can call a cell whole when its ellipsis shows.
  function isCut(cell) {
    const text = document.createRange();
    text.selectNodeContents(cell);
    const { right } = text.getBoundingClientRect(), box = cell.getBoundingClientRect();
    const chains = cell.closest('.group-chains')?.getBoundingClientRect();
    return right > box.right + 0.5 || !!chains && right > chains.right;
  }

  function show(cell) {
    clearTimeout(timer);
    if (!cell.isConnected || !isCut(cell)) { hide(); return; }
    anchor = cell;
    el.innerHTML = cell.innerHTML;
    el.showPopover();
    const box = cell.getBoundingClientRect(), style = getComputedStyle(el);
    const inset = side => parseFloat(style[`padding${side}`]) + parseFloat(style[`border${side}Width`]);
    const left = box.left - inset('Left');
    el.style.maxWidth = `${window.innerWidth - left - EDGE}px`;
    el.style.left = `${left}px`;
    el.style.top = `${box.top - inset('Top')}px`;
  }

  function hide() {
    clearTimeout(timer);
    if (!anchor) return;
    anchor = null;
    el.hidePopover();
  }

  function hover(cell) {
    if (cell === hovered) return;
    hovered = cell;
    clearTimeout(timer);
    if (!cell) hide();
    else if (anchor) show(cell);
    else timer = setTimeout(show, SHOW_DELAY, cell);
  }

  // A repaint can put another entry under a still mouse, and the peek would go on
  // showing the old one.
  function refresh() {
    if (anchor && !anchor.isConnected) { hide(); hovered = null; }
  }

  function mount() {
    el = document.createElement('div');
    el.className = 'entry-peek entry-row-font';
    el.setAttribute('popover', 'manual');
    el.setAttribute('aria-hidden', 'true');   // the cell already reads its whole text
    document.body.appendChild(el);

    document.addEventListener('pointerover', e => {
      if (e.pointerType !== 'mouse' || e.buttons) return;
      hover(e.target.closest('.entries-table-rows .atom-entry'));
    });
    document.documentElement.addEventListener('pointerleave', () => hover(null));
    document.addEventListener('pointerdown', hide, true);
    onViewportMove(el, hide);
  }

  return { mount, refresh };
})();
