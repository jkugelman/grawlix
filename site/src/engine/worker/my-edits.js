'use strict';

// ─── My Edits ── see docs/worker-protocol.md ─────────────────────────────────

import { DB_NAME } from '../../core/constants.js';
import { idbUpdate } from '../../core/idb.js';
import { hashText } from '../../core/hash.js';
import { parseWordlist } from '../norm.js';
import { serializeEntries } from '../serialize.js';
import { threeWayMergeEdits, sameEditsEntries } from '../edits-merge.js';
import { applyEditsWriteSet, planEntryWrite } from '../edit-plan.js';
import {
  ownedBuilt, mergeMode, supersedeSync, editsWordlist, ensureOwnedCorpus, applyOwnedEdit,
  selfConfig, invalidateRescoredCacheFor,
} from './corpus-store.js';
import { diffForFetch, applySourceDiff } from './updates.js';

// ─── Entry-edit plan ── see docs/worker-protocol.md ──────────────────────────
// Guard on ownedBuilt ALONE, not ownedCorpusFresh: planEntryWrite reads only the
// per-source rescore indexes (sourceAccessor/computeMergedBucket over ownedBuilt),
// never ownedMerged/ownedCorpus, and releasePriorCorpus spares ownedBuilt across a
// syncConfig gap — so a null plan means only the genuine pre-first-sync window.
export function handlePlanEdits({ requestId, mode, edits, trashScore }) {
  const plans = ownedBuilt && edits.map(({ clicked, typed }) =>
    planEntryWrite({ mode, clicked, typed, sources: ownedBuilt, trashScore, mergeMode: mergeMode() }));
  postMessage({ type: 'editPlans', requestId, plans });
}

export function handleEditEntry({ requestId, editId, writes }) {
  // An in-flight syncConfig build read My Edits before this edit, so it must not commit.
  supersedeSync();
  unsavedWrites.push({ editId, writes });
  const edits = editsWordlist();
  if (edits) {
    ensureOwnedCorpus();
    const affected = [...new Set([...(writes.deletes || []), ...(writes.upserts || [])].map(w => w.norm))];
    const ack = applyOwnedEdit(edits, affected, () => applyEditsWriteSet(edits.rawEntries, writes));
    postMessage({ type: 'editAck', requestId, editId, ...ack });
  } else {
    // Reply even with no corpus to splice, else the request waits out its timeout. The
    // write is still saved, and the build in progress picks it up.
    postMessage({ type: 'editAck', requestId, editId, axis: null, counts: null });
  }
  handleSaveEdits();
}

// ─── My Edits store ── see docs/worker-protocol.md § *The My Edits store* ─

// Applied in memory but not yet committed. A failed save leaves them here, and every
// read of the stored text gets them re-applied.
let unsavedWrites = [];   // { editId, writes }

// The stored text the page's copy of My Edits matches, by hash. A build that reads any
// other text sends the page the entries.
let pageEditsHash;
export function setPageEditsHash(hash) { pageEditsHash = hash; }
const PAGE_BEHIND = 'behind';

// Missing on old Safari, where a tab catches up when it is next shown or saves.
let tabs = null;
export function openTabsChannel() {
  if (typeof BroadcastChannel === 'undefined') return;
  tabs = new BroadcastChannel(DB_NAME);
  tabs.onmessage = ({ data }) => { if (data.editsKey === editsKey()) pullEdits(); };
}

function editsKey() {
  return selfConfig?.sources.find(s => s.type === 'edits')?.sourceId ?? null;
}

export function withUnsavedWrites(entries) {
  for (const { writes } of unsavedWrites) applyEditsWriteSet(entries, writes);
  return entries;
}

export const hashStored = text => (text === null ? null : hashText(text));

export function handleSaveEdits() {
  saveEdits().catch(err => {
    console.error('saving My Edits failed', err);
    postMessage({ type: 'editsSaveFailed' });
  });
}

export function pullEdits() {
  saveEdits().catch(err => console.error('reading My Edits failed', err));
}

let storeQueue = Promise.resolve();
function saveEdits(merge) {
  const turn = storeQueue.then(() => commitEdits(merge));
  storeQueue = turn.catch(() => {});
  return turn;
}

// One transaction, or a second tab's save lands between the read and the write and is
// lost. `merge` must return the same array for "no change".
async function commitEdits(merge = entries => entries) {
  const key = editsKey();
  if (!key) throw new Error('no My Edits list yet');
  let outcome;
  await idbUpdate('data_' + key, stored => {
    const edits = editsWordlist();
    const current = !!edits && (stored === null || hashText(stored) === edits.textHash);
    const base = current ? edits.rawEntries : withUnsavedWrites(parseWordlist(stored ?? ''));
    const entries = merge(base);
    const wrote = unsavedWrites.length > 0 || entries !== base;
    // Untouched text stays as it is: an imported file keeps its own formatting.
    const text = wrote ? serializeEntries(entries) : stored;
    outcome = { wrote, text, savedCount: unsavedWrites.length, foreign: entries === edits?.rawEntries ? null : entries };
    return wrote ? text : undefined;
  });

  // A build that read the old text while this was committing must not win.
  supersedeSync();
  const editIds = unsavedWrites.splice(0, outcome.savedCount).map(w => w.editId);
  if (editIds.length) postMessage({ type: 'editsSaved', editIds });
  if (outcome.wrote) tabs?.postMessage({ editsKey: key });

  const edits = editsWordlist();
  if (!edits) { pageEditsHash = PAGE_BEHIND; return; }
  if (outcome.foreign) adoptEdits(edits, withUnsavedWrites(outcome.foreign));
  edits.textHash = pageEditsHash = hashStored(outcome.text);
}

function adoptEdits(edits, entries) {
  if (sameEditsEntries(entries, edits.rawEntries)) return;
  ensureOwnedCorpus();
  const diff = diffForFetch(edits.rawEntries, entries);
  const ack = applySourceDiff(edits, diff, () => {
    edits.rawEntries = entries;
    invalidateRescoredCacheFor(edits);
  });
  postEditsChanged(edits, ack);
}

function postEditsChanged(edits, { replaced, axis, counts }) {
  postMessage({ type: 'editsChanged', sourceId: edits.dbKey, rawEntries: edits.rawEntries, replaced, axis, counts });
}

export function reconcilePageEdits(edits) {
  if (pageEditsHash !== undefined && pageEditsHash !== edits.textHash) postEditsChanged(edits, { replaced: true, axis: null, counts: null });
  pageEditsHash = edits.textHash;
}

// The page stored a whole new list (an import, a clear), so writes that were waiting to
// go on the old one are void.
export function handleEditsReplaced() {
  unsavedWrites = [];
  tabs?.postMessage({ editsKey: editsKey() });
}

// ─── My Edits disk merge ── see docs/worker-protocol.md ──────────────────────

// Applies nothing while a conflict lacks a choice; the page asks, re-reads the file, and
// sends every choice so far. A choice is keyed to the exact pair of values the user saw,
// so an entry that changed again behind the dialog comes back as a new conflict.
export async function handleMergeDisk({ requestId, fileText, baseline, choices }) {
  let undecided = [], mergedText = null;
  try {
    const fileEntries = parseWordlist(fileText), baseEntries = parseWordlist(baseline);
    await saveEdits(current => {
      const { resolved, conflicts } = threeWayMergeEdits(baseEntries, fileEntries, current);
      undecided = conflicts.filter(c => !(c.id in choices));
      if (undecided.length) return current;
      for (const c of conflicts) {
        if (choices[c.id] !== 'file') continue;
        if (c.file) resolved.set(c.key, c.file); else resolved.delete(c.key);
      }
      const merged = [...resolved.values()];
      const result = sameEditsEntries(merged, current) ? current : merged;
      mergedText = serializeEntries(result);
      return result;
    });
  } catch (err) {
    console.error('merging the synced file failed', err);
    postMessage({ type: 'mergeResult', requestId, failed: true });
    return;
  }
  postMessage({ type: 'mergeResult', requestId, mergedText, conflicts: undecided });
}
