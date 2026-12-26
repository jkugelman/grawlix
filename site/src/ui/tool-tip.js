'use strict';

// ─── Tool tip ─────────────────────────────────────────────────────────────────

import { TOOLS } from '../engine/tools.js';
import { positionPopover, onViewportMove, HoverCard } from './components.js';
import { ToolIndex, buildToolInfoHTML } from './tool-index.js';
import { ToolStack } from './tool-stack.js';

const SHOW_DELAY = 400;
const HIDE_DELAY = 300;

const ROW_LABEL = '#tool-stack :is(.tool-row, .search-bar) > .tool-label';
const FAVORITE  = '#tool-bar .tool-bar-favorite:not(:disabled)';

function actionFor(a) {
  if (a.matches(FAVORITE)) return 'add';
  return a.parentElement.matches('.tool-row') ? 'remove' : null;   // the Search bar stays put
}

export const ToolTip = (() => {
  let el, card;

  const slugOf = a => a.dataset.tool ?? a.parentElement.dataset.tool ?? 'search';

  const place = a => positionPopover(el, a, { placement: 'below' });

  // Follows its anchor rather than hiding: a tap on a label can put the keyboard
  // away, which resizes and scrolls the window under the tip it just opened.
  function reflow() {
    if (!card.anchor) return;
    if (card.anchor.isConnected) place(card.anchor); else card.hide();
  }

  function fill(a) {
    el.setAttribute('aria-label', TOOLS[slugOf(a)].name);
    el.innerHTML = buildToolInfoHTML(slugOf(a), { action: actionFor(a), descId: 'tool-tip-desc' });
    el.style.removeProperty('--popover-room');   // measure it free of the last tip's limit
    a.setAttribute('aria-describedby', 'tool-tip-desc');
  }

  function onAction(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const a = card.anchor;
    const slug = slugOf(a);
    if (btn.matches('.tool-info-add')) {
      card.hide();
      ToolIndex.add(slug);
    } else if (btn.matches('.tool-info-remove')) {
      const rows = [...document.querySelectorAll('#tool-stack .tool-row')];
      ToolStack.removeAt(rows.indexOf(a.parentElement));
    } else {
      ToolIndex.toggleStar(slug);
      // Redrawing the bar replaces its buttons, the one under this card included.
      if (a.isConnected) card.show(a); else card.hide();
    }
  }

  function mount() {
    el = document.createElement('div');
    el.id = 'tool-tip';
    el.className = 'tool-info tool-tip';
    el.setAttribute('role', 'dialog');
    card = new HoverCard(el, {
      selector: `${ROW_LABEL}, ${FAVORITE}`, showDelay: SHOW_DELAY, hideDelay: HIDE_DELAY,
      fill, place, onHide: a => a.removeAttribute('aria-describedby'),
    });
    el.addEventListener('click', onAction);
    // Leaves focus in whatever field the user was typing in.
    el.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });

    // A press on the open tip's own label is left to the click handler.
    document.addEventListener('pointerdown', e => {
      if (el.contains(e.target)) return;
      if (!card.anchor?.contains(e.target) || card.anchor.matches(FAVORITE)) card.hide();
    }, true);
    // The only way in on a touch screen, where a favorite's tap already adds it.
    document.addEventListener('click', e => {
      const label = e.target.closest(ROW_LABEL);
      if (!label) return;
      if (label === card.anchor) card.hide(); else card.show(label);
    });
    document.addEventListener('focusin', e => {
      if (e.target.matches(FAVORITE) && e.target.matches(':focus-visible')) card.show(e.target);
    });
    document.addEventListener('focusout', e => { if (e.target === card.anchor) card.hide(); });
    document.addEventListener('keydown', () => card.hide(), true);
    onViewportMove(el, reflow);
  }

  return { mount, hide: () => card.hide() };
})();
