'use strict';

// ─── Theme help ───────────────────────────────────────────────────────────────
// What themes, ratings and tags are for: cards that come up on hover, and the same ones
// from a ? button, which is the only way in on a touch screen.

import { esc } from '../core/util.js';
import { currentTheme, lastTheme } from '../data/themes.js';
import { HoverCard, closeMenus, positionPopover, toggleMenu } from './components.js';
import { look } from './theme-look.js';

const BULB = 'M15 14c.2-1 .7-1.700 1.500-2.500 1-.9 1.500-2.200 1.500-3.500A6 6 0 0 0 6 8c0 1 .2 2.200 1.500 3.500.7.7 1.300 1.500 1.500 2.500z';
export const buildBulbHTML = () => `<svg class="bulb" viewBox="0 0 24 24" aria-hidden="true"><path class="bulb-glass" d="${BULB}"/><path d="M9 18h6M10 21.500h4"/><path class="bulb-rays" d="M12 .2v.1M3.400 3.400l-.6-.6M20.600 3.400l.6-.6M2.300 9.500h-1M22.700 9.500h-1"/></svg>`;
export const buildHelpButtonHTML = (kind, label) => `<button type="button" class="help-mark" data-theme-help="${kind}" aria-haspopup="dialog" aria-expanded="false" aria-label="${label}">?</button>`;

export const NOTES_ICON = '<svg class="note-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h10l4 4v14H5zM9 11h6M9 15h6"/></svg>';
const listHTML = items => `<ul class="help-list">${items.map(([icon, title, body]) => `<li><span>${icon}</span><div><b>${title}</b><br>${body}</div></li>`).join('')}</ul>`;

export const themeListHTML = () => listHTML([
  ['👍', 'Keep the good ones', 'Click again to rate one even higher.'],
  ['👎', 'Hide the rest', 'They stay out of your way in this theme.'],
  ['🏷️', 'Tag them', 'Sort results into groups of your own.'],
  [NOTES_ICON, 'Write notes', 'For puns, clue ideas, a revealer.'],
]);
const themesHTML = () => `<h3><span class="help-bulb">${buildBulbHTML()}</span>Keep track of your theme ideas</h3>${themeListHTML()}`;

const CARDS = {
  themes: () => themesHTML(),
  rate: () => `<h3>Rate it for this theme</h3>${listHTML([
    ['👍', 'Thumbs up keeps it', 'Click again for 👍 2, 👍 3 and so on.'],
    ['👎', 'Thumbs down hides it', 'Changed your mind? Show 👎 in the Ratings filter.'],
  ])}<p class="help-keys">Keys: <kbd>L</kbd> up <kbd>D</kbd> down</p>`,
  tag: () => `<h3>Tag it</h3><p>Sort results into groups of your own. One result can have several tags.</p>
    <p><span class="tag on">rides</span> <span class="tag">fishing</span> <span class="tag">too obscure</span></p>
    <p class="help-keys">Key: <kbd>T</kbd></p>`,
  filter: () => `<h3>Filter by rating</h3>${listHTML([
    ['👍', 'Pick what shows', 'Only your favorites, or only what you haven’t rated yet.'],
    ['👎', 'Hidden to start with', 'So a thumbs down clears it out of the way.'],
  ])}`,
};

function buttonCardHTML(label) {
  const theme = currentTheme();
  if (theme.starring) {
    return `<h3><span class="help-bulb">${buildBulbHTML()}</span>${esc(label(theme))} is on</h3>
      <p>${look().off === 'bulb' ? 'Click to turn it off and go back to your other search.' : 'Click to switch themes or turn it off.'} Your ratings, tags and notes are saved.</p>`;
  }
  const last = lastTheme();
  return `${themesHTML()}<div class="help-foot">${last
    ? `<button type="button" class="primary" data-do="toggle">Turn on ${esc(label(last))}</button><button type="button" data-do="start">New theme</button>`
    : '<button type="button" class="primary" data-do="start">Start a theme</button>'}</div>`;
}

export const ThemeHelp = (() => {
  let card, tip, rowTip, balloon;
  let lastRated = 0;
  let balloonOff = false;

  function open(kind, trigger) {
    card.innerHTML = `${CARDS[kind]()}<div class="help-foot"><button type="button" class="primary" data-do="close">Got it</button><button type="button" data-do="help">Open Help</button></div>`;
    toggleMenu(card, trigger, { align: 'left', offset: 10, flip: true, stayOpen: true });
  }

  function newTip(selector, showDelay, fill) {
    const el = document.createElement('div');
    el.className = 'theme-help';
    return new HoverCard(el, {
      selector, showDelay, hideDelay: 300,
      fill: a => {
        const html = look().help.includes('tips') && fill(a);
        if (!html) return false;
        el.innerHTML = html;
      },
      place: a => positionPopover(el, a, { placement: a.id === 'themes-fab' ? 'above' : 'below', offset: 10 }),
    });
  }

  function refresh() {
    balloon.hidden = balloonOff || !look().help.includes('balloon') || currentTheme().starring;
    tip.hide();
    rowTip.refresh();
  }

  function mount({ label, toggle, start }) {
    const act = action => {
      tip.hide();
      if (action === 'toggle') toggle();
      else if (action === 'start') start();
      else if (action === 'close') closeMenus();
      else if (action === 'help') { closeMenus(); location.hash = '/help'; }
    };
    const onAction = e => { const action = e.target.closest('[data-do]')?.dataset.do; if (action) act(action); };

    card = document.createElement('div');
    card.className = 'theme-help theme-help-card';
    card.setAttribute('popover', 'manual');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'About themes');
    card.addEventListener('click', onAction);
    document.body.append(card);

    tip = newTip('#themes-fab', 400, () => buttonCardHTML(label));
    tip.el.addEventListener('click', onAction);
    rowTip = newTip('.rate button', 900, a => Date.now() - lastRated > 15000 && CARDS[a.matches('.rate-tag') ? 'tag' : 'rate']());

    document.body.insertAdjacentHTML('beforeend', `<div id="theme-balloon" role="status" hidden><b>New: themes</b>
      <p>Working on a puzzle theme? Rate and tag your results as you go.</p>
      <button type="button" class="primary" data-do="how">Show me how</button> <button type="button" data-do="later">Not now</button></div>`);
    balloon = document.getElementById('theme-balloon');
    balloon.addEventListener('click', e => {
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (!action) return;
      balloonOff = true;
      refresh();
      if (action === 'how') setTimeout(() => open('themes', document.getElementById('themes-fab')));
    });

    document.addEventListener('pointerover', e => {
      const el = e.target.closest('#themes-fab, .rate button');
      if (el?.title && look().help.includes('tips')) el.removeAttribute('title');
    }, true);
    document.addEventListener('pointerdown', e => {
      if (tip.el.contains(e.target)) return;
      if (e.target.closest('.rate')) lastRated = Date.now();
      tip.hide();
      rowTip.hide();
    }, true);
    window.addEventListener('scroll', () => rowTip.hide(), { capture: true, passive: true });
    document.addEventListener('keydown', () => { tip.hide(); rowTip.hide(); }, true);
    document.addEventListener('click', e => {
      const btn = e.target.closest('[data-theme-help]');
      if (btn) open(btn.dataset.themeHelp, btn);
    });
  }

  return { mount, open, refresh, resetBalloon: () => { balloonOff = false; } };
})();
