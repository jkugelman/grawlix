'use strict';

// ─── Theme options ────────────────────────────────────────────────────────────
// Temporary: tag colors to try in the sample. Remove before merging.

import { SAMPLE } from '../core/constants.js';
import { lsLoad, lsSave } from '../data/storage.js';

const COLORS = [['cream', 'Cream'], ['offwhite', 'Off-white'], ['outline', 'Outline only'], ['purple', 'Pale purple']];

const COLOR = 'themeOption_tagColor', FOLDED = 'themeOption_folded';
export const OPTION_KEYS = [COLOR, FOLDED];

export function mountThemeOptions() {
  if (!SAMPLE) return;
  document.body.insertAdjacentHTML('beforeend', `<details id="theme-options"${lsLoad(FOLDED) === 'yes' ? '' : ' open'}><summary>Options</summary>
    <h4>Tag color</h4><div role="group" aria-label="Tag color">${COLORS.map(([id, name]) =>
      `<button type="button" data-tag-color="${id}"><span class="tag">bird</span>${name}</button>`).join('')}</div></details>`);
  const el = document.getElementById('theme-options');
  const pick = id => {
    document.documentElement.dataset.tagColor = id;
    for (const btn of el.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(btn.dataset.tagColor === id));
  };
  const saved = lsLoad(COLOR);
  pick(COLORS.some(([id]) => id === saved) ? saved : 'offwhite');
  el.addEventListener('click', e => {
    const id = e.target.closest('button')?.dataset.tagColor;
    if (id) { lsSave(COLOR, id); pick(id); }
  });
  el.addEventListener('toggle', () => lsSave(FOLDED, el.open ? 'no' : 'yes'));
  mountDrag(el);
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
    const within = (at, size, room) => Math.max(4, Math.min(at, room - size - 4));
    Object.assign(el.style, { right: 'auto', bottom: 'auto', left: `${within(e.clientX - from.x, el.offsetWidth, innerWidth)}px`, top: `${within(e.clientY - from.y, el.offsetHeight, innerHeight)}px` });
  });
  for (const type of ['pointerup', 'pointercancel']) handle.addEventListener(type, () => { from = null; });
  handle.addEventListener('click', e => { if (dragged) e.preventDefault(); });
}
