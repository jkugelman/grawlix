'use strict';

// ─── Theme options ────────────────────────────────────────────────────────────
// Temporary: switches for trying out layouts. Remove before merging.

import { SAMPLE } from '../core/constants.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { currentTheme, saveThemeQuery, themeOpen, themeQuery$, themes$ } from '../data/themes.js';
import { buildBulbHTML } from './theme-help.js';

const bulb = buildBulbHTML();
const plus = '<i class="look-plus">+</i>';
const corner = '<i class="look-space"></i>';

const dot = color => `<i class="look-dot" style="background:${color}"></i>`;
const dots = (off, on = '#fff8dc') => `${dot(off)}<i class="look-dot on" style="background:${on}"></i>`;

const THEME_COLORS = [
  ['purple', 'Purple', 'var(--accent)'], ['blue', 'Blue', '#1c6bc9'],
];

const RESULTS = [
  ['Plain', '🔍 No tools', ''],
  ['Extra column', '📖 Bookends', 'bookends=hen'],
  ['Transformed', '🍈 Head off', 'head_off=%3F'],
  ['Grouped', '🔀 Anagrams', 'anagrams&all'],
  ['Several parts', '🛶 Umiaq', 'umiaq=A%3B%3FA'],
];

const GROUPS = {
  Rating: {
    thumbs: ['👍', 'Thumbs', { drawn: 'Drawn', emoji: 'Emoji' }],
    emojiEdge: ['✏️', 'Emoji outline', { black: 'Black', brown: 'Brown' }],
  },
  'Bottom of the window': {
    plusSpot: [bulb, 'Bulb and +', { swapped: `${plus}${corner}${bulb}Swapped`, beside: `${bulb}${plus}Together` }],
  },
  Colors: {
    themeColor: ['🎨', 'Theme color', Object.fromEntries(THEME_COLORS.map(([key, name, color]) => [key, `${dot(color)}${name}`]))],
    bulbColor: [bulb, 'Bulb colors', {
      bar: `${dots('var(--theme-bar)')}<span data-form="%, then lit"></span>`,
      stays: `${dots('var(--theme-bar)', 'var(--theme-bar)')}<span data-form="Stays %"></span>`,
      pale: `${dots('var(--border2)')}Pale, then lit`,
      accent: `${dots('var(--accent)')}Purple, then lit`,
    }],
    glow: ['✨', 'Glow', { on: 'On', off: 'Off' }],
  },
};
const FAVORITES = { glow: 'off' };   // the rest are the first choice
const OPTIONS = Object.assign({}, ...Object.values(GROUPS));
const OPTION_KEYS = Object.keys(OPTIONS);
const storedAs = key => `themeOption2_${key}`;
const FOLDED = storedAs('folded');
export const STORED_OPTIONS = [...OPTION_KEYS.map(storedAs), FOLDED];

const picked = key => {
  const values = Object.keys(OPTIONS[key][2]), stored = lsLoad(storedAs(key));
  return values.includes(stored) ? stored : values[0];
};

const optionHTML = ([key, [icon, label, choices]]) => `<div class="look-icon">${icon}</div><div>${label}</div>
  <div class="look-choices" role="group" aria-label="${label}" data-key="${key}">${
    Object.entries(choices).map(([value, name], i) => `<button type="button" data-value="${value}">${name}${(FAVORITES[key] ? value === FAVORITES[key] : !i) ? '<small>★</small>' : ''}</button>`).join('')}</div>`;

const resultsHTML = () => `<h4>Results</h4><div class="look-results" role="group" aria-label="Results">${
  RESULTS.map(([shape, tool, query]) => `<button type="button" data-query="${query}">${shape}<small>${tool}</small></button>`).join('')}</div>`;

export function mountThemeOptions({ showOpenTheme }) {
  const open = lsLoad(FOLDED) ? lsLoad(FOLDED) === 'no' : matchMedia('(min-width: 760px)').matches;
  document.body.insertAdjacentHTML('beforeend', `<details id="theme-options" hidden${open ? ' open' : ''}><summary>Options</summary><div class="look-grid">${SAMPLE ? resultsHTML() : ''}${
    Object.entries(GROUPS).map(([name, options]) => `<h4>${name}</h4>${Object.entries(options).map(optionHTML).join('')}`).join('')
  }</div><p>★ Claude’s favorite. Drag the title to move this, or click it to fold.${SAMPLE ? ' Made-up data: reload to start over.' : ''}</p></details>`);
  const el = document.getElementById('theme-options');
  const apply = () => {
    const now = Object.fromEntries(OPTION_KEYS.map(key => [key, picked(key)]));
    if (now.themeColor === 'purple' && now.bulbColor === 'accent') now.bulbColor = 'bar';
    const [, name] = THEME_COLORS.find(([key]) => key === now.themeColor);
    for (const label of el.querySelectorAll('[data-form]')) {
      const { form } = label.dataset;
      label.textContent = form.replace('%', form.startsWith('%') ? name : name.toLowerCase());
    }
    Object.assign(document.documentElement.dataset, now);
    const edges = el.querySelector('[data-key="emojiEdge"]'), edgeLabel = edges.previousElementSibling;
    for (const part of [edges, edgeLabel, edgeLabel.previousElementSibling]) part.hidden = now.thumbs !== 'emoji';
    for (const btn of el.querySelectorAll('[data-value]')) btn.setAttribute('aria-pressed', String(now[btn.parentElement.dataset.key] === btn.dataset.value));
  };
  el.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (btn?.dataset.query !== undefined) { saveThemeQuery(btn.dataset.query); showOpenTheme(); }
    else if (btn) { lsSave(storedAs(btn.parentElement.dataset.key), btn.dataset.value); apply(); themes$.set(themes$.peek() + 1); }
  });
  el.addEventListener('toggle', () => { lsSave(FOLDED, el.open ? 'no' : 'yes'); keepInView(); });
  addEventListener('resize', () => keepInView());
  mountDrag(el);
  apply();
  effect(() => {
    themes$.get();
    themeQuery$.get();
    if (themeOpen()) el.hidden = false;
    const shown = String(new URLSearchParams(currentTheme().query));
    for (const btn of el.querySelectorAll('[data-query]')) btn.setAttribute('aria-pressed', String(String(new URLSearchParams(btn.dataset.query)) === shown));
  });

  function keepInView() {
    if (el.style.left) moveTo(el, el.offsetLeft, el.offsetTop);
  }
}

function moveTo(el, left, top) {
  const within = (at, size, room) => Math.max(4, Math.min(at, room - size - 4));
  Object.assign(el.style, { right: 'auto', bottom: 'auto', left: `${within(left, el.offsetWidth, innerWidth)}px`, top: `${within(top, el.offsetHeight, innerHeight)}px` });
}

function mountDrag(el) {
  const handle = el.querySelector('summary');
  let from = null, dragged = false;
  handle.addEventListener('pointerdown', e => {
    from = { x: e.clientX - el.offsetLeft, y: e.clientY - el.offsetTop, startX: e.clientX, startY: e.clientY };
    dragged = false;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (!from) return;
    if (!dragged && Math.hypot(e.clientX - from.startX, e.clientY - from.startY) < 5) return;
    dragged = true;
    moveTo(el, e.clientX - from.x, e.clientY - from.y);
  });
  for (const type of ['pointerup', 'pointercancel']) handle.addEventListener(type, () => { from = null; });
  handle.addEventListener('click', e => { if (dragged) e.preventDefault(); });
}
