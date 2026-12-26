'use strict';

// ─── Pipeline caches ── see docs/pipeline.md § Streaming results ─────────────

import { MERGED_ID } from '../../core/constants.js';
import { idbPut } from '../../core/idb.js';
import { cacheGroupStats } from '../executor.js';
import { GdsCache, RoleCache, ArtifactCache } from '../gds-cache.js';
import { PackedRows } from '../packed-rows.js';
import { cacheSpacingTable, unpackSpacingTable, vocabStamp, SPACING_TABLE_KEY } from '../space-out.js';
import { ownedCorpusFresh, ownedScope, ownedMerged, ownedCorpus, ownedConfigVersion } from './corpus-store.js';
import { cacheIO, running, pending } from './state.js';
import { warmActive, scheduleWarm, WARM_IDLE_MS } from './assets.js';
import { prerolling } from './dice.js';

const RESULT_CACHE_MIN_MS = 1000;                     // below this, regenerating beats retaining
const RESULT_CACHE_MAX_BYTES = 64 * 1024 * 1024;      // shared pool byte budget; also the per-entry ceiling
const BYTES_PER_FLAT_INDEX = 8;                     // a flat join row is one index into the shared corpus
const BYTES_PER_ROW_NEEDS = 40;                      // a slot and a short array of lists the tool's own table holds

// Per-entry ceiling = the pool budget, so any single entry that could fit is admitted — a
// minute-long Umiaq join is worth keeping, not jetsam to refuse for its size. The budget stays
// a hard cap: an entry that can't fit the pool at all is still refused.
const admissionOpts = { minMs: RESULT_CACHE_MIN_MS, maxEntryBytes: RESULT_CACHE_MAX_BYTES };
const pipelineCache = new GdsCache({ maxBytes: RESULT_CACHE_MAX_BYTES });
export const finishedCache = new RoleCache(pipelineCache, 'finished', admissionOpts);
export const prefixCache = new RoleCache(pipelineCache, 'prefix', admissionOpts);
// The shared 1s floor doubles as the partial cache's admission gate — a keystroke-transient
// aborts below it, so admit() refuses the per-keystroke flood. Don't add a rows/time heuristic.
export const partialCache = new RoleCache(pipelineCache, 'partial', admissionOpts);
export const cacheStats = { cacheHits: 0, cacheMisses: 0, prefixHits: 0, prefixMisses: 0, partialHits: 0, partialStashes: 0, partialResumeLen: 0, artifactHits: 0, artifactMisses: 0 };
export const artifactCache = new ArtifactCache(pipelineCache, 'artifact', admissionOpts);

// Keys all three caches. Excludes the view fields (sort, score-range) — they reproject on a
// hit — and KEEPS the trailing search row (a prefix key is a stack SLICE, so the search
// row is present when the slice reaches it). A finished/partial key spans the full stack, a
// prefix key a slice; the RoleCache role tag is what keeps an equal-string full-stack and
// prefix key from colliding now that all three roles share one pool.
export function resultCacheKey(serialized, scope) {
  return scope + '\n' + JSON.stringify(serialized);
}

export function packJoin(tier, join, corpus) {
  if (!Array.isArray(join)) return join;
  return new PackedRows(tier === 'transform' ? [{ key: undefined, chains: join }] : join, corpus);
}

export function unpackJoin(tier, join, corpus) {
  if (!(join instanceof PackedRows)) return join;
  const groups = join.unpack(corpus);
  if (tier === 'transform') return groups[0].chains;
  for (const g of groups) cacheGroupStats(g);
  return groups;
}

// Prices the whole retained join (every survivor, every chain), NOT the shipped window:
// the ceiling caps peak RAM, which is the join.
export function joinBytes(join) {
  return join.byteLength ?? join.length * (BYTES_PER_FLAT_INDEX + (join.needs ? BYTES_PER_ROW_NEEDS : 0));
}

// The scope-freshness gate is necessary but NOT sufficient — an in-scope rebuild passes
// it while swapping the corpus object — so the object-identity test is what actually
// proves the corpus is unchanged under the entry. Merged entries bind ownedMerged
// (stable across scope detours), scoped entries ownedCorpus. Governs BOTH caches.
export function cacheEntryValid(entry) {
  if (!ownedCorpusFresh || ownedScope !== entry.scope) return false;
  const resident = entry.scope === MERGED_ID ? ownedMerged : ownedCorpus;
  return !!resident && entry.corpus === resident;
}

// What replaying a result's rows can't wait to rebuild (a tool's `held`), kept and
// priced with the result.
export const heldBy = r => (r.highlighters ?? []).flatMap(({ def, prepared }) => def.held?.(prepared) ?? []);
export const heldBytes = held => held.reduce((sum, h) => sum + h.bytes, 0);

// Terminal-only (finished, non-superseded). `corpus` is the serve-time identity anchor —
// the sole proof of non-staleness; the floor/ceiling live in RoleCache.admit, eviction in the
// pool. `elapsed` is the caller's derive-from-tile tail, so a tile-cheap result stays out.
export function admitResultToCache(key, tier, r, out, scope, elapsed) {
  if (!ownedCorpusFresh || ownedScope !== scope) return;   // only bind a resident, scope-matched corpus
  const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
  if (!corpus) return;
  const held = heldBy(r);
  const entry = { held, join: null, tier, laneKind: out.laneKind, capped: !!out.capped, scope, corpus };
  finishedCache.admit(key, entry, elapsed, () => {
    entry.join = packJoin(tier, r.join, corpus);
    return joinBytes(entry.join) + heldBytes(held);
  });
}

// The executor's prefix-cache seam for one run. `seed` returns the longest cached prefix
// state to resume from (or null → bare); `offer` admits an inter-stage snapshot. Probes
// prefix lengths userStackLen..1 — the full user stack (a keystroke reuses it) down to a
// single row (length 0 is the free bare seed). A stale entry (corpus swapped under it) is
// dropped, not served — the same identity proof the finished cache demands.
export function makePrefixResume(serialized, scope) {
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
    if (cacheEntryValid(e)) { prefixCache.touch(e); seedState = { ...e.state, groups: e.state.groups.unpack(e.corpus) }; seedFrom = len; break; }
    prefixCache.delete(key);
  }
  if (userStackLen >= 1) { if (seedState) cacheStats.prefixHits++; else cacheStats.prefixMisses++; }
  return {
    seedState, seedFrom, floorMs: prefixCache.minMs,
    offer(prefixLen, state, elapsed) {
      if (!ownedCorpusFresh || ownedScope !== scope || ownedConfigVersion !== genAtStart) return;
      const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
      if (!corpus) return;
      const entry = { state: null, scope, corpus };
      prefixCache.admit(resultCacheKey(serialized.slice(0, prefixLen), scope), entry, elapsed, () => {
        const groups = new PackedRows(state.groups, corpus);
        entry.state = { ...state, groups };
        return groups.byteLength;
      });
    },
  };
}

// Keyed (scope, toolKey), never resultCacheKey: that one hashes the tool's params, and
// an artifact is whatever a prepare computes that its params don't change.
export function makePrepareCache(scope) {
  const genAtStart = ownedConfigVersion;
  const keyOf = toolKey => scope + '\0' + toolKey;
  const missedAt = new Map();
  return {
    get(toolKey) {
      const e = artifactCache.peek(keyOf(toolKey));
      if (e && cacheEntryValid(e)) { artifactCache.touch(e); cacheStats.artifactHits++; return e.value; }
      cacheStats.artifactMisses++;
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
    put(toolKey, value, bytes, { patch = null, elapsed = null, record = null, saved = false } = {}) {
      if (!ownedCorpusFresh || ownedScope !== scope || ownedConfigVersion !== genAtStart) return;
      const corpus = scope === MERGED_ID ? ownedMerged : ownedCorpus;
      if (!corpus) return;
      // Timed from the miss, not the run: an artifact built behind a slow upstream
      // stage would otherwise price in that stage's time and outrank everything.
      elapsed ??= performance.now() - (missedAt.get(toolKey) ?? performance.now());
      artifactCache.admit(keyOf(toolKey), { value, scope, corpus, patch, saved }, elapsed, () => bytes);
      if (record && scope === MERGED_ID && elapsed >= artifactCache.minMs) queueArtifactSave(toolKey, { value, corpus, record, bytes, elapsed });
    },
    load: toolKey => loadArtifact(toolKey),
  };
}

// ─── Saved artifacts ── see docs/worker-protocol.md § Saved artifacts ─────────

// Injected by scripts/build.js, each a hash of the code that builds the artifact.
// Unbundled dev has none, so nothing is saved there: a code edit would otherwise go unseen.
export const ARTIFACT_BUILD_IDS = typeof __GRAWLIX_ARTIFACT_BUILD_IDS__ !== 'undefined' ? __GRAWLIX_ARTIFACT_BUILD_IDS__ : null;
const ARTIFACT_PREFIX = 'artifact_', STAMP_PREFIX = 'artifact_stamp_';
export const artifactSaves = new Map();   // toolKey → the artifact awaiting an idle write
export const artifactStats = { loads: 0, saves: 0, released: 0 };
let savingArtifacts = !!ARTIFACT_BUILD_IDS;
export function setSavingArtifacts(on) { savingArtifacts = on; }
let artifactSaveTimer = null;
export let shownArtifacts = new Set();    // the keys the latest run's stack reads
export function setShownArtifacts(keys) { shownArtifacts = keys; }
// The merged corpora whose spacing table is on disk. An edit keeps the corpus object, and
// the saved table is brought up to date as it loads, so it needs no fresh save.
export const spacingSavedFor = new WeakSet();

async function readSaved(prefix, toolKey) {
  if (!savingArtifacts) return null;
  const saved = await cacheIO.idbGet(prefix + toolKey);
  return saved?.buildId === ARTIFACT_BUILD_IDS[toolKey] ? saved : null;
}

async function loadArtifact(toolKey) {
  const queued = artifactSaves.get(toolKey);
  if (queued) return { ...queued.record(), bytes: queued.bytes, elapsed: queued.elapsed };
  const saved = await readSaved(ARTIFACT_PREFIX, toolKey);
  if (saved) artifactStats.loads++;
  return saved;
}

function queueArtifactSave(toolKey, save) {
  if (!savingArtifacts || !ARTIFACT_BUILD_IDS[toolKey]) return;
  artifactSaves.set(toolKey, save);
  scheduleArtifactSave();
}

function scheduleArtifactSave() {
  if (artifactSaveTimer || !artifactSaves.size) return;
  artifactSaveTimer = setTimeout(async () => {
    artifactSaveTimer = null;
    if (running || pending || warmActive || prerolling) { scheduleArtifactSave(); return; }
    const [toolKey, save] = artifactSaves.entries().next().value;
    artifactSaves.delete(toolKey);
    // A record is packed against the live corpus, so one a rebuild replaced can't be.
    if (save.corpus === ownedMerged) await writeArtifact(toolKey, save).catch(() => {});   // the copy is optional
    scheduleArtifactSave();
    scheduleWarm();
  }, WARM_IDLE_MS);
}

async function writeArtifact(toolKey, { value, corpus, record, bytes, elapsed }) {
  const buildId = ARTIFACT_BUILD_IDS[toolKey], { stamp, data } = record();
  await idbPut(ARTIFACT_PREFIX + toolKey, { buildId, stamp, data, bytes, elapsed });
  await idbPut(STAMP_PREFIX + toolKey, { buildId, stamp });
  for (const [, e] of artifactCache.pooled()) if (e.value === value) e.saved = true;
  if (toolKey === SPACING_TABLE_KEY) spacingSavedFor.add(corpus);
  artifactStats.saves++;
}

// A saved artifact is quick to read back, so it stays in memory only while the stack reads it.
export function releaseSavedArtifacts() {
  for (const [key, e] of [...artifactCache.pooled()]) {
    if (!e.saved || shownArtifacts.has(key.slice(key.indexOf('\0') + 1))) continue;
    artifactCache.release(key);
    artifactStats.released++;
  }
}

// Before the run, not in a tool's prepare: a served result never prepares, and re-reads
// its rows' words through whatever table is in memory.
export async function restoreSpacingTable(scope) {
  if (makePrepareCache(scope).peek(SPACING_TABLE_KEY)) return;
  const saved = await loadArtifact(SPACING_TABLE_KEY);
  if (!saved || !ownedCorpusFresh || ownedScope !== scope || !ownedMerged) return;
  cacheSpacingTable(makePrepareCache(scope), unpackSpacingTable(saved.data, ownedMerged, saved.elapsed), ownedMerged);
}

export async function spacingTableIsSaved() {
  const corpus = ownedMerged;
  const saved = await readSaved(STAMP_PREFIX, SPACING_TABLE_KEY);
  if (!saved || corpus !== ownedMerged || saved.stamp !== vocabStamp(corpus)) return false;
  spacingSavedFor.add(corpus);
  return true;
}

// What a highlight re-derived at render time may consult: the vocab, and a peek at
// the artifacts, read-only and uncounted so a repaint never skews the cache's telemetry.
export function renderCtx(scope) {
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

// After a rebuild swaps a corpus object, proactively drop entries no longer bound to a
// resident corpus (else they linger on the budget and skew GDS until an identity-miss).
// A merged entry survives a scope detour (ownedMerged is stable); a left single-list
// scope's does not. ownedMerged is already the new build at every setOwnedCorpus site.
export function purgeDiscardedCacheEntries() {
  const gone = e => e.corpus !== ownedMerged && e.corpus !== ownedCorpus;
  pipelineCache.purge(gone);
  artifactCache.purge(gone);
  for (const [toolKey, save] of artifactSaves) if (gone(save)) artifactSaves.delete(toolKey);
}

// An in-place splice that swapped row objects (replaced===true) leaves the corpus OBJECT
// identical, so the identity test can't catch it — purge that corpus's entries directly.
export function purgeCacheForCorpus(corpus) {
  const bound = e => e.corpus === corpus && !e.patch;
  pipelineCache.purge(bound);
  artifactCache.purge(bound);
}

// A `patch` exempts an artifact from the replacing-splice purge, so it must hold no row
// objects or corpus indices — those are what the purge exists to drop. The vocab can
// still stale it, so it hears every norm that entered or left the merge.
export function patchArtifacts(flippedNorms) {
  if (!flippedNorms.length) return;
  for (const e of artifactCache.entries()) e.patch?.(e.value, flippedNorms);
}

export function clearResultCache() {
  pipelineCache.clear();
  artifactCache.clear();
}
