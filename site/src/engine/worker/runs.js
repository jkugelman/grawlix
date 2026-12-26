'use strict';

// ─── Runs ── see docs/worker-protocol.md ─────────────────────────────────────

import { executePipeline, lastPipelineTailMs, streamPlan, artifactsOf } from '../executor.js';
import { defaultSortFor } from '../sort.js';
import { SPACING_TABLE_KEY } from '../space-out.js';
import {
  running, setRunning, pending, setPending, makeSignalShim, deserializeStack, isAbortError, retain,
  lastFlatResult,
} from './state.js';
import { warming, releaseWarmUnigrams, scheduleWarm, neededAssets, reapUnusedAssets } from './assets.js';
import { prerolling, schedulePreroll } from './dice.js';
import {
  cacheStats, setShownArtifacts, shownArtifacts, restoreSpacingTable, resultCacheKey, finishedCache,
  cacheEntryValid, makePrefixResume, makePrepareCache, admitResultToCache,
} from './pipeline-cache.js';
import { serveCacheHit, packableRecordStack, postResult, resultTier, flatJoinFromRows, deriveFlatResult } from './results.js';
import { ownedConfigVersion, ownedCorpus, ownedMerged } from './corpus-store.js';
import {
  armPartialResume, makeStreamEmitter, makePackedTupleStreamEmitter, makeTupleStreamEmitter,
  makeTransformStreamEmitter, stashPartialOnAbort, divergenceError,
} from './streaming.js';
import { retainedResult, postSnapshot } from './rows.js';

// Structural corpus mutations queued here while a run is live. Splicing/reindexing the
// corpus under a streaming run SILENTLY shifts every already-produced row's identity (the
// run resolves position-encoded `_i` against the live corpus) — no crash, just plausibly
// wrong rows. The run loop drains these between runs and at idle instead.
export const deferredCorpusOps = [];

function drainDeferredCorpusOps() {
  while (deferredCorpusOps.length) deferredCorpusOps.shift()();
}

// Without a reply the page waits on the run forever, showing it as busy.
export function postRunFailure({ type, runId, reprojectId }, err) {
  console.error('run failed', err);
  if (type === 'repatch') postMessage({ type: 'reprojectStale', runId, reprojectId });
  else postMessage({ type: 'error', runId, stackRowIndex: null, message: err?.message || String(err) });
}

export async function drainRuns() {
  if (running) return;
  setRunning(true);
  try {
    // Else the run's prepare finds no table (the warm-up took it out to build) and starts
    // one from zero, throwing away everything the warm-up read.
    if (warming) await warming.catch(() => {});
    if (prerolling) await prerolling.catch(() => {});
    for (;;) {
      drainDeferredCorpusOps();   // land queued mutations before the next run reads the corpus
      if (!pending) break;
      const req = pending;
      setPending(null);
      try { await (req.type === 'repatch' ? runRepatch(req) : runOne(req)); }
      catch (err) { postRunFailure(req, err); }
    }
  } finally {
    setRunning(false);
    releaseWarmUnigrams();
    scheduleWarm();
    schedulePreroll();
  }
}

async function runOne({ runId, stack: serialized, sort, scope, existsQuery, scoreRange, lengthRange, rebindQuery }, noResume = false) {
  const signal = makeSignalShim(runId);
  const stack = deserializeStack(serialized);
  cacheStats.partialResumeLen = 0;

  // The UI always supplies a sort; a direct runOnWorker caller may not. Unlike the
  // flat emitter, the transform/tuple emitters crash on a null comparator (`.sort(null)`).
  if (!sort?.length) sort = [defaultSortFor(stack)];

  setShownArtifacts(artifactsOf(stack));
  if (neededAssets(serialized).has('unigrams')) {
    shownArtifacts.add(SPACING_TABLE_KEY);
    await restoreSpacingTable(scope);
  }

  // Cross-run cache probe. The whole serve is synchronous (no yield), so no run can
  // supersede between probe and post — hence no abort re-check inside serveCacheHit.
  const cacheKey = resultCacheKey(serialized, scope);
  const hit = finishedCache.peek(cacheKey);
  if (hit && cacheEntryValid(hit)) {
    serveCacheHit(runId, hit, stack, sort, scoreRange, lengthRange, existsQuery, rebindQuery);
    return;
  }
  cacheStats.cacheMisses++;

  const t0 = performance.now();
  // Stamped for the stash-on-abort's poisoned-partial guard: a reshaping splice that
  // supersedes this run mutates the corpus in place (same object, so cacheEntryValid can't
  // catch it), so a stash spanning it would serve corruption unless this generation held.
  const genAtStart = ownedConfigVersion;
  reapUnusedAssets(serialized);
  const resume = makePrefixResume(serialized, scope);
  const prepareCache = makePrepareCache(scope);

  let out;
  const streamState = { streamed: false };
  // The view spec is a MUTABLE object shared with the retained result: a mid-stream
  // `reproject` mutates it in place, and the emitter re-reads it each batch, so a
  // sort/filter change re-derives the view without re-running the join.
  const viewSpec = { sort, scoreRange, lengthRange };
  const { tier } = streamPlan(stack);
  // See docs/pipeline.md § Streaming results. `noResume` re-enters cold after a divergence.
  const resumeCtx = noResume ? null : armPartialResume(runId, cacheKey, tier, viewSpec, scope, stack, streamState);
  try {
    const emit = tier === 'flat' ? makeStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx)
      : tier === 'tuple' ? (packableRecordStack(stack) ? makePackedTupleStreamEmitter : makeTupleStreamEmitter)(runId, viewSpec, scope, stack, signal, streamState, resumeCtx)
      : tier === 'transform' ? makeTransformStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx)
      : null;
    const onProgress = fraction => { if (!signal.aborted) postMessage({ type: 'progress', runId, fraction }); };
    out = await executePipeline(ownedCorpus, stack, signal, { emit, resume, onProgress, vocab: ownedMerged, prepareCache });
  } catch (e) {
    if (isAbortError(e) || signal.aborted) { stashPartialOnAbort(runId, serialized, scope, t0, genAtStart); return; }
    if (divergenceError(e)) {
      retain({});   // drop the painted (corrupt) partial
      return runOne({ runId, stack: serialized, sort, scope, existsQuery, scoreRange, lengthRange, rebindQuery }, true);
    }
    postMessage({ type: 'error', runId, stackRowIndex: stackRowIndex(stack, e), message: e?.message || String(e) });
    return;
  }
  if (signal.aborted) { stashPartialOnAbort(runId, serialized, scope, t0, genAtStart); return; }
  if (streamState.resuming) {   // re-run finished without reaching the stash length — determinism broke, redo cold
    retain({});
    return runOne({ runId, stack: serialized, sort, scope, existsQuery, scoreRange, lengthRange, rebindQuery }, true);
  }

  const { tier: rtier, r } = postResult(runId, out, viewSpec, scope, stack, existsQuery, rebindQuery, streamState.streamed);
  admitResultToCache(cacheKey, rtier, r, out, scope, lastPipelineTailMs());
}

// Refresh-on-consent's fast path for a FLAT displayed result: re-derive the join over
// the freshly-spliced corpus and ship a `reprojected` snapshot — a background structural
// update refreshes the set in place, no chip. Only flat qualifies: its rows match
// per-entry, so an add/delete is a cheap re-scan; a combination tier (tuple/group/
// transform) can gain a result from an added entry PARTNERING an existing one — a
// re-scan misses that, so those still freeze + chip. Rides drainRuns because running its
// executePipeline concurrently with a real run corrupts the shared retained result and
// the prefix cache it seeds/offers into, both silently.
async function runRepatch({ runId, reprojectId, stack: serialized, sort, scoreRange, lengthRange }) {
  // A scope/config change since the run would make the retained rows name the wrong
  // entries (the handleReproject guard); reply stale so main re-runs instead of tearing.
  if (!lastFlatResult || !retainedResult(runId)) {
    postMessage({ type: 'reprojectStale', runId, reprojectId });
    return;
  }
  const signal = makeSignalShim(runId);
  const stack = deserializeStack(serialized);
  if (!sort?.length) sort = [defaultSortFor(stack)];
  reapUnusedAssets(serialized);

  let out;
  try {
    out = await executePipeline(ownedCorpus, stack, signal,   // buffered (no emit): one atomic snapshot, not a strobing re-stream
      { resume: makePrefixResume(serialized, lastFlatResult.scope), vocab: ownedMerged, prepareCache: makePrepareCache(lastFlatResult.scope) });
  } catch (e) {
    // Aborted ⇒ a newer run superseded us and refreshes the display, so reply nothing
    // (main's pending reproject self-heals); a real error re-runs.
    if (isAbortError(e) || signal.aborted) return;
    postMessage({ type: 'reprojectStale', runId, reprojectId });
    return;
  }
  if (signal.aborted) return;
  if (resultTier(out, stack) !== 'flat') {
    postMessage({ type: 'reprojectStale', runId, reprojectId });
    return;
  }

  const { scope } = lastFlatResult;
  const prevVersion = lastFlatResult.version;
  const join = flatJoinFromRows(out.rows);
  retain({ flat: deriveFlatResult(runId, join, { sort, scoreRange, lengthRange }, scope, stack) });   // fresh join, live corpus — drops the gap-cover pin
  lastFlatResult.version = prevVersion + 1;   // keep the shared counter monotonic so a late fetchRows still drops
  postSnapshot('reprojected', lastFlatResult, reprojectId);
}

export function stackRowIndex(stack, e) {
  const idx = stack.indexOf(e?.stackRow);
  return idx === -1 ? null : idx;
}
