'use strict';

// ─── Rate popup ───────────────────────────────────────────────────────────────
// What you can say about a result you've just liked: how much, its tags, a clue, and other
// lists it belongs in. It never takes focus, and goes away by itself if it's left alone.
// Opened for several rows at once, it only has the tags.

import { themeOptions$ } from './theme-options.js';
import { esc, pluralize } from '../core/util.js';
import { themeRowKey, themeRowLabel } from '../engine/theme-rows.js';
import {
  rowOf, starsOf, isHidden, tagCounts, tagRows, setClue, currentTheme, allThemes, addToTheme, addToNewTheme, nextThemeName,
} from '../data/themes.js';
import { onViewportMove, toggleChoiceMenu, buildMenuCaretHTML } from './components.js';
import { moveFocus } from './focus.js';
import { buildFaceHTML, offerUndo, rateRows } from './rating.js';
import { showToast } from './toasts.js';

const LINGER_MS = 8000;
const MAX_SUGGESTIONS = 8;
const isDocked = () => matchMedia('(max-width: 759px)').matches;

export const RatePopup = (() => {
  let el, tagInput, clueInput;
  let rows = null, anchor = null, timer = 0, stopFollowing = null, returnTo = null;

  const isOpen = () => !!rows;
  const isFor = row => isOpen() && rows.length === 1 && themeRowKey(rows[0]) === themeRowKey(row);

  function refresh() {
    if (!isOpen()) return;
    const single = rows.length === 1;
    const kept = single ? rowOf(rows[0]) : null;
    el.classList.toggle('tags-only', !single);
    el.querySelector('.rate-title').textContent = single ? themeRowLabel(rows[0]) : pluralize(rows.length, 'result', 'results');
    el.querySelector('.rate-now').innerHTML = buildFaceHTML(kept?.stars ?? 0);
    if (document.activeElement !== clueInput) clueInput.value = kept?.clue ?? '';
    renderTags();
  }

  // On several rows, a tag counts as on once they all have it.
  function tagsOn() {
    const each = rows.slice(0, 2000).map(row => rowOf(row)?.tags ?? []);
    return each[0].filter(tag => each.every(tags => tags.includes(tag)));
  }

  function renderTags() {
    const on = tagsOn();
    el.querySelector('.rate-tags-on').innerHTML = on.map(tag =>
      `<button type="button" class="tag on" data-tag="${esc(tag)}" title="Remove this tag">${esc(tag)} <span aria-hidden="true">✕</span></button>`).join('');
    const typed = tagInput.value.trim().toLowerCase();
    el.querySelector('.rate-tags-more').innerHTML = [...tagCounts()]
      .filter(([tag]) => !on.includes(tag) && tag.toLowerCase().includes(typed))
      .sort((a, b) => b[1] - a[1]).slice(0, MAX_SUGGESTIONS)
      .map(([tag, n]) => `<button type="button" class="tag" data-tag="${esc(tag)}" title="Add this tag">${esc(tag)} <small>${n}</small></button>`).join('');
  }

  async function tag(name, on = true) {
    const several = rows.length > 1 && pluralize(rows.length, 'result', 'results');
    const undo = await tagRows(rows, name, on);
    if (several && undo) offerUndo(on ? `Tagged ${several} <b>${esc(name)}</b>` : `Took <b>${esc(name)}</b> off ${several}`, undo);
  }

  function addTyped() {
    const typed = tagInput.value.split(',').map(t => t.trim()).filter(Boolean);
    tagInput.value = '';
    for (const name of typed) tag(name);
    renderTags();
  }

  async function lower() {
    const [row] = rows;
    await rateRows(rows, -1);
    if (isFor(row) && isHidden(starsOf(row))) close();
  }

  function saveClue() {
    if (rows?.length === 1 && (rowOf(rows[0])?.clue ?? '') !== clueInput.value.trim()) setClue(rows[0], clueInput.value.trim());
  }

  function addTo(trigger) {
    const others = allThemes().filter(t => t.id !== currentTheme().id);
    toggleChoiceMenu(trigger, {
      flip: true,
      choices: [...others.map(t => ({ value: t.id, label: t.name })), { value: '', label: '＋ New theme' }],
      onPick: async id => {
        if (!id) { showNewList(true); return; }
        const row = rows[0], theme = others.find(t => t.id === id);
        const added = await addToTheme(id, row);
        showToast(`${esc(themeRowLabel(row))} ${added ? 'added to' : 'is already in'} ${esc(theme.name)}`);
      },
    });
  }

  function showNewList(on) {
    const form = el.querySelector('.rate-new-list');
    form.hidden = !on;
    if (on) { form.elements[0].value = ''; form.elements[0].placeholder = nextThemeName(); form.elements[0].focus(); }
    place();
  }

  function createList(e) {
    e.preventDefault();
    const name = e.target.elements[0].value.trim() || nextThemeName();
    addToNewTheme(name, rows[0]);
    showNewList(false);
    showToast(`${esc(themeRowLabel(rows[0]))} added to ${esc(name)}`);
  }

  // Beside the entry, clear of the next rows' buttons. On a phone the CSS docks it.
  function place() {
    if (!isOpen()) return;
    if (isDocked()) { el.style.left = el.style.top = ''; return; }
    if (!anchor?.isConnected) return;
    const rowEl = anchor.closest('.entry-row');
    const row = (rowEl ?? anchor).getBoundingClientRect();
    if (row.bottom < 0 || row.top > innerHeight) { if (!el.contains(document.activeElement)) close(); return; }
    const last = rowEl?.querySelector(themeOptions$.peek().themeCols === 'split' ? '.atom-score' : '.rate') ?? rowEl ?? anchor;
    const { width, height } = el.getBoundingClientRect();
    const fit = (at, size, room) => Math.max(8, Math.min(at, room - size - 8));
    el.style.left = `${fit(last.getBoundingClientRect().right + 20, width, document.documentElement.clientWidth)}px`;
    el.style.top = `${anchor.closest('.selection-bar') ? row.top - height - 8 : fit(row.top - 8, height, innerHeight)}px`;
  }

  function linger() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (el.matches(':hover') || el.contains(document.activeElement) || document.querySelector('.choice-menu:popover-open')) linger();
      else close();
    }, LINGER_MS);
  }

  function open(forRows, from, { focus = null } = {}) {
    if (isOpen()) saveClue();
    const same = forRows.length === 1 && isFor(forRows[0]);
    rows = forRows;
    anchor = from;
    if (!same) { tagInput.value = ''; el.querySelector('.rate-new-list').hidden = true; clueInput.blur(); }
    el.hidden = false;
    document.documentElement.classList.add('rate-popup-open');
    refresh();
    place();
    linger();
    stopFollowing ??= onViewportMove(el, place);
    if (focus) { returnTo = document.activeElement; (focus === 'clue' ? clueInput : tagInput).focus(); }
  }

  function close() {
    if (!isOpen()) return;
    saveClue();
    clearTimeout(timer);
    stopFollowing?.();
    stopFollowing = null;
    const hadFocus = el.contains(document.activeElement);
    rows = anchor = null;
    el.hidden = true;
    document.documentElement.classList.remove('rate-popup-open');
    if (hadFocus && returnTo?.isConnected) moveFocus(returnTo);
    returnTo = null;
  }

  function mount() {
    el = document.createElement('div');
    el.id = 'rate-popup';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'About this entry');
    el.innerHTML = `
      <div class="rate-head">
        <span class="rate-title"></span>
        <span class="rate-stepper">
          <button type="button" class="rate-less" aria-label="Rate lower" title="Lower">−</button><span class="rate-now"></span><button type="button" class="rate-more" aria-label="Rate higher" title="Higher">+</button>
        </span>
        <button type="button" class="rate-close" aria-label="Close" title="Close">✕</button>
      </div>
      <div class="rate-tags"><span class="rate-tags-on"></span><input type="text" class="rate-tag-input" aria-label="Add a tag" placeholder="Add a tag" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"></div>
      <div class="rate-tags-more"></div>
      <div class="rate-foot">
        <input type="text" class="rate-clue" aria-label="Clue" placeholder="Clue" autocomplete="off" enterkeyhint="done">
        <button type="button" class="rate-add-to" aria-haspopup="menu" aria-expanded="false">Add to theme ${buildMenuCaretHTML()}</button>
      </div>
      <form class="rate-new-list" hidden><input type="text" aria-label="New theme’s title" autocomplete="off"><button type="submit">Add</button></form>`;
    document.body.append(el);
    tagInput = el.querySelector('.rate-tag-input');
    clueInput = el.querySelector('.rate-clue');

    el.addEventListener('click', e => {
      const chip = e.target.closest('.tag');
      if (chip) { tag(chip.dataset.tag, !chip.classList.contains('on')); tagInput.value = ''; }
      else if (e.target.closest('.rate-more')) rateRows(rows, 1);
      else if (e.target.closest('.rate-less')) lower();
      else if (e.target.closest('.rate-add-to')) addTo(e.target.closest('.rate-add-to'));
      else if (e.target.closest('.rate-close')) close();
      linger();
    });
    tagInput.addEventListener('input', renderTags);
    clueInput.addEventListener('change', saveClue);
    el.querySelector('.rate-new-list').addEventListener('submit', createList);
    el.addEventListener('keydown', e => {
      if (e.target === tagInput && (e.key === 'Enter' || e.key === ',')) {
        e.preventDefault();
        if (tagInput.value.trim()) addTyped(); else close();
      } else if (e.target === tagInput && e.key === 'Backspace' && !tagInput.value && tagsOn().length) tag(tagsOn().at(-1), false);
      else if (e.target === clueInput && e.key === 'Enter') { e.preventDefault(); close(); }
      e.stopPropagation();
      if (e.key === 'Escape') close();
    });
    document.addEventListener('keydown', e => {
      if (isOpen() && e.key === 'Escape' && !document.querySelector('.choice-menu:popover-open')) { e.preventDefault(); e.stopPropagation(); close(); }
    }, true);
    document.addEventListener('pointerdown', e => {
      if (isOpen() && !e.target.closest?.('#rate-popup, .choice-menu, .rate, #notify-stack')) close();
    }, true);
  }

  return { mount, open, close, refresh, isFor, isOpen };
})();
