'use strict';

// ─── Wordlist updates ── see docs/worker-protocol.md ─────────────────────────

import { MERGED_ID } from '../../core/constants.js';
import { hashText } from '../../core/hash.js';
import { parseWordlist } from '../norm.js';
import { sourceAccessor, columnsFromEntries } from '../sources.js';
import { diffWordlistEntries } from '../corpus.js';
import { lastFlatResult, lastGroupedResult, running, supersedeRun, lastTransformResult } from './state.js';
import {
  applyOwnedEdit, rebuildOwnedFromBuilt, ownedScope, supersedeSync, ownedBuilt, ownedMerged,
  ownedCorpus, invalidateRescoredCacheFor, rescoreChangesFrom,
} from './corpus-store.js';
import { deferredCorpusOps } from './runs.js';
import { setPageEditsHash } from './my-edits.js';
import { adoptSwappedColumns } from './column-cache.js';

let diffCounter = 0;
// diffId -> { added, deleted, rescored } (lean, full, sorted) — retained to serve
// `fetchDiffRows`. Unlike lastFlatResult et al., it must NOT be cleared on a run or
// syncConfig: it holds lean copies (names no corpus) and outlives runs; main frees
// each entry by UI reachability (`freeDiff`).
const retainedDiffs = new Map();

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
export function diffForFetch(oldEntries, newEntries) {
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

export function applySourceDiff(source, diff, swap) {
  if (diff.addedCount + diff.deletedCount <= ADD_DELETE_REBUILD_CAP) return applyOwnedEdit(source, diff.affectedNorms, swap);
  swap();
  if (running) supersedeRun();   // as applyOwnedEdit: the run is reading the old corpus
  return { ...rebuildOwnedFromBuilt(ownedScope), replaced: true, rebuilt: true };
}

export function handleApplyFetched(data) {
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
  supersedeSync();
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
    if (source.type === 'edits') {
      source.rawEntries = newEntries;
      source.textHash = hashText(text);
      setPageEditsHash(source.textHash);
    } else {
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
  const ack = applySourceDiff(source, diff, swap);

  const { stale, repatch } = refreshFork(background && scopeAffected && ack.replaced, preSplice);

  // Mint a diffId only for a viewable change: main frees it via its toast/dialog, so
  // a diffId with no such owner (a no-op re-import → "up to date" alert) would never
  // be freed — a permanent Map entry. No change ⇒ null, nothing retained.
  let diffId = null;
  if (diff.addedCount || diff.deletedCount || diff.rescoredCount) {
    diffId = ++diffCounter;
    retainedDiffs.set(diffId, { added: diff.added, deleted: diff.deleted, rescored: diff.rescored });
  }

  postMessage({
    type: 'fetchApplied', requestId, applied: true, mode: ack.rebuilt ? 'rebuild' : 'splice', stale, repatch,
    axis: ack.axis, counts: ack.counts, rescoreChanges: rescoreChangesFrom(ownedBuilt),
    wasEmpty: false, oldCount: oldEntries.length, newCount: newEntries.length, diffId,
    added: diff.added.slice(0, DIFF_SHIP_CAP),
    deleted: diff.deleted.slice(0, DIFF_SHIP_CAP),
    rescored: diff.rescored.slice(0, DIFF_SHIP_CAP),
    addedCount: diff.addedCount, deletedCount: diff.deletedCount, rescoredCount: diff.rescoredCount,
  });
}

// A missing diffId (freed, or lost on respawn) drops with no reply rather than
// erroring — like retainedResult, main falls back to its inline window.
export function handleFetchDiffRows({ requestId, diffId, section, start, end }) {
  const d = retainedDiffs.get(diffId);
  if (!d) return;
  const arr = d[section];
  if (!arr) return;
  const lo = Math.max(0, start | 0);
  const hi = Math.min(arr.length, end | 0);
  postMessage({ type: 'diffRows', requestId, diffId, section, start: lo, rows: arr.slice(lo, hi) });
}

export function freeDiff({ diffId }) {
  retainedDiffs.delete(diffId);
}
