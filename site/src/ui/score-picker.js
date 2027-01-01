'use strict';

// ─── Score picker ──────────────────────────────────────────────────────────────

import { MERGED_ID } from '../core/constants.js';
import { esc } from '../core/util.js';
import { parseRange } from '../engine/range.js';
import { state, getEditsWordlist } from '../data/state.js';
import { shownScope } from '../data/themes.js';
import { buildScoreBadgeHTML } from '../model/score-display.js';
import { positionPopover } from './components.js';
import { getEntriesScroller } from './rendering.js';
import { badgeWidthPx } from './entry-row.js';
import { seedFromWinnerRow, editBaselineFor, EntryPanel } from './entry-panel.js';

// Editable scopes are All Wordlists (edits route into My Edits) and My Edits itself;
// a foreign single-list scope is read-only — not ours to change.
export function scopeIsEditable() {
  const edits = getEditsWordlist();
  return shownScope() === MERGED_ID || (edits != null && shownScope() === edits);
}

export function scoreQuickPickable() {
  return scopeIsEditable();
}

// `hint` (the Alt+digit accelerator) counts up from 0 = lowest tier rather than
// matching the score's tens digit, so the mapping holds on any scale, not just ×10.
export function buildScoreOptions() {
  const opts = state.scoring
    .map(r => {
      const range = parseRange(r.input);
      return range ? { note: r.note || '', score: range.min } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);
  const n = opts.length;
  opts.forEach((o, i) => { const fromBottom = n - 1 - i; o.hint = fromBottom <= 9 ? fromBottom : null; });
  return opts;
}

export function optionForDigit(options, digit) {
  return options.find(o => o.hint === digit) || null;
}

function buildScoreOptionItemsHTML(options, activeIndex, idPrefix) {
  const colW = badgeWidthPx(Math.max(...options.map(o => String(o.score).length), 1));
  const html = options.map((o, i) => {
    const hint = o.hint != null ? `<span class="score-picker-hint">Alt+${o.hint}</span>` : '';
    return `<li id="${idPrefix}-${i}" class="score-picker-opt" role="option" data-i="${i}"`
      + ` aria-selected="${i === activeIndex}" title="${esc(o.note)}">`
      + `<span class="score-picker-badge">${buildScoreBadgeHTML(o.score)}</span>`
      + `<span class="score-picker-label">${esc(o.note)}</span>${hint}</li>`;
  }).join('');
  return { html, colW };
}

function commitRescore(scroller, wlEntry, score) {
  if (!scroller || !wlEntry || !Number.isFinite(score) || score < 0) return;
  const winnerIsEdits = getEditsWordlist() != null && wlEntry.wordlist === getEditsWordlist();
  const seed = seedFromWinnerRow(wlEntry, winnerIsEdits);
  // Re-applying the score already in place is a true no-op; bail before _onSave
  // so the table doesn't flash a rebuild for nothing.
  if (score === seed.score) return;
  scroller._onSave?.('rescore', editBaselineFor(seed), { raw: seed.entry, score, comment: seed.comment });
}

export function handleScoreDigitShortcut(digit) {
  if (ScorePicker.isOpen()) return ScorePicker.pickDigit(digit);
  if (EntryPanel.isOpen()) return EntryPanel.setScoreByDigit(digit);
  return getEntriesScroller()?.rescoreSelectionByDigit(digit) ?? false;
}

class ScoreOptionList {
  constructor(el, { idPrefix, ariaHost = el } = {}) {
    this.el = el;
    this.idPrefix = idPrefix;
    this.ariaHost = ariaHost;
    this.options = [];
    this.activeIndex = -1;
  }

  get length() { return this.options.length; }
  option(i) { return this.options[i]; }
  setOptions(options) { this.options = options; }

  // A between-tiers score rounds down to the next tier, not the nearest.
  indexForScore(score) {
    if (!Number.isFinite(score)) return -1;
    const i = this.options.findIndex(o => o.score <= score);
    return i < 0 ? this.options.length - 1 : i;
  }
  indexForDigit(digit) { return this.options.findIndex(o => o.hint === digit); }

  render(activeIndex = -1) {
    this.activeIndex = activeIndex;
    const { html, colW } = buildScoreOptionItemsHTML(this.options, activeIndex, this.idPrefix);
    this.el.innerHTML = html;
    this.el.style.setProperty('--badge-col', `${colW}px`);
  }

  setActive(i, scroll = true) {
    const clamped = Math.max(0, Math.min(this.options.length - 1, i));
    if (clamped === this.activeIndex) return;
    this.activeIndex = clamped;
    this.syncActive(scroll);
  }

  syncActive(scroll = true) {
    const lis = this.el.querySelectorAll('.score-picker-opt');
    lis.forEach((li, j) => {
      const on = j === this.activeIndex;
      li.classList.toggle('active', on);
      li.setAttribute('aria-selected', on);
    });
    if (this.activeIndex >= 0) {
      if (scroll) lis[this.activeIndex]?.scrollIntoView({ block: 'nearest' });
      this.ariaHost.setAttribute('aria-activedescendant', lis[this.activeIndex]?.id ?? '');
    } else {
      this.ariaHost.removeAttribute('aria-activedescendant');
    }
  }
}

// Offered only in the All Wordlists and My Edits scopes: there the clicked row
// holds the value a save writes, so the picked tier shows in place. A single-
// source scope would write the edit into My Edits while still showing the
// source's score — silently appearing to do nothing — so it uses the EntryPanel.
export const ScorePicker = (() => {
  let el = null;
  let list = null;
  let activeRow = null;
  let activeAnchor = null;
  let activeWlEntry = null;
  let activeScroller = null;
  let startIndex = 0;

  function ensureElement() {
    if (el) return el;
    el = document.createElement('ul');
    el.id = 'score-picker';
    el.className = 'score-listbox';
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', 'Set score');
    el.tabIndex = -1;
    el.setAttribute('hidden', '');
    el.addEventListener('click', e => {
      const opt = e.target.closest('.score-picker-opt');
      if (opt) commit(parseInt(opt.dataset.i, 10));
    });
    el.addEventListener('mousemove', e => {
      const opt = e.target.closest('.score-picker-opt');
      if (opt) list.setActive(parseInt(opt.dataset.i, 10), false);
    });
    document.body.appendChild(el);
    list = new ScoreOptionList(el, { idPrefix: 'score-picker-opt' });
    return el;
  }

  function isOpen() { return el && !el.hasAttribute('hidden'); }

  function open(wlEntry, rowEl, scroller, anchorEl) {
    EntryPanel.close();
    const options = buildScoreOptions();
    if (!options.length) { EntryPanel.open(wlEntry, rowEl, scroller, 'score'); return; }

    const picker = ensureElement();
    if (activeRow) activeRow.classList.remove('active');
    activeWlEntry = wlEntry;
    activeRow = rowEl;
    activeScroller = scroller;
    activeAnchor = anchorEl ?? rowEl;
    if (rowEl) rowEl.classList.add('active');

    list.setOptions(options);
    startIndex = list.indexForScore(wlEntry.score);
    list.render(startIndex);
    picker.removeAttribute('hidden');
    position();
    picker.focus();
    list.syncActive();

    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKeydown, true);
  }

  function close() {
    if (!el || el.hasAttribute('hidden')) return;
    el.setAttribute('hidden', '');
    if (activeRow) activeRow.classList.remove('active');
    activeRow = activeAnchor = activeWlEntry = activeScroller = null;
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onKeydown, true);
  }

  function commit(i) {
    const opt = list.option(i);
    const scroller = activeScroller, w = activeWlEntry;
    close();
    if (opt) commitRescore(scroller, w, opt.score);
  }

  function pickDigit(digit) {
    if (!isOpen()) return false;
    const i = list.indexForDigit(digit);
    if (i < 0) return false;
    commit(i);
    return true;
  }

  function onDocMouseDown(e) {
    if (!isOpen()) return;
    if (el.contains(e.target) || (activeAnchor && activeAnchor.contains(e.target))) {
      // The picker overlays its start option on the clicked badge, so a quick
      // second click there completes a native double-click; suppress its default
      // text selection so the score doesn't flash selected before the commit.
      e.preventDefault();
      return;
    }
    close();
  }

  function onKeydown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;   // Alt+digit is routed globally
    switch (e.key) {
      case 'Escape':    e.preventDefault(); close(); break;
      case 'ArrowDown': e.preventDefault(); list.setActive(list.activeIndex + 1); break;
      case 'ArrowUp':   e.preventDefault(); list.setActive(list.activeIndex - 1); break;
      case 'Home':      e.preventDefault(); list.setActive(0); break;
      case 'End':       e.preventDefault(); list.setActive(list.length - 1); break;
      case 'Enter':     e.preventDefault(); commit(list.activeIndex); break;
    }
  }

  function position() {
    if (window.matchMedia('(max-width: 759px)').matches) {
      el.style.top = '';
      el.style.left = '';
      return;
    }
    const anchorBadge = activeAnchor.querySelector('.score-badge') ?? activeAnchor;
    const optBadge = el.querySelectorAll('.score-picker-opt')[startIndex]?.querySelector('.score-badge');
    if (!optBadge) { positionPopover(el, activeAnchor, { placement: 'below', offset: 4 }); return; }
    const a = anchorBadge.getBoundingClientRect();
    const e = el.getBoundingClientRect();
    const b = optBadge.getBoundingClientRect();
    const pw = el.offsetWidth, ph = el.offsetHeight;
    let left = a.left - (b.left - e.left);
    let top  = a.top  - (b.top  - e.top);
    left = Math.max(8, Math.min(left, window.innerWidth  - 8 - pw));
    top  = Math.max(8, Math.min(top,  window.innerHeight - 8 - ph));
    el.style.left = left + 'px';
    el.style.top  = top + 'px';
  }

  return { open, close, isOpen, pickDigit };
})();

export class ScoreCombo {
  constructor(input, { onSubmit } = {}) {
    this.input = input;
    this.onSubmit = onSubmit;
    this.combo = input.closest('.score-combo');
    this.listEl = this.combo.querySelector('.score-combo-list');
    this.toggleBtn = this.combo.querySelector('.score-combo-toggle');
    this.list = new ScoreOptionList(this.listEl, { idPrefix: `${input.id}-opt`, ariaHost: input });
    this.list.setOptions(buildScoreOptions());
    this.opened = false;
    // Gates Enter: the highlight tracks the typed value, but Enter snaps to a tier
    // only after an arrow key — else a typed 55 in the ≥50 tier silently becomes 50.
    this.navigated = false;

    if (!this.list.length) { this.combo.classList.add('score-combo--bare'); return; }

    this.input.addEventListener('blur', () => this.close());
    this.input.addEventListener('input', () => this.onInput());
    this.input.addEventListener('keydown', e => this.onKeydown(e));
    // The chevron is the only pointer affordance that opens the list; a plain focus
    // (tab, Alt+digit, panel open) deliberately doesn't — don't re-add a focus opener.
    this.toggleBtn.addEventListener('mousedown', e => e.preventDefault());
    this.toggleBtn.addEventListener('click', () => {
      this.input.focus();
      this.opened ? this.close() : this.open();
    });
    // Keep focus in the input so an option click isn't pre-empted by a blur that
    // closes the list first.
    this.listEl.addEventListener('mousedown', e => e.preventDefault());
    this.listEl.addEventListener('click', e => {
      const li = e.target.closest('.score-picker-opt');
      if (li) this.pick(parseInt(li.dataset.i, 10));
    });
    this.listEl.addEventListener('mousemove', e => {
      const li = e.target.closest('.score-picker-opt');
      if (li) this.list.setActive(parseInt(li.dataset.i, 10), false);
    });
  }

  isOpen() { return this.opened; }
  get activeIndex() { return this.list.activeIndex; }

  open({ navigated = false } = {}) {
    if (this.opened || !this.list.length || this.input.disabled) return;
    this.opened = true;
    this.navigated = navigated;
    this.input.setAttribute('aria-expanded', 'true');
    this.toggleBtn.setAttribute('aria-expanded', 'true');
    this.listEl.hidden = false;
    this.list.render(this.list.indexForScore(parseInt(this.input.value, 10)));
    this.list.syncActive(true);
  }

  close() {
    if (!this.opened) return;
    this.opened = false;
    this.navigated = false;
    this.input.setAttribute('aria-expanded', 'false');
    this.toggleBtn.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    this.listEl.hidden = true;
  }

  onInput() {
    if (!this.opened) return;
    this.navigated = false;
    this.list.render(this.list.indexForScore(parseInt(this.input.value, 10)));
    this.list.syncActive(false);
  }

  onKeydown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;   // Alt+digit is routed globally
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!this.opened) this.open({ navigated: true });
        else this.navTo(this.activeIndex < 0 ? 0 : this.activeIndex + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (!this.opened) this.open({ navigated: true });
        else this.navTo(this.activeIndex < 0 ? this.list.length - 1 : this.activeIndex - 1);
        break;
      case 'Home': if (this.opened) { e.preventDefault(); this.navTo(0); } break;
      case 'End':  if (this.opened) { e.preventDefault(); this.navTo(this.list.length - 1); } break;
      case 'Enter':
        // While the list is open Enter stays in the picker (accept the arrowed tier,
        // else close keeping the typed value) — deliberately never the panel's save.
        e.preventDefault();
        if (this.opened) {
          if (this.navigated && this.activeIndex >= 0) this.pick(this.activeIndex);
          else this.close();
        } else {
          this.onSubmit?.();
        }
        break;
      // Escape: handled by EntryPanel.onKeydown (combo-close when open, else panel
      // close), deliberately not here — so don't add an Escape case.
    }
  }

  navTo(i) {
    this.navigated = true;
    this.list.setActive(i);
  }

  pick(i) {
    const opt = this.list.option(i);
    if (!opt) return;
    this.input.value = String(opt.score);
    this.close();
    // Drives the panel's preview/save wiring as a typed digit would; without it a
    // pick wouldn't refresh the preview or re-enable Save.
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
    this.input.focus();
  }
}
