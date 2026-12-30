'use strict';

// ─── Toasts ───────────────────────────────────────────────────────────────────

import { hoverCapable, isMac } from '../core/platform.js';
import { notifyStack } from './notify-stack.js';
import { afterTransition } from './components.js';
import { isTextField, moveFocus } from './focus.js';

let _toastContainerEl = null;
// Called from boot, ahead of any toast: a live region added along with its text goes unread.
export function mountToasts() {
  _toastContainerEl = document.createElement('div');
  _toastContainerEl.id = 'toast-container';
  _toastContainerEl.setAttribute('role', 'status');
  _toastContainerEl.setAttribute('aria-atomic', 'false');
  notifyStack().appendChild(_toastContainerEl);
}

let _focusReturn = null;
// On a Mac, Option-U in a text field starts an umlaut.
export function focusToastAction() {
  const btn = [...notifyStack().querySelectorAll('.toast.show .toast-action')].at(-1);
  if (!btn || (isMac() && isTextField(document.activeElement))) return false;
  if (btn === document.activeElement) return true;
  if (!btn.closest('.toast').contains(document.activeElement)) _focusReturn = document.activeElement;
  btn.focus({ focusVisible: true });
  return true;
}

function returnFocusFrom(el) {
  if (el.contains(document.activeElement) && _focusReturn?.isConnected) moveFocus(_focusReturn);
}

function appendAction(el, label, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-action';
  btn.title = `${label} (Alt-U)`;
  btn.textContent = label;
  btn.onclick = onClick;
  el.append(btn);
}

let _suppressed = false;
let _suppressedQueue = [];
export function setToastsSuppressed(on) {
  _suppressed = on;
  if (!on) { const q = _suppressedQueue; _suppressedQueue = []; q.forEach(fn => fn()); }
}

function _mountToast(el, duration, onExpire = null) {
  if (_suppressed) { _suppressedQueue.push(() => _mountToast(el, duration, onExpire)); return; }
  let hovered = false, focused = false;
  const arm = () => {
    clearTimeout(el._timer);
    if (!hovered && !focused) el._timer = setTimeout(() => { onExpire?.(); _dismissToast(el); }, duration);
  };
  // Without this gate, touch's sticky mouseenter (no mouseleave) pins the toast open forever.
  if (hoverCapable().matches) {
    el.addEventListener('mouseenter', () => { hovered = true; clearTimeout(el._timer); });
    el.addEventListener('mouseleave', () => { hovered = false; if (el.classList.contains('show')) arm(); });
  }
  el.addEventListener('focusin', () => { focused = true; clearTimeout(el._timer); });
  el.addEventListener('focusout', () => { focused = false; if (el.classList.contains('show')) arm(); });
  el.addEventListener('click', () => { if (el.classList.contains('show')) arm(); });
  _toastContainerEl.appendChild(el);
  el.offsetWidth; // force reflow so opacity transition fires
  el.classList.add('show');
  arm();
}
export function showToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = msg;
  _mountToast(el, 5000);
  return () => _dismissToast(el);
}
// onExpire fires only on a timer/non-action dismissal, never when the action is
// taken — so "Details" hands the diff to the dialog without also freeing it (a
// double-free that would yank the diff out from under the dialog about to show it).
// Returns a function that takes it down early.
export function showActionToast(msg, actionLabel, onAction, onExpire = null) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = msg;
  appendAction(el, actionLabel, e => {
    e.stopPropagation();
    _dismissToast(el);
    onAction();
  });
  _mountToast(el, 10000, onExpire);
  return () => _dismissToast(el);
}
export function showUndoToast(msg, onUndo) {
  return showActionToast(msg, 'Undo', onUndo);
}

const PROGRESS_DELAY = 300;
// Says that slow work is under way. Stays until the returned function is called, and never
// appears if that comes first, so quick work doesn't flash it.
export function showProgressToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast show';
  el.innerHTML = msg;
  const timer = setTimeout(() => _toastContainerEl.appendChild(el), PROGRESS_DELAY);
  return () => { clearTimeout(timer); el.remove(); };
}

// ─── Notices ──────────────────────────────────────────────────────────────────
// Like an action toast, but it stays until the problem clears: a toast that faded would
// leave the user working on something that isn't being saved.
const notices = new Map();   // id → element

export function showNotice(id, msg, actionLabel, onAction) {
  clearNotice(id);
  const el = document.createElement('div');
  el.className = 'toast notice show';
  el.setAttribute('role', 'alert');
  el.innerHTML = msg;
  appendAction(el, actionLabel, onAction);
  notifyStack().appendChild(el);
  notices.set(id, el);
}

export function clearNotice(id) {
  const el = notices.get(id);
  if (el) returnFocusFrom(el);
  el?.remove();
  notices.delete(id);
}

function _dismissToast(el) {
  el.classList.add('dismissing');
  el.classList.remove('show');
  returnFocusFrom(el);
  clearTimeout(el._timer);
  afterTransition(el, () => el.remove(), { property: 'opacity', timeout: 500 });
}
