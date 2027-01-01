'use strict';

// ─── Theme help ───────────────────────────────────────────────────────────────

import { esc } from '../core/util.js';
import { currentTheme, lastTheme, themeOpen, themesIntroDue, endThemesIntro } from '../data/themes.js';
import { buildFaceHTML } from './rating.js';
import { HoverCard, positionPopover } from './components.js';
import { LIST_ICON } from './theme-view.js';

const BULB = 'M15 14c.2-1 .7-1.700 1.500-2.500 1-.9 1.500-2.200 1.500-3.500A6 6 0 0 0 6 8c0 1 .2 2.200 1.500 3.500.7.7 1.300 1.500 1.500 2.500z';
export const buildBulbHTML = () => `<svg class="bulb" viewBox="0 0 24 24" aria-hidden="true"><path class="bulb-glass" d="${BULB}"/><path d="M9 18h6M10 21.500h4"/><path class="bulb-rays" d="M12 .2v.1M3.400 3.400l-.6-.6M20.600 3.400l.6-.6M2.300 9.500h-1M22.700 9.500h-1"/></svg>`;

export const NOTES_ICON = '<svg class="note-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h10l4 4v14H5zM9 11h6M9 15h6"/></svg>';
const listHTML = items => `<ul class="help-list">${items.map(([icon, title, body]) => `<li><span>${icon}</span><div><b>${title}</b><br>${body}</div></li>`).join('')}</ul>`;

export const themeListHTML = () => listHTML([
  [buildFaceHTML(1), 'Mark your favorite entries', 'Point at a thumb to rate them.'],
  [buildFaceHTML(-1), 'Hide the rest', 'They stay out of your way in this theme.'],
  ['📝', 'Add your own columns', 'Keep track of clues, keywords, or anything else.'],
  [LIST_ICON, 'Collect from many searches', 'Your theme list keeps everything you’ve rated or filled in.'],
  ['🗂️', 'Work on several themes', 'Each gets its own ratings and columns.'],
]);
export const THEMES_HEADING = 'Build theme sets';

function clickHTML() {
  const { name } = (themeOpen() ? currentTheme() : lastTheme()) ?? {};
  return name && `Click to turn ${themeOpen() ? 'off' : 'on'} <b>${esc(name)}</b>.`;
}

function buttonCardHTML() {
  const click = clickHTML();
  return `<h3>${THEMES_HEADING}</h3>${themeListHTML()}${click ? `<p class="help-keys">${click}</p>` : ''}`;
}

export const ThemeHelp = (() => {
  let button, state, tip, balloon;

  function newTip(selector, showDelay, fill) {
    const el = document.createElement('div');
    el.className = 'theme-help';
    return new HoverCard(el, {
      selector, showDelay,
      fill: a => {
        const html = fill(a);
        if (!html) return false;
        el.innerHTML = html;
      },
      place: a => {
        const onBulb = a === button;
        positionPopover(el, a, { placement: onBulb ? 'above' : 'below', offset: 10, align: onBulb ? 'right' : 'left' });
      },
    });
  }

  function introduce() {
    if (themesIntroDue() && !themeOpen()) balloon.hidden = false;
  }

  function endIntro() {
    balloon.hidden = true;
    tip.hide();
    endThemesIntro();
  }

  function refresh() {
    if (themeOpen()) endIntro();
    tip.hide();
    state.innerHTML = clickHTML() ?? '';
  }

  function mount({ panelOpen }) {
    button = document.getElementById('themes-fab');
    state = document.getElementById('themes-fab-state');
    button.addEventListener('focus', () => { if (button.matches(':focus-visible')) tip.show(button); });
    button.addEventListener('blur', () => tip.hide());

    tip = newTip('#themes-fab', 400, () => !panelOpen() && buttonCardHTML());

    document.body.insertAdjacentHTML('beforeend', `<div id="theme-balloon" role="status" hidden>
      <button type="button" class="dialog-close-btn" aria-label="Dismiss">✕</button>
      <h3>Themes <span class="tool-new">New</span></h3>
      <p>Working on a puzzle theme? Rate your favorite entries and add notes as you go.</p></div>`);
    balloon = document.getElementById('theme-balloon');
    balloon.querySelector('button').addEventListener('click', endIntro);

    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('#themes-fab')) tip.hide();
    }, true);
    document.addEventListener('keydown', () => { tip.hide(); }, true);
  }

  return { mount, refresh, introduce, endIntro };
})();
