'use strict';

// ─── Theme help ───────────────────────────────────────────────────────────────

import { esc } from '../core/util.js';
import { currentTheme, lastTheme, themeOpen, themesIntroDue, endThemesIntro } from '../data/themes.js';
import { clearsInStrip, hasOneThumb, togglesVotes } from './rating.js';
import { HoverCard, buildTagIconHTML, positionPopover } from './components.js';

const BULB = 'M15 14c.2-1 .7-1.700 1.500-2.500 1-.9 1.500-2.200 1.500-3.500A6 6 0 0 0 6 8c0 1 .2 2.200 1.500 3.500.7.7 1.300 1.500 1.500 2.500z';
export const buildBulbHTML = () => `<svg class="bulb" viewBox="0 0 24 24" aria-hidden="true"><path class="bulb-glass" d="${BULB}"/><path d="M9 18h6M10 21.500h4"/><path class="bulb-rays" d="M12 .2v.1M3.400 3.400l-.6-.6M20.600 3.400l.6-.6M2.300 9.500h-1M22.700 9.500h-1"/></svg>`;

export const NOTES_ICON = '<svg class="note-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h10l4 4v14H5zM9 11h6M9 15h6"/></svg>';
const listHTML = items => `<ul class="help-list">${items.map(([icon, title, body]) => `<li><span>${icon}</span><div><b>${title}</b><br>${body}</div></li>`).join('')}</ul>`;

export const themeListHTML = () => listHTML([
  ['👍', 'Mark your favorite entries', hasOneThumb() ? 'Point at the thumb for more choices.' : clearsInStrip() ? 'Click again to change it or take it back.' : togglesVotes() ? 'Click again to take it back.' : 'Click again to rate one even higher.'],
  ['👎', 'Hide the rest', 'They stay out of your way in this theme.'],
  [buildTagIconHTML(), 'Tag entries', 'Sort them into groups of your own.'],
  ['💡', 'Switch it off and on', 'Click the bulb. Ratings and tags are saved.'],
]);
export const buildHelpBulbHTML = () => `<span class="help-bulb">${buildBulbHTML()}</span>`;
export const THEMES_HEADING = 'Keep track of your theme ideas';

const CARDS = {
  rate: () => `<h3>Rate it for this theme</h3>${listHTML([
    ['👍', 'Thumbs up keeps it', clearsInStrip() ? 'Click again to change it or take it back.' : togglesVotes() ? 'Click again to take it back, or pick 👍👍 or 👍👍👍 beside it.' : 'Click again for 👍 2, 👍 3 and so on.'],
    ['👎', 'Thumbs down hides it', 'Changed your mind? Show 👎 in the theme’s filter.'],
  ])}<p class="help-keys">Keys: <kbd>L</kbd> up <kbd>D</kbd> down</p>`,
  tag: () => `<h3>Tag it</h3><p>Sort results into groups of your own.</p>
    <p><span class="tag">rides</span> <span class="tag">fishing</span> <span class="tag">too obscure</span></p>
    <p class="help-keys">Key: <kbd>T</kbd></p>`,
  clue: () => '<h3>Write a clue</h3><p>Jot one down while it’s fresh.</p>',
};

function cellCardHTML(cell) {
  if (cell.matches('.tags-cell')) {
    return cell.childElementCount ? `<div class="help-tags">${cell.innerHTML}</div><p class="help-keys">Key: <kbd>T</kbd></p>` : CARDS.tag();
  }
  const clue = cell.querySelector('.row-clue');
  return clue ? cell.scrollWidth > cell.clientWidth && `<p>${clue.innerHTML}</p>` : CARDS.clue();
}

function clickHTML() {
  const { name } = (themeOpen() ? currentTheme() : lastTheme()) ?? {};
  return name && `Click to turn ${themeOpen() ? 'off' : 'on'} <b>${esc(name)}</b>.`;
}

function buttonCardHTML() {
  const click = clickHTML();
  return `<h3>${buildHelpBulbHTML()}${THEMES_HEADING}</h3>${themeListHTML()}${click ? `<p class="help-keys">${click}</p>` : ''}`;
}

export const ThemeHelp = (() => {
  let button, state, tip, rowTip, balloon;
  let lastRated = 0;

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
    rowTip.refresh();
    state.innerHTML = clickHTML() ?? '';
  }

  function mount({ panelOpen }) {
    button = document.getElementById('themes-fab');
    state = document.getElementById('themes-fab-state');
    button.addEventListener('focus', () => { if (button.matches(':focus-visible')) tip.show(button); });
    button.addEventListener('blur', () => tip.hide());

    tip = newTip('#themes-fab', 400, () => !panelOpen() && buttonCardHTML());
    rowTip = newTip('.rate button, .tags-cell, .clue-cell', 900, a => {
      if (!themeOpen() || (hasOneThumb() && a.matches('.rate-up'))) return false;
      const read = a.matches('.tags-cell, .clue-cell') && a.childElementCount;
      if (!read && Date.now() - lastRated < 15000) return false;
      if (a.matches('.tags-cell, .clue-cell')) return cellCardHTML(a);
      return CARDS[a.matches('.rate-tag') ? 'tag' : 'rate']();
    });

    document.body.insertAdjacentHTML('beforeend', `<div id="theme-balloon" role="status" hidden>
      <button type="button" class="dialog-close-btn" aria-label="Dismiss">✕</button>
      <h3>Themes <span class="tool-new">New</span></h3>
      <p>Working on a puzzle theme? Rate and tag your favorite entries as you go.</p></div>`);
    balloon = document.getElementById('theme-balloon');
    balloon.querySelector('button').addEventListener('click', endIntro);

    document.addEventListener('pointerdown', e => {
      if (e.target.closest('.rate, .tags-cell, .clue-cell')) lastRated = Date.now();
      if (!e.target.closest('#themes-fab')) tip.hide();
      rowTip.hide();
    }, true);
    window.addEventListener('scroll', () => rowTip.hide(), { capture: true, passive: true });
    document.addEventListener('keydown', () => { tip.hide(); rowTip.hide(); }, true);
  }

  return { mount, refresh, introduce, endIntro };
})();
