'use strict';

// ─── Clue field ───────────────────────────────────────────────────────────────
// Typing a clue right in its cell. It floats over the cell, since drawing the results again
// would replace anything inside one.

import { rowOf, setClue } from '../data/themes.js';
import { themeRowLabel } from '../engine/theme-rows.js';
import { closeOnClickOutside, onViewportMove } from './components.js';
import { moveFocus } from './focus.js';

export const ClueField = (() => {
  let input, row = null, cell = null, returnTo = null, stopFollowing = null;

  const isOpen = () => !!row;

  function place() {
    const at = cell.getBoundingClientRect();
    const top = document.querySelector('.sticky-stack').getBoundingClientRect().bottom;
    if (!cell.isConnected || at.top < top - 2 || at.top > innerHeight) { close(); return; }
    Object.assign(input.style, { left: `${at.left - 7}px`, top: `${at.top}px`, width: `${at.width + 7}px`, height: `${at.height}px` });
  }

  function open(forRow, forCell) {
    close();
    row = forRow;
    cell = forCell;
    returnTo = document.activeElement;
    input.value = rowOf(row)?.clue ?? '';
    input.setAttribute('aria-label', `Clue for ${themeRowLabel(row)}`);
    input.hidden = false;
    stopFollowing = onViewportMove(input, place);
    place();
    input.focus({ preventScroll: true });
  }

  function close({ save = true, refocus = false } = {}) {
    if (!row) return;
    const was = row, clue = input.value.trim();
    row = cell = null;
    stopFollowing();
    input.hidden = true;
    if (refocus) moveFocus(returnTo);
    if (save && clue !== (rowOf(was)?.clue ?? '')) setClue(was, clue);
  }

  function mount() {
    input = document.createElement('input');
    Object.assign(input, { id: 'clue-field', type: 'text', hidden: true, autocomplete: 'off', placeholder: 'Clue' });
    document.body.append(input);
    closeOnClickOutside('#clue-field', isOpen, () => close({ refocus: true }));
    input.addEventListener('blur', () => { if (document.activeElement !== input) close(); });
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.preventDefault();
      close({ save: e.key === 'Enter', refocus: true });
    });
  }

  return { mount, open, close, isOpen };
})();
