'use strict';

// ─── Theme options ────────────────────────────────────────────────────────────
// Temporary: switches for trying out layouts. Remove before merging.

import { SAMPLE } from '../core/constants.js';
import { signal } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';

const OPTIONS = {
  tags: ['Tag', { own: 'Own column', shared: 'Share with Clue' }],
  tagColor: ['Tag color', { tan: 'Tan', purple: 'Purple' }],
  comments: ['Comments', { hidden: 'Hidden', own: 'Own column' }],
  sources: ['Sources', { hidden: 'Hidden', shown: 'Shown' }],
  markHead: ['Header of the theme columns', { tab: 'Blue tab', quiet: 'Bulb and underline', none: 'Plain' }],
  markBorder: ['Gold border on the blue tab', { off: 'Off', on: 'On' }],
  markBand: ['Blue band behind them', { on: 'On', off: 'Off' }],
  markLine: ['Line on their left', { gold: 'Gold', blue: 'Blue', none: 'None' }],
};
const OPTION_KEYS = Object.keys(OPTIONS);
const storedAs = key => `themeOption2_${key}`;
export const STORED_OPTIONS = OPTION_KEYS.map(storedAs);

const picked = key => {
  const values = Object.keys(OPTIONS[key][1]), stored = lsLoad(storedAs(key));
  return values.includes(stored) ? stored : values[0];
};

export const themeOptions$ = signal({});

export function mountThemeOptions() {
  document.body.insertAdjacentHTML('beforeend', `<details id="theme-options"${matchMedia('(min-width: 760px)').matches ? ' open' : ''}><summary>Options</summary>${
    OPTION_KEYS.map(key => `<fieldset data-key="${key}"><legend>${OPTIONS[key][0]}</legend>${
      Object.entries(OPTIONS[key][1]).map(([value, label]) => `<button type="button" data-value="${value}">${label}</button>`).join('')}</fieldset>`).join('')
  }<p>★ Claude’s favorites${SAMPLE ? '<br>Made-up data. Reload to start over.' : ''}</p></details>`);
  const el = document.getElementById('theme-options');
  const apply = () => {
    const now = Object.fromEntries(OPTION_KEYS.map(key => [key, picked(key)]));
    Object.assign(document.documentElement.dataset, now);
    for (const btn of el.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(now[btn.parentElement.dataset.key] === btn.dataset.value));
    themeOptions$.set(now);
  };
  el.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (btn) { lsSave(storedAs(btn.parentElement.dataset.key), btn.dataset.value); apply(); }
  });
  apply();
}
