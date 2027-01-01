'use strict';

// ─── Results ── three tiers, see docs/worker-protocol.md ─────────────────────

import { MERGED_ID } from '../../core/constants.js';
import { needsPredicate, bottomLineAtoms, applyViewFilterToRows, isOneWord, entryPredicate, rowLastEntry } from '../executor.js';
import {
  sortGroups, sortChainRows, activeGroupRow, entrySortKey, foldAnchor, chainAnchors, usesEntryAxis,
  compareValues, collationKey, tieBase,
} from '../sort.js';
import { keptForEntry, themeAxes } from '../theme-sort.js';
import {
  PackedRecordJoin, packRecordJoin, recordView, PackedGroupJoin, tryPackGroupJoin,
  buildGroupFlyweights,
} from '../packed-join.js';
import { toNorm, displayOf } from '../norm.js';
import { matchesRange, parseViewFilter } from '../range.js';
import { findRow } from '../corpus.js';
import { getHistogramLayout, bucketCounts } from '../histogram.js';
import { computeStatsRaw } from '../stats.js';
import { rowCode, codeIndex, entryAt, FlatJoin, FlatRowCodes } from '../flat-row.js';
import { computeWidthHints } from '../width-hints.js';
import { compileFlatHighlighters, compileFlatColumn } from '../flat-highlight.js';
import { ownedMerged, ownedCorpus, ownedAllSourcesAxis } from './corpus-store.js';
import { retainedResult, corpusFor, postSnapshot, encodeView, FIRST_WINDOW, resultLength } from './rows.js';
import { lastFlatResult, lastGroupedResult, retain, lastTransformResult } from './state.js';
import { renderCtx, cacheStats, unpackJoin, finishedCache } from './pipeline-cache.js';

export function flatRowPredicate(filter) {
  const entryOk = entryPredicate(filter), needsOk = needsPredicate(filter, ownedMerged);
  return (e, needs) => entryOk(e) && (!needsOk || needsOk(needs)) && (!filter.rows || filter.rows.entry(e));
}

// The join is UNFILTERED, which is what lets a widening filter re-admit rows the
// narrower view had dropped — filter the join itself and widening can't recover them.
function flatViewIndices(join, viewSpec, corpus, column) {
  const filter = parseViewFilter(viewSpec);
  const rowOk = filter && flatRowPredicate(filter);
  const entries = corpus.entries;
  const arr = [];
  // Anchors over the FILTERED view, never the join: a family must collate at a member
  // the filter actually left on screen, and the emitter's map is view-scoped too.
  const anchors = usesEntryAxis(viewSpec.sort) ? new Map() : null;
  join.codes.forEach((code, i) => {
    const e = entryAt(entries, code);
    if (rowOk && !rowOk(e, join.needsAt(i))) return;
    arr.push(code);
    if (anchors) foldAnchor(anchors, e);
  });
  arr.sort(flatComparator(viewSpec.sort, corpus, anchors, column));
  return { indices: FlatRowCodes.from(arr), anchors };
}

// Histogram over the UNFILTERED join scores (out-of-range bars stay clickable), so
// it is invariant under a sort/filter reproject — only a join change moves it.
// Bins the join narrowed by LENGTH but not by SCORE. The score bracket is drawn over
// these bars, so binning score-filtered scores would erase the very bars the user
// drags the bracket across; length has no such overlay and reads as the population.
export function flatHistogram(join, filter, scope, corpus) {
  const entries = corpus.entries;
  const lenOk = histogramLengthOk(filter), kept = filter?.rows?.collection && filter.rows.entry;
  const scores = new Int32Array(join.length);
  let n = 0;
  for (let i = 0; i < join.length; i++) {
    const e = entryAt(entries, join.codes[i]);
    if ((lenOk && !lenOk(e)) || (kept && !kept(e))) continue;
    scores[n++] = e.score;
  }
  const binned = n === join.length ? scores : scores.subarray(0, n);
  return histogramOf(binned, scope, entries);
}

// A merged result buckets against the axis main already holds, so it ships no layout.
function histogramOf(scores, scope, entries = ownedCorpus.entries) {
  const layout = scope === MERGED_ID ? null : getHistogramLayout(entries, 'scoped:' + scope);
  return { histogramCounts: bucketCounts(scores, layout ?? ownedAllSourcesAxis), histogramLayout: layout };
}

function histogramLengthOk(filter) {
  return filter?.length ? e => matchesRange(e.norm.length, filter.length) : null;
}

export function flatViewStats(view, corpus) {
  const entries = corpus.entries;
  const scores = new Int32Array(view.length);
  for (let i = 0; i < view.length; i++) scores[i] = entryAt(entries, view[i]).score;
  return computeStatsRaw(scores);
}

export function mergeSortedIndices(a, b, cmp) {
  const out = new a.constructor(a.length + b.length);
  let i = 0, j = 0, k = 0;
  while (i < a.length && j < b.length) out[k++] = cmp(a[i], b[j]) <= 0 ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out;
}

// A tuple result is index-packable only when every lane stays a single corpus
// entry. A non-inert transform/group before the producer reshapes the pool into
// synthetic/member lanes (no `_i`), and a highlighting filter after it appends a
// mark atom (multi-atom lane) — either forces the eager group path.
export function packableRecordStack(stack) {
  let ti = -1;
  for (let i = 0; i < stack.length; i++) {
    const row = stack[i];
    if (row.isInert()) continue;
    if (row.kind() === 'tuple') { ti = i; break; }
    if (row.kind() !== 'filter') return false;
  }
  if (ti === -1) return false;
  for (let i = ti + 1; i < stack.length; i++) {
    const row = stack[i];
    if (row.isInert()) continue;
    if (row.kind() !== 'filter' || row.inputHi()) return false;
  }
  return true;
}

// A packed set member re-derives only the group tool's own marks (materializeGroupRow),
// so a highlighting filter before the group forces the eager path. tryPackGroupJoin
// can't see it: unify has already folded those marks into the member's one atom.
function packableGroupStack(stack) {
  for (const row of stack) {
    if (row.isInert()) continue;
    if (row.kind() === 'group') return true;
    if (row.kind() === 'filter' && row.inputHi() && !row.inverted()) return false;
  }
  return true;
}

// Null for a tool whose members are readings of one word, as in bucketize.
function oneWordRule(stack) {
  if (activeGroupRow(stack)?.def.group?.memberReadings) return null;
  return chains => isOneWord(chains, ownedMerged?.vocab);
}

// The packed-set analogue of deriveGroupResult's eager body: rebuild transient flyweights
// from the packed join, run the EXACT eager filter/sort/summaries over them (provable
// parity), and retain only the compact view — per surviving group, its join ordinal and
// its sorted+filtered member `_i`s. The flyweights are dropped; the join + view remain.
function derivePackedSetView(join, viewSpec, corpus, scope, stack) {
  const flyweights = buildGroupFlyweights(join, corpus);
  const filter = parseViewFilter(viewSpec);
  const filtered = applyViewFilterToRows(flyweights, filter, 'set', oneWordRule(stack));
  const sorted = sortGroups(filtered, viewSpec.sort, stack);
  const summaries = groupSummaries(flyweights, sorted, scope, stack, filter);
  const view = sorted.map(g => ({ ord: g._ord, members: Int32Array.from(g.chains, c => c.atoms[0].wlEntry._i) }));
  return { view, summaries };
}

// The packed-record analogue of groupSummaries for a tuple: histogram over the
// UNFILTERED join scores, stats over the view, and the tuple's degenerate width
// hints (computeGroupWidthHints reduces to arity + counts with no anchor/columns).
export function packedTupleSummaries(join, view, corpus, scope) {
  const arity = join.arity;
  const histScores = new Array(join.count * arity);
  let hp = 0, maxTupleDisplayLen = 0;
  for (let ord = 0; ord < join.count; ord++) {
    let len = 0;
    for (let k = 0; k < arity; k++) {
      const entry = join.laneEntry(corpus, ord, k);
      histScores[hp++] = entry.score;
      len += displayOf(entry).length;
    }
    if (len > maxTupleDisplayLen) maxTupleDisplayLen = len;
  }
  const statScores = new Array(view.length * arity);
  let sp = 0;
  for (let v = 0; v < view.length; v++) { const ord = view[v]; for (let k = 0; k < arity; k++) statScores[sp++] = join.laneEntry(corpus, ord, k).score; }

  return {
    stats: computeStatsRaw(statScores),
    ...histogramOf(histScores, scope),
    widthHints: { maxCount: join.count ? arity : 0, groupCount: join.count, maxAnchorDisplayLen: 0, maxAnchorScoreDigits: 0, columnWidestByKey: {}, maxTupleLanes: join.count ? arity : 0, maxTupleDisplayLen },
    chainCount: view.length * arity,
  };
}

// A view-only change (sort / score-range) re-derives the view over the RETAINED join,
// never re-running the pipeline. Same freshness discipline as fetchRows: a scope/config
// change since the run makes the retained rows name the wrong entries, so reply
// `reprojectStale` and let main re-run. Otherwise mutate the shared viewSpec IN PLACE —
// a still-streaming emitter reads it next batch — and re-derive in place, keeping `join`
// growing (a fresh object would strand rows produced after the reproject).
export function handleReproject({ runId, reprojectId, sort, scoreRange, lengthRange, recomputeHistogram }) {
  const r = retainedResult(runId);
  if (!r) {
    postMessage({ type: 'reprojectStale', runId, reprojectId });
    return;
  }
  // The flat histogram bins the LENGTH-filtered join, so unlike sort and score-range a
  // length change moves it. Fold that into the recompute flag before the spec is
  // overwritten — the old value is the only way to tell the change happened, and
  // without it the bars keep describing the previous length filter.
  const lengthChanged = lengthRange !== r.viewSpec.lengthRange;
  r.viewSpec.sort = sort;
  r.viewSpec.scoreRange = scoreRange;
  r.viewSpec.lengthRange = lengthRange;
  if (r === lastFlatResult) reprojectFlat(r, reprojectId, recomputeHistogram || lengthChanged);
  else if (r === lastGroupedResult) reprojectGroup(r, reprojectId);
  else reprojectTransform(r, reprojectId);
}

// A rescore reproject changes the join's scores, and a length change re-selects which
// of them bin, so either recomputes or the flat histogram silently lags; sort and
// score-range leave it (invariant over the length-filtered join).
function reprojectFlat(r, reprojectId, recomputeHistogram) {
  const corpus = corpusFor(r);
  ({ indices: r.indices, anchors: r.anchors } = flatViewIndices(r.join, r.viewSpec, corpus, r.column));
  r.bracketKey = flatBracketKey(r.viewSpec.sort, r.column);
  r.stats = flatViewStats(r.indices, corpus);
  r.widthHints = computeWidthHints(r.indices, corpus);
  if (recomputeHistogram) r.histogram = flatHistogram(r.join, parseViewFilter(r.viewSpec), r.scope, corpus);
  r.version++;
  postSnapshot('reprojected', r, reprojectId);
}

function reprojectGroup(r, reprojectId) {
  reanchorGroups(r.join, corpusFor(r), r.stack);
  if (r.packed) {
    const corpus = corpusFor(r);
    if (r.laneKind === 'record') {
      r.view = recordView(r.join, r.viewSpec, corpus);
      r.summaries = packedTupleSummaries(r.join, r.view, corpus, r.scope);
    } else {
      ({ view: r.view, summaries: r.summaries } = derivePackedSetView(r.join, r.viewSpec, corpus, r.scope, r.stack));
    }
    r.version++;
    postSnapshot('reprojected', r, reprojectId);
    return;
  }
  const filter = parseViewFilter(r.viewSpec);
  const view = applyViewFilterToRows(r.join, filter, r.laneKind, oneWordRule(r.stack));
  r.groups = sortGroups(view, r.viewSpec.sort, r.stack);
  r.summaries = groupSummaries(r.join, r.groups, r.scope, r.stack, filter);
  r.version++;
  postSnapshot('reprojected', r, reprojectId);
}

function reprojectTransform(r, reprojectId) {
  const filter = parseViewFilter(r.viewSpec);
  const rows = transformJoinRows(r.join);
  const view = applyViewFilterToRows(rows, filter, 'single');
  r.anchors = chainAnchors(view, r.viewSpec.sort);
  r.chains = sortChainRows(view, r.viewSpec.sort, r.stack, r.anchors);
  r.summaries = transformSummaries(rows, r.chains, r.scope, filter);
  r.version++;
  postSnapshot('reprojected', r, reprojectId);
}

export function mergeSortedGroups(a, b, cmp) {
  const out = new Array(a.length + b.length);
  let i = 0, j = 0, k = 0;
  while (i < a.length && j < b.length) out[k++] = cmp(a[i], b[j]) <= 0 ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out;
}

// The flat path's index encoding is lossless only for a filter-only stack: it keeps
// no glyph, synthetic, or second atom, and re-derives marks by replaying the stack's
// filters. Any active transform forces the atom-sequence encoding, decided from the
// stack, not the rows: a hidden-input transform's plain single-atom corpus rows look
// flat, and replaying would drop the transform's own marks and misplace a filter's.
export function resultTier({ laneKind }, stack) {
  if (laneKind !== 'single') return 'group';
  return stack.some(r => !r.isInert() && r.kind() === 'transform') ? 'transform' : 'flat';
}

export const flatRowCode = row => rowCode(rowLastEntry(row)._i, row.marking);
export const addFlatRow = (join, row) => join.add(flatRowCode(row), row.needs);

export function flatJoinFromRows(rows) {
  const join = new FlatJoin();
  for (const row of rows) addFlatRow(join, row);
  return join;
}

// Shared by the non-streamed terminal and a cache hit — drift here makes a served
// result silently differ from a fresh run.
function deriveSlot(runId, tier, join, viewSpec, scope, stack, laneKind) {
  if (tier === 'group') {
    retain({ grouped: lastGroupedResult });   // frees the other tiers' rows before building this one's
    retain({ grouped: deriveGroupResult(runId, join, viewSpec, scope, stack, laneKind) });
    return lastGroupedResult;
  }
  if (tier === 'transform') {
    retain({ transform: lastTransformResult });
    retain({ transform: deriveTransformResult(runId, join, viewSpec, scope, stack) });
    return lastTransformResult;
  }
  retain({ flat: lastFlatResult });
  retain({ flat: deriveFlatResult(runId, join, viewSpec, scope, stack) });
  return lastFlatResult;
}

// Adopt the streamed slot, never re-derive: the emitter merged with a total
// comparator, so a recompute here would only mask a streaming bug (worker-protocol.md).
function adoptStreamedSlot(tier) {
  if (tier === 'group') {
    retain({ grouped: lastGroupedResult });
    lastGroupedResult.version++;
    return lastGroupedResult;
  }
  if (tier === 'transform') {
    retain({ transform: lastTransformResult });
    lastTransformResult.join = transformJoinRows(lastTransformResult.join);   // freeze the seen Map
    lastTransformResult.version++;
    return lastTransformResult;
  }
  retain({ flat: lastFlatResult });
  lastFlatResult.version++;
  return lastFlatResult;
}

function shipResult(runId, r, capped, existsQuery, rebindQuery) {
  postMessage({
    type: 'result', runId, capped: !!capped,
    ...encodeView(r, 0, Math.min(FIRST_WINDOW, resultLength(r))),
    ...(r !== lastGroupedResult && {
      ...resolveRebindExists(existsQuery, rebindQuery), rebindQuery: rebindQuery || null,
    }),
  });
}

export function postResult(runId, out, viewSpec, scope, stack, existsQuery, rebindQuery, streamed) {
  const { laneKind, capped } = out;
  const tier = resultTier(out, stack);
  const r = streamed
    ? adoptStreamedSlot(tier)
    : deriveSlot(runId, tier, terminalJoin(tier, laneKind, out.rows, stack), viewSpec, scope, stack, laneKind);
  shipResult(runId, r, capped, existsQuery, rebindQuery);
  return { tier, r };
}

// The retained join to derive a NON-streamed terminal from: flat's indices, a packed
// record join for a packable tuple, else the eager rows (set/transform/non-packable
// record). Same packability gate the stream emitter selection uses, so a streamed and
// a buffered run of the same stack retain the identical representation.
export function terminalJoin(tier, laneKind, rows, stack) {
  if (tier === 'flat') return flatJoinFromRows(rows);
  if (laneKind === 'record' && packableRecordStack(stack)) return packRecordJoin(rows);
  if (laneKind === 'set' && packableGroupStack(stack)) return tryPackGroupJoin(rows) ?? rows;   // null ⇒ multi-key/decorated ⇒ eager
  return rows;
}

// Shared by the non-streamed terminal and reproject so a re-derived flat result is
// structurally identical to a streamed one (else the two paths silently drift).
export function deriveFlatResult(runId, join, viewSpec, scope, stack) {
  const column = compileFlatColumn(stack, renderCtx(scope));
  const { indices, anchors } = flatViewIndices(join, viewSpec, ownedCorpus, column);
  const filter = parseViewFilter(viewSpec);
  return {
    runId, version: 1, indices, anchors, join, scope, viewSpec, stack,
    highlighters: compileFlatHighlighters(stack, renderCtx(scope)), column, bracketKey: flatBracketKey(viewSpec.sort, column),
    histogram: flatHistogram(join, filter, scope, ownedCorpus), stats: flatViewStats(indices, ownedCorpus),
    widthHints: computeWidthHints(indices, ownedCorpus),
  };
}

// An anchor is score-derived (Initialisms' is its key's best spelling), and a score edit
// keeps the retained join, so every derive re-picks it: a stale anchor that fell out of
// the score range silently drops its whole group.
function reanchorGroups(join, corpus, stack) {
  const anchorFn = activeGroupRow(stack)?.def.group?.anchor;
  if (!anchorFn) return;
  if (join instanceof PackedGroupJoin) {
    const ai = join.anchorIdx.a;
    for (let ord = 0; ord < join.count; ord++) ai[ord] = anchorFn(join.keys[ord], corpus)?._i ?? -1;
  } else if (Array.isArray(join)) {
    for (const g of join) if (g.anchor) g.anchor = anchorFn(g.key, corpus);
  }
}

export function deriveGroupResult(runId, join, viewSpec, scope, stack, laneKind) {
  reanchorGroups(join, ownedCorpus, stack);
  if (join instanceof PackedRecordJoin) {
    const view = recordView(join, viewSpec, ownedCorpus);
    return {
      runId, version: 0, packed: true, join, view, scope, viewSpec, stack, laneKind,
      summaries: packedTupleSummaries(join, view, ownedCorpus, scope),
    };
  }
  if (join instanceof PackedGroupJoin) {
    const { view, summaries } = derivePackedSetView(join, viewSpec, ownedCorpus, scope, stack);
    return { runId, version: 0, packed: true, join, view, scope, viewSpec, stack, laneKind, summaries };
  }
  const filter = parseViewFilter(viewSpec);
  // Filter with the RESULT's laneKind: a record (tuple) drops out-of-range rows whole
  // (never trims a positional lane), a set trims cluster members. Filter BEFORE the
  // sort so the group axes read post-filter _minScore/count; groupSummaries bins the
  // histogram over the unfiltered join, stats over the view.
  const view = applyViewFilterToRows(join, filter, laneKind, oneWordRule(stack));
  const groups = sortGroups(view, viewSpec.sort, stack);
  return {
    runId, version: 0, groups, join, scope, viewSpec, stack, laneKind,
    summaries: groupSummaries(join, groups, scope, stack, filter),
  };
}

export function deriveTransformResult(runId, join, viewSpec, scope, stack) {
  const filter = parseViewFilter(viewSpec);
  const rows = transformJoinRows(join);
  const view = applyViewFilterToRows(rows, filter, 'single');
  const anchors = chainAnchors(view, viewSpec.sort);
  const chains = sortChainRows(view, viewSpec.sort, stack, anchors);
  return {
    runId, version: 1, chains, anchors, join: rows, scope, viewSpec, stack,
    summaries: transformSummaries(rows, chains, scope, filter),
  };
}

// The transform join is the emitter's `seen` Map mid-stream, an array once frozen; a
// caller must not assume one shape.
export function transformJoinRows(join) {
  return join instanceof Map ? [...join.values()] : join;
}

// A hit takes the non-streamed-terminal path: rehydrate the slot from the retained join,
// recomputing the view AND every score-derived summary — NOT reusing a stored histogram,
// which a replaced===false score edit may have invalidated by mutating the join's scores
// in place. `stack` equals the cached one (the key matched), so it's the right one.
export function serveCacheHit(runId, entry, stack, sort, scoreRange, lengthRange, existsQuery, rebindQuery) {
  cacheStats.cacheHits++;
  const viewSpec = { sort, scoreRange, lengthRange };
  const r = deriveSlot(runId, entry.tier, unpackJoin(entry.tier, entry.join, entry.corpus), viewSpec, entry.scope, stack, entry.laneKind);
  shipResult(runId, r, entry.capped, existsQuery, rebindQuery);
  finishedCache.touch(entry);   // GDS re-base on access
}

// Native (norm.localeCompare) order ties differently from the `entry` axis,
// which falls to score — so even `entry`/asc is sorted, never left as-is, or the
// main thread (which no longer sorts) would show a subtly wrong order.
const FLAT_SORT_AXES = {
  entry: {
    // display omits dir → follows the primary toggle (see sort.js's entry axis):
    // the within-family order continues the family-clustered alphabetical sort.
    primary: (e, anchors) => entrySortKey(e, anchors),
    tiebreakers: [{ p: e => collationKey(e) }, { p: e => e.score, dir: -1 }],
  },
  length: {
    primary: e => e.norm.length,
    tiebreakers: [{ p: e => e.score, dir: -1 }, { p: e => collationKey(e), dir: 1 }],
  },
  score: {
    primary: e => e.score,
    tiebreakers: [{ p: e => e.norm.length, dir: -1 }, { p: e => collationKey(e), dir: 1 }],
  },
  comment: {
    primary: e => e.comment || '',
    tiebreakers: [{ p: e => collationKey(e), dir: 1 }],
  },
};
const cmpVal = compareValues;
// Parallel copy of composeSortAxis's composition (FLAT_SORT_AXES has a different
// axis shape): drift from it and the flat tier sorts unlike the group/single
// tiers with no error to catch it. The final index tiebreak is load-bearing,
// not cosmetic: without a total order the streaming emitter's incremental merge
// is batch-order dependent, so the rendered sort would shift with scan timing.
export function flatComparator(sort, runCorpus, anchors = null, column = null) {
  const theme = themeAxes(keptForEntry);
  const axisOf = key => FLAT_SORT_AXES[key] ?? theme[key] ?? (column && key === column.key ? columnAxis(column) : null);
  const picks = (sort || []).filter(s => s && axisOf(s.key));
  const list = picks.length ? picks : [{ key: 'entry', dir: 'asc' }];
  const keyed = list.map(s => ({ p: axisOf(s.key).primary, dir: s.dir === 'desc' ? -1 : 1 }));
  const base = tieBase(list);
  const primaryDir = base.dir === 'desc' ? -1 : 1;
  const tiebreakers = axisOf(base.key).tiebreakers;
  const entries = runCorpus.entries;
  return (ia, ib) => {
    const a = entryAt(entries, ia), b = entryAt(entries, ib);
    for (const k of keyed) {
      const c = cmpVal(k.p(a, anchors), k.p(b, anchors)) * k.dir;
      if (c !== 0) return c;
    }
    for (const tb of tiebreakers) {
      const c = cmpVal(tb.p(a), tb.p(b)) * (tb.dir ?? primaryDir);
      if (c !== 0) return c;
    }
    return codeIndex(ia) - codeIndex(ib) || ia - ib;
  };
}

function columnAxis(column) {
  return {
    primary: e => column.order(e),
    tiebreakers: [{ p: e => e.score, dir: -1 }, { p: e => collationKey(e), dir: 1 }],
  };
}

export function flatBracketKey(sort, column) {
  const primary = (sort || []).find(s => s && (FLAT_SORT_AXES[s.key] || s.key === column?.key))?.key ?? 'entry';
  if (primary === 'entry') return e => e.family;
  if (primary === column?.key) return column.order;
  return null;
}

// Histogram buckets the UNFILTERED scores (out-of-range bars stay clickable to
// widen the filter); stats + counts compute over the FILTERED set. Collapsing the split
// silently drops the out-of-range bars or mis-reports Min/Max under
// a live filter. Width hints stay on the unfiltered set so columns don't shift
// sideways when a filter cuts the view (main's non-flat slot-width rule).
// A multi-key group tool (Rhymes) puts one chain in several groups, so the
// per-chain aggregates count distinct chains, not memberships.
function distinctChains(groups) {
  const seen = new Set();
  const out = [];
  for (const g of groups) for (const c of g.chains) if (!seen.has(c)) { seen.add(c); out.push(c); }
  return out;
}

export function groupSummaries(unfiltered, filtered, scope, stack, filter) {
  const chains = distinctChains(filtered);
  return {
    ...chainSummaries(distinctChains(unfiltered), chains, scope, filter),
    widthHints: computeGroupWidthHints(unfiltered, stack),
    chainCount: chains.length,
  };
}

function chainSummaries(unfiltered, filtered, scope, filter) {
  const lenOk = histogramLengthOk(filter);
  const histAtoms = bottomLineAtoms(unfiltered);
  return {
    stats: computeStatsRaw(bottomLineAtoms(filtered).map(e => e.score)),
    ...histogramOf((lenOk ? histAtoms.filter(lenOk) : histAtoms).map(e => e.score), scope),
  };
}

// Pixel width measurement stays on main (it needs live font metrics), so the
// proportional column/anchor widths can't reduce to a scalar here. Ships the
// widest-by-CHARACTER-COUNT representative per column instead; main re-measures
// just those — exact for the digit-string column values shipped today, but a
// future proportional-text column could pick a non-pixel-widest string.
function computeGroupWidthHints(rows, stack) {
  let maxCount = 0;
  let maxAnchorDisplayLen = 0, maxAnchorScoreDigits = 0;
  const groupRow = activeGroupRow(stack);
  const columns = groupRow?.def.group?.columns ?? [];
  const columnWidest = columns.map(() => '');
  let maxTupleLanes = 0, maxTupleDisplayLen = 0;
  for (const g of rows) {
    if (g._count > maxCount) maxCount = g._count;
    if (!groupRow && g.chains) {
      let len = 0;
      for (const { atoms } of g.chains) len += Math.max(...atoms.map(a => displayOf(a.wlEntry).length + (a.glyph ? 2 : 0)));
      if (len > maxTupleDisplayLen) maxTupleDisplayLen = len;
      if (g.chains.length > maxTupleLanes) maxTupleLanes = g.chains.length;
    }
    if (g.anchor) {
      const dispLen = (g.anchor.display ?? g.anchor.norm).length;
      if (dispLen > maxAnchorDisplayLen) maxAnchorDisplayLen = dispLen;
      const digits = String(g.anchor.score).length;
      if (digits > maxAnchorScoreDigits) maxAnchorScoreDigits = digits;
    }
    for (let c = 0; c < columns.length; c++) {
      const v = String(columns[c].value(g));
      if (v.length > columnWidest[c].length) columnWidest[c] = v;
    }
  }
  const columnWidestByKey = {};
  for (let c = 0; c < columns.length; c++) columnWidestByKey[columns[c].key] = columnWidest[c];
  return { maxCount, groupCount: rows.length, maxAnchorDisplayLen, maxAnchorScoreDigits, columnWidestByKey, maxTupleLanes, maxTupleDisplayLen };
}

// Shared by the flat and transform branches so their entry-panel re-anchor + exists
// answers can't drift: a FULL-corpus lookup that re-anchors even to an entry
// filtered OUT of the visible (range-filtered) view.
function resolveRebindExists(existsQuery, rebindQuery) {
  const existsInScope = existsQuery ? ownedCorpus.norms.has(toNorm(existsQuery)) : null;
  let rebindEntry = null, rebindExists = null;
  if (rebindQuery) {
    const { norm, display } = rebindQuery;
    const row = findRow(ownedCorpus, norm, display) ?? null;
    rebindEntry = row && {
      norm, display: row.display ?? null, score: row.score, rawScore: row.rawScore,
      comment: row.comment || '', sourceId: row.wordlist.dbKey,
    };
    rebindExists = ownedCorpus.norms.has(norm);
  }
  return { existsInScope, rebindEntry, rebindExists };
}

// The transform-tier analogue of groupSummaries: histogram over the UNFILTERED
// bottom-line scores (out-of-range bars stay clickable), stats over the filtered.
export function transformSummaries(unfiltered, filtered, scope, filter) {
  return {
    ...chainSummaries(unfiltered, filtered, scope, filter),
    widthHints: computeTransformWidthHints(unfiltered, filtered),
  };
}

// Char-count hints for the entry/len/score slots (main re-measures pixels). The
// glyph prefix needs a pixel width main owns, so ship the widest glyph atom's text
// length SEPARATELY from the overall widest — main adds the measured glyph width to
// the former and maxes the two, reproducing the per-atom slot need.
function computeTransformWidthHints(unfiltered, filtered) {
  let maxDisplayLen = 0, maxGlyphDisplayLen = 0;
  for (const row of unfiltered) {
    for (const a of row.atoms) {
      const dl = displayOf(a.wlEntry).length;
      if (dl > maxDisplayLen) maxDisplayLen = dl;
      if (a.glyph != null && dl > maxGlyphDisplayLen) maxGlyphDisplayLen = dl;
    }
  }
  let maxLenDigits = 1, maxScoreDigits = 1;
  for (const row of filtered) {
    for (const a of row.atoms) {
      const e = a.wlEntry;
      const ld = String(e.norm.length).length;
      if (ld > maxLenDigits) maxLenDigits = ld;
      const sd = String(e.score).length;
      if (sd > maxScoreDigits) maxScoreDigits = sd;
    }
  }
  return { maxDisplayLen, maxGlyphDisplayLen, maxLenDigits, maxScoreDigits };
}
