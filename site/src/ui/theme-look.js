'use strict';

// ─── Theme look ───────────────────────────────────────────────────────────────
// Temporary: the theme button's mockup options (A2, B1…) and the panel that switches between
// them. What's picked goes on <html> as data-look-* for the CSS.

import { signal } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';

const KEY = 'themeLook';

const WEAK = true;
const OPTIONS = [
  ['bubble', 'Bubble', [['small', 'B3 Name and count'], ['full', 'B1 With controls'], ['joined', 'B2 Joined'], ['lines', 'B5 Two lines']]],
  ['color', 'Color', [['blue', 'C1 Blue'], ['gradient', 'C2 Gradient'], ['yellow', 'C6 Yellow', WEAK], ['white', 'C8 White', WEAK], ['teal', 'C9 Teal', WEAK]]],
  ['glow', 'Extra attention, any mix', [['border', 'C3 Gold border'], ['halo', 'C4 Halo'], ['lit', 'C5 Lit bulb'], ['shine', 'C7 Moving shine', WEAK], ['frame', 'C10 Line around window', WEAK]]],
  ['off', 'Turning a theme off', [['bulb', 'D4 Click the bulb'], ['menu', 'D3 Pick “No theme”'], ['pause', 'D1 Pause', WEAK], ['stay', 'D2 Pause, bubble stays', WEAK], ['switch', 'D6 Switch', WEAK]]],
  ['badge', 'Number of themes', [['yellow', 'A3 Yellow'], ['quiet', 'A4 White']]],
  ['help', 'Help, any mix', [['tips', 'E1–E3 Rich tooltips'], ['what', 'E4 “What is this?”'], ['marks', 'E5 ? buttons'], ['balloon', 'E6 Balloon']]],
  ['icon', 'Icon', [['bulb', 'A2 Bulb', WEAK], ['thumb', 'A1 Thumb', WEAK]]],
  ['face', 'Button with no theme on', [['purple', 'Purple', WEAK], ['yellow', 'A5 Yellow', WEAK], ['word', 'A6 With “Themes”', WEAK]]],
];

const PICKS = {
  icon: 'bulb', badge: 'yellow', face: 'purple', bubble: 'small', color: 'blue', glow: ['border', 'halo', 'lit'], off: 'bulb', help: ['tips', 'what', 'marks'],
};
const has = (set, key, value) => [set[key]].flat().includes(value);

export const look$ = signal(PICKS);
export const look = () => look$.peek();

function set(next) {
  lsSave(KEY, JSON.stringify(next));
  apply(next);
}

function apply(next) {
  for (const [key, value] of Object.entries(next)) document.documentElement.dataset[`look${key[0].toUpperCase()}${key.slice(1)}`] = [value].flat().join(' ');
  look$.set(next);
}

function load() {
  try { return { ...PICKS, ...JSON.parse(lsLoad(KEY)) }; } catch { return PICKS; }
}

export function mountThemeLook() {
  const choiceHTML = (key, [value, name, weak]) => `<button type="button" data-look="${key}" data-value="${value}"${weak ? ' class="look-weak"' : ''}>${name}${has(PICKS, key, value) ? ' <b title="My pick">★</b>' : ''}</button>`;
  document.body.insertAdjacentHTML('beforeend', `
    <button type="button" id="look-open" aria-expanded="false" aria-controls="look-panel">🎨 Options</button>
    <section id="look-panel" aria-label="Mockup options" hidden>
      <div class="look-head"><b>★ = my pick</b><button type="button" class="look-reset">Back to my picks</button><button type="button" class="look-close" aria-label="Close">✕</button></div>
      <div class="look-body">${OPTIONS.map(([key, label, choices]) => `<div class="look-group${choices.every(c => c[2]) ? ' look-weak' : ''}" role="group" aria-label="${label}"><span>${label}</span>${
        choices.map(c => choiceHTML(key, c)).join('')}</div>`).join('')}
        <button type="button" class="look-more" aria-expanded="false">Show the weaker options</button></div>
    </section>`);
  const opener = document.getElementById('look-open'), panel = document.getElementById('look-panel');
  const paint = () => {
    for (const btn of panel.querySelectorAll('[data-look]')) btn.setAttribute('aria-pressed', String(has(look(), btn.dataset.look, btn.dataset.value)));
  };
  const show = on => {
    panel.hidden = !on;
    opener.hidden = on;
    opener.setAttribute('aria-expanded', String(on));
  };
  const showWeak = on => {
    panel.classList.toggle('show-weak', on);
    const more = panel.querySelector('.look-more');
    more.textContent = on ? 'Hide the weaker options' : 'Show the weaker options';
    more.setAttribute('aria-expanded', String(on));
  };
  opener.addEventListener('click', () => show(true));
  panel.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.matches('.look-close')) { show(false); return; }
    if (btn.matches('.look-more')) { showWeak(!panel.classList.contains('show-weak')); return; }
    if (btn.matches('.look-reset')) set(PICKS);
    else {
      const { look: key, value } = btn.dataset, was = look()[key];
      const many = Array.isArray(was);
      set({ ...look(), [key]: many ? (was.includes(value) ? was.filter(v => v !== value) : [...was, value]) : value });
    }
    paint();
  });
  apply(load());
  paint();
  if (panel.querySelector('.look-group:not(.look-weak) .look-weak[aria-pressed="true"]')) showWeak(true);
}
