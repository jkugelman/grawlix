'use strict';

import { MERGED_ID } from '../core/constants.js';
import { esc, pluralize } from '../core/util.js';
import { parseWordlist } from '../engine/norm.js';
import { sources$, state, wrapWordlist, getEditsWordlist } from '../data/state.js';
import { Storage } from '../data/storage.js';
import { serializeEntries } from '../engine/serialize.js';
import {
  compileRescoreRules, maybeAutoSeedRescoreRules, getRescoredEntries, rescoreEntry, applyRescoring,
} from '../engine/rescore.js';
import { editsLegend, reconcileEditsRulesAfterImport } from '../data/rescoring.js';
import { invalidateSourceCounts, sourceRescoreChanges, forgetRescoreChanges } from '../data/merge.js';
import { invalidateWordlistCaches } from '../data/invalidate.js';
import { persistMeta, batchUpdate, repaintAfterCacheChange } from '../data/persist.js';
import {
  syncTargets, MirrorSync, EditsSync, isMirrorList, attachMirrorSync, attachEditsSync, detachSync,
} from '../data/disk-sync.js';
import { showConfirm } from '../ui/dialogs/confirm.js';
import { buildWordlistNameHTML } from '../ui/scope-selector.js';
import { setScope, renderAll } from '../ui/rendering.js';
import { SyncDialog } from '../ui/dialogs/sync.js';
import { ManagePanel } from '../ui/manage-panel.js';
import { fetchWordlist, importToWordlist, trySave } from './fetch-import.js';
import { downloadMergedWordlistFromPanel, downloadSourceWordlist, downloadOriginalWordlist } from './downloads.js';
import { scheduleEditsSync } from './my-edits.js';

// ─── Wordlist actions dispatcher ──────────────────────────────────────────────

export function getActionTargetWordlist() {
  return state.selected;
}

export const WordlistActions = (() => {
  const ACTIONS = {
    fetch:     () => fetchWordlist(getActionTargetWordlist()),
    import:    () => importToWordlist(getActionTargetWordlist()),
    clear:     () => clearEdits(),
    rescore:   () => ManagePanel.open(getActionTargetWordlist()),
    download:  () => {
      const target = getActionTargetWordlist();
      if (target === MERGED_ID) return downloadMergedWordlistFromPanel();
      return downloadSourceWordlist(target);
    },
    downloadOriginal: () => downloadOriginalWordlist(getActionTargetWordlist()),
    openSync:      () => SyncDialog.open(getActionTargetWordlist()),
    syncExisting:  () => { const t = getActionTargetWordlist(); return syncThen(isMirrorList(t) ? attachMirrorSync(t, { existing: true })  : attachEditsSync({ existing: true })); },
    syncNew:       () => { const t = getActionTargetWordlist(); return syncThen(isMirrorList(t) ? attachMirrorSync(t, { existing: false }) : attachEditsSync({ existing: false })); },
    stopSync:      () => syncThen(detachSync(getActionTargetWordlist())),
  };

  async function syncThen(promise) {
    try { return await promise; }
    catch (err) { console.error('sync action failed', err); return false; }
  }

  function action(name) {
    const fn = ACTIONS[name];
    return fn ? fn() : undefined;
  }

  return { action };
})();

let _regenInFlight = false, _regenAgain = false;
// My Edits is excluded — its file is always written as-is, never output-format-
// stripped; including it here would silently destroy the user's rich entries.
export async function regenerateFillOutputs() {
  // A format change landing mid-rewrite re-runs once at the end; without it the
  // files would sit stale at the pre-change format until the next edit.
  if (_regenInFlight) { _regenAgain = true; return; }
  _regenInFlight = true;
  try {
    do {
      _regenAgain = false;
      for (const wl of state.sources) {
        if (wl.type !== 'edits' && syncTargets.has(wl.dbKey)) await MirrorSync._flush(wl.dbKey);
      }
      if (syncTargets.has(MERGED_ID)) await MirrorSync._flush(MERGED_ID);
    } while (_regenAgain);
  } finally { _regenInFlight = false; }
}

// Gated to user-owned, non-fetched lists: a fetch URL would re-pull the
// original-scale data and clobber the bake, and a publisher's defaultRules are a
// live transform, so resetting a baked publisher list to them would re-rescore
// the already-baked scores.
export function canBakeRescoring(wordlist) {
  return !wordlist.publisherId && !wordlist.url && rescoringChangesScores(wordlist);
}

// Reads the committed rules: Manage blocks baking while any draft is unsaved.
// Only My Edits' entries are resident, so other sources ask the worker's last
// build; an unknown answer (pre-selfReady, or rules changed since) closes the gate.
export function rescoringChangesScores(wordlist) {
  if (wordlist.type === 'edits') return wordlist.rawEntries.some(e => rescoreEntry(e, wordlist.rescoreRules) !== e.score);
  return !!sourceRescoreChanges(wordlist);
}

export function bakeMenuOpts(wordlist) {
  if (canBakeRescoring(wordlist)) return {};
  const reason = (wordlist.publisherId || wordlist.url)
    ? 'Only available for My Edits and imported lists'
    : 'No rescoring to apply';
  return { disabled: true, title: reason };
}

// Reset like a fresh import. The dirty = false is load-bearing: reconcile
// early-returns on a dirty list, so without it a prior translation setup would
// survive the bake and silently re-impose the dual scale baking just resolved.
function resetRescoreRulesAfterBake(wordlist, baked) {
  if (wordlist.type === 'edits') {
    wordlist.rescoreRules = editsLegend();
    wordlist.dirty = false;
    reconcileEditsRulesAfterImport(wordlist);
  } else {
    wordlist.rescoreRules = [];
    maybeAutoSeedRescoreRules(wordlist, baked);
  }
}

export async function bakeRescoring(wordlist) {
  if (!canBakeRescoring(wordlist)) return;
  const html = `Permanently rescore ${buildWordlistNameHTML(wordlist)}? This will rewrite every entry's score using the current rules, then reset the rules. The original scores will be lost — use <strong>Download original</strong> first if you want a backup.`;
  if (!await showConfirm('', { confirmText: 'Rescore', html })) return;

  // My Edits is resident; a non-Edits source's rawEntries aren't, so re-read its text
  // from IDB and rescore the transient parse (bake is a rare, deliberate action).
  const source = wordlist.type === 'edits'
    ? getRescoredEntries(wordlist)
    : applyRescoring(parseWordlist(await Storage.readWordlist(wordlist) ?? ''), wordlist.rescoreRules);
  const baked = source.map(e => ({ ...e }));
  if (!await trySave(wordlist, serializeEntries(baked))) return;
  batchUpdate(() => {
    invalidateWordlistCaches(wordlist);
    if (wordlist.type === 'edits') wordlist.rawEntries = baked;   // only My Edits retains entries
    resetRescoreRulesAfterBake(wordlist, baked);
    forgetRescoreChanges(wordlist);
    compileRescoreRules(wordlist);
    persistMeta();
    repaintAfterCacheChange();
  });
  if (wordlist.type === 'edits') EditsSync.scheduleWrite();
  else MirrorSync.schedule(wordlist);
}

export async function clearEdits() {
  const edits = getEditsWordlist();
  if (!edits.rawEntries.length) return;
  if (!await showConfirm(`Clear all ${pluralize(edits.rawEntries.length, 'entry', 'entries')} from "${esc(edits.name)}"?`, { confirmText: 'Clear' })) return;
  if (!await trySave(edits, serializeEntries([]))) return;
  batchUpdate(() => {
    edits.rawEntries = [];
    invalidateWordlistCaches(edits);
    repaintAfterCacheChange();
  });
  scheduleEditsSync();
}

export async function deleteWordlist(wordlist, event) {
  if (event) event.stopPropagation();
  if (!wordlist) return false;
  if (!await showConfirm('', { confirmText: 'Delete', html: `Delete ${buildWordlistNameHTML(wordlist)}?` })) return false;
  // Invalidate first so any reactive subscribers re-rendering on the
  // `state.sources` change below don't read a stale merged cache.
  invalidateWordlistCaches(wordlist);
  state.sources = state.sources.filter(l => l !== wordlist);
  await detachSync(wordlist);
  await Storage.deleteWordlist(wordlist);
  persistMeta();
  if (state.selected === wordlist) await setScope(MERGED_ID);
  renderAll();
  return true;
}

export function addNewWordlist(wordlistDef) {
  const wordlist = wrapWordlist({ rescoreRules: [], ...wordlistDef, rawEntries: [], lastUpdated: null, _loading: false });
  compileRescoreRules(wordlist);
  state.sources.push(wordlist);
  invalidateSourceCounts();
  persistMeta();
  sources$.bump();              // notify cosmetic effect with fresh caches
  return wordlist;
}
