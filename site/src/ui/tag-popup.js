'use strict';

// ─── Tag popup ────────────────────────────────────────────────────────────────
// A row's tag box, over its Tag cell. Where there's no room for the Tag and Clue columns
// it docks at the bottom, with the clue too.

import { esc, pluralize } from '../core/util.js';
import { themeRowKey, themeRowLabel } from '../engine/theme-rows.js';
import { rowOf, tagCounts, tagRows, setClue } from '../data/themes.js';
import { announce } from './announce.js';
import { keyboardHeight, onViewportMove } from './components.js';
import { moveFocus } from './focus.js';
import { SuggestField, placeSuggestions } from './query-editor.js';
import { offerUndo } from './rating.js';

const isDocked = () => matchMedia('(max-width: 759px)').matches;

export const TagPopup = (() => {
  let el, tagBox, tagInput, tagField, clueInput, shownTags;
  let rows = null, anchor = null, stopFollowing = null, returnTo = null;

  const isOpen = () => !!rows;
  const isFor = row => isOpen() && rows.length === 1 && themeRowKey(rows[0]) === themeRowKey(row);

  function refresh() {
    if (!isOpen()) return;
    const single = rows.length === 1;
    const kept = single ? rowOf(rows[0]) : null;
    el.classList.toggle('tags-only', !single);
    el.classList.toggle('just-tags', !isDocked());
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
      `<span class="tag"><span class="tag-popup-name">${esc(name)}</span><button type="button" data-tag="${esc(name)}" aria-label="Remove ${esc(name)}" title="Remove">✕</button></span>`).join('');
    tagInput.placeholder = on.length ? '' : 'Tag';
    tagInput.setAttribute('aria-label', on.length ? `Tag, now ${on.join(', ')}` : 'Tag');
    tagBox.scrollTop = tagBox.scrollHeight;
    place();
    if (!tagField.dismissed) tagField.reopen();
  }

  function suggestTags(text) {
    const on = tagsOn(), typed = text.trim().toLowerCase();
    const rank = name => name.toLowerCase() === typed ? 0 : name.toLowerCase().startsWith(typed) ? 1 : 2;
    const items = [...tagCounts()]
      .filter(([name]) => !on.includes(name) && name.toLowerCase().includes(typed))
      .sort(([a, n], [b, m]) => rank(a) - rank(b) || m - n)
      .map(([name, count]) => ({ kind: 'tag', label: name, match: typed, count }));
    return { groups: [{ items }] };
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

  class TagField extends SuggestField {
    hoverPicks = false;
    minListWidth = 0;
    listLabel = 'Tags in this theme';

    accept(item) {
      if (!item) return;
      tagInput.value = '';
      tag(item.label);
      this.reopen();
    }

    onKeydown(e) {
      if (e.isComposing) return;
      const typed = tagInput.value.trim();
      if (e.key === 'Tab' && !e.shiftKey && this.isListOpen && (typed || this.picked)) {
        e.preventDefault();
        this.accept(this.topItem);
      } else if (e.key === 'Enter' && !(this.isListOpen && this.picked)) {
        e.preventDefault();
        if (typed) { addTyped(); this.reopen(); } else close();
      } else if (e.key === 'Backspace' && !tagInput.value && !e.repeat && tagsOn().length) tag(tagsOn().at(-1), false);
      else if (e.key !== 'Tab') super.onKeydown(e);
    }

    changed() { if (tagInput.value.includes(',')) addTyped(); }

    // Switching to another window blurs the box too, with a tag maybe half typed.
    blurred() { if (document.activeElement !== tagInput) addTyped(); }
  }

  function saveClue() {
    if (rows?.length === 1 && (rowOf(rows[0])?.clue ?? '') !== clueInput.value.trim()) setClue(rows[0], clueInput.value.trim());
  }

  function place() {
    if (!isOpen()) return;
    el.style.setProperty('--keyboard', `${keyboardHeight()}px`);
    if (isDocked()) { el.style.left = el.style.top = ''; placeSuggestions(); return; }
    if (!anchor?.isConnected) return;
    const rowEl = anchor.closest('.entry-row, .tuple-row');
    const row = (rowEl ?? anchor).getBoundingClientRect();
    if (row.bottom < 0 || row.top > innerHeight) { if (!el.contains(document.activeElement)) close(); return; }
    const last = rowEl?.querySelector('.rate') ?? rowEl ?? anchor;
    const { width, height } = el.getBoundingClientRect();
    if (anchor.matches('.tags-cell')) {
      const at = anchor.getBoundingClientRect();
      el.style.left = `${at.left - 5}px`;
      el.style.top = `${at.top - 3}px`;
      placeSuggestions();
      return;
    }
    const fit = (at, size, room) => Math.max(8, Math.min(at, room - size - 8));
    el.style.left = `${fit(last.getBoundingClientRect().right + 20, width, document.documentElement.clientWidth)}px`;
    el.style.top = `${anchor.closest('.selection-bar') ? row.top - height - 8 : fit(row.top - 8, height, innerHeight)}px`;
    placeSuggestions();
  }

  function open(forRows, from) {
    if (isOpen()) { saveClue(); addTyped(); }
    const same = forRows.length === 1 && isFor(forRows[0]);
    rows = forRows;
    anchor = from;
    if (!same) { tagInput.blur(); clueInput.blur(); }
    el.hidden = false;
    document.documentElement.classList.add('tag-popup-open');
    refresh();
    place();
    stopFollowing ??= onViewportMove(el, place);
    returnTo = document.activeElement;
    tagInput.focus();
  }

  function close() {
    if (!isOpen()) return;
    saveClue();
    addTyped();
    tagField.dismiss();
    stopFollowing?.();
    stopFollowing = null;
    const hadFocus = el.contains(document.activeElement);
    rows = anchor = null;
    el.hidden = true;
    document.documentElement.classList.remove('tag-popup-open');
    if (hadFocus && returnTo?.isConnected) moveFocus(returnTo);
    returnTo = null;
  }

  function mount() {
    el = document.createElement('div');
    el.id = 'tag-popup';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'About this entry');
    el.innerHTML = `
      <div class="tag-popup-head">
        <span class="tag-popup-title"></span>
        <button type="button" class="dialog-close-btn" aria-label="Close" title="Close">✕</button>
      </div>
      <div class="tag-popup-box"><span class="tag-popup-on"></span><input type="text" class="tag-popup-input" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"></div>
      <input type="text" class="tag-popup-clue" aria-label="Clue" placeholder="Clue" autocomplete="off" enterkeyhint="done">`;
    document.body.append(el);
    tagBox = el.querySelector('.tag-popup-box');
    tagInput = el.querySelector('.tag-popup-input');
    clueInput = el.querySelector('.tag-popup-clue');
    tagField = new TagField(tagInput, { suggest: suggestTags });
    tagField.anchor = tagBox;

    tagBox.addEventListener('mousedown', e => { if (e.target !== tagInput) e.preventDefault(); });
    tagBox.addEventListener('click', e => {
      const remove = e.target.closest('button');
      if (remove) tag(remove.dataset.tag, false);
      if (remove && document.activeElement !== remove) return;
      tagInput.focus();
      tagField.reopen();
    });

    el.querySelector('.dialog-close-btn').addEventListener('click', close);
    clueInput.addEventListener('change', saveClue);
    el.addEventListener('keydown', e => {
      if (e.target === clueInput && e.key === 'Enter') { e.preventDefault(); close(); }
      e.stopPropagation();
    });
    document.addEventListener('keydown', e => {
      if (isOpen() && e.key === 'Escape' && !tagField.isListOpen && !document.querySelector('.choice-menu:popover-open')) { e.preventDefault(); e.stopPropagation(); tagInput.value = ''; close(); }
    }, true);
    document.addEventListener('pointerdown', e => {
      if (isOpen() && !e.target.closest?.('#tag-popup, .rate, #notify-stack')) close();
    }, true);
  }

  return { mount, open, close, refresh };
})();
