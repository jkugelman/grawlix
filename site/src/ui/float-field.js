'use strict';

// ─── Floating field ───────────────────────────────────────────────────────────
// Typing right in a theme's cell or column heading. It floats over the place, since drawing
// the results again would replace anything inside one.

import { esc } from '../core/util.js';
import { onViewportMove } from './components.js';
import { measureTextWidth } from './entry-row.js';
import { moveFocus } from './focus.js';

const MOST_SUGGESTED = 8, LEAST_W = 150;

export const FloatField = (() => {
  let box, input, list, returnTo = null, stopFollowing = null;
  let job = null;   // what open() was given
  let choices = [], active = -1, typed = false;

  const isOpen = () => !!job;

  function place() {
    const el = job.anchor();
    if (!el?.isConnected) { close(); return; }
    const at = el.getBoundingClientRect(), stack = el.closest('.sticky-stack');
    const top = stack ? 0 : document.querySelector('.sticky-stack').getBoundingClientRect().bottom;
    if (at.top < top - 2 || at.top > innerHeight) { close(); return; }
    const width = Math.max(at.width + 7, LEAST_W, measureTextWidth(input.value, 'theme-cell') + 24);
    const room = document.documentElement.clientWidth - 8;
    const left = Math.max(8, Math.min(at.left - 7, room - Math.min(width, room)));
    Object.assign(box.style, { left: `${left}px`, top: `${at.top}px`, width: `${Math.min(width, room - left)}px` });
    input.style.height = `${at.height}px`;
  }

  function suggest() {
    const find = input.value.trim().toLowerCase();
    const rank = name => (name.toLowerCase().startsWith(find) ? 0 : 1);
    choices = !find || !typed ? [] : [...(job.suggestions?.() ?? [])]
      .filter(([name]) => name.toLowerCase().includes(find) && name !== input.value.trim())
      .sort(([a, n], [b, m]) => rank(a) - rank(b) || m - n || a.localeCompare(b)).slice(0, MOST_SUGGESTED);
    list.innerHTML = choices.map(([name, count], i) => `<li role="option" id="float-choice-${i}" data-i="${i}" aria-selected="false"><span>${esc(name)}</span><small>${count}</small></li>`).join('');
    list.hidden = !choices.length;
    input.setAttribute('aria-expanded', String(!!choices.length));
    setActive(-1);
  }

  function setActive(i) {
    active = i;
    for (const li of list.children) li.setAttribute('aria-selected', String(Number(li.dataset.i) === i));
    if (i < 0) input.removeAttribute('aria-activedescendant');
    else input.setAttribute('aria-activedescendant', `float-choice-${i}`);
  }

  // `anchor` finds the element to cover, which may have been drawn again since. `save` gets
  // what's typed, and only if something was.
  function open(what) {
    close();
    job = what;
    typed = false;
    returnTo = document.activeElement;
    input.value = what.value;
    input.placeholder = what.placeholder ?? '';
    input.setAttribute('aria-label', what.label);
    box.hidden = false;
    suggest();
    stopFollowing = onViewportMove(box, place);
    place();
    input.focus({ preventScroll: true });
    input.select();
  }

  function close({ save = true, refocus = false } = {}) {
    if (!job) return;
    const was = job, value = input.value.trim();
    job = null;
    stopFollowing();
    box.hidden = true;
    if (refocus) moveFocus(returnTo);
    was.onClose?.();
    if (save && typed) was.save(value);
  }

  function pick(i) {
    input.value = choices[i][0];
    typed = true;
    close({ refocus: true });
  }

  function onKeydown(e) {
    e.stopPropagation();
    if (e.isComposing) return;
    const next = job.next;
    if (e.key === 'Enter') { if (active >= 0) pick(active); else close({ refocus: true }); }
    else if (e.key === 'Escape') close({ save: false, refocus: true });
    else if (e.key === 'Tab' && next) { if (active >= 0) { input.value = choices[active][0]; typed = true; } close({ refocus: true }); next(e.shiftKey ? -1 : 1); }
    else if (e.key === 'ArrowDown' && choices.length) setActive((active + 1) % choices.length);
    else if (e.key === 'ArrowUp' && choices.length) setActive(active < 0 ? choices.length - 1 : active - 1);
    else return;
    e.preventDefault();
  }

  function mount() {
    box = document.createElement('div');
    box.id = 'float-field';
    box.hidden = true;
    box.innerHTML = `<input type="text" role="combobox" aria-autocomplete="list" aria-controls="float-choices" aria-expanded="false" autocomplete="off" autocapitalize="off">
      <ul id="float-choices" role="listbox" aria-label="Already used" hidden></ul>`;
    document.body.append(box);
    input = box.querySelector('input');
    list = box.querySelector('ul');
    input.addEventListener('input', () => { typed = true; suggest(); place(); job?.onType?.(input.value.trim()); });
    input.addEventListener('blur', () => { if (document.activeElement !== input) close(); });
    input.addEventListener('keydown', onKeydown);
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => { const li = e.target.closest('li'); if (li) pick(Number(li.dataset.i)); });
  }

  return { mount, open, close, isOpen };
})();
