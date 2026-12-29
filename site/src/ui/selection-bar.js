'use strict';

// ─── Selection bar ────────────────────────────────────────────────────────────
// Pops up while several results are selected, to like, hide or tag them all at once.

import { currentTheme } from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { getEntriesScroller } from './rendering.js';
import { buildFaceHTML } from './rating.js';
import { RatePopup } from './rate-popup.js';

export const SelectionBar = (() => {
  let el, shown = false;

  // One selected row on a computer is just where you are; on a phone it took a long press.
  function refresh() {
    const n = getEntriesScroller()?.selectionCount() ?? 0;
    const show = currentTheme().starring && n >= (isMobile() ? 1 : 2);
    if (show) {
      el.querySelector('.selection-count').textContent = `${n.toLocaleString()} selected`;
      el.querySelector('.selection-like').innerHTML = `${buildFaceHTML(1)} Like`;
      el.querySelector('.selection-hide').innerHTML = `${buildFaceHTML(0)} Hide`;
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
      <button type="button" class="selection-like" title="Like (L)"></button>
      <button type="button" class="selection-hide" title="Hide (X)"></button>
      <button type="button" class="selection-tag" title="Tag (T)">🏷️ Tag</button>
      <button type="button" class="selection-clear" aria-label="Clear the selection" title="Clear (Esc)">✕</button>`;
    document.body.append(el);
    el.addEventListener('mousedown', e => e.preventDefault());   // the results keep focus, and their keys
    el.addEventListener('click', e => {
      const btn = e.target.closest('button'), scroller = getEntriesScroller();
      if (!btn) return;
      if (btn.matches('.selection-like')) scroller.likeSelection();
      else if (btn.matches('.selection-hide')) scroller.hideSelection();
      else if (btn.matches('.selection-tag')) scroller.tagSelection(btn);
      else scroller.clearSelection();
    });
  }

  const tagButton = () => (shown ? el.querySelector('.selection-tag') : null);

  return { mount, refresh, tagButton };
})();
