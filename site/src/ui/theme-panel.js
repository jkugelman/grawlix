'use strict';

// ─── Theme panel ──────────────────────────────────────────────────────────────
// The current theme, beside the results. It isn't modal: searching goes on with it open.

import { esc, pluralize } from '../core/util.js';
import { effect } from '../core/signals.js';
import { hoverCapable } from '../core/platform.js';
import { toNorm } from '../engine/norm.js';
import { entryThemeRow, themeRowKey, themeRowLabel, longestFirst, themeCopyText } from '../engine/theme-rows.js';
import { state, configSummary$ } from '../data/state.js';
import {
  themes$, themeQuery$, currentTheme, updateTheme, setStars,
} from '../data/themes.js';
import { buildScoreCellHTML } from '../model/score-display.js';
import { onViewportMove } from './components.js';
import { buildStarsHTML, clickStar } from './bookmark.js';
import { themeLabel } from './sidebar.js';
import { showToast, showUndoToast } from './toasts.js';
import { moveFocus, keepFocus } from './focus.js';
import { EntryPanel } from './entry-panel.js';
import { GroupMorePopover } from './group-more-popover.js';
import { getEntriesScroller } from './rendering.js';
import { askOnceCommitted, fetchWorkerEditSeeds } from './pipeline-worker.js';

export const ThemePanel = (() => {
  let button, panel, nameInput, notes, list, addInput;
  let stopFollowing = null;
  let shownId = null;
  let winners = new Map();   // entry text → its All Wordlists entry, or null when it has none
  let winnersToken = 0;

  const isOpen = () => !panel.hidden;
  const rowsShown = () => longestFirst(currentTheme().rows);

  // ── Rendering ──────────────────────────────────────────────────────────────

  function buildAtomHTML({ entry, glyph }, i) {
    const winner = winners.get(entry);
    const glyphHTML = glyph ? `<span class="atom-glyph">${esc(glyph)} </span>` : '';
    const entryHTML = winner === null
      ? `<span class="theme-entry" title="Not in your wordlists">${glyphHTML}${esc(entry)}</span>`
      : `<button type="button" class="theme-entry" data-atom="${i}">${glyphHTML}${esc(entry)}</button>`;
    return `${entryHTML}<span class="theme-len">${toNorm(entry).length}</span>`
      + `<span class="theme-score">${winner === undefined ? '' : buildScoreCellHTML(winner ?? { coined: true })}</span>`;
  }

  function buildRowHTML(row, i) {
    return `<li class="theme-row" data-row="${i}"><button type="button" class="theme-stars" aria-label="Rating of ${esc(themeRowLabel(row))}: ${row.stars}" title="Rating">${buildStarsHTML(row.stars)}</button>${row.atoms.map(buildAtomHTML).join('')}`
      + `<button type="button" class="theme-row-remove" aria-label="Remove ${esc(themeRowLabel(row))}" title="Remove">✕</button></li>`;
  }

  function renderRows() {
    const rows = rowsShown();
    keepFocus(list, () => {
      list.innerHTML = rows.map(buildRowHTML).join('')
        || '<li class="theme-empty">Click the star beside a result to keep it here.</li>';
    }, () => addInput);
    panel.querySelector('.theme-copy').disabled = !rows.length;
  }

  function renderButton() {
    const theme = currentTheme();
    const n = theme.rows.length;
    button.innerHTML = `<span class="theme-btn-star">${n ? '★' : '☆'}</span>`
      + (theme.name.trim() ? `<span class="theme-btn-name">${esc(theme.name)}</span>` : '')
      + (n ? `<span class="theme-btn-count">${n}</span>` : '');
    button.setAttribute('aria-label', `Starred entries in ${themeLabel(theme)}: ${n}`);
  }

  // Typing in a field saves it, which comes back through here: the field already holds it,
  // and writing it again would move the caret.
  function fillField(field, value) {
    if (field.value !== value) field.value = value;
  }

  function render() {
    renderButton();
    if (!isOpen()) return;
    const theme = currentTheme();
    if (theme.id !== shownId) list.scrollTop = 0;
    shownId = theme.id;
    fillField(nameInput, theme.name);
    fillField(notes, theme.notes);
    nameInput.placeholder = themeLabel(theme);
    renderRows();
  }

  async function lookUpEntries() {
    const token = ++winnersToken;
    const entries = [...new Set(rowsShown().flatMap(row => row.atoms.map(a => a.entry)))];
    const ids = entries.map(entry => {
      const norm = toNorm(entry);
      return { norm, display: entry === norm ? null : entry };
    });
    const found = ids.length ? await askOnceCommitted(() => fetchWorkerEditSeeds(ids, true, 5000)) : [];
    if (token !== winnersToken || !found) return;
    winners = new Map(entries.map((entry, i) => [entry, found[i]]));
    renderRows();
  }

  // ── Opening ────────────────────────────────────────────────────────────────

  // Below the tool bar, which holds the button that closes it, wherever that has scrolled to.
  function place() {
    const bar = document.getElementById('tool-bar').getBoundingClientRect();
    panel.style.setProperty('--theme-panel-top', `${Math.max(0, bar.bottom)}px`);
  }

  function open() {
    if (isOpen()) return;
    panel.hidden = false;
    document.documentElement.classList.add('theme-panel-open');
    button.setAttribute('aria-expanded', 'true');
    place();
    stopFollowing = onViewportMove(panel, place);
    render();
    lookUpEntries();
  }

  function close() {
    if (!isOpen()) return;
    stopFollowing();
    const hadFocus = panel.contains(document.activeElement);
    panel.hidden = true;
    document.documentElement.classList.remove('theme-panel-open');
    button.setAttribute('aria-expanded', 'false');
    if (hadFocus) moveFocus(button);
  }

  function toggle() {
    if (isOpen()) { close(); return; }
    open();
    // On touch, focusing the field would raise the keyboard over the panel.
    moveFocus(hoverCapable().matches ? addInput : panel);
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function addTyped() {
    const entry = addInput.value.trim();
    if (!toNorm(entry)) return;
    const row = entryThemeRow(entry);
    if (currentTheme().rows.some(r => themeRowKey(r) === themeRowKey(row))) {
      showToast(`${esc(entry)} is already here`);
      return;
    }
    if (setStars([row], 1)) addInput.value = '';
  }

  function removeRow(row) {
    const { id } = currentTheme();
    if (setStars([row], 0, id)) {
      showUndoToast(`Removed ${esc(themeRowLabel(row))}`, () => setStars([row], row.stars, id));
    }
  }

  async function copy() {
    const rows = rowsShown();
    try {
      await navigator.clipboard.writeText(themeCopyText(rows));
      showToast(`Copied ${pluralize(rows.length, 'entry', 'entries')}`);
    } catch {
      showToast('Copy failed — clipboard permission denied');
    }
  }

  function openEntry(winner) {
    const wordlist = state.sources.find(s => s.dbKey === winner.sourceId) ?? null;
    EntryPanel.open({ ...winner, wordlist }, null, getEntriesScroller(), null);
  }

  function onListClick(e) {
    const rowEl = e.target.closest('.theme-row');
    if (!rowEl) return;
    const row = rowsShown()[rowEl.dataset.row];
    const stars = e.target.closest('.theme-stars');
    if (stars) { clickStar(stars, row); return; }
    if (e.target.closest('.theme-row-remove')) { removeRow(row); return; }
    const winner = winners.get(row.atoms[e.target.closest('button.theme-entry')?.dataset.atom]?.entry);
    if (winner) openEntry(winner);
  }

  // ── Mounting ───────────────────────────────────────────────────────────────

  function mount() {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'bar-btn theme-btn';
    button.title = 'Starred entries (Alt-B)';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'theme-panel');
    button.addEventListener('click', toggle);
    document.getElementById('tool-bar').append(button);

    panel = document.createElement('aside');
    panel.id = 'theme-panel';
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute('aria-label', 'Starred entries');
    panel.innerHTML = `
      <div class="theme-head">
        <div class="theme-title">
          <input type="text" class="theme-name" aria-label="Name" title="Rename" autocomplete="off" spellcheck="false">
        </div>
        <button type="button" class="theme-close" aria-label="Close" title="Close">✕</button>
      </div>
      <textarea class="theme-notes" rows="2" aria-label="Notes" placeholder="Notes"></textarea>
      <ul class="theme-rows"></ul>
      <form class="theme-foot">
        <input type="text" class="theme-add" aria-label="Add an entry" placeholder="Add an entry" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
        <button type="button" class="theme-copy">Copy</button>
      </form>`;
    document.querySelector('body > main').append(panel);

    nameInput = panel.querySelector('.theme-name');
    notes = panel.querySelector('.theme-notes');
    list = panel.querySelector('.theme-rows');
    addInput = panel.querySelector('.theme-add');

    nameInput.addEventListener('input', () => updateTheme(shownId, { name: nameInput.value }));
    notes.addEventListener('input', () => updateTheme(shownId, { notes: notes.value }));
    panel.querySelector('.theme-close').addEventListener('click', close);
    panel.querySelector('.theme-copy').addEventListener('click', copy);
    panel.querySelector('.theme-foot').addEventListener('submit', e => { e.preventDefault(); addTyped(); });
    list.addEventListener('click', onListClick);
    panel.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close();
    });

    effect(() => {
      themes$.get();
      render();
      getEntriesScroller()?.refreshBookmarks();
      GroupMorePopover.refreshBookmarks();
      if (isOpen()) lookUpEntries();
    });
    effect(() => { themeQuery$.get(); if (isOpen()) nameInput.placeholder = themeLabel(currentTheme()); });
    effect(() => {
      configSummary$.get();   // scores change with the wordlists
      if (isOpen()) lookUpEntries();
    });
  }

  return { mount, toggle, isOpen };
})();
