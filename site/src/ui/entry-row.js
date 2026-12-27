'use strict';

// ─── Entry rows ────────────────────────────────────────────────────────────────

import { MERGED_ID } from '../core/constants.js';
import { esc } from '../core/util.js';
import { isMobile } from '../core/platform.js';
import { displayOf, projectRangesToDisplay } from '../engine/norm.js';
import { renderHighlightedText } from '../engine/search.js';
import { state } from '../data/state.js';
import { buildScoreBadgeHTML, buildScoreCellHTML } from '../model/score-display.js';
import { getWordlistIcon } from './icons.js';
import { buildBookmarkHTML } from './bookmark.js';

// Must match .src-slot width / .atom-source gap in app.css — sourceColMaxPx sizes
// --source-max from these, so a drift silently clips the matrix or leaves dead space.
const SRC_SLOT_W = 16;
const SRC_SLOT_GAP = 5;

// .group-chain's bookmark column and the gap before it, in app.css.
const CHAIN_BOOKMARK_W = 16 + 5;

// The slot universe must mirror the worker's contributor universe (shipContributors,
// worker/rows.js): a row's sourceId with no slot here renders nowhere, silently dropping it.
export function sourceMatrixSlots() {
  const scopedKey = state.selected !== MERGED_ID ? state.selected.dbKey : null;
  return state.sources.filter(w => w.enabled || w.dbKey === scopedKey);
}

export function sourceColMaxPx(slotCount) {
  const matrixW = slotCount > 0 ? slotCount * SRC_SLOT_W + (slotCount - 1) * SRC_SLOT_GAP : 0;
  return Math.max(matrixW, headerLabelPx('Sources'));
}

export function buildSourcesMatrixHTML(sourceIds, activeIds, slots) {
  if (!slots) return '';
  const present = new Set(sourceIds || []);
  const active = new Set(activeIds || []);
  const html = slots.map(wl => {
    const has = present.has(wl.dbKey);
    const muted = has && !active.has(wl.dbKey);
    const cls = 'src-slot' + (!has ? ' src-slot--empty' : muted ? ' src-slot--muted' : '');
    const title = muted ? `${wl.name} (overridden)` : wl.name;
    return has
      ? `<span class="${cls}" title="${esc(title)}">${getWordlistIcon(wl)}</span>`
      : `<span class="${cls}"></span>`;
  }).join('');
  return `<span class="atom-source">${html}</span>`;
}

// Off-screen pixel width of `text` rendered in style class `className`
// (.text-probe positioning is layered on automatically). Memoized per
// text+class, so callers measure freely without caching themselves.
const _textWidths = new Map();
export function measureTextWidth(text, className) {
  const key = `${className}\0${text}`;
  let w = _textWidths.get(key);
  if (w === undefined) {
    const probe = document.createElement('span');
    probe.className = `text-probe ${className}`;
    probe.textContent = text;
    document.body.appendChild(probe);
    w = probe.getBoundingClientRect().width;
    probe.remove();
    _textWidths.set(key, w);
  }
  return w;
}

export function measureMonoChPx() {
  return measureTextWidth('0'.repeat(100), 'entry-row-font') / 100;
}

// Arrow glyphs render from a fallback face wider than one `ch` — measure them.
export function measureAtomGlyphPx() {
  return Math.max(...['→ ', '↔ ', '⊃ '].map(g => measureTextWidth(g, 'entry-row-font')));
}

// Two sample widths separate the badge's per-char width from its fixed padding.
export function badgeWidthPx(chars) {
  const w1 = measureTextWidth('0', 'score-badge');
  const chPx = (measureTextWidth('0000000000', 'score-badge') - w1) / 9;
  return Math.max(chars, 1) * chPx + (w1 - chPx);
}

export function headerLabelPx(text) {
  return measureTextWidth(text, 'entry-headers-font');
}
export function sortableHeaderPx(label) {
  let w = headerLabelPx(label + ' ↑');
  // The rank badge needs a modifier-click to appear, so on touch it never can;
  // reserve its width (a digit + margin) only where it's reachable, or a tight
  // track clips the badge under the headers' overflow:hidden.
  if (!isMobile()) w += headerLabelPx('9') + 6;
  return w;
}

export function estimateChainWidth(chain, ctx) {
  let maxEntryW = 0;
  let maxScoreW = 0;
  for (const atom of chain.atoms) {
    const glyphW = atom.glyph ? ctx.glyphPx : 0;
    const entryW = displayOf(atom.wlEntry).length * ctx.monoCh + glyphW;
    if (entryW > maxEntryW) maxEntryW = entryW;
    const scoreW = badgeWidthPx(String(atom.wlEntry.score).length);
    if (scoreW > maxScoreW) maxScoreW = scoreW;
  }
  return maxEntryW + 5 + maxScoreW + CHAIN_BOOKMARK_W;
}

export function buildGroupAnchorHTML(anchor, findRanges = null) {
  if (!anchor) return `<span class="group-anchor"></span>`;
  const displayed = displayOf(anchor);
  const text = findRanges ? renderHighlightedText(displayed, findRanges) : esc(displayed);
  return `<span class="group-anchor">` +
    `<span class="atom" data-atom-role="anchor">` +
      `<span class="atom-entry">${text}</span>` +
      `<span class="atom-score">${buildScoreBadgeHTML(anchor.score)}</span>` +
    `</span>` +
  `</span>`;
}

// `bookmark` is off for a tuple's lanes: the whole row is bookmarked, not one of them.
export function buildGroupChainHTML(chain, ci, memberFind = null, { bookmark = true } = {}) {
  const atoms = chain.atoms;
  const html = [];
  for (let ai = 0; ai < atoms.length; ai++) {
    const { wlEntry, highlights, glyph } = atoms[ai];
    const isRepeat = ai > 0 && wlEntry.norm === atoms[ai - 1].wlEntry.norm;
    const displayed = displayOf(wlEntry);
    const projected = projectRangesToDisplay(highlights, wlEntry);
    const glyphHTML = glyph ? `<span class="atom-glyph">${glyph} </span>` : '';
    const noedit = wlEntry.wordlist === null ? ' atom-noedit' : '';
    const findRanges = memberFind?.get(ai);
    const text = renderHighlightedText(displayed, findRanges ? [...(projected || []), ...findRanges] : projected);
    const entryCell = `<span class="atom-entry${noedit}">${glyphHTML}${text}</span>`;
    const scoreCell = isRepeat
      ? `<span class="atom-score"></span>`
      : `<span class="atom-score${noedit}">${buildScoreCellHTML(wlEntry)}</span>`;
    html.push(`<span class="atom" data-atom="${ai}">${entryCell}${scoreCell}</span>`);
  }
  return `<div class="group-chain" data-chain="${ci}">${html.join('')}${bookmark ? buildBookmarkHTML() : ''}</div>`;
}
