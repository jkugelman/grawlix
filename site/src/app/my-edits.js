'use strict';

// ─── My Edits ──────────────────────────────────────────────────────────────────

import { esc, pluralize } from '../core/util.js';
import { toNorm, displayOf } from '../engine/norm.js';
import { applyEditsWriteSet, entriesAtNorms } from '../engine/edit-plan.js';
import { sameEditsEntries } from '../engine/edits-merge.js';
import { getEditsWordlist } from '../data/state.js';
import { getTrashScore } from '../data/serialize.js';
import { invalidateRescoredCache } from '../data/rescoring.js';
import { invalidateWordlistCaches } from '../data/invalidate.js';
import { MirrorSync, EditsSync } from '../data/disk-sync.js';
import { showToast, showUndoToast, showProgressToast } from '../ui/toasts.js';
import { EntryPanel } from '../ui/entry-panel.js';
import { WordlistSelector, buildWordlistNameHTML } from '../ui/scope-selector.js';
import { getEntriesScroller, refreshMergedScroller, reprojectMergedScroller, repaintAfterConfigChange } from '../ui/rendering.js';
import {
  adoptConfigSummary, sendEditEntry, fetchWorkerEditPlans, askOnceCommitted, beginPendingEdit,
  endPendingEdit,
} from '../ui/pipeline-worker.js';

// The per-entry edit paths stop here: the worker owns the IDB write and its editAck
// keeps ownedCorpus fresh, so main must do NEITHER — a resync here would read IDB
// before the worker's write lands (a read-before-write race).
export function scheduleEditsSync() {
  EditsSync.scheduleWrite();
  MirrorSync.scheduleMerged();
}

export function adoptStoredEdits({ sourceId, rawEntries, replaced, axis, counts }) {
  const edits = getEditsWordlist();
  if (edits?.dbKey !== sourceId) return;
  if (counts) applyConfigAck({ axis, counts });
  if (sameEditsEntries(rawEntries, edits.rawEntries)) return;
  edits.rawEntries = rawEntries;
  edits.populated = true;
  invalidateWordlistCaches(edits);
  scheduleEditsSync();
  repaintAfterConfigChange();
  if (replaced) refreshMergedScroller();
  else reprojectMergedScroller(true);
}

// An in-place worker command's stand-in for a resync: the command (editEntry,
// or applyFetched) already recomputed the axis + config counts, so
// main adopts the shipped values instead of rebuilding.
export function applyConfigAck(ack) {
  if (!ack) return;
  adoptConfigSummary(ack);
  refreshDerivedDisplays();
}

// ─── Saving, rescoring and deleting entries ────────────────────────────────────

export function attachExternalEditHandlers(s, refreshFn) {
  s._onSave = (mode, baseline, newValues) =>
    saveEntry(mode, mode === 'create' ? null : baseline, newValues, refreshFn);
  s._onBatchRescore = (targets, score) => batchRescore(targets, score, refreshFn);
  s._onBatchDelete = (targets) => batchDelete(targets, refreshFn);
}

export function saveEdit(orig, newValues) {
  return saveEntry('edit', orig, newValues);
}

function planForSave(mode, edits) {
  return askOnceCommitted(() => fetchWorkerEditPlans({ mode, edits, trashScore: getTrashScore() }));
}

// A set-preserving edit (replaced === false) keeps the retained join valid — the corpus
// was spliced in place — so a reproject re-derives the view with the new scores (or,
// for a respelling the worker proved leaves a Search-only result's matches unchanged,
// the new spellings), no re-join. A structural edit (replaced) shifts the join → re-run.
// Riding the ack (not pre-edit state) reprojects even a run that settled in the FIFO gap.
function refreshAfterEdit(refreshFn, ackPromise) {
  if (!refreshFn) return;
  return ackPromise.then(ack => {
    if (ack?.replaced === false) return reprojectMergedScroller(true);
    refreshFn();
  });
}

// A batch's message waits until the table shows the change, seconds later for a big one.
// `refresh` can return a promise for that, but not one for a re-run, which may be slow
// and shows its own progress.
async function commitEdits(edits, writes, { refresh, message, onUndo, batch = false }) {
  const apply = writeSet => {
    let inverse;
    applyEditsChange(edits, () => { inverse = applyEditsWriteSet(edits.rawEntries, writeSet); });
    const ack = sendEditEntry(writeSet).then(a => { applyConfigAck(a); return a; });
    scheduleEditsSync();
    const shown = Promise.all([ack, refresh(ack)]);
    return { inverse, shown };
  };
  const { inverse: { deletes, upserts }, shown } = apply(writes);
  if (!message) return;
  if (batch) await shown;
  showUndoToast(message, () => {
    const clearProgress = batch ? showProgressToast('Undoing…') : null;
    const undo = apply({ deletes, upserts, primary: writes.primary });
    onUndo?.();
    undo.shown.finally(clearProgress);
  });
}

export async function saveEntry(mode, clicked, { raw, score, comment }, refreshFn) {
  const edits = getEditsWordlist();
  if ((mode === 'edit' || mode === 'rescore') && clicked && noEditChange(clicked, raw, score, comment)) { refreshFn?.(); return; }

  // Hold the barrier from here — a walk/related-click opens the next panel while this
  // save is still awaiting its plan, and that panel's corpus reads must land behind
  // our editEntry (see pipeline-worker.js § Pending-edit barrier).
  beginPendingEdit();
  try {
    // Adopt deliberately writes values equal to the winner, so it must stay out of
    // the no-op guard above; it plans through the edit branch.
    const planMode = mode === 'adopt' || mode === 'rescore' ? 'edit' : mode;
    const [plan] = await planForSave(planMode, [{ clicked, typed: { raw, score, comment } }]) ?? [];
    if (!plan) { showToast('Couldn’t save that edit. Reload and try again.'); return; }
    if (plan.blockedReason || (!plan.deletes.length && !plan.upserts.length)) { refreshFn?.(); return; }

    const writes = { deletes: plan.deletes, upserts: plan.upserts, primary: plan.primary };
    const orig = clicked && { norm: clicked.norm, display: clicked.display ?? null };
    const follow = (from, to) => {
      if (!orig) return;
      getEntriesScroller()?.renameInSelection(from, to);
      EntryPanel.renameActive(from, to);
    };
    commitEdits(edits, writes, {
      refresh: ack => refreshAfterEdit(refreshFn, ack),
      message: mode === 'rescore' ? `Rescored ${esc(raw)} to ${score}` : undoToastMessage(mode, plan, clicked),
      onUndo: () => follow(plan.primary, orig),
    });
    follow(orig, plan.primary);
  } finally {
    endPendingEdit();
  }
}

function noEditChange(clicked, raw, score, comment) {
  return clicked.norm === toNorm(raw)
    && (clicked.display ?? clicked.norm) === raw
    && clicked.score === score
    && (clicked.comment ?? '') === comment;
}

function undoToastMessage(mode, plan, clicked) {
  if (mode === 'edit' && plan.deletes.length) return `Renamed ${esc(clicked.display ?? clicked.norm)} → ${esc(displayOf(plan.primary))}`;
  if (mode === 'create' && plan.notes.length) return `Added ${esc(displayOf(plan.primary))}`;
  if (mode === 'adopt') return plan.deletes.length
    ? `Updated ${esc(displayOf(plan.primary))} in My Edits`
    : `Added ${esc(displayOf(plan.primary))} to My Edits`;
  return null;
}

// Plain concatenation is safe only because a pure rescore renames nothing, so it adds
// no keep-copy/downscore siblings and distinct atoms never collide on (norm, display).
// `primary` is null (no single batch focus); the worker ignores it — see editEntry.
function mergeWriteSets(plans) {
  const deletes = [], upserts = [];
  for (const p of plans) { deletes.push(...p.deletes); upserts.push(...p.upserts); }
  return { deletes, upserts, primary: null };
}

async function batchRescore(targets, score, refreshFn) {
  const edits = getEditsWordlist();
  if (!edits || !targets.length) { refreshFn?.(); return; }
  beginPendingEdit();
  try {
    const replies = await planForSave('edit', targets.map(t =>
      ({ clicked: t.clicked, typed: { raw: t.raw, score, comment: t.comment } })));
    if (!replies) { showToast('Couldn’t save those edits. Reload and try again.'); return; }
    const plans = replies.filter(p => !p.blockedReason && (p.deletes.length || p.upserts.length));
    if (!plans.length) { refreshFn?.(); return; }

    const first = esc(displayOf(plans[0].primary));
    // Not awaited here: the barrier must lift once the edit is sent, not once it shows.
    return commitEdits(edits, mergeWriteSets(plans), {
      batch: true,
      refresh: ack => refreshAfterEdit(refreshFn, ack),
      message: plans.length === 1
        ? `Rescored ${first} to ${score}`
        : `Rescored ${first} and ${pluralize(plans.length - 1, 'other')} to ${score}`,
    });
  } finally {
    endPendingEdit();
  }
}

// Refreshes directly, not via refreshAfterEdit: a delete is always structural, and
// refreshAfterEdit's reproject branch would leave the deleted rows on screen.
async function batchDelete(targets, refreshFn, label = null) {
  const edits = getEditsWordlist();
  if (!edits || !targets.length) { refreshFn?.(); return; }
  const mine = entriesAtNorms(edits.rawEntries, targets.map(t => t.norm));
  const deletes = targets
    .filter(t => mine.get(t.norm).some(e => displayOf(e) === t.display))
    .map(t => ({ norm: t.norm, display: t.display }));
  if (!deletes.length) { refreshFn?.(); return; }

  return commitEdits(edits, { deletes, upserts: [], primary: null }, {
    batch: true,
    refresh: () => { refreshFn?.(); },
    message: `Deleted ${label ?? pluralize(deletes.length, 'entry', 'entries')} from ${buildWordlistNameHTML(edits)}`,
  });
}

export function deleteFromEdits({ norm, display }, refreshFn) {
  const refresh = refreshFn ?? (() => {
    getEntriesScroller()._renderResult();
  });
  return batchDelete([{ norm, display }], refresh, esc(display));
}

// ─── Applying an edit ──────────────────────────────────────────────────────────

// Main keeps only My Edits rawEntries; the merged-corpus splice is the worker's,
// via the sendEditEntry command the caller fires alongside.
export function applyEditsChange(edits, mutate) {
  mutate();
  invalidateRescoredCache(edits);
  refreshDerivedDisplays();
}

// The detail panel's stats bar is deliberately not repainted here — every
// caller also runs a scroller filter pass, and its onFilterChange callback
// repaints the bar.
export function refreshDerivedDisplays() {
  WordlistSelector.refreshMeta();
  getEntriesScroller()?._render?.();
}
