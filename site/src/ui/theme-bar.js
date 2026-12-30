'use strict';

// ─── Theme bar ────────────────────────────────────────────────────────────────
// Working on a theme is a mode: a bubble beside the button names the open one, and ratings,
// tags and notes show in the results. Turning it off goes back to plain Grawlix and the tools
// that were up there, and the button opens the last theme again.

import { esc } from '../core/util.js';
import { effect } from '../core/signals.js';
import { isMobile } from '../core/platform.js';
import {
  themes$, themeQuery$, allThemes, currentTheme, lastTheme, deleteTheme, updateTheme, ratingFilter,
} from '../data/themes.js';
import { toggleMenu, buildMenuCaretHTML, buildTrashIconHTML } from './components.js';
import { buildFaceHTML, syncLevelFilter } from './rating.js';
import { RatePopup } from './rate-popup.js';
import { SelectionBar } from './selection-bar.js';
import { GroupMorePopover } from './group-more-popover.js';
import { getEntriesScroller, reprojectMergedScroller } from './rendering.js';
import { moveFocus } from './focus.js';
import { showUndoToast } from './toasts.js';
import { look, look$, mountThemeLook } from './theme-look.js';
import { ThemeHelp, buildBulbHTML, buildHelpButtonHTML, themeListHTML } from './theme-help.js';

let _describe, _open, _create;
export function configureThemeBar({ describe, open, create }) {
  _describe = describe; _open = open; _create = create;
}

// Until it's named, one goes by its tools.
export function themeLabel(theme) {
  if (theme.name.trim()) return theme.name.trim();
  const rows = _describe(theme.query).map(row => ({ name: row.name(), input: [row.params[row.def.params[0]?.key]].flat()[0] }));
  const tools = rows.filter((r, i) => r.input || i < rows.length - 1);
  return tools.map(t => (typeof t.input === 'string' && t.input ? `${t.name} ${t.input}` : t.name)).join(', ') || 'Untitled';
}

const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.500v15l12-7.500z"/></svg>';

export const ThemeBar = (() => {
  let bar, button, menu, panel;
  let panelKind = null;   // 'start', 'rename' or 'notes'
  let panelFor = null;    // the open theme's id when the panel came up
  let filteredBy = null;
  let closing = null;     // the shrinking animation, while it runs
  let mounted = false;

  // ── Rendering ──

  const paused = () => (look().off === 'stay' && !currentTheme().starring ? lastTheme() : undefined);

  function render() {
    const theme = currentTheme(), { icon, badge, bubble, off, help } = look();
    const { starring } = theme, waiting = paused();
    const root = document.documentElement;
    root.classList.toggle('starring', starring);
    root.classList.toggle('theme-paused', !!waiting);
    if (panelKind && panelFor !== theme.id) closePanel();

    const total = allThemes().length;
    button.innerHTML = `${icon === 'bulb' ? buildBulbHTML() : buildFaceHTML(1)}<span class="themes-fab-label">Themes</span>`
      + (badge !== 'none' && total && !starring && !waiting ? `<span class="themes-fab-badge">${total}</span>` : '');
    button.title = starring ? (off === 'bulb' ? 'Turn this theme off (Alt-B)' : 'Themes') : 'Themes (Alt-B)';

    const shown = waiting ?? (starring ? theme : null);
    if (shown) {
      const small = bubble === 'small';
      const show = (selector, on) => { bar.querySelector(selector).hidden = !on; };
      bar.querySelector('.theme-bar-name').textContent = themeLabel(shown);
      show('.theme-bar-kind', starring && bubble === 'lines');
      show('.theme-bar-paused', waiting);
      show('.theme-bar-pick .more-menu-caret', !small);
      const count = bar.querySelector('.theme-bar-count');
      count.innerHTML = `${buildFaceHTML(1)} ${shown.starred.toLocaleString()}`;
      count.title = `${shown.starred.toLocaleString()} rated thumbs up`;
      count.hidden = !!waiting;
      show('.theme-bar-notes', starring && (bubble === 'full' || bubble === 'joined') && !isMobile());
      bar.querySelector('.theme-bar-notes').classList.toggle('has-notes', !!shown.notes.trim());
      show('.theme-bar-pause', starring && !small && (off === 'pause' || off === 'stay'));
      show('.theme-bar-switch', starring && !small && off === 'switch');
      show('.theme-bar-resume', waiting);
      show('.help-mark', starring && !small && help.includes('marks'));
    }
    if (bar.inert !== !shown) swap(!!shown);
    ThemeHelp.refresh();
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

  const likeTarget = () => (!currentTheme().starring ? null : bar.querySelector('.theme-bar-count'));

  // ── The menu ──

  function toggleThemeMenu(trigger) {
    const theme = currentTheme(), { id, starring } = theme;
    const item = (action, label) => `<button type="button" role="menuitem" data-do="${action}">${label}</button>`;
    const none = `<button type="button" role="menuitemradio" aria-checked="${!starring}" data-id="">No theme</button>`;
    menu.innerHTML = none + allThemes().map(t => `<button type="button" role="menuitemradio" aria-checked="${t.id === id}" data-id="${esc(t.id)}">`
      + `<span class="theme-menu-name">${esc(themeLabel(t))}</span>${t.starred ? `<small>${t.starred.toLocaleString()} 👍</small>` : ''}</button>`).join('')
      + `<div class="theme-menu-line" role="separator"></div>`
      + (starring ? item('notes', 'Notes…') : '') + item('start', 'New theme…')
      + (starring ? item('rename', 'Rename…') + item('remove', `${buildTrashIconHTML()}Delete`) : '')
      + (look().help.includes('marks') ? item('about', 'What is this?') : '');
    toggleMenu(menu, trigger, { align: 'left', offset: 6, flip: true });
  }

  function onMenuPick(e) {
    const { id, do: action } = e.target.closest('button')?.dataset ?? {};
    if (id !== undefined && id !== currentTheme().id) _open(id);
    else if (action === 'remove') remove();
    else if (action === 'about') setTimeout(() => ThemeHelp.open('themes', button));
    else if (action) openPanel(action);
  }

  function remove() {
    const theme = currentTheme(), label = themeLabel(theme);
    const restore = deleteTheme(theme.id);
    if (!restore) return;
    _open('');
    moveFocus(button);
    showUndoToast(`Deleted ${esc(label)}`, () => { if (restore()) _open(theme.id); });
  }

  // ── The panel ──

  function openPanel(kind) {
    const theme = currentTheme();
    const first = !allThemes().length;
    const what = kind === 'start' && look().help.includes('what');
    panelKind = kind;
    panelFor = theme.id;
    const title = { start: first ? 'Start a theme' : 'New theme', rename: 'Rename theme', notes: 'Notes' }[kind];
    const nameHTML = (value, action) => `<div class="theme-panel-row">
      <input type="text" class="theme-panel-name" aria-label="Name" placeholder="Name (you can add one later)" value="${esc(value)}" autocomplete="off" spellcheck="false">
      <button type="submit" class="primary">${action}</button></div>`;
    panel.setAttribute('aria-label', title);
    panel.innerHTML = `<div class="theme-panel-head"><h2>${title}</h2>${what ? '<button type="button" class="theme-what" aria-expanded="false">What is this?</button>' : ''}<button type="button" class="theme-panel-close" aria-label="Close" title="Close">✕</button></div>`
      + (what ? `<div class="theme-intro" hidden>${themeListHTML()}</div>` : '')
      + { start: () => (what ? '' : (first ? `<div class="theme-intro">${themeListHTML()}</div>` : '')) + nameHTML('', 'Start'),
        rename: () => nameHTML(theme.name, 'Rename'),
        notes: () => `<textarea class="theme-notes" rows="5" aria-label="Notes" placeholder="Puns, clue ideas, a revealer…">${esc(theme.notes)}</textarea>`,
      }[kind]();
    panel.hidden = false;
    bar.querySelector('.theme-bar-notes').setAttribute('aria-expanded', String(kind === 'notes'));
    const field = panel.querySelector('input, textarea');
    field.focus();
    if (kind === 'rename') field.select();
  }

  function closePanel() {
    if (!panelKind) return;
    const hadFocus = panel.contains(document.activeElement);
    const back = panelKind === 'notes' ? '.theme-bar-notes' : '.theme-bar-pick';
    panelKind = panelFor = null;
    panel.hidden = true;
    bar.querySelector('.theme-bar-notes').setAttribute('aria-expanded', 'false');
    if (hadFocus) moveFocus(bar.inert ? button : [bar.querySelector(back), bar.querySelector('.theme-bar-pick')].find(el => !el.hidden));
  }

  const togglePanel = kind => (panelKind === kind ? closePanel() : openPanel(kind));

  function onSubmit(e) {
    e.preventDefault();
    const name = panel.querySelector('.theme-panel-name')?.value.trim();
    const kind = panelKind;
    if (kind === 'rename') updateTheme(panelFor, { name });
    closePanel();
    if (kind === 'start') _create(currentTheme().query, name);
  }

  // ── Opening and closing ──

  function toggle() {
    const last = lastTheme();
    if (currentTheme().starring) { closePanel(); _open(''); moveFocus(button); }
    else if (last) { _open(last.id); moveFocus(button); }
    else togglePanel('start');
  }

  function onButton() {
    if (currentTheme().starring && look().off !== 'bulb') toggleThemeMenu(button);
    else toggle();
  }

  function mount() {
    document.body.insertAdjacentHTML('beforeend', `
      <div id="theme-dock">
        <button type="button" id="themes-fab" aria-label="Themes"></button>
        <section id="theme-bar" aria-label="Open theme" hidden inert>
          <button type="button" class="theme-bar-pick" aria-haspopup="menu" aria-expanded="false" title="Switch, rename or delete">
            <small class="theme-bar-kind">Rating results for</small>
            <span class="theme-bar-line"><b class="theme-bar-name"></b><span class="theme-bar-paused">is paused</span>${buildMenuCaretHTML()}</span>
          </button>
          <span class="theme-bar-count"></span>
          <button type="button" class="theme-bar-notes" aria-expanded="false">Notes</button>
          <button type="button" class="theme-bar-pause" aria-label="Pause this theme" title="Pause this theme (Alt-B)">${PAUSE}</button>
          <button type="button" class="theme-bar-switch" role="switch" aria-checked="true" aria-label="Theme on" title="Turn this theme off (Alt-B)"><span></span></button>
          <button type="button" class="theme-bar-resume" title="Turn it back on (Alt-B)">${PLAY}Resume</button>
          ${buildHelpButtonHTML('themes', 'What are themes?')}
        </section>
      </div>
      <form id="theme-panel" role="dialog" hidden></form>
      <div class="split-btn-menu choice-menu theme-menu" popover="manual" role="menu" aria-label="Themes"></div>`);
    mountThemeLook();
    button = document.getElementById('themes-fab');
    bar = document.getElementById('theme-bar');
    panel = document.getElementById('theme-panel');
    menu = document.querySelector('.theme-menu');

    ThemeHelp.mount({ label: themeLabel, toggle, start: () => openPanel('start') });

    button.addEventListener('click', onButton);
    for (const name of ['pause', 'switch', 'resume']) bar.querySelector(`.theme-bar-${name}`).addEventListener('click', toggle);
    bar.addEventListener('click', e => {
      if (look().bubble === 'small' && !e.target.closest('.theme-bar-resume')) toggleThemeMenu(bar);
      else if (e.target.closest('.theme-bar-pick')) toggleThemeMenu(bar.querySelector('.theme-bar-pick'));
    });
    bar.querySelector('.theme-bar-notes').addEventListener('click', () => togglePanel('notes'));
    menu.addEventListener('click', onMenuPick);
    panel.addEventListener('submit', onSubmit);
    panel.addEventListener('click', e => { 
      if (e.target.closest('.theme-panel-close')) closePanel();
      const what = e.target.closest('.theme-what');
      if (!what) return;
      const intro = panel.querySelector('.theme-intro');
      intro.hidden = !intro.hidden;
      what.setAttribute('aria-expanded', String(!intro.hidden));
    });
    panel.addEventListener('input', e => { if (panelKind === 'notes') updateTheme(panelFor, { notes: e.target.value }); });
    panel.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
    });

    effect(() => {
      themes$.get();
      render();
      syncLevelFilter();
      getEntriesScroller()?.refreshRatings();
      GroupMorePopover.refreshRatings();
      RatePopup.refresh();
      SelectionBar.refresh();
      // Opening another theme runs its tools, which brings its filter along.
      const keys = ratingFilter(), { id } = currentTheme();
      if (filteredBy?.id === id && filteredBy.keys !== keys) reprojectMergedScroller();
      filteredBy = { id, keys };
    });
    effect(() => { themeQuery$.get(); render(); });
    effect(() => { if (!look$.get().help.includes('balloon')) ThemeHelp.resetBalloon(); render(); });
    mounted = true;
  }

  return { mount, toggle, likeTarget };
})();
