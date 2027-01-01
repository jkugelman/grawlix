'use strict';

// ─── Theme list button ────────────────────────────────────────────────────────
// Switches between the tools' results and the list of everything the open theme has
// collected. New ones fly to it from their rows, and land in its count.

import { effect } from '../core/signals.js';
import { themeRowKey, themeRowLabel } from '../engine/theme-rows.js';
import { themes$, themeOpen, collecting, collectedCounts } from '../data/themes.js';
import { buildTipAttrs } from './control-tip.js';
import { getEntriesScroller } from './rendering.js';

const FLY_MS = 650, STAGGER_MS = 60, MOST_FLYING = 6;
const MOST_COUNTED = 999;

export const LIST_ICON = '<svg class="list-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.500l1.500 1.500L7 4M3 12l1.500 1.500L7 10.500M3 18.500l1.500 1.500L7 17M11 6h10M11 12.500h10M11 19h10"/></svg>';

export const ThemeView = (() => {
  let el, count, flying = 0;

  function render() {
    const on = collecting();
    document.documentElement.classList.toggle('collecting', on);
    if (!themeOpen()) return;
    const { shown } = collectedCounts();
    el.setAttribute('aria-pressed', String(on));
    el.setAttribute('aria-label', `Theme list, ${shown.toLocaleString()} collected`);
    el.dataset.tip = on ? 'Back to results' : 'View theme list';
    if (!flying) paintCount(shown);
  }

  function paintCount(n) {
    count.textContent = n > MOST_COUNTED ? `${MOST_COUNTED}+` : n;
    count.hidden = !n;
  }

  function land() {
    flying--;
    paintCount(collectedCounts().shown);
    el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 220 });
  }

  // Called before the rows are saved, since saving can take them off the screen.
  function flyTo(rows) {
    const to = el.getBoundingClientRect(), x1 = to.left + to.width / 2, y1 = to.top + to.height / 2;
    if (collecting() || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!el.contains(document.elementFromPoint(x1, y1))) return;
    const cells = getEntriesScroller().entryCellsOf(new Set(rows.map(themeRowKey)));
    cells.slice(0, MOST_FLYING).forEach(({ cell, row }, i) => {
      const from = cell.getBoundingClientRect(), chip = document.createElement('span');
      chip.className = 'theme-fly';
      chip.setAttribute('aria-hidden', 'true');
      chip.textContent = themeRowLabel(row);
      document.body.append(chip);
      const x0 = from.left + chip.offsetWidth / 2, y0 = from.top + from.height / 2;
      const at = (x, y, scale) => `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale})`;
      flying++;
      chip.animate([
        { transform: at(x0, y0, 1), easing: 'ease-out' },
        { transform: at((x0 * 3 + x1) / 4, Math.min(y0, (y0 + y1) / 2) - 24, 1.15), opacity: 1, offset: 0.35, easing: 'ease-in' },
        { transform: at(x1, y1, 0.25), opacity: 0.6 },
      ], { duration: FLY_MS, delay: i * STAGGER_MS, fill: 'both' }).finished.finally(() => { chip.remove(); land(); });
    });
  }

  function mount({ show }) {
    document.querySelector('.theme-bar-pick').insertAdjacentHTML('afterend',
      `<button type="button" class="theme-bar-list"${buildTipAttrs('View theme list')}>${LIST_ICON}<span class="theme-list-count"></span></button>`);
    el = document.querySelector('.theme-bar-list');
    count = el.querySelector('.theme-list-count');
    el.addEventListener('click', () => show(!collecting()));
    effect(() => { themes$.get(); render(); });
  }

  return { mount, flyTo };
})();
