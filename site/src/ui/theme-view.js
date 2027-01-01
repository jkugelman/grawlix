'use strict';

// ─── Theme view ───────────────────────────────────────────────────────────────
// The switch between the tools' results and everything the open theme has collected. Where
// it sits is settled in `place`, and nothing else depends on it.

import { effect } from '../core/signals.js';
import { themes$, themeOpen, collecting, collectedCounts } from '../data/themes.js';

export const ThemeView = (() => {
  const wide = globalThis.matchMedia?.('(min-width: 760px)');
  let el;

  function place() {
    if (wide.matches) document.querySelector('.theme-bar-pick').after(el);
    else document.getElementById('theme-dock').append(el);
  }

  function render() {
    const on = collecting();
    document.documentElement.classList.toggle('collecting', on);
    el.hidden = !themeOpen();
    if (el.hidden) return;
    const [results, collected] = el.children;
    results.setAttribute('aria-pressed', String(!on));
    collected.setAttribute('aria-pressed', String(on));
    collected.lastChild.textContent = collectedCounts().shown.toLocaleString();
  }

  function mount({ show }) {
    el = document.createElement('div');
    el.className = 'view-switch';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Show');
    el.innerHTML = '<button type="button">Results</button><button type="button">Collected <span></span></button>';
    el.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (btn) show(btn === el.lastChild);
    });
    place();
    wide.addEventListener('change', place);
    effect(() => { themes$.get(); render(); });
  }

  return { mount };
})();
