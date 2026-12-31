'use strict';

// ─── Tag popup ────────────────────────────────────────────────────────────────
// A row's tag box, over its Tag cell. On a phone it's a sheet at the bottom instead, with
// the votes and the clue too.

import { esc, pluralize } from '../core/util.js';
import { themeRowKey, themeRowLabel } from '../engine/theme-rows.js';
import { rowOf, tagCounts, tagRows, setClue } from '../data/themes.js';
import { announce } from './announce.js';
import { isMobile } from '../core/platform.js';
import { closeOnClickOutside, followKeyboard, visibleRect } from './components.js';
import { buildTipAttrs } from './control-tip.js';
import { moveFocus } from './focus.js';
import { buildVotesHTML, offerUndo, pickLevel } from './rating.js';

// Matches the sheet's rules in app.css.
export const usesSheet = () => matchMedia('(max-width: 639px), (hover: none) and (max-height: 499px)').matches;

export const TagPopup = (() => {
  let el, scrim, votes, tagBox, tagInput, tagList, clueInput, shownTags;
  let choices = [], active = -1;
  let browsing = false;   // the arrow keys are on the choices, not in the text
  let above = false;
  let rows = null, anchor = null, stopFollowing = null, returnTo = null;

  const isOpen = () => !!rows;
  const isFor = row => isOpen() && rows.length === 1 && themeRowKey(rows[0]) === themeRowKey(row);

  function refresh() {
    if (!isOpen()) return;
    const single = rows.length === 1;
    const kept = single ? rowOf(rows[0]) : null;
    el.classList.toggle('tags-only', !single);
    el.classList.toggle('just-tags', !usesSheet());
    scrim.hidden = !usesSheet();
    votes.innerHTML = single ? buildVotesHTML(rows) : '';
    el.querySelector('.tag-popup-title').textContent = single ? themeRowLabel(rows[0]) : pluralize(rows.length, 'result', 'results');
    if (document.activeElement !== clueInput) clueInput.value = kept?.clue ?? '';
    renderTags();
  }

  // On several rows, a tag counts as on once they all have it.
  function tagsOn() {
    const each = rows.slice(0, 2000).map(row => rowOf(row)?.tags ?? []);
    return each[0].filter(tag => each.every(tags => tags.includes(tag)));
  }

  function renderTags() {
    const on = tagsOn(), key = JSON.stringify([rows.map(themeRowKey), on, [...tagCounts()]]);
    if (key === shownTags) return;
    shownTags = key;
    tagBox.querySelector('.tag-popup-on').innerHTML = on.map(name =>
      `<span class="tag"><span class="tag-popup-name">${esc(name)}</span><button type="button" data-tag="${esc(name)}" aria-label="Remove ${esc(name)}"${buildTipAttrs('Remove')}>✕</button></span>`).join('');
    tagInput.placeholder = on.length ? '' : 'Tag';
    // Not in the label, where Safari takes a tag like "middle" or "name" to mean a contact's.
    tagInput.setAttribute('aria-description', on.length ? `Now ${on.join(', ')}` : '');
    tagBox.scrollTop = tagBox.scrollHeight;
    renderChoices();
  }

  function findChoices() {
    const on = tagsOn(), typed = tagInput.value.trim(), find = typed.toLowerCase(), all = [...tagCounts()];
    const rank = name => name.toLowerCase() === find ? 0 : name.toLowerCase().startsWith(find) ? 1 : 2;
    const found = all.filter(([name]) => !on.includes(name) && name.toLowerCase().includes(find))
      .sort(([a, n], [b, m]) => rank(a) - rank(b) || m - n || a.localeCompare(b)).map(([name]) => ({ name }));
    const isNew = typed && !typed.includes(',') && !all.some(([name]) => name.toLowerCase() === find);
    return isNew ? [...found, { name: typed, isNew }] : found;
  }

  function renderChoices() {
    choices = findChoices();
    tagList.innerHTML = choices.map(({ name, isNew }, i) => {
      const drawn = `<span class="tag"><span class="tag-popup-name">${esc(name)}</span></span>`;
      return `<li role="option" id="tag-choice-${i}" data-i="${i}" aria-selected="false">${isNew ? 'Create ' : ''}${drawn}</li>`;
    }).join('');
    tagList.hidden = !choices.length;
    tagInput.setAttribute('aria-expanded', String(!!choices.length));
    browsing = false;
    setActive(tagInput.value.trim() ? 0 : -1);
    place();
  }

  function setActive(i) {
    active = choices[i] ? i : -1;
    for (const li of tagList.children) li.setAttribute('aria-selected', String(Number(li.dataset.i) === active));
    if (active < 0) { tagInput.removeAttribute('aria-activedescendant'); return; }
    tagInput.setAttribute('aria-activedescendant', `tag-choice-${active}`);
    tagList.children[active].scrollIntoView({ block: 'nearest' });
  }

  function moveLine(by) {
    const boxes = Array.from(tagList.children, li => li.getBoundingClientRect());
    if (active < 0 || !browsing && by < 0) { if (by > 0 && choices.length) { browsing = true; setActive(0); } return; }
    const from = boxes[active], x = from.left + from.width / 2;
    const beyond = boxes.map((box, i) => ({ i, y: box.top, off: Math.max(box.left - x, x - box.right, 0) })).filter(({ y }) => (y - from.top) * by > 2);
    if (!beyond.length) {
      if (by < 0) { browsing = false; setActive(tagInput.value.trim() ? 0 : -1); }
      return;
    }
    const line = by > 0 ? Math.min(...beyond.map(b => b.y)) : Math.max(...beyond.map(b => b.y));
    browsing = true;
    setActive(beyond.filter(b => Math.abs(b.y - line) < 2).sort((a, b) => a.off - b.off)[0].i);
  }

  function choose({ name }) {
    tagInput.value = '';
    renderChoices();
    tag(name);
  }

  async function tag(name, on = true) {
    announce('rating', on ? `Tagged ${name}` : `Removed ${name}`);
    const several = rows.length > 1 && pluralize(rows.length, 'result', 'results');
    const undo = await tagRows(rows, name, on);
    if (several && undo) offerUndo(on ? `Tagged ${several} <b>${esc(name)}</b>` : `Took <b>${esc(name)}</b> off ${several}`, undo);
  }

  function addTyped() {
    const typed = tagInput.value.split(',').map(t => t.trim()).filter(Boolean);
    tagInput.value = '';
    if (isOpen()) for (const name of typed) tag(name);
  }

  function onTagKeydown(e) {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const typed = tagInput.value.trim(), choice = choices[active];
    switch (e.key) {
      case 'ArrowDown': case 'ArrowUp':
        e.preventDefault();
        moveLine(e.key === 'ArrowDown' ? 1 : -1);
        break;
      case 'ArrowLeft': case 'ArrowRight':
        if (!browsing) return;
        e.preventDefault();
        setActive(Math.max(0, Math.min(choices.length - 1, active + (e.key === 'ArrowRight' ? 1 : -1))));
        break;
      case 'Tab':
        if (e.shiftKey || !choice) return;
        e.preventDefault();
        choose(choice);
        break;
      case 'Enter':
        e.preventDefault();
        if (choice) choose(choice);
        else if (typed) { addTyped(); renderChoices(); }
        else close();
        break;
      case 'Backspace':
        if (!tagInput.value && !e.repeat && tagsOn().length) tag(tagsOn().at(-1), false);
    }
  }

  function saveClue() {
    if (rows?.length === 1 && (rowOf(rows[0])?.clue ?? '') !== clueInput.value.trim()) setClue(rows[0], clueInput.value.trim());
  }

  function place() {
    if (!isOpen()) return;
    document.documentElement.style.setProperty('--sheet-h', `${el.offsetHeight}px`);
    el.style.setProperty('--sheet-top', `${visibleRect().top}px`);
    if (usesSheet()) { el.style.left = el.style.top = ''; return; }
    if (!anchor?.isConnected) return;
    const rowEl = anchor.closest('.entry-row, .tuple-row');
    const row = (rowEl ?? anchor).getBoundingClientRect();
    if (row.bottom < 0 || row.top > innerHeight) { if (!el.contains(document.activeElement)) close(); return; }
    const last = rowEl?.querySelector('.rate') ?? rowEl ?? anchor;
    const { width, height } = el.getBoundingClientRect();
    if (anchor.matches('.tags-cell')) {
      const at = anchor.getBoundingClientRect();
      el.style.left = `${Math.min(at.left - 5, document.documentElement.clientWidth - width - 8)}px`;
      el.style.top = `${above ? at.bottom + 1 - height : at.top - 3}px`;
      return;
    }
    const fit = (at, size, room) => Math.max(8, Math.min(at, room - size - 8));
    const bar = anchor.closest('.selection-bar')?.getBoundingClientRect();
    if (bar) {
      el.style.left = `${fit(row.left, width, document.documentElement.clientWidth)}px`;
      el.style.top = `${bar.top - height - 6 >= 8 ? bar.top - height - 6 : bar.bottom + 6}px`;
      return;
    }
    el.style.left = `${fit(last.getBoundingClientRect().right + 20, width, document.documentElement.clientWidth)}px`;
    el.style.top = `${fit(row.top - 8, height, innerHeight)}px`;
  }

  // Which way it opens is settled once: the choices get shorter while typing, and it would
  // flip over in the middle of a word.
  function pickSide() {
    const at = anchor.getBoundingClientRect(), { height } = el.getBoundingClientRect();
    const bottom = document.getElementById('theme-bar').getBoundingClientRect().top - 8;
    above = !usesSheet() && anchor.matches('.tags-cell') && at.top + height > bottom && at.bottom - height > 8;
    el.classList.toggle('above', above);
  }

  function open(forRows, from, { toClue = false } = {}) {
    if (isOpen()) { saveClue(); addTyped(); }
    const same = forRows.length === 1 && isFor(forRows[0]);
    rows = forRows;
    anchor = from;
    if (!same) { tagInput.blur(); clueInput.blur(); }
    el.hidden = false;
    document.documentElement.classList.add('tag-popup-open');
    refresh();
    renderChoices();
    pickSide();
    place();
    stopFollowing ??= followKeyboard(el, place);
    returnTo = document.activeElement;
    // A phone's keyboard would cover half the screen before anyone asked to type.
    (usesSheet() && isMobile() ? el : toClue ? clueInput : tagInput).focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    saveClue();
    addTyped();
    stopFollowing?.();
    stopFollowing = null;
    const hadFocus = el.contains(document.activeElement);
    rows = anchor = null;
    el.hidden = scrim.hidden = true;
    document.documentElement.classList.remove('tag-popup-open');
    if (hadFocus && returnTo?.isConnected) moveFocus(returnTo);
    returnTo = null;
  }

  function mount() {
    el = document.createElement('div');
    el.id = 'tag-popup';
    el.hidden = true;
    el.tabIndex = -1;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'About this entry');
    el.innerHTML = `
      <div class="tag-popup-head">
        <span class="tag-popup-title"></span>
        <button type="button" class="dialog-close-btn" aria-label="Close"${buildTipAttrs('Close')}>✕</button>
      </div>
      <div class="votes" role="group" aria-label="Rating"></div>
      <div class="tag-popup-box"><span class="tag-popup-on"></span><input type="text" class="tag-popup-input" aria-label="Tag" role="combobox" aria-autocomplete="list" aria-controls="tag-choices" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"></div>
      <ul id="tag-choices" role="listbox" aria-label="Tags in this theme"></ul>
      <input type="text" class="tag-popup-clue" aria-label="Clue" placeholder="Clue" autocomplete="off" enterkeyhint="done">`;
    scrim = document.createElement('div');
    scrim.className = 'sheet-scrim';
    scrim.hidden = true;
    document.body.append(scrim, el);
    scrim.addEventListener('click', close);
    votes = el.querySelector('.votes');
    votes.addEventListener('click', e => {
      const btn = e.target.closest('button'), picked = rows;
      if (!btn) return;
      close();
      pickLevel(picked, Number(btn.dataset.level));
    });
    tagBox = el.querySelector('.tag-popup-box');
    tagInput = el.querySelector('.tag-popup-input');
    clueInput = el.querySelector('.tag-popup-clue');
    tagList = el.querySelector('#tag-choices');

    tagInput.addEventListener('keydown', onTagKeydown);
    tagInput.addEventListener('input', () => {
      if (tagInput.value.includes(',')) addTyped();
      renderChoices();
    });
    // Switching to another window blurs it too, with a tag maybe half typed.
    tagInput.addEventListener('blur', () => { if (document.activeElement !== tagInput) addTyped(); });
    tagList.addEventListener('mousedown', e => e.preventDefault());
    tagList.addEventListener('click', e => {
      const li = e.target.closest('li');
      if (li) choose(choices[li.dataset.i]);
    });

    tagBox.addEventListener('mousedown', e => { if (e.target !== tagInput) e.preventDefault(); });
    tagBox.addEventListener('click', e => {
      const remove = e.target.closest('button');
      if (remove) tag(remove.dataset.tag, false);
      if (remove && (usesSheet() || document.activeElement !== remove)) return;
      tagInput.focus();
    });

    // Or the keyboard goes first, and the button moves before the click lands.
    el.querySelector('.dialog-close-btn').addEventListener('mousedown', e => e.preventDefault());
    el.querySelector('.dialog-close-btn').addEventListener('click', close);
    clueInput.addEventListener('change', saveClue);
    el.addEventListener('keydown', e => {
      if (e.target === clueInput && e.key === 'Enter') { e.preventDefault(); close(); }
      e.stopPropagation();
    });
    document.addEventListener('keydown', e => {
      if (isOpen() && e.key === 'Escape' && !document.querySelector('.choice-menu:popover-open')) { e.preventDefault(); e.stopPropagation(); tagInput.value = ''; close(); }
    }, true);
    closeOnClickOutside('#tag-popup, .sheet-scrim', isOpen, close);
  }

  return { mount, open, close, refresh, isOpen };
})();
