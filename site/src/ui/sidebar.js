'use strict';

// ─── Sidebar ──────────────────────────────────────────────────────────────────
// Everything about stars: the lists being worked on, each with its own tools and ratings
// (like a browser's vertical tabs), and what the open one holds. Until it's first used,
// the rest of the app shows no sign of stars but its button.

import { esc, pluralize } from '../core/util.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { toNorm } from '../engine/norm.js';
import {
  entryThemeRow, themeRowLabel, themeTable, themeCopyText,
} from '../engine/theme-rows.js';
import { state, configSummary$ } from '../data/state.js';
import {
  themes$, themeQuery$, startedThemes, currentTheme, deleteTheme, updateTheme, setNote, isShown, starsOf, shownRows, ratingCounts, hideUnratedKeys, ratingFilter, UNRATED,
} from '../data/themes.js';
import { buildScoreCellHTML } from '../model/score-display.js';
import { onViewportMove, toggleChoiceMenu, buildMenuCaretHTML } from './components.js';
import { buildStarsHTML, clickStar, rate, MAX_STARS } from './bookmark.js';
import { EntryPanel } from './entry-panel.js';
import { GroupMorePopover } from './group-more-popover.js';
import { getEntriesScroller, reprojectMergedScroller } from './rendering.js';
import { askOnceCommitted, fetchWorkerEditSeeds } from './pipeline-worker.js';
import { moveFocus, keepFocus } from './focus.js';
import { buildToolLabelHTML } from './tool-stack.js';
import { showToast, showUndoToast } from './toasts.js';

// Narrow screens get it as a drawer, which goes away once it's used.
const isDrawer = () => matchMedia('(max-width: 759px)').matches;

let _describe, _open, _create, _download;
export function configureSidebar({ describe, open, create, download }) {
  _describe = describe; _open = open; _create = create; _download = download;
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
  if (!tools.length) return 'New list';
  return tools.map(t => (typeof t.input === 'string' && t.input ? `${t.name} ${t.input}` : t.name)).join(', ');
}

const csvCell = v => (/[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const LEVELS = [UNRATED, ...Array.from({ length: MAX_STARS + 1 }, (_, n) => n)];

export const Sidebar = (() => {
  let el, button, list, levels, nameInput, notes, rowsEl, addInput;
  let starting = false;   // naming another list, with one already open
  let startForm, main;
  let shownId = null;
  let filteredBy = null;
  let winners = new Map();   // entry text → its All Wordlists entry, or null when it has none
  let winnersToken = 0;

  const isOpen = () => !el.hidden;
  // Weeding out results can make a list thousands long, and nobody reads those here.
  const ROW_CAP = 500;
  const listedRows = () => shownRows(ROW_CAP);
  const shownCount = () => sum([...ratingCounts()].filter(([stars]) => !currentTheme().hide.includes(stars)));
  const sum = counts => counts.reduce((n, [, count]) => n + count, 0);

  // ── Rendering ──────────────────────────────────────────────────────────────

  function buildItemHTML(theme) {
    const label = themeLabel(theme);
    const [tool] = describeTools(theme);
    const n = theme.starred;
    const on = theme.id === currentTheme().id;
    const icon = tool ? buildToolLabelHTML({ icon: tool.icon, name: '' }) : '<span class="sidebar-blank"></span>';
    return `<li class="sidebar-item${on ? ' on' : ''}">
      <button type="button" class="sidebar-pick" data-key="${esc(theme.id)}"${on ? ' aria-current="true"' : ''} title="${esc(label)}">
        ${icon}<span class="sidebar-name">${esc(label)}</span>${n ? `<span class="sidebar-count" aria-label="${n} starred">★ ${n}</span>` : ''}
      </button>
      <button type="button" class="sidebar-close" data-key="${esc(theme.id)}" aria-label="Close ${esc(label)}" title="Close">✕</button>
    </li>`;
  }

  // A level is a switch of its own, so any mix can be read alone: just the unrated, just
  // the fives. Levels nobody has used stay out of the way.
  function buildLevelHTML(level, counts) {
    const { hide } = currentTheme();
    const n = counts.get(level) ?? 0;
    if (level !== UNRATED && level > 0 && !n) return '';
    const on = !hide.includes(level);
    const name = level === UNRATED ? 'Not rated' : pluralize(level, 'star', 'stars');
    const face = level === UNRATED ? 'Not rated' : `${level}★`;
    return `<button type="button" class="star-level" data-key="${level}" aria-pressed="${on}" title="${on ? 'Hide' : 'Show'} ${name.toLowerCase()}">`
      + `${face}${level === UNRATED ? '' : ` <span class="star-level-count">${n.toLocaleString()}</span>`}</button>`;
  }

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
    const label = esc(themeRowLabel(row));
    return `<li class="theme-row${row.note ? ' has-note' : ''}" data-row="${i}">
      <button type="button" class="theme-stars" aria-label="Rating of ${label}: ${row.stars}" title="Change rating">${buildStarsHTML(row.stars)}</button>${row.atoms.map(buildAtomHTML).join('')}
      <input type="text" class="theme-note" data-key="note-${i}" value="${esc(row.note ?? '')}" placeholder="Add a note or clue" aria-label="Note on ${label}" autocomplete="off">
    </li>`;
  }

  function renderRows() {
    const rows = listedRows();
    const more = shownCount() - rows.length;
    keepFocus(rowsEl, () => {
      rowsEl.innerHTML = rows.map(buildRowHTML).join('')
        || `<li class="theme-empty">${describeTools(currentTheme()).length ? 'Click' : 'Pick some tools, then click'} the star beside a result to keep it here.</li>`;
      if (more) rowsEl.insertAdjacentHTML('beforeend', `<li class="theme-empty">+${more.toLocaleString()} more</li>`);
    }, () => addInput);
    el.querySelector('.theme-copy').disabled = el.querySelector('.theme-download').disabled = !rows.length;
  }

  // The button says what's going on while the sidebar is closed: how many are starred, and
  // whether results are being left out.
  function renderButton() {
    const theme = currentTheme();
    const n = theme.starred;
    const hidden = theme.starring ? sum([...ratingCounts()].filter(([stars]) => theme.hide.includes(stars))) : 0;
    const status = [];
    if (hidden) status.push(`${hidden.toLocaleString()} hidden`);
    if (theme.starring && theme.hide.includes(UNRATED)) status.push('rated only');
    button.innerHTML = `<span class="stars-fab-star">${theme.starring ? '★' : '☆'}</span>`
      + (n ? `<span class="stars-fab-count">${n.toLocaleString()}</span>` : '')
      + (status.length ? `<span class="stars-fab-status">${status.join(', ')}</span>` : '');
    button.setAttribute('aria-label', ['Starred results', n && `${n} starred`, ...status].filter(Boolean).join(', '));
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
    startForm.querySelector('h2').textContent = first ? 'Keep the good ones' : 'New list';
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
    if (theme.id !== shownId) rowsEl.scrollTop = 0;
    shownId = theme.id;
    fillField(nameInput, theme.name);
    fillField(notes, theme.notes);
    nameInput.placeholder = themeLabel(theme);
    const counts = ratingCounts();
    keepFocus(levels, () => { levels.innerHTML = LEVELS.map(l => buildLevelHTML(l, counts)).join(''); });
    if (!rowsEl.contains(document.activeElement) || !document.activeElement.matches('.theme-note')) renderRows();
  }

  async function lookUpEntries() {
    const token = ++winnersToken;
    const entries = [...new Set(listedRows().flatMap(row => row.atoms.map(a => a.entry)))];
    if (entries.every(e => winners.has(e))) return;
    const ids = entries.map(entry => {
      const norm = toNorm(entry);
      return { norm, display: entry === norm ? null : entry };
    });
    const found = await askOnceCommitted(() => fetchWorkerEditSeeds(ids, true, 5000));
    if (token !== winnersToken || !found) return;
    winners = new Map(entries.map((entry, i) => [entry, found[i]]));
    renderRows();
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
    if (open) { place(); render(); lookUpEntries(); }
  }

  function toggle() {
    setOpen(!isOpen());
    moveFocus(isOpen() ? el : button);
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function close(theme) {
    const label = themeLabel(theme);
    const wasCurrent = theme.id === currentTheme().id;
    const restore = deleteTheme(theme.id);
    if (!restore) return;
    if (wasCurrent) _open(currentTheme().id);
    showUndoToast(`Closed ${esc(label)}`, () => { if (restore() && wasCurrent) _open(theme.id); });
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
    if (btn.classList.contains('sidebar-close')) { close(theme); return; }
    if (starting) ask(false);
    if (theme.id !== currentTheme().id) _open(theme.id);
    else if (isDrawer()) setOpen(false);
  }

  function onToggleLevel(e) {
    const btn = e.target.closest('.star-level');
    if (!btn) return;
    const level = btn.dataset.key === UNRATED ? UNRATED : Number(btn.dataset.key);
    const { id, hide } = currentTheme();
    updateTheme(id, { hide: hide.includes(level) ? hide.filter(l => l !== level) : [...hide, level] });
  }

  async function hideUnrated() {
    const btn = el.querySelector('.sidebar-rest');
    btn.disabled = true;
    try {
      const { id } = currentTheme();
      const keys = await getEntriesScroller()?.resultKeys();
      if (id !== currentTheme().id) return;
      if (!keys) { showToast('Couldn’t get the results. Try again.'); return; }
      const done = await hideUnratedKeys(keys);
      if (done?.count) {
        const what = pluralize(done.count, 'result', 'results');
        showUndoToast(isShown(0) ? `Gave ${what} 0 stars` : `Hid ${what}`, done.undo);
      }
      else if (done) showToast('Everything showing is already rated');
    } catch (err) {
      console.error('hiding the unrated results failed', err);
      showToast('Couldn’t hide the results. Nothing was changed.');
    } finally { btn.disabled = false; }
  }

  function addTyped() {
    const entry = addInput.value.trim();
    if (!toNorm(entry)) return;
    const row = entryThemeRow(entry);
    if (starsOf(row) !== null) { showToast(`${esc(entry)} is already here`); return; }
    rate([row], 1);
    addInput.value = '';
  }

  async function copy() {
    const rows = shownRows();
    try {
      await navigator.clipboard.writeText(themeTable(rows));
      showToast(`Copied ${pluralize(rows.length, 'row', 'rows')}, ready to paste into a spreadsheet`);
    } catch {
      showToast('Copy failed — clipboard permission denied');
    }
  }

  function download(trigger) {
    toggleChoiceMenu(trigger, {
      flip: true,
      choices: [{ value: 'csv', label: 'Spreadsheet (CSV)' }, { value: 'txt', label: 'Plain text' }],
      onPick: ext => _download(
        ext === 'csv' ? themeTable(shownRows(), { header: true, cell: csvCell, sep: ',' }) : themeCopyText(shownRows()),
        `${themeLabel(currentTheme())}.${ext}`),
    });
  }

  function onRowsClick(e) {
    const rowEl = e.target.closest('.theme-row');
    if (!rowEl) return;
    const row = listedRows()[rowEl.dataset.row];
    const stars = e.target.closest('.theme-stars');
    if (stars) { clickStar(stars, row); return; }
    const winner = winners.get(row.atoms[e.target.closest('button.theme-entry')?.dataset.atom]?.entry);
    if (!winner) return;
    const wordlist = state.sources.find(s => s.dbKey === winner.sourceId) ?? null;
    EntryPanel.open({ ...winner, wordlist }, null, getEntriesScroller(), null);
  }

  function onNoteChange(e) {
    const rowEl = e.target.closest('.theme-row');
    if (e.target.matches('.theme-note') && rowEl) setNote(listedRows()[rowEl.dataset.row], e.target.value.trim());
  }

  // ── Mounting ───────────────────────────────────────────────────────────────

  function mount() {
    document.querySelector('body > main').insertAdjacentHTML('beforeend', `
      <aside id="sidebar" aria-label="Starred results" tabindex="-1" hidden>
        <div class="sidebar-head"><span>★ Starred lists</span><button type="button" class="sidebar-hide" aria-label="Hide" title="Hide">✕</button></div>
        <div class="sidebar-lists">
          <ul class="sidebar-list"></ul>
          <button type="button" class="sidebar-new">＋ New list</button>
        </div>
        <form class="start-form">
          <h2></h2>
          <div class="start-intro">
            <p>Looking for theme entries, or just the best of a long list of results? Start a list to keep track of them.</p>
            <ul>
              <li><b>Star</b> the results you like, from 1 to 5.</li>
              <li><b>Give 0 stars</b> to the ones you don’t. They’re hidden, so you see what’s left.</li>
              <li><b>Make more lists</b> for other ideas. Each one remembers its own tools.</li>
            </ul>
          </div>
          <input type="text" class="start-name" aria-label="Name" placeholder="Name (you can add one later)" autocomplete="off" spellcheck="false">
          <div class="start-tools"></div>
          <div class="start-buttons">
            <button type="submit" class="primary">Start a list</button>
            <button type="button" class="start-cancel">Cancel</button>
          </div>
        </form>
        <div class="sidebar-main">
        <input type="text" class="theme-name" aria-label="Name" title="Rename" autocomplete="off" spellcheck="false">
        <textarea class="theme-notes" rows="1" aria-label="Notes" placeholder="Notes"></textarea>
        <div class="star-levels" role="group" aria-label="Show"></div>
        <button type="button" class="sidebar-rest">Give the unrated results 0 stars</button>
        <ul class="theme-rows"></ul>
        <form class="theme-foot">
          <input type="text" class="theme-add" aria-label="Add an entry" placeholder="Add an entry" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
          <button type="button" class="theme-copy">Copy</button>
          <button type="button" class="theme-download" aria-haspopup="menu" aria-expanded="false">Download ${buildMenuCaretHTML()}</button>
        </form>
        </div>
      </aside>
      <button type="button" id="stars-fab" aria-controls="sidebar" aria-expanded="false" title="Starred results (Alt-B)"></button>`);
    el = document.getElementById('sidebar');
    button = document.getElementById('stars-fab');
    startForm = el.querySelector('.start-form');
    main = el.querySelector('.sidebar-main');
    list = el.querySelector('.sidebar-list');
    levels = el.querySelector('.star-levels');
    nameInput = el.querySelector('.theme-name');
    notes = el.querySelector('.theme-notes');
    rowsEl = el.querySelector('.theme-rows');
    addInput = el.querySelector('.theme-add');

    button.addEventListener('click', toggle);
    el.querySelector('.sidebar-hide').addEventListener('click', toggle);
    el.querySelector('.sidebar-new').addEventListener('click', () => ask(true));
    startForm.addEventListener('submit', e => { e.preventDefault(); start(); });
    startForm.querySelector('.start-cancel').addEventListener('click', () => ask(false));
    el.querySelector('.sidebar-rest').addEventListener('click', hideUnrated);
    list.addEventListener('click', onPickList);
    levels.addEventListener('click', onToggleLevel);
    nameInput.addEventListener('input', () => updateTheme(shownId, { name: nameInput.value }));
    notes.addEventListener('input', () => updateTheme(shownId, { notes: notes.value }));
    rowsEl.addEventListener('click', onRowsClick);
    rowsEl.addEventListener('change', onNoteChange);
    rowsEl.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.theme-note')) e.target.blur(); });
    el.querySelector('.theme-foot').addEventListener('submit', e => { e.preventDefault(); addTyped(); });
    el.querySelector('.theme-copy').addEventListener('click', copy);
    el.querySelector('.theme-download').addEventListener('click', e => download(e.currentTarget));
    el.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      toggle();
    });
    onViewportMove(el, () => { if (isOpen()) place(); });

    effect(() => {
      themes$.get();
      render();
      getEntriesScroller()?.refreshBookmarks();
      GroupMorePopover.refreshBookmarks();
      if (isOpen()) lookUpEntries();
      // Opening another list runs its tools, which brings its filter along.
      const filter = ratingFilter(), { id } = currentTheme();
      if (filteredBy?.id === id && (filteredBy.keep !== filter.keep || filteredBy.keys !== filter.keys)) reprojectMergedScroller();
      filteredBy = { id, ...filter };
    });
    effect(() => { themeQuery$.get(); if (isOpen()) render(); });
    effect(() => {
      configSummary$.get();   // scores change with the wordlists
      winners = new Map();
      if (isOpen()) lookUpEntries();
    });

    if (!isDrawer() && lsLoad('sidebarOpen') === '1' && currentTheme().starring) setOpen(true);
  }

  return { mount, toggle };
})();
