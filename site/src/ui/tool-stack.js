'use strict';

// ─── Tool stack ───────────────────────────────────────────────────────────────
// Tools are catalog records ({ name, icon, category, desc, details, keywords,
// examples, params, kind, input, output, glyph?, run?, group?, isInert?, error? }).
// A filter or transform tool carries a `run`; a group tool carries a `group`.
//
// `isInert(params)` is an optional transparency gate: a tool that is a no-op
// for the given params (an empty Search query) reports `true` and
// `executePipeline` skips its row — so an empty search bar neither filters nor
// contributes a highlight lens.
//
// `kind` is 'filter' (keeps/drops an entry), 'transform' (emits 0+ new entries
// per input), or 'group' (clusters all input rows into GroupRow[] via `group`).
// It may instead be a `(params, allMode) => kind` function: such a tool reads
// the `✱` flag and decides its own all-mode kind, rather than a grouped row
// defaulting to 'group' (Caesar's all-mode is a transform when a shift is set).
// `input` / `output` each say what the row does with one side of the relation:
// `'highlight'` (the atom is shown and marked), `'plain'` (shown, unmarked), or
// `'hidden'` (no atom at all — the row shows only the other side). Default is
// `'plain'`. Either may be a `params => side` function, so read a side through
// the row (`inputHi()`/`outputHi()`), never off `def`: a function compared to
// `'highlight'` is silently false. `currentAtomCount` reads them to derive the
// static atom count; transforms also carry a relation `glyph`.
//
// An optional `async prepare(params, ctx)` runs once per stage, after every
// upstream stage has finished; its return value is handed to `run` in place of
// `params` (so a tool can compile a regex or pre-sort letters once instead of
// per row, or build an index over `ctx.input`). It must yield cooperatively
// for any non-trivial work — see docs/pipeline.md § Pipeline execution.
// Tools without a `prepare` get the normalized params object.
//
// `run(entry, prepared, wordlist)` is a per-row pure function — the system
// owns the outer loop, cooperative yielding, abort, atom construction, and
// chain bookkeeping. Filters return `null`/`false` (drop), `true` (keep), or a
// `Range[]` (keep + highlights). Transforms return `TransformOutput[]`, each
// `{ entry, coined?, inputHighlights?, outputHighlights? }` where `entry` is a
// string or `[string, score]` for a tool-synthesized entry not in the wordlist.

import { esc } from '../core/util.js';
import { showToast } from './toasts.js';
import { announce } from './announce.js';
import { keepFocus } from './focus.js';
import {
  TOOLS, groupColumnCSS, makeToolRow, toolAssets, isGroupOnly, hasAllToggle,
} from '../engine/tools.js';
import { MATCH_PARAM, isReplacing } from '../engine/tools/shared.js';
import { runOnWorker, preloadWorkerAsset, fetchWorkerRandomEntry } from './pipeline-worker.js';
import { resetPipelineProgress } from './entries-table.js';
import { takePrerolled, armDicePreroll } from './dice-preroll.js';
import { ToolIndex } from './tool-index.js';
import { ToolTip } from './tool-tip.js';
import { buildEmojiIconHTML } from './icons.js';
import { bumpPipelineVersion, setResultsStale } from '../data/state.js';
import {
  buildTextInputHTML, buildParamHTML, syncClearButton, setSegCtrlActive, syncRangeText,
  buildDragHandleHTML, makeReorderable, toggleChoiceMenu, positionPopover, onViewportMove,
} from './components.js';

// Router (URL persistence), the tool-row error popover, and help-popup
// reattachment all live in the rendering layer (still in boot.js). Injected so
// this view doesn't reach upward; boot() supplies them via configureToolStack.
let _navigate         = () => {};
let _showRowError     = () => {};
let _attachHelpPopups = () => {};

export function configureToolStack({ navigate, showRowError, attachHelpPopups }) {
  if (navigate)         _navigate = navigate;
  if (showRowError)     _showRowError = showRowError;
  if (attachHelpPopups) _attachHelpPopups = attachHelpPopups;
}

// A stack mutation re-runs the pipeline but doesn't touch the sources, so it
// bumps pipelineVersion$, not cacheVersion$ — the latter would needlessly rebuild
// the merged corpus. Going through the signal keeps this view off the rendering
// layer.
function repaintAfterStackChange() {
  ToolIndex.refresh();
  bumpPipelineVersion();
  _navigate();
}

export function mountGroupColumnStyle() {
  const css = groupColumnCSS();
  if (!css) return;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
}

// ─── Pipeline runtime ─────────────────────────────────────────────────────────

let _pipelineRunning = 0;
const _pipelineIdleWaiters = [];

// Resolves the next time no pipeline run is in flight. Used by the test bridge
// to await async runs triggered by keystroke / setStack before reading the DOM.
export function pipelineIdle() {
  if (_pipelineRunning === 0) return Promise.resolve();
  return new Promise(r => _pipelineIdleWaiters.push(r));
}

// Run the current stack against the active scope on the worker. Returns
// `{ rows, atomCount }` on completion, or `{ aborted: true }` if a newer call
// superseded this one. Callers drop their result on `aborted` rather than
// touching the scroller — the superseding caller will produce the next update.
//
// The slow-pipeline indicator is one global signal: a CSS animation-delay on
// .pipeline-running dims the results table when the whole run total crosses
// the threshold (not per-step — a long pipeline of individually-fast tools
// still trips it).
export async function runPipeline(stack, sort) {
  // A full re-run adopts the fresh corpus, so it flushes any refresh-on-consent pin
  // (a reproject deliberately does NOT — it re-derives the pinned result in place).
  setResultsStale(false);
  _pipelineRunning++;

  const panel = document.getElementById('entries-table-panel');
  panel?.classList.add('pipeline-running');
  resetPipelineProgress();   // fresh run starts on the indefinite spinner until its own progress arrives

  try {
    return await runOnWorker(stack, sort);
  } finally {
    _pipelineRunning--;
    // A superseded run settles while its successor is still in flight; clearing
    // the class then hides the spinner for the whole of a slow successor.
    if (_pipelineRunning === 0) {
      panel?.classList.remove('pipeline-running');
      armDicePreroll();
      const waiters = _pipelineIdleWaiters.splice(0);
      queueMicrotask(() => waiters.forEach(fn => fn()));
    }
  }
}

// ─── Tool-domain builders ───────────────────────────────────────────────────

export function buildFindReplaceCaretHTML(expanded, rowToken) {
  return `<button type="button" class="find-replace-caret" data-replace-row="${rowToken}"`
    + ` aria-expanded="${expanded}" title="Replace" aria-label="Replace">`
    + `<svg class="find-replace-caret-glyph" width="11" height="11" aria-hidden="true"><use href="#icon-chevron-right"/></svg></button>`;
}

export function buildPairListHTML(params, values, toolKey, rowToken) {
  const stringP = params.find(p => p.key === 'string');
  const symbolP = params.find(p => p.key === 'symbol');
  const strings = (values.string && values.string.length) ? values.string : [''];
  const n = Math.max(strings.length, (values.symbol || []).length, 1);
  let rows = '';
  for (let i = 0; i < n; i++) {
    const stringHTML = buildTextInputHTML(stringP, strings[i] || '', toolKey,
      ` data-row="${rowToken}" data-key="string" data-pair="${i}" aria-label="Rebus letters ${i + 1}"`);
    const symbolHTML = buildTextInputHTML(symbolP, (values.symbol || [])[i] || '', toolKey,
      ` data-row="${rowToken}" data-key="symbol" data-pair="${i}" data-symbol-suggest aria-label="Rebus symbol ${i + 1}"`);
    const remove = n > 1
      ? `<button type="button" class="rebus-pair-remove" data-row="${rowToken}" data-pair="${i}" title="Remove" aria-label="Remove replacement"><svg width="10" height="10"><use href="#icon-x"/></svg></button>`
      : '';
    const add = i === n - 1
      ? `<button type="button" class="rebus-pair-add" data-row="${rowToken}" title="Add replacement" aria-label="Add replacement"><svg width="13" height="13"><use href="#icon-plus"/></svg></button>`
      : '';
    rows += `<div class="rebus-pair">${stringHTML}<span class="rebus-arrow" aria-hidden="true">→</span>${symbolHTML}${remove}${add}</div>`;
  }
  return `<div class="rebus-pairs">${rows}</div>`;
}

const flipSideTitle = (side, label) => `Put the partner ${side === 'before' ? 'after' : 'before'} the ${label} word`;

// A flip only changes data-side, which CSS mirrors: rebuilding the row would drop
// focus from a half-typed term.
function buildTermSidesHTML(params, values, toolKey, wiringFn) {
  const lines = params.filter(p => p.type === 'side').map(sideP => {
    const termP = params.find(p => p.key === sideP.of);
    const side = values[sideP.key] === 'before' ? 'before' : 'after';
    const title = flipSideTitle(side, sideP.label);
    const input = buildTextInputHTML({ ...termP, placeholder: blankTermPlaceholder(termP, params, values) },
      values[termP.key], toolKey, wiringFn(termP));
    return `<div class="term-side" data-side="${side}">`
      + `<div class="term-side-sum"><span class="term-side-word">${esc(sideP.label)}<span class="term-side-noun"> word</span></span>`
      + `<span class="term-side-plus" aria-hidden="true">+</span>`
      + `<span class="tool-row-param tool-row-param-text">${input}</span></div>`
      + `<button type="button" class="term-side-flip"${wiringFn(sideP)} title="${esc(title)}" aria-label="${esc(title)}">`
      + `<svg width="14" height="14" aria-hidden="true"><use href="#icon-swap"/></svg></button></div>`;
  });
  return `<div class="term-sides">${lines.join('')}</div>`;
}

function blankTermPlaceholder(termP, params, values) {
  const other = params.find(p => p.type === 'side' && p.of !== termP.key);
  return (values[other?.of] || '').trim() || termP.placeholder;
}

function syncTermPlaceholders(rowEl, row) {
  for (const input of rowEl?.querySelectorAll('.term-side input') ?? []) {
    const termP = row.def.params.find(p => p.key === input.dataset.key);
    input.placeholder = blankTermPlaceholder(termP, row.def.params, row.params);
  }
}

const NAMED_PARAM_TYPES = [undefined, 'number', 'range'];
function paramWiring(def, p, rowToken) {
  const side = def.params.find(s => s.type === 'side' && s.of === p.key);
  const label = side ? `Partner for the ${side.label} word` : `${def.name} ${(p.label || p.key).toLowerCase()}`;
  const name = NAMED_PARAM_TYPES.includes(p.type) ? ` aria-label="${esc(label)}"` : '';
  return ` data-row="${rowToken}" data-key="${p.key}"${name}`;
}

export function buildToolRowPartsHTML(params, values, toolKey, wiringFn, opts = {}) {
  if (params.some(p => p.type === 'side')) {
    return { caret: '', main: buildTermSidesHTML(params, values, toolKey, wiringFn), asides: '', replace: '' };
  }
  if (params.some(p => p.repeat)) {
    return { caret: '', main: buildPairListHTML(params, values, toolKey, opts.rowToken), asides: '', replace: '' };
  }
  const asideEls = [];
  const replaceAsideEls = [];
  let main = '';
  let caret = '';
  let replace = '';
  let frPattern = null, frReplace = null;
  if (opts.findReplace) {
    frPattern = params.find(p => p.type !== 'checkbox' && p.key !== 'replace');
    frReplace = params.find(p => p.key === 'replace');
    if (frPattern && frReplace) {
      caret = buildFindReplaceCaretHTML(!!opts.expanded, opts.rowToken);
      const patternInput = buildTextInputHTML(frPattern, values?.[frPattern.key], toolKey, wiringFn(frPattern));
      main = `<span class="tool-row-param tool-row-param-text">${patternInput}</span>`;
    } else {
      frPattern = frReplace = null;
    }
  }
  for (const p of params) {
    if (p === frPattern || p === frReplace) continue;
    const html = buildParamHTML(p, values?.[p.key], toolKey, wiringFn(p));
    if (frReplace && p.replaceScoped) replaceAsideEls.push(html);
    else if (p.type === 'checkbox') asideEls.push(html);
    else if (!main) main = html;
    else asideEls.push(html);
  }
  if (frReplace) {
    const replaceInput = buildTextInputHTML(frReplace, values?.[frReplace.key], toolKey, wiringFn(frReplace));
    const replaceAsides = replaceAsideEls.length ? `<div class="tool-row-asides">${replaceAsideEls.join('')}</div>` : '';
    replace = `<div class="tool-row-replace"${opts.expanded ? '' : ' hidden'}>`
      + `<span class="tool-row-param tool-row-param-text">${replaceInput}</span>${replaceAsides}</div>`;
  }
  const asides = asideEls.length ? `<div class="tool-row-asides">${asideEls.join('')}</div>` : '';
  return { caret, main, asides, replace };
}

export const SymbolSuggest = (() => {
  let el = null, activeInput = null;
  const CIRCLED = [
    ...Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x24B6 + i)),   // Ⓐ..Ⓩ
    String.fromCodePoint(0x24EA),                                                // ⓪
    ...Array.from({ length: 9 }, (_, i) => String.fromCodePoint(0x2460 + i)),    // ①..⑨
  ];
  const SYMBOLS = ['@', '#', '$', '%', '&', '*', '+', '=', '~', '^', '!', '?', '/', '|', '<', '>', '(', ')'];

  const place = () => positionPopover(el, activeInput, { placement: 'below' });

  function ensure() {
    if (el) return el;
    el = document.createElement('div');
    el.className = 'popup-help symbol-suggest';
    el.innerHTML = `<div class="symbol-grid">`
      + [...SYMBOLS, ...CIRCLED].map(s => `<button type="button" class="symbol-cell" data-symbol="${esc(s)}">${esc(s)}</button>`).join('')
      + `</div>`;
    // Keep the symbol input focused on click — otherwise blur closes the popover
    // before the symbol click lands and nothing is inserted.
    el.addEventListener('mousedown', e => e.preventDefault());
    el.addEventListener('click', (e) => {
      const cell = e.target.closest('.symbol-cell');
      if (!cell || !activeInput) return;
      activeInput.value = cell.dataset.symbol;
      syncClearButton(activeInput);
      activeInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    document.body.appendChild(el);
    onViewportMove(el, () => { if (activeInput) place(); });
    return el;
  }

  return {
    open(input) {
      activeInput = input;
      ensure().classList.add('open');
      place();
    },
    close() {
      el?.classList.remove('open');
      activeInput = null;
    },
  };
})();

// Renders for every filter-CAPABLE tool, graying out when params currently make the
// row a transform. Gating on kind() instead reads cleaner but rebuilds the row
// mid-keystroke, dropping the search bar's focus.
function invertOptsFor(row, rowToken) {
  const def = TOOLS[row.tool];
  if (def.kind !== 'filter' && typeof def.kind !== 'function') return null;
  return { rowToken, active: row.inverted(), canInvert: row.kind() === 'filter' };
}

function reverseOptsFor(row, rowToken) {
  const def = TOOLS[row.tool];
  if (!def.reversible) return null;
  return { rowToken, active: row.reversed(), name: def.name, reverseName: def.reverseName };
}

function labelDefFor(row, def) {
  return { icon: def.icon, name: row.name(), shortName: def.shortName };
}

export function buildSearchBarHTML() {
  const row = ToolStack.getSearchBarRow();
  // `bar`, not a numeric index: the bar's DOM persists across rerenderRows, so
  // a baked-in index would silently point at the wrong row once tools are
  // added above it, routing search input into another row's params.
  const parts = buildToolRowPartsHTML(TOOLS.search.params, row.params, 'search',
    p => paramWiring(TOOLS.search, p, 'bar') + (p.key === 'pattern' ? ' title="Search (Alt-S)"' : ''),
    { findReplace: true, rowToken: 'bar', expanded: ToolStack.isRowExpanded('bar') });
  const label = buildToolLabelHTML(labelDefFor(row, TOOLS.search));
  const invert = buildInvertButtonHTML(invertOptsFor(row, 'bar'));
  const solo = ToolStack.getUserStack().length === 0 ? ' solo' : '';
  const inverted = row.inverted() ? ' inverted' : '';
  return `<div class="search-bar${solo}${inverted}" role="group" aria-label="${esc(row.name())}">
      ${buildDragHandleHTML({ hidden: true })}
      ${label}
      ${parts.caret}
      ${parts.main}
      ${parts.asides}
      ${invert}
      <span class="tool-row-remove-placeholder" aria-hidden="true"></span>
      ${parts.replace}
    </div>`;
}

// Inline icon + name pair used everywhere a tool is named.
export function buildToolLabelHTML({ icon, name, shortName }) {
  const nameHTML = shortName
    ? `${esc(shortName)}<span class="tool-row-name-rest">${esc(name.slice(shortName.length))}</span>` : esc(name);
  return `<span class="tool-label"><span class="icon tool-row-icon"><span class="tool-row-icon-glyph">${icon.startsWith('<svg') ? icon : buildEmojiIconHTML(icon)}</span></span> `
    + `<span class="tool-row-name">${nameHTML}</span></span>`;
}

export function invertTooltip({ canInvert }) {
  if (!canInvert) return 'Inverting needs a filter — clear the replacement';
  return 'Exclude matches';
}

function buildInvertButtonHTML(invert) {
  if (!invert) return '';
  const { rowToken, active, canInvert } = invert;
  const title = invertTooltip({ canInvert });
  const cls = ['tool-row-invert'];
  if (active) cls.push('active');
  if (!canInvert) cls.push('disabled');
  return `<button type="button" class="${cls.join(' ')}" data-invert="${rowToken}"`
    + ` aria-pressed="${active}" aria-disabled="${!canInvert}"`
    + ` title="${esc(title)}" aria-label="Exclude matches">`
    + `<svg width="14" height="14" aria-hidden="true"><use href="#icon-ban"/></svg></button>`;
}

export function reverseTooltip({ active, name, reverseName }) {
  return `Switch to ${active ? name : reverseName}`;
}

function buildReverseButtonHTML(reverse) {
  if (!reverse) return '';
  const { rowToken, active, reverseName } = reverse;
  const title = reverseTooltip(reverse);
  const cls = ['tool-row-reverse'];
  if (active) cls.push('active');
  return `<button type="button" class="${cls.join(' ')}" data-reverse="${rowToken}"`
    + ` aria-pressed="${active}"`
    + ` title="${esc(title)}" aria-label="${esc(reverseName)}">`
    + `<svg width="14" height="14" aria-hidden="true"><use href="#icon-swap"/></svg></button>`;
}

export function allModeTooltip({ blocked, active }) {
  if (active) return 'Show one';
  if (blocked) return 'Only one ✱ tool at a time';
  return 'Show all';
}

export const ToolStack = (() => {
  // The user's pipeline. The last row is always the permanent Search bar —
  // rendered with .search-bar chrome, undeletable; user tools sit above it.
  let stack = [makeToolRow('search')];

  // The permanent Search bar (always the last row) and the user tools above
  // it. getStack() is the full pipeline — what the executor and URL consume.
  function getSearchBarRow() { return stack[stack.length - 1]; }
  function getUserStack() { return stack.slice(0, -1); }

  function isRowExpanded(token) {
    const row = token === 'bar' ? getSearchBarRow() : stack[token];
    return !!row && isReplacing(row.params);
  }

  function toggleMatchModeMenu(btn) {
    const wrap = btn.closest('.tool-row-match');
    toggleChoiceMenu(btn, {
      choices: MATCH_PARAM.choices, current: wrap.dataset.mode, anchor: wrap,
      onPick: mode => {
        const box = wrap.querySelector('input[type="checkbox"]');
        const token = box.dataset.row;
        const row = token === 'bar' ? getSearchBarRow() : stack[parseInt(token, 10)];
        const choice = MATCH_PARAM.choices.find(c => c.value === mode);
        if (!row || !choice) return;
        wrap.dataset.mode = mode;
        wrap.querySelector('.choice-label').textContent = choice.label;
        box.checked = true;
        row.params.mode = mode;
        row._error = null;
        bumpPipelineVersion();
        _navigate();
      },
    });
  }

  function buildRowHTML(idx, row) {
    // The last row is the permanent Search bar — its own chrome, no remove
    // button (undeletable). Everything above it is an ordinary tool row.
    if (idx === stack.length - 1) return buildSearchBarHTML();
    const tool = row.def;
    const parts = buildToolRowPartsHTML(tool.params, row.params, row.tool,
      p => paramWiring(tool, p, idx),
      { findReplace: !!tool.findReplace, rowToken: idx, expanded: isRowExpanded(idx) });
    let main = parts.main;
    if (hasAllToggle(tool)) main = decorateMainWithAllToggle(main, idx, row);
    const remove = `<button type="button" class="tool-row-remove" data-remove="${idx}" title="Remove" aria-label="Remove ${esc(tool.name)}"><svg width="12" height="12"><use href="#icon-x"/></svg></button>`;
    const errBtn = `<button type="button" class="icon tool-row-error-btn" data-error-row="${idx}" aria-label="Tool error" hidden>⚠️</button>`;
    const invert = buildInvertButtonHTML(invertOptsFor(row, idx));
    const reverse = buildReverseButtonHTML(reverseOptsFor(row, idx));
    const inverted = row.inverted() ? ' inverted' : '';
    return `<div class="tool-row${inverted}" role="group" aria-label="${esc(row.name())}" data-tool="${esc(row.tool)}">
      ${buildDragHandleHTML()}
      ${buildToolLabelHTML(labelDefFor(row, tool))}
      ${parts.caret}
      ${main}
      ${tool.dice ? withDice(parts.asides, idx) : parts.asides}
      ${errBtn}
      ${invert}
      ${reverse}
      ${remove}
      ${parts.replace}
    </div>`;
  }

  function decorateMainWithAllToggle(mainHTML, rowIdx, row) {
    const active = !!row.grouped;
    const blocked = !active && stack.some(r => r !== row && r.grouped);
    const wrapClasses = `clearable-input has-all-toggle${active ? ' all-on' : ''}`;
    const toggle = buildAllToggleHTML(rowIdx, active, blocked);
    let html = mainHTML
      .replace('<span class="clearable-input">', `<span class="${wrapClasses}">`)
      .replace('</span></span>', `${toggle}</span></span>`);
    if (active) {
      html = html.replace(/placeholder="[^"]*"/, 'placeholder="all"')
                 .replace(/value="[^"]*"/, 'value=""');
    }
    return html;
  }

  function withDice(asidesHTML, rowIdx) {
    const btn = `<button type="button" class="tool-row-dice" data-dice="${rowIdx}" title="Random entry" aria-label="Random entry">🎲</button>`;
    return asidesHTML
      ? asidesHTML.replace('<div class="tool-row-asides">', `<div class="tool-row-asides">${btn}`)
      : `<div class="tool-row-asides">${btn}</div>`;
  }

  let diceRoll = null;
  async function rollDice(row) {
    const roll = diceRoll = { row };
    const display = takePrerolled(stack.indexOf(row)) ?? await fetchWorkerRandomEntry();
    // A later click or a keystroke replaces the roll; its answer must not land too.
    if (!display || diceRoll !== roll || !stack.includes(row)) return;
    diceRoll = null;
    row.params[row.def.dice] = display;
    row._error = null;
    rerenderRows();
    bumpPipelineVersion();
    _navigate();
  }

  function applyAllModeButtonState(btn, { blocked, active }) {
    btn.classList.toggle('active', !!active);
    btn.classList.toggle('disabled', !!blocked);
    const title = allModeTooltip({ blocked, active });
    btn.title = title;
    btn.setAttribute('aria-pressed', String(!!active));
    btn.setAttribute('aria-disabled', String(!!blocked));
  }

  function buildAllToggleHTML(rowIdx, active, blocked) {
    const cls = ['tool-row-all-toggle'];
    if (active) cls.push('active');
    if (blocked) cls.push('disabled');
    const title = allModeTooltip({ blocked, active });
    return `<button type="button" class="${cls.join(' ')}" data-all-toggle="${rowIdx}"`
      + ` title="${esc(title)}" aria-pressed="${active}" aria-disabled="${blocked}" aria-label="Show all">`
      + `<span class="ast-glyph" aria-hidden="true">✱</span></button>`;
  }

  // Used by mountPanel for the initial render. Mutations after that
  // re-render the user tool rows via rerenderRows, which leaves the Search
  // bar's DOM in place. The hover insertion cursor is purely transient and
  // lives only in the DOM, so it's not serialized here.
  function buildRowsHTML() {
    return stack.map((row, idx) => buildRowHTML(idx, row)).join('');
  }

  function buildHTML() {
    return `<div id="tool-stack">${buildRowsHTML()}</div>`;
  }

  function stackEl() { return document.getElementById('tool-stack'); }
  function panelEl() { return document.getElementById('detail-panel'); }

  function rowEls() {
    const e = stackEl();
    if (!e) return [];
    return Array.from(e.querySelectorAll('.tool-row'));
  }

  function focusRowInput(idx) {
    rowEls()[idx]?.querySelector('input[type="text"], input[type="number"]')?.focus();
  }

  function flashRow(idx) {
    rowEls()[idx]?.classList.add('flash');
  }

  const hasAllMode = () => stack.some(r => r.grouped);
  const canAdd = toolKey => !(isGroupOnly(TOOLS[toolKey]) && hasAllMode());

  function searchBarEl() { return panelEl()?.querySelector('.search-bar'); }
  function removeInsertCursor() { document.querySelector('.tool-stack-cursor')?.remove(); }

  // Hovering a favorite shows a .tool-stack-cursor — an insertion caret
  // at the seam where the click will drop the tool: between the last user
  // tool row and the permanent Search bar, or the top of the stack when no
  // user tools exist yet. Parented in .search-bar, absolutely positioned so
  // it adds zero vertical space. Every click appends, so there's nothing
  // destructive to preview — the cursor is the whole hover affordance.
  function showInsertCursor() {
    const sbar = searchBarEl();
    if (sbar && !sbar.querySelector('.tool-stack-cursor')) {
      const cursor = document.createElement('div');
      cursor.className = 'tool-stack-cursor';
      sbar.appendChild(cursor);
    }
  }

  // Rebuilds the user tool rows from `stack`, leaving the permanent Search
  // bar's DOM in place — so its input focus and the sort toolbar mounted
  // inside it survive a tool add/remove. Help popups are then re-attached,
  // since a rebuilt tool row gets fresh input anchors. A full re-render
  // (which does rebuild the bar) happens only via mountPanel.
  function rerenderRows() {
    const e = stackEl();
    if (!e) return;
    removeInsertCursor();
    ToolTip.hide();
    const bar = e.querySelector('.search-bar');
    const userStack = getUserStack();
    keepFocus(e, () => {
      e.querySelectorAll('.tool-row').forEach(r => r.remove());
      userStack.forEach((row, i) => {
        const tmp = document.createElement('div');
        tmp.innerHTML = buildRowHTML(i, row);
        e.insertBefore(tmp.firstElementChild, bar);
      });
      _attachHelpPopups();
    }, () => document.querySelector('.tool-bar-open'));
    bar?.classList.toggle('solo', userStack.length === 0);
    refreshRowMarks();
  }

  // Counterpart to rerenderRows for when a reorder changes which row *is* the
  // bar (a Search row dropped below it): rerenderRows preserves the bar's DOM in
  // place, so reusing it here would leave a stale bar plus a duplicate tool row.
  function rerenderAll() {
    const e = stackEl();
    if (!e) return;
    removeInsertCursor();
    ToolTip.hide();
    e.innerHTML = buildRowsHTML();
    _attachHelpPopups();
    refreshRowMarks();
  }

  function add(toolKey) {
    if (!TOOLS[toolKey]) return;
    if (!canAdd(toolKey)) return;
    const idx = stack.length - 1;            // insert just above the Search bar
    const row = makeToolRow(toolKey);
    stack.splice(idx, 0, row);
    for (const asset of toolAssets(row.def, row.params)) preloadWorkerAsset(asset);
    rerenderRows();
    focusRowInput(idx);
    flashRow(idx);
    repaintAfterStackChange();
  }

  function moveQueryTo(token, toolKey, params) {
    if (!TOOLS[toolKey]) return;
    const row = makeToolRow(toolKey, { ...params });
    let idx;
    if (token === 'bar') {
      idx = stack.length - 1;
      stack.splice(idx, 0, row);
      getSearchBarRow().params.pattern = '';
      // rerenderRows keeps the bar's DOM, so its input has to be emptied here.
      const barInput = searchBarEl()?.querySelector('input[data-key="pattern"]');
      if (barInput) { barInput.value = ''; syncClearButton(barInput); }
    } else {
      idx = parseInt(token, 10);
      if (!(idx >= 0 && idx < stack.length - 1)) return;
      stack.splice(idx, 1, row);
    }
    for (const asset of toolAssets(row.def, row.params)) preloadWorkerAsset(asset);
    rerenderRows();
    focusRowInput(idx);
    flashRow(idx);
    repaintAfterStackChange();
  }

  function removeAt(idx) {
    // The permanent Search bar (last row) is undeletable.
    if (idx < 0 || idx >= stack.length - 1) return;
    stack.splice(idx, 1);
    rerenderRows();
    repaintAfterStackChange();
  }

  function toggleAllMode(idx) {
    const row = stack[idx];
    if (!row || !hasAllToggle(row.def)) return;
    const turningOn = !row.grouped;
    if (turningOn && stack.some(r => r !== row && r.grouped)) return;
    row.grouped = turningOn;
    const rowEl = rowEls()[idx];
    const wrap = rowEl?.querySelector('.clearable-input.has-all-toggle');
    const btn = rowEl?.querySelector('.tool-row-all-toggle');
    if (wrap && btn) {
      applyAllModeButtonState(btn, { blocked: false, active: turningOn });
      wrap.classList.toggle('all-on', turningOn);
      const input = wrap.querySelector('input');
      const firstParam = row.def.params[0];
      if (input && firstParam) {
        if (turningOn) {
          input.placeholder = 'all';
          input.value = '';
        } else {
          input.placeholder = firstParam.placeholder || '';
          input.value = row.params[firstParam.key] || '';
        }
        syncClearButton(input);
      }
    }
    syncInvertState(rowEl, row);
    refreshOtherAllToggles(idx);
    repaintAfterStackChange();
  }

  function toggleInvert(token) {
    const row = token === 'bar' ? getSearchBarRow() : stack[parseInt(token, 10)];
    if (!row || row.kind() !== 'filter') return;
    row.invert = !row.invert;
    // searchBarEl, not rowEls()[last]: rowEls() is the user tool rows only — the bar
    // isn't in it, so an index lookup silently repaints the wrong row or nothing.
    syncInvertState(token === 'bar' ? searchBarEl() : rowEls()[parseInt(token, 10)], row);
    repaintAfterStackChange();
  }

  function toggleReverse(token) {
    const row = stack[parseInt(token, 10)];
    if (!row || !row.def.reversible) return;
    row.reverse = !row.reverse;
    rerenderRows();   // the label's icon+name and the button state both change
    repaintAfterStackChange();
  }

  // The clear below is load-bearing, not a stray side effect: a replacement typed (or
  // ✱ switched on) moves the row out of filter kind, and the flag left behind would
  // encode a `not` into a shared URL that no stage honors.
  function syncInvertState(rowEl, row) {
    const canInvert = row.kind() === 'filter';
    if (!canInvert) row.invert = false;
    const on = row.inverted();
    rowEl?.classList.toggle('inverted', on);
    const btn = rowEl?.querySelector('.tool-row-invert');
    if (!btn) return;
    const title = invertTooltip({ canInvert });
    btn.classList.toggle('active', on);
    btn.classList.toggle('disabled', !canInvert);
    btn.title = title;
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-disabled', String(!canInvert));
  }

  function refreshOtherAllToggles(skipIdx) {
    const groupTaken = hasAllMode();
    rowEls().forEach((el, i) => {
      if (i === skipIdx) return;
      const otherBtn = el.querySelector('.tool-row-all-toggle');
      if (!otherBtn) return;
      const otherRow = stack[i];
      applyAllModeButtonState(otherBtn, {
        blocked: !otherRow.grouped && groupTaken,
        active: !!otherRow.grouped,
      });
    });
  }

  // The Search bar is pinned as the last row — clamp both indices out of its slot.
  function reorderAt(fromIdx, toIdx) {
    const lastUser = stack.length - 1;
    if (fromIdx === toIdx ||
        fromIdx < 0 || fromIdx >= lastUser ||
        toIdx < 0 || toIdx >= lastUser) return;
    const [row] = stack.splice(fromIdx, 1);
    stack.splice(toIdx, 0, row);
    rerenderRows();
    repaintAfterStackChange();
  }

  // The pushed row becomes the new last row and so the new bar — gated to Search
  // rows so the last row stays a Search bar and the bar stays permanent.
  function moveBelowBar(fromIdx) {
    const row = stack[fromIdx];
    if (!row || row.tool !== 'search') return;
    stack.splice(fromIdx, 1);
    stack.push(row);
    rerenderAll();
    repaintAfterStackChange();
  }

  function init() {
    const p = panelEl();
    p?.addEventListener('click', (e) => {
      const modeBtn = e.target.closest('.tool-row-match .choice-arrow');
      if (modeBtn) {
        e.stopPropagation();
        toggleMatchModeMenu(modeBtn);
        return;
      }
      const errBtn = e.target.closest('.tool-row-error-btn[data-error-row]');
      if (errBtn) {
        e.stopPropagation();
        const idx = parseInt(errBtn.dataset.errorRow, 10);
        const msg = stack[idx]?._error || '';
        _showRowError(errBtn, msg);
        return;
      }
      const removeBtn = e.target.closest('.tool-row-remove[data-remove]');
      if (removeBtn) {
        removeAt(parseInt(removeBtn.dataset.remove, 10));
        return;
      }
      const addPair = e.target.closest('.rebus-pair-add[data-row]');
      if (addPair) {
        const idx = parseInt(addPair.dataset.row, 10);
        const row = stack[idx];
        if (row) {
          (row.params.string ||= ['']).push('');
          (row.params.symbol ||= ['']).push('');
          rerenderRows();
          stackEl()?.querySelectorAll('.tool-row')[idx]?.querySelector('.rebus-pair:last-child input[data-key="string"]')?.focus();
          bumpPipelineVersion(); _navigate();
        }
        return;
      }
      const removePair = e.target.closest('.rebus-pair-remove[data-row]');
      if (removePair) {
        const row = stack[parseInt(removePair.dataset.row, 10)];
        const i = parseInt(removePair.dataset.pair, 10);
        if (row) {
          (row.params.string || []).splice(i, 1);
          (row.params.symbol || []).splice(i, 1);
          rerenderRows();
          bumpPipelineVersion(); _navigate();
        }
        return;
      }
      const diceBtn = e.target.closest('.tool-row-dice[data-dice]');
      if (diceBtn) {
        const row = stack[parseInt(diceBtn.dataset.dice, 10)];
        if (row) rollDice(row);
        return;
      }
      const allBtn = e.target.closest('.tool-row-all-toggle[data-all-toggle]');
      if (allBtn) {
        if (allBtn.classList.contains('disabled')) return;
        toggleAllMode(parseInt(allBtn.dataset.allToggle, 10));
        return;
      }
      const flipBtn = e.target.closest('.term-side-flip[data-row]');
      if (flipBtn) {
        const row = stack[parseInt(flipBtn.dataset.row, 10)];
        if (!row) return;
        const { key } = flipBtn.dataset;
        const side = row.params[key] === 'before' ? 'after' : 'before';
        row.params[key] = side;
        flipBtn.closest('.term-side').dataset.side = side;
        flipBtn.title = flipSideTitle(side, row.def.params.find(p => p.key === key).label);
        flipBtn.setAttribute('aria-label', flipBtn.title);
        row._error = null;
        bumpPipelineVersion();
        _navigate();
        return;
      }
      const segBtn = e.target.closest('.tool-row-param[data-row] .seg-btn');
      if (segBtn) {
        const host = segBtn.closest('.tool-row-param[data-row]');
        const token = host.dataset.row;
        const row = token === 'bar' ? getSearchBarRow() : stack[parseInt(token, 10)];
        const pick = segBtn.dataset.val;
        if (!row || row.params[host.dataset.key] === pick) return;
        row.params[host.dataset.key] = pick;
        setSegCtrlActive(segBtn.parentElement, segBtn);
        row._error = null;
        bumpPipelineVersion();
        _navigate();
        return;
      }
      const reverseBtn = e.target.closest('.tool-row-reverse[data-reverse]');
      if (reverseBtn) {
        toggleReverse(reverseBtn.dataset.reverse);
        return;
      }
      const invertBtn = e.target.closest('.tool-row-invert[data-invert]');
      if (invertBtn) {
        if (!invertBtn.classList.contains('disabled')) toggleInvert(invertBtn.dataset.invert);
        return;
      }
      const caret = e.target.closest('.find-replace-caret[data-replace-row]');
      if (caret) {
        const token = caret.dataset.replaceRow;
        const row = token === 'bar' ? getSearchBarRow() : stack[parseInt(token, 10)];
        if (!row) return;
        const expanding = !isRowExpanded(token);
        caret.setAttribute('aria-expanded', String(expanding));
        const rowEl = caret.closest('.tool-row, .search-bar');
        const wrap = rowEl.querySelector('.tool-row-replace');
        wrap.hidden = !expanding;
        const replaceInput = wrap.querySelector('input');
        if (expanding) {
          row.params.replace = replaceInput.value;
          replaceInput.focus();
        } else {
          delete row.params.replace;
        }
        rowEl.querySelector(':scope > .tool-label .tool-row-name').textContent = row.name();
        rowEl.setAttribute('aria-label', row.name());
        syncInvertState(rowEl, row);
        bumpPipelineVersion();
        _navigate();
        return;
      }
    });
    p?.addEventListener('input', (e) => {
      const input = e.target.closest('input[data-row]');
      if (!input) return;
      const rowAttr = input.dataset.row;
      const row = rowAttr === 'bar' ? getSearchBarRow() : stack[parseInt(rowAttr, 10)];
      if (!row) return;
      if (diceRoll?.row === row) diceRoll = null;
      const key = input.dataset.key;
      const matchBox = input.closest('.tool-row-match');
      if (input.dataset.pair !== undefined) {
        (row.params[key] ||= [])[parseInt(input.dataset.pair, 10)] = input.value;
      } else if (matchBox && input.type === 'checkbox') {
        // The wrapper's data-mode is the toggle's memory: checking the box
        // enables whatever mode the menu last showed. Reading params here
        // instead would enable a mode other than the one displayed.
        row.params[key] = input.checked ? matchBox.dataset.mode : '';
      } else if (input.type === 'checkbox') {
        const v = input.dataset.value;
        row.params[key] = v ? (input.checked ? v : '') : input.checked;
      } else if (input.type === 'range' && input.dataset.rangeValues) {
        const values = input.dataset.rangeValues.split(',');
        const before = row.params[key];
        row.params[key] = values[parseInt(input.value, 10)] || '';
        if (row.grouped && stack.some(r => r !== row && r.grouped)) {
          row.params[key] = before;
          input.value = values.indexOf(before);
          showToast(allModeTooltip({ blocked: true }));
          return;
        }
        syncRangeText(input);
        refreshOtherAllToggles(stack.indexOf(row));
      } else {
        row.params[key] = input.value;
      }
      // Drop the edited row's async error — it described the old input. The ⚠ mark
      // itself repaints reactively off the bumpPipelineVersion() below.
      row._error = null;
      syncInvertState(input.closest('.tool-row, .search-bar'), row);
      syncTermPlaceholders(input.closest('.tool-row'), row);
      bumpPipelineVersion();
      _navigate();
    });
    p?.addEventListener('focusin', (e) => {
      if (e.target.closest('input[data-symbol-suggest]')) SymbolSuggest.open(e.target);
    });
    p?.addEventListener('focusout', (e) => {
      if (e.target.closest('input[data-symbol-suggest]')) SymbolSuggest.close();
    });
    p?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && e.target.closest('input[data-symbol-suggest]')) SymbolSuggest.close();
    });

    makeReorderable(p, {
      handleSelector: '.drag-handle:not([aria-hidden])',
      // The bar is a drop target (so a Search row can land below it) but never a
      // drag source — safe only because its handle is aria-hidden, set elsewhere.
      itemSelector:   '.tool-row, .search-bar',
      canDrop: (fromEl, beforeEl) => {
        if (beforeEl) return true;
        const idx = rowEls().indexOf(fromEl);
        return idx >= 0 && stack[idx]?.tool === 'search';
      },
      onReorder: (fromEl, beforeEl) => {
        const rows = rowEls();
        const fromIdx = rows.indexOf(fromEl);
        if (fromIdx < 0) return;
        if (!beforeEl) { moveBelowBar(fromIdx); return; }
        let toIdx = beforeEl.classList.contains('search-bar') ? rows.length : rows.indexOf(beforeEl);
        if (toIdx < 0) return;
        if (toIdx > fromIdx) toIdx--;
        reorderAt(fromIdx, toIdx);
      },
    });
  }

  // setStack replaces the internal stack without animation or URL roundtrip —
  // used by Router.applyURL on init. The decoded rows are the full pipeline;
  // their trailing Search row (if any) is the permanent bar — append an empty
  // one when absent so the invariant "last row = Search bar" always holds.
  // The next mountPanel call (in renderAll) renders the rows; init()
  // attaches handlers afterwards.
  function setStack(newStack) {
    const rows = Array.isArray(newStack) ? newStack.slice() : [];
    if (!rows.length || rows[rows.length - 1].tool !== 'search') {
      rows.push(makeToolRow('search'));
    }
    stack = rows;
  }
  function getStack() { return stack; }

  let announcedErrors = '';
  function refreshRowMarks() {
    const userRows = getUserStack();
    const errors = userRows.filter(r => r._error).map(r => `${r.name()} error: ${r._error}`).join('. ');
    if (errors !== announcedErrors) announce('error', announcedErrors = errors);
    rowEls().forEach((rowEl, idx) => {
      const row = userRows[idx];
      const btn = rowEl.querySelector('.tool-row-error-btn');
      if (btn) {
        const msg = row?._error;
        btn.hidden = !msg;
        btn.setAttribute('aria-label', `Tool error: ${msg || ''}`);
        if (msg) btn.title = msg;
        else btn.removeAttribute('title');
      }
    });
  }

  return { buildHTML, canAdd, showInsertCursor, removeInsertCursor, init, add, removeAt, moveQueryTo, getStack, setStack, getSearchBarRow, getUserStack, isRowExpanded, refreshRowMarks };
})();
