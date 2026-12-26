'use strict';

// ─── Keyboard focus ───────────────────────────────────────────────────────────

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

// Without focusVisible, Safari and Firefox draw a ring for mouse users too; Chrome doesn't.
export function moveFocus(to, ringed = !!document.activeElement?.matches(':focus-visible')) {
  to?.focus({ preventScroll: true, focusVisible: ringed });
}

// Controls are paired across the render by tag, first class, and data-key, so one whose
// first class is a state (`active`) silently loses focus.
export function keepFocus(root, render, fallback = () => null) {
  const old = document.activeElement;
  if (!root?.contains(old) || old === root) return render();
  const alike = el => el.tagName === old.tagName && el.classList[0] === old.classList[0] && el.dataset.key === old.dataset.key;
  const peers = () => [...root.querySelectorAll(FOCUSABLE)].filter(el => alike(el) && !el.disabled && el.checkVisibility({ visibilityProperty: true }));
  const at = peers().indexOf(old);
  const ringed = old.matches(':focus-visible');
  const caret = old.matches('input[type="text"], textarea') ? [old.selectionStart, old.selectionEnd] : null;
  const result = render();
  if (old.isConnected || document.activeElement !== document.body) return result;
  const left = peers();
  const next = left[Math.min(Math.max(at, 0), left.length - 1)];
  moveFocus(next ?? fallback(), ringed);
  if (caret) next?.setSelectionRange(...caret);
  return result;
}

export function isTextField(el) {
  return !!el?.matches('input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="file"]), textarea, [contenteditable]');
}

export function markInvalid(input, invalid) {
  input.classList.toggle('invalid', invalid);
  input.setAttribute('aria-invalid', String(invalid));
}

export function listTarget(key, items, current) {
  const i = items.indexOf(current);
  switch (key) {
    case 'ArrowDown': return items[(i + 1) % items.length];
    case 'ArrowUp':   return items.at(i < 0 ? -1 : i - 1);
    case 'Home':      return items[0];
    case 'End':       return items.at(-1);
  }
}
