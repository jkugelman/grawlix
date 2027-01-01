'use strict';

// ─── Flat-row highlight materialization ──────────────────────────────────────

import { normalizeParams } from './tools.js';
import { displayOf } from './norm.js';
import { collapseRepeatAtoms } from './executor.js';
import { activeFlatColumn, toolColumnAxes } from './sort.js';

// ─── Flat-tier highlight re-derivation ──────────────────────────────────────
// The flat result ships no highlights; the visible window re-derives them by
// replaying each active highlighting filter. This and materializeFlatRow must
// reproduce the executor's runToolStage + collapseRepeatAtoms exactly — any
// divergence is a silent visual bug (wrong marks, or an atom count that mismatches
// the row's reserved line height). A flat chain has no transforms, so the only
// highlighters are its highlighting filters.
export function compileFlatHighlighters(stack, ctx) {
  const out = [];
  for (const row of stack) {
    const { def } = row;
    if (row.isInert() || row.kind() !== 'filter' || !row.inputHi() || row.inverted()) continue;
    const coord = def.matchOn === 'display' ? 'display' : 'norm';
    out.push({ def, prepared: preparedSync(row, ctx), coord, marksMany: row.marksMany() });
  }
  return out;
}

// Sync only — the render path can't await, and an async prepare would silently
// ship a Promise as `prepared`. A filter whose prepare awaits, reads ctx, or reads
// its input set (a third parameter, absent here) declares a sync
// `replay(params, ctx)` that rebuilds the same value.
function preparedSync(row, ctx) {
  const { def } = row;
  const params = normalizeParams(row.params, def.params);
  return def.replay ? def.replay(params, { ...ctx, grouped: row.grouped })
    : def.prepare ? def.prepare(params, {}) : params;
}

function runInput(def, wlEntry) {
  return def.matchOn === 'both' ? wlEntry
    : def.matchOn === 'display' ? displayOf(wlEntry)
    : wlEntry.norm;
}

export function compileFlatColumn(stack, ctx) {
  const col = activeFlatColumn(stack);
  if (!col) return null;
  const { def } = col.row;
  const prepared = preparedSync(col.row, ctx);
  const read = name => e => col[name](runInput(def, e), prepared);
  const axes = toolColumnAxes(col);
  if (!col.entry) return { key: col.key, axes, value: read('value'), order: read('order') };
  const entry = read('entry');
  return { key: col.key, axes, entry, value: e => { const cell = entry(e); return cell ? displayOf(cell) : ''; }, order: entry };
}

// A sort asks for a row's order dozens of times, and a tool may read the entry's words
// for it. Hold one only for the sort or stream at hand: it grows with the rows.
export function memoColumn(column) {
  if (!column) return null;
  const seen = new Map();
  return { ...column, order(e) {
    let order = seen.get(e);
    if (order === undefined) seen.set(e, order = column.order(e));
    return order;
  } };
}

function tagCoord(ranges, coord) {
  return ranges.map(r => r.coord ? r : { ...r, coord });
}

// runToolStage numbers them with the last filter varying fastest, so the
// digits come off in reverse.
export function materializeFlatRow(wlEntry, highlighters, marking = 0) {
  return { atoms: replayFlatRow(wlEntry, highlighters, marking).atoms };
}

export function replayFlatRow(wlEntry, highlighters, marking = 0) {
  const results = highlighters.map(({ def, prepared }) => def.run(runInput(def, wlEntry), prepared, null));
  let rest = marking, phrases = null;
  for (let i = highlighters.length - 1; i >= 0; i--) {
    if (!highlighters[i].marksMany || !results[i]) continue;
    const n = results[i].length;
    const { def } = highlighters[i], picked = results[i][rest % n];
    if (def.phrases) phrases = lookup => def.phrases(wlEntry, picked, lookup);
    results[i] = picked.ranges;
    rest = Math.floor(rest / n);
  }
  const atoms = [{ wlEntry, highlights: null, glyph: null }];
  results.forEach((result, i) => atoms.push({
    wlEntry, glyph: null, highlights: Array.isArray(result) ? tagCoord(result, highlighters[i].coord) : [],
  }));
  return { atoms: collapseRepeatAtoms(atoms), phrases };
}
