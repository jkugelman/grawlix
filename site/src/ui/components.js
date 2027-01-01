'use strict';

// ─── Components ───────────────────────────────────────────────────────────────
// Generic, layer-agnostic UI builders. Domain-specific builders (rules, cards,
// tools, entries) live with their owners.

import { esc } from '../core/util.js';
import { isMobile } from '../core/platform.js';
import { moveFocus, listTarget } from './focus.js';

// options: array of { value, label }
export function buildSegCtrlHTML(id, options, activeValue) {
  // type="button" so a seg control placed inside a <form method="dialog"> (the
  // download dialog) doesn't submit and close the dialog on selection.
  const buttons = options.map(({ value, label }) => {
    const on = value === activeValue;
    return `<button type="button" class="seg-btn${on ? ' active' : ''}" data-val="${value}" aria-pressed="${on}">${label}</button>`;
  }).join('');
  return `<div class="seg-ctrl"${id ? ` id="${id}"` : ''}>${buttons}</div>`;
}

// Toggling `.active` inline instead of calling this leaves aria-pressed stale —
// drift that is invisible on screen and to any test not asserting on it.
export function setSegCtrlActive(container, target) {
  for (const b of container.querySelectorAll('.seg-btn')) {
    const on = typeof target === 'string' ? b.dataset.val === target : b === target;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

const OUTPUT_FLAG_TIPS = {
  spaces:      'Spaces between words. Unchecked, they are removed: ICE CREAM becomes ICECREAM.',
  digits:      'The numbers 0-9. Unchecked, entries with a digit are left out, since R2D2 without its 2s is a different entry.',
  diacritics:  'Accents and other marks on letters. Unchecked, they become plain letters: café becomes cafe.',
  punctuation: "Silent marks like ' - . / ! Unchecked, they are removed: don't becomes dont, AC/DC becomes ACDC.",
  symbols:     'Non-silent characters like + = $ & % #, and non-Latin letters like 東京. Unchecked, entries with them are left out, since KE$HA without its $ is KEHA.',
  comments:    'The comment at the end of a line. Unchecked, comments are left off.',
};
const OUTPUT_FLAGS = Object.keys(OUTPUT_FLAG_TIPS);

const OUTPUT_CASES = [
  { value: 'as-is', label: 'As is' },
  { value: 'lower', label: 'lower' },
  { value: 'upper', label: 'UPPER' },
];
const OUTPUT_CASE_TIP = 'Letter case. As is keeps each entry as the wordlist spells it; lower or UPPER rewrites every entry: the IRS becomes the irs or THE IRS.';

export function buildOutputFormatControlsHTML(fmt) {
  const flags = OUTPUT_FLAGS.map(k =>
    `<label class="of-flag" title="${esc(OUTPUT_FLAG_TIPS[k])}"><input type="checkbox" data-flag="${k}"${fmt[k] ? ' checked' : ''}> ${k[0].toUpperCase() + k.slice(1)}</label>`
  ).join('');
  const caseCtrl = `<div class="of-case" role="group" aria-label="Case" title="${esc(OUTPUT_CASE_TIP)}">`
    + `<span class="of-case-label">Case</span>${buildSegCtrlHTML(null, OUTPUT_CASES, fmt.case)}</div>`;
  return `<div class="of-flags">${flags}</div>${caseCtrl}`;
}

export function readOutputFormatControls(container) {
  const fmt = {};
  for (const k of OUTPUT_FLAGS) fmt[k] = container.querySelector(`input[data-flag="${k}"]`).checked;
  fmt.case = container.querySelector('.of-case .seg-btn.active').dataset.val;
  return fmt;
}

export function wireOutputFormatControls(container, onChange) {
  container.querySelectorAll('input[data-flag]').forEach(cb => { cb.onchange = () => onChange && onChange(); });
  const caseCtrl = container.querySelector('.of-case');
  caseCtrl.querySelectorAll('.seg-btn').forEach(btn => {
    btn.onclick = () => {
      if (btn.classList.contains('active')) return;
      setSegCtrlActive(caseCtrl, btn);
      onChange && onChange();
    };
  });
}

export function buildBadgeHTML(severity, opts = {}) {
  if (!severity) return '';
  const { title = '' } = opts;
  const titleAttr = title ? ` title="${esc(title)}" aria-label="${esc(title)}"` : '';
  return `<span class="badge" data-severity="${severity}"${titleAttr}></span>`;
}

export function buildClearableInputHTML(inputHTML, hasValue, { className = '', before = '' } = {}) {
  return `<span class="clearable-input${className ? ' ' + className : ''}">${before}${inputHTML}` +
    `<button type="button" class="clear-btn" tabindex="-1" title="Clear" aria-label="Clear"${hasValue ? '' : ' hidden'}>` +
    `<svg width="10" height="10" aria-hidden="true"><use href="#icon-x"/></svg></button></span>`;
}
export function syncClearButton(input) {
  const btn = input.closest('.clearable-input')?.querySelector('.clear-btn');
  if (btn) btn.hidden = !input.value;
}
export function mountClearableInputs() {
  document.addEventListener('input', e => {
    if (e.target.closest('.clearable-input')) syncClearButton(e.target);
  });
  document.addEventListener('click', e => {
    const btn = e.target.closest('.clearable-input .clear-btn');
    if (!btn) return;
    const input = btn.closest('.clearable-input').querySelector('input');
    input.value = '';
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export function buildTextInputHTML(param, value, toolKey, wiring) {
  const helpAttr = (param.assist ? ` data-assist="${param.assist}"` : '') + (param.help ? ` data-help="${toolKey}/${param.key}"` : '');
  const input = `<input class="entry-input" type="text" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${esc(param.placeholder || '')}" value="${esc(value || '')}"${helpAttr}${wiring}>`;
  return buildClearableInputHTML(input, !!value, param.assist
    ? { className: 'assist-field', before: '<span class="assist-hl" aria-hidden="true"></span>' } : {});
}

export function buildParamHTML(param, value, toolKey, wiring) {
  const titleAttr = param.title ? ` title="${esc(param.title)}"` : '';
  if (param.type === 'checkbox') {
    const valueAttr = param.value ? ` data-value="${esc(param.value)}"` : '';
    return `<span class="tool-row-param"><label${titleAttr}><input type="checkbox"${value ? ' checked' : ''}${valueAttr}${wiring}> ${esc(param.label)}</label></span>`;
  }
  if (param.type === 'match') {
    const mode = value || param.menuDefault;
    const current = param.choices.find(c => c.value === mode) || param.choices[0];
    return `<span class="tool-row-param tool-row-match" data-mode="${esc(current.value)}">`
      + `<label class="match-mode-toggle"${titleAttr}>`
      + `<input type="checkbox"${value ? ' checked' : ''}${wiring} aria-label="${esc(param.label)}">`
      + `<span class="choice-label">${esc(current.label)}</span></label>`
      + `${buildChoiceArrowHTML('Change match mode')}</span>`;
  }
  if (param.type === 'segmented') {
    const cur = String(value ?? param.default ?? param.choices[0].value);
    return `<span class="tool-row-param" role="group" aria-label="${esc(param.label)}"${titleAttr}${wiring}>`
      + `${buildSegCtrlHTML(null, param.choices, cur)}</span>`;
  }
  const labelHTML = param.label ? `<label>${esc(param.label)}</label>` : '';
  if (param.type === 'number') {
    return `<span class="tool-row-param">${labelHTML}<input type="number" min="${param.min ?? 1}" class="tool-row-num"`
      + ` placeholder="${esc(param.placeholder || '')}" value="${esc(value || '')}"${wiring}></span>`;
  }
  if (param.type === 'range') {
    const choices = (param.choices || []).map(c => typeof c === 'string' ? { value: c, label: c } : c);
    const max = Math.max(0, choices.length - 1);
    const cur = String(value ?? param.default ?? choices[0]?.value ?? '').toLowerCase();
    const idx = Math.max(0, choices.findIndex(c => c.value.toLowerCase() === cur));
    const ticks = choices.map(c => `<span>${esc(c.label)}</span>`).join('');
    const valuesAttr = ` data-range-values="${esc(choices.map(c => c.value).join(','))}"`;
    const helpAttr = param.help ? ` data-help="${toolKey}/${param.key}"` : '';
    return `<span class="tool-row-param tool-row-range">${labelHTML}<span class="tool-row-range-wrap">`
      + `<input type="range" min="0" max="${max}" step="1" value="${idx}" aria-valuetext="${esc(choices[idx]?.label ?? '')}"${valuesAttr}${helpAttr}${wiring}>`
      + `<span class="tool-row-range-ticks">${ticks}</span>`
      + `</span></span>`;
  }
  return `<span class="tool-row-param tool-row-param-text"${titleAttr}>${labelHTML}${buildTextInputHTML(param, value, toolKey, wiring)}</span>`;
}

export function syncRangeText(input) {
  input.setAttribute('aria-valuetext', input.nextElementSibling.children[input.value].textContent);
}

const POPOVER_MARGIN = 8;

// The on-screen part of the layout viewport, in position: fixed coordinates.
// An on-screen keyboard shrinks the visual viewport but not innerHeight, so
// measuring against the window places popovers under it.
export function visibleRect() {
  const vv = window.visualViewport;
  if (!vv) return { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
  return { top: vv.offsetTop, left: vv.offsetLeft, bottom: vv.offsetTop + vv.height, right: vv.offsetLeft + vv.width };
}

function popoverGeometry(el, anchor, offset, margin = POPOVER_MARGIN) {
  // Fixed coordinates and client rects can disagree: iOS WebKit with the
  // keyboard up measures rects from the visual viewport, so trusting them
  // double-counts the pan and the popover drifts off the anchor as you scroll.
  // Measure the gap instead of assuming it's zero.
  el.style.top = el.style.left = '0px';
  const origin = el.getBoundingClientRect();
  const fixed = visibleRect();
  const view = { top: fixed.top + origin.top, bottom: fixed.bottom + origin.top, left: fixed.left + origin.left, right: fixed.right + origin.left };
  const a = anchor.getBoundingClientRect();
  const room = {
    above: a.top - offset - view.top - margin,
    below: view.bottom - margin - a.bottom - offset,
  };
  return { view, origin, a, e: origin, room, margin };
}

function placePopover(el, { view, origin, a, room, margin }, side, offset, align) {
  el.style.setProperty('--popover-room', `${Math.floor(room[side])}px`);
  const e = el.getBoundingClientRect();   // the room just set can change its height
  const top = side === 'above' ? a.top - e.height - offset : a.bottom + offset;
  const rawLeft = align === 'right' ? a.right - e.width : align === 'center' ? (a.left + a.right - e.width) / 2 : a.left;
  const left = Math.max(view.left + margin, Math.min(rawLeft, view.right - e.width - margin));
  el.style.top  = (top - origin.top) + 'px';
  el.style.left = (left - origin.left) + 'px';
}

const otherSide = side => (side === 'above' ? 'below' : 'above');

export function positionPopover(el, anchor, { placement = 'above', offset = 6, align = 'left' } = {}) {
  const g = popoverGeometry(el, anchor, offset);
  let side = placement;
  if (g.e.height > g.room[side] && g.room[otherSide(side)] > g.room[side]) side = otherSide(side);
  placePopover(el, g, side, offset, align);
}

export function positionMenu(el, anchor, { offset = 3, align = 'left', margin, flip = false } = {}) {
  const g = popoverGeometry(el, anchor, offset, margin);
  placePopover(el, g, flip && g.e.height > g.room.below && g.e.height <= g.room.above ? 'above' : 'below', offset, align);
}

// Returns null without moving `el` when it fits whole on screen on neither side;
// a caller that doesn't hide it then leaves it at its stale spot, possibly over
// the anchor.
export function fitPopover(el, anchor, { placement = 'above', offset = 6, align = 'left' } = {}) {
  const g = popoverGeometry(el, anchor, offset);
  // `room` runs to the anchor wherever it is, so an anchor scrolled off one edge
  // reports room that lies off screen; the near edge must be on screen too.
  const edgeOnScreen = s => s === 'above'
    ? g.a.top - offset <= g.view.bottom - POPOVER_MARGIN
    : g.a.bottom + offset >= g.view.top + POPOVER_MARGIN;
  const side = [placement, otherSide(placement)].find(s => g.e.height <= g.room[s] && edgeOnScreen(s)) ?? null;
  if (side) placePopover(el, g, side, offset, align);
  return side;
}

export function keyboardHeight() {
  const { height, offsetTop, scale } = window.visualViewport;
  return scale === 1 ? Math.max(0, innerHeight - height - offsetTop) : 0;
}

const _keyboards = {};   // the last height seen each way up

// Runs `fn` as the page or keyboard moves, with the keyboard's height in --keyboard on `el`.
// `el` rises as a field in it is focused, ahead of the keyboard: iOS scrolls the page to show
// a field that's about to be covered, and never scrolls back.
export function followKeyboard(el, fn = () => {}) {
  let expecting = 0, scrolledTo = 0;
  const way = () => (innerWidth > innerHeight ? 'wide' : 'tall');
  const lift = height => {
    el.style.setProperty('--keyboard', `${height}px`);
    document.documentElement.classList.toggle('keyboard-up', height > 0);
    fn();
  };
  const follow = () => {
    if (expecting && Math.abs(scrollY - scrolledTo) > 1) window.scrollTo(0, scrolledTo);
    const height = keyboardHeight();
    if (height) _keyboards[way()] = height;
    else if (expecting) return;
    lift(height);
  };
  const onFocus = ({ target }) => {
    if (!isMobile() || !target.matches('input, textarea') || keyboardHeight()) return;
    clearTimeout(expecting);
    scrolledTo = scrollY;
    expecting = setTimeout(() => { expecting = 0; follow(); }, 1000);
    lift(_keyboards[way()] ?? innerHeight * 0.65);
  };
  el.addEventListener('focusin', onFocus);
  const stopMoving = onViewportMove(el, follow);
  follow();
  return () => {
    clearTimeout(expecting);
    el.removeEventListener('focusin', onFocus);
    stopMoving();
    document.documentElement.classList.remove('keyboard-up');
  };
}

export function onViewportMove(el, fn) {
  const ctl = new AbortController();
  const { signal } = ctl;
  const moved = () => fn();
  window.addEventListener('resize', moved, { signal });
  window.addEventListener('scroll', e => { if (!e.composedPath().includes(el)) fn(); }, { capture: true, signal });
  // iOS resizes only the visual viewport for its keyboard, with no window resize.
  window.visualViewport?.addEventListener('resize', moved, { signal });
  window.visualViewport?.addEventListener('scroll', moved, { signal });
  return () => ctl.abort();
}

export class HoverCard {
  anchor = null;     // what the open card describes
  _hovered = null;   // outlives a dismissal, so the card stays away until the mouse leaves

  constructor(el, { selector, showDelay, hideDelay = 0, fill, place, onHide }) {
    Object.assign(this, { el, showDelay, hideDelay, fill, place, onHide });
    el.setAttribute('popover', 'manual');
    document.body.appendChild(el);
    document.addEventListener('pointerover', e => {
      if (e.pointerType !== 'mouse' || e.buttons) return;
      if (el.contains(e.target)) { clearTimeout(this._timer); this._hovered = this.anchor; return; }
      this._hover(e.target.closest(selector));
    });
    document.documentElement.addEventListener('pointerleave', () => this._hover(null));
  }

  show(anchor) {
    if (this.anchor !== anchor) this.hide();
    clearTimeout(this._timer);
    if (!anchor.isConnected || this.fill(anchor) === false) { this.hide(); return; }
    if (!this.anchor) this.el.showPopover();
    this.anchor = anchor;
    this.place(anchor);
  }

  hide() {
    clearTimeout(this._timer);
    if (!this.anchor) return;
    this.onHide?.(this.anchor);
    this.anchor = null;
    this.el.hidePopover();
  }

  // A repaint can take the anchor away, or put another under a still mouse, and the
  // card would go on describing the old one.
  refresh() {
    if (this.anchor && !this.anchor.isConnected) { this.hide(); this._hovered = null; }
  }

  _hover(anchor) {
    if (anchor === this._hovered) return;
    this._hovered = anchor;
    clearTimeout(this._timer);
    if (anchor === this.anchor) return;
    if (anchor && this.anchor) this.show(anchor);
    else if (anchor) this._timer = setTimeout(() => this.show(anchor), this.showDelay);
    else if (this.hideDelay) this._timer = setTimeout(() => this.hide(), this.hideDelay);
    else this.hide();
  }
}

export function buildClassRunsHTML(text, classes) {
  let html = '';
  for (let k = 0; k < text.length;) {
    let j = k;
    while (j < text.length && classes[j] === classes[k]) j++;
    const run = esc(text.slice(k, j)), cls = classes[k].trim();
    html += cls ? `<span class="${cls}">${run}</span>` : run;
    k = j;
  }
  return html;
}

let popupHelpCount = 0;
export class PopupHelp {
  constructor(anchor, contentHTML, opts = {}) {
    this.anchor = anchor;
    this.placement = opts.placement || 'above';
    this.offset = opts.offset ?? 6;

    this.el = document.createElement('div');
    this.el.className = 'popup-help';
    this.el.innerHTML = contentHTML;
    // Keep the anchor focused when the popover is clicked — otherwise blur
    // hides the popover before a click on a link inside it can land.
    this.el.addEventListener('mousedown', e => e.preventDefault());
    document.body.appendChild(this.el);
    if (opts.describe) {
      this.el.id = `popup-help-${++popupHelpCount}`;
      anchor.setAttribute('aria-describedby', this.el.id);
    }

    this._onFocus = () => this.show();
    this._onBlur  = () => this.hide();
    this._onKeyDown = (e) => {
      if (e.key === 'Escape' && this._open) {
        this.hide();
        e.stopPropagation();
      }
    };
    anchor.addEventListener('focus', this._onFocus);
    anchor.addEventListener('blur',  this._onBlur);
    anchor.addEventListener('keydown', this._onKeyDown);
    this._stopFollowing = onViewportMove(this.el, () => { if (this._open) this._position(); });

    if (anchor === document.activeElement) this.show();
  }

  show() {
    if (window.matchMedia('(max-width: 759px)').matches) return;
    this._open = true;
    this._position();
    this.el.classList.add('open');
  }

  hide() {
    this._open = false;
    this.el.classList.remove('open');
  }

  _position() {
    positionPopover(this.el, this.anchor, { placement: this.placement, offset: this.offset });
  }

  destroy() {
    this.anchor.removeEventListener('focus', this._onFocus);
    this.anchor.removeEventListener('blur',  this._onBlur);
    this.anchor.removeEventListener('keydown', this._onKeyDown);
    this._stopFollowing();
    this.el.remove();
  }
}

// Run a teardown once the element's transition ends — or after `timeout` if it
// never does, which a backgrounded tab or a coalesced style change causes. The
// element has already reached its final style by then, so what a missed event
// leaves behind is invisible: a transparent node still taking pointer events or
// focus, or a follow-up step that silently never runs. Pass `property` when the
// element transitions more than one, else the first to finish tears down early.
export function afterTransition(el, done, { property = null, timeout = 1000 } = {}) {
  let fired = false;
  const finish = () => {
    if (fired) return;
    fired = true;
    clearTimeout(timer);
    el.removeEventListener('transitionend', onEnd);
    done();
  };
  const onEnd = e => {
    if (e.target !== el || (property && e.propertyName !== property)) return;
    finish();
  };
  const timer = setTimeout(finish, timeout);
  el.addEventListener('transitionend', onEnd);
}

export function buildSplitBtn(mainLabel, mainOnclick, menuItems, { primary = false, disabled = false, title = '', id = '' } = {}) {
  const dis = disabled ? ' disabled' : '';
  const titleAttr = title ? ` title="${title}"` : '';
  const idAttr = id ? ` id="${id}"` : '';
  const arrow = `<svg width="8" height="5"><use href="#icon-arrow"/></svg>`;
  const items = menuItems.map(([lbl, fn]) => `<button type="button" role="menuitem" onclick="${fn}">${lbl}</button>`).join('');
  return `<div class="split-btn${primary ? ' primary' : ''}"${idAttr}>` +
    `<button class="split-btn-main"${titleAttr} onclick="${mainOnclick}"${dis}>${mainLabel}</button>` +
    `<button class="split-btn-arrow" onclick="toggleSplitMenu(event)" title="More options" aria-haspopup="menu" aria-expanded="false"${dis}>${arrow}</button>` +
    `<div class="split-btn-menu" popover="manual" role="menu">${items}</div>` +
    `</div>`;
}

export function buildMenuCaretHTML() {
  return '<svg class="more-menu-caret" aria-hidden="true" viewBox="0 0 8 5"><use href="#icon-arrow"/></svg>';
}

export function buildMoreMenuHTML(menuItems, { className = '', header = '', icon = '', label = '', title = 'More options' } = {}) {
  const items = menuItems.map(([lbl, fn, opts = {}]) => {
    const onclick   = fn ? ` onclick="${fn}"` : '';
    const cls       = opts.className ? ` class="${opts.className}"` : '';
    const dis       = opts.disabled ? ' disabled' : '';
    const itemTitle = opts.title ? ` title="${esc(opts.title)}"` : '';
    const itemIcon  = opts.icon ?? '';
    return `<button type="button" role="menuitem"${cls}${onclick}${dis}${itemTitle}>${itemIcon}${lbl}</button>`;
  }).join('');
  const headerHTML = header ? `<div class="split-btn-menu-header">${esc(header)}</div>` : '';
  const trigger = label ? `${esc(label)}${buildMenuCaretHTML()}` : (icon ? `<svg aria-hidden="true"><use href="#icon-${icon}"/></svg>` : '⋮');
  const btnClass = label ? 'more-menu-btn more-menu-labeled' : 'more-menu-btn';
  return `<div class="split-btn${className ? ' ' + className : ''}">` +
    `<button type="button" class="${btnClass}" onclick="toggleSplitMenu(event)" title="${esc(title)}" aria-haspopup="menu" aria-expanded="false">${trigger}</button>` +
    `<div class="split-btn-menu" popover="manual" role="menu">${headerHTML}${items}</div>` +
    `</div>`;
}

export function toggleSplitMenu(event) {
  event.stopPropagation();
  const trigger = event.currentTarget;
  const split = trigger.closest('.split-btn');
  toggleMenu(split.querySelector('.split-btn-menu'), trigger, { anchor: split });
}

// ─── Floating menus ───────────────────────────────────────────────────────
// Every dropdown menu is a native popover, so it paints in the top layer: an
// in-flow menu gets clipped by any scrolling or overflow-hidden ancestor (a
// dialog, the Manage list, a tool row), and only on the rows near its edge.

let _openMenu = null;   // { menu, trigger, anchor, align, offset, margin, stayOpen }

const MENU_ITEMS = '[role^="menuitem"]:not(.menu-aside), [role="option"], .menu-search';
const menuItems = menu => [...menu.querySelectorAll(MENU_ITEMS)].filter(b => !b.disabled);

export function placeOpenMenu() {
  const { menu, anchor, align, offset, margin, flip } = _openMenu;
  positionMenu(menu, anchor, { align, offset, margin, flip });
}

// ─── Choice menu ─────────────────────────────────────────────────────────────

export function buildChoiceArrowHTML(title) {
  return `<button type="button" class="choice-arrow" title="${esc(title)}"`
    + ` aria-haspopup="menu" aria-expanded="false" aria-label="${esc(title)}">`
    + `${buildMenuCaretHTML()}</button>`;
}

let _choiceMenu = null, _choicePick = null;

export function toggleChoiceMenu(trigger, { choices, current, anchor = trigger, onPick }) {
  if (!_choiceMenu) {
    _choiceMenu = document.createElement('div');
    _choiceMenu.className = 'split-btn-menu choice-menu';
    _choiceMenu.setAttribute('popover', 'manual');
    _choiceMenu.setAttribute('role', 'menu');
    _choiceMenu.addEventListener('click', e => {
      const opt = e.target.closest('button[data-value]');
      if (!opt) return;
      const pick = _choicePick;
      closeMenus();
      pick(opt.dataset.value);
    });
  }
  if (isMenuOpen(_choiceMenu) && _openMenu.trigger === trigger) { closeMenus(); return; }
  _choicePick = onPick;
  // A modal dialog makes everything outside it inert, top layer or not.
  (trigger.closest('dialog') ?? document.body).appendChild(_choiceMenu);
  _choiceMenu.innerHTML = choices.map(c =>
    `<button type="button" role="menuitemradio" aria-checked="${c.value === current}"`
    + ` data-value="${esc(c.value)}">${esc(c.label)}</button>`).join('');
  openMenu(_choiceMenu, trigger, { anchor, align: 'left', offset: 4 });
}

export function openMenu(menu, trigger, { anchor = trigger, align = 'right', offset = 3, margin, flip = false, stayOpen = false } = {}) {
  closeMenus();
  const stopFollowing = onViewportMove(menu, () => (trigger.isConnected ? placeOpenMenu() : closeMenus()));
  _openMenu = { menu, trigger, anchor, align, offset, margin, flip, stayOpen, stopFollowing };
  // Safari doesn't focus a pressed button; without this, a press would move focus out
  // of the menu and close it before the click lands.
  menu.tabIndex = -1;
  menu.showPopover();
  trigger.setAttribute('aria-expanded', 'true');
  trigger.closest('.split-btn')?.classList.add('open');
  placeOpenMenu();
  if (menu.matches('[role="dialog"]')) return;
  const items = menuItems(menu);
  moveFocus(items.find(i => i.matches('[aria-checked="true"], [aria-selected="true"]')) ?? items[0]);
}

export function toggleMenu(menu, trigger, opts) {
  if (_openMenu?.menu === menu && _openMenu.trigger === trigger) closeMenus();
  else openMenu(menu, trigger, opts);
}

export function isMenuOpen(menu) {
  return _openMenu?.menu === menu;
}

export function closeMenus() {
  if (!_openMenu) return false;
  const { menu, trigger, stopFollowing } = _openMenu;
  _openMenu = null;
  stopFollowing();
  if (menu.contains(document.activeElement)) moveFocus(trigger);
  if (menu.matches(':popover-open')) menu.hidePopover();
  trigger.setAttribute('aria-expanded', 'false');
  trigger.closest('.split-btn')?.classList.remove('open');
  return true;
}

function onMenuKey(e) {
  if (!_openMenu || e.target.closest?.('.menu-naming')) return;
  if (e.key === 'Escape') {
    // Close only the menu, not a modal dialog or the Share popover under it.
    closeMenus();
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  const { menu } = _openMenu;
  const aside = e.target.closest?.('.menu-aside');
  const item = aside?.previousElementSibling ?? e.target.closest?.(MENU_ITEMS);
  if (!item || !menu.contains(item) || e.altKey || e.ctrlKey || e.metaKey) return;
  if (item.matches('.menu-search') && !['ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) return;
  // Closing returns focus to the trigger, so the browser's own Tab moves on from there.
  if (e.key === 'Tab' && item.closest('[role="menu"]')) { closeMenus(); return; }
  const to = aside && e.key === 'ArrowLeft' ? item
    : e.key === 'ArrowRight' && item.nextElementSibling?.matches('.menu-aside') ? item.nextElementSibling
    : listTarget(e.key, menuItems(menu), item);
  if (to) { to.focus({ focusVisible: true }); to.scrollIntoView({ block: 'nearest' }); }
  else if ((e.key === 'Enter' || e.key === ' ') && !item.matches('button')) item.click();
  else return;
  e.preventDefault();
}

export function mountMenus() {
  // Capture phase: focus must be back on the trigger before an item's own handler
  // opens a dialog, which returns focus to whatever had it.
  document.addEventListener('click', e => {
    if (_openMenu && !_openMenu.stayOpen && _openMenu.menu.contains(e.target)) closeMenus();
  }, true);
  document.addEventListener('click', e => {
    if (!_openMenu || _openMenu.trigger.contains(e.target)) return;
    // composedPath, not contains: the menu's own click handler may have re-rendered
    // the target out of it by now.
    if (_openMenu.stayOpen && e.composedPath().includes(_openMenu.menu)) return;
    closeMenus();
  });
  document.addEventListener('keydown', onMenuKey, true);
  // relatedTarget is null when a re-render drops the focused control, which isn't leaving.
  document.addEventListener('focusout', e => {
    if (!_openMenu?.menu.contains(e.target) || !e.relatedTarget) return;
    if (!_openMenu.menu.contains(e.relatedTarget) && e.relatedTarget !== _openMenu.trigger) closeMenus();
  });
}

export function buildUrlInputHTML(id, placeholder) {
  return `<div class="url-input-wrap">` +
    `<svg class="url-input-icon" width="14" height="14" aria-hidden="true"><use href="#icon-globe"/></svg>` +
    `<input class="url-input"${id ? ` id="${id}"` : ''} type="url" placeholder="${placeholder}" spellcheck="false" autocomplete="off">` +
    `</div>`;
}

export function buildEditHintHTML(extraClass, onclick) {
  return `<span class="edit-hint${extraClass ? ' ' + extraClass : ''}" onclick="${onclick}" aria-hidden="true" title="Click to edit">✏️</span>`;
}

export function closeOnClickOutside(inside, isOpen, close) {
  let swallowing = false;
  const swallow = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  window.addEventListener('pointerdown', e => {
    const onScrollbar = e.target === document.documentElement && e.clientX >= document.documentElement.clientWidth;
    swallowing = isOpen() && !onScrollbar && !e.target.closest(inside);
    if (swallowing) e.stopImmediatePropagation();
  }, true);
  window.addEventListener('mousedown', e => { if (swallowing) swallow(e); }, true);
  // Not on the press: what closing saves can redraw what's under the mouse, and Safari would drop the focus.
  window.addEventListener('pointerup', () => { if (swallowing && isOpen()) close(); }, true);
  // A click from the keyboard has a detail of 0.
  window.addEventListener('click', e => {
    if (swallowing && e.detail) swallow(e);
    swallowing = false;
  }, true);
}


export function buildTrashIconHTML() {
  return `<svg class="icon-trash"><use href="#icon-trash"/></svg>`;
}

export function buildDragHandleHTML({ hidden = false } = {}) {
  return hidden
    ? `<span class="drag-handle" aria-hidden="true">≡</span>`
    : `<span class="drag-handle" title="Drag to reorder" aria-label="Drag to reorder">≡</span>`;
}

let _dragGhostLayer = null;
function dragGhostLayer() {
  if (!_dragGhostLayer) {
    _dragGhostLayer = document.createElement('div');
    _dragGhostLayer.className = 'drag-ghost-layer';
  }
  return _dragGhostLayer;
}

// A body-parented fixed layer is occluded by a modal's top layer, so the ghost
// vanishes behind the dialog; re-parent the singleton into the dragged
// container's own top-layer host (open dialog or popover, else body). One drag at a time.
function hostDragGhostLayer(container) {
  const host = container.closest('dialog[open], :popover-open') || document.body;
  const layer = dragGhostLayer();
  if (layer.parentElement !== host) host.appendChild(layer);
  return layer;
}

// Native HTML5 drag never fires from touch, so the reorder handles that used it
// were dead on mobile; pointer events fix that. Needs `touch-action: none` on the
// handle (CSS) or a touch-drag scrolls the page instead of dragging.
export function makeReorderable(container, { handleSelector, itemSelector, onReorder, canDrop }) {
  if (!container) return;
  const THRESHOLD = 4, EDGE = 48, SPEED = 10;
  let fromEl = null, pointerId = null, dragging = false;
  let startX = 0, startY = 0, lastX = 0, lastY = 0, rafId = 0;
  let ghost = null, grabX = 0, grabY = 0;
  let dropLine = null, dropBeforeEl = null, hasDrop = false;

  // A transform-centered modal dialog is the fixed ghost-layer's containing block, so
  // ghost/drop-line positions are layer-relative, not viewport (body layer origin = 0,0).
  const layerOrigin = () => dragGhostLayer().getBoundingClientRect();

  const moveGhost = () => {
    if (!ghost) return;
    const o = layerOrigin();
    ghost.style.left = `${lastX - grabX - o.left}px`;
    ghost.style.top  = `${lastY - grabY - o.top}px`;
  };

  // iOS WebKit honors neither overscroll-behavior nor touch-action for the history
  // swipe; only preventing the (non-passive) touchmove keeps the page from sliding.
  const blockTouch = e => e.preventDefault();

  function refreshDrop() {
    const items = [...container.querySelectorAll(itemSelector)];
    const fromIdx = items.indexOf(fromEl);
    let gap = items.findIndex(it => {
      const r = it.getBoundingClientRect();
      return lastY < r.top + r.height / 2;
    });
    if (gap < 0) gap = items.length;
    const before = gap < items.length ? items[gap] : null;
    hasDrop = gap !== fromIdx && gap !== fromIdx + 1 && (!canDrop || canDrop(fromEl, before));
    if (!hasDrop) { if (dropLine) dropLine.hidden = true; return; }
    dropBeforeEl = before;
    const r = (dropBeforeEl || items[items.length - 1]).getBoundingClientRect();
    if (!dropLine) {
      dropLine = document.createElement('div');
      dropLine.className = 'drop-line';
      dragGhostLayer().appendChild(dropLine);
    }
    const o = layerOrigin();
    dropLine.style.left  = `${r.left - o.left}px`;
    dropLine.style.width = `${r.width}px`;
    dropLine.style.top   = `${(dropBeforeEl ? r.top : r.bottom) - 1 - o.top}px`;
    dropLine.hidden = false;
  }

  // The nearest scrollable ancestor, else the page (null) — the surface to
  // auto-scroll when a drag nears its edge.
  function scrollHost() {
    for (let n = fromEl?.parentElement; n; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
    }
    return null;
  }

  // A touch held at the edge stops firing pointermove, so edge-scroll runs on
  // its own frame loop off the last pointer position.
  function tick() {
    rafId = dragging ? requestAnimationFrame(tick) : 0;
    if (!dragging) return;
    const host = scrollHost();
    if (host) {
      const r = host.getBoundingClientRect();
      if (lastY < r.top + EDGE && host.scrollTop > 0) host.scrollTop -= SPEED;
      else if (lastY > r.bottom - EDGE)               host.scrollTop += SPEED;
    } else if (lastY < EDGE)                           scrollBy(0, -SPEED);
    else if (lastY > innerHeight - EDGE)              scrollBy(0,  SPEED);
    refreshDrop();
  }

  function stop(commit) {
    if (!fromEl) return;
    const doDrop = commit && dragging && hasDrop;
    const before = dropBeforeEl;
    if (dropLine) dropLine.hidden = true;
    fromEl.classList.remove('dragging');
    ghost?.remove(); ghost = null;
    if (doDrop) onReorder(fromEl, before);
    fromEl = null; pointerId = null; dragging = false; hasDrop = false;
    document.documentElement.classList.remove('reorder-dragging');
    document.removeEventListener('touchmove', blockTouch, { passive: false });
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  }

  container.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    const handle = e.target.closest(handleSelector);
    if (!handle || !container.contains(handle)) return;
    const item = handle.closest(itemSelector);
    if (!item) return;
    fromEl = item; pointerId = e.pointerId;
    startX = lastX = e.clientX; startY = lastY = e.clientY;
    handle.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('reorder-dragging');
    document.addEventListener('touchmove', blockTouch, { passive: false });
    e.preventDefault();
  });
  container.addEventListener('pointermove', e => {
    if (!fromEl || e.pointerId !== pointerId) return;
    lastX = e.clientX; lastY = e.clientY;
    if (!dragging) {
      if (Math.hypot(lastX - startX, lastY - startY) < THRESHOLD) return;
      dragging = true;
      const r = fromEl.getBoundingClientRect();
      grabX = lastX - r.left; grabY = lastY - r.top;
      ghost = fromEl.cloneNode(true);
      ghost.classList.add('drag-ghost');
      ghost.style.width = `${r.width}px`;
      hostDragGhostLayer(container).appendChild(ghost);
      fromEl.classList.add('dragging');
      rafId = requestAnimationFrame(tick);
    }
    e.preventDefault();
    refreshDrop();
    moveGhost();
  });
  container.addEventListener('pointerup',     e => { if (e.pointerId === pointerId) stop(true);  });
  container.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) stop(false); });
}
