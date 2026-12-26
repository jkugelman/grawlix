'use strict';

// ─── Test messages ───────────────────────────────────────────────────────────

import { installFixtureTools, releaseFixtureHold } from '../fixture-tools.js';
import { configureExecutorYield, lastPipelineSeedFrom } from '../executor.js';
import { setUnigramCorpus } from '../segmenter.js';
import { DATA_ASSETS } from '../assets.js';
import { testHooks, lastGroupedResult } from './state.js';
import {
  finishedCache, cacheStats, prefixCache, partialCache, artifactCache, setSavingArtifacts,
  ARTIFACT_BUILD_IDS, artifactStats, artifactSaves,
} from './pipeline-cache.js';
import { colsStats, colsWrites, PARSE_BUILD_ID } from './column-cache.js';

export function handleTestMessage(data) {
  switch (data?.type) {
    case '__testHoldPreroll': {
      let release;
      const promise = new Promise(r => { release = r; });
      testHooks.prerollHold = { armed: true, promise, release };
      break;
    }

    case '__testReleasePreroll':
      testHooks.prerollHold?.release();
      testHooks.prerollHold = null;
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
      testHooks.failNextBuild = true;
      break;

    // Test-only: holds the next build open, armed after boot (configTools arms the
    // boot build's).
    case '__testStallNextBuild':
      testHooks.stallBuild = new Promise(r => { testHooks.releaseBuild = r; });
      break;

    case '__testReleaseBuild':
      testHooks.stallBuild = null;
      if (testHooks.releaseBuild) { testHooks.releaseBuild(); testHooks.releaseBuild = null; }
      break;

    // Test-only: shrink the executor's yield interval so a small corpus crosses
    // many yield boundaries and streams `partial`s, which it never would under the
    // shipped ~30ms budget.
    case '__testYieldInterval':
      configureExecutorYield({ intervalMs: data.intervalMs });
      break;

    case '__testStopRunAfterTotal':
      testHooks.stopAfterTotal = data.total;
      break;

    case '__testHoldRunAtTotal':
      testHooks.holdAtTotal = data.total;
      break;

    case '__testReleaseRun':
      testHooks.holdAtTotal = 0;
      testHooks.releaseRun?.();
      testHooks.releaseRun = null;
      break;

    // Test-only: a page-side hasCmuDict() reads main's realm (never loaded), not the
    // worker's, so the eviction suite must ask the worker for the true loaded state.
    case '__testAssetState':
      postMessage({ type: '__testAssetState', requestId: data.requestId, ...Object.fromEntries(DATA_ASSETS.map(a => [a.key, a.has()])) });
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
      cacheStats.cacheHits = cacheStats.cacheMisses = 0;
      break;

    case '__testPrefixCacheConfig':
      prefixCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      cacheStats.prefixHits = cacheStats.prefixMisses = 0;
      break;

    case '__testPartialCacheConfig':
      partialCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      cacheStats.partialHits = cacheStats.partialStashes = 0;
      break;

    case '__testResultCacheState':
      postMessage({ type: '__testResultCacheState', requestId: data.requestId, size: finishedCache.size, bytes: finishedCache.bytes, hits: cacheStats.cacheHits, misses: cacheStats.cacheMisses, keys: finishedCache.keys() });
      break;

    case '__testPrefixCacheState':
      postMessage({ type: '__testPrefixCacheState', requestId: data.requestId, size: prefixCache.size, bytes: prefixCache.bytes, hits: cacheStats.prefixHits, misses: cacheStats.prefixMisses, keys: prefixCache.keys(), seedFrom: lastPipelineSeedFrom() });
      break;

    case '__testPartialCacheState':
      postMessage({ type: '__testPartialCacheState', requestId: data.requestId, size: partialCache.size, bytes: partialCache.bytes, hits: cacheStats.partialHits, stashes: cacheStats.partialStashes, resumedFrom: cacheStats.partialResumeLen, keys: partialCache.keys() });
      break;

    case '__testArtifactCacheConfig':
      artifactCache.configure({ minMs: data.minMs, maxBytes: data.maxBytes, maxEntryBytes: data.maxEntryBytes });
      cacheStats.artifactHits = cacheStats.artifactMisses = 0;
      setSavingArtifacts(!!ARTIFACT_BUILD_IDS && !!data.save);
      break;

    case '__testColsCacheState':
      postMessage({ type: '__testColsCacheState', requestId: data.requestId, ...colsStats, pendingWrites: colsWrites.size, enabled: !!PARSE_BUILD_ID });
      break;

    case '__testArtifactCacheState':
      postMessage({ type: '__testArtifactCacheState', requestId: data.requestId, size: artifactCache.size, bytes: artifactCache.bytes, hits: cacheStats.artifactHits, misses: cacheStats.artifactMisses, keys: artifactCache.keys(), ...artifactStats, pendingSaves: artifactSaves.size, canSave: !!ARTIFACT_BUILD_IDS });
      break;

    // Test-only: the retained grouped/record result's representation + packed byte
    // cost, so the memory-band assertion can prove a tuple result packs (not eager).
    case '__testRetainedResultInfo': {
      const g = lastGroupedResult;
      const packedAtoms = g && g.packed && (g.laneKind === 'record' ? g.join.laneIdx.length : g.join.memberIdx.length);
      postMessage({
        type: '__testRetainedResultInfo',
        requestId: data.requestId,
        packed: !!(g && g.packed),
        laneKind: g ? g.laneKind : null,
        count: g ? (g.packed ? g.join.count : g.join.length) : 0,
        atoms: packedAtoms || 0,
        bytes: g?.join.byteLength ?? 0,
      });
      break;
    }
  }
}
