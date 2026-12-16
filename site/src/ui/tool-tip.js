'use strict';

// ─── Tool tip ─────────────────────────────────────────────────────────────────

import { TOOLS } from '../engine/tools.js';
import { positionPopover } from './components.js';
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
  let el, timer;
  let anchor = null;    // what the open tip describes
  let hovered = null;   // outlives a dismissal, so the tip stays away until the mouse leaves

  const slugOf = a => a.dataset.tool ?? a.parentElement.dataset.tool ?? 'search';

  const place = () => positionPopover(el, anchor, { placement: 'below' });

  // Follows its anchor rather than hiding: a tap on a label can put the keyboard
  // away, which resizes and scrolls the window under the tip it just opened.
  function reflow() {
    if (!anchor) return;
    if (anchor.isConnected) place(); else hide();
  }

  function render() {
    el.innerHTML = buildToolInfoHTML(slugOf(anchor), { action: actionFor(anchor), descId: 'tool-tip-desc' });
  }

  function show(a) {
    clearTimeout(timer);
    if (!a.isConnected) return;
    if (anchor !== a) hide();
    anchor = a;
    el.setAttribute('aria-label', TOOLS[slugOf(a)].name);
    render();
    el.style.removeProperty('--popover-room');   // measure it free of the last tip's limit
    el.showPopover();
    place();
    a.setAttribute('aria-describedby', 'tool-tip-desc');
  }

  function hide() {
    clearTimeout(timer);
    if (!anchor) return;
    anchor.removeAttribute('aria-describedby');
    anchor = null;
    el.hidePopover();
  }

  function hover(a) {
    if (a === hovered) return;
    hovered = a;
    clearTimeout(timer);
    if (a === anchor) return;
    if (!a) timer = setTimeout(hide, HIDE_DELAY);
    else if (anchor) show(a);
    else timer = setTimeout(() => show(a), SHOW_DELAY);
  }

  function onAction(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const a = anchor;
    const slug = slugOf(a);
    if (btn.matches('.tool-detail-add')) {
      hide();
      ToolIndex.add(slug);
    } else if (btn.matches('.tool-detail-remove')) {
      const rows = [...document.querySelectorAll('#tool-stack .tool-row')];
      ToolStack.removeAt(rows.indexOf(a.parentElement));
    } else {
      ToolIndex.toggleStar(slug);
      // Redrawing the bar replaces its buttons, the one under this card included.
      if (a.isConnected) render(); else hide();
    }
  }

  function mount() {
    el = document.createElement('div');
    el.id = 'tool-tip';
    el.className = 'tool-info tool-tip';
    el.setAttribute('role', 'dialog');
    el.setAttribute('popover', 'manual');
    document.body.appendChild(el);
    el.addEventListener('click', onAction);
    // Leaves focus in whatever field the user was typing in.
    el.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });

    document.addEventListener('pointerover', e => {
      if (e.pointerType !== 'mouse' || e.buttons) return;
      if (el.contains(e.target)) { clearTimeout(timer); hovered = anchor; return; }
      hover(e.target.closest(`${ROW_LABEL}, ${FAVORITE}`));
    });
    document.documentElement.addEventListener('pointerleave', () => hover(null));
    // A press on the open tip's own label is left to the click handler.
    document.addEventListener('pointerdown', e => {
      if (el.contains(e.target)) return;
      if (!anchor?.contains(e.target) || anchor.matches(FAVORITE)) hide();
    }, true);
    // The only way in on a touch screen, where a favorite's tap already adds it.
    document.addEventListener('click', e => {
      const label = e.target.closest(ROW_LABEL);
      if (!label) return;
      if (label === anchor) hide(); else show(label);
    });
    document.addEventListener('focusin', e => {
      if (e.target.matches(FAVORITE) && e.target.matches(':focus-visible')) show(e.target);
    });
    document.addEventListener('focusout', e => { if (e.target === anchor) hide(); });
    document.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', e => { if (!el.contains(e.target)) reflow(); }, true);
    window.addEventListener('resize', reflow);
    window.visualViewport?.addEventListener('resize', reflow);
    window.visualViewport?.addEventListener('scroll', reflow);
  }

  return { mount, hide };
})();
