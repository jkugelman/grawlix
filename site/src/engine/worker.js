// ─── Pipeline worker host ── see docs/worker-protocol.md ─────────────────────

import { configureRatingFilter } from './rating-filter.js';
import { configureThemeSort } from './theme-sort.js';
import { configureUmiaq, configureWeave } from './tools.js';
import { configureExecutorYield } from './executor.js';
import { configureSpaceOutBigrams } from './segmenter.js';
import { getDataAsset } from './assets.js';
import { configureAssetIO } from './data-asset.js';
import { configureCommonWords, configureSpellings } from './morphology.js';
import { COMMON_WORDS, LEMMA_BASES } from './common-words-data.js';
import { SPELLINGS } from './spellings-data.js';
import { SPACE_OUT_BIGRAMS } from './space-out-bigrams-data.js';
import { cacheIO, supersedeRun, setPending, running, pending, testHooks } from './worker/state.js';
import {
  openTabsChannel, handlePlanEdits, handleEditEntry, handleSaveEdits, pullEdits,
  handleEditsReplaced, handleMergeDisk,
} from './worker/my-edits.js';
import { stopPreroll, adoptPrerollProbe, handlePreroll, handleFetchRandomEntry } from './worker/dice.js';
import { drainRuns } from './worker/runs.js';
import { setViewport, handleFetchRows, handleFetchGroupChains, handleFetchAllRows } from './worker/rows.js';
import { handleReproject } from './worker/results.js';
import { handleSetScope, handleSyncConfig, dumpCorpus, handleQueryEntry, handleSerializeFor } from './worker/corpus-store.js';
import { handleCheckAssets, scheduleWarm } from './worker/assets.js';
import { handleFetchDiffRows, freeDiff, handleApplyFetched } from './worker/updates.js';
import {
  handleFetchEditSeeds, handleFetchFamily, handleFetchWinners, handleFetchSpaceOut,
  handleFetchPhoneQuery, handleFetchWordCase, handleFetchProvenance, handleRuleCounts,
} from './worker/lookups.js';
import { handleFind, handleLocate } from './worker/find-rows.js';
import { handleTestMessage } from './worker/test-messages.js';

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

// The shipped files' URLs are resolved here, not in data-asset.js: main.js bundles that
// module too, at src/, where the same relative path lands outside the site. A lab page's
// worker (lab/<name>/worker.js) sits at this module's depth, so the path holds there too.
configureAssetIO({
  ...cacheIO,
  shippedUrl: file => new URL(`../../data/${file}`, import.meta.url).href,
});

openTabsChannel();

// ─── Message dispatch ────────────────────────────────────────────────────────

onmessage = ({ data }) => {
  switch (data?.type) {
    case 'ping':
      postMessage({ type: 'pong', requestId: data.requestId });
      break;

    case 'run':
      supersedeRun(data.runId);
      stopPreroll();
      if (adoptPrerollProbe(data)) break;
      setPending(data);
      drainRuns();
      break;

    case 'preroll':
      handlePreroll(data);
      break;

    case 'prerollStop':
      stopPreroll();
      break;

    case 'cancel':
      supersedeRun();
      setPending(null);
      break;

    case 'viewport':
      setViewport(data);
      break;

    case 'ratingFilter':
      configureRatingFilter(data);
      break;

    case 'themeSort':
      configureThemeSort(data);
      break;

    case 'reproject':
      handleReproject(data);
      break;

    case 'repatch':
      // Idle only: a live or queued run already recomputes everything, so the repatch is
      // moot — drop it (main's pending reproject self-heals on its next view op). Queuing
      // it would let it clobber, or run against, that run's shared pipeline state.
      if (!running && !pending) { setPending(data); drainRuns(); }
      break;

    case 'setScope':
      handleSetScope(data);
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
      if (data.stallBuild) testHooks.stallBuild = new Promise(r => { testHooks.releaseBuild = r; });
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

    case 'fetchAllRows':
      handleFetchAllRows(data);
      break;

    case 'fetchEditSeeds':
      handleFetchEditSeeds(data);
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

    case 'planEdits':
      handlePlanEdits(data);
      break;

    case 'editEntry':
      handleEditEntry(data);
      break;

    case 'saveEdits':
      handleSaveEdits();
      break;

    case 'pullEdits':
      pullEdits();
      break;

    case 'editsReplaced':
      handleEditsReplaced();
      break;

    case 'mergeDisk':
      handleMergeDisk(data);
      break;

    case 'applyFetched':
      handleApplyFetched(data);
      break;

    case 'syncConfig':
      handleSyncConfig(data);
      break;

    case 'dumpCorpus':
      dumpCorpus(data);
      break;

    case 'queryEntry':
      handleQueryEntry(data);
      break;

    case 'serializeFor':
      handleSerializeFor(data);
      break;

    default:
      handleTestMessage(data);
  }
  scheduleWarm();
};
