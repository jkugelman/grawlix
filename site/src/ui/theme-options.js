'use strict';

// ─── Theme options ────────────────────────────────────────────────────────────
// Temporary: switches for trying out layouts. Remove before merging.

import { SAMPLE } from '../core/constants.js';
import { signal } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';

const OPTIONS = {
  themeCols: ['Theme columns', { split: 'Left and right', near: 'Together after Score', right: 'Together on the far right' }],
  comments: ['Comments', { hidden: 'Hidden', shared: 'Share the Clue column', own: 'Own column' }],
  sources: ['Sources', { shown: 'Shown', hidden: 'Hidden' }],
  mark: ['Mark the theme columns', { none: 'None', line: 'Gold line', quiet: 'Bulb and underline', header: 'Blue header', band: 'Blue header and band' }],
  highlight: ['Highlight rated rows', { on: 'On', off: 'Off' }],
  filterPlace: ['Theme filter', { bottom: 'Bottom', top: 'Top' }],
};
export const OPTION_KEYS = Object.keys(OPTIONS);

const picked = key => {
  const values = Object.keys(OPTIONS[key][1]), stored = lsLoad(key);
  return values.includes(stored) ? stored : values[0];
};

export const themeOptions$ = signal({});

export function mountThemeOptions() {
  document.body.insertAdjacentHTML('beforeend', `<details id="theme-options"${matchMedia('(min-width: 760px)').matches ? ' open' : ''}><summary>Options</summary>${
    OPTION_KEYS.map(key => `<fieldset data-key="${key}"><legend>${OPTIONS[key][0]}</legend>${
      Object.entries(OPTIONS[key][1]).map(([value, label]) => `<button type="button" data-value="${value}">${label}</button>`).join('')}</fieldset>`).join('')
  }${SAMPLE ? '<p>Made-up data. Reload to start over.</p>' : ''}</details>`);
  const el = document.getElementById('theme-options');
  const apply = () => {
    const now = Object.fromEntries(OPTION_KEYS.map(key => [key, picked(key)]));
    Object.assign(document.documentElement.dataset, now);
    for (const btn of el.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(now[btn.parentElement.dataset.key] === btn.dataset.value));
    themeOptions$.set(now);
  };
  el.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (btn) { lsSave(btn.parentElement.dataset.key, btn.dataset.value); apply(); }
  });
  apply();
}
