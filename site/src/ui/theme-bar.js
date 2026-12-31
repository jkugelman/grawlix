'use strict';

// ─── Theme bar ────────────────────────────────────────────────────────────────
// Working on a theme is a mode: a bubble beside the button names the open one, and ratings,
// tags and clues show in the results. Turning it off goes back to plain Grawlix and the tools
// that were up there, and the button opens the last theme again.

import { esc, pluralize } from '../core/util.js';
import { effect } from '../core/signals.js';
import { isMobile } from '../core/platform.js';
import {
  themes$, themeQuery$, allThemes, currentTheme, lastTheme, deleteTheme, updateTheme, contentCounts, ratingFilter, nextThemeName, themeOpen,
} from '../data/themes.js';
import { toggleMenu, buildMenuCaretHTML, buildTrashIconHTML, keyboardHeight, onViewportMove } from './components.js';
import { buildFaceHTML, paintFilterButtons, syncFilterMenu } from './rating.js';
import { mountThemeOptions } from './theme-options.js';
import { TagPopup } from './tag-popup.js';
import { SelectionBar } from './selection-bar.js';
import { VoteStrip } from './vote-strip.js';
import { groupingTools$ } from './entries-table.js';
import { getEntriesScroller, reprojectMergedScroller } from './rendering.js';
import { announce } from './announce.js';
import { moveFocus } from './focus.js';
import { showConfirm } from './dialogs/confirm.js';
import { showToast, showUndoToast } from './toasts.js';
import { NOTES_ICON, THEMES_HEADING, ThemeHelp, buildBulbHTML, buildHelpBulbHTML, themeListHTML } from './theme-help.js';

let _open, _create;
export function configureThemeBar({ open, create }) {
  _open = open; _create = create;
}

export const ThemeBar = (() => {
  let bar, note, button, badge, menu, panel;
  let panelKind = null;   // 'start', 'rename' or 'notes'
  let panelFor = null;    // the open theme's id when the panel came up
  let filteredBy = null;
  let stopFollowing = null;
  let closing = null;     // the shrinking animation, while it runs
  let mounted = false;
  let endOffToast = null;
  let shownFor = null;
  let awaiting = false;    // a theme just opened, and the results are still the last one's
  let ratingsOff = '';

  // ── Rendering ──

  function render() {
    const theme = currentTheme(), open = themeOpen();
    const root = document.documentElement;
    root.classList.toggle('theme-on', open);
    if (panelKind && panelFor !== theme.id) closePanel();

    const total = allThemes().length;
    badge.hidden = !total || open;
    badge.textContent = total;

    if (theme.id !== shownFor) { shownFor = theme.id; awaiting = true; }
    paintRatingsOff(open);
    if (open) {
      endOffToast?.();
      endOffToast = null;
      bar.querySelector('.theme-bar-name').textContent = theme.name;
      paintFilterButtons(bar.querySelector('.theme-bar-count'), bar.querySelector('.theme-bar-tags'), theme.starred, !!ratingsOff);
      bar.querySelector('.theme-bar-notes').classList.toggle('has-notes', !!theme.notes.trim());
    }
    if (bar.inert === open) swap(open);
    ThemeHelp.refresh();
  }

  function paintRatingsOff(open) {
    const tools = awaiting ? undefined : groupingTools$.peek();
    if (open && tools === undefined) return;
    const why = open && tools ? `Ratings and tags aren’t available with the current ${tools > 1 ? 'tools' : 'tool'}` : '';
    if (why === ratingsOff) return;
    ratingsOff = why;
    document.documentElement.classList.toggle('ratings-off', !!why);
    if (why) note.textContent = why;
    announce('theme', why);
  }

  function swap(open) {
    closing?.cancel();
    closing = null;
    bar.inert = !open;
    bar.hidden = false;
    if (!mounted || matchMedia('(prefers-reduced-motion: reduce)').matches) { bar.hidden = !open; return; }
    const { width } = getComputedStyle(bar);
    const timing = { duration: 320, easing: 'cubic-bezier(0.3, 0, 0.1, 1)', direction: open ? 'normal' : 'reverse' };
    for (const child of bar.children) child.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], { ...timing, easing: 'linear' });
    const run = bar.animate([{ width: '44px', opacity: 0 }, { opacity: 1, offset: 0.25 }, { width }], timing);
    if (open) return;
    closing = run;
    run.onfinish = () => { closing = null; bar.hidden = true; };
  }

  // ── The menu ──

  function toggleThemeMenu(trigger) {
    const { id } = currentTheme();
    const item = (action, label) => `<button type="button" role="menuitem" data-do="${action}">${label}</button>`;
    menu.innerHTML = allThemes().map(t => `<button type="button" role="menuitemradio" aria-checked="${t.id === id}" data-id="${esc(t.id)}">`
      + `<span class="theme-menu-name">${esc(t.name)}</span>${t.starred ? `<small>${buildFaceHTML(1)} ${t.starred.toLocaleString()}</small>` : ''}</button>`).join('')
      + `<div class="theme-menu-line" role="separator"></div>`
      + item('start', 'New theme')
      + item('rename', 'Rename') + item('remove', `${buildTrashIconHTML()}Delete`);
    toggleMenu(menu, trigger, { align: 'left', offset: 6, flip: true });
  }

  function onMenuPick(e) {
    const { id, do: action } = e.target.closest('button')?.dataset ?? {};
    if (id !== undefined && id !== currentTheme().id) _open(id);
    else if (action === 'remove') remove();
    else if (action) openPanel(action);
  }

  function lossHTML(theme) {
    const { rated, tagged, clued } = contentCounts();
    const on = (what, n) => n && `${what} on ${pluralize(n, 'entry', 'entries')}`;
    const lost = [on('ratings', rated), on('tags', tagged), on('clues', clued), theme.notes.trim() && 'the theme’s notes'].filter(Boolean);
    return lost.length ? `<br>You’ll lose ${new Intl.ListFormat('en').format(lost)}.` : '';
  }

  async function remove() {
    const theme = currentTheme(), label = theme.name;
    const html = `Delete <strong>${esc(label)}</strong>?${lossHTML(theme)}`;
    if (!await showConfirm('', { confirmText: 'Delete', html })) return;
    const restore = deleteTheme(theme.id);
    if (!restore) return;
    _open('');
    moveFocus(button);
    showUndoToast(`Deleted ${esc(label)}`, () => { if (restore()) _open(theme.id); });
  }

  // ── The panel ──

  function openPanel(kind) {
    const theme = currentTheme();
    ThemeHelp.endIntro();
    panelKind = kind;
    panelFor = theme.id;
    const title = { start: allThemes().length ? 'New theme' : THEMES_HEADING, rename: 'Rename theme', notes: 'Notes' }[kind];
    const nameHTML = (value, action, placeholder) => `<div class="theme-panel-row">
      <input type="text" class="theme-panel-title" aria-label="Theme title" placeholder="${esc(placeholder)}" value="${esc(value)}" autocomplete="off" spellcheck="false">
      <button type="submit" class="primary">${action}</button></div>`;
    panel.classList.toggle('starting', kind === 'start');
    panel.setAttribute('aria-label', title);
    panel.innerHTML = `<div class="theme-panel-head"><h2>${{ start: buildHelpBulbHTML(), notes: NOTES_ICON }[kind] ?? ''}${title}</h2><button type="button" class="dialog-close-btn" aria-label="Close" title="Close">✕</button></div>`
      + { start: () => `<div class="theme-intro">${themeListHTML()}</div>` + nameHTML('', 'Start', nextThemeName()),
        rename: () => nameHTML(theme.name, 'Rename', theme.name),
        notes: () => `<textarea class="theme-notes" rows="5" aria-label="Notes" placeholder="Puns, title ideas, a revealer…">${esc(theme.notes)}</textarea>`,
      }[kind]();
    panel.hidden = false;
    bar.querySelector('.theme-bar-notes').setAttribute('aria-expanded', String(kind === 'notes'));
    const field = panel.querySelector('input, textarea');
    stopFollowing?.();
    stopFollowing = onViewportMove(panel, clearKeyboard);
    clearKeyboard();
    (kind === 'start' && isMobile() ? panel : field).focus();
    if (kind === 'rename') field.select();
  }

  function clearKeyboard() {
    panel.style.setProperty('--keyboard', `${keyboardHeight()}px`);
  }

  function closePanel() {
    if (!panelKind) return;
    const hadFocus = panel.contains(document.activeElement);
    const back = panelKind === 'notes' ? '.theme-bar-notes' : '.theme-bar-pick';
    panelKind = panelFor = null;
    panel.hidden = true;
    stopFollowing?.();
    bar.querySelector('.theme-bar-notes').setAttribute('aria-expanded', 'false');
    if (hadFocus) moveFocus(bar.inert ? button : [bar.querySelector(back), bar.querySelector('.theme-bar-pick')].find(el => !el.hidden));
  }

  const togglePanel = kind => (panelKind === kind ? closePanel() : openPanel(kind));

  function onSubmit(e) {
    e.preventDefault();
    const name = panel.querySelector('.theme-panel-title')?.value.trim();
    const kind = panelKind;
    if (kind === 'rename' && name) updateTheme(panelFor, { name });
    closePanel();
    if (kind === 'start') _create(currentTheme().query, name);
  }

  // ── Opening and closing ──

  function toggle() {
    const last = lastTheme();
    const { name } = currentTheme();
    if (themeOpen()) {
      closePanel();
      _open('');
      moveFocus(button);
      endOffToast = showToast(`${esc(name)} is off. Click the bulb to bring it back.`);
    }
    else if (last) { _open(last.id); moveFocus(button); }
    else togglePanel('start');
  }

  function mount() {
    document.body.insertAdjacentHTML('beforeend', `
      <div id="theme-dock">
        <button type="button" id="themes-fab" class="fab" aria-label="Themes" aria-describedby="themes-fab-state">${buildBulbHTML()}<span class="themes-fab-badge"></span></button>
        <span id="themes-fab-state" hidden></span>
        <section id="theme-bar" aria-label="Open theme" hidden inert>
          <button type="button" class="theme-bar-pick" aria-haspopup="menu" aria-expanded="false" title="Switch, rename or delete">
            <b class="theme-bar-name"></b>${buildMenuCaretHTML()}
          </button>
          <button type="button" class="theme-bar-count" aria-haspopup="menu" aria-expanded="false"></button>
          <button type="button" class="theme-bar-tags" aria-haspopup="menu" aria-expanded="false" hidden></button>
          <button type="button" class="theme-bar-notes" aria-expanded="false" aria-label="Notes" title="Notes">${NOTES_ICON}<span>Notes</span></button>
        </section>
        <div id="theme-note"></div>
      </div>
      <form id="theme-panel" role="dialog" tabindex="-1" hidden></form>
      <div class="split-btn-menu choice-menu theme-menu" popover="manual" role="menu" aria-label="Themes"></div>`);
    mountThemeOptions({ showOpenTheme: () => _open(currentTheme().id) });
    button = document.getElementById('themes-fab');
    badge = button.querySelector('.themes-fab-badge');
    bar = document.getElementById('theme-bar');
    note = document.getElementById('theme-note');
    panel = document.getElementById('theme-panel');
    menu = document.querySelector('.theme-menu');

    ThemeHelp.mount({ panelOpen: () => !!panelKind });

    button.addEventListener('click', toggle);
    bar.addEventListener('click', e => {
      if (e.target.closest('.theme-bar-pick')) toggleThemeMenu(bar.querySelector('.theme-bar-pick'));
    });
    bar.querySelector('.theme-bar-notes').addEventListener('click', () => togglePanel('notes'));
    menu.addEventListener('click', onMenuPick);
    panel.addEventListener('submit', onSubmit);
    panel.addEventListener('click', e => { if (e.target.closest('.dialog-close-btn')) closePanel(); });
    panel.addEventListener('input', e => { if (panelKind === 'notes') updateTheme(panelFor, { notes: e.target.value }); });
    panel.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
    });

    effect(() => {
      themes$.get();
      render();
      syncFilterMenu();
      getEntriesScroller()?.refreshRatings();
      TagPopup.refresh();
      VoteStrip.refresh();
      SelectionBar.refresh();
      // Opening another theme runs its tools, which brings its filter along.
      const keys = ratingFilter(), { id } = currentTheme();
      if (filteredBy?.id === id && filteredBy.keys !== keys) reprojectMergedScroller();
      filteredBy = { id, keys };
    });
    effect(() => { themeQuery$.get(); render(); });
    effect(() => {
      if (groupingTools$.get()) { TagPopup.close(); VoteStrip.close(); }
      awaiting = false;
      render();
      syncFilterMenu();
    });
    mounted = true;
  }

  return { mount, toggle, refresh() { render(); syncFilterMenu(); } };
})();
