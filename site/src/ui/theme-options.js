'use strict';

// ─── Theme options ────────────────────────────────────────────────────────────
// Temporary: kinds of results to try in the sample. Remove before merging.

import { SAMPLE } from '../core/constants.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { currentTheme, saveThemeQuery, themeOpen, themeQuery$, themes$ } from '../data/themes.js';

const RESULTS = [
  ['Plain', '🔍 No tools', ''],
  ['Extra column', '📖 Bookends', 'bookends=hen'],
  ['Transformed', '🍈 Head off', 'head_off=%3F'],
  ['Grouped', '🔀 Anagrams', 'anagrams&all'],
  ['Several parts', '🛶 Umiaq', 'umiaq=A%3B%3FA'],
];

export const FOLDED = 'themeOption2_folded';

const resultsHTML = () => `<h4>Results</h4><div class="look-results" role="group" aria-label="Results">${
  RESULTS.map(([shape, tool, query]) => `<button type="button" data-query="${query}">${shape}<small>${tool}</small></button>`).join('')}</div>`;

export function mountThemeOptions({ showOpenTheme }) {
  if (!SAMPLE) return;
  const open = lsLoad(FOLDED) ? lsLoad(FOLDED) === 'no' : matchMedia('(min-width: 760px)').matches;
  document.body.insertAdjacentHTML('beforeend', `<details id="theme-options" hidden${open ? ' open' : ''}><summary>Options</summary>${resultsHTML()}<p>Drag the title to move this, or click it to fold. Made-up data: reload to start over.</p></details>`);
  const el = document.getElementById('theme-options');
  el.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (btn) { saveThemeQuery(btn.dataset.query); showOpenTheme(); }
  });
  el.addEventListener('toggle', () => { lsSave(FOLDED, el.open ? 'no' : 'yes'); keepInView(); });
  addEventListener('resize', () => keepInView());
  mountDrag(el);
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
