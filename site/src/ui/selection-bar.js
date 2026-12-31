'use strict';

// ─── Selection bar ────────────────────────────────────────────────────────────
// Pops up while several results are selected, to rate or tag them all at once.

import { themeOpen } from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { buildTagIconHTML } from './components.js';
import { buildTipAttrs } from './control-tip.js';
import { keepFocus } from './focus.js';
import { getEntriesScroller } from './rendering.js';
import { buildVotesHTML } from './rating.js';
import { TagPopup } from './tag-popup.js';

const ROW_GAP = 4, TOAST_ROOM = 48;

export const SelectionBar = (() => {
  let el, shown = false, drawn = '', raised = 0;

  // One selected row on a computer is just where you are; on a phone it took a long press.
  function refresh() {
    const scroller = getEntriesScroller(), n = scroller?.selectionCount() ?? 0;
    const show = themeOpen() && !scroller?.ratingsHeld && n >= (isMobile() ? 1 : 2);
    if (show !== shown) {
      shown = show;
      el.hidden = !show;
      document.documentElement.classList.toggle('selecting', show);
      if (show) TagPopup.close();
    }
    if (!show) return;
    el.querySelector('.selection-count').textContent = `${n.toLocaleString()} selected`;
    const html = buildVotesHTML(scroller.selectedRowsToShow()), votes = el.querySelector('.votes');
    if (html !== drawn) keepFocus(votes, () => { votes.innerHTML = drawn = html; });
    place(scroller.selectedRects());
  }

  function place(rects) {
    const { top, height } = el.getBoundingClientRect(), base = top + raised;
    let at = base;
    for (const row of rects.sort((a, b) => b.top - a.top)) {
      if (row.top < at + height + ROW_GAP && row.bottom > at - ROW_GAP) at = Math.min(row.top - ROW_GAP - height, base - TOAST_ROOM);
    }
    const fits = at >= document.querySelector('.sticky-stack').getBoundingClientRect().bottom;
    raised = fits ? base - at : 0;
    el.style.setProperty('--raised', `${raised}px`);
    document.documentElement.classList.toggle('selection-raised', raised > 0);
  }

  function mount() {
    el = document.createElement('div');
    el.className = 'selection-bar rating-strip';
    el.hidden = true;
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Selected results');
    el.innerHTML = `<span class="selection-count"></span>
      <div class="votes" role="group" aria-label="Rating"></div>
      <button type="button" class="selection-tag" aria-label="Tag"${buildTipAttrs('Tag', 'T')}>${buildTagIconHTML()}</button>
      <button type="button" class="selection-clear" aria-label="Clear the selection"${buildTipAttrs('Clear', 'Esc')}>✕</button>`;
    document.body.append(el);
    el.addEventListener('mousedown', e => e.preventDefault());   // the results keep focus, and their keys
    el.addEventListener('click', e => {
      const btn = e.target.closest('button'), scroller = getEntriesScroller();
      if (!btn) return;
      if (btn.dataset.level) scroller.rateSelection(Number(btn.dataset.level));
      else if (btn.matches('.selection-tag')) scroller.tagSelection(btn);
      else scroller.clearSelection();
    });
  }

  const tagButton = () => (shown ? el.querySelector('.selection-tag') : null);

  return { mount, refresh, tagButton };
})();
