'use strict';

// ─── Sidebar ──────────────────────────────────────────────────────────────────
// The lists being worked on, each with its own tools and likes (like a browser's vertical
// tabs), and what the open one holds. Until it's first used, the rest of the app shows no
// sign of any of this but its button.

import { esc, pluralize } from '../core/util.js';
import { effect } from '../core/signals.js';
import { lsLoad, lsSave } from '../data/storage.js';
import { toNorm } from '../engine/norm.js';
import {
  entryThemeRow, themeRowLabel, themeTable, themeCopyText, groupRows,
} from '../engine/theme-rows.js';
import { state, configSummary$ } from '../data/state.js';
import {
  themes$, themeQuery$, startedThemes, currentTheme, deleteTheme, updateTheme, starsOf, viewRows, hiddenCount, tagCounts, ratingFilter,
} from '../data/themes.js';
import { buildScoreCellHTML } from '../model/score-display.js';
import { onViewportMove, toggleChoiceMenu, buildMenuCaretHTML } from './components.js';
import { LOOKS, look$, apart$, setLook, setApart, buildFaceHTML, likeRows } from './rating.js';
import { RatePopup } from './rate-popup.js';
import { SelectionBar } from './selection-bar.js';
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

const intro = face => `<span data-face="${face}"></span>`;
const csvCell = v => (/[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

const SORTS = { length: 'Longest first', rating: 'Most liked', entry: 'A to Z', tag: 'Tag', added: 'Newest first' };
const GROUPS = { '': 'No groups', tag: 'By tag', length: 'By length', rating: 'By likes' };
const optionsHTML = (choices, picked) => Object.entries(choices).map(([value, label]) =>
  `<option value="${value}"${value === String(picked) ? ' selected' : ''}>${label}</option>`).join('');

export const Sidebar = (() => {
  let el, button, list, filters, nameInput, notes, rowsEl, addInput;
  let starting = false;   // naming another list, with one already open
  let startForm, main;
  let shownId = null;
  let filteredBy = null;
  let listed = { rows: [], total: 0 };   // what's on screen; a row's data-row is its place in `rows`
  let winners = new Map();   // entry text → its All Wordlists entry, or null when it has none
  let winnersToken = 0;

  const isOpen = () => !el.hidden;
  // Hiding results can make a list thousands long, and nobody reads those here.
  const ROW_CAP = 500;

  // ── Rendering ──────────────────────────────────────────────────────────────

  function buildItemHTML(theme) {
    const label = themeLabel(theme);
    const [tool] = describeTools(theme);
    const n = theme.starred;
    const on = theme.id === currentTheme().id;
    const icon = tool ? buildToolLabelHTML({ icon: tool.icon, name: '' }) : '<span class="sidebar-blank"></span>';
    return `<li class="sidebar-item${on ? ' on' : ''}">
      <button type="button" class="sidebar-pick" data-key="${esc(theme.id)}"${on ? ' aria-current="true"' : ''} title="${esc(label)}">
        ${icon}<span class="sidebar-name">${esc(label)}</span>${n ? `<span class="sidebar-count" aria-label="${n} liked">${buildFaceHTML(1)} ${n}</span>` : ''}
      </button>
      <button type="button" class="sidebar-close" data-key="${esc(theme.id)}" aria-label="Close ${esc(label)}" title="Close">✕</button>
    </li>`;
  }

  function renderFilters() {
    const { view, showHidden } = currentTheme();
    const hidden = hiddenCount();
    const tags = [...tagCounts()].sort((a, b) => b[1] - a[1]);
    const mins = { 1: 'All likes', 2: '2 likes and up', 3: '3 likes and up', 4: '4 likes and up', 5: '5 likes and up' };
    keepFocus(filters, () => {
      filters.innerHTML = `
        <select data-key="sort" aria-label="Sort">${optionsHTML(SORTS, view.sort)}</select>
        <select data-key="group" aria-label="Group">${optionsHTML(GROUPS, view.group)}</select>
        <select data-key="min" aria-label="Likes">${optionsHTML(mins, view.min)}</select>
        ${tags.length ? `<div class="list-tags" role="group" aria-label="Only show">${tags.map(([tag, n]) =>
          `<button type="button" class="tag${view.tag === tag ? ' on' : ''}" data-key="${esc(tag)}" aria-pressed="${view.tag === tag}">${esc(tag)} <small>${n}</small></button>`).join('')}</div>` : ''}
        ${hidden || showHidden ? `<label class="list-hidden" title="Here and in the results"><input type="checkbox" data-key="hidden"${showHidden ? ' checked' : ''}> Show ${hidden.toLocaleString()} hidden</label>` : ''}`;
    });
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
    const tags = (row.tags ?? []).map(tag => `<span class="tag on">${esc(tag)}</span>`).join('');
    return `<li class="theme-row${row.stars === 0 ? ' rated-hidden' : ''}" data-row="${i}">
      <button type="button" class="theme-rate" data-key="${i}" aria-label="${row.stars ? `Liked ${row.stars}` : 'Hidden'}: ${label}" title="Likes, tags and note">${buildFaceHTML(row.stars)}</button>${row.atoms.map(buildAtomHTML).join('')}
      <button type="button" class="theme-extras${tags || row.note ? '' : ' none'}" data-key="${i}">${tags}${row.note ? `<span class="row-note">${esc(row.note)}</span>` : tags ? '' : 'Add a tag or note'}</button>
    </li>`;
  }

  function buildGroupHeadHTML(by, { key, rows }) {
    if (key === null) return '';
    const label = { tag: () => (key ? esc(key) : 'No tag'), length: () => pluralize(key, 'letter', 'letters'), rating: () => buildFaceHTML(key) }[by]();
    return `<li class="theme-group">${label} <small>${rows.length}</small></li>`;
  }

  function renderRows() {
    const { view } = currentTheme();
    const found = viewRows(ROW_CAP);
    const groups = groupRows(found.rows, view.group);
    listed = { rows: groups.flatMap(g => g.rows), total: found.total };
    let i = 0;
    keepFocus(rowsEl, () => {
      rowsEl.innerHTML = groups.map(g => buildGroupHeadHTML(view.group, g) + g.rows.map(row => buildRowHTML(row, i++)).join('')).join('');
      if (!found.total) {
        const narrowed = currentTheme().starred > 0;
        rowsEl.innerHTML = `<li class="theme-empty">${narrowed ? 'Nothing you’ve liked fits that.'
          : `${describeTools(currentTheme()).length ? 'Click' : 'Pick some tools, then click'} ${buildFaceHTML(null)} beside a result to keep it here. ${buildFaceHTML(0)} hides one you don’t want.`}</li>`;
      }
      const more = found.total - found.rows.length;
      if (more) rowsEl.insertAdjacentHTML('beforeend', `<li class="theme-empty">+${more.toLocaleString()} more</li>`);
    }, () => addInput);
    const copyBtn = el.querySelector('.theme-copy');
    copyBtn.textContent = found.total ? `Copy ${found.total.toLocaleString()}` : 'Copy';
    copyBtn.disabled = el.querySelector('.theme-download').disabled = !found.total;
  }

  // The button says what's going on while the sidebar is closed: how many are liked, and
  // whether results are being left out.
  function renderButton() {
    const { starring, starred, showHidden } = currentTheme();
    const hidden = starring && !showHidden ? hiddenCount() : 0;
    button.innerHTML = buildFaceHTML(starring ? 1 : null)
      + (hidden ? `<span class="likes-fab-status">${hidden.toLocaleString()} hidden</span>` : '')
      + (starred ? `<span class="likes-fab-badge">${starred.toLocaleString()}</span>` : '');
    button.setAttribute('aria-label', ['Your lists', starred && `${starred} liked`, hidden && `${hidden} hidden`].filter(Boolean).join(', '));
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
    renderFilters();
    renderRows();
  }

  async function lookUpEntries() {
    const token = ++winnersToken;
    const entries = [...new Set(listed.rows.flatMap(row => row.atoms.map(a => a.entry)))];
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

  function setView(fields) {
    const { id, view } = currentTheme();
    updateTheme(id, { view: { ...view, ...fields } });
  }

  function onFilter(e) {
    const { key } = e.target.dataset;
    if (key === 'hidden') updateTheme(currentTheme().id, { showHidden: e.target.checked });
    else setView({ [key]: key === 'min' ? Number(e.target.value) : e.target.value });
  }

  function onFilterTag(e) {
    const btn = e.target.closest('.tag');
    if (btn) setView({ tag: currentTheme().view.tag === btn.dataset.key ? null : btn.dataset.key });
  }

  function addTyped() {
    const entry = addInput.value.trim();
    if (!toNorm(entry)) return;
    const row = entryThemeRow(entry);
    if (starsOf(row) > 0) { showToast(`${esc(entry)} is already here`); return; }
    likeRows([row]);
    addInput.value = '';
  }

  async function copy() {
    const { rows } = viewRows();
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
        ext === 'csv' ? themeTable(viewRows().rows, { header: true, cell: csvCell, sep: ',' }) : themeCopyText(viewRows().rows),
        `${themeLabel(currentTheme())}.${ext}`),
    });
  }

  function onRowsClick(e) {
    const rowEl = e.target.closest('.theme-row');
    if (!rowEl) return;
    const row = listed.rows[rowEl.dataset.row];
    const rate = e.target.closest('.theme-rate, .theme-extras');
    if (rate) { RatePopup.open([row], rate, { focusTags: !isDrawer() && rate.matches('.theme-extras') }); return; }
    const winner = winners.get(row.atoms[e.target.closest('button.theme-entry')?.dataset.atom]?.entry);
    if (!winner) return;
    const wordlist = state.sources.find(s => s.dbKey === winner.sourceId) ?? null;
    EntryPanel.open({ ...winner, wordlist }, null, getEntriesScroller(), null);
  }

  // ── Mounting ───────────────────────────────────────────────────────────────

  function mount() {
    document.querySelector('body > main').insertAdjacentHTML('beforeend', `
      <aside id="sidebar" aria-label="Your lists" tabindex="-1" hidden>
        <div class="sidebar-head"><span>Your lists</span><button type="button" class="sidebar-hide" aria-label="Hide" title="Hide">✕</button></div>
        <div class="sidebar-lists">
          <ul class="sidebar-list"></ul>
          <button type="button" class="sidebar-new">＋ New list</button>
        </div>
        <form class="start-form">
          <h2></h2>
          <div class="start-intro">
            <p>Looking for theme entries, or just the best of a long list of results? Start a list to keep track of them.</p>
            <ul>
              <li>${intro('like')} <b>Like</b> a result to keep it. Click again to like it even more.</li>
              <li>${intro('hide')} <b>Hide</b> the ones you don’t want, so you see what’s left.</li>
              <li><b>Add tags and notes</b>, for a pattern you’re tracking or a clue idea.</li>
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
        <div class="list-filters"></div>
        <ul class="theme-rows"></ul>
        <form class="theme-foot">
          <input type="text" class="theme-add" aria-label="Add an entry" placeholder="Type in any entry" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
          <button type="button" class="theme-copy">Copy</button>
          <button type="button" class="theme-download" aria-haspopup="menu" aria-expanded="false">Download ${buildMenuCaretHTML()}</button>
        </form>
        <div class="look-switch">
          Try a look: ${Object.keys(LOOKS).map(name => `<button type="button" class="look" data-look="${name}">${LOOKS[name].faces[0]}</button>`).join('')}
          <label><input type="checkbox" class="look-apart"> ✕ at the far end</label>
        </div>
        </div>
      </aside>
      <button type="button" id="likes-fab" aria-controls="sidebar" aria-expanded="false" title="Your lists (Alt-B)"></button>`);
    el = document.getElementById('sidebar');
    button = document.getElementById('likes-fab');
    startForm = el.querySelector('.start-form');
    main = el.querySelector('.sidebar-main');
    list = el.querySelector('.sidebar-list');
    filters = el.querySelector('.list-filters');
    nameInput = el.querySelector('.theme-name');
    notes = el.querySelector('.theme-notes');
    rowsEl = el.querySelector('.theme-rows');
    addInput = el.querySelector('.theme-add');

    button.addEventListener('click', toggle);
    el.querySelector('.sidebar-hide').addEventListener('click', toggle);
    el.querySelector('.sidebar-new').addEventListener('click', () => ask(true));
    startForm.addEventListener('submit', e => { e.preventDefault(); start(); });
    startForm.querySelector('.start-cancel').addEventListener('click', () => ask(false));
    list.addEventListener('click', onPickList);
    filters.addEventListener('change', onFilter);
    filters.addEventListener('click', onFilterTag);
    el.querySelector('.look-switch').addEventListener('click', e => { if (e.target.closest('.look')) setLook(e.target.closest('.look').dataset.look); });
    el.querySelector('.look-apart').addEventListener('change', e => setApart(e.target.checked));
    nameInput.addEventListener('input', () => updateTheme(shownId, { name: nameInput.value }));
    notes.addEventListener('input', () => updateTheme(shownId, { notes: notes.value }));
    rowsEl.addEventListener('click', onRowsClick);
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
      look$.get();
      document.documentElement.classList.toggle('rate-apart', apart$.get());
      document.documentElement.dataset.look = look$.get();
      el.querySelector('.look-apart').checked = apart$.get();
      for (const btn of el.querySelectorAll('.look')) btn.setAttribute('aria-pressed', String(btn.dataset.look === look$.get()));
      for (const face of el.querySelectorAll('.start-intro [data-face]')) face.innerHTML = buildFaceHTML(face.dataset.face === 'like' ? 1 : 0);
      render();
      getEntriesScroller()?.refreshRatings();
      GroupMorePopover.refreshRatings();
      RatePopup.refresh();
      SelectionBar.refresh();
      if (isOpen()) lookUpEntries();
      // Opening another list runs its tools, which brings its filter along.
      const keys = ratingFilter(), { id } = currentTheme();
      if (filteredBy?.id === id && filteredBy.keys !== keys) reprojectMergedScroller();
      filteredBy = { id, keys };
    });
    effect(() => { themeQuery$.get(); if (isOpen()) render(); });
    effect(() => {
      configSummary$.get();   // scores change with the wordlists
      winners = new Map();
      if (isOpen()) lookUpEntries();
    });

    if (!isDrawer() && lsLoad('sidebarOpen') === '1' && currentTheme().starring) setOpen(true);
  }

  return { mount, toggle, likeTarget };
})();
