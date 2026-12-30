'use strict';

// ─── Filter place ─────────────────────────────────────────────────────────────
// Temporary: a switch between the theme's filter being in the stats bar or in the bubble.

import { signal } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';

export const filterPlace$ = signal('bottom');

export function mountFilterPlace() {
  document.body.insertAdjacentHTML('beforeend', `<div id="filter-place" role="group" aria-label="Where the theme’s filter goes"><span>Filter</span>${
    ['top', 'bottom'].map(at => `<button type="button" data-at="${at}">${at === 'top' ? 'Top' : 'Bottom'}</button>`).join('')}</div>`);
  const el = document.getElementById('filter-place');
  const go = at => {
    document.documentElement.dataset.filterPlace = at;
    for (const btn of el.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(btn.dataset.at === at));
    filterPlace$.set(at);
  };
  el.addEventListener('click', e => {
    const at = e.target.closest('button')?.dataset.at;
    if (at) { lsSave('filterPlace', at); go(at); }
  });
  go(lsLoad('filterPlace') === 'top' ? 'top' : 'bottom');
}
