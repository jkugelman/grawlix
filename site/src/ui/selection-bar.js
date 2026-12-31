'use strict';

// ─── Selection bar ────────────────────────────────────────────────────────────
// Pops up while several results are selected, to rate or tag them all at once.

import { currentTheme } from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { buildTagIconHTML } from './components.js';
import { getEntriesScroller } from './rendering.js';
import { buildFaceHTML } from './rating.js';
import { RatePopup } from './rate-popup.js';

export const SelectionBar = (() => {
  let el, shown = false;

  // One selected row on a computer is just where you are; on a phone it took a long press.
  function refresh() {
    const scroller = getEntriesScroller(), n = scroller?.selectionCount() ?? 0;
    const show = currentTheme().starring && !scroller?.ratingsHeld && n >= (isMobile() ? 1 : 2);
    if (show) {
      el.querySelector('.selection-count').textContent = `${n.toLocaleString()} selected`;
      el.querySelector('.selection-up').innerHTML = `${buildFaceHTML(1)} Up`;
      el.querySelector('.selection-down').innerHTML = `${buildFaceHTML(-1)} Down`;
    }
    if (show === shown) return;
    shown = show;
    el.hidden = !show;
    document.documentElement.classList.toggle('selecting', show);
    if (show) RatePopup.close();
  }

  function mount() {
    el = document.createElement('div');
    el.className = 'selection-bar';
    el.hidden = true;
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Selected results');
    el.innerHTML = `<span class="selection-count"></span>
      <button type="button" class="selection-down" title="Thumbs down (D)"></button>
      <button type="button" class="selection-up" title="Thumbs up (L)"></button>
      <button type="button" class="selection-tag" title="Tag (T)">${buildTagIconHTML()} Tag</button>
      <button type="button" class="selection-clear" aria-label="Clear the selection" title="Clear (Esc)">✕</button>`;
    document.body.append(el);
    el.addEventListener('mousedown', e => e.preventDefault());   // the results keep focus, and their keys
    el.addEventListener('click', e => {
      const btn = e.target.closest('button'), scroller = getEntriesScroller();
      if (!btn) return;
      if (btn.matches('.selection-up')) scroller.rateSelection(1);
      else if (btn.matches('.selection-down')) scroller.rateSelection(-1);
      else if (btn.matches('.selection-tag')) scroller.tagSelection(btn);
      else scroller.clearSelection();
    });
  }

  const tagButton = () => (shown ? el.querySelector('.selection-tag') : null);

  return { mount, refresh, tagButton };
})();
