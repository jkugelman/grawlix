'use strict';

// ─── Theme bar ────────────────────────────────────────────────────────────────
// Working on a theme is a mode: the bar along the bottom names the open one, and ratings,
// tags and notes show in the results. Closing it goes back to plain Grawlix and the tools
// that were up there. All plain Grawlix has is the button that opens the last theme again.

import { esc } from '../core/util.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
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

const INTRO_HTML = `
  <p>Looking for theme entries, or just the best of a lot of results? Start a theme to keep track of them.</p>
  <ul>
    <li><b>👍</b> a result to keep it. Click again to rate it even higher.</li>
    <li><b>👎</b> the ones you don’t want. You can hide those, to see what’s left.</li>
    <li><b>Add tags and notes</b>, for a pattern you’re tracking or a clue idea.</li>
    <li><b>Close the theme</b> to go back to plain Grawlix, and open it again any time.</li>
  </ul>`;

export const ThemeBar = (() => {
  let bar, button, menu, panel;
  let panelKind = null;   // 'start', 'rename' or 'notes'
  let panelFor = null;    // the open theme's id when the panel came up
  let filteredBy = null;
  let closing = null;     // the shrinking animation, while it runs

  let mounted = false;
  const pill = () => document.documentElement.classList.contains('theme-pill');
  const setPill = on => document.documentElement.classList.toggle('theme-pill', on);

  // ── Rendering ──

  function render() {
    const theme = currentTheme();
    document.documentElement.classList.toggle('starring', theme.starring);
    if (button.hidden !== theme.starring) swap(theme.starring);
    if (panelKind && panelFor !== theme.id) closePanel();
    if (!theme.starring) return;
    bar.querySelector('.theme-bar-name').textContent = themeLabel(theme);
    const count = bar.querySelector('.theme-bar-count');
    count.innerHTML = `${buildFaceHTML(1)} ${theme.starred.toLocaleString()}`;
    count.title = `${theme.starred.toLocaleString()} rated thumbs up`;
    bar.querySelector('.theme-bar-notes').classList.toggle('has-notes', !!theme.notes.trim());
  }

  function swap(open) {
    closing?.cancel();
    closing = null;
    button.hidden = open;
    const animated = pill() && mounted && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    bar.inert = !open;
    if (!animated) { bar.hidden = !open; return; }
    bar.hidden = false;
    const { width, backgroundColor } = getComputedStyle(bar);
    const small = { width: '44px', backgroundColor: getComputedStyle(button).backgroundColor };
    const frames = [small, { width, backgroundColor }], fades = [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }];
    const timing = { duration: 320, easing: 'cubic-bezier(0.3, 0, 0.1, 1)', direction: open ? 'normal' : 'reverse' };
    for (const child of bar.children) child.animate(fades, { ...timing, easing: 'linear' });
    const run = bar.animate(frames, timing);
    if (open) return;
    closing = run;
    run.onfinish = () => { closing = null; bar.hidden = true; };
  }

  const likeTarget = () => (!currentTheme().starring ? null : bar.querySelector('.theme-bar-count'));

  // ── The menu ──

  function toggleThemeMenu(trigger) {
    const { id } = currentTheme();
    menu.innerHTML = allThemes().map(t => `<button type="button" role="menuitemradio" aria-checked="${t.id === id}" data-id="${esc(t.id)}">`
      + `<span class="theme-menu-name">${esc(themeLabel(t))}</span>${t.starred ? `<small>${t.starred.toLocaleString()} 👍</small>` : ''}</button>`).join('')
      + `<div class="theme-menu-line" role="separator"></div>
        <button type="button" role="menuitem" data-do="start">New theme…</button>
        <button type="button" role="menuitem" data-do="rename">Rename…</button>
        <button type="button" role="menuitem" data-do="remove">${buildTrashIconHTML()}Delete</button>`;
    toggleMenu(menu, trigger, { align: 'left', offset: 6, flip: true });
  }

  function onMenuPick(e) {
    const { id, do: action } = e.target.closest('button')?.dataset ?? {};
    if (id && id !== currentTheme().id) _open(id);
    else if (action === 'remove') remove();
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
    panelKind = kind;
    panelFor = theme.id;
    const title = { start: first ? 'Keep the good ones' : 'New theme', rename: 'Rename theme', notes: 'Notes' }[kind];
    const nameHTML = (value, action) => `<div class="theme-panel-row">
      <input type="text" class="theme-panel-name" aria-label="Name" placeholder="Name (you can add one later)" value="${esc(value)}" autocomplete="off" spellcheck="false">
      <button type="submit" class="primary">${action}</button></div>`;
    panel.setAttribute('aria-label', title);
    panel.innerHTML = `<div class="theme-panel-head"><h2>${title}</h2><button type="button" class="theme-panel-close" aria-label="Close" title="Close">✕</button></div>`
      + { start: () => (first ? `<div class="theme-intro">${INTRO_HTML}</div>` : '') + nameHTML('', 'Start a theme'),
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
    if (hadFocus) moveFocus(bar.inert ? button : bar.querySelector(back));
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
    else if (last) { _open(last.id); moveFocus(bar.querySelector('.theme-bar-pick')); }
    else togglePanel('start');
  }

  function mount() {
    document.body.insertAdjacentHTML('beforeend', `
      <button type="button" id="themes-fab" aria-label="Themes" title="Themes (Alt-B)">${buildFaceHTML(1)}<span class="themes-fab-label">Themes</span></button>
      <section id="theme-bar" aria-label="Open theme" hidden>
        <button type="button" class="theme-bar-pick" aria-haspopup="menu" aria-expanded="false" title="Switch, rename or delete"><span class="theme-bar-kind">Theme:</span> <b class="theme-bar-name"></b> ${buildMenuCaretHTML()}</button>
        <span class="theme-bar-count"></span>
        <button type="button" class="theme-bar-notes" aria-expanded="false">Notes</button>
        <button type="button" class="theme-bar-close" aria-label="Close the theme" title="Close the theme (Alt-B)">✕</button>
      </section>
      <form id="theme-panel" role="dialog" hidden></form>
      <div class="split-btn-menu choice-menu theme-menu" popover="manual" role="menu" aria-label="Themes"></div>
      <button type="button" id="look-swap" title="Swap between the widening button and the full-width bar">⇄ Swap look</button>`);
    setPill(lsLoad('themePill') !== '0');
    document.getElementById('look-swap').addEventListener('click', () => { setPill(!pill()); lsSave('themePill', pill() ? '1' : '0'); });
    button = document.getElementById('themes-fab');
    bar = document.getElementById('theme-bar');
    panel = document.getElementById('theme-panel');
    menu = document.querySelector('.theme-menu');

    button.addEventListener('click', toggle);
    bar.querySelector('.theme-bar-close').addEventListener('click', toggle);
    bar.querySelector('.theme-bar-pick').addEventListener('click', e => toggleThemeMenu(e.currentTarget));
    bar.querySelector('.theme-bar-notes').addEventListener('click', () => togglePanel('notes'));
    menu.addEventListener('click', onMenuPick);
    panel.addEventListener('submit', onSubmit);
    panel.addEventListener('click', e => { if (e.target.closest('.theme-panel-close')) closePanel(); });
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
    mounted = true;
  }

  return { mount, toggle, likeTarget };
})();
