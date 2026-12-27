'use strict';

// ─── Rows ── see docs/worker-protocol.md ─────────────────────────────────────

import { displayOf } from '../norm.js';
import { chainThemeRow, entryRowKey, themeRowKey } from '../theme-rows.js';
import { hasMarkings, distinctEntryRows, rowAtoms, currentAtomCount } from '../executor.js';
import { activeGroupRow } from '../sort.js';
import { materializeRecordRow, materializeGroupRow } from '../packed-join.js';
import { matchesRange, parseViewFilter } from '../range.js';
import { scopeSourceIds, mergedContributors, mergedRowsForNorm, preferRow } from '../corpus.js';
import { codeMarking, entryAt, countRepeats, neighborRows } from '../flat-row.js';
import { replayFlatRow } from '../flat-highlight.js';
import { lastFlatResult, lastGroupedResult, lastTransformResult } from './state.js';
import { ownedCorpus, ownedMerged, ownedBuilt, mergeMode, ownedScope, ownedCorpusFresh } from './corpus-store.js';
import { renderCtx } from './pipeline-cache.js';

// The client's latest reported viewport for the active streaming run. The
// streaming emitters ship THIS window each batch instead of a fixed top window,
// so a user scrolled anywhere sees their rows refresh live and never strobe to
// skeletons — the point of viewport-driven streaming. See worker-protocol.md.
let pendingViewport = null;
export function setViewport(viewport) { pendingViewport = viewport; }

// The window a streaming snapshot ships: the reported viewport (clamped), or the
// top `FIRST_WINDOW` before this run's first viewport message has arrived (the
// first partial precedes it, and a fresh run resets to the top regardless).
function streamWindow(runId, total) {
  if (pendingViewport && pendingViewport.runId === runId) {
    const lo = Math.max(0, Math.min(pendingViewport.start | 0, total));
    const hi = Math.max(lo, Math.min(pendingViewport.end | 0, total));
    return { lo, hi };
  }
  return { lo: 0, hi: Math.min(FIRST_WINDOW, total) };
}

export function encodeView(r, lo, hi) {
  return {
    tier: tierOf(r), atomCount: currentAtomCount(r.stack),
    total: resultLength(r), repeats: repeatsOf(r), windowStart: lo, rows: encodeWindow(r, lo, hi),
    ...(r === lastFlatResult ? {
      widthHints: r.widthHints, stats: r.stats, ...r.histogram,
    } : r.summaries),
  };
}

export function postSnapshot(type, r, reprojectId) {
  const { lo, hi } = streamWindow(r.runId, resultLength(r));
  postMessage({ type, runId: r.runId, reprojectId, version: r.version, ...encodeView(r, lo, hi) });
}

// Resolve against a pinned result's frozen snapshot, not live `ownedCorpus`: inlining
// this to `ownedCorpus` would silently tear a pin once a background splice shifts positions.
export function corpusFor(r) {
  return r?.pinnedCorpus ?? ownedCorpus;
}

// The retained grouped result is the eager set path (`groups`), a packed record
// (`view` = ordinals over `join`), or a packed set (`view` = `{ ord, members }`
// records over `join`); these resolve the display window either way so every caller
// stays representation-agnostic. A packed row materializes lazily, per window.
export function groupResultLength(r) { return r.packed ? r.view.length : r.groups.length; }

// Materialize one packed group row (record or set) at view position `i`.
export function materializePackedRow(r, corpus, i) {
  return r.laneKind === 'record'
    ? materializeRecordRow(r.join, corpus, r.view[i])
    : materializeGroupRow(r.join, corpus, r.view[i], activeGroupRow(r.stack)?.def ?? null, renderCtx(r.scope));
}

function encodeGroupWindow(r, lo, hi, encode) {
  if (!r.packed) return r.groups.slice(lo, hi).map(encode);
  const corpus = corpusFor(r);
  const out = [];
  for (let i = lo; i < hi; i++) out.push(encode(materializePackedRow(r, corpus, i)));
  return out;
}

function findGroupInResult(r, groupKey) {
  if (!r.packed) return r.groups.find(g => g.key === groupKey) || null;
  const corpus = corpusFor(r);
  for (let i = 0; i < r.view.length; i++) {
    const key = r.laneKind === 'record' ? r.join.keyOf(corpus, r.view[i]) : r.join.keys[r.view[i].ord];
    if (key === groupKey) return materializePackedRow(r, corpus, i);
  }
  return null;
}

// Null, not 0, when no tool can show an entry twice: main labels the count from it, and
// a 0 that later grew would flip the label mid-stream.
function repeatsOf(r) {
  if (r === lastGroupedResult || !hasMarkings(r.stack)) return null;
  return r.chains ? r.chains.length - distinctEntryRows(r.chains).length : countRepeats(r.indices);
}

// The above-the-fold window shipped inline with every result. Generous enough to cover a
// tall viewport plus the scroller's prefetch buffer, so the first paint never shows a
// skeleton for a result that fits on screen.
export const FIRST_WINDOW = 60;

function shipContributors(e) {
  return ownedCorpus === ownedMerged
    ? mergedContributors(e.norm, e.display, ownedBuilt, mergeMode())
    : { sourceIds: scopeSourceIds(e.norm, ownedBuilt, ownedScope), activeIds: [e.wordlist.dbKey] };
}

// Judged like needsPredicate, or a visible row could have no phrase to show.
const scoredWords = score => norms => norms.flatMap(n => {
  let best = null;
  for (const r of mergedRowsForNorm(ownedMerged, n)) {
    if ((!score || matchesRange(r.score, score)) && (!best || preferRow(r, best))) best = r;
  }
  return best ?? [];
}).sort((a, b) => b.score - a.score);

// ─── Windowed row fetch ── see docs/worker-protocol.md ───────────────────────
// Always rich post-flip: main has no corpus to decode an index against, so a fetch
// for a window whose ownedCorpus is no longer fresh+scope-matched is dropped
// upstream (retainedResult) rather than shipping un-decodable indices here.
function buildFlatRows(lo, hi) {
  const { indices, highlighters, column, bracketKey, viewSpec } = lastFlatResult;
  const wordsInRange = scoredWords(parseViewFilter(viewSpec)?.score);
  const entries = corpusFor(lastFlatResult).entries;
  const rows = [];
  for (let i = lo; i < hi; i++) {
    const e = entryAt(entries, indices[i]), marking = codeMarking(indices[i]);
    // Multiple stacked highlighting searches materialize one atom slot each (all
    // the same word), so ship the full atom sequence — taking only atoms[0] would
    // silently drop the extra highlight lines a 3-search row renders.
    const { atoms: lines, phrases } = replayFlatRow(e, highlighters, marking);
    const atoms = lines.map(a => ({ highlights: a.highlights, glyph: a.glyph }));
    const { sourceIds, activeIds } = shipContributors(e);
    const row = {
      norm: e.norm, display: e.display, score: e.score, rawScore: e.rawScore,
      comment: e.comment, sourceId: e.wordlist.dbKey, sourceIds, activeIds, atoms,
    };
    if (marking) row.marking = marking;
    if (phrases) row.phrases = phrases(wordsInRange);
    const { before, after } = neighborRows(indices, i);
    if (before) row.before = before;
    if (after) row.after = after;
    if (column) row.columnValue = column.value(e);
    // Per-row run-boundary flag for the demarcation bracket — set only under a sort
    // whose equal keys are contiguous (Entry's families, the tool column's values);
    // under any other sort it would mark false runs. The client reads it off each row.
    if (bracketKey) row.runStart = i === 0 || bracketKey(e) !== bracketKey(entryAt(entries, indices[i - 1]));
    rows.push(row);
  }
  return rows;
}

// A retained result is serveable only against a still-fresh, scope-matched ownedCorpus: its
// rows name THAT corpus's entries. A scope/config change between the run and the fetch
// makes them name the wrong (or no) rows, so drop silently; main re-fetches on the next
// run rather than rendering garbage. (A pinned result resolves through corpusFor, which
// is why fetching a frozen one mid-refresh stays sound.)
export function retainedResult(runId) {
  const r = lastFlatResult || lastGroupedResult || lastTransformResult;
  return r?.runId === runId && ownedCorpus && ownedCorpusFresh && ownedScope === r.scope ? r : null;
}

export const tierOf = r => r === lastFlatResult ? 'flat' : r === lastGroupedResult ? 'group' : 'transform';

export function resultLength(r) {
  if (r === lastFlatResult) return r.indices.length;
  return r === lastGroupedResult ? groupResultLength(r) : r.chains.length;
}

function encodeWindow(r, lo, hi, encodeOneGroup = encodeGroup) {
  if (r === lastFlatResult) return buildFlatRows(lo, hi);
  if (r === lastGroupedResult) return encodeGroupWindow(r, lo, hi, encodeOneGroup);
  return r.chains.slice(lo, hi).map(encodeChain);
}

export function handleFetchRows({ requestId, runId, start, end }) {
  const r = retainedResult(runId);
  if (!r) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(resultLength(r), end | 0);
  postMessage({ type: 'rows', requestId, runId, tier: tierOf(r), version: r.version, start: lo, rows: encodeWindow(r, lo, hi) });
}

// ─── Full-result row fetch (export) ── see docs/worker-protocol.md ───────────
// Always replies: the page waits for these with no timeout.
export function handleFetchAllRows({ requestId, runId }) {
  const r = retainedResult(runId);
  postMessage({
    type: 'allRows', requestId, runId, tier: r && tierOf(r),
    rows: r && encodeWindow(r, 0, resultLength(r), encodeGroupFull),
  });
}

// The keys to rate a whole flat or transform result by, one a line: shipping the rows
// themselves takes seconds and hundreds of megabytes on a big one.
export function handleFetchAllKeys({ requestId, runId }) {
  const r = retainedResult(runId);
  const keys = r && r !== lastGroupedResult && new Set(r === lastFlatResult
    ? Array.from(r.indices, code => entryRowKey(displayOf(entryAt(ownedCorpus.entries, code))))
    : r.chains.map(chain => themeRowKey(chainThemeRow(chain))));
  postMessage({ type: 'allKeys', requestId, runId, keys: keys ? [...keys].join('\n') : null });
}

// ─── Windowed grouped-chain fetch ── see docs/worker-protocol.md ─────────────
export function handleFetchGroupChains({ requestId, runId, groupKey, start, end }) {
  const r = retainedResult(runId);
  const group = r && r === lastGroupedResult && findGroupInResult(r, groupKey);
  if (!group) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(group.chains.length, end | 0);
  postMessage({
    type: 'groupChains', requestId, runId, groupKey, start: lo,
    chains: group.chains.slice(lo, hi).map(encodeChain),
  });
}

// The rich field set must stay identical to buildFlatRows' — a grouped/transform
// atom and a flat row of the same entry both feed one render path, so a divergence
// here silently renders the two tiers differently (e.g. a dropped rawScore/comment)
// with no error to catch it.
function encodeAtom(atom) {
  const { wlEntry, highlights, glyph } = atom;
  let out;
  if (wlEntry.wordlist == null) {
    out = { s: { norm: wlEntry.norm, display: wlEntry.display, score: wlEntry.score } };
    if (wlEntry.coined) out.s.coined = true;
  } else {
    const { sourceIds, activeIds } = shipContributors(wlEntry);
    out = {
      norm: wlEntry.norm, display: wlEntry.display, score: wlEntry.score,
      rawScore: wlEntry.rawScore, comment: wlEntry.comment, sourceId: wlEntry.wordlist.dbKey,
      sourceIds, activeIds,
    };
  }
  if (highlights != null) out.h = highlights;
  if (glyph != null) out.g = glyph;
  if (atom.column !== undefined) out.c = atom.column;
  return out;
}

function encodeChain(chain) {
  const out = { atoms: rowAtoms(chain).map(encodeAtom) };
  if (chain.marking) out.m = chain.marking;
  return out;
}

// Must exceed the most chains a COLLAPSED group row can ever fit (the slot-fill
// visibleCount in entries-table's _renderGroupRowHTML — ~25 for a wide desktop
// slot of short chains): if the window is shorter, the collapsed row under-shows
// and its "+N more" count is silently wrong, with no fetch to recover the rest.
const GROUP_FIRST_WINDOW = 64;

function encodeGroupFull(g) {
  return {
    key: g.key,
    anchor: g.anchor ? encodeAtom({ wlEntry: g.anchor, highlights: null, glyph: null }) : null,
    _minScore: g._minScore,
    _maxScore: g._maxScore,
    _minLength: g._minLength,
    _maxLength: g._maxLength,
    _count: g._count,
    chains: g.chains.map(encodeChain),
  };
}

function encodeGroup(g) {
  return encodeGroupFull({ ...g, chains: g.chains.slice(0, GROUP_FIRST_WINDOW) });
}
