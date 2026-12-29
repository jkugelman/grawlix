'use strict';

// ─── Sidebar ──────────────────────────────────────────────────────────────────
// The themes being worked on, each with its own tools and ratings (like a browser's vertical
// tabs). Until it's first used, the rest of the app shows no sign of any of this but its
// button.

import { esc } from '../core/util.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import {
  themes$, themeQuery$, startedThemes, currentTheme, deleteTheme, updateTheme, hiddenCount, ratingFilter,
} from '../data/themes.js';
import { onViewportMove, buildTrashIconHTML } from './components.js';
import { buildFaceHTML, syncLevelFilter } from './rating.js';
import { RatePopup } from './rate-popup.js';
import { SelectionBar } from './selection-bar.js';
import { GroupMorePopover } from './group-more-popover.js';
import { getEntriesScroller, reprojectMergedScroller } from './rendering.js';
import { moveFocus, keepFocus } from './focus.js';
import { buildToolLabelHTML } from './tool-stack.js';
import { showUndoToast } from './toasts.js';

// Narrow screens get it as a drawer, which goes away once it's used.
const isDrawer = () => matchMedia('(max-width: 759px)').matches;

let _describe, _open, _create;
export function configureSidebar({ describe, open, create }) {
  _describe = describe; _open = open; _create = create;
}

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
  if (!tools.length) return 'New theme';
  return tools.map(t => (typeof t.input === 'string' && t.input ? `${t.name} ${t.input}` : t.name)).join(', ');
}

export const Sidebar = (() => {
  let el, button, list, nameInput, notes;
  let starting = false;   // naming another list, with one already open
  let startForm, main;
  let shownId = null;
  let filteredBy = null;

  const isOpen = () => !el.hidden;

  // ── Rendering ──────────────────────────────────────────────────────────────

  function buildItemHTML(theme) {
    const label = themeLabel(theme);
    const [tool] = describeTools(theme);
    const n = theme.starred;
    const on = theme.id === currentTheme().id;
    const icon = tool ? buildToolLabelHTML({ icon: tool.icon, name: '' }) : '<span class="sidebar-blank"></span>';
    return `<li class="sidebar-item${on ? ' on' : ''}">
      <button type="button" class="sidebar-pick" data-key="${esc(theme.id)}"${on ? ' aria-current="true"' : ''} title="${esc(label)}">
        ${icon}<span class="sidebar-name">${esc(label)}</span>${n ? `<span class="sidebar-count" aria-label="${n} liked" title="${n} liked">${n}</span>` : ''}
      </button>
      <button type="button" class="sidebar-delete" data-key="${esc(theme.id)}" aria-label="Delete ${esc(label)}" title="Delete">${buildTrashIconHTML()}</button>
    </li>`;
  }

  // The button says what's going on while the sidebar is closed: how many are liked, and
  // whether results are being left out.
  function renderButton() {
    const { starring, starred } = currentTheme();
    const hidden = starring ? hiddenCount() : 0;
    button.innerHTML = buildFaceHTML(1)
      + (hidden ? `<span class="likes-fab-status">${hidden.toLocaleString()} hidden</span>` : '')
      + (starred ? `<span class="likes-fab-badge">${starred.toLocaleString()}</span>` : '');
    button.setAttribute('aria-label', ['Your themes', starred && `${starred} liked`, hidden && `${hidden} hidden`].filter(Boolean).join(', '));
  }

  // Where a new like flies to: the open list's count, or the button when that's away.
  function likeTarget() {
    return isOpen() ? list.querySelector('.on .sidebar-pick') : button;
  }

  // Typing in a field saves it, which comes back through here: the field already holds it,
  // and writing it again would move the caret.
  function fillField(field, value) {
    if (field.value !== value) field.value = value;
  }

  function renderList() {
    if (isOpen()) keepFocus(list, () => { list.innerHTML = startedThemes().map(buildItemHTML).join(''); });
  }

  // Tools can come before a list or after it, so starting one offers to keep what's open.
  function renderStart() {
    const first = !startedThemes().length;
    const tools = describeTools(currentTheme()).length ? esc(themeLabel({ ...currentTheme(), name: '' })) : '';
    startForm.querySelector('.start-intro').hidden = !first;
    startForm.querySelector('h2').textContent = first ? 'Keep the good ones' : 'New theme';
    startForm.querySelector('.start-tools').innerHTML = tools
      ? `<label><input type="checkbox" class="start-keep"${first ? ' checked' : ''}> <span>Keep the tools that are open: <b>${tools}</b></span></label>`
      : 'Pick your tools once it’s started.';
    startForm.querySelector('.start-cancel').hidden = first;
  }

  function render() {
    const theme = currentTheme();
    if (!theme.starring) starting = false;
    document.documentElement.classList.toggle('starring', theme.starring);
    renderButton();
    if (!isOpen()) return;
    const asking = starting || !theme.starring;
    main.hidden = asking;
    startForm.hidden = !asking;
    el.querySelector('.sidebar-lists').hidden = !startedThemes().length;
    renderList();
    if (asking) { renderStart(); return; }
    shownId = theme.id;
    fillField(nameInput, theme.name);
    fillField(notes, theme.notes);
    nameInput.placeholder = themeLabel(theme);
  }

  // ── Opening ────────────────────────────────────────────────────────────────

  function place() {
    const top = document.querySelector('body > main').getBoundingClientRect().top;
    el.style.setProperty('--sidebar-top', `${Math.max(0, top)}px`);
  }

  function setOpen(open) {
    starting = false;
    el.hidden = !open;
    document.documentElement.classList.toggle('sidebar-open', open);
    button.setAttribute('aria-expanded', String(open));
    if (!isDrawer()) lsSave('sidebarOpen', open ? '1' : '0');
    if (open) { place(); render(); }
  }

  function toggle() {
    setOpen(!isOpen());
    moveFocus(isOpen() ? el : button);
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function remove(theme) {
    const label = themeLabel(theme);
    const wasCurrent = theme.id === currentTheme().id;
    const restore = deleteTheme(theme.id);
    if (!restore) return;
    if (wasCurrent) _open(currentTheme().id);
    showUndoToast(`Deleted ${esc(label)}`, () => { if (restore() && wasCurrent) _open(theme.id); });
  }

  function start() {
    const name = startForm.querySelector('.start-name');
    const keep = startForm.querySelector('.start-keep')?.checked;
    starting = false;
    _create(keep ? currentTheme().query : '', name.value.trim());
    name.value = '';
    // On a phone the results are behind this, and the stars are out there.
    if (isDrawer()) toggle();
    else moveFocus(el);
  }

  function ask(on) {
    starting = on;
    render();
    if (on) startForm.querySelector('.start-name').focus();
  }

  function onPickList(e) {
    const btn = e.target.closest('button');
    const theme = startedThemes().find(t => t.id === btn?.dataset.key);
    if (!theme) return;
    if (btn.classList.contains('sidebar-delete')) { remove(theme); return; }
    if (starting) ask(false);
    if (theme.id !== currentTheme().id) _open(theme.id);
    else if (isDrawer()) setOpen(false);
  }

  // ── Mounting ───────────────────────────────────────────────────────────────

  function mount() {
    document.querySelector('body > main').insertAdjacentHTML('beforeend', `
      <aside id="sidebar" aria-label="Your themes" tabindex="-1" hidden>
        <div class="sidebar-head"><span>Themes</span><button type="button" class="sidebar-hide" aria-label="Hide" title="Hide">✕</button></div>
        <div class="sidebar-lists">
          <ul class="sidebar-list"></ul>
          <button type="button" class="sidebar-new">＋ New theme</button>
        </div>
        <form class="start-form">
          <h2></h2>
          <div class="start-intro">
            <p>Looking for theme entries, or just the best of a lot of results? Start a theme to keep track of them.</p>
            <ul>
              <li><b>👍</b> a result to keep it. Click again to rate it even higher.</li>
              <li><b>👎</b> the ones you don’t want. You can hide those, to see what’s left.</li>
              <li><b>Add tags and notes</b>, for a pattern you’re tracking or a clue idea.</li>
              <li><b>Make more themes</b> for other ideas. Each one remembers its own tools.</li>
            </ul>
          </div>
          <input type="text" class="start-name" aria-label="Name" placeholder="Name (you can add one later)" autocomplete="off" spellcheck="false">
          <div class="start-tools"></div>
          <div class="start-buttons">
            <button type="submit" class="primary">Start a theme</button>
            <button type="button" class="start-cancel">Cancel</button>
          </div>
        </form>
        <div class="sidebar-main">
        <input type="text" class="theme-name" aria-label="Name" title="Rename" autocomplete="off" spellcheck="false">
        <textarea class="theme-notes" rows="1" aria-label="Notes" placeholder="Notes"></textarea>
        </div>
      </aside>
      <button type="button" id="likes-fab" aria-controls="sidebar" aria-expanded="false" title="Your themes (Alt-B)"></button>`);
    el = document.getElementById('sidebar');
    button = document.getElementById('likes-fab');
    startForm = el.querySelector('.start-form');
    main = el.querySelector('.sidebar-main');
    list = el.querySelector('.sidebar-list');
    nameInput = el.querySelector('.theme-name');
    notes = el.querySelector('.theme-notes');

    button.addEventListener('click', toggle);
    el.querySelector('.sidebar-hide').addEventListener('click', toggle);
    el.querySelector('.sidebar-new').addEventListener('click', () => ask(true));
    startForm.addEventListener('submit', e => { e.preventDefault(); start(); });
    startForm.querySelector('.start-cancel').addEventListener('click', () => ask(false));
    list.addEventListener('click', onPickList);
    nameInput.addEventListener('input', () => updateTheme(shownId, { name: nameInput.value }));
    notes.addEventListener('input', () => updateTheme(shownId, { notes: notes.value }));
    el.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      toggle();
    });
    onViewportMove(el, () => { if (isOpen()) place(); });

    effect(() => {
      themes$.get();
      render();
      syncLevelFilter();
      getEntriesScroller()?.refreshRatings();
      GroupMorePopover.refreshRatings();
      RatePopup.refresh();
      SelectionBar.refresh();
      // Opening another list runs its tools, which brings its filter along.
      const keys = ratingFilter(), { id } = currentTheme();
      if (filteredBy?.id === id && filteredBy.keys !== keys) reprojectMergedScroller();
      filteredBy = { id, keys };
    });
    effect(() => { themeQuery$.get(); if (isOpen()) render(); });
    if (!isDrawer() && lsLoad('sidebarOpen') === '1' && currentTheme().starring) setOpen(true);
  }

  return { mount, toggle, likeTarget };
})();
