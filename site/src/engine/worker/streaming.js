'use strict';

// ─── Streaming ── see docs/worker-protocol.md ────────────────────────────────

import { MERGED_ID } from '../../core/constants.js';
import {
  applyViewFilterToRows, entryPredicate, chainPredicate, rowLastEntry, collapseRepeatAtoms,
  chainKey, mirrorKey, cacheGroupStats,
} from '../executor.js';
import {
  sortChainRows, groupRowComparator, chainRowComparator, foldAnchor, foldChainAnchor, chainFamily,
  usesEntryAxis,
} from '../sort.js';
import { PackedRecordJoin, recordComparator, recordPasses } from '../packed-join.js';
import { parseViewFilter } from '../range.js';
import { entryAt, FlatJoin, FlatRowCodes } from '../flat-row.js';
import { makeWidthHintAcc } from '../width-hints.js';
import { compileFlatHighlighters, compileFlatColumn, memoColumn } from '../flat-highlight.js';
import { testHooks, supersedeRun, lastFlatResult, retain, lastGroupedResult, lastTransformResult } from './state.js';
import {
  renderCtx, partialCache, cacheEntryValid, cacheStats, unpackJoin, heldBy, resultCacheKey,
  packJoin, joinBytes, heldBytes,
} from './pipeline-cache.js';
import {
  flatRowPredicate, flatRowCode, addFlatRow, flatComparator, flatBracketKey, mergeSortedIndices,
  flatHistogram, flatViewStats, mergeSortedGroups, groupSummaries, packedTupleSummaries,
  transformSummaries, deriveFlatResult, deriveGroupResult, deriveTransformResult, transformJoinRows,
} from './results.js';
import { ownedCorpus, ownedConfigVersion, ownedCorpusFresh, ownedScope, ownedMerged } from './corpus-store.js';
import { postSnapshot, tierOf } from './rows.js';

class PartialDivergence extends Error {}
// The executor rewraps a mid-tool emit throw as ToolStageError, so unwrap `.cause` too —
// miss it and a PartialDivergence goes uncaught, silently serving the corrupt partial.
export function divergenceError(e) {
  return e instanceof PartialDivergence ? e : (e?.cause instanceof PartialDivergence ? e.cause : null);
}

// Test-only: a run self-supersedes by bumping its OWN latestRunId once its total crosses the armed
// depth, aborting + stashing through the real path at a deterministic depth — no abort-vs-completion race.
function maybeTestStopAfterTotal(total) {
  if (testHooks.stopAfterTotal > 0 && total >= testHooks.stopAfterTotal) { testHooks.stopAfterTotal = 0; supersedeRun(); }
}

function maybeTestHoldAtTotal(total) {
  if (!testHooks.holdAtTotal || total < testHooks.holdAtTotal) return;
  testHooks.holdAtTotal = 0;
  return new Promise(r => { testHooks.releaseRun = r; });
}

// Reading `viewSpec` per batch (not captured constants) is what lets a mid-stream
// reproject change the sort/filter. `version` is load-bearing: the client drops a
// fetched window the order has moved past, else a mid-stream scroll paints a torn
// mixed-snapshot view. Summaries are CUMULATIVE — main keeps no resident scores, so a
// per-batch delta it can't accumulate would leave the stats/histogram stale.
export function makeStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
  const widthAcc = makeWidthHintAcc();
  const column = compileFlatColumn(stack, renderCtx(scope)), sortColumn = memoColumn(column);
  const join = resumeCtx ? resumeCtx.join : new FlatJoin();   // resumed: append past catch-up to the painted join
  let cursor = 0, caughtUp = !resumeCtx || !!resumeCtx.caughtUp;
  if (resumeCtx) {   // seed width hints from the painted prefix so post-crossover snapshots match a cold run
    const seed = parseViewFilter(viewSpec);
    const seedOk = seed && flatRowPredicate(seed);
    join.codes.forEach((code, i) => {
      const e = entryAt(ownedCorpus.entries, code);
      if (!seedOk || seedOk(e, join.needsAt(i))) widthAcc.add(e);
    });
  }
  return batchRows => {
    if (signal.aborted) return;
    if (!caughtUp) {
      let k = 0;
      for (; k < batchRows.length; k++) {
        if (flatRowCode(batchRows[k]) !== resumeCtx.join.codes[cursor]) throw new PartialDivergence();
        if (++cursor === resumeCtx.len) { caughtUp = true; streamState.resuming = false; k++; break; }
      }
      if (!caughtUp) return;
      batchRows = batchRows.slice(k);
      if (batchRows.length === 0) return;
    }
    const filter = parseViewFilter(viewSpec);
    const rowOk = filter && flatRowPredicate(filter);
    // The retained result is THIS run's only once the run has placed rows; until then
    // it still holds the PREVIOUS run's, which this emitter must not read either half
    // of. Its anchors would collate a family at a member this view may not contain,
    // and nothing raises an anchor once set; its indices are rows of a superseded
    // result, which the merge would admit as this run's own and duplicate on screen.
    // Both are silent. armPartialResume is the other way in:
    // it sets streamed before this emitter exists, having already built the result for
    // this run via deriveFlatResult, so a resumed stream inherits its own map rather
    // than restarting empty and merging two arrays sorted under different comparators.
    const mine = streamState.streamed ? lastFlatResult : null;
    const anchors = usesEntryAxis(viewSpec.sort) ? (mine?.anchors ?? new Map()) : null;
    const batchIdx = [];
    for (const row of batchRows) {
      const e = rowLastEntry(row), code = flatRowCode(row);
      addFlatRow(join, row);
      if (rowOk && !rowOk(e, row.needs)) continue;
      batchIdx.push(code);
      widthAcc.add(e);
      if (anchors) foldAnchor(anchors, e);
    }
    if (batchIdx.length === 0) return;   // join grew but nothing in-range — no snapshot (join.push already ran)

    // No anchor-drop repair, unlike the transform tier: the scan runs in norm order and
    // an anchor is its family's lowest norm, so the first member seen is final. Feed
    // this emitter out of norm order and mergeSortedIndices silently interleaves.
    const cmp = flatComparator(viewSpec.sort, ownedCorpus, anchors, sortColumn);
    const placed = mine?.indices;

    batchIdx.sort(cmp);
    const batchIndices = FlatRowCodes.from(batchIdx);

    if (!streamState.streamed) {
      streamState.streamed = true;
      retain({ flat: { runId, version: 0, indices: batchIndices, anchors, join, scope, viewSpec, stack, highlighters: compileFlatHighlighters(stack, renderCtx(scope)), column, bracketKey: flatBracketKey(viewSpec.sort, column) } });
    } else {
      lastFlatResult.indices = mergeSortedIndices(placed, batchIndices, cmp);
      lastFlatResult.anchors = anchors;
    }
    lastFlatResult.version++;   // one monotonic counter shared with reproject, so a mid-stream reproject can't collide the version a fetch drops on
    lastFlatResult.bracketKey = flatBracketKey(viewSpec.sort, column);
    lastFlatResult.histogram = flatHistogram(join, filter, scope, ownedCorpus);
    lastFlatResult.widthHints = widthAcc.hints();
    lastFlatResult.stats = flatViewStats(lastFlatResult.indices, ownedCorpus);

    postSnapshot('partial', lastFlatResult);
    maybeTestStopAfterTotal(lastFlatResult.indices.length);
    return maybeTestHoldAtTotal(lastFlatResult.indices.length);
  };
}

// The grouped-tier sibling of makeStreamEmitter. The g.key tiebreak makes the
// incremental merge a total order equal to a from-scratch sortGroups, so completion
// adopts it. Reads `viewSpec` per batch so a mid-stream reproject re-sorts/re-filters.
export function makeTupleStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
  const join = resumeCtx ? resumeCtx.join : [];   // resumed: append past catch-up to the painted join
  let cursor = 0, caughtUp = !resumeCtx;
  return batchGroups => {
    if (signal.aborted) return;
    if (!caughtUp) {
      let k = 0;
      for (; k < batchGroups.length; k++) {
        if (batchGroups[k].key !== resumeCtx.join[cursor].key) throw new PartialDivergence();
        if (++cursor === resumeCtx.len) { caughtUp = true; streamState.resuming = false; k++; break; }
      }
      if (!caughtUp) return;
      batchGroups = batchGroups.slice(k);
      if (batchGroups.length === 0) return;
    }
    const filter = parseViewFilter(viewSpec);
    const cmp = groupRowComparator(viewSpec.sort, stack);
    // Stats on EVERY join group, not just the visible ones: groupSummaries reads
    // _count off the unfiltered join for its width hints.
    for (const g of batchGroups) { cacheGroupStats(g); join.push(g); }

    const visible = applyViewFilterToRows(batchGroups, filter, 'record');
    const sortedBatch = cmp ? [...visible].sort(cmp) : visible;
    if (!streamState.streamed) {
      streamState.streamed = true;
      retain({ grouped: { runId, version: 0, groups: sortedBatch, join, scope, viewSpec, stack, laneKind: 'record', summaries: null } });
    } else if (visible.length === 0) {
      return;   // join grew but no in-range tuple — no view change
    } else {
      lastGroupedResult.groups = cmp
        ? mergeSortedGroups(lastGroupedResult.groups, sortedBatch, cmp)
        : lastGroupedResult.groups.concat(sortedBatch);
    }
    lastGroupedResult.version++;
    lastGroupedResult.summaries = groupSummaries(join, lastGroupedResult.groups, scope, stack, filter);
    postSnapshot('partial', lastGroupedResult);
    maybeTestStopAfterTotal(lastGroupedResult.groups.length);
  };
}

// The packed-record sibling of makeTupleStreamEmitter: append each batch's tuples
// to the packed join and keep the view an ordinal permutation merged by the same
// total comparator (so completion adopts the streamed order). Reads `viewSpec` per
// batch for mid-stream reproject; materializes only the shipped window.
export function makePackedTupleStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
  const join = resumeCtx ? resumeCtx.join : new PackedRecordJoin();
  let cursor = 0, caughtUp = !resumeCtx;
  return batchGroups => {
    if (signal.aborted) return;
    if (!caughtUp) {
      let k = 0;
      for (; k < batchGroups.length; k++) {
        if (batchGroups[k].key !== join.keyOf(ownedCorpus, cursor)) throw new PartialDivergence();
        if (++cursor === resumeCtx.len) { caughtUp = true; streamState.resuming = false; k++; break; }
      }
      if (!caughtUp) return;
      batchGroups = batchGroups.slice(k);
      if (batchGroups.length === 0) return;
    }
    const startOrd = join.count;
    join.appendGroups(batchGroups);
    const filter = parseViewFilter(viewSpec);
    const laneOk = filter && entryPredicate(filter);
    const cmp = recordComparator(viewSpec.sort, join, ownedCorpus);
    const batchOrds = [];
    for (let ord = startOrd; ord < join.count; ord++) {
      if (laneOk && !recordPasses(join, ownedCorpus, ord, laneOk)) continue;
      batchOrds.push(ord);
    }
    const batchView = Int32Array.from(batchOrds);
    if (cmp) batchView.sort(cmp);
    if (!streamState.streamed) {
      // Claim the slot on the first batch even with nothing in range. A filter that
      // admits no tuple would otherwise leave the run looking like it never streamed,
      // and it would be rebuilt from terminal rows the producer no longer retains.
      streamState.streamed = true;
      retain({ grouped: { runId, version: 0, packed: true, join, view: batchView, scope, viewSpec, stack, laneKind: 'record', summaries: null } });
    } else if (batchOrds.length === 0) {
      return;   // join grew but no in-range tuple — no view change
    } else {
      lastGroupedResult.view = cmp
        ? mergeSortedIndices(lastGroupedResult.view, batchView, cmp)
        : concatInt32(lastGroupedResult.view, batchView);
    }
    lastGroupedResult.version++;
    lastGroupedResult.summaries = packedTupleSummaries(join, lastGroupedResult.view, ownedCorpus, scope);
    postSnapshot('partial', lastGroupedResult);
    maybeTestStopAfterTotal(lastGroupedResult.view.length);
  };
}

function concatInt32(a, b) {
  const out = new Int32Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
}

// The transform tier's stream emitter (sibling of makeTupleStreamEmitter), folding
// mirror pairs online into `seen` — the retained UNFILTERED join. It keeps the
// direction `unify` keeps, the lexicographically smaller chain key, whichever arrives
// first: a lead can put the other direction first, and keeping that would make the
// result depend on arrival order. It rebuilds the atoms array for the ↔ promotion
// rather than mutating atoms the executor's terminal unify still reads — in-place
// mutation would corrupt them. Reads `viewSpec` per batch so a mid-stream reproject
// re-sorts/re-filters.
export function makeTransformStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
  const seen = new Map();   // fwd-key → survivor row (every direction) — the retained join
  let caughtUp = !resumeCtx;
  return batchRows => {
    if (signal.aborted) return;
    const filter = parseViewFilter(viewSpec);
    // Ownership rule as in makeStreamEmitter: a NEW run inheriting the superseded
    // run's anchors pre-empts every drop, silently collating a family at a spelling
    // this view does not contain -- the very defect anchoring exists to remove.
    const mine = streamState.streamed ? lastTransformResult : null;
    const anchors = usesEntryAxis(viewSpec.sort) ? (mine?.anchors ?? new Map()) : null;
    const dropped = anchors ? new Set() : null;
    const cmp = chainRowComparator(viewSpec.sort, stack, anchors);
    const chainOk = filter && chainPredicate(filter);
    const newInRange = [];
    let swapped = false;
    for (const raw of batchRows) {
      const row = { atoms: collapseRepeatAtoms(raw.atoms), matched: raw.matched, marking: raw.marking };
      const fwd = chainKey(row);
      const rev = mirrorKey(row);
      let folded = false;
      if (fwd !== rev) {
        const mirror = seen.get(rev);
        if (mirror) {
          const mScores = mirror.atoms.map(a => a.wlEntry.score);
          const rScores = row.atoms.map(a => a.wlEntry.score).reverse();
          if (mScores.every((s, j) => s === rScores[j])) {
            if (fwd < rev) {
              seen.delete(rev);
              seen.set(fwd, { ...row, atoms: promoteMirror(row.atoms) });
              swapped = true;
            } else {
              const shown = !chainOk || chainOk(mirror);
              mirror.atoms = promoteMirror(mirror.atoms);
              if (!shown && chainOk(mirror)) swapped = true;   // the length filter wants its other end
            }
            folded = true;
          }
        }
      }
      if (folded) continue;
      seen.set(fwd, row);
      if (!caughtUp) {
        // Rebuild-and-swap: transform's join is the post-fold survivor SET, not scan order, so
        // it can't cursor-validate — instead rebuild `seen` while the frozen stash paints, and
        // at the survivor-count crossover verify the set matches (a mismatch — e.g. a kept score
        // edit that flipped a mirror fold — is corruption: drop and run cold) then swap to live.
        if (seen.size >= resumeCtx.len) {
          if (!sameKeySet(seen, resumeCtx.keys)) throw new PartialDivergence();
          caughtUp = true;
          streamState.resuming = false;
          lastTransformResult.join = seen;
          lastTransformResult.anchors = anchors;
          lastTransformResult.chains = rebuildTransformView(seen, filter, anchors, viewSpec.sort, stack);
        }
        continue;
      }
      if (!chainOk || chainOk(row)) {
        newInRange.push(row);
        if (anchors && foldChainAnchor(anchors, row)) dropped.add(chainFamily(row));
      }
    }
    if (!caughtUp) return;   // still catching up — the frozen stash keeps painting, count frozen
    if (!streamState.streamed) {
      streamState.streamed = true;
      retain({ transform: { runId, version: 0, chains: [], anchors, join: seen, scope, viewSpec, stack, summaries: null } });
    }
    lastTransformResult.anchors = anchors;
    if (swapped) {
      // The swapped-out direction may already be placed, and may have set its family's
      // anchor, which an incremental merge never raises: rebuild as derive would.
      lastTransformResult.chains = rebuildTransformView(seen, filter, anchors, viewSpec.sort, stack);
    } else if (dropped?.size && lastTransformResult.chains.length) {
      const keep = [];
      for (const c of lastTransformResult.chains) {
        if (dropped.has(chainFamily(c))) newInRange.push(c);
        else keep.push(c);
      }
      lastTransformResult.chains = keep;
    }
    if (!swapped && newInRange.length) {
      newInRange.sort(cmp);
      lastTransformResult.chains = mergeSortedGroups(lastTransformResult.chains, newInRange, cmp);
    }
    lastTransformResult.version++;
    lastTransformResult.summaries = transformSummaries([...seen.values()], lastTransformResult.chains, scope, filter);
    postSnapshot('partial', lastTransformResult);
    maybeTestStopAfterTotal(lastTransformResult.chains.length);
  };
}

const promoteMirror = atoms => atoms.map(a => a.glyph ? { ...a, glyph: '↔' } : a);

// Refills `anchors` in place: the emitter's comparator already closed over that map, so
// a fresh one would leave the rest of a batch merging under stale anchors.
function rebuildTransformView(seen, filter, anchors, sort, stack) {
  const view = applyViewFilterToRows([...seen.values()], filter, 'single');
  if (anchors) { anchors.clear(); for (const r of view) foldChainAnchor(anchors, r); }
  return sortChainRows(view, sort, stack, anchors);
}

// Deletes the consumed entry so the join it hands the resuming emitter (which appends past
// catch-up) is never also aliased by a live cache entry.
export function armPartialResume(runId, cacheKey, tier, viewSpec, scope, stack, streamState) {
  const pe = partialCache.peek(cacheKey);
  if (!pe) return null;
  if (!cacheEntryValid(pe)) { partialCache.delete(cacheKey); return null; }
  partialCache.delete(cacheKey);
  cacheStats.partialHits++;
  const join = unpackJoin(tier, pe.join, pe.corpus);
  const joinLen = join instanceof PackedRecordJoin ? join.count : join.length;
  cacheStats.partialResumeLen = joinLen;
  streamState.streamed = true;
  streamState.resuming = true;   // cleared at crossover; still set at completion ⇒ never caught up (see runOne)
  if (tier === 'flat') {
    retain({ flat: deriveFlatResult(runId, join, viewSpec, scope, stack) });
    postSnapshot('partial', lastFlatResult);
    return { join, len: join.length };
  }
  if (tier === 'tuple') {
    retain({ grouped: deriveGroupResult(runId, join, viewSpec, scope, stack, pe.laneKind) });
    postSnapshot('partial', lastGroupedResult);
    return { join, len: joinLen };
  }
  retain({ transform: deriveTransformResult(runId, join, viewSpec, scope, stack) });
  postSnapshot('partial', lastTransformResult);
  return { len: join.length, keys: transformSurvivorKeys(join) };
}

function transformSurvivorKeys(rows) {
  const keys = new Set();
  for (const row of rows) keys.add(chainKey(row));
  return keys;
}

function sameKeySet(map, keySet) {
  if (map.size !== keySet.size) return false;
  for (const k of map.keys()) if (!keySet.has(k)) return false;
  return true;
}

// admit()'s 1s floor is the admission gate. Two non-obvious skips: `r.runId !== runId` means
// nothing streamed for THIS run (the slot holds a prior run's data — e.g. a bucket-path Umiaq
// aborted in Phase 1, which streams nothing), and `genAtStart` mismatch means a splice mutated
// the corpus under the run, so its join spans two states and must not be stashed.
export function stashPartialOnAbort(runId, serialized, scope, t0, genAtStart) {
  if (ownedConfigVersion !== genAtStart) return;
  const r = lastFlatResult || lastGroupedResult || lastTransformResult;
  if (!r || r.runId !== runId) return;
  if (!ownedCorpusFresh || ownedScope !== scope) return;
  const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
  if (!corpus) return;
  // Freeze transform's live `seen` Map to a survivor array — packJoin takes only an array,
  // and storing the Map would silently break resume.
  const tier = r === lastGroupedResult ? 'tuple' : tierOf(r);
  const join = tier === 'transform' ? transformJoinRows(r.join) : r.join;
  const held = heldBy(r);
  const entry = { held, join: null, tier, laneKind: r.laneKind ?? 'single', scope, corpus };
  const admitted = partialCache.admit(resultCacheKey(serialized, scope), entry, performance.now() - t0, () => {
    entry.join = packJoin(tier, join, corpus);
    return joinBytes(entry.join) + heldBytes(held);
  });
  if (admitted) cacheStats.partialStashes++;
}
