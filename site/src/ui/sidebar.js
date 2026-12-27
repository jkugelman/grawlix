'use strict';

// ─── Sidebar ──────────────────────────────────────────────────────────────────
// The list of what's being worked on, each with its own tools and stars, like a
// browser's vertical tabs.

import { esc } from '../core/util.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { themes$, themeQuery$, allThemes, currentTheme, deleteTheme } from '../data/themes.js';
import { onViewportMove } from './components.js';
import { moveFocus, keepFocus } from './focus.js';
import { buildToolLabelHTML } from './tool-stack.js';
import { showUndoToast } from './toasts.js';

// Narrow screens get it as a drawer, which goes away once it's used.
const isDrawer = () => matchMedia('(max-width: 759px)').matches;

let _describe, _open, _create;
export function configureSidebar({ describe, open, create }) { _describe = describe; _open = open; _create = create; }

// Until it's named, one goes by its tools.
function describeTools(theme) {
  const rows = _describe(theme.query).map(row => ({
    icon: row.def.icon, name: row.name(), input: [row.params[row.def.params[0]?.key]].flat()[0],
  }));
  return rows.filter((r, i) => r.input || i < rows.length - 1 || rows.length === 1);
}

export function themeLabel(theme) {
  if (theme.name.trim()) return theme.name.trim();
  const tools = describeTools(theme);
  if (!tools.length) return 'New search';
  return tools.map(t => (typeof t.input === 'string' && t.input ? `${t.name} ${t.input}` : t.name)).join(', ');
}

export const Sidebar = (() => {
  let el, button, list, shade;
  const isOpen = () => !el.hidden;

  function buildItemHTML(theme) {
    const label = themeLabel(theme);
    const [tool] = describeTools(theme);
    const n = theme.rows.length;
    const on = theme.id === currentTheme().id;
    const icon = tool ? buildToolLabelHTML({ icon: tool.icon, name: '' }) : '<span class="sidebar-blank"></span>';
    return `<li class="sidebar-item${on ? ' on' : ''}">
      <button type="button" class="sidebar-pick" data-key="${esc(theme.id)}"${on ? ' aria-current="true"' : ''} title="${esc(label)}">
        ${icon}<span class="sidebar-name">${esc(label)}</span>${n ? `<span class="sidebar-count" aria-label="${n} starred">★ ${n}</span>` : ''}
      </button>
      <button type="button" class="sidebar-close" data-key="${esc(theme.id)}" aria-label="Close ${esc(label)}" title="Close">✕</button>
    </li>`;
  }

  function render() {
    if (isOpen()) keepFocus(list, () => { list.innerHTML = allThemes().map(buildItemHTML).join(''); });
  }

  function place() {
    const top = document.querySelector('body > main').getBoundingClientRect().top;
    el.style.setProperty('--sidebar-top', `${Math.max(0, top)}px`);
  }

  function setOpen(open) {
    el.hidden = !open;
    shade.hidden = !open;
    document.documentElement.classList.toggle('sidebar-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.title = open ? 'Hide sidebar' : 'Show sidebar';
    if (!isDrawer()) lsSave('sidebarOpen', open ? '1' : '0');
    if (open) { place(); render(); }
  }

  function close(theme) {
    const label = themeLabel(theme);
    const wasCurrent = theme.id === currentTheme().id;
    const restore = deleteTheme(theme.id);
    if (!restore) return;
    if (wasCurrent) _open(currentTheme().id);
    showUndoToast(`Closed ${esc(label)}`, () => { if (restore() && wasCurrent) _open(theme.id); });
  }

  function mount() {
    const main = document.querySelector('body > main');
    main.insertAdjacentHTML('beforeend', `
      <div id="sidebar-shade" hidden></div>
      <nav id="sidebar" aria-label="Searches" hidden>
        <ul class="sidebar-list"></ul>
        <button type="button" class="sidebar-new">＋ New search</button>
      </nav>
      <button type="button" id="sidebar-fab" aria-label="Sidebar" aria-controls="sidebar" aria-expanded="false" title="Show sidebar">
        <svg width="20" height="20" aria-hidden="true"><use href="#icon-sidebar"/></svg>
      </button>`);
    el = document.getElementById('sidebar');
    shade = document.getElementById('sidebar-shade');
    button = document.getElementById('sidebar-fab');
    list = el.querySelector('.sidebar-list');

    button.addEventListener('click', () => setOpen(!isOpen()));
    shade.addEventListener('click', () => setOpen(false));
    el.querySelector('.sidebar-new').addEventListener('click', () => { _create(); if (isDrawer()) setOpen(false); });
    el.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
      moveFocus(button);
    });
    list.addEventListener('click', e => {
      const btn = e.target.closest('button');
      const theme = allThemes().find(t => t.id === btn?.dataset.key);
      if (!theme) return;
      if (btn.classList.contains('sidebar-close')) { close(theme); return; }
      if (theme.id !== currentTheme().id) _open(theme.id);
      if (isDrawer()) setOpen(false);
    });
    onViewportMove(el, () => { if (isOpen()) place(); });
    if (!isDrawer() && lsLoad('sidebarOpen') === '1') setOpen(true);

    effect(() => { themes$.get(); themeQuery$.get(); render(); });
  }

  return { mount };
})();
