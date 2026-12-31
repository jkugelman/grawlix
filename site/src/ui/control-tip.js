'use strict';

// ─── Control tip ──────────────────────────────────────────────────────────────

import { esc } from '../core/util.js';
import { HoverCard, positionPopover } from './components.js';

const SHOW_DELAY = 500;
const TIPPED = '[data-tip]';
const ARIA_KEYS = { '+': 'Plus', Esc: 'Escape' };

export const buildTipAttrs = (text, key = '') =>
  ` data-tip="${esc(text)}"${key ? ` data-tip-key="${esc(key)}" aria-keyshortcuts="${ARIA_KEYS[key] ?? key}"` : ''}`;

export const ControlTip = (() => {
  function mount() {
    const el = document.createElement('div');
    el.className = 'control-tip';
    el.setAttribute('aria-hidden', 'true');
    const card = new HoverCard(el, {
      selector: TIPPED, showDelay: SHOW_DELAY,
      fill: a => {
        const { tip, tipKey } = a.dataset;
        if (a.getAttribute('aria-expanded') === 'true' || (!tipKey && a.innerText.trim() === tip)) return false;
        el.innerHTML = `${esc(tip)}${tipKey ? `<kbd>${esc(tipKey)}</kbd>` : ''}`;
      },
      place: a => positionPopover(el, a, { align: 'center' }),
    });
    const hide = () => card.hide();
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', hide, { capture: true, passive: true });
    document.addEventListener('focusin', e => { if (e.target.matches(TIPPED) && e.target.matches(':focus-visible')) card.show(e.target); });
    document.addEventListener('focusout', e => { if (e.target === card.anchor) hide(); });
  }

  return { mount };
})();
