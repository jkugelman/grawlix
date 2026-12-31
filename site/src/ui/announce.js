'use strict';

// ─── Screen reader announcements ──────────────────────────────────────────────

// One region per kind of message, standing from boot: a region added along with its
// text goes unread, and two messages sharing one overwrite each other.
const regions = {};

export function mountAnnouncer() {
  for (const kind of ['results', 'error', 'rating', 'theme']) {
    const el = regions[kind] = document.createElement('div');
    el.className = 'sr-only';
    el.setAttribute('role', 'status');
    el.dataset.announce = kind;
    document.body.appendChild(el);
  }
}

export function announce(kind, text) {
  if (regions[kind]) regions[kind].textContent = text;
}
