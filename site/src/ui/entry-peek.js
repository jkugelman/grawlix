'use strict';

// ─── Entry peek ───────────────────────────────────────────────────────────────

import { onViewportMove, HoverCard } from './components.js';

const SHOW_DELAY = 250;
const EDGE = 8;

export const EntryPeek = (() => {
  let card;

  // Fractional widths: rounded ones can call a cell whole when its ellipsis shows.
  function isCut(cell) {
    const text = document.createRange();
    text.selectNodeContents(cell);
    const { right } = text.getBoundingClientRect(), box = cell.getBoundingClientRect();
    const chains = cell.closest('.group-chains')?.getBoundingClientRect();
    return right > box.right + 0.5 || !!chains && right > chains.right;
  }

  function cover(el, cell) {
    const box = cell.getBoundingClientRect(), style = getComputedStyle(el);
    const inset = side => parseFloat(style[`padding${side}`]) + parseFloat(style[`border${side}Width`]);
    const left = box.left - inset('Left');
    el.style.maxWidth = `${window.innerWidth - left - EDGE}px`;
    el.style.left = `${left}px`;
    el.style.top = `${box.top - inset('Top')}px`;
  }

  function mount() {
    const el = document.createElement('div');
    el.className = 'entry-peek entry-row-font';
    el.setAttribute('aria-hidden', 'true');   // the cell already reads its whole text

    card = new HoverCard(el, {
      selector: '.entries-table-rows .atom-entry', showDelay: SHOW_DELAY,
      fill: cell => {
        if (!isCut(cell)) return false;
        el.innerHTML = cell.innerHTML;
      },
      place: cell => cover(el, cell),
    });
    document.addEventListener('pointerdown', () => card.hide(), true);
    onViewportMove(el, () => card.hide());
  }

  return { mount, refresh: () => card.refresh() };
})();
