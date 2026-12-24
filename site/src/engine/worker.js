// ─── Pipeline worker host ── see docs/worker-protocol.md ─────────────────────

import { MERGED_ID } from '../core/constants.js';
import { TOOLS, makeToolRow, toolAssets, configureUmiaq, configureWeave } from './tools.js';
import { installFixtureTools, releaseFixtureHold } from './fixture-tools.js';
import { executePipeline, hasMarkings, distinctEntryRows, needsPredicate, runDetachedBuild, configureExecutorYield, lastPipelineSeedFrom, lastPipelineTailMs, bottomLineAtoms, applyViewFilterToRows, isOneWord, entryPredicate, chainPredicate, rowLastEntry, rowAtoms, collapseRepeatAtoms, chainKey, mirrorKey, streamPlan, cacheGroupStats, currentAtomCount } from './executor.js';
import { GdsCache, RoleCache } from './gds-cache.js';
import { sortGroups, sortChainRows, activeGroupRow, activeFlatColumn, groupRowComparator, chainRowComparator, chainSortTier, defaultSortFor, entrySortKey, foldAnchor, foldChainAnchor, chainFamily, chainAnchors, usesEntryAxis, compareValues, collationKey } from './sort.js';
import { PackedRecordJoin, packRecordJoin, materializeRecordRow, recordView, recordComparator, recordPasses, PackedGroupJoin, tryPackGroupJoin, buildGroupFlyweights, materializeGroupRow } from './packed-join.js';
import {
  configureIO as configureSegmenterIO, setUnigramCorpus, configureSpaceOutBigrams,
  rankedSplits, SPACE_OUT_WINDOWS, loadUnigramCorpus, hasUnigramCorpus,
} from './segmenter.js';
import { bestSpaceOutSplit, buildSpacingTable, loadSpacingCorpus, spacingReader, SPACING_PASS } from './space-out.js';
import { configureIO as configurePhoneticsIO, loadCmuDict } from './phonetics.js';
import { translatePhoneQuery, queryWordReader } from './phone-query.js';
import { DATA_ASSETS, getDataAsset } from './assets.js';
import { configureRelationsIO } from './twins-wordnet.js';
import { parseWordlist, toNorm, displayOf, isUnspaced } from './norm.js';
import { findOccurrences, findEntryOccurrences, buildFindMatcher, FIND_MATCH_CAP } from './find.js';
import { matchesRange, parseViewFilter } from './range.js';
import { compileRescoreRules } from './rescore.js';
import { countRules } from './rule-counts.js';
import { sourceAccessor, invalidateSourceAccessor, parseWordlistColumns, columnsFromEntries, rescoreColumns, colsToRecord, colsFromRecord } from './sources.js';
import { buildCorpus, assignFamilies, scopeSourceIds, mergedContributors, resolveEditSeedWinner, findRow, familyOf, bestRowForNorm, mergedNormLowerBound, mergedRowsForNorm, preferRow, computeBucket, computeMergedBucket, diffWordlistEntries, isDistinguishing, concreteDisplay, winsMergedRow } from './corpus.js';
import { familyKey, generateRelativeNorms, configureCommonWords, configureSpellings,
         nameParts, nameAnchorRun, NAME_RELATIVE_CAP } from './morphology.js';
import { COMMON_WORDS, LEMMA_BASES } from './common-words-data.js';
import { SPELLINGS } from './spellings-data.js';
import { SPACE_OUT_BIGRAMS } from './space-out-bigrams-data.js';
import { getHistogramLayout, invalidateHistogramLayout, bucketCounts } from './histogram.js';
import { computeStatsRaw } from './stats.js';
import { rowCode, codeIndex, codeMarking, entryAt, countRepeats, neighborRows, FlatJoin, FlatRowCodes } from './flat-row.js';
import { makeWidthHintAcc, computeWidthHints, computeCorpusWidthBound } from './width-hints.js';
import { compileFlatHighlighters, compileFlatColumn, replayFlatRow } from './flat-highlight.js';
import { serializeEntries } from './serialize.js';
import { prerollContext, withRolledEntry } from './preroll.js';
import { threeWayMergeEdits, sameEditsEntries } from './edits-merge.js';
import { applyEditsWriteSet, planEntryWrite } from './edit-plan.js';

configureCommonWords(COMMON_WORDS, LEMMA_BASES);
configureSpellings(SPELLINGS);
configureSpaceOutBigrams(SPACE_OUT_BIGRAMS);

// scheduler.yield() (the executor's default) starves the worker's run/cancel
// message on Chromium and a microtask yield never delivers it — either silently
// breaks supersession. setTimeout(0) is the one yield the B1 spike proved
// preempts an in-flight run. ~30ms is a cancellation-latency dial, not
// correctness.
configureExecutorYield({
  yieldImpl: () => new Promise(r => setTimeout(r, 0)),
  intervalMs: 30,
});

// Data IDB access. idbGet/idbPut/readWordlist live in data/storage.js, a layer
// the engine can't import, so the worker opens the SAME DB/store itself for both
// the segmenter's unigram corpus and wordlist text. name/version/store MUST track
// storage.js's openDB, else it silently opens a different or wrong-version DB and
// the shared cache stops being shared (a re-fetch, not an error).
const DATA_IDB_NAME = 'grawlix';
const DATA_IDB_STORE = 'data';
let _dataDb = null;
function dataDb() {
  if (_dataDb) return _dataDb;
  _dataDb = new Promise((resolve, reject) => {
    const req = indexedDB.open(DATA_IDB_NAME, 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore(DATA_IDB_STORE);
    req.onsuccess = e => resolve(e.target.result);
    req.onerror = () => reject(req.error);
  });
  return _dataDb;
}
function idbGet(key) {
  return dataDb().then(db => new Promise(resolve => {
    const req = db.transaction(DATA_IDB_STORE, 'readonly').objectStore(DATA_IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => resolve(null);
  }));
}
// Must write the SAME record Storage.writeWordlist would (key 'data_' + dbKey,
// the serialized text): main skips its own My Edits write, so any divergence here
// silently becomes the persisted My Edits truth, surfacing only on reload.
async function idbPut(key, val) {
  const db = await dataDb();
  return new Promise(resolve => {
    const tx = db.transaction(DATA_IDB_STORE, 'readwrite');
    tx.objectStore(DATA_IDB_STORE).put(val, key);
    tx.oncomplete = resolve;
    tx.onerror = resolve;
  });
}
function idbDelete(key) {
  return dataDb().then(db => new Promise(resolve => {
    const tx = db.transaction(DATA_IDB_STORE, 'readwrite');
    tx.objectStore(DATA_IDB_STORE).delete(key);
    tx.oncomplete = resolve;
    tx.onerror = resolve;
  }));
}
// getKey reports presence without deserializing the value — the asset record can
// be megabytes, and the freshness check must not pull it just to ask "is it cached?"
function idbHasKey(key) {
  return dataDb().then(db => new Promise(resolve => {
    const req = db.transaction(DATA_IDB_STORE, 'readonly').objectStore(DATA_IDB_STORE).getKey(key);
    req.onsuccess = () => resolve(req.result !== undefined);
    req.onerror = () => resolve(false);
  }));
}
// Mirrors storage.js's Storage.readWordlist: wordlist text is keyed 'data_' + dbKey.
function readWordlistText(sourceId) {
  return idbGet('data_' + sourceId);
}
configureSegmenterIO({ idbGet, idbPut });
// Resolved here, not in phonetics.js: main.js bundles that module too, at src/,
// where the same relative path lands outside the site. A lab page's worker
// (lab/<name>/worker.js) sits at this module's depth, so the path holds there too.
configurePhoneticsIO({ idbGet, idbPut, supplementUrl: new URL('../../data/cmu-supplement.dict', import.meta.url).href });
configureRelationsIO({ idbGet, idbPut, url: new URL('../../data/twins-wordnet.txt', import.meta.url).href });

async function handleCheckAssets() {
  for (const asset of DATA_ASSETS) {
    if (!asset.autoUpdate) continue;
    try {
      if (!(await idbHasKey(asset.dataIdbKey))) continue;   // never loaded → skip
      const resp = await fetch(asset.url, { method: 'HEAD' });
      const remote = resp.ok ? resp.headers.get('content-length') : null;
      if (!remote) continue;
      const stored = await idbGet(asset.sizeIdbKey);
      // A cache from before the size key existed has no baseline — establish one
      // now rather than reading its absence as a change and re-downloading.
      if (!stored) { await idbPut(asset.sizeIdbKey, remote); continue; }
      if (remote === stored) continue;
      const wasLoaded = asset.has();
      asset.invalidate();
      await idbDelete(asset.dataIdbKey);
      await idbDelete(asset.sizeIdbKey);
      // Refetch now only when it was in active use; otherwise leave it cleared so
      // the next on-demand load fetches it, rather than forcing an unused download.
      if (wasLoaded) await asset.load();
    } catch { /* offline — leave the cached asset in place */ }
  }
}

// ─── State ───────────────────────────────────────────────────────────────────

let latestRunId = -1;       // the supersession key; a `run`/`cancel` advances it
let pending = null;
let running = false;
// Structural corpus mutations queued here while a run is live. Splicing/reindexing the
// corpus under a streaming run SILENTLY shifts every already-produced row's identity (the
// run resolves position-encoded `_i` against the live corpus) — no crash, just plausibly
// wrong rows. The run loop drains these between runs and at idle instead.
const deferredCorpusOps = [];
let lastFlatResult = null;  // { runId, indices, scope, highlighters } retained to serve `fetchRows`
let lastGroupedResult = null;  // eager set: { runId, groups, join, scope }; packed record: { runId, packed, join, view, scope } — retained to serve fetchGroups/fetchGroupChains
let lastTransformResult = null;  // { runId, chains, scope, version } — sorted+filtered transform chains; grows mid-stream, version bumped per batch for the fetch-drop guard
let diffCounter = 0;
// diffId -> { added, deleted, rescored } (lean, full, sorted) — retained to serve
// `fetchDiffRows`. Unlike lastFlatResult et al., it must NOT be cleared on a run or
// syncConfig: it holds lean copies (names no corpus) and outlives runs; main frees
// each entry by UI reachability (`freeDiff`).
const retainedDiffs = new Map();
let lastNeededAssetsSig = null;
let lastNeededAssets = new Set();
let selfConfig = null;
const mergeMode = () => selfConfig?.mergeMode ?? 'first';
let ownedBuilt = null;      // the retained per-source rich wordlists from the last syncConfig
let ownedMerged = null;     // eager self-built MERGED corpus; feeds the config summaries regardless of active scope
let ownedCorpus = null;     // eager self-built ACTIVE-scope corpus; the run-path corpus when fresh + scope-matched, else enrichment-only
// An entry's index in ownedCorpus.entries lives on the entry as `_i` (see
// indexCorpusEntries), not a side Map: the Map cost ~40 MB of pure overhead at ~750K
// rows — invisible on desktop, fatal on iOS's shared jetsam budget, so don't reintroduce it.
let ownedScope = null;      // the scope `ownedCorpus` is built for; paired with ownedCorpusFresh to gate enrichment
// Union of EVERY configured source's rescored scores (enabled AND disabled, not
// deduped). Must be recomputed ONLY per syncConfig — never per run, never from
// the enabled-only/deduped ownedCorpus — or main's badge colors silently shift
// on a scope switch or keystroke, a regression no error surfaces.
let ownedAllSourcesAxis = { mode: 'empty', slots: [], min: null, max: null };
let ownedConfigVersion = 0;
// Supersession key for syncConfig builds. A config change can fire two re-syncs
// (the completeness hook before an import's IDB write, the post-write one after);
// only the LATEST build may commit, or the premature build — which read stale IDB
// text — could set ownedCorpus + fresh=true with stale data and corrupt rows.
let latestSyncToken = 0;
// Which syncConfig owns the in-flight build. Distinct from latestSyncToken, which
// edits, fetches and disk merges also bump: a build superseded only by those must
// retry against the new data, not drop its config, or the new enabled flags and
// rules are silently lost until the next resync.
let latestConfigToken = 0;
// A false positive (enriching from a mismatched ownedCorpus) silently corrupts
// every rendered row; a false negative just falls back to index-only — so this
// guard stays conservative. Because a snapshot no longer clears it, the paired
// ownedScope (scope-equality at the fetch site) is load-bearing: without it a
// scoped run could enrich from a merged ownedCorpus and ship wrong rows.
let ownedCorpusFresh = false;

// ─── Stack deserialization ───────────────────────────────────────────────────
// makeToolRow seeds param defaults; the wire params then overwrite. Reversed,
// defaults would clobber the user's params and the executor would silently run a
// different stack than the URL/main thread describes.
function deserializeStack(serialized) {
  const rows = [];
  for (const { tool, params, grouped, invert, reverse } of serialized) {
    if (!TOOLS[tool]) continue;
    const row = makeToolRow(tool);
    if (params) row.params = { ...row.params, ...params };
    if (grouped) row.grouped = true;
    if (invert) row.invert = true;
    if (reverse) row.reverse = true;
    rows.push(row);
  }
  return rows;
}

// ─── Run loop & supersession ─────────────────────────────────────────────────
// A superseded run must post NOTHING (it just stops): the protocol has the
// client reap it by runId, and a stray late `result` for a stale run would
// overwrite the live one on the main thread with no error anywhere.
function makeSignalShim(thisRunId) {
  return {
    get aborted() { return thisRunId !== latestRunId; },
    get reason() { return undefined; },
  };
}

function isAbortError(e) {
  return e?.name === 'AbortError';
}

class PartialDivergence extends Error {}
// The executor rewraps a mid-tool emit throw as ToolStageError, so unwrap `.cause` too —
// miss it and a PartialDivergence goes uncaught, silently serving the corrupt partial.
function divergenceError(e) {
  return e instanceof PartialDivergence ? e : (e?.cause instanceof PartialDivergence ? e.cause : null);
}
let lastPartialResumeLen = 0;

// Test-only: a run self-supersedes by bumping its OWN latestRunId once its total crosses the armed
// depth, aborting + stashing through the real path at a deterministic depth — no abort-vs-completion race.
let _testStopAfterTotal = 0;
function maybeTestStopAfterTotal(total) {
  if (_testStopAfterTotal > 0 && total >= _testStopAfterTotal) { _testStopAfterTotal = 0; latestRunId++; }
}

let _testHoldAtTotal = 0, _releaseRun = null;
function maybeTestHoldAtTotal(total) {
  if (!_testHoldAtTotal || total < _testHoldAtTotal) return;
  _testHoldAtTotal = 0;
  return new Promise(r => { _releaseRun = r; });
}

function drainDeferredCorpusOps() {
  while (deferredCorpusOps.length) deferredCorpusOps.shift()();
}

async function drainRuns() {
  if (running) return;
  running = true;
  try {
    // Else the run's prepare finds no table (the warm-up took it out to build) and starts
    // one from zero, throwing away everything the warm-up read.
    if (warming) await warming.catch(() => {});
    if (prerolling) await prerolling.catch(() => {});
    for (;;) {
      drainDeferredCorpusOps();   // land queued mutations before the next run reads the corpus
      if (!pending) break;
      const req = pending;
      pending = null;
      await (req.type === 'repatch' ? runRepatch(req) : runOne(req));
    }
  } finally {
    running = false;
    releaseWarmUnigrams();
    scheduleWarm();
    schedulePreroll();
  }
}

// ─── Idle warm-up ────────────────────────────────────────────────────────────
// Builds the active scope's spacing table while idle. Any run, corpus change, or edit
// aborts it, and the run waits for the abort to cache its partial table (drainRuns).

const WARM_IDLE_MS = 1000;
let warmTimer = null;
let warmActive = false;
let warming = null;   // the build itself; a run never waits on the corpus load before it
// Weak: a strong ref would pin a released corpus through the rebuild that replaces it.
const warmTried = new WeakMap();   // corpus → ownedConfigVersion
// Set while the unigram corpus is resident only because a warm-up loaded it. The ~100 MB+
// would otherwise stay until some later run's reap, which acts only when its needed set changes.
let unigramsWarmOnly = false;

function scheduleWarm() {
  if (warmTimer) return;
  warmTimer = setTimeout(() => {
    warmTimer = null;
    if (running || pending || warmActive || prerolling) return;
    warmActive = true;
    warmSpacingTable().finally(() => { warmActive = false; releaseWarmUnigrams(); schedulePreroll(); });
  }, WARM_IDLE_MS);
}

// Once per corpus: a table the pool evicted waits for a run, or warm-ups and eviction churn.
function warmNeeded() {
  if (!ownedCorpusFresh || !ownedCorpus || !ownedMerged) return false;
  if (warmTried.get(ownedCorpus) === ownedConfigVersion) return false;
  return !SPACING_PASS.built(makePrepareCache(ownedScope));
}

function markWarmTried() {
  if (ownedCorpus) warmTried.set(ownedCorpus, ownedConfigVersion);
}

async function warmSpacingTable() {
  if (!warmNeeded()) return;
  const unigrams = getDataAsset('unigrams');
  try {
    // A visitor who never used a word-reading tool would otherwise download the corpus for nothing.
    if (!(await idbHasKey(unigrams.dataIdbKey))) { markWarmTried(); return; }
    if (!unigrams.has()) {
      unigramsWarmOnly = true;
      await loadSpacingCorpus();
    }
  } catch { markWarmTried(); return; }
  // Read only now: held across the awaits, a corpus a rebuild released would stay pinned.
  if (running || pending || !warmNeeded()) { scheduleWarm(); return; }
  const corpus = ownedCorpus, scope = ownedScope, gen = ownedConfigVersion;
  const stale = () => running || pending || !ownedCorpusFresh
    || ownedCorpus !== corpus || ownedScope !== scope || ownedConfigVersion !== gen;
  const signal = { get aborted() { return stale(); }, reason: undefined };
  try {
    warming = runDetachedBuild(corpus, ownedMerged, signal, makePrepareCache(scope), buildSpacingTable);
    await warming;
    markWarmTried();
  } catch {
    if (stale()) scheduleWarm();
    else markWarmTried();
  } finally {
    warming = null;
  }
}

// ─── Dice pre-roll ── see docs/worker-protocol.md § `preroll` ─────────────────

const PREROLL_QUEUE = 4;           // rolls held, strong ones first
const PREROLL_MISS_CAP = 40;       // probes in a row without a strong roll before giving up on one
let prerollWant = null;            // the latest `preroll` request; null once stopped or a run arrives
let prerollBuf = { context: null, queue: [], tried: 0, misses: 0, exhausted: false };
let prerolling = null;             // the probe loop in flight, which a run waits out (drainRuns)
let prerollProbe = null;           // the probe in flight: { display, key, join, adopted, ... }
let prerollAdoptions = 0;
let _testPrerollHold = null;       // test-only: a probe parks after its first batch until released

function handlePreroll(data) {
  const context = prerollContext(data.stack, data.row, data.param, data.scope, data.scoreRange, data.lengthRange);
  if (prerollBuf.context !== context) prerollBuf = { context, queue: [], tried: 0, misses: 0, exhausted: false };
  const current = (data.stack[data.row]?.params?.[data.param] ?? '').trim();
  const before = prerollBuf.queue.length;
  prerollBuf.queue = prerollBuf.queue.filter(r => r.display !== current);
  if (prerollBuf.queue.length !== before) { prerollBuf.misses = 0; prerollBuf.exhausted = false; }
  // Same context: keep the request object, or the probe in flight reads as superseded.
  if (prerollWant?.context === context) prerollWant.current = current;
  else prerollWant = { ...data, context, current, canBeStrong: deserializeStack(data.stack)[data.row]?.def.diceStrong != null };
  postPrerollState();
  schedulePreroll();
}

function prerollNeeded() {
  const b = prerollBuf;
  if (b.exhausted) return false;
  if (b.queue.length < PREROLL_QUEUE) return true;
  return !!prerollWant?.canBeStrong && b.misses < PREROLL_MISS_CAP && b.queue.some(r => !r.strong);
}

// Strong rolls go ahead of the others, oldest first within each kind; a strong
// roll arriving at a full queue replaces the newest other one.
function enqueueRoll(buf, roll) {
  const q = buf.queue;
  if (roll.strong) {
    const firstWeak = q.findIndex(r => !r.strong);
    if (firstWeak < 0) { if (q.length < PREROLL_QUEUE) q.push(roll); return; }
    if (q.length >= PREROLL_QUEUE) q.pop();
    q.splice(firstWeak, 0, roll);
  } else if (q.length < PREROLL_QUEUE) {
    q.push(roll);
  }
}

function schedulePreroll() {
  if (!prerollWant || prerolling || running || pending || warmActive || !prerollNeeded()) return;
  const want = prerollWant;
  prerolling = (async () => {
    try {
      while (prerollWant === want && !running && !pending && prerollNeeded()) {
        if (!(await runPrerollProbe(want))) break;
      }
    } finally {
      prerolling = null;
      prerollProbe = null;
      postPrerollState();
    }
  })();
}

function postPrerollState() {
  const { context, queue, tried, misses, exhausted } = prerollBuf;
  const probe = prerollProbe && !prerollProbe.adopted ? prerollProbe : null;
  postMessage({ type: 'prerollState', context, queue: queue.map(r => ({ display: r.display, strong: r.strong })), tried,
    gaveUp: exhausted || (!!prerollWant?.canBeStrong && misses >= PREROLL_MISS_CAP),
    probing: probe?.display ?? null, adoptions: prerollAdoptions });
}

async function runPrerollProbe(want) {
  if (!ownedCorpusFresh || !ownedCorpus || ownedScope !== want.scope) return false;
  const corpus = ownedCorpus, scope = ownedScope, gen = ownedConfigVersion, buf = prerollBuf;
  const filter = parseViewFilter({ scoreRange: want.scoreRange, lengthRange: want.lengthRange });
  const taken = new Set([want.current, ...buf.queue.map(r => r.display)]);
  const rolled = rollEntry(corpus.entries, filter, taken);
  if (!rolled) { buf.exhausted = true; return false; }
  const display = displayOf(rolled);

  const serialized = withRolledEntry(want.stack, want.row, want.param, display);
  const stack = deserializeStack(serialized);
  // A flat stack streams into a join of its own, so a click on the die can take
  // the probe over (adoptPrerollProbe) and show what it has found so far.
  const probe = prerollProbe = {
    display, serialized, stack, scope, corpus, gen, key: resultCacheKey(serialized, scope),
    flat: streamPlan(stack).tier === 'flat', join: new FlatJoin(), emitter: null, adopted: null,
  };
  const stale = () => prerollWant !== want || prerollBuf !== buf || running || pending || !ownedCorpusFresh
    || ownedCorpus !== corpus || ownedScope !== scope || ownedConfigVersion !== gen;
  const signal = { get aborted() { return probe.adopted ? probe.adopted.runId !== latestRunId : stale(); }, reason: undefined };
  postPrerollState();
  const onProgress = fraction => {
    if (probe.adopted && !signal.aborted) postMessage({ type: 'progress', runId: probe.adopted.runId, fraction });
  };
  const emit = probe.flat ? batchRows => {
    if (probe.emitter) return probe.emitter(batchRows);
    for (const row of batchRows) addFlatRow(probe.join, row);
    if (_testPrerollHold?.armed) { _testPrerollHold.armed = false; return _testPrerollHold.promise; }
  } : null;
  let out;
  try {
    out = await executePipeline(corpus, stack, signal, {
      emit, resume: makePrefixResume(serialized, scope), onProgress, vocab: ownedMerged, prepareCache: makePrepareCache(scope),
    });
  } catch (e) {
    if (probe.adopted) finishAdoptedProbe(probe, null, e);
    return false;
  }
  if (probe.adopted) { finishAdoptedProbe(probe, out, null); return false; }
  if (stale()) return false;

  const tier = resultTier(out, stack);
  admitResultToCache(probe.key, tier, { join: terminalJoin(tier, out.laneKind, out.rows, stack) },
    out, scope, lastPipelineTailMs());
  buf.tried++;
  const strong = rollIsStrong(stack, want.row, tier, out.rows, scope, filter);
  buf.misses = strong ? 0 : buf.misses + 1;
  enqueueRoll(buf, { display, strong });
  keepRollsWarm(want, scope);
  prerollProbe = null;
  postPrerollState();
  return true;
}

// A click on the die while a roll is still probing sends a `run` for exactly
// the probe's stack. Rather than start over, the run takes the probe over: it
// paints the rows found so far and streams the rest under the run's id. Only a
// flat probe streams a join to hand over.
function adoptPrerollProbe(data) {
  const p = prerollProbe;
  if (!p || p.adopted || !p.flat || running || pending) return false;
  if (data.scope !== p.scope || resultCacheKey(data.stack, data.scope) !== p.key) return false;
  if (!ownedCorpusFresh || ownedCorpus !== p.corpus || ownedConfigVersion !== p.gen) return false;
  running = true;
  prerollAdoptions++;
  const { runId, scope } = data;
  const sort = data.sort?.length ? data.sort : [defaultSortFor(p.stack)];
  const viewSpec = { sort, scoreRange: data.scoreRange, lengthRange: data.lengthRange };
  const streamState = { streamed: true };
  lastFlatResult = deriveFlatResult(runId, p.join, viewSpec, scope, p.stack);
  lastGroupedResult = lastTransformResult = null;
  postFlatSnapshot('partial', runId);
  p.emitter = makeStreamEmitter(runId, viewSpec, scope, p.stack, makeSignalShim(runId), streamState, { join: p.join, len: p.join.length, caughtUp: true });
  p.adopted = { runId, data, viewSpec, streamState, t0: performance.now() };
  lastPartialResumeLen = 0;
  return true;
}

// The adopted probe's terminal, as runOne's: a supersession stashes the
// partial, an error reports, and a finish ships the streamed result.
function finishAdoptedProbe(p, out, err) {
  const { runId, data, viewSpec, streamState, t0 } = p.adopted;
  try {
    if (err || runId !== latestRunId) {
      if (isAbortError(err) || runId !== latestRunId) stashPartialOnAbort(runId, p.serialized, p.scope, t0, p.gen);
      else postMessage({ type: 'error', runId, stackRowIndex: stackRowIndex(p.stack, err), message: err?.message || String(err) });
      return;
    }
    const { tier, r } = postResult(runId, out, viewSpec, p.scope, p.stack, data.existsQuery, data.rebindQuery, streamState.streamed);
    admitResultToCache(p.key, tier, r, out, p.scope, lastPipelineTailMs());
  } finally {
    running = false;
    drainRuns();   // a run that arrived meanwhile queued behind this one
  }
}

// A tool may memoize per query in a small LRU (Twins' slots); each probe adds
// one, which would push out the shown query's and the queued rolls' memos
// and make the click re-score every row. Replaying their columns keeps them
// the most recent.
function keepRollsWarm(want, scope) {
  for (const display of [want.current, ...prerollBuf.queue.map(r => r.display)]) {
    if (!display) continue;
    const stack = deserializeStack(withRolledEntry(want.stack, want.row, want.param, display));
    if (activeFlatColumn(stack)) compileFlatColumn(stack, renderCtx(scope));
  }
}

// The column guard matters: another filter's column would judge the roll by its scale.
// Only rows the view filters keep count: a hidden score-0 spelling of the rolled
// entry is a near-perfect twin, and would light the die for a roll that shows none.
function rollIsStrong(stack, rowIdx, tier, rows, scope, filter) {
  const threshold = stack[rowIdx]?.def.diceStrong;
  if (threshold == null || tier !== 'flat' || activeFlatColumn(stack)?.row !== stack[rowIdx]) return false;
  const column = compileFlatColumn(stack, renderCtx(scope));
  const shown = filter && entryPredicate(filter);
  return rows.some(row => {
    const e = rowLastEntry(row);
    if (shown && !shown(e)) return false;
    const v = column.value(e);
    return typeof v === 'number' && v >= threshold;
  });
}

function releaseWarmUnigrams() {
  if (!unigramsWarmOnly || running || pending || warmActive) return;
  unigramsWarmOnly = false;
  if (!lastNeededAssets.has('unigrams')) getDataAsset('unigrams').invalidate();
}

function neededAssets(serialized) {
  const needed = new Set();
  for (const { tool, params } of serialized) {
    if (TOOLS[tool]) for (const asset of toolAssets(TOOLS[tool], params)) needed.add(asset);
  }
  return needed;
}

// Frees ~100 MB+ the moment no row needs it; that resident weight can tip iOS's
// shared jetsam budget into a reload. Keyed on the set of assets the stack needs,
// not on the stack: the Search bar's match mode decides whether the unigram
// corpus is needed, and its pattern changes every keystroke. Don't "tidy"
// invalidate() into also deleting the IDB key (as handleCheckAssets does) —
// re-adding would then re-fetch. Cache freshness needs no hook here: the prefix
// cache keys by prefix (a changed row keys a different prefix) and gates every
// seed on the corpus-object identity test, so a stale tile is dropped at probe
// time rather than proactively.
function reapUnusedAssets(serialized) {
  const needed = neededAssets(serialized);
  const sig = [...needed].sort().join('\0');
  if (sig === lastNeededAssetsSig) return;
  lastNeededAssetsSig = sig;
  lastNeededAssets = needed;
  for (const asset of DATA_ASSETS) {
    if (asset.has() && !needed.has(asset.key)) asset.invalidate();
  }
}

async function runOne({ runId, stack: serialized, sort, scope, existsQuery, scoreRange, lengthRange, rebindQuery }, noResume = false) {
  const signal = makeSignalShim(runId);
  const stack = deserializeStack(serialized);
  lastPartialResumeLen = 0;

  // The UI always supplies a sort; a direct runOnWorker caller may not. Unlike the
  // flat emitter, the transform/tuple emitters crash on a null comparator (`.sort(null)`).
  if (!sort?.length) sort = [defaultSortFor(stack)];

  // Cross-run cache probe. The whole serve is synchronous (no yield), so no run can
  // supersede between probe and post — hence no abort re-check inside serveCacheHit.
  const cacheKey = resultCacheKey(serialized, scope);
  const hit = finishedCache.peek(cacheKey);
  if (hit && cacheEntryValid(hit)) {
    serveCacheHit(runId, hit, stack, sort, scoreRange, lengthRange, existsQuery, rebindQuery);
    return;
  }
  cacheMisses++;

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
      lastFlatResult = lastGroupedResult = lastTransformResult = null;   // drop the painted (corrupt) partial
      return runOne({ runId, stack: serialized, sort, scope, existsQuery, scoreRange, lengthRange, rebindQuery }, true);
    }
    postMessage({ type: 'error', runId, stackRowIndex: stackRowIndex(stack, e), message: e?.message || String(e) });
    return;
  }
  if (signal.aborted) { stashPartialOnAbort(runId, serialized, scope, t0, genAtStart); return; }
  if (streamState.resuming) {   // re-run finished without reaching the stash length — determinism broke, redo cold
    lastFlatResult = lastGroupedResult = lastTransformResult = null;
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
  if (!lastFlatResult || lastFlatResult.runId !== runId || !ownedCorpus || !ownedCorpusFresh || ownedScope !== lastFlatResult.scope) {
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
  lastFlatResult = deriveFlatResult(runId, join, { sort, scoreRange, lengthRange }, scope, stack);   // fresh join, live corpus — drops the gap-cover pin
  lastGroupedResult = null;
  lastTransformResult = null;
  lastFlatResult.version = prevVersion + 1;   // keep the shared counter monotonic so a late fetchRows still drops
  postFlatSnapshot('reprojected', runId, reprojectId);
}

// The client's latest reported viewport for the active streaming run. The
// streaming emitters ship THIS window each batch instead of a fixed top window,
// so a user scrolled anywhere sees their rows refresh live and never strobe to
// skeletons — the point of viewport-driven streaming. See worker-protocol.md.
let pendingViewport = null;

// The window a streaming snapshot ships: the reported viewport (clamped), or the
// top `defaultSize` before this run's first viewport message has arrived (the
// first partial precedes it, and a fresh run resets to the top regardless).
function streamWindow(runId, total, defaultSize) {
  if (pendingViewport && pendingViewport.runId === runId) {
    const lo = Math.max(0, Math.min(pendingViewport.start | 0, total));
    const hi = Math.max(lo, Math.min(pendingViewport.end | 0, total));
    return { lo, hi };
  }
  return { lo: 0, hi: Math.min(defaultSize, total) };
}

// Reading `viewSpec` per batch (not captured constants) is what lets a mid-stream
// reproject change the sort/filter. `version` is load-bearing: the client drops a
// fetched window the order has moved past, else a mid-stream scroll paints a torn
// mixed-snapshot view. Summaries are CUMULATIVE — main keeps no resident scores, so a
// per-batch delta it can't accumulate would leave the stats/histogram stale.
function makeStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
  const widthAcc = makeWidthHintAcc();
  const column = compileFlatColumn(stack, renderCtx(scope));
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
    const cmp = flatComparator(viewSpec.sort, ownedCorpus, anchors, column);
    const placed = mine?.indices;

    batchIdx.sort(cmp);
    const batchIndices = FlatRowCodes.from(batchIdx);

    if (!streamState.streamed) {
      streamState.streamed = true;
      lastFlatResult = { runId, version: 0, indices: batchIndices, anchors, join, scope, viewSpec, stack, highlighters: compileFlatHighlighters(stack, renderCtx(scope)), column, bracketKey: flatBracketKey(viewSpec.sort, column) };
      lastGroupedResult = null;
      lastTransformResult = null;
    } else {
      lastFlatResult.indices = mergeSortedIndices(placed, batchIndices, cmp);
      lastFlatResult.anchors = anchors;
    }
    lastFlatResult.version++;   // one monotonic counter shared with reproject, so a mid-stream reproject can't collide the version a fetch drops on
    lastFlatResult.bracketKey = flatBracketKey(viewSpec.sort, column);
    lastFlatResult.histogram = flatHistogram(join, filter, scope, ownedCorpus);
    lastFlatResult.widthHints = widthAcc.hints();
    lastFlatResult.stats = flatViewStats(lastFlatResult.indices, ownedCorpus);

    postFlatSnapshot('partial', runId);
    maybeTestStopAfterTotal(lastFlatResult.indices.length);
    return maybeTestHoldAtTotal(lastFlatResult.indices.length);
  };
}

// Shared by the streaming `partial` and the reprojected snapshot so the two can't drift.
function postFlatSnapshot(type, runId, reprojectId) {
  const r = lastFlatResult;
  const { lo, hi } = streamWindow(runId, r.indices.length, FIRST_WINDOW);
  postMessage({
    type, runId, reprojectId, version: r.version, total: r.indices.length, repeats: repeatsOf(r), windowStart: lo,
    firstRows: buildFlatRows(lo, hi),
    widthHints: r.widthHints,
    stats: r.stats,
    histogramCounts: r.histogram.counts, histogramLayout: r.histogram.layout,
    filtered: !!parseViewFilter(r.viewSpec),
  });
}

// Resolve against a pinned result's frozen snapshot, not live `ownedCorpus`: inlining
// this to `ownedCorpus` would silently tear a pin once a background splice shifts positions.
function corpusFor(r) {
  return r?.pinnedCorpus ?? ownedCorpus;
}

function flatRowPredicate(filter) {
  const entryOk = entryPredicate(filter), needsOk = needsPredicate(filter, ownedMerged);
  return (e, needs) => entryOk(e) && (!needsOk || needsOk(needs));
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
function flatHistogram(join, filter, scope, corpus) {
  const entries = corpus.entries;
  const lenOk = histogramLengthOk(filter);
  const scores = new Int32Array(join.length);
  let n = 0;
  for (let i = 0; i < join.length; i++) {
    const e = entryAt(entries, join.codes[i]);
    if (lenOk && !lenOk(e)) continue;
    scores[n++] = e.score;
  }
  const binned = n === join.length ? scores : scores.subarray(0, n);
  if (scope === MERGED_ID) return { counts: bucketCounts(binned, ownedAllSourcesAxis), layout: null };
  const layout = getHistogramLayout(entries, 'scoped:' + scope);
  return { counts: bucketCounts(binned, layout), layout };
}

function histogramLengthOk(filter) {
  return filter?.length ? e => matchesRange(e.norm.length, filter.length) : null;
}

function flatViewStats(view, corpus) {
  const entries = corpus.entries;
  const scores = new Int32Array(view.length);
  for (let i = 0; i < view.length; i++) scores[i] = entryAt(entries, view[i]).score;
  return computeStatsRaw(scores);
}

function mergeSortedIndices(a, b, cmp) {
  const out = new a.constructor(a.length + b.length);
  let i = 0, j = 0, k = 0;
  while (i < a.length && j < b.length) out[k++] = cmp(a[i], b[j]) <= 0 ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out;
}

// The grouped-tier sibling of makeStreamEmitter. The g.key tiebreak makes the
// incremental merge a total order equal to a from-scratch sortGroups, so completion
// adopts it. Reads `viewSpec` per batch so a mid-stream reproject re-sorts/re-filters.
function makeTupleStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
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
      lastFlatResult = null;
      lastTransformResult = null;
      lastGroupedResult = { runId, version: 0, groups: sortedBatch, join, scope, viewSpec, stack, laneKind: 'record', summaries: null };
    } else if (visible.length === 0) {
      return;   // join grew but no in-range tuple — no view change
    } else {
      lastGroupedResult.groups = cmp
        ? mergeSortedGroups(lastGroupedResult.groups, sortedBatch, cmp)
        : lastGroupedResult.groups.concat(sortedBatch);
    }
    lastGroupedResult.version++;
    lastGroupedResult.summaries = groupSummaries(join, lastGroupedResult.groups, scope, stack, filter);
    postGroupSnapshot('partialGroups', runId);
    maybeTestStopAfterTotal(lastGroupedResult.groups.length);
  };
}

// A tuple result is index-packable only when every lane stays a single corpus
// entry. A non-inert transform/group before the producer reshapes the pool into
// synthetic/member lanes (no `_i`), and a highlighting filter after it appends a
// mark atom (multi-atom lane) — either forces the eager group path.
function packableRecordStack(stack) {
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

// The packed-record sibling of makeTupleStreamEmitter: append each batch's tuples
// to the packed join and keep the view an ordinal permutation merged by the same
// total comparator (so completion adopts the streamed order). Reads `viewSpec` per
// batch for mid-stream reproject; materializes only the shipped window.
function makePackedTupleStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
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
      lastFlatResult = null;
      lastTransformResult = null;
      lastGroupedResult = { runId, version: 0, packed: true, join, view: batchView, scope, viewSpec, stack, laneKind: 'record', summaries: null };
    } else if (batchOrds.length === 0) {
      return;   // join grew but no in-range tuple — no view change
    } else {
      lastGroupedResult.view = cmp
        ? mergeSortedIndices(lastGroupedResult.view, batchView, cmp)
        : concatInt32(lastGroupedResult.view, batchView);
    }
    lastGroupedResult.version++;
    lastGroupedResult.summaries = packedTupleSummaries(join, lastGroupedResult.view, ownedCorpus, scope, !!filter);
    postGroupSnapshot('partialGroups', runId);
    maybeTestStopAfterTotal(lastGroupedResult.view.length);
  };
}

function concatInt32(a, b) {
  const out = new Int32Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
}

// The retained grouped result is the eager set path (`groups`), a packed record
// (`view` = ordinals over `join`), or a packed set (`view` = `{ ord, members }`
// records over `join`); these resolve the display window either way so every caller
// stays representation-agnostic. A packed row materializes lazily, per window.
function groupResultLength(r) { return r.packed ? r.view.length : r.groups.length; }

// Materialize one packed group row (record or set) at view position `i`.
function materializePackedRow(r, corpus, i) {
  return r.laneKind === 'record'
    ? materializeRecordRow(r.join, corpus, r.view[i])
    : materializeGroupRow(r.join, corpus, r.view[i], activeGroupRow(r.stack)?.def ?? null, renderCtx(r.scope));
}

function encodeGroupWindow(r, lo, hi) {
  lo = Math.max(0, lo); hi = Math.min(groupResultLength(r), hi);
  if (!r.packed) return r.groups.slice(lo, hi).map(encodeGroup);
  const corpus = corpusFor(r);
  const out = [];
  for (let i = lo; i < hi; i++) out.push(encodeGroup(materializePackedRow(r, corpus, i)));
  return out;
}

function encodeGroupAllFull(r) {
  if (!r.packed) return r.groups.map(encodeGroupFull);
  const corpus = corpusFor(r);
  const out = new Array(r.view.length);
  for (let i = 0; i < r.view.length; i++) out[i] = encodeGroupFull(materializePackedRow(r, corpus, i));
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
function packedTupleSummaries(join, view, corpus, scope, didFilter) {
  const arity = join.arity;
  const histScores = new Array(join.count * arity);
  let hp = 0;
  for (let ord = 0; ord < join.count; ord++) for (let k = 0; k < arity; k++) histScores[hp++] = join.laneEntry(corpus, ord, k).score;
  const statScores = new Array(view.length * arity);
  let sp = 0;
  for (let v = 0; v < view.length; v++) { const ord = view[v]; for (let k = 0; k < arity; k++) statScores[sp++] = join.laneEntry(corpus, ord, k).score; }

  let histogramCounts, histogramLayout = null;
  if (scope === MERGED_ID) {
    histogramCounts = bucketCounts(histScores, ownedAllSourcesAxis);
  } else {
    histogramLayout = getHistogramLayout(ownedCorpus.entries, 'scoped:' + scope);
    histogramCounts = bucketCounts(histScores, histogramLayout);
  }
  return {
    stats: computeStatsRaw(statScores),
    histogramCounts, histogramLayout,
    groupWidthHints: { maxCount: join.count ? arity : 0, groupCount: join.count, maxAnchorDisplayLen: 0, maxAnchorScoreDigits: 0, columnWidestByKey: {} },
    chainCount: view.length * arity,
    groupCount: view.length,
    filtered: didFilter,
  };
}

// Shared by the streaming `partialGroups` and the reprojected snapshot so the two
// can't drift; the version is the retained result's, monotonic across both.
function postGroupSnapshot(type, runId, reprojectId) {
  const r = lastGroupedResult;
  const total = groupResultLength(r);
  const { lo, hi } = streamWindow(runId, total, GROUP_ROW_WINDOW);
  postMessage({
    type, runId, reprojectId, version: r.version,
    laneKind: r.laneKind, atomCount: currentAtomCount(r.stack),
    total, windowStart: lo,
    firstGroups: encodeGroupWindow(r, lo, hi),
    ...r.summaries,
  });
}

// The transform tier's stream emitter (sibling of makeTupleStreamEmitter), folding
// mirror pairs online into `seen` — the retained UNFILTERED join. It keeps the
// direction `unify` keeps, the lexicographically smaller chain key, whichever arrives
// first: a lead can put the other direction first, and keeping that would make the
// result depend on arrival order. It rebuilds the atoms array for the ↔ promotion
// rather than mutating atoms the executor's terminal unify still reads — in-place
// mutation would corrupt them. Reads `viewSpec` per batch so a mid-stream reproject
// re-sorts/re-filters.
function makeTransformStreamEmitter(runId, viewSpec, scope, stack, signal, streamState, resumeCtx = null) {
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
              mirror.atoms = promoteMirror(mirror.atoms);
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
      lastFlatResult = null;
      lastGroupedResult = null;
      lastTransformResult = { runId, version: 0, chains: [], anchors, join: seen, scope, viewSpec, stack, summaries: null };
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
    postTransformSnapshot('partialChains', runId);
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

// Shared by the streaming `partialChains` and the reprojected snapshot so the two
// can't drift; the version is the retained result's, monotonic across both.
function postTransformSnapshot(type, runId, reprojectId) {
  const r = lastTransformResult;
  const { lo, hi } = streamWindow(runId, r.chains.length, FIRST_WINDOW);
  postMessage({
    type, runId, reprojectId, version: r.version,
    laneKind: 'single', atomCount: currentAtomCount(r.stack),
    total: r.chains.length, windowStart: lo,
    firstChains: r.chains.slice(lo, hi).map(encodeChain),
    repeats: repeatsOf(r),
    ...r.summaries,
  });
}

// A view-only change (sort / score-range) re-derives the view over the RETAINED join,
// never re-running the pipeline. Same freshness discipline as fetchRows: a scope/config
// change since the run makes the retained rows name the wrong entries, so reply
// `reprojectStale` and let main re-run. Otherwise mutate the shared viewSpec IN PLACE —
// a still-streaming emitter reads it next batch — and re-derive in place, keeping `join`
// growing (a fresh object would strand rows produced after the reproject).
function handleReproject({ runId, reprojectId, sort, scoreRange, lengthRange, recomputeHistogram }) {
  const r = lastFlatResult || lastGroupedResult || lastTransformResult;
  if (!r || r.runId !== runId || !ownedCorpus || !ownedCorpusFresh || ownedScope !== r.scope) {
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
  postFlatSnapshot('reprojected', r.runId, reprojectId);
}

function reprojectGroup(r, reprojectId) {
  reanchorGroups(r.join, corpusFor(r), r.stack);
  if (r.packed) {
    const corpus = corpusFor(r);
    if (r.laneKind === 'record') {
      r.view = recordView(r.join, r.viewSpec, corpus);
      r.summaries = packedTupleSummaries(r.join, r.view, corpus, r.scope, !!parseViewFilter(r.viewSpec));
    } else {
      ({ view: r.view, summaries: r.summaries } = derivePackedSetView(r.join, r.viewSpec, corpus, r.scope, r.stack));
    }
    r.version++;
    postGroupSnapshot('reprojected', r.runId, reprojectId);
    return;
  }
  const filter = parseViewFilter(r.viewSpec);
  const view = applyViewFilterToRows(r.join, filter, r.laneKind, oneWordRule(r.stack));
  r.groups = sortGroups(view, r.viewSpec.sort, r.stack);
  r.summaries = groupSummaries(r.join, r.groups, r.scope, r.stack, filter);
  r.version++;
  postGroupSnapshot('reprojected', r.runId, reprojectId);
}

function reprojectTransform(r, reprojectId) {
  const filter = parseViewFilter(r.viewSpec);
  const rows = transformJoinRows(r.join);
  const view = applyViewFilterToRows(rows, filter, 'single');
  r.anchors = chainAnchors(view, r.viewSpec.sort);
  r.chains = sortChainRows(view, r.viewSpec.sort, r.stack, r.anchors);
  r.summaries = transformSummaries(rows, r.chains, r.scope, filter);
  r.version++;
  postTransformSnapshot('reprojected', r.runId, reprojectId);
}

function mergeSortedGroups(a, b, cmp) {
  const out = new Array(a.length + b.length);
  let i = 0, j = 0, k = 0;
  while (i < a.length && j < b.length) out[k++] = cmp(a[i], b[j]) <= 0 ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out;
}

function stackRowIndex(stack, e) {
  const idx = stack.indexOf(e?.stackRow);
  return idx === -1 ? null : idx;
}

// ─── Result encoding ── three tiers, see docs/worker-protocol.md ──────────────
// The flat path's index encoding is lossless only for a filter-only stack: it keeps
// no glyph, synthetic, or second atom, and re-derives marks by replaying the stack's
// filters. Any active transform forces the atom-sequence encoding, decided from the
// stack, not the rows: a hidden-input transform's plain single-atom corpus rows look
// flat, and replaying would drop the transform's own marks and misplace a filter's.
function resultTier({ laneKind }, stack) {
  if (laneKind !== 'single') return 'group';
  return stack.some(r => !r.isInert() && r.kind() === 'transform') ? 'transform' : 'flat';
}

// Null, not 0, when no tool can show an entry twice: main labels the count from it, and
// a 0 that later grew would flip the label mid-stream.
function repeatsOf(r) {
  if (!hasMarkings(r.stack)) return null;
  return r.chains ? r.chains.length - distinctEntryRows(r.chains).length : countRepeats(r.indices);
}

const flatRowCode = row => rowCode(rowLastEntry(row)._i, row.marking);
const addFlatRow = (join, row) => join.add(flatRowCode(row), row.needs);

function flatJoinFromRows(rows) {
  const join = new FlatJoin();
  for (const row of rows) addFlatRow(join, row);
  return join;
}

// Shared by the non-streamed terminal and a cache hit — drift here makes a served
// result silently differ from a fresh run.
function deriveSlot(runId, tier, join, viewSpec, scope, stack, laneKind) {
  if (tier === 'group') {
    lastFlatResult = lastTransformResult = null;
    lastGroupedResult = deriveGroupResult(runId, join, viewSpec, scope, stack, laneKind);
    return lastGroupedResult;
  }
  if (tier === 'transform') {
    lastFlatResult = lastGroupedResult = null;
    lastTransformResult = deriveTransformResult(runId, join, viewSpec, scope, stack);
    return lastTransformResult;
  }
  lastGroupedResult = lastTransformResult = null;
  lastFlatResult = deriveFlatResult(runId, join, viewSpec, scope, stack);
  return lastFlatResult;
}

// Adopt the streamed slot, never re-derive: the emitter merged with a total
// comparator, so a recompute here would only mask a streaming bug (worker-protocol.md).
function adoptStreamedSlot(tier) {
  if (tier === 'group') {
    lastFlatResult = lastTransformResult = null;
    lastGroupedResult.version++;
    return lastGroupedResult;
  }
  if (tier === 'transform') {
    lastFlatResult = lastGroupedResult = null;
    lastTransformResult.join = transformJoinRows(lastTransformResult.join);   // freeze the seen Map
    lastTransformResult.version++;
    return lastTransformResult;
  }
  lastGroupedResult = lastTransformResult = null;
  lastFlatResult.version++;
  return lastFlatResult;
}

// The single place the three tiers' terminal payloads are built — shared by the
// terminals and a cache hit, so a hit carries `capped` + the existsInScope/rebind
// echoes identically rather than dropping them as a reproject snapshot would.
function shipResult(runId, tier, r, laneKind, atomCount, capped, viewSpec, existsQuery, rebindQuery) {
  const base = { type: 'result', runId, laneKind, atomCount, capped: !!capped, ranAgainstOwned: true };
  if (tier === 'group') {
    // The shipped length is NOT the group count — main sizes from summaries, else it
    // silently drops every group past the inline window.
    postMessage({ ...base, payload: { groups: encodeGroupWindow(r, 0, GROUP_ROW_WINDOW), ...r.summaries } });
    return;
  }
  if (tier === 'transform') {
    postMessage({ ...base, payload: {
      firstChains: r.chains.slice(0, FIRST_WINDOW).map(encodeChain),
      chainCount: r.chains.length,
      repeats: repeatsOf(r),
      ...r.summaries,
      ...resolveRebindExists(existsQuery, rebindQuery),
      rebindQuery: rebindQuery || null,
    } });
    return;
  }
  const { existsInScope, rebindEntry, rebindExists } = resolveRebindExists(existsQuery, rebindQuery);
  postMessage({ ...base, payload: {
    count: r.indices.length, repeats: repeatsOf(r), widthHints: r.widthHints, stats: r.stats,
    histogramCounts: r.histogram.counts, histogramLayout: r.histogram.layout,
    existsInScope, rebindQuery: rebindQuery || null, rebindEntry, rebindExists,
    filtered: !!parseViewFilter(viewSpec),
    firstRows: buildFlatRows(0, Math.min(FIRST_WINDOW, r.indices.length)),
  } });
}

function postResult(runId, out, viewSpec, scope, stack, existsQuery, rebindQuery, streamed) {
  const { atomCount, laneKind, capped } = out;
  const tier = resultTier(out, stack);
  const r = streamed
    ? adoptStreamedSlot(tier)
    : deriveSlot(runId, tier, terminalJoin(tier, laneKind, out.rows, stack), viewSpec, scope, stack, laneKind);
  shipResult(runId, tier, r, laneKind, atomCount, capped, viewSpec, existsQuery, rebindQuery);
  return { tier, r };
}

// The retained join to derive a NON-streamed terminal from: flat's indices, a packed
// record join for a packable tuple, else the eager rows (set/transform/non-packable
// record). Same packability gate the stream emitter selection uses, so a streamed and
// a buffered run of the same stack retain the identical representation.
function terminalJoin(tier, laneKind, rows, stack) {
  if (tier === 'flat') return flatJoinFromRows(rows);
  if (laneKind === 'record' && packableRecordStack(stack)) return packRecordJoin(rows);
  if (laneKind === 'set' && packableGroupStack(stack)) return tryPackGroupJoin(rows) ?? rows;   // null ⇒ multi-key/decorated ⇒ eager
  return rows;
}

// Shared by the non-streamed terminal and reproject so a re-derived flat result is
// structurally identical to a streamed one (else the two paths silently drift).
function deriveFlatResult(runId, join, viewSpec, scope, stack) {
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

function deriveGroupResult(runId, join, viewSpec, scope, stack, laneKind) {
  reanchorGroups(join, ownedCorpus, stack);
  if (join instanceof PackedRecordJoin) {
    const view = recordView(join, viewSpec, ownedCorpus);
    return {
      runId, version: 0, packed: true, join, view, scope, viewSpec, stack, laneKind,
      summaries: packedTupleSummaries(join, view, ownedCorpus, scope, !!parseViewFilter(viewSpec)),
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

function deriveTransformResult(runId, join, viewSpec, scope, stack) {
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
function transformJoinRows(join) {
  return join instanceof Map ? [...join.values()] : join;
}

// ─── Pipeline caches ── see docs/pipeline.md § Streaming results ──────────────
const RESULT_CACHE_MIN_MS = 1000;                     // below this, regenerating beats retaining
const RESULT_CACHE_MAX_BYTES = 64 * 1024 * 1024;      // shared pool byte budget; also the per-entry ceiling
const BYTES_PER_FLAT_INDEX = 8;                     // a flat join row is one index into the shared corpus
const BYTES_PER_ROW_NEEDS = 40;                      // a slot and a short array of lists the tool's own table holds
const BYTES_PER_JOIN_ATOM = 80;                     // an atom wrapper + amortized chain/group overhead; the wlEntry it points at is shared with the corpus, uncounted

// Per-entry ceiling = the pool budget, so any single entry that could fit is admitted — a
// minute-long Umiaq join is worth keeping, not jetsam to refuse for its size. The budget stays
// a hard cap: an entry that can't fit the pool at all is still refused.
const admissionOpts = { minMs: RESULT_CACHE_MIN_MS, maxEntryBytes: RESULT_CACHE_MAX_BYTES };
const pipelineCache = new GdsCache({ maxBytes: RESULT_CACHE_MAX_BYTES });
const finishedCache = new RoleCache(pipelineCache, 'finished', admissionOpts);
const prefixCache = new RoleCache(pipelineCache, 'prefix', admissionOpts);
// The shared 1s floor doubles as the partial cache's admission gate — a keystroke-transient
// aborts below it, so admit() refuses the per-keystroke flood. Don't add a rows/time heuristic.
const partialCache = new RoleCache(pipelineCache, 'partial', admissionOpts);
let cacheHits = 0, cacheMisses = 0;       // finished-role telemetry (__testResultCacheState)
let prefixHits = 0, prefixMisses = 0;     // prefix-role telemetry (__testPrefixCacheState)
let partialHits = 0, partialStashes = 0;  // partial-role telemetry (__testPartialCacheState)
const artifactCache = new RoleCache(pipelineCache, 'artifact', admissionOpts);
let artifactHits = 0, artifactMisses = 0;

// Keys all three caches. Excludes the view fields (sort, score-range) — they reproject on a
// hit — and KEEPS the trailing search row (a prefix key is a stack SLICE, so the search
// row is present when the slice reaches it). A finished/partial key spans the full stack, a
// prefix key a slice; the RoleCache role tag is what keeps an equal-string full-stack and
// prefix key from colliding now that all three roles share one pool.
function resultCacheKey(serialized, scope) {
  return scope + '\n' + JSON.stringify(serialized);
}

// Prices the whole retained join (a transform's frozen seen-set, a grouped result's
// every chain), NOT the shipped window — the ceiling caps peak RAM, which is the join.
function estimateJoinBytes(tier, join) {
  if (tier === 'flat') return join.length * (BYTES_PER_FLAT_INDEX + (join.needs ? BYTES_PER_ROW_NEEDS : 0));
  if (join instanceof PackedRecordJoin || join instanceof PackedGroupJoin) return join.byteLength;
  let atoms = 0;
  if (tier === 'group') {
    for (const g of join) for (const c of g.chains) atoms += rowAtoms(c).length;
  } else {
    for (const row of join) atoms += rowAtoms(row).length;
  }
  return atoms * BYTES_PER_JOIN_ATOM;
}

// Prices a snapshot executor state (prefix cache): a bare-entry chain costs one
// reference slot, a decorated chain its atoms — mirroring estimateJoinBytes' weights.
function estimateStateBytes(state) {
  let bytes = 0;
  for (const g of state.groups) {
    for (const c of g.chains) bytes += c.atoms ? c.atoms.length * BYTES_PER_JOIN_ATOM : BYTES_PER_FLAT_INDEX;
  }
  return bytes;
}

// The scope-freshness gate is necessary but NOT sufficient — an in-scope rebuild passes
// it while swapping the corpus object — so the object-identity test is what actually
// proves the corpus is unchanged under the entry. Merged entries bind ownedMerged
// (stable across scope detours), scoped entries ownedCorpus. Governs BOTH caches.
function cacheEntryValid(entry) {
  if (!ownedCorpusFresh || ownedScope !== entry.scope) return false;
  const resident = entry.scope === MERGED_ID ? ownedMerged : ownedCorpus;
  return !!resident && entry.corpus === resident;
}

// Terminal-only (finished, non-superseded). `corpus` is the serve-time identity anchor —
// the sole proof of non-staleness; the floor/ceiling live in RoleCache.admit, eviction in the
// pool. `elapsed` is the caller's derive-from-tile tail, so a tile-cheap result stays out.
function admitResultToCache(key, tier, r, out, scope, elapsed) {
  if (!ownedCorpusFresh || ownedScope !== scope) return;   // only bind a resident, scope-matched corpus
  const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
  if (!corpus) return;
  finishedCache.admit(key, {
    join: r.join, tier, laneKind: out.laneKind, atomCount: out.atomCount, capped: !!out.capped, scope, corpus,
  }, elapsed, () => estimateJoinBytes(tier, r.join));
}

// A hit takes the non-streamed-terminal path: rehydrate the slot from the retained join,
// recomputing the view AND every score-derived summary — NOT reusing a stored histogram,
// which a replaced===false score edit may have invalidated by mutating the join's scores
// in place. `stack` equals the cached one (the key matched), so it's the right one.
function serveCacheHit(runId, entry, stack, sort, scoreRange, lengthRange, existsQuery, rebindQuery) {
  cacheHits++;
  const viewSpec = { sort, scoreRange, lengthRange };
  const r = deriveSlot(runId, entry.tier, entry.join, viewSpec, entry.scope, stack, entry.laneKind);
  shipResult(runId, entry.tier, r, entry.laneKind, entry.atomCount, entry.capped, viewSpec, existsQuery, rebindQuery);
  finishedCache.touch(entry);   // GDS re-base on access
}

// The executor's prefix-cache seam for one run. `seed` returns the longest cached prefix
// state to resume from (or null → bare); `offer` admits an inter-stage snapshot. Probes
// prefix lengths userStackLen..1 — the full user stack (a keystroke reuses it) down to a
// single row (length 0 is the free bare seed). A stale entry (corpus swapped under it) is
// dropped, not served — the same identity proof the finished cache demands.
function makePrefixResume(serialized, scope) {
  const userStackLen = serialized.length - 1;
  // A mid-run corpus mutation (a My Edits splice, a committed re-sync) makes any tile
  // this run snapshots span two corpus states — a poisoned prefix a later run would
  // seed from. The finished cache dodges this by admitting only at the terminal
  // (post-abort-check); an offer fires mid-run, so gate it on the generation being
  // unchanged since run start. Offering is availability-only (a skip just forces a
  // recompute), so a false skip is free.
  const genAtStart = ownedConfigVersion;
  let seedState = null, seedFrom = 0;
  for (let len = userStackLen; len >= 1; len--) {
    const key = resultCacheKey(serialized.slice(0, len), scope);
    const e = prefixCache.peek(key);
    if (!e) continue;
    if (cacheEntryValid(e)) { prefixCache.touch(e); seedState = e.state; seedFrom = len; break; }
    prefixCache.delete(key);
  }
  if (userStackLen >= 1) { if (seedState) prefixHits++; else prefixMisses++; }
  return {
    seedState, seedFrom, floorMs: prefixCache.minMs,
    offer(prefixLen, state, elapsed) {
      if (!ownedCorpusFresh || ownedScope !== scope || ownedConfigVersion !== genAtStart) return;
      const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
      if (!corpus) return;
      prefixCache.admit(resultCacheKey(serialized.slice(0, prefixLen), scope),
        { state, scope, corpus }, elapsed, () => estimateStateBytes(state));
    },
  };
}

// Keyed (scope, toolKey), never resultCacheKey: that one hashes the tool's params, and
// an artifact is whatever a prepare computes that its params don't change.
function makePrepareCache(scope) {
  const genAtStart = ownedConfigVersion;
  const keyOf = toolKey => scope + '\0' + toolKey;
  const missedAt = new Map();
  return {
    get(toolKey) {
      const e = artifactCache.peek(keyOf(toolKey));
      if (e && cacheEntryValid(e)) { artifactCache.touch(e); artifactHits++; return e.value; }
      artifactMisses++;
      missedAt.set(toolKey, performance.now());
      return null;
    },
    // Uncounted: the executor peeks to plan a run's progress, and counting that as a
    // miss would also restart the miss clock that prices the artifact.
    peek(toolKey) {
      const e = artifactCache.peek(keyOf(toolKey));
      return e && cacheEntryValid(e) ? e.value : null;
    },
    // Removes the artifact so a prepare can keep building it privately: left in place,
    // an edit mid-build would patch it and then refuse the re-put that prices it whole.
    take(toolKey) {
      const e = artifactCache.peek(keyOf(toolKey));
      artifactCache.delete(keyOf(toolKey));
      return e && cacheEntryValid(e) ? e.value : null;
    },
    // `elapsed` prices an artifact built across runs: a resumed build had no miss to
    // time from, and a 0ms price would fall under the floor and be refused silently.
    put(toolKey, value, bytes, { patch = null, elapsed = null } = {}) {
      if (!ownedCorpusFresh || ownedScope !== scope || ownedConfigVersion !== genAtStart) return;
      const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
      if (!corpus) return;
      // Timed from the miss, not the run: an artifact built behind a slow upstream
      // stage would otherwise price in that stage's time and outrank everything.
      elapsed ??= performance.now() - (missedAt.get(toolKey) ?? performance.now());
      artifactCache.admit(keyOf(toolKey), { value, scope, corpus, patch }, elapsed, () => bytes);
    },
  };
}

// What a highlight re-derived at render time may consult: the vocab, and a peek at
// the artifacts, read-only and uncounted so a repaint never skews the cache's telemetry.
function renderCtx(scope) {
  return {
    vocab: ownedMerged,
    cache: {
      get(toolKey) {
        const e = artifactCache.peek(scope + '\0' + toolKey);
        return e && cacheEntryValid(e) ? e.value : null;
      },
      put() {},
    },
  };
}

// Deletes the consumed entry so the join it hands the resuming emitter (which appends past
// catch-up) is never also aliased by a live cache entry.
function armPartialResume(runId, cacheKey, tier, viewSpec, scope, stack, streamState) {
  const pe = partialCache.peek(cacheKey);
  if (!pe) return null;
  if (!cacheEntryValid(pe)) { partialCache.delete(cacheKey); return null; }
  partialCache.delete(cacheKey);
  partialHits++;
  const joinLen = pe.join instanceof PackedRecordJoin ? pe.join.count : pe.join.length;
  lastPartialResumeLen = joinLen;
  streamState.streamed = true;
  streamState.resuming = true;   // cleared at crossover; still set at completion ⇒ never caught up (see runOne)
  if (tier === 'flat') {
    lastFlatResult = deriveFlatResult(runId, pe.join, viewSpec, scope, stack);
    lastGroupedResult = lastTransformResult = null;
    postFlatSnapshot('partial', runId);
    return { join: pe.join, len: pe.join.length };
  }
  if (tier === 'tuple') {
    lastGroupedResult = deriveGroupResult(runId, pe.join, viewSpec, scope, stack, pe.laneKind);
    lastFlatResult = lastTransformResult = null;
    postGroupSnapshot('partialGroups', runId);
    return { join: pe.join, len: joinLen };
  }
  lastTransformResult = deriveTransformResult(runId, pe.join, viewSpec, scope, stack);
  lastFlatResult = lastGroupedResult = null;
  postTransformSnapshot('partialChains', runId);
  return { len: pe.join.length, keys: transformSurvivorKeys(pe.join) };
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
function stashPartialOnAbort(runId, serialized, scope, t0, genAtStart) {
  if (ownedConfigVersion !== genAtStart) return;
  const r = lastFlatResult || lastGroupedResult || lastTransformResult;
  if (!r || r.runId !== runId) return;
  if (!ownedCorpusFresh || ownedScope !== scope) return;
  const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
  if (!corpus) return;
  // Freeze transform's live `seen` Map to a survivor array — the key-set + byte estimate below
  // iterate rows, not Map pairs, so storing the Map would silently break resume.
  const tier = r === lastFlatResult ? 'flat' : r === lastGroupedResult ? 'tuple' : 'transform';
  const join = tier === 'transform' ? transformJoinRows(r.join) : r.join;
  const byteTier = tier === 'tuple' ? 'group' : tier;   // estimateJoinBytes: 'flat' | 'group' | else (transform)
  const admitted = partialCache.admit(resultCacheKey(serialized, scope),
    { join, tier, laneKind: r.laneKind ?? 'single', scope, corpus },
    performance.now() - t0, () => estimateJoinBytes(byteTier, join));
  if (admitted) partialStashes++;
}

// After a rebuild swaps a corpus object, proactively drop entries no longer bound to a
// resident corpus (else they linger on the budget and skew GDS until an identity-miss).
// A merged entry survives a scope detour (ownedMerged is stable); a left single-list
// scope's does not. ownedMerged is already the new build at every setOwnedCorpus site.
function purgeDiscardedCacheEntries() {
  const gone = e => e.corpus !== ownedMerged && e.corpus !== ownedCorpus;
  pipelineCache.purge(gone);
}

// An in-place splice that swapped row objects (replaced===true) leaves the corpus OBJECT
// identical, so the identity test can't catch it — purge that corpus's entries directly.
function purgeCacheForCorpus(corpus) {
  const bound = e => e.corpus === corpus && !e.patch;
  pipelineCache.purge(bound);
}

// A `patch` exempts an artifact from the replacing-splice purge, so it must hold no row
// objects or corpus indices — those are what the purge exists to drop. The vocab can
// still stale it, so it hears every norm that entered or left the merge.
function patchArtifacts(flippedNorms) {
  if (!flippedNorms.length) return;
  for (const e of artifactCache.entries()) e.patch?.(e.value, flippedNorms);
}

function clearResultCache() {
  pipelineCache.clear();
}

// The above-the-fold window shipped inline with every flat result. Generous
// enough to cover a tall viewport plus the scroller's prefetch buffer, so the
// first paint never shows a skeleton for a result that fits on screen.
const FIRST_WINDOW = 60;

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
// Shared by windowed `fetchRows` and unwindowed `fetchAllRows` so the two can't
// diverge — export bytes would silently drift from the rendered table otherwise.
// Always rich post-flip: main has no corpus to decode an index against, so a fetch
// for a window whose ownedCorpus is no longer fresh+scope-matched is dropped
// upstream (fetchResultFresh) rather than shipping un-decodable indices here.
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

// A fetch is serveable only against a still-fresh, scope-matched ownedCorpus —
// lastFlatResult's indices name THAT corpus's entries. A scope/config change
// between the run and the fetch makes them name the wrong (or no) rows, so drop
// silently; main re-fetches on the next run rather than rendering garbage.
function fetchResultFresh(runId) {
  return !!lastFlatResult && lastFlatResult.runId === runId
    && ownedCorpus && ownedCorpusFresh && ownedScope === lastFlatResult.scope;
}

function handleFetchRows({ requestId, runId, start, end }) {
  if (!fetchResultFresh(runId)) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(lastFlatResult.indices.length, end | 0);
  postMessage({ type: 'rows', requestId, runId, version: lastFlatResult.version, start: lo, rows: buildFlatRows(lo, hi) });
}

// ─── Full-result row fetch (export) ── see docs/worker-protocol.md ───────────
function handleFetchAllRows({ requestId, runId }) {
  if (!fetchResultFresh(runId)) return;
  postMessage({
    type: 'allRows', requestId, runId,
    rows: buildFlatRows(0, lastFlatResult.indices.length),
  });
}

// ─── Windowed grouped-chain fetch ── see docs/worker-protocol.md ─────────────
// The grouped analogue of fetchResultFresh. The retained result names THAT run's
// corpus (an eager group's chains by reference, a packed record's laneIdx by
// position), so a scope/config change between the run and the fetch makes them name
// the wrong rows — drop silently, mirroring the flat path; main re-fetches on its
// next run rather than rendering garbage. (A pinned packed result resolves through
// corpusFor, which is why fetching a frozen record mid-refresh stays sound.)
function groupedResultFresh(runId) {
  return !!lastGroupedResult && lastGroupedResult.runId === runId
    && ownedCorpus && ownedCorpusFresh && ownedScope === lastGroupedResult.scope;
}

function handleFetchGroupChains({ requestId, runId, groupKey, start, end }) {
  if (!groupedResultFresh(runId)) return;
  const group = findGroupInResult(lastGroupedResult, groupKey);
  if (!group) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(group.chains.length, end | 0);
  postMessage({
    type: 'groupChains', requestId, runId, groupKey, start: lo,
    chains: group.chains.slice(lo, hi).map(encodeChain),
  });
}

// ─── Windowed group-row fetch ── see docs/worker-protocol.md ─────────────────
function handleFetchGroups({ requestId, runId, start, end }) {
  if (!groupedResultFresh(runId)) return;
  const r = lastGroupedResult;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(groupResultLength(r), end | 0);
  postMessage({
    type: 'groups', requestId, runId, version: r.version ?? 0, start: lo,
    groups: encodeGroupWindow(r, lo, hi),
  });
}

// ─── Full-result group fetch (export) ── see docs/worker-protocol.md ─────────
function handleFetchAllGroups({ requestId, runId }) {
  if (!groupedResultFresh(runId)) return;
  postMessage({
    type: 'allGroups', requestId, runId,
    groups: encodeGroupAllFull(lastGroupedResult),
  });
}

// ─── Windowed / full transform-chain fetch ── see docs/worker-protocol.md ────
// The transform analogue of fetchResultFresh: lastTransformResult.chains hold their
// atoms by reference to THAT run's corpus, so a scope/config change between the run
// and the fetch makes them name the wrong rows — drop silently; main re-fetches.
function transformResultFresh(runId) {
  return !!lastTransformResult && lastTransformResult.runId === runId
    && ownedCorpus && ownedCorpusFresh && ownedScope === lastTransformResult.scope;
}

function handleFetchTransformRows({ requestId, runId, start, end }) {
  if (!transformResultFresh(runId)) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(lastTransformResult.chains.length, end | 0);
  postMessage({
    type: 'transformRows', requestId, runId, start: lo, version: lastTransformResult.version,
    chains: lastTransformResult.chains.slice(lo, hi).map(encodeChain),
  });
}

function handleFetchAllTransformRows({ requestId, runId }) {
  if (!transformResultFresh(runId)) return;
  postMessage({
    type: 'allTransformRows', requestId, runId,
    chains: lastTransformResult.chains.map(encodeChain),
  });
}

// ─── Find-in-page scan ── see docs/worker-protocol.md ───────────────────────
function handleFind({ requestId, runId, query }) {
  const matcher = buildFindMatcher(query);
  if (!matcher) { postMessage({ type: 'findResult', requestId, runId, matches: [], capped: false }); return; }
  const commentNeedle = (query ?? '').toLowerCase();
  let out;
  if (fetchResultFresh(runId)) out = scanFlatForFind(matcher, commentNeedle);
  else if (transformResultFresh(runId)) out = scanTransformForFind(matcher, commentNeedle);
  else if (groupedResultFresh(runId)) out = scanGroupedForFind(matcher);
  else return;
  postMessage({ type: 'findResult', requestId, runId, matches: out.matches, capped: out.capped });
}

// Flat rows stack their atoms on ONE shared entry (multiple highlight searches of
// the same word), so a hit is scanned once and main lights every atom line.
function scanFlatForFind(matcher, commentNeedle) {
  const { indices } = lastFlatResult;
  const entries = corpusFor(lastFlatResult).entries;
  const matches = [];
  for (let i = 0; i < indices.length; i++) {
    const e = entryAt(entries, indices[i]);
    for (const { start, end } of findEntryOccurrences(matcher, e)) {
      matches.push({ row: i, atom: 0, field: 'entry', start, end });
      if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
    }
    if (e.comment) for (const { start, end } of findOccurrences(e.comment, commentNeedle)) {
      matches.push({ row: i, atom: 0, field: 'comment', start, end });
      if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
    }
  }
  return { matches, capped: false };
}

function scanTransformForFind(matcher, commentNeedle) {
  const { chains } = lastTransformResult;
  const matches = [];
  for (let i = 0; i < chains.length; i++) {
    const atoms = rowAtoms(chains[i]);
    for (let a = 0; a < atoms.length; a++) {
      const wl = atoms[a].wlEntry;
      for (const { start, end } of findEntryOccurrences(matcher, wl)) {
        matches.push({ row: i, atom: a, field: 'entry', start, end });
        if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
      }
      if (wl.comment) for (const { start, end } of findOccurrences(wl.comment, commentNeedle)) {
        matches.push({ row: i, atom: a, field: 'comment', start, end });
        if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
      }
    }
  }
  return { matches, capped: false };
}

// Entry text only (group/tuple rows have no comment cell). Scans EVERY member,
// including those hidden behind "+N more" — main auto-reveals a hidden hit, so
// scanning only visible members would strand matches with nowhere to land.
function scanGroupedForFind(matcher) {
  const r = lastGroupedResult;
  const corpus = corpusFor(r);
  const n = groupResultLength(r);
  const matches = [];
  for (let i = 0; i < n; i++) {
    const g = r.packed ? materializePackedRow(r, corpus, i) : r.groups[i];
    if (g.anchor) for (const { start, end } of findEntryOccurrences(matcher, g.anchor)) {
      matches.push({ row: i, member: -1, atom: 0, start, end });
      if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
    }
    const chains = g.chains;
    for (let ci = 0; ci < chains.length; ci++) {
      const atoms = rowAtoms(chains[ci]);
      for (let a = 0; a < atoms.length; a++) {
        for (const { start, end } of findEntryOccurrences(matcher, atoms[a].wlEntry)) {
          matches.push({ row: i, member: ci, atom: a, start, end });
          if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
        }
      }
    }
  }
  return { matches, capped: false };
}

// ─── Row locate ── see docs/worker-protocol.md ──────────────────────────────
// Exact (norm, display) wins, same-norm falls back — findResultEntry's rule, so a
// link naming a spelling the result no longer carries still lands on the entry.
function handleLocate({ requestId, runId, norm, display }) {
  const target = display ?? null;
  let row;
  if (fetchResultFresh(runId))          row = locateFlatRow(norm, target);
  else if (transformResultFresh(runId)) row = locateTransformRow(norm, target);
  else if (groupedResultFresh(runId))   row = locateGroupedRow(norm, target);
  else return;
  postMessage({ type: 'locateResult', requestId, runId, row });
}

function locateFlatRow(norm, display) {
  const { indices } = lastFlatResult;
  const entries = corpusFor(lastFlatResult).entries;
  let fallback = -1;
  for (let i = 0; i < indices.length; i++) {
    const e = entryAt(entries, indices[i]);
    if (e.norm !== norm) continue;
    if ((e.display ?? null) === display) return i;
    if (fallback < 0) fallback = i;
  }
  return fallback;
}

function locateTransformRow(norm, display) {
  const { chains } = lastTransformResult;
  let fallback = -1;
  for (let i = 0; i < chains.length; i++) {
    for (const { wlEntry } of rowAtoms(chains[i])) {
      if (wlEntry.norm !== norm) continue;
      if ((wlEntry.display ?? null) === display) return i;
      if (fallback < 0) fallback = i;
    }
  }
  return fallback;
}

function locateGroupedRow(norm, display) {
  const r = lastGroupedResult;
  const corpus = corpusFor(r);
  const n = groupResultLength(r);
  let fallback = -1;
  for (let i = 0; i < n; i++) {
    const g = r.packed ? materializePackedRow(r, corpus, i) : r.groups[i];
    if (g.anchor && g.anchor.norm === norm) {
      if ((g.anchor.display ?? null) === display) return i;
      if (fallback < 0) fallback = i;
    }
    for (const chain of g.chains) {
      for (const { wlEntry } of rowAtoms(chain)) {
        if (wlEntry.norm !== norm) continue;
        if ((wlEntry.display ?? null) === display) return i;
        if (fallback < 0) fallback = i;
      }
    }
  }
  return fallback;
}

// ─── Edit-seed fetch ── see docs/worker-protocol.md ──────────────────────────
// The seed is ALWAYS the merged winner, even from a scoped view, so it resolves
// against ownedMerged, never ownedCorpus. ownedMerged carries no freshness flag
// of its own; ownedCorpusFresh stands in because a syncConfig clears it
// synchronously and only a committed syncConfig (which rebuilds ownedMerged) or an
// edit command re-sets it — so fresh ⇒ ownedMerged is current. A stale seed
// silently saves a wrong value, so this guard must not loosen. A miss replies null.
function handleFetchEditSeed({ requestId, norm, display, bareFallback = false }) {
  let winner = null;
  // `ready` separates "no such entry" from "no corpus yet" (as fetchFamily does): a
  // save writes FROM this seed, so conflating them blanks a real score.
  const ready = !!(ownedMerged && ownedCorpusFresh);
  if (ready) {
    const row = resolveEditSeedWinner(ownedMerged, norm, display ?? null, bareFallback);
    if (row) {
      winner = {
        norm: row.norm, display: row.display ?? null,
        score: row.score, comment: row.comment || '', sourceId: row.wordlist.dbKey,
      };
    }
  }
  postMessage({ type: 'editSeed', requestId, winner, ready });
}

// ─── Related-entries fetch ── see docs/worker-protocol.md ────────────────────
// Scanned from ownedMerged (the full enabled merge), NOT the active-scope
// ownedCorpus: Related entries ignores scope, so a single-list scope still surfaces
// every relative across the merged wordlist. Membership is family ∪ same-norm ∪ name
// run (a proper-noun entry contiguously inside a longer one, Menchú ↔ Rigoberta
// Menchú), the last capped per anchor so one first name can't crowd out the rest: the
// differently-spelled same-norm siblings (Boney M. / Boney M) stay navigable here even
// when a concrete click keeps them out of the provenance table. ownedCorpusFresh gates
// ownedMerged the same way the edit-seed fetch does (see its note).
async function handleFetchFamily({ requestId, norm, display, boundNorm = norm, boundDisplay = display ?? null }) {
  // Awaited, not fire-and-forget: a load left in flight answers this query short, and
  // main's retry only covers an un-ready CORPUS (`ready` below) — a segmenter that
  // wasn't loaded yet still reports ready, so nothing would re-ask. The stall it costs
  // is one download for a brand-new user — IDB-cached after — and the space-out query
  // fired alongside it already awaits the same asset.
  if (isUnspaced(display ?? norm) && !hasUnigramCorpus()) {
    try { await loadUnigramCorpus(); } catch { /* offline → unsegmented membership */ }
  }
  let members = [];
  // Read AFTER the await, alongside the members walk it gates: a syncConfig landing
  // during the load would otherwise be reported as a ready empty answer.
  const ready = !!(ownedMerged && ownedCorpusFresh);
  if (ready) {
    // `bound` is the entry the panel is on, flagged `current` so it renders as the
    // bold inert anchor. Mid-rename an editable panel overwrites this row with the
    // live edit, so a miss here is a genuinely absent entry, not a stale spelling.
    const bound = findRow(ownedMerged, boundNorm, boundDisplay) ?? null;
    // Re-key family from the query text, not bound.family: a live rename types a
    // spelling not yet in the corpus, whose family must pull the relatives. Equals
    // the stamped family on a real click (familyKey(displayOf(e))), so clicks are unchanged.
    const family = familyKey(display ?? norm, ownedMerged.vocab);
    // Family keys diverge once spacing differs, so respaced/inflected kin
    // (electric bill ↔ electricbills) need this second, norm-based membership source.
    const genNorms = generateRelativeNorms(display ?? norm);
    // A glued single token hides buried inflections (hadagraspon ↔ hasagraspon) until
    // segmented; the load above is what makes this reachable on a first query.
    if (isUnspaced(display ?? norm) && hasUnigramCorpus()) {
      for (const parts of rankedSplits(norm, SPACE_OUT_WINDOWS.few, ownedMerged).slice(0, 3)) {
        for (const n of generateRelativeNorms(parts.join(' '))) genNorms.add(n);
      }
    }
    const asMember = (e, viaName = false, overflow = false) => ({
      norm: e.norm, display: e.display ?? null, score: e.score,
      comment: e.comment || '', sourceId: e.wordlist.dbKey, current: e === bound,
      ...(viaName && { viaName: true }),
      ...(overflow && { overflow: true }),
    });
    const queryParts = nameParts(display ?? norm);
    // Anchor → its relatives, so the cap is a budget per name part rather than one
    // total: a three-part name is entitled to its own few via each part.
    const nameGroups = new Map();
    for (const e of ownedMerged.entries) {
      if (e.norm === norm || (family && e.family === family) || genNorms.has(e.norm)) {
        members.push(asMember(e));
        continue;
      }
      // toNorm drops spaces, so a contiguous word run is a substring of the whole
      // entry's norm — a cheap reject before paying for tokenization.
      if (!queryParts.length || !(e.norm.includes(norm) || norm.includes(e.norm))) continue;
      const anchor = nameAnchorRun(queryParts, nameParts(e.display ?? e.norm));
      if (!anchor) continue;
      const key = anchor.join(' ');
      let group = nameGroups.get(key);
      if (!group) nameGroups.set(key, group = []);
      group.push(e);
    }
    for (const group of nameGroups.values()) {
      group.sort((a, b) => b.score - a.score
        || (a.display ?? a.norm).length - (b.display ?? b.norm).length
        || (a.display ?? a.norm).localeCompare(b.display ?? b.norm));
      // Flagged, not sliced away: a silently short list is indistinguishable from a
      // complete one, and these are what the panel counts for its "+N more". Exempting
      // `bound` keeps a rename (`Lester Willis Young` → `Willis`, which reaches its own
      // bound row through this run) from hiding the never-dropped bold anchor.
      group.forEach((e, i) => members.push(asMember(e, true, i >= NAME_RELATIVE_CAP && e !== bound)));
    }
  }
  // `ready` keeps an un-ready worker's empty answer distinguishable from a genuine
  // "no relatives" — collapsing them answers "nothing is related" for EVERY entry,
  // and the panel drops the whole section on an anchor-only list, so main would have
  // no way to know it should ask again (same reasoning as handleFetchWordCase).
  postMessage({ type: 'family', requestId, members, ready });
}

function handleFetchWinners({ requestId, ids }) {
  const members = [];
  const result = lastFlatResult;
  if (result && ownedCorpusFresh && ids?.length) {
    const entries = corpusFor(result).entries;
    const indices = result.indices;
    const wanted = new Set(ids.map(id => id.norm + '\x00' + (id.display ?? '')));
    // Emit in result order, dropping any pick the current view filters out.
    for (let i = 0; i < indices.length && wanted.size; i++) {
      const e = entryAt(entries, indices[i]);
      const key = e.norm + '\x00' + (e.display ?? '');
      if (wanted.has(key)) {
        members.push({ norm: e.norm, display: e.display ?? null, score: e.score, comment: e.comment || '', sourceId: e.wordlist.dbKey });
        wanted.delete(key);
      }
    }
  }
  postMessage({ type: 'winners', requestId, members });
}

// Reads typed words against the same vocab a run's spacing table uses, so the
// panel's lines are the very text the tool will search.
async function handleFetchPhoneQuery({ requestId, text, replacement }) {
  let reply = { lines: [], error: null, ready: false };
  try {
    await loadCmuDict();
    await loadSpacingCorpus();
    if (ownedMerged) {
      const spacing = spacingReader({ cache: { get: () => null }, vocab: ownedMerged });
      const { lines, error } = translatePhoneQuery(text, queryWordReader(spacing), { replacement: !!replacement });
      reply = { lines, error, ready: true };
    }
  } catch { /* offline: no lines, and the panel says nothing rather than something wrong */ }
  postMessage({ type: 'phoneQuery', requestId, ...reply });
}

// Re-case a segmented part from the user's own list: its merged display carries
// deliberate casing (DNA, iOS) lowercase segmentation drops. A word the list also
// carries plainly is left alone (it, us never force-capitalized) — a distinguishing
// norm stores that plain spelling as display === norm, so a (norm, norm) row
// is the lowercase signal.
async function handleFetchSpaceOut({ requestId, norm }) {
  let suggestion = null;
  let ready = false;
  // ownedMerged, not the scoped ownedCorpus: it's the full-merge allowed-parts
  // vocab regardless of active scope, so a scoped view still segments against
  // every entry — a scoped corpus would silently thin the splits with no error.
  if (ownedMerged && ownedCorpusFresh) {
    // Lazy multi-MB asset loaded on demand: the panel only queries while editing
    // an unspaced entry, the intent signal that justifies the one-time fetch.
    if (!hasUnigramCorpus()) {
      try { await loadUnigramCorpus(); } catch { /* offline / fetch failed → no hint */ }
    }
    if (hasUnigramCorpus()) {
      ready = true;
      const parts = bestSpaceOutSplit(norm, ownedMerged);
      if (parts) suggestion = parts.join(' ');
    }
  }
  // `ready` separates "this entry has no better spacing" from "the segmenter couldn't
  // answer" (syncConfig gap, asset evicted, offline). Both yield a null suggestion, and
  // callers CACHE the answer — conflating them lets one transient outage stick as the
  // entry's settled form long after the corpus is back.
  postMessage({ type: 'spaceOut', requestId, suggestion, ready });
}

function handleFetchRandomEntry({ requestId, scoreRange, lengthRange }) {
  const ready = !!(ownedCorpus && ownedCorpusFresh);
  const row = ready ? rollEntry(ownedCorpus.entries, parseViewFilter({ scoreRange, lengthRange })) : null;
  postMessage({ type: 'randomEntry', requestId, display: row ? displayOf(row) : null, ready });
}

// Weighted by score rank within the sample, never by raw score: lists score
// on their own scales, and a raw-score weight would favor whichever list runs
// high.
// One reservoir pass over the list, so a narrow filter still finds its few
// entries: rejection sampling would give up on them.
const ROLL_SAMPLE = 256;
// `skip` (displays) is checked in the scan, not by redrawing: random redraws
// give up while unskipped entries remain, which on a short list is often.
function rollEntry(entries, filter, skip = null) {
  const skipNorms = skip && new Set([...skip].filter(Boolean).map(toNorm));
  const pool = [];
  let seen = 0;
  for (const e of entries) {
    if (filter?.score && !matchesRange(e.score, filter.score)) continue;
    if (filter?.length && !matchesRange(e.norm.length, filter.length)) continue;
    if (skipNorms?.has(e.norm) && skip.has(displayOf(e))) continue;
    const k = seen++ < ROLL_SAMPLE ? seen - 1 : Math.floor(Math.random() * seen);
    if (k < ROLL_SAMPLE) pool[k] = e;
  }
  if (!pool.length) return null;
  const scores = pool.map(e => e.score).sort((a, b) => a - b);
  const rank = (s) => {
    let lo = 0, hi = scores.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (scores[m] < s) lo = m + 1; else hi = m; }
    let end = lo;
    while (end < scores.length && scores[end] === s) end++;
    return (lo + end) / 2 / scores.length;
  };
  const weights = pool.map(e => rank(e.score) * rollLengthWeight(e.norm.length));
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) if ((r -= weights[i]) <= 0) return pool[i];
  return pool[pool.length - 1];
}

const rollLengthWeight = (len) => (len < 7 ? (len / 7) ** 2 : len > 12 ? (12 / len) ** 3 : 1);

// One norm's spelling, for the rename hint's ruling on a leading capital. `display:
// null` (no enabled source carries it) is a real answer, distinct from `ready: false`
// (no corpus to ask) — collapsing them answers "nothing carries it" for EVERY norm,
// letting a cold worker cache force-capped forms as settled.
function handleFetchWordCase({ requestId, norm }) {
  const ready = !!(ownedMerged && ownedCorpusFresh);
  const row = ready ? bestRowForNorm(ownedMerged, norm) : null;
  postMessage({ type: 'wordCase', requestId, display: row ? displayOf(row) : null, ready });
}

// ─── Provenance + preview fetch ── see docs/worker-protocol.md ────────────────
// ownedCorpusFresh stands in for an ownedMerged/ownedBuilt freshness flag (cleared
// synchronously by syncConfig, re-set by a committed syncConfig or an edit command
// — same reasoning as handleFetchEditSeed); a stale answer silently renders the
// wrong table. A miss → {preview:null,rows:null}, which must stay distinguishable
// from rows:[] (a real table with nothing in it): main retries a null once on the
// next committed build, because at open it has no last-good render to keep.
function handleFetchProvenance({ requestId, typedRaw, previewRaw, clickedNorm, clickedDisplay }) {
  if (!(ownedMerged && ownedBuilt && ownedCorpusFresh)) {
    postMessage({ type: 'provenance', requestId, preview: null, rows: null });
    return;
  }

  // previewRaw is independent of typedRaw because the initial render needs the
  // footer preview for the seed text while deriving the provenance target from
  // the clicked atom (typedRaw ''); collapsing them would mis-pick the open table.
  const previewSrc = previewRaw ?? typedRaw;
  const preview = previewSrc && previewSrc.trim()
    ? bestRowForNorm(ownedMerged, toNorm(previewSrc))
    : null;

  const targetNorm = typedRaw && typedRaw.trim() ? toNorm(typedRaw) : clickedNorm;
  // A concrete click scopes provenance to that spelling (rival spellings ride
  // Related entries); a bare click (clickedDisplay null) is a wildcard, so it lists
  // every spelling it unified with. Typing a rename stays norm-scoped as a collision check.
  const targetDisplay = typedRaw && typedRaw.trim() ? null : clickedDisplay ?? null;

  const rows = [];
  if (targetNorm != null) {
    const mergedRows = mergedRowsForNorm(ownedMerged, targetNorm);
    for (const wl of ownedBuilt) {
      const group = sourceAccessor(wl).rescoredForNorm(targetNorm);
      if (group === undefined) continue;
      // Mirror the merge's display eligibility (mergedContributors) or the table
      // drifts from it: a bare entry unifies with any spelling, a concrete one must match.
      const distinguishing = isDistinguishing(group);
      for (const e of group) {
        const d = concreteDisplay(e, targetNorm, distinguishing);
        if (targetDisplay != null && d != null && d !== targetDisplay) continue;
        rows.push({
          sourceId: wl.dbKey,
          enabled: wl.enabled !== false,
          winner: winsMergedRow(mergedRows, wl, d, targetDisplay),
          entry: { norm: e.norm, display: e.display ?? null, score: e.score, rawScore: e.rawScore, comment: e.comment || '' },
        });
      }
    }
  }

  const previewOut = preview && {
    norm: preview.norm, display: preview.display ?? null,
    score: preview.score, comment: preview.comment || '', sourceId: preview.wordlist.dbKey,
  };
  postMessage({ type: 'provenance', requestId, preview: previewOut ?? null, rows });
}

// ─── Rule counts ── see docs/worker-protocol.md ──────────────────────────────
// Reads one source's raw entries, which ownedBuilt keeps across a syncConfig gap,
// so it needs no corpus freshness flag.
function handleRuleCounts({ requestId, sourceId, rules, probes }) {
  const wl = ownedBuilt?.find(w => w.dbKey === sourceId);
  if (!wl) {
    postMessage({ type: 'ruleCounts', requestId, result: null });
    return;
  }
  postMessage({ type: 'ruleCounts', requestId, result: countRules(wl, rules, { probes }) });
}

// ─── Entry-edit plan ── see docs/worker-protocol.md ──────────────────────────
// Guard on ownedBuilt ALONE, not ownedCorpusFresh: planEntryWrite reads only the
// per-source rescore indexes (sourceAccessor/computeMergedBucket over ownedBuilt),
// never ownedMerged/ownedCorpus, and releasePriorCorpus spares ownedBuilt across a
// syncConfig gap — so a null plan means only the genuine pre-first-sync window.
function handlePlanEdit({ requestId, mode, clicked, typed, trashScore }) {
  if (!ownedBuilt) { postMessage({ type: 'editPlan', requestId, plan: null }); return; }
  const plan = planEntryWrite({ mode, clicked, typed, sources: ownedBuilt, trashScore, mergeMode: mergeMode() });
  postMessage({ type: 'editPlan', requestId, plan });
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
function flatComparator(sort, runCorpus, anchors = null, column = null) {
  const axisOf = key => FLAT_SORT_AXES[key] ?? (column && key === column.key ? columnAxis(column) : null);
  const picks = (sort || []).filter(s => s && axisOf(s.key));
  const list = picks.length ? picks : [{ key: 'entry', dir: 'asc' }];
  const keyed = list.map(s => ({ p: axisOf(s.key).primary, dir: s.dir === 'desc' ? -1 : 1 }));
  const primaryDir = list[0].dir === 'desc' ? -1 : 1;
  const tiebreakers = axisOf(list[0].key).tiebreakers;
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

function flatBracketKey(sort, column) {
  const primary = (sort || []).find(s => s && (FLAT_SORT_AXES[s.key] || s.key === column?.key))?.key ?? 'entry';
  if (primary === 'entry') return e => e.family;
  if (primary === column?.key) return column.order;
  return null;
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

// The above-the-fold window of group ROWS shipped inline with every grouped
// result (the group-list analogue of FIRST_WINDOW). Generous enough to cover a
// tall viewport of group rows plus the scroller's prefetch buffer, so the first
// paint shows no skeleton group rows for a result that fits on screen.
const GROUP_ROW_WINDOW = 60;

function encodeGroupEnvelope(g) {
  return {
    key: g.key,
    anchor: g.anchor ? encodeAtom({ wlEntry: g.anchor, highlights: null, glyph: null }) : null,
    _minScore: g._minScore,
    _maxScore: g._maxScore,
    _minLength: g._minLength,
    _maxLength: g._maxLength,
    _count: g._count,
  };
}

function encodeGroup(g) {
  return {
    ...encodeGroupEnvelope(g),
    firstChains: g.chains.slice(0, GROUP_FIRST_WINDOW).map(encodeChain),
  };
}

function encodeGroupFull(g) {
  return {
    ...encodeGroupEnvelope(g),
    chains: g.chains.map(encodeChain),
  };
}

// Histogram buckets the UNFILTERED scores (out-of-range bars stay clickable to
// widen the filter); stats + counts compute over the FILTERED set; `filtered`
// pairs with main's _workerFiltered guard. The same split the flat branch makes —
// collapsing it silently drops the out-of-range bars or mis-reports Min/Max under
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

function groupSummaries(unfiltered, filtered, scope, stack, filter) {
  const distinctFiltered = distinctChains(filtered);
  const lenOk = histogramLengthOk(filter);
  const histAtoms = bottomLineAtoms(distinctChains(unfiltered));
  const histScores = (lenOk ? histAtoms.filter(lenOk) : histAtoms).map(e => e.score);
  const statScores = bottomLineAtoms(distinctFiltered).map(e => e.score);

  let histogramCounts, histogramLayout = null;
  if (scope === MERGED_ID) {
    histogramCounts = bucketCounts(histScores, ownedAllSourcesAxis);
  } else {
    histogramLayout = getHistogramLayout(ownedCorpus.entries, 'scoped:' + scope);
    histogramCounts = bucketCounts(histScores, histogramLayout);
  }

  const chainCount = distinctFiltered.length;

  return {
    stats: computeStatsRaw(statScores),
    histogramCounts,
    histogramLayout,
    groupWidthHints: computeGroupWidthHints(unfiltered, stack),
    chainCount,
    groupCount: filtered.length,
    filtered: !!filter,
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
  for (const g of rows) {
    if (g._count > maxCount) maxCount = g._count;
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
  return { maxCount, groupCount: rows.length, maxAnchorDisplayLen, maxAnchorScoreDigits, columnWidestByKey };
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
function transformSummaries(unfiltered, filtered, scope, filter) {
  const lenOk = histogramLengthOk(filter);
  const histAtoms = bottomLineAtoms(unfiltered);
  const histScores = (lenOk ? histAtoms.filter(lenOk) : histAtoms).map(e => e.score);
  const statScores = bottomLineAtoms(filtered).map(e => e.score);
  let histogramCounts, histogramLayout = null;
  if (scope === MERGED_ID) {
    histogramCounts = bucketCounts(histScores, ownedAllSourcesAxis);
  } else {
    histogramLayout = getHistogramLayout(ownedCorpus.entries, 'scoped:' + scope);
    histogramCounts = bucketCounts(histScores, histogramLayout);
  }
  return {
    stats: computeStatsRaw(statScores),
    histogramCounts,
    histogramLayout,
    widthHints: computeTransformWidthHints(unfiltered, filtered),
    filtered: !!filter,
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

// ─── My Edits in-place edit/add ── see docs/worker-protocol.md ───────────────

function editsWordlist() {
  return ownedBuilt?.find(wl => wl.type === 'edits') ?? null;
}

function invalidateRescoredCacheFor(wl) {
  wl._rescored = null;
  wl._rescoredByNorm = null;
  invalidateSourceAccessor(wl);
}

// In-place per-norm splice of an owned corpus: entries/norms both take the
// same splice or they silently desync, and sourceCounts shifts from `before[k]`, the
// winners norm k had before the change, to bucketFn's. bucketFn recomputes one
// norm's resolved rows. (The pipeline seeds straight off
// `entries`, so there is no separate chain array to keep in lockstep.)
//
// `replaced` is true when any norm's rows shifted position; `restyled` when a norm
// only respelled its rows, swapped into their existing slots. Either swaps row
// objects, so the caller keeps the prefix cache's tiles (their chains hold those
// objects) only while both stay false.
function spliceOwnedCorpus(cache, affectedNorms, before, bucketFn) {
  const { entries, norms, sourceCounts } = cache;
  const countDelta = new Map();
  let replaced = false, restyled = false;
  for (const [k, norm] of affectedNorms.entries()) {
    const lo = mergedNormLowerBound(entries, norm);
    let hi = lo;
    while (hi < entries.length && entries[hi].norm === norm) hi++;

    const { rows, winners } = bucketFn(norm);

    for (const wl of before[k]) countDelta.set(wl, (countDelta.get(wl) || 0) - 1);
    for (const wl of winners) countDelta.set(wl, (countDelta.get(wl) || 0) + 1);

    // Reconcile onto the existing row objects when the edit leaves this norm's
    // (norm, display) set intact: preserving their identity is what lets the caller
    // keep the prefix cache's tiles. A replacing splice would strand their chains.
    const inPlace = rows.length === hi - lo
      && rows.every((r, k) => (r.display ?? null) === (entries[lo + k].display ?? null));
    if (inPlace) {
      for (let k = 0; k < rows.length; k++) {
        const old = entries[lo + k], r = rows[k];
        old.score = r.score; old.comment = r.comment;
        old.rawScore = r.rawScore;
        old.wordlist = r.wordlist; old.family = r.family;
      }
    } else if (rows.length === hi - lo && restyleKeepsResult(cache, lo, rows)) {
      // Fresh objects, not respelled old ones: norm.js caches spelling-derived
      // values (_normMap, _fold, _breaks) on the row, which a respell would leave stale.
      restyled = true;
      for (let k = 0; k < rows.length; k++) {
        rows[k]._i = lo + k;
        entries[lo + k] = rows[k];
      }
    } else {
      replaced = true;
      entries.splice(lo, hi - lo, ...rows);
    }
    if (rows.length) norms.add(norm); else norms.delete(norm);
  }
  for (const [wl, d] of countDelta) {
    if (!d) continue;
    const sc = sourceCounts.find(s => s.wordlist === wl);
    if (sc) sc.count += d;
    else sourceCounts.push({ wordlist: wl, count: d });
  }
  return { replaced, restyled };
}

// Slot-for-slot, the displayed flat join (corpus positions) stays valid and main
// reprojects it like a score edit — but only if no slot's Search verdict flips: before
// is the join's own record, after is the new row re-tested. A live run has scanned
// slots against the old spellings and grouped/transform results hold row objects.
function restyleKeepsResult(corpus, lo, rows) {
  if (running || lastGroupedResult || lastTransformResult) return false;
  const r = lastFlatResult;
  if (!r || corpus !== ownedCorpus) return true;
  if (r.pinnedCorpus || r.scope !== ownedScope) return false;
  const active = r.stack.filter(row => !row.isInert());
  if (!active.every(row => row.tool === 'search' && row.kind() === 'filter' && !row.inverted())) return false;
  if (r.highlighters.length !== active.length) return false;
  return rows.every((row, k) =>
    r.join.codes.includes(lo + k) === r.highlighters.every(h => h.def.run(row, h.prepared, null) !== null));
}

// Spliced rows key against the last full build's vocab; an edit's own new tokens
// are absent until the next rebuild, affecting only that entry's anchoring.
function withFamilies(bucket, vocab) {
  for (const row of bucket.rows) row.family = familyOf(row, vocab);
  return bucket;
}

// The affected norms are re-merged from ALL sources (computeMergedBucket over
// ownedBuilt), not just `source` — narrowing to the changed source would silently
// drop a higher-priority list's winner for a norm `source` no longer touches.
//
// `mutate` applies the change to `source`. The winners are read before it runs: the
// old rows alone can't tell one bare entry winning two spellings (counted once) from
// two entries winning one each, so counting them drifts sourceCounts from a rebuild.
function applyOwnedEdit(source, affectedNorms, mutate) {
  const norms = [...affectedNorms];
  const mergedBucket = norm => computeMergedBucket(norm, ownedBuilt, mergeMode());
  const scopedBucket = norm => computeBucket(norm, [source], mergeMode());
  const scoped = ownedScope === source.dbKey && ownedCorpus !== ownedMerged;
  const mergedBefore = norms.map(n => mergedBucket(n).winners);
  const scopedBefore = scoped ? norms.map(n => scopedBucket(n).winners) : null;
  mutate();
  invalidateRescoredCacheFor(source);

  const wasInMerge = norms.map(n => ownedMerged.norms.has(n));
  const merged = spliceOwnedCorpus(ownedMerged, norms, mergedBefore, norm => withFamilies(mergedBucket(norm), ownedMerged.vocab));
  patchArtifacts(norms.filter((n, i) => ownedMerged.norms.has(n) !== wasInMerge[i]));
  // replaced===true strands a retained join's indices/refs on the swapped-out rows;
  // replaced===false only mutated scores in place, so the entry stays valid and its
  // next hit recomputes the score-derived view. A restyle keeps positions but swaps
  // objects and spellings, so a cached result for any other query may now be wrong.
  if (merged.replaced || merged.restyled) purgeCacheForCorpus(ownedMerged);
  let replaced = merged.replaced;

  // For MERGED scope ownedCorpus === ownedMerged (spliced above). Scoped to this
  // source it's a distinct single-source build — diverge from that and the scoped
  // view drifts from a rebuild with no error.
  if (scoped) {
    const spliced = spliceOwnedCorpus(ownedCorpus, norms, scopedBefore, norm => withFamilies(scopedBucket(norm), ownedCorpus.vocab));
    if (spliced.replaced || spliced.restyled) purgeCacheForCorpus(ownedCorpus);
    replaced = spliced.replaced || replaced;
  }

  // A replacing splice shifts later indices, so restamp `_i` (mirroring setOwnedCorpus);
  // it also stranded the prefix cache's chains on the swapped-out objects, but the
  // purgeCacheForCorpus calls above already dropped those tiles. A pure in-place reconcile
  // — a score/comment edit reshaping no norm's variant set — leaves positions and
  // identities, so this is skipped and the next run reuses the cached prefixes.
  if (replaced) indexCorpusEntries(ownedCorpus);

  // A replacing splice strands a live run's indices on swapped-out rows and rewrites
  // the families its anchor map is keyed by, so supersede the run — main re-runs off
  // the editAck anyway. A score/comment edit keeps positions and its retained join,
  // so it must NOT abort: that is the no-rerun reproject path.
  if (replaced && running) latestRunId++;

  // The in-place splice leaves the owned corpus current, so (re)assert freshness:
  // a concurrent stale syncConfig build that started before this edit must not be
  // the one that wins — the latestSyncToken bumps in the handlers guard that.
  ownedCorpusFresh = true;

  // editEntry/deleteEntry skip the resync that recomputed these, so a stale
  // axis/counts would silently outlive the edit unless refreshed here.
  ownedConfigVersion++;
  ownedAllSourcesAxis = computeAllSourcesAxis(ownedBuilt);
  const counts = {
    sourceCounts: ownedMerged.sourceCounts.map(s => ({ sourceId: s.wordlist.dbKey, count: s.count })),
    sourceTotals: sourceTotalsFrom(ownedBuilt),
    mergedCount: ownedMerged.entries.length,
    mergedWidthBound: computeCorpusWidthBound(ownedMerged),
    version: ownedConfigVersion,
  };

  // `replaced` looks redundant with its local use above, but main also reads it off
  // the editAck to ride a streaming tuple run through a key-stable edit (replaced
  // false) instead of restarting it — prune it from the return and that silently breaks.
  return { replaced, axis: ownedAllSourcesAxis, counts };
}

// The worker owns the My Edits IDB write (main holds no rawEntries to serialize
// post-flip). Callers post the ack BEFORE awaiting this so ack consumption isn't
// gated on disk I/O.
async function persistEditsCorpus(edits) {
  await idbPut('data_' + edits.dbKey, serializeEntries(edits.rawEntries));
}

// Gate on ownedBuilt, NOT ownedMerged/ownedCorpus: releasePriorCorpus frees the latter
// for a syncConfig's async-rebuild gap, and gating on them there made edit/merge handlers
// silently no-op and drop the change. ownedBuilt is spared, so ensureOwnedCorpus rebuilds.
function ownedCorpusReady(edits) {
  return !!(edits && ownedBuilt);
}

// Rebuild from the resident ownedBuilt if a syncConfig gap freed the corpus. Safe because
// the handlers bump latestSyncToken first, so the superseded in-flight build then discards.
function ensureOwnedCorpus() {
  if (ownedBuilt && (!ownedMerged || !ownedCorpus)) rebuildOwnedFromBuilt(ownedScope);
}

async function handleEditEntry(data) {
  const { editId, writes } = data;
  // Bump at the TOP so an older in-flight syncConfig build (started before this
  // edit, reading pre-edit rawEntries) discards via its commit guard rather than
  // overwriting the edit with stale data — half of the P6d edit-race harden.
  latestSyncToken++;
  const edits = editsWordlist();
  // Reply even when there's nothing to splice, else the bridge's await hangs.
  if (!ownedCorpusReady(edits)) {
    postMessage({ type: 'editAck', editId, axis: ownedAllSourcesAxis, counts: null });
    return;
  }
  ensureOwnedCorpus();

  const affected = [...new Set([...(writes.deletes || []), ...(writes.upserts || [])].map(w => w.norm))];
  const ack = applyOwnedEdit(edits, affected, () => applyEditsWriteSet(edits.rawEntries, writes));
  postMessage({ type: 'editAck', editId, ...ack });
  await persistEditsCorpus(edits);
  // Bump AGAIN after the IDB write so a syncConfig that read the pre-write text
  // (started between the ack and the write landing) discards too — the second
  // half of the edit-race harden.
  latestSyncToken++;
}

async function handleDeleteEntry(data) {
  const { editId, norm, display } = data;
  latestSyncToken++;
  const edits = editsWordlist();
  if (!ownedCorpusReady(edits)) {
    postMessage({ type: 'editAck', editId, axis: ownedAllSourcesAxis, counts: null });
    return;
  }

  ensureOwnedCorpus();

  // Re-derive the index against the worker's OWN rawEntries — a caller-supplied
  // array index would misindex (the worker owns its rawEntries order).
  const idx = edits.rawEntries.findIndex(e => e.norm === norm && displayOf(e) === display);
  if (idx === -1) {
    postMessage({ type: 'editAck', editId, axis: ownedAllSourcesAxis, counts: null });
    return;
  }
  const ack = applyOwnedEdit(edits, [norm], () => edits.rawEntries.splice(idx, 1));
  postMessage({ type: 'editAck', editId, ...ack });
  await persistEditsCorpus(edits);
  latestSyncToken++;   // post-write bump — see handleEditEntry
}

// ─── My Edits disk merge ── see docs/worker-protocol.md ──────────────────────
// The worker owns this baseline record; the literal must match disk-sync.js's
// SYNC_WORKER_PREFIX, or the two silently key different records and the 3-way
// merge runs against an absent (empty) ancestor.
const SYNC_WORKER_PREFIX = 'sync_worker_';

// A reconcile may rewrite arbitrarily many norms, so it rebuilds the owned corpus
// WHOLESALE (a per-norm splice silently desyncs against a merge that large).
// Mirrors syncConfig's commit body but synchronous off the resident ownedBuilt.
function rebuildOwnedFromBuilt(scope) {
  ownedConfigVersion++;
  ownedAllSourcesAxis = computeAllSourcesAxis(ownedBuilt);
  ownedMerged = buildScopeCorpus(ownedBuilt, MERGED_ID);
  const scopeCorpus = (scope == null || scope === MERGED_ID)
    ? ownedMerged
    : buildScopeCorpus(ownedBuilt, scope);
  setOwnedCorpus(scopeCorpus, scope ?? MERGED_ID);
  return {
    axis: ownedAllSourcesAxis,
    counts: {
      sourceCounts: ownedMerged.sourceCounts.map(s => ({ sourceId: s.wordlist.dbKey, count: s.count })),
      sourceTotals: sourceTotalsFrom(ownedBuilt),
      mergedCount: ownedMerged.entries.length,
      mergedWidthBound: computeCorpusWidthBound(ownedMerged),
      version: ownedConfigVersion,
    },
  };
}

async function handleMergeDisk({ requestId, fileText, conflictChoice }) {
  // Edit-race harden (as editEntry): an older in-flight syncConfig build must
  // discard rather than overwrite the reconciled corpus with stale data.
  latestSyncToken++;
  const edits = editsWordlist();
  if (!ownedCorpusReady(edits)) {
    postMessage({ type: 'mergeResult', requestId, mergedText: null, corpusChanged: false, conflicts: [] });
    return;
  }

  const brec = await idbGet(SYNC_WORKER_PREFIX + edits.dbKey);
  const baseline = brec?.baseline ?? '';
  const { resolved, conflicts } = threeWayMergeEdits(
    parseWordlist(baseline), parseWordlist(fileText), edits.rawEntries);

  // Phase 1 of the two-phase round-trip: report conflicts and apply NOTHING (no
  // corpus mutation, no baseline write) — applying here would double-apply when
  // phase 2 re-merges with the choice. Re-running statelessly is sound because
  // baseline/fileText/corpus are stable while main's modal dialog is open.
  if (conflicts.length && conflictChoice === undefined) {
    postMessage({ type: 'mergeResult', requestId, conflicts, mergedText: null, corpusChanged: false });
    return;
  }
  if (conflictChoice === 'file') {
    for (const c of conflicts) { if (c.file) resolved.set(c.key, c.file); else resolved.delete(c.key); }
  }

  const merged = [...resolved.values()];
  const outText = serializeEntries(merged);
  const corpusChanged = !sameEditsEntries(merged, edits.rawEntries);

  let axis, counts;
  if (corpusChanged) {
    edits.rawEntries = merged;
    invalidateRescoredCacheFor(edits);
    ({ axis, counts } = rebuildOwnedFromBuilt(ownedScope));
    await idbPut('data_' + edits.dbKey, outText);
  } else {
    // The top-of-handler token bump discarded any in-flight syncConfig, so an
    // unchanged merge in its gap must still leave the corpus rebuilt, not freed.
    ensureOwnedCorpus();
  }
  await idbPut(SYNC_WORKER_PREFIX + edits.dbKey, { baseline: outText });
  latestSyncToken++;   // post-write bump — see handleEditEntry

  postMessage({
    type: 'mergeResult', requestId, mergedText: outText, corpusChanged, conflicts: [],
    rawEntries: corpusChanged ? merged : undefined, axis, counts,
  });
}

// ─── Fetch content-diff ── see docs/worker-protocol.md ──────────────────────

// Only ADD/DELETE changes drive the cost: a rescore splices in place (equal-length
// overwrite, no array shift, O(1)), but an add/delete shifts the merged array O(n),
// so the splice batch is O(structuralChanges × n). The cap is absolute, not a
// fraction of n — a fraction would allow O(n²) work and freeze on large lists.
const ADD_DELETE_REBUILD_CAP = 256;

// Per-section cap on the shipped rows. Uncapped, a full-replace re-import would ship
// ~600k entry objects and re-materialize them on main — silently defeating the very
// retention this stage removes. Counts stay true; the dialog virtual-scrolls.
const DIFF_SHIP_CAP = 500;

const leanDiffEntry = e => ({ norm: e.norm, display: e.display ?? null, score: e.score, comment: e.comment || '' });

// Lean-copy diffWordlistEntries' arrays for the wire + retention. The copies must
// be lean, not the raw entries: `deleted` holds OLD entries, and retaining those by
// reference in retainedDiffs would pin the whole prior corpus generation that
// `source.rawEntries = newEntries` is meant to drop (a silent iOS-fatal leak).
function diffForFetch(oldEntries, newEntries) {
  const { added, deleted, rescored, affectedNorms } = diffWordlistEntries(oldEntries, newEntries);
  return {
    added: added.map(leanDiffEntry),
    deleted: deleted.map(leanDiffEntry),
    rescored: rescored.map(r => ({ entry: leanDiffEntry(r.entry), oldScore: r.oldScore, score: r.score })),
    addedCount: added.length, deletedCount: deleted.length, rescoredCount: rescored.length,
    affectedNorms,
  };
}

// A position-encoded result (flat's indices, a packed record's laneIdx) can't survive
// a reindexing splice on its own — unlike an eager grouped/transform result that holds
// live wlEntry refs — so it pins the pre-splice snapshot and resolves through corpusFor.
function pinResultSnapshot(snapshot) {
  if (!snapshot) return;
  if (lastFlatResult && !lastFlatResult.pinnedCorpus) lastFlatResult.pinnedCorpus = { entries: snapshot };
  if (lastGroupedResult && lastGroupedResult.packed && !lastGroupedResult.pinnedCorpus) lastGroupedResult.pinnedCorpus = { entries: snapshot };
}

// Refresh-on-consent's per-tier fork. Flat REPATCHES (runRepatch); the pin bridges the
// gap until that lands — a fetch against the shifted positions between the splice and
// the repatch would silently tear. Grouped/transform freeze + chip: an eager result on
// its object refs, a packed record on the pinned snapshot (its laneIdx would misresolve).
function refreshFork(structural, preSplice) {
  const repatch = structural && !!lastFlatResult;
  if (structural) pinResultSnapshot(preSplice);
  return { repatch, stale: structural && !lastFlatResult };
}

function handleApplyFetched(data) {
  if (running) {
    // Defer past the live run (see deferredCorpusOps). The interim `deferred` ack is
    // load-bearing: without it main's sendApplyFetched times out and silently falls back
    // to a full resync — it tells main to cancel that timeout and await the real ack.
    postMessage({ type: 'fetchApplied', requestId: data.requestId, deferred: true });
    deferredCorpusOps.push(() => applyFetchedNow(data));
    return;
  }
  applyFetchedNow(data);
}

// SYNCHRONOUS (no IDB write — main owns the data_ write of the raw text), so the
// splice fully lands before the run main posts next; an await here would let the
// run interleave against the un-spliced corpus and ship stale rows.
function applyFetchedNow({ requestId, sourceId, text, background }) {
  // Edit-race harden (as editEntry): an older in-flight syncConfig build, reading
  // pre-fetch IDB text, must discard via its commit guard rather than clobber this.
  latestSyncToken++;
  const source = ownedBuilt?.find(w => w.dbKey === sourceId) ?? null;
  // No resident build yet, or a brand-new source the last syncConfig didn't carry:
  // applied=false routes main to a full resyncWorkerConfig.
  if (!source || !ownedMerged || !ownedCorpus) {
    postMessage({ type: 'fetchApplied', requestId, applied: false });
    return;
  }

  // refresh-on-consent: snapshot the flat result's backing array BEFORE the splice
  // shifts positions (a later slice would capture the shifted array → silent tear).
  // Flat pins by position; grouped/transform hold object refs and freeze on their own.
  const displayed = lastFlatResult || lastGroupedResult || lastTransformResult;
  const scopeAffected = !!displayed && (displayed.scope === MERGED_ID || displayed.scope === sourceId);
  const positionEncoded = !!lastFlatResult || (!!lastGroupedResult && lastGroupedResult.packed);
  const preSplice = background && scopeAffected && positionEncoded ? ownedCorpus.entries.slice() : null;

  // Materialize the OLD raw entries (transient views over the current store) before
  // swap() replaces it — the diff reads them.
  const oldEntries = sourceAccessor(source).collectRaw();
  const newEntries = parseWordlist(text);
  const wasEmpty = oldEntries.length === 0;

  // Re-importing My Edits keeps it object-backed (the edit splice mutates
  // rawEntries); a non-Edits re-import rebuilds the columnar store.
  const swap = () => {
    if (source.type === 'edits') source.rawEntries = newEntries;
    else {
      source.cols = columnsFromEntries(newEntries, source.rescoreRules);
      adoptSwappedColumns(source, text);
    }
    invalidateRescoredCacheFor(source);
  };

  // Skip the diff entirely on a first population: nothing downstream reads it (the
  // rebuild ignores affectedNorms, main shows only "Loaded N"), so running it would
  // be an O(n) scan over ~600k entries for output no one consumes.
  if (wasEmpty) {
    swap();
    const ack = rebuildOwnedFromBuilt(ownedScope);
    const { stale, repatch } = refreshFork(background && scopeAffected, preSplice);
    postMessage({
      type: 'fetchApplied', requestId, applied: true, mode: 'rebuild', stale, repatch,
      axis: ack.axis, counts: ack.counts, rescoreChanges: rescoreChangesFrom(ownedBuilt),
      wasEmpty: true, oldCount: 0, newCount: newEntries.length, diffId: null,
    });
    return;
  }

  const diff = diffForFetch(oldEntries, newEntries);

  // Fallback rebuild is still cheaper than syncConfig — the OTHER sources stay
  // resident in ownedBuilt rather than being re-read from IDB and re-parsed.
  const rebuild = (diff.addedCount + diff.deletedCount) > ADD_DELETE_REBUILD_CAP;
  let ack;
  if (rebuild) {
    swap();
    ack = rebuildOwnedFromBuilt(ownedScope);
  } else ack = applyOwnedEdit(source, diff.affectedNorms, swap);

  const { stale, repatch } = refreshFork(background && scopeAffected && (rebuild || ack.replaced), preSplice);

  // Mint a diffId only for a viewable change: main frees it via its toast/dialog, so
  // a diffId with no such owner (a no-op re-import → "up to date" alert) would never
  // be freed — a permanent Map entry. No change ⇒ null, nothing retained.
  let diffId = null;
  if (diff.addedCount || diff.deletedCount || diff.rescoredCount) {
    diffId = ++diffCounter;
    retainedDiffs.set(diffId, { added: diff.added, deleted: diff.deleted, rescored: diff.rescored });
  }

  postMessage({
    type: 'fetchApplied', requestId, applied: true, mode: rebuild ? 'rebuild' : 'splice', stale, repatch,
    axis: ack.axis, counts: ack.counts, rescoreChanges: rescoreChangesFrom(ownedBuilt),
    wasEmpty: false, oldCount: oldEntries.length, newCount: newEntries.length, diffId,
    added: diff.added.slice(0, DIFF_SHIP_CAP),
    deleted: diff.deleted.slice(0, DIFF_SHIP_CAP),
    rescored: diff.rescored.slice(0, DIFF_SHIP_CAP),
    addedCount: diff.addedCount, deletedCount: diff.deletedCount, rescoredCount: diff.rescoredCount,
  });
}

// A missing diffId (freed, or lost on respawn) drops with no reply rather than
// erroring — like fetchResultFresh, main falls back to its inline window.
function handleFetchDiffRows({ requestId, diffId, section, start, end }) {
  const d = retainedDiffs.get(diffId);
  if (!d) return;
  const arr = d[section];
  if (!arr) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(arr.length, end | 0);
  postMessage({ type: 'diffRows', requestId, diffId, section, start: lo, rows: arr.slice(lo, hi) });
}

function freeDiff({ diffId }) {
  retainedDiffs.delete(diffId);
}

// ─── Self-build (test oracle) ── see docs/worker-protocol.md ─────────────────

// Test-only: forces the NEXT syncConfig build to throw, so the suite can exercise
// the build-failure selfReady (built:false → the client settles the deferred run
// errored, no-hang settle path 4) without corrupting IDB.
let _failNextBuild = false;
let _stallBuild = null;
let _releaseBuild = null;

// Resolves the committable `built`, or null when a newer syncConfig took over. Each
// attempt bails at its first await past a supersession, so a burst of syncConfigs
// (a cold boot's publisher fetches) doesn't parse every source once per message.
async function buildLatestConfig(config, myConfig) {
  for (;;) {
    const myToken = ++latestSyncToken;
    const stale = () => myToken !== latestSyncToken;
    const built = await buildAllSourcesWordlists(config, stale);
    if (myConfig !== latestConfigToken) return null;
    if (built && !stale()) return built;
  }
}

async function buildAllSourcesWordlists(config = selfConfig, stale = () => false) {
  if (_failNextBuild) { _failNextBuild = false; throw new Error('forced build failure'); }
  if (_stallBuild) await _stallBuild;
  for (const dbKey of latestCols.keys()) {
    if (!config.sources.some(src => src.sourceId === dbKey)) latestCols.delete(dbKey);
  }
  const built = [];
  for (const { sourceId, enabled, type, rescoreRules } of config.sources) {
    const text = await readWordlistText(sourceId);
    if (stale()) return null;
    const wl = { dbKey: sourceId, enabled, type: type ?? null, rescoreRules };
    compileRescoreRules(wl);
    // My Edits stays object-backed because the edit splice mutates rawEntries in
    // place each keystroke; every other source is the lean columnar cold store.
    if (wl.type === 'edits') wl.rawEntries = text ? parseWordlist(text) : [];
    else if (await loadColumns(wl, text ?? '', latestCols.get(sourceId), stale)) latestCols.set(sourceId, wl);
    else return null;
    built.push(wl);
  }
  return built;
}

// ─── Column cache ── see docs/worker-protocol.md § Column cache ──────────────
//
// The text is hashed, not tracked by a writer-bumped generation, so no write path
// can forget to invalidate and silently serve another text's columns.

const COLS_CACHE_VERSION = 1;
// Injected by scripts/build.js as a hash of the parse code. Unbundled dev has none,
// so the IDB record is off there: a parser edit would otherwise serve stale columns.
const PARSE_BUILD_ID = typeof __GRAWLIX_PARSE_BUILD_ID__ !== 'undefined' ? __GRAWLIX_PARSE_BUILD_ID__ : null;
const COLS_PREFIX = 'cols_';
const colsStats = { reused: 0, rescored: 0, recordHits: 0, recordRescored: 0, parsed: 0, writes: 0 };
const colsWrites = new Map();   // dbKey → source awaiting an idle record write
// Each source's most recently loaded columns from ANY build, not just the committed
// ownedBuilt: a cold boot's overlapping syncConfigs otherwise each re-parse every
// list, since the superseded builds never commit what they parsed.
const latestCols = new Map();
let colsWriteTimer = null;

// A note doesn't change a score, so it doesn't invalidate.
const rulesSig = rules => JSON.stringify((rules ?? []).map(r => [r.query, r.output]));

// Plain JS, not crypto.subtle: browsers only provide that over HTTPS or on
// localhost, and a phone reaches the dev server by LAN address over HTTP.
// Two 32-bit lanes (cyrb53's mixing, kept to 64 bits) plus the length.
function hashText(text) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = h => (h >>> 0).toString(16).padStart(8, '0');
  return `${text.length.toString(16)}-${hex(h2)}${hex(h1)}`;
}

async function loadColumns(wl, text, prev, stale = () => false) {
  if (stale()) return false;
  const textHash = hashText(text);
  const sig = rulesSig(wl.rescoreRules);
  wl.textHash = textHash;
  wl.rulesSig = sig;
  if (prev?.cols && prev.textHash === textHash) {
    if (prev.rulesSig === sig) {
      wl.cols = prev.cols;
      colsStats.reused++;
      // The prior build's queued write skips once that build is replaced.
      if (prev.colsPersisted) wl.colsPersisted = true; else queueColsWrite(wl);
    } else { wl.cols = rescoreColumns(prev.cols, wl.rescoreRules); colsStats.rescored++; queueColsWrite(wl); }
    return true;
  }
  const rec = PARSE_BUILD_ID ? await idbGet(COLS_PREFIX + wl.dbKey) : null;
  if (stale()) return false;
  if (rec && rec.v === COLS_CACHE_VERSION && rec.buildId === PARSE_BUILD_ID && rec.textHash === textHash) {
    const cols = colsFromRecord(rec);
    if (rec.rulesSig === sig) { wl.cols = cols; wl.colsPersisted = true; colsStats.recordHits++; }
    else { wl.cols = rescoreColumns(cols, wl.rescoreRules); colsStats.recordRescored++; queueColsWrite(wl); }
    return true;
  }
  wl.cols = parseWordlistColumns(text, wl.rescoreRules);
  colsStats.parsed++;
  queueColsWrite(wl);
  return true;
}

// Idle and one source per tick: a put structured-clones megabytes synchronously,
// which would land on the first keystroke's run if written at commit.
function queueColsWrite(wl) {
  if (!PARSE_BUILD_ID) return;
  colsWrites.set(wl.dbKey, wl);
  scheduleColsWrite();
}

function scheduleColsWrite() {
  if (colsWriteTimer || !colsWrites.size) return;
  colsWriteTimer = setTimeout(async () => {
    colsWriteTimer = null;
    if (running || pending) { scheduleColsWrite(); return; }
    const [dbKey, wl] = colsWrites.entries().next().value;
    colsWrites.delete(dbKey);
    // Written only if still the live store: a superseded build's or a since-swapped
    // source's columns would persist under a hash they no longer match.
    if (wl.textHash && ownedBuilt?.includes(wl)) {
      try {
        await idbPut(COLS_PREFIX + dbKey, { v: COLS_CACHE_VERSION, buildId: PARSE_BUILD_ID,
          textHash: wl.textHash, rulesSig: wl.rulesSig, ...colsToRecord(wl.cols) });
        wl.colsPersisted = true;
        colsStats.writes++;
      } catch { /* quota or clone failure: the cache is optional */ }
    }
    scheduleColsWrite();
  }, WARM_IDLE_MS);
}

// A swap outside loadColumns (a fetch applied in place) re-keys its columns here.
function adoptSwappedColumns(wl, text) {
  wl.textHash = hashText(text);
  wl.colsPersisted = false;
  wl.rulesSig = rulesSig(wl.rescoreRules);
  queueColsWrite(wl);
}

function buildScopeCorpus(built, scope) {
  // A scoped build takes the single matching source regardless of enabled (a
  // scoped view shows its source even when disabled); the merged build filters to
  // enabled. Diverging on the enabled handling silently corrupts the scope's view.
  const list = scope === MERGED_ID
    ? built.filter(w => w.enabled)
    : built.filter(w => w.dbKey === scope);
  const corpus = buildCorpus(list, mergeMode());
  assignFamilies(corpus);
  return corpus;
}

async function buildSelfCorpus(scope) {
  return buildScopeCorpus(await buildAllSourcesWordlists(), scope);
}

// Stamps each entry's `_i` once per rebuild, NOT per run: a per-run O(n) restamp
// over a 1M-entry corpus reintroduces the keystroke lag this whole effort removes.
// The stamp must stay total with ownedCorpus — a desync silently indexes one corpus
// into the other and corrupts every rendered row.
function indexCorpusEntries(corpus) {
  const { entries } = corpus;
  for (let i = 0; i < entries.length; i++) entries[i]._i = i;
}

function setOwnedCorpus(corpus, scope) {
  ownedCorpus = corpus;
  indexCorpusEntries(corpus);
  ownedScope = scope;
  ownedCorpusFresh = true;
  purgeDiscardedCacheEntries();   // this rebuild discarded corpus objects some cache entries bound
}

function clearOwnedCorpus() {
  ownedCorpus = null;
  ownedCorpusFresh = false;
}

// Free the prior corpus before a rebuild so the worker never holds two at once —
// the transient that doubled the iOS footprint and crashed config changes. Every
// pin must go together or the old corpus stays alive and the spike persists. Safe
// ONLY because ownedCorpusFresh is false here: reads are fresh-gated and rebuild,
// runs defer until selfReady, so freeing now can't mis-encode rows against a
// half-gone corpus. ownedBuilt is spared — edit/merge handlers read it in the gap.
function releasePriorCorpus() {
  ownedMerged = null;
  clearOwnedCorpus();
  lastFlatResult = lastGroupedResult = lastTransformResult = null;
  clearResultCache();   // a syncConfig rebuilds every scope from IDB — every retained result AND prefix tile is stale
}

// The cache key 'all' is reused across syncConfigs and the worker uses the
// histogram cache for nothing else, so a stale prior axis would be returned for
// changed scores — clear before computing.
function computeAllSourcesAxis(built) {
  invalidateHistogramLayout();
  return getHistogramLayout(allSourcesScores(built), 'all');
}

function* allSourcesScores(built) {
  for (const wl of built) yield* sourceAccessor(wl).scores();
}

// Distinct from ownedMerged.sourceCounts: that counts merge WINNERS, so a disabled
// or fully-shadowed source is absent from it entirely — folding totals there would
// silently drop those sources' counts. Totals come from ownedBuilt (every source).
function sourceTotalsFrom(built) {
  return built ? built.map(wl => ({ sourceId: wl.dbKey, total: sourceAccessor(wl).count })) : null;
}

// The columnar sources whose committed rules move any score, for main's bake
// gate (My Edits is resident on main, which checks it there). The columns share
// rawScores as scores exactly when no rule moved one (gatherColumns).
function rescoreChangesFrom(built) {
  if (!built) return null;
  return built.filter(wl => wl.cols && wl.cols.scores !== wl.cols.rawScores).map(wl => wl.dbKey);
}

function corpusForScope(scope) {
  // Both fast-paths gate on ownedCorpusFresh: a syncConfig clears it synchronously
  // but leaves ownedMerged/ownedCorpus stale-non-null until the async rebuild
  // commits, so an ungated read in that gap answers from the pre-config corpus.
  // The scoped path also reflects in-place editEntry splices a rebuild would mask.
  if (scope === MERGED_ID && ownedCorpusFresh && ownedMerged) return Promise.resolve(ownedMerged);
  if (ownedCorpusFresh && ownedScope === scope && ownedCorpus) return Promise.resolve(ownedCorpus);
  return buildSelfCorpus(scope);
}

// Test-only single-entry lookup against a scope's owned corpus.
async function handleQueryEntry({ requestId, scope, norm, display }) {
  try {
    const corpus = await corpusForScope(scope);
    const e = display !== undefined
      ? findRow(corpus, norm, display)
      : bestRowForNorm(corpus, norm);
    const entry = e ? [e.norm, e.display, e.score, e.rawScore, e.comment, e.wordlist.dbKey] : null;
    postMessage({ type: 'entry', requestId, entry });
  } catch {
    postMessage({ type: 'entry', requestId, entry: null });
  }
}

async function dumpCorpus(scope, fresh) {
  try {
    const corpus = await (fresh ? buildSelfCorpus(scope) : corpusForScope(scope));
    const entries = corpus.entries.map(e =>
      [e.norm, e.display, e.score, e.rawScore, e.comment, e.wordlist.dbKey]);
    const counts = corpus.sourceCounts.filter(s => s.count > 0)
      .map(s => [s.wordlist.dbKey, s.count]).sort((a, b) => a[0].localeCompare(b[0]));
    postMessage({ type: 'corpusDump', scope, entries, counts });
  } catch (e) {
    postMessage({ type: 'corpusDump', scope, entries: [], error: e?.message || String(e) });
  }
}

// ─── Corpus serialize ── see docs/worker-protocol.md ─────────────────────────
function handleSerializeFor({ requestId, scope, format }) {
  const entries = serializeEntriesForScope(scope);
  // null ⇒ not fresh: ask main to retry, never to write. A text reply (even "") tells
  // main to write; collapsing the two reintroduces the 0-byte clobber of the synced file.
  if (entries === null) {
    postMessage({ type: 'serialized', requestId, retry: true });
    return;
  }
  const text = serializeEntries(entries, format);
  postMessage({ type: 'serialized', requestId, text });
}

// A non-merged scope is a sourceId, serializing that source's FULL rescored entry
// list — NOT buildScopeCorpus, whose dedup/variant-collapse would diverge from the
// per-source download/mirror bytes.
function serializeEntriesForScope(scope) {
  if (!ownedCorpusFresh) return null;
  if (scope === MERGED_ID) return ownedMerged ? ownedMerged.entries : null;
  const wl = ownedBuilt?.find(w => w.dbKey === scope);
  return wl ? sourceAccessor(wl).collectRescored() : null;
}

// ─── Message dispatch ────────────────────────────────────────────────────────

onmessage = ({ data }) => {
  switch (data?.type) {
    case 'ping':
      postMessage({ type: 'pong' });
      break;

    case 'run':
      latestRunId = data.runId;
      prerollWant = null;
      if (adoptPrerollProbe(data)) break;
      pending = data;
      drainRuns();
      break;

    case '__testHoldPreroll': {
      let release;
      const promise = new Promise(r => { release = r; });
      _testPrerollHold = { armed: true, promise, release };
      break;
    }

    case '__testReleasePreroll':
      _testPrerollHold?.release();
      _testPrerollHold = null;
      break;

    case 'preroll':
      handlePreroll(data);
      break;

    case 'prerollStop':
      prerollWant = null;
      break;

    case 'cancel':
      latestRunId++;
      pending = null;
      break;

    case 'viewport':
      pendingViewport = data;
      break;

    case 'reproject':
      handleReproject(data);
      break;

    case 'repatch':
      // Idle only: a live or queued run already recomputes everything, so the repatch is
      // moot — drop it (main's pending reproject self-heals on its next view op). Queuing
      // it would let it clobber, or run against, that run's shared pipeline state.
      if (!running && !pending) { pending = data; drainRuns(); }
      break;

    case 'setScope':
      if (ownedBuilt) {
        const scopeCorpus = (data.scope == null || data.scope === MERGED_ID)
          ? ownedMerged
          : buildScopeCorpus(ownedBuilt, data.scope);
        setOwnedCorpus(scopeCorpus, data.scope ?? MERGED_ID);
      }
      break;

    case 'check-assets':
      handleCheckAssets();
      break;

    case 'preload-asset': {
      const asset = getDataAsset(data.asset);
      if (asset) asset.load().catch(() => {});
      break;
    }

    case 'configTools':
      configureUmiaq({ maxResults: data.tupleMaxResults });
      configureWeave({ maxResults: data.weaveMaxResults });
      // Test-only, and it rides configTools rather than its own message because it must
      // be armed before the FIRST build: the boot syncConfig is posted moments after the
      // worker is constructed, and only configTools is guaranteed FIFO-ahead of it.
      if (data.stallBuild) _stallBuild = new Promise(r => { _releaseBuild = r; });
      break;

    case 'fetchRows':
      handleFetchRows(data);
      break;

    case 'fetchDiffRows':
      handleFetchDiffRows(data);
      break;

    case 'freeDiff':
      freeDiff(data);
      break;

    case 'fetchGroupChains':
      handleFetchGroupChains(data);
      break;

    case 'fetchGroups':
      handleFetchGroups(data);
      break;

    case 'fetchAllRows':
      handleFetchAllRows(data);
      break;

    case 'fetchAllGroups':
      handleFetchAllGroups(data);
      break;

    case 'fetchTransformRows':
      handleFetchTransformRows(data);
      break;

    case 'fetchAllTransformRows':
      handleFetchAllTransformRows(data);
      break;

    case 'fetchEditSeed':
      handleFetchEditSeed(data);
      break;

    case 'fetchFamily':
      handleFetchFamily(data);
      break;

    case 'fetchWinners':
      handleFetchWinners(data);
      break;

    case 'fetchSpaceOut':
      handleFetchSpaceOut(data);
      break;

    case 'fetchPhoneQuery':
      handleFetchPhoneQuery(data);
      break;

    case 'fetchWordCase':
      handleFetchWordCase(data);
      break;

    case 'fetchRandomEntry':
      handleFetchRandomEntry(data);
      break;

    case 'fetchProvenance':
      handleFetchProvenance(data);
      break;

    case 'ruleCounts':
      handleRuleCounts(data);
      break;

    case 'find':
      handleFind(data);
      break;

    case 'locate':
      handleLocate(data);
      break;

    case 'planEdit':
      handlePlanEdit(data);
      break;

    case 'editEntry':
      handleEditEntry(data);
      break;

    case 'deleteEntry':
      handleDeleteEntry(data);
      break;

    case 'mergeDisk':
      handleMergeDisk(data);
      break;

    case 'applyFetched':
      handleApplyFetched(data);
      break;

    case 'syncConfig': {
      selfConfig = data;
      // A newer syncConfig started while this one's async build was in flight —
      // discard the older build (it read stale IDB text); only the latest commits.
      const myConfig = ++latestConfigToken;
      // A run reading the corpus when it goes would throw; main sends it again.
      latestRunId++;
      if (pending?.type === 'run') pending = null;
      releasePriorCorpus();
      buildLatestConfig(data, myConfig)
        .then(built => {
          if (!built) return;
          ownedConfigVersion++;
          ownedBuilt = built;
          ownedAllSourcesAxis = computeAllSourcesAxis(built);
          // ownedMerged is held separately from the active-scope ownedCorpus
          // because the config summaries must stay MERGED even on a sync while a
          // scoped view is selected — deriving them from ownedCorpus instead would
          // silently ship the scoped source's counts as the merge's.
          ownedMerged = buildScopeCorpus(built, MERGED_ID);
          const scopeCorpus = (data.scope == null || data.scope === MERGED_ID)
            ? ownedMerged
            : buildScopeCorpus(built, data.scope);
          setOwnedCorpus(scopeCorpus, data.scope ?? MERGED_ID);
        })
        .catch(() => {
          if (myConfig !== latestConfigToken) return;
          ownedBuilt = null; ownedMerged = null; clearOwnedCorpus();
        })
        // Reply even on build failure, else the bridge's `await selfReady` hangs
        // to its timeout; the error surfaces later via dumpCorpus. configId echoes
        // the request so each concurrent syncConfig's listener awaits its OWN reply
        // — without it a superseded build's stale-version reply can satisfy (and
        // unregister) the listener waiting on the committed build, so the committed
        // build's reply arrives unheard and the shipped axis silently stays stale.
        // `built` is the deferred-run drain gate on the client: true ⇒ a usable
        // owned corpus committed for THIS scope, so a deferred run can dispatch;
        // false (build failed / superseded by a different scope) ⇒ the client
        // settles the deferred run errored rather than waiting forever (the hang
        // trap). Reads the committed state at settle, not this build's own outcome.
        .finally(scheduleWarm)
        .finally(() => postMessage({
          type: 'selfReady', configId: data.configId, count: data.sources.length,
          scope: data.scope ?? MERGED_ID,
          built: ownedCorpusFresh && ownedScope === (data.scope ?? MERGED_ID),
          axis: ownedAllSourcesAxis, version: ownedConfigVersion,
          sourceCounts: ownedMerged
            ? ownedMerged.sourceCounts.map(s => ({ sourceId: s.wordlist.dbKey, count: s.count }))
            : null,
          sourceTotals: sourceTotalsFrom(ownedBuilt),
          rescoreChanges: rescoreChangesFrom(ownedBuilt),
          mergedCount: ownedMerged ? ownedMerged.entries.length : null,
          mergedWidthBound: ownedMerged ? computeCorpusWidthBound(ownedMerged) : null,
        }));
      break;
    }

    case 'dumpCorpus':
      dumpCorpus(data.scope, data.fresh);
      break;

    case 'queryEntry':
      handleQueryEntry(data);
      break;

    case 'serializeFor':
      handleSerializeFor(data);
      break;

    // Test-only: the worker has its own TOOLS realm, which installing on main can't reach.
    case '__testInstallFixtureTools':
      installFixtureTools();
      break;

    case '__testReleaseFixtureHold':
      releaseFixtureHold();
      break;

    // Test-only: the uncaught throw is the point — it fires the parent Worker's
    // `error` event, the real crash signal the client's fallback path keys on.
    case '__testCrash':
      throw new Error('forced worker crash');

    case '__testFailNextBuild':
      _failNextBuild = true;
      break;

    // Test-only: holds the next build open, armed after boot (configTools arms the
    // boot build's).
    case '__testStallNextBuild':
      _stallBuild = new Promise(r => { _releaseBuild = r; });
      break;

    case '__testReleaseBuild':
      _stallBuild = null;
      if (_releaseBuild) { _releaseBuild(); _releaseBuild = null; }
      break;

    // Test-only: shrink the executor's yield interval so a small corpus crosses
    // many yield boundaries and streams `partial`s, which it never would under the
    // shipped ~30ms budget.
    case '__testYieldInterval':
      configureExecutorYield({ intervalMs: data.intervalMs });
      break;

    case '__testStopRunAfterTotal':
      _testStopAfterTotal = data.total;
      break;

    case '__testHoldRunAtTotal':
      _testHoldAtTotal = data.total;
      break;

    case '__testReleaseRun':
      _testHoldAtTotal = 0;
      _releaseRun?.();
      _releaseRun = null;
      break;

    // Test-only: a page-side hasCmuDict() reads main's realm (never loaded), not the
    // worker's, so the eviction suite must ask the worker for the true loaded state.
    case '__testAssetState':
      postMessage({ type: '__testAssetState', state: Object.fromEntries(DATA_ASSETS.map(a => [a.key, a.has()])) });
      break;

    // Test-only: seed the worker realm's unigram corpus so the space-out hint runs
    // without the multi-MB network fetch. Page-side setUnigramCorpus wouldn't reach
    // here — the worker has its own segmenter module instance.
    case '__testSetUnigramCorpus':
      setUnigramCorpus(data.freqs);
      break;

    // Test-only: drop the recompute floor (and optionally the byte budgets) so a fast
    // run is cacheable — the real 5s floor makes the cache inert under the suite's
    // sub-second queries. Resets the cache + counters to a clean baseline.
    case '__testResultCacheConfig':
      finishedCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      cacheHits = cacheMisses = 0;
      break;

    case '__testPrefixCacheConfig':
      prefixCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      prefixHits = prefixMisses = 0;
      break;

    case '__testPartialCacheConfig':
      partialCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      partialHits = partialStashes = 0;
      break;

    case '__testResultCacheState':
      postMessage({ type: '__testResultCacheState', size: finishedCache.size, bytes: finishedCache.bytes, hits: cacheHits, misses: cacheMisses, keys: finishedCache.keys() });
      break;

    case '__testPrefixCacheState':
      postMessage({ type: '__testPrefixCacheState', size: prefixCache.size, bytes: prefixCache.bytes, hits: prefixHits, misses: prefixMisses, keys: prefixCache.keys(), seedFrom: lastPipelineSeedFrom() });
      break;

    case '__testPartialCacheState':
      postMessage({ type: '__testPartialCacheState', size: partialCache.size, bytes: partialCache.bytes, hits: partialHits, stashes: partialStashes, resumedFrom: lastPartialResumeLen, keys: partialCache.keys() });
      break;

    case '__testArtifactCacheConfig':
      artifactCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      artifactHits = artifactMisses = 0;
      break;

    case '__testColsCacheState':
      postMessage({ type: '__testColsCacheState', ...colsStats, pendingWrites: colsWrites.size, enabled: !!PARSE_BUILD_ID });
      break;

    case '__testArtifactCacheState':
      postMessage({ type: '__testArtifactCacheState', size: artifactCache.size, bytes: artifactCache.bytes, hits: artifactHits, misses: artifactMisses, keys: artifactCache.keys() });
      break;

    // Test-only: the retained grouped/record result's representation + packed byte
    // cost, so the memory-band assertion can prove a tuple result packs (not eager).
    case '__testRetainedResultInfo': {
      const g = lastGroupedResult;
      const packedAtoms = g && g.packed && (g.laneKind === 'record' ? g.join.laneIdx.length : g.join.memberIdx.length);
      postMessage({
        type: '__testRetainedResultInfo',
        packed: !!(g && g.packed),
        laneKind: g ? g.laneKind : null,
        count: g ? (g.packed ? g.join.count : g.join.length) : 0,
        atoms: packedAtoms || 0,
        bytes: g ? estimateJoinBytes('group', g.join) : 0,
      });
      break;
    }
  }
  scheduleWarm();
};

