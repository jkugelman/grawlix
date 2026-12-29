'use strict';

// ─── Tool tip ─────────────────────────────────────────────────────────────────

import { TOOLS } from '../engine/tools.js';
import { positionPopover, onViewportMove, HoverCard } from './components.js';
import { ToolIndex, buildToolInfoHTML } from './tool-index.js';
import { ToolStack } from './tool-stack.js';
import { keepFocus, moveFocus } from './focus.js';

const SHOW_DELAY = 400;
const HIDE_DELAY = 300;

const ROW_LABEL = '#tool-stack :is(.tool-row, .search-bar) > .tool-label';
const FAVORITE  = '#tool-bar .tool-bar-favorite:not(:disabled)';

export const ToolTip = (() => {
  let el, card;

  const slugOf = a => a.dataset.tool ?? a.parentElement.dataset.tool ?? 'search';

  const rowLabels = () => [...document.querySelectorAll(ROW_LABEL)];   // in stack order

  const place = a => positionPopover(el, a, { placement: 'below' });

  // Follows its anchor rather than hiding: a tap on a label can put the keyboard
  // away, which resizes and scrolls the window under the tip it just opened.
  function reflow() {
    if (!card.anchor) return;
    if (card.anchor.isConnected) place(card.anchor); else card.hide();
  }

  function fill(a) {
    el.setAttribute('aria-label', TOOLS[slugOf(a)].name);
    const idx = rowLabels().indexOf(a);
    el.innerHTML = buildToolInfoHTML(slugOf(a), {
      add: a.matches(FAVORITE), invert: ToolStack.invertState(idx), reverseTo: ToolStack.reverseTarget(idx),
      descId: 'tool-tip-desc',
    });
    el.style.removeProperty('--popover-room');   // measure it free of the last tip's limit
    a.setAttribute('aria-describedby', 'tool-tip-desc');
  }

  function onAction(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const a = card.anchor;
    const slug = slugOf(a);
    const idx = rowLabels().indexOf(a);
    if (btn.matches('.tool-info-add')) {
      card.hide();
      ToolIndex.add(slug);
    } else if (btn.matches('.tool-info-invert')) {
      ToolStack.toggleInvert(idx);
      keepFocus(el, () => card.show(a));
    } else if (btn.matches('.tool-info-reverse')) {
      keepFocus(el, () => {
        ToolStack.toggleReverse(idx);
        card.show(rowLabels()[idx]);   // the row was rebuilt under its new name
      });
    } else {
      ToolIndex.toggleStar(slug);
      // Redrawing the bar replaces its buttons, the one under this card included.
      if (a.isConnected) keepFocus(el, () => card.show(a)); else card.hide();
    }
  }

  // Enter or Space on a row's name moves into its card; Escape, or tabbing past
  // either end, moves back out.
  function onKeydown(e) {
    if (el.contains(e.target)) {
      const buttons = [...el.querySelectorAll('button:not(:disabled)')];
      const leaving = e.key === 'Escape' || (e.key === 'Tab' && e.target === buttons.at(e.shiftKey ? 0 : -1));
      if (!leaving) return;
      e.preventDefault();
      const a = card.anchor;
      card.hide();
      moveFocus(a, true);
      return;
    }
    card.hide();
    if (!e.target.matches(ROW_LABEL) || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    card.show(e.target);
    moveFocus(el.querySelector('button:not(:disabled)'), true);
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
    document.addEventListener('focusout', e => {
      if (e.target === card.anchor && !el.contains(e.relatedTarget)) card.hide();
    });
    document.addEventListener('keydown', onKeydown, true);
    onViewportMove(el, reflow);
  }

  return { mount, hide: () => card.hide() };
})();
