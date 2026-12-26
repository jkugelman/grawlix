'use strict';

// ─── Data files and prepared tables ──────────────────────────────────────────

import { MERGED_ID } from '../../core/constants.js';
import { idbGet, idbPut, idbDel, idbHasKey } from '../../core/idb.js';
import { TOOLS, toolAssets } from '../tools.js';
import { runDetachedBuild } from '../executor.js';
import { buildSpacingTable, loadSpacingCorpus, SPACING_PASS } from '../space-out.js';
import { DATA_ASSETS, getDataAsset } from '../assets.js';
import { running, pending } from './state.js';
import { prerolling, schedulePreroll } from './dice.js';
import {
  releaseSavedArtifacts, spacingSavedFor, makePrepareCache, spacingTableIsSaved,
  restoreSpacingTable,
} from './pipeline-cache.js';
import { ownedCorpusFresh, ownedCorpus, ownedMerged, ownedConfigVersion, ownedScope } from './corpus-store.js';

export async function handleCheckAssets() {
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
      await idbDel(asset.dataIdbKey);
      await idbDel(asset.sizeIdbKey);
      // Refetch now only when it was in active use; otherwise leave it cleared so
      // the next on-demand load fetches it, rather than forcing an unused download.
      if (wasLoaded) await asset.load();
    } catch { /* offline — leave the cached asset in place */ }
  }
}

let lastNeededAssetsSig = null;
let lastNeededAssets = new Set();

// ─── Idle warm-up ────────────────────────────────────────────────────────────
// Builds the active scope's spacing table while idle. Any run, corpus change, or edit
// aborts it, and the run waits for the abort to cache its partial table (drainRuns).

export const WARM_IDLE_MS = 1000;
let warmTimer = null;
export let warmActive = false;
export let warming = null;   // the build itself; a run never waits on the corpus load before it
// Weak: a strong ref would pin a released corpus through the rebuild that replaces it.
const warmTried = new WeakMap();   // corpus → ownedConfigVersion
// Set while the unigram corpus is resident only because a warm-up loaded it. The ~100 MB+
// would otherwise stay until some later run's reap, which acts only when its needed set changes.
let unigramsWarmOnly = false;

export function scheduleWarm() {
  if (warmTimer) return;
  warmTimer = setTimeout(() => {
    warmTimer = null;
    if (running || pending || warmActive || prerolling) return;
    releaseSavedArtifacts();
    warmActive = true;
    warmSpacingTable().finally(() => { warmActive = false; releaseWarmUnigrams(); schedulePreroll(); });
  }, WARM_IDLE_MS);
}

// Once per corpus: a table the pool evicted waits for a run, or warm-ups and eviction churn.
function warmNeeded() {
  if (!ownedCorpusFresh || !ownedCorpus || !ownedMerged) return false;
  if (warmTried.get(ownedCorpus) === ownedConfigVersion) return false;
  if (ownedScope === MERGED_ID && spacingSavedFor.has(ownedMerged)) return false;
  return !SPACING_PASS.built(makePrepareCache(ownedScope));
}

function markWarmTried() {
  if (ownedCorpus) warmTried.set(ownedCorpus, ownedConfigVersion);
}

async function warmSpacingTable() {
  if (!warmNeeded()) return;
  const unigrams = getDataAsset('unigrams');
  try {
    if (ownedScope === MERGED_ID && await spacingTableIsSaved()) return;
    // A visitor who never used a word-reading tool would otherwise download the corpus for nothing.
    if (!(await idbHasKey(unigrams.dataIdbKey))) { markWarmTried(); return; }
    if (!unigrams.has()) {
      unigramsWarmOnly = true;
      await loadSpacingCorpus();
    }
    await restoreSpacingTable(ownedScope);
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

export function releaseWarmUnigrams() {
  if (!unigramsWarmOnly || running || pending || warmActive) return;
  unigramsWarmOnly = false;
  if (!lastNeededAssets.has('unigrams')) getDataAsset('unigrams').invalidate();
}

export function neededAssets(serialized) {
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
export function reapUnusedAssets(serialized) {
  const needed = neededAssets(serialized);
  const sig = [...needed].sort().join('\0');
  if (sig === lastNeededAssetsSig) return;
  lastNeededAssetsSig = sig;
  lastNeededAssets = needed;
  for (const asset of DATA_ASSETS) {
    if (asset.has() && !needed.has(asset.key)) asset.invalidate();
  }
}
