'use strict';

// ─── Row sheet ────────────────────────────────────────────────────────────────
// On a phone, a result's rating and everything in its columns, in a sheet at the bottom.

import { esc } from '../core/util.js';
import { cellsOf, themeRowKey, themeRowLabel } from '../engine/theme-rows.js';
import { rowOf, setCells, themeColumns } from '../data/themes.js';
import { isMobile } from '../core/platform.js';
import { closeOnClickOutside, followKeyboard, visibleRect } from './components.js';
import { buildTipAttrs } from './control-tip.js';
import { moveFocus } from './focus.js';
import { buildVotesHTML, pickLevel } from './rating.js';

// Matches the sheet's rules in app.css.
export const usesSheet = () => matchMedia('(max-width: 639px), (hover: none) and (max-height: 499px)').matches;

export const RowSheet = (() => {
  let el, scrim, row = null, stopFollowing = null, returnTo = null, drawn = '';

  const isOpen = () => !!row;

  function refresh() {
    if (!isOpen()) return;
    el.querySelector('.votes').innerHTML = buildVotesHTML([row]);
    el.querySelector('.row-sheet-title').textContent = themeRowLabel(row);
    const fields = el.querySelector('.row-sheet-fields'), cells = cellsOf(rowOf(row));
    const html = themeColumns().map(({ id, name }) => `<label><span>${esc(name)}</span><input type="text" data-col="${esc(id)}" autocomplete="off" enterkeyhint="done"></label>`).join('');
    if (html !== drawn) fields.innerHTML = drawn = html;
    for (const input of fields.querySelectorAll('input')) if (document.activeElement !== input) input.value = cells[input.dataset.col] ?? '';
  }

  function saveField(input) {
    const id = input?.dataset?.col, value = input?.value?.trim();
    if (row && id && (cellsOf(rowOf(row))[id] ?? '') !== value) setCells([row], id, value);
  }

  function place() {
    if (!isOpen()) return;
    document.documentElement.style.setProperty('--sheet-h', `${el.offsetHeight}px`);
    el.style.setProperty('--sheet-top', `${visibleRect().top}px`);
  }

  function open(forRow, { toField = false } = {}) {
    if (isOpen() && themeRowKey(row) !== themeRowKey(forRow)) { saveField(document.activeElement); document.activeElement?.blur(); }
    row = forRow;
    el.hidden = scrim.hidden = false;
    document.documentElement.classList.add('row-sheet-open');
    refresh();
    place();
    stopFollowing ??= followKeyboard(el, place);
    returnTo = document.activeElement;
    // A phone's keyboard would cover half the screen before anyone asked to type.
    (toField && !isMobile() ? el.querySelector('input') ?? el : el).focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    if (el.contains(document.activeElement)) saveField(document.activeElement);
    stopFollowing?.();
    stopFollowing = null;
    const hadFocus = el.contains(document.activeElement);
    row = null;
    el.hidden = scrim.hidden = true;
    document.documentElement.classList.remove('row-sheet-open');
    if (hadFocus && returnTo?.isConnected) moveFocus(returnTo);
    returnTo = null;
  }

  function mount() {
    el = document.createElement('div');
    Object.assign(el, { id: 'row-sheet', hidden: true, tabIndex: -1 });
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'About this entry');
    el.innerHTML = `
      <div class="row-sheet-head">
        <span class="row-sheet-title"></span>
        <button type="button" class="dialog-close-btn" aria-label="Close"${buildTipAttrs('Close')}>✕</button>
      </div>
      <div class="votes" role="group" aria-label="Rating"></div>
      <div class="row-sheet-fields"></div>`;
    scrim = document.createElement('div');
    scrim.className = 'sheet-scrim';
    scrim.hidden = true;
    document.body.append(scrim, el);
    scrim.addEventListener('click', close);
    el.querySelector('.votes').addEventListener('click', e => {
      const btn = e.target.closest('button'), picked = row;
      if (!btn) return;
      close();
      pickLevel([picked], Number(btn.dataset.level));
    });
    // Or the keyboard goes first, and the button moves before the click lands.
    el.querySelector('.dialog-close-btn').addEventListener('mousedown', e => e.preventDefault());
    el.querySelector('.dialog-close-btn').addEventListener('click', close);
    el.addEventListener('change', e => saveField(e.target));
    el.addEventListener('keydown', e => {
      if (e.target.matches('input') && e.key === 'Enter') { e.preventDefault(); close(); }
      e.stopPropagation();
    });
    document.addEventListener('keydown', e => {
      if (isOpen() && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    }, true);
    closeOnClickOutside('#row-sheet, .sheet-scrim', isOpen, close);
  }

  return { mount, open, close, refresh, isOpen };
})();
