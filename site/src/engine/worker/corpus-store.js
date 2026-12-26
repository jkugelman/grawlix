'use strict';

// ─── Corpus ──────────────────────────────────────────────────────────────────

import { MERGED_ID } from '../../core/constants.js';
import { idbGet } from '../../core/idb.js';
import { parseWordlist } from '../norm.js';
import { compileRescoreRules } from '../rescore.js';
import { sourceAccessor, invalidateSourceAccessor } from '../sources.js';
import {
  buildCorpus, assignFamilies, findRow, familyOf, bestRowForNorm, mergedNormLowerBound,
  computeBucket, computeMergedBucket,
} from '../corpus.js';
import { getHistogramLayout, invalidateHistogramLayout } from '../histogram.js';
import { computeCorpusWidthBound } from '../width-hints.js';
import { serializeEntries } from '../serialize.js';
import {
  running, lastGroupedResult, lastTransformResult, lastFlatResult, supersedeRun, pending,
  setPending, testHooks, retain,
} from './state.js';
import {
  patchArtifacts, purgeCacheForCorpus, purgeDiscardedCacheEntries, artifactSaves, clearResultCache,
} from './pipeline-cache.js';
import { reconcilePageEdits, hashStored, withUnsavedWrites } from './my-edits.js';
import { scheduleWarm } from './assets.js';
import { latestCols, loadColumns } from './column-cache.js';

export let selfConfig = null;
export const mergeMode = () => selfConfig?.mergeMode ?? 'first';
export let ownedBuilt = null;      // the retained per-source rich wordlists from the last syncConfig
export let ownedMerged = null;     // eager self-built MERGED corpus; feeds the config summaries regardless of active scope
export let ownedCorpus = null;     // eager self-built ACTIVE-scope corpus; the run-path corpus when fresh + scope-matched, else enrichment-only
// An entry's index in ownedCorpus.entries lives on the entry as `_i` (see
// indexCorpusEntries), not a side Map: the Map cost ~40 MB of pure overhead at ~750K
// rows — invisible on desktop, fatal on iOS's shared jetsam budget, so don't reintroduce it.
export let ownedScope = null;      // the scope `ownedCorpus` is built for; paired with ownedCorpusFresh to gate enrichment
// Union of EVERY configured source's rescored scores (enabled AND disabled, not
// deduped). Must be recomputed ONLY per syncConfig — never per run, never from
// the enabled-only/deduped ownedCorpus — or main's badge colors silently shift
// on a scope switch or keystroke, a regression no error surfaces.
export let ownedAllSourcesAxis = { mode: 'empty', slots: [], min: null, max: null };
export let ownedConfigVersion = 0;
// Supersession key for syncConfig builds. A config change can fire two re-syncs
// (the completeness hook before an import's IDB write, the post-write one after);
// only the LATEST build may commit, or the premature build — which read stale IDB
// text — could set ownedCorpus + fresh=true with stale data and corrupt rows.
let latestSyncToken = 0;
export function supersedeSync() { return ++latestSyncToken; }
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
export let ownedCorpusFresh = false;

// ─── In-place edits ── see docs/worker-protocol.md ───────────────────────────

export function editsWordlist() {
  return ownedBuilt?.find(wl => wl.type === 'edits') ?? null;
}

export function invalidateRescoredCacheFor(wl) {
  wl._rescored = null;
  wl._rescoredByNorm = null;
  invalidateSourceAccessor(wl);
}

// In-place per-norm splice of an owned corpus: entries/norms both take the
// same splice or they silently desync, and sourceCounts shifts from `before[k]`, the
// winners norm k had before the change, to bucketFn's. bucketFn recomputes one
// norm's resolved rows, without families: a row that keeps its spelling keeps its
// family, and the rest are keyed here. (The pipeline seeds straight off
// `entries`, so there is no separate chain array to keep in lockstep.)
//
// `replaced` is true when any norm's rows shifted position; `restyled` when a norm
// only respelled its rows, swapped into their existing slots. Either swaps row
// objects, so the caller keeps the prefix cache's tiles (their chains hold those
// objects) only while both stay false.
function spliceOwnedCorpus(cache, affectedNorms, before, bucketFn) {
  const { entries, norms, sourceCounts, vocab } = cache;
  const countDelta = new Map();
  const reshaped = [];
  let restyled = false;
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
        old.wordlist = r.wordlist;
      }
      continue;
    }
    // Keyed against the last full build's vocab; an edit's own new tokens are absent
    // until the next rebuild, affecting only that entry's anchoring.
    for (const row of rows) row.family = familyOf(row, vocab);
    if (rows.length === hi - lo && restyleKeepsResult(cache, lo, rows)) {
      // Fresh objects, not respelled old ones: norm.js caches spelling-derived
      // values (_normMap, _fold, _breaks) on the row, which a respell would leave stale.
      restyled = true;
      for (let k = 0; k < rows.length; k++) {
        rows[k]._i = lo + k;
        entries[lo + k] = rows[k];
      }
    } else {
      reshaped.push({ norm, lo, hi, rows });
    }
    if (rows.length) norms.add(norm); else norms.delete(norm);
  }
  const replaced = reshaped.length > 0;
  if (replaced) replaceRows(entries, reshaped);
  for (const [wl, d] of countDelta) {
    if (!d) continue;
    const sc = sourceCounts.find(s => s.wordlist === wl);
    if (sc) sc.count += d;
    else sourceCounts.push({ wordlist: wl, count: d });
  }
  return { replaced, restyled };
}

// One pass over the array: a splice for each norm moves everything after it, which took
// most of a minute to delete 200,000 entries. Sorted by norm, not `lo`: new norms can
// share a slot.
function replaceRows(entries, reshaped) {
  reshaped.sort((a, b) => (a.norm < b.norm ? -1 : 1));
  const start = reshaped[0].lo;
  const tail = entries.slice(start);
  entries.length = start;
  let from = 0;
  for (const { lo, hi, rows } of reshaped) {
    while (from < lo - start) entries.push(tail[from++]);
    for (const row of rows) entries.push(row);
    from = hi - start;
  }
  while (from < tail.length) entries.push(tail[from++]);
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

// The affected norms are re-merged from ALL sources (computeMergedBucket over
// ownedBuilt), not just `source` — narrowing to the changed source would silently
// drop a higher-priority list's winner for a norm `source` no longer touches.
//
// `mutate` applies the change to `source`. The winners are read before it runs: the
// old rows alone can't tell one bare entry winning two spellings (counted once) from
// two entries winning one each, so counting them drifts sourceCounts from a rebuild.
export function applyOwnedEdit(source, affectedNorms, mutate) {
  const norms = [...affectedNorms];
  const mergedBucket = norm => computeMergedBucket(norm, ownedBuilt, mergeMode());
  const scopedBucket = norm => computeBucket(norm, [source], mergeMode());
  const scoped = ownedScope === source.dbKey && ownedCorpus !== ownedMerged;
  const mergedBefore = norms.map(n => mergedBucket(n).winners);
  const scopedBefore = scoped ? norms.map(n => scopedBucket(n).winners) : null;
  mutate();
  invalidateRescoredCacheFor(source);

  const wasInMerge = norms.map(n => ownedMerged.norms.has(n));
  const merged = spliceOwnedCorpus(ownedMerged, norms, mergedBefore, mergedBucket);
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
    const spliced = spliceOwnedCorpus(ownedCorpus, norms, scopedBefore, scopedBucket);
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
  if (replaced && running) supersedeRun();

  // The in-place splice leaves the owned corpus current, so (re)assert freshness:
  // a concurrent stale syncConfig build that started before this edit must not be
  // the one that wins — the latestSyncToken bumps in the handlers guard that.
  ownedCorpusFresh = true;

  // editEntry skips the resync that recomputed these, so a stale
  // axis/counts would silently outlive the edit unless refreshed here.
  ownedConfigVersion++;
  ownedAllSourcesAxis = computeAllSourcesAxis(ownedBuilt);

  // `replaced` looks redundant with its local use above, but main also reads it off
  // the editAck to ride a streaming tuple run through a key-stable edit (replaced
  // false) instead of restarting it — prune it from the return and that silently breaks.
  return { replaced, ...configSummary() };
}

function configSummary() {
  return {
    axis: ownedAllSourcesAxis,
    counts: {
      sourceCounts: ownedMerged && ownedMerged.sourceCounts.map(s => ({ sourceId: s.wordlist.dbKey, count: s.count })),
      sourceTotals: sourceTotalsFrom(ownedBuilt),
      mergedCount: ownedMerged && ownedMerged.entries.length,
      mergedWidthBound: ownedMerged && computeCorpusWidthBound(ownedMerged),
      version: ownedConfigVersion,
    },
  };
}

// Rebuild from the resident ownedBuilt if a syncConfig gap freed the corpus. Safe because
// the handlers bump latestSyncToken first, so the superseded in-flight build then discards.
export function ensureOwnedCorpus() {
  if (ownedBuilt && (!ownedMerged || !ownedCorpus)) rebuildOwnedFromBuilt(ownedScope);
}

// ─── Corpus rebuild ──────────────────────────────────────────────────────────

// Mirrors syncConfig's commit body but synchronous off the resident ownedBuilt.
export function rebuildOwnedFromBuilt(scope) {
  ownedConfigVersion++;
  ownedAllSourcesAxis = computeAllSourcesAxis(ownedBuilt);
  ownedMerged = buildScopeCorpus(ownedBuilt, MERGED_ID);
  const scopeCorpus = (scope == null || scope === MERGED_ID)
    ? ownedMerged
    : buildScopeCorpus(ownedBuilt, scope);
  setOwnedCorpus(scopeCorpus, scope ?? MERGED_ID);
  return configSummary();
}

// ─── Build ── see docs/worker-protocol.md ────────────────────────────────────

export function handleSyncConfig(data) {
  selfConfig = data;
  // A newer syncConfig started while this one's async build was in flight —
  // discard the older build (it read stale IDB text); only the latest commits.
  const myConfig = ++latestConfigToken;
  // A run reading the corpus when it goes would throw; main sends it again.
  supersedeRun();
  if (pending?.type === 'run') setPending(null);
  releasePriorCorpus();
  let failed = false;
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
      const edits = editsWordlist();
      if (edits) reconcilePageEdits(edits);
    })
    .catch(err => {
      if (myConfig !== latestConfigToken) return;
      console.error('building the wordlists failed', err);
      failed = true;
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
      type: 'selfReady', configId: data.configId, count: data.sources.length, failed,
      scope: data.scope ?? MERGED_ID,
      built: ownedCorpusFresh && ownedScope === (data.scope ?? MERGED_ID),
      ...configSummary(),
      rescoreChanges: rescoreChangesFrom(ownedBuilt),
    }));
}

export function handleSetScope({ scope }) {
  if (!ownedBuilt) return;
  const scopeCorpus = (scope == null || scope === MERGED_ID)
    ? ownedMerged
    : buildScopeCorpus(ownedBuilt, scope);
  setOwnedCorpus(scopeCorpus, scope ?? MERGED_ID);
}

// Resolves the committable `built`, or null when a newer syncConfig took over. Each
// attempt bails at its first await past a supersession, so a burst of syncConfigs
// (a cold boot's publisher fetches) doesn't parse every source once per message.
async function buildLatestConfig(config, myConfig) {
  for (;;) {
    const myToken = supersedeSync();
    const stale = () => myToken !== latestSyncToken;
    const built = await buildAllSourcesWordlists(config, stale);
    if (myConfig !== latestConfigToken) return null;
    if (built && !stale()) return built;
  }
}

async function buildAllSourcesWordlists(config = selfConfig, stale = () => false) {
  if (testHooks.failNextBuild) { testHooks.failNextBuild = false; throw new Error('forced build failure'); }
  if (testHooks.stallBuild) await testHooks.stallBuild;
  for (const dbKey of latestCols.keys()) {
    if (!config.sources.some(src => src.sourceId === dbKey)) latestCols.delete(dbKey);
  }
  const built = [];
  for (const { sourceId, enabled, type, rescoreRules } of config.sources) {
    const text = await idbGet('data_' + sourceId);
    if (stale()) return null;
    const wl = { dbKey: sourceId, enabled, type: type ?? null, rescoreRules };
    compileRescoreRules(wl);
    // My Edits stays object-backed because the edit splice mutates rawEntries in
    // place each keystroke; every other source is the lean columnar cold store.
    if (wl.type === 'edits') {
      wl.textHash = hashStored(text);
      wl.rawEntries = withUnsavedWrites(parseWordlist(text ?? ''));
    } else if (await loadColumns(wl, text ?? '', latestCols.get(sourceId), stale)) latestCols.set(sourceId, wl);
    else return null;
    built.push(wl);
  }
  return built;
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
  artifactSaves.clear();
  clearOwnedCorpus();
  retain({});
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
export function rescoreChangesFrom(built) {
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
export async function handleQueryEntry({ requestId, scope, norm, display }) {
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

export async function dumpCorpus({ requestId, scope, fresh }) {
  try {
    const corpus = await (fresh ? buildSelfCorpus(scope) : corpusForScope(scope));
    const entries = corpus.entries.map(e =>
      [e.norm, e.display, e.score, e.rawScore, e.comment, e.wordlist.dbKey]);
    const counts = corpus.sourceCounts.filter(s => s.count > 0)
      .map(s => [s.wordlist.dbKey, s.count]).sort((a, b) => a[0].localeCompare(b[0]));
    postMessage({ type: 'corpusDump', requestId, entries, counts });
  } catch (e) {
    postMessage({ type: 'corpusDump', requestId, entries: [], error: e?.message || String(e) });
  }
}

// ─── Corpus serialize ── see docs/worker-protocol.md ─────────────────────────
export function handleSerializeFor({ requestId, scope, format }) {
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
