'use strict';

// ─── Error popover ─────────────────────────────────────────────────────────────

import { positionPopover, onViewportMove } from './components.js';

export const ErrorPopover = (() => {
  let el = null, anchor = null, stopFollowing = null;
  function ensure() {
    if (el) return;
    el = document.createElement('div');
    el.className = 'tool-row-error-popover';
    el.hidden = true;
    document.body.appendChild(el);
  }
  const position = () => positionPopover(el, anchor, { placement: 'below' });
  function open(btn, message) {
    close();
    ensure();
    el.textContent = message;
    el.hidden = false;
    anchor = btn;
    position();
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKey);
    stopFollowing = onViewportMove(el, position);
  }
  function close() {
    if (!anchor) return;
    el.hidden = true;
    anchor = null;
    stopFollowing();
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onKey);
  }
  function onDocClick(e) {
    if (anchor && (e.target === anchor || anchor.contains(e.target))) return;
    if (el && el.contains(e.target)) return;
    close();
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  function toggle(btn, message) {
    if (anchor === btn) close();
    else open(btn, message);
  }
  return { open, close, toggle };
})();
