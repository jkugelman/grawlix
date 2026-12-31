'use strict';

// ─── Selection bar ────────────────────────────────────────────────────────────
// Pops up while several results are selected, to rate or tag them all at once.

import { themeOpen } from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { buildTagIconHTML } from './components.js';
import { buildTipAttrs } from './control-tip.js';
import { getEntriesScroller } from './rendering.js';
import { buildFaceHTML } from './rating.js';
import { TagPopup } from './tag-popup.js';

export const SelectionBar = (() => {
  let el, shown = false;

  // One selected row on a computer is just where you are; on a phone it took a long press.
  function refresh() {
    const scroller = getEntriesScroller(), n = scroller?.selectionCount() ?? 0;
    const show = themeOpen() && !scroller?.ratingsHeld && n >= (isMobile() ? 1 : 2);
    if (show) {
      el.querySelector('.selection-count').textContent = `${n.toLocaleString()} selected`;
      el.querySelector('.selection-up').innerHTML = `${buildFaceHTML(1)} Up`;
      el.querySelector('.selection-down').innerHTML = `${buildFaceHTML(-1)} Down`;
    }
    if (show === shown) return;
    shown = show;
    el.hidden = !show;
    document.documentElement.classList.toggle('selecting', show);
    if (show) TagPopup.close();
  }

  function mount() {
    el = document.createElement('div');
    el.className = 'selection-bar';
    el.hidden = true;
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Selected results');
    el.innerHTML = `<span class="selection-count"></span>
      <button type="button" class="selection-down" aria-label="Thumbs down"${buildTipAttrs('Thumbs down', '-')}></button>
      <button type="button" class="selection-up" aria-label="Thumbs up"${buildTipAttrs('Thumbs up', '+')}></button>
      <button type="button" class="selection-tag"${buildTipAttrs('Tag', 'T')}>${buildTagIconHTML()} Tag</button>
      <button type="button" class="selection-clear" aria-label="Clear the selection"${buildTipAttrs('Clear', 'Esc')}>✕</button>`;
    document.body.append(el);
    el.addEventListener('mousedown', e => e.preventDefault());   // the results keep focus, and their keys
    el.addEventListener('click', e => {
      const btn = e.target.closest('button'), scroller = getEntriesScroller();
      if (!btn) return;
      if (btn.matches('.selection-up')) scroller.rateSelection(1, btn);
      else if (btn.matches('.selection-down')) scroller.rateSelection(-1, btn);
      else if (btn.matches('.selection-tag')) scroller.tagSelection(btn);
      else scroller.clearSelection();
    });
  }

  const tagButton = () => (shown ? el.querySelector('.selection-tag') : null);

  return { mount, refresh, tagButton };
})();
