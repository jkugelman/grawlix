'use strict';

import {
  MERGED_ID, EDITS_ICON, WORDLIST_PUBLISHERS, DEFAULT_SCORING,
} from '../core/constants.js';
import { esc, pluralize, revalidatesOnGet } from '../core/util.js';
import { putFetchHandle, dropFetchHandle, bumpFetchStatus } from '../data/fetch-status.js';
import { hasShortcutMod } from '../core/platform.js';
import {
  toNorm, displayOf, parseWordlist,
} from '../engine/norm.js';
import { applyEditsWriteSet } from '../engine/edit-plan.js';
import { sameEditsEntries } from '../engine/edits-merge.js';
import { parseRanges } from '../engine/range.js';
import { isLiteralQuery } from '../engine/search.js';
import { TOOLS } from '../engine/tools.js';
import { isReplacing } from '../engine/tools/shared.js';
import { pendingNewTools, markToolsRevealed } from '../data/new-tools.js';
import { NewToolsReveal } from '../ui/new-tools-reveal.js';
import {
  sources$, state, wrapWordlist, newDbKey, getEditsWordlist, setResultsStale,
} from '../data/state.js';
import {
  lsLoad, lsSave, Storage, requestPersistentStorage, resetAllDataAndReload,
} from '../data/storage.js';
import { idbGet, idbGetAllKeys, openDB } from '../core/idb.js';
import {
  SCHEMA_VERSION, canMigrate, migrateLocalStorage, migrateIdbRecords, remapStoredUrls,
} from '../data/migrations.js';
import {
  serializeEntries, formatEntryText, AS_IS_FORMAT,
} from '../engine/serialize.js';
import {
  getOutputFormat, getTrashScore, defaultScoreRange, DEFAULT_TRASH_SCORE,
} from '../data/serialize.js';
import {
  compileRescoreRules, maybeAutoSeedRescoreRules, getRescoredEntries, rescoreEntry, applyRescoring,
} from '../engine/rescore.js';
import {
  editsLegend, reconcileEditsRulesAfterImport, invalidateRescoredCache,
} from '../data/rescoring.js';
import {
  mergedEntryCount, invalidateSourceCounts,   setShippedConfigCounts, setShippedRescoreChanges, sourceTotal, sourceRescoreChanges, forgetRescoreChanges,
} from '../data/merge.js';
import { setShippedAllSourcesAxis } from '../data/derived.js';
import { mergeKey } from '../engine/corpus.js';
import { invalidateWordlistCaches } from '../data/invalidate.js';
import {
  persistMeta, persistScoring, batchUpdate, repaintAfterCacheChange,
} from '../data/persist.js';
import {
  syncTargets, MirrorSync, EditsSync,
  isMirrorList, attachMirrorSync, attachEditsSync, detachSync,
  rescoredFilename, sanitizeFilenameStem, partitionSyncPermissions, activateSyncTarget,
  loadSyncTargets,
} from '../data/disk-sync.js';
import { propagateDefaults } from '../model/scoring.js';
import { showToast, showActionToast, showUndoToast } from '../ui/toasts.js';
import { positionMenu, onViewportMove, afterTransition, closeMenus, buildMenuCaretHTML } from '../ui/components.js';
import { showConfirm, showAlert, showMergeConflict } from '../ui/dialogs/confirm.js';
import { openUpdateSummaryDialog } from '../ui/dialogs/update-summary.js';
import { SettingsDialog, cycleDarkMode } from '../ui/dialogs/settings.js';
import { HelpDialog } from '../ui/dialogs/help.js';
import { AppView } from '../ui/app-view.js';
import { isMultiLaneTier, activeToolColumn } from '../engine/sort.js';
import {
  activeGroupColumns, EntryPanel, handleScoreDigitShortcut,
} from '../ui/entries-table.js';
import { ToolStack } from '../ui/tool-stack.js';
import { ToolIndex } from '../ui/tool-index.js';
import { WordlistSelector, buildWordlistNameHTML } from '../ui/scope-selector.js';
import {
  getEntriesScroller, setScope, renderAll, renderSources, renderMergedDetail,
  refreshMergedScroller, reprojectMergedScroller, repatchMergedScroller, repaintAfterConfigChange, firstPaint,
} from '../ui/rendering.js';
import {
  syncWorkerConfig, resyncWorkerConfig,
  sendEditEntry, sendEditsReplaced, sendApplyFetched, fetchWorkerSerialize,
  fetchWorkerEditPlan, whenWorkerCommitted, beginPendingEdit, endPendingEdit,
  checkWorkerAssets, sendFreeDiff,
} from '../ui/pipeline-worker.js';
import { SyncDialog } from '../ui/dialogs/sync.js';
import { ManagePanel } from '../ui/manage-panel.js';
import { ImportGuideDialog } from '../ui/dialogs/import-guide.js';
import { DiscoveryBanner } from '../ui/discovery-banner.js';
import { ReconnectSplash } from '../ui/reconnect-splash.js';
import { Router } from './router.js';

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

export function wordlistFromMeta(m) {
  const wordlist = wrapWordlist({
    ...(m.type     ? { type: m.type }         : {}),
    dbKey:         m.dbKey || newDbKey(),
    icon:            m.icon || null,
    publisherId:     m.publisherId || null,
    name: m.name, url: m.url || null,
    enabled: !!m.enabled,
    populated: false,
    lastUpdated: m.lastUpdated || null,
    fetchedSize: m.fetchedSize || null,
    rescoreRules: m.rescoreRules || [],
    dirty: !!m.dirty,
    originalFilename: m.originalFilename || null,
    rawEntries: [],
    _loading: false,
  });
  compileRescoreRules(wordlist);
  return wordlist;
}

export function parseInto(wordlist, text, m) {
  wordlist.rawEntries = text ? parseWordlist(text) : [];
  // Set populated AFTER rawEntries (and here, not at wrapper-build): consumers
  // read it as "entries loaded," so a populated-but-empty window would race them.
  wordlist.populated = !!(m.populated || text || m.lastUpdated);
}

// ─── Init ─────────────────────────────────────────────────────────────────────

// Resolves when init() fully completes. The test bridge awaits this before
// driving the UI: `_db` (set early in openDB) goes non-null long before
// applyURL/renderAll, so a test gated on it alone races init's tail, which
// resets the tool stack and re-runs the first render over the test's own.
let _signalReady;
export const _ready = new Promise(r => { _signalReady = r; });

// Going on without the stored lists would show My Edits as empty, and the next edit
// would save it that way.
function orStopLoading(promise) {
  return promise.catch(async err => {
    console.error('reading the stored wordlists failed', err);
    await showAlert("Grawlix couldn't read your saved wordlists. Nothing has been changed. Reload to try again.");
    location.reload();
    return new Promise(() => {});
  });
}

export async function init() {
  const storedSchema = Storage.schemaVersion();
  const hasOldData   = Storage.hasData();
  let schemaOk = true;   // false only if a needed migration couldn't run and the user declined reset
  if (hasOldData && storedSchema !== SCHEMA_VERSION) {
    schemaOk = canMigrate(storedSchema) && migrateLocalStorage(storedSchema);
    if (!schemaOk) {
      const reset = await showConfirm(
        `Grawlix's data format has changed since your last visit. The site may not work correctly until reset.`,
        { confirmText: 'Reset', cancelText: 'I\'ll take my chances' }
      );
      if (reset) {
        await orStopLoading(resetAllDataAndReload());
      }
    }
  }

  await orStopLoading(openDB());

  // Stamp only after BOTH phases (settings-blob pre-open, IDB-records here): a
  // stamp between them would let a crash strand half-migrated IDB records on the
  // new version, so neither idempotent phase re-runs to finish them next boot.
  if (schemaOk) {
    if (Number.isFinite(storedSchema) && storedSchema < SCHEMA_VERSION) await orStopLoading(migrateIdbRecords(storedSchema));
    if (storedSchema !== SCHEMA_VERSION) Storage.setSchemaVersion(SCHEMA_VERSION);
  }

  const meta = Storage.readMeta();
  let toParse = [];   // { wordlist, m } per source still owed a read + parse
  if (meta) {
    if (remapStoredUrls(meta)) Storage.writeMeta(meta);
    try {
      state.sources = meta.map(m => {
        const m2 = { ...m, dbKey: m.dbKey || newDbKey() };
        const wordlist = wordlistFromMeta(m2);
        toParse.push({ wordlist, m: m2 });
        return wordlist;
      });
    } catch { state.sources = defaultSources(); toParse = []; }
  } else {
    state.sources = defaultSources();
    persistMeta();
  }

  // Scope must land before the score ranges (the active range is keyed off the
  // restored scope) and before the first render (the selector + panel read
  // state.selected). Scope is localStorage-only, never the URL, so it's
  // independent of Router.applyURL below.
  restoreSelectedScope();
  ensureScoring();
  AppView.restoreScoreRange(restoreScoreRange());

  Router.applyURL();

  ensureEdits();
  propagateDefaults();

  // Post syncConfig before the wordlist text is read: the payload is final (rules
  // from propagateDefaults, scope from restoreSelectedScope) and the worker reads
  // its own text from IDB, so its build runs concurrently with the reads + parse
  // below. selfReady may now land before the first paint's run is registered; both
  // orderings settle via the ownedFreshScope mirror — see docs/worker-protocol.md.
  const workerReady = syncWorkerConfig(state.sources);

  // Commit the splash fade to the compositor before the synchronous parse below
  // blocks the main thread, else the logo reveal stalls mid-fade.
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

  // Only My Edits parses on main (it seeds edits + the legend); the worker reads every
  // other source's text from its own IDB. Derive `populated` from actual IDB presence, not a
  // surviving `lastUpdated`: localStorage (meta) and IndexedDB (text) evict independently, so a
  // list whose data the browser dropped must read as unpopulated, or the re-fetch gate below
  // trusts the stale flag and strands it on "No data" forever with no recovery.
  const dataKeys = new Set(await orStopLoading(idbGetAllKeys()));
  await orStopLoading(Promise.all(toParse.map(async ({ wordlist, m }) => {
    if (wordlist.type !== 'edits') { wordlist.populated = dataKeys.has('data_' + wordlist.dbKey); return; }
    const text = await Storage.readWordlist(m) ?? await idbGet('data_' + m.id);
    if (!wordlist.populated) parseInto(wordlist, text, m);   // else adoptStoredEdits has filled it with newer text
  })));

  AppView.show();
  Router.navigate();
  renderAll();

  // Ahead of workerReady, not after it: the corpus build is seconds of worker CPU that
  // none of the panel's own render needs, and a shared link's whole payload is the panel.
  // The splash deliberately stays up behind it (z-200 vs the panel's z-600) until the
  // build lands — it covers the still-empty table and its "0 entries" for exactly the
  // stretch those would read as a wrong answer rather than an unfinished one.
  Router.openPendingEntry();

  await Promise.all([firstPaint, workerReady]);

  try { await loadSyncTargets(); }
  catch (err) {
    console.error('loading the synced files failed', err);
    showToast('Couldn’t resume disk sync. Reload to try again.');
  }
  const { granted, prompt } = await partitionSyncPermissions();
  const isReturning = !!lsLoad('returningVisitor');
  lsSave('returningVisitor', '1');
  const newToolSlugs = pendingNewTools(isReturning);
  const revealNewTools = () => {
    if (!newToolSlugs.length) return;
    markToolsRevealed(newToolSlugs);
    NewToolsReveal.show(newToolSlugs.map(k => [k, TOOLS[k]]));
  };

  const _overlay = document.getElementById('splash-screen');
  if (prompt.length) {
    ReconnectSplash.show(prompt);
  } else if (_overlay) {
    _overlay.classList.add('done');
    afterTransition(_overlay, () => { _overlay.remove(); revealNewTools(); }, { property: 'opacity', timeout: 600 });
  } else {
    revealNewTools();
  }
  Promise.all(granted.map(activateSyncTarget)).catch(err => console.error('sync resume failed', err));

  bindEvents();
  syncHelp();
  requestPersistentStorage();
  checkForUpdates();
  checkWorkerAssets();
  setInterval(() => { checkForUpdates(); checkWorkerAssets(); }, UPDATE_CHECK_INTERVAL);

  state.sources
    .filter(l => l.url && !l.populated)
    .forEach(l => fetchWordlist(l, null, { silent: true }));

  _signalReady();
}

function defaultSources() {
  return WORDLIST_PUBLISHERS.map(t => {
    const wordlist = wrapWordlist({
      dbKey: newDbKey(),
      icon: t.icon ? { ...t.icon } : null,
      publisherId: t.id,
      name: t.name,
      url: t.url || null,
      enabled: false,
      populated: false,
      rawEntries: [],
      lastUpdated: null,
      _loading: false,
      rescoreRules: t.defaultRules ? JSON.parse(JSON.stringify(t.defaultRules)) : [],
    });
    compileRescoreRules(wordlist);
    return wordlist;
  });
}

// A stored dbKey scopes to that source even when disabled — disabled sources
// stay viewable when scoped to, so don't add an enabled guard here.
function restoreSelectedScope() {
  const stored = lsLoad('selectedScope');
  if (!stored || stored === MERGED_ID) return;
  const source = state.sources.find(w => w.dbKey === stored);
  if (source) state.selected = source;
}

// null (never-set / pre-default user) and a stored '' (deliberately cleared) must
// stay distinct: collapse them and everyone who cleared the filter silently gets
// the default forced back on.
function restoreScoreRange() {
  const dflt = defaultScoreRange();
  const stored = lsLoad('scoreRange');
  if (stored === null) return dflt;
  const trimmed = stored.trim();
  if (trimmed === '') return '';
  return parseRanges(trimmed) !== null ? trimmed : dflt;
}

// ─── My Edits helpers ─────────────────────────────────────────────────────────

export function ensureEdits() {
  const edits = getEditsWordlist();
  if (edits) {
    if (!edits.icon) edits.icon = EDITS_ICON;
    // Older versions let My Edits be demoted or disabled, which silently drops edits
    // from the merge.
    if (state.sources[0] !== edits || !edits.enabled) {
      state.sources.splice(state.sources.indexOf(edits), 1);
      state.sources.unshift(edits);
      edits.enabled = true;
      sources$.bump();
      persistMeta();
    }
  } else {
    const newEdits = wrapWordlist({
      type: 'edits',
      dbKey: newDbKey(),
      icon: EDITS_ICON,
      name: 'My Edits',
      url: null,
      enabled: true,
      populated: true,
      rawEntries: [],
      lastUpdated: null,
      _loading: false,
      rescoreRules: editsLegend(),
    });
    compileRescoreRules(newEdits);
    state.sources.unshift(newEdits);
    sources$.bump();
    persistMeta();
  }
}

// Load tier labels from storage, or seed defaults on first boot.
function ensureScoring() {
  const stored = Storage.readScoring();
  if (stored && Array.isArray(stored.scoring)) {
    state.scoring = stored.scoring;
    state.scoringDirty = stored.dirty;
    return;
  }
  state.scoring = DEFAULT_SCORING.map(r => ({ ...r }));
  state.scoringDirty = false;
  persistScoring();
}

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

// The per-entry edit paths stop here: the worker owns the IDB write and its editAck
// keeps ownedCorpus fresh, so main must do NEITHER — a resync here would read IDB
// before the worker's write lands (a read-before-write race).
export function scheduleEditsSync() {
  EditsSync.scheduleWrite();
  MirrorSync.scheduleMerged();
}

// Every whole-list save goes through here, before anything in memory changes, so a
// failed save leaves the list as it was.
export async function storeWordlistText(wordlist, text) {
  await Storage.writeWordlist(wordlist, text);
  if (wordlist.type === 'edits') sendEditsReplaced();
}

async function trySave(wordlist, text) {
  try { await storeWordlistText(wordlist, text); return true; }
  catch (err) { showSaveFailure(wordlist, err); return false; }
}

function showSaveFailure(wordlist, err) {
  console.error('saving a wordlist failed', err);
  showToast(`Couldn’t save ${esc(wordlist.name)}. Your browser’s storage may be full.`);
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
// main adopts the shipped values instead of rebuilding. Mirrors syncWorkerConfig's
// selfReady consumption.
function applyConfigAck(ack) {
  if (!ack) return;
  setShippedAllSourcesAxis(ack.axis, ack.counts?.version);
  if (ack.counts) setShippedConfigCounts(ack.counts.sourceCounts, ack.counts.sourceTotals, ack.counts.mergedCount, ack.counts.mergedWidthBound, ack.counts.version);
  setShippedRescoreChanges(ack.rescoreChanges);   // present on fetchApplied, absent on editAck (kept)
  refreshDerivedDisplays();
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

// ─── Actions ──────────────────────────────────────────────────────────────────

export function attachExternalEditHandlers(s, refreshFn) {
  s._onSave = (mode, baseline, newValues) =>
    saveEntry(mode, mode === 'create' ? null : baseline, newValues, refreshFn);
  s._onBatchRescore = (targets, score) => batchRescore(targets, score, refreshFn);
  s._onBatchDelete = (targets) => batchDelete(targets, refreshFn);
}

export function saveEdit(orig, newValues) {
  return saveEntry('edit', orig, newValues);
}

// The worker owns the foreign rescore indexes, so it plans the edit. A null reply
// is only the pre-first-sync window (ownedBuilt===null): wait for a committed build
// and retry ONCE rather than silently dropping the edit; bail if still unavailable.
async function planForSave(args) {
  const plan = await fetchWorkerEditPlan(args);
  if (plan) return plan;
  await whenWorkerCommitted();
  return fetchWorkerEditPlan(args);
}

// A set-preserving edit (replaced === false) keeps the retained join valid — the corpus
// was spliced in place — so a reproject re-derives the view with the new scores (or,
// for a respelling the worker proved leaves a Search-only result's matches unchanged,
// the new spellings), no re-join. A structural edit (replaced) shifts the join → re-run.
// Riding the ack (not pre-edit state) reprojects even a run that settled in the FIFO gap.
function refreshAfterEdit(refreshFn, ackPromise) {
  if (!refreshFn) return;
  ackPromise.then(ack => {
    if (ack?.replaced === false) { reprojectMergedScroller(true); return; }
    refreshFn();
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
    const plan = await planForSave({ mode: planMode, clicked, typed: { raw, score, comment }, trashScore: getTrashScore() });
    if (!plan) { showToast('Couldn’t save that edit. Reload and try again.'); return; }
    if (plan.blockedReason || (!plan.deletes.length && !plan.upserts.length)) { refreshFn?.(); return; }

    const writes = { deletes: plan.deletes, upserts: plan.upserts, primary: plan.primary };
    let inverse;
    applyEditsChange(edits, () => { inverse = applyEditsWriteSet(edits.rawEntries, writes); });
    if (clicked) {
      const from = { norm: clicked.norm, display: clicked.display ?? null };
      getEntriesScroller()?.renameInSelection(from, plan.primary);
      EntryPanel.renameActive(from, plan.primary);
    }
    const ack = sendEditEntry(writes).then(a => { applyConfigAck(a); return a; });
    scheduleEditsSync();
    refreshAfterEdit(refreshFn, ack);

    const msg = mode === 'rescore' ? `Rescored ${esc(raw)} to ${score}` : undoToastMessage(mode, plan, clicked);
    if (msg) {
      const undoWrites = { deletes: inverse.deletes, upserts: inverse.upserts, primary: plan.primary };
      showUndoToast(msg, () => {
        applyEditsChange(edits, () => applyEditsWriteSet(edits.rawEntries, undoWrites));
        if (clicked) {
          const back = { norm: clicked.norm, display: clicked.display ?? null };
          getEntriesScroller()?.renameInSelection(plan.primary, back);
          EntryPanel.renameActive(plan.primary, back);
        }
        const undoAck = sendEditEntry(undoWrites).then(a => { applyConfigAck(a); return a; });
        scheduleEditsSync();
        refreshAfterEdit(refreshFn, undoAck);
      });
    }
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
    const replies = await Promise.all(targets.map(t =>
      planForSave({ mode: 'edit', clicked: t.clicked, typed: { raw: t.raw, score, comment: t.comment }, trashScore: getTrashScore() })
    ));
    if (replies.includes(null)) { showToast('Couldn’t save those edits. Reload and try again.'); return; }
    const plans = replies.filter(p => !p.blockedReason && (p.deletes.length || p.upserts.length));
    if (!plans.length) { refreshFn?.(); return; }

    const writes = mergeWriteSets(plans);
    let inverse;
    applyEditsChange(edits, () => { inverse = applyEditsWriteSet(edits.rawEntries, writes); });
    const ack = sendEditEntry(writes).then(a => { applyConfigAck(a); return a; });
    scheduleEditsSync();
    refreshAfterEdit(refreshFn, ack);

    const first = esc(displayOf(plans[0].primary));
    const msg = plans.length === 1
      ? `Rescored ${first} to ${score}`
      : `Rescored ${first} and ${pluralize(plans.length - 1, 'other')} to ${score}`;
    showUndoToast(msg, () => {
      const undoWrites = { deletes: inverse.deletes, upserts: inverse.upserts, primary: null };
      applyEditsChange(edits, () => applyEditsWriteSet(edits.rawEntries, undoWrites));
      const undoAck = sendEditEntry(undoWrites).then(a => { applyConfigAck(a); return a; });
      scheduleEditsSync();
      refreshAfterEdit(refreshFn, undoAck);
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
  const deletes = targets
    .filter(t => edits.rawEntries.some(e => e.norm === t.norm && displayOf(e) === t.display))
    .map(t => ({ norm: t.norm, display: t.display }));
  if (!deletes.length) { refreshFn?.(); return; }

  const writes = { deletes, upserts: [], primary: null };
  let inverse;
  applyEditsChange(edits, () => { inverse = applyEditsWriteSet(edits.rawEntries, writes); });
  sendEditEntry(writes).then(applyConfigAck);
  scheduleEditsSync();
  refreshFn?.();

  showUndoToast(`Deleted ${label ?? pluralize(deletes.length, 'entry', 'entries')} from ${buildWordlistNameHTML(edits)}`, () => {
    const undoWrites = { deletes: inverse.deletes, upserts: inverse.upserts, primary: null };
    applyEditsChange(edits, () => applyEditsWriteSet(edits.rawEntries, undoWrites));
    sendEditEntry(undoWrites).then(applyConfigAck);
    scheduleEditsSync();
    refreshFn?.();
  });
}

// ─── Fetch, import & update ───────────────────────────────────────────────────

// loadIdle() resolves when no fetch/import is in flight — the awaitable callers
// use to wait for a load, instead of gating on a side-effect like the `populated`
// flag flipping (which couples them to when the flag is set; a boot reorder broke
// a test that way). Only the test bridge consumes it today.
let _loadsInFlight = 0;
const _loadIdleWaiters = [];
function loadStarted() { _loadsInFlight++; }
function loadSettled() {
  if (--_loadsInFlight <= 0) { _loadsInFlight = 0; _loadIdleWaiters.splice(0).forEach(resolve => resolve()); }
}
export function loadIdle() {
  return _loadsInFlight === 0 ? Promise.resolve() : new Promise(resolve => _loadIdleWaiters.push(resolve));
}

export async function applyWordlistText(wordlist, text, { fetchedSize = null, originalFilename = null, nameOverride = null, source = null, clearUrl = false, silent = false, viaToast = false } = {}) {
  const isEdits = wordlist.type === 'edits';
  // The worker owns a non-Edits source's entries; main parses one only for auto-seed.
  // This gate must mirror maybeAutoSeedRescoreRules's early returns, or a custom
  // import silently loses its seeded rules.
  let parsed = isEdits || (!wordlist.publisherId && !wordlist.rescoreRules?.length) ? parseWordlist(text) : null;
  // The worker keys its merge on each source's enabled flag + rescore rules. A change
  // to either (a first population flips enabled; an auto-seed adds rules) makes the
  // worker's resident copy stale, so the content-diff can't apply — fall back to the
  // full resync below. wasEmpty is no longer a main-side signal: the worker holds the
  // old entries, handles empty→full via its rebuild path, and reports it on the ack.
  await storeWordlistText(wordlist, text);
  const wasEnabled = wordlist.enabled;
  const beforeRules = JSON.stringify(wordlist.rescoreRules ?? []);

  // Invalidate first, then mutate — so signal writes (name/url) don't fire the
  // cosmetic effect against still-stale caches mid-flight. batchUpdate coalesces
  // the writes + deferred persistMeta; no cacheVersion$ bump — the applyFetched
  // diff + repaint below stand in for the render effect's full resync.
  batchUpdate(() => {
    invalidateWordlistCaches(wordlist);
    if (isEdits) wordlist.rawEntries = parsed;   // only My Edits retains its entries on main
    wordlist.lastUpdated = Date.now();
    if (fetchedSize !== null) { wordlist.fetchedSize = fetchedSize; wordlist._updateAvailable = false; }
    if (originalFilename !== null) wordlist.originalFilename = originalFilename;
    if (!wordlist.populated) { wordlist.populated = true; wordlist.enabled = true; }
    if (parsed) maybeAutoSeedRescoreRules(wordlist, parsed);
    if (isEdits) reconcileEditsRulesAfterImport(wordlist);
    compileRescoreRules(wordlist);
    if (nameOverride) wordlist.name = nameOverride;
    if (clearUrl) { wordlist.url = null; wordlist.fetchedSize = null; wordlist._updateAvailable = false; }
    persistMeta();
  });

  if (isEdits) EditsSync.scheduleWrite();
  else         MirrorSync.schedule(wordlist);

  const configChanged = wordlist.enabled !== wasEnabled
    || JSON.stringify(wordlist.rescoreRules ?? []) !== beforeRules;
  // applyFetched splices the changed norms in place AND ships wasEmpty + the
  // entry-level diff (the worker holds the old entries; main no longer does). A
  // config change, or a worker with no build for this source yet (applied:false),
  // falls back to the resync — which must run AFTER the IDB write so it reads new text.
  const ack = configChanged ? null : await sendApplyFetched(wordlist.dbKey, text, viaToast);
  if (ack?.applied) applyConfigAck(ack);
  else              resyncWorkerConfig();
  repaintAfterConfigChange();

  // refresh-on-consent: a background auto-update never yanks the result. A flat structural
  // change repatches in place (worker re-derives the join, no chip); a combination-tier
  // structural change is held behind the refresh chip (pinned); score-only changes
  // reproject live. A user-initiated fetch/import re-runs.
  if (!ack?.applied || !viaToast) {
    refreshMergedScroller();
  } else if (ack.repatch) {
    repatchMergedScroller();
  } else {
    if (ack.stale) setResultsStale(true);
    if (ack.mode === 'splice' && (ack.addedCount || ack.deletedCount || ack.rescoredCount)) reprojectMergedScroller(true);
  }

  // The applyFetched path reads wasEmpty/counts off the ack — the worker is the only
  // holder of the old entries now; the resync path counts the transient parse.
  if (!ack?.applied) {
    if (!silent) showToast(`Loaded ${pluralize((parsed ??= parseWordlist(text)).length, 'entry', 'entries')} from ${esc(source)}`);
  } else if (ack.wasEmpty) {
    if (!silent) showToast(`Loaded ${pluralize(ack.newCount, 'entry', 'entries')} from ${esc(source)}`);
  } else {
    const { addedCount, deletedCount, rescoredCount } = ack;
    if (!addedCount && !deletedCount && !rescoredCount) {
      if (!silent && !viaToast) showAlert(`${buildWordlistNameHTML(wordlist)} is already up to date — no changes.`);
    } else if (viaToast) {
      const parts = [];
      if (addedCount)    parts.push(`${addedCount.toLocaleString()} added`);
      if (deletedCount)  parts.push(`${deletedCount.toLocaleString()} deleted`);
      if (rescoredCount) parts.push(`${rescoredCount.toLocaleString()} rescored`);
      showActionToast(
        `${esc(wordlist.name)} auto-updated: ${parts.join(', ')}`,
        'Details',
        () => openUpdateSummaryDialog(wordlist, ack),
        () => sendFreeDiff(ack.diffId),
      );
    } else {
      openUpdateSummaryDialog(wordlist, ack);
    }
  }
}

// Reveal is timer-driven, not progress-driven: a fully stalled fetch produces
// zero chunks to bump on, so only a wall-clock timer surfaces it — and that
// stall is the case this whole indicator exists to show.
let _fetchRevealDelay = 5000;
export function setFetchRevealDelayForTest(ms) { _fetchRevealDelay = ms; }
const FETCH_PROGRESS_THROTTLE = 150;  // ms between progress repaints

export async function fetchWordlist(wordlist, event, { silent = false, viaToast = false, immediate = !silent } = {}) {
  if (event) event.stopPropagation();
  if (!wordlist || !wordlist.url || wordlist._loading) return;

  wordlist._loading = true;
  renderSources();
  loadStarted();

  // A user-initiated fetch reveals at once; only the silent background fetches
  // (boot, auto-update) wait out the threshold, so quick ones stay invisible.
  const handle = { key: wordlist.dbKey, wordlist, bytesLoaded: 0, revealed: immediate };
  putFetchHandle(handle);
  const revealTimer = immediate ? null : setTimeout(() => {
    handle.revealed = true; bumpFetchStatus();
  }, _fetchRevealDelay);

  try {
    const resp = await fetch(wordlist.url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
    const { text, byteLength } = await readBodyWithProgress(resp, handle);
    const fetchedSize = revalidatesOnGet(wordlist.url)
      ? String(byteLength)
      : resp.headers.get('content-length') || null;
    const originalFilename = new URL(wordlist.url).pathname.split('/').pop() || null;
    clearTimeout(revealTimer);
    dropFetchHandle(handle.key);
    wordlist._loading = false;
    await applyWordlistText(wordlist, text, { fetchedSize, originalFilename, source: wordlist.url, silent, viaToast });
  } catch (err) {
    clearTimeout(revealTimer);
    dropFetchHandle(handle.key);
    wordlist._loading = false;
    renderSources();
    const detail = err.message === 'Failed to fetch' ? '' : `: ${err.message}`;
    showActionToast(`Couldn't load ${esc(wordlist.name)}${esc(detail)}`, 'Retry', () => fetchWordlist(wordlist));
  } finally {
    loadSettled();
  }
}

async function readBodyWithProgress(resp, handle) {
  if (!resp.body) {   // no readable stream: no progress, but still load
    const buf = await resp.arrayBuffer();
    return { text: new TextDecoder().decode(buf), byteLength: buf.byteLength };
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let received = 0;
  let lastPaint = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    handle.bytesLoaded = received;
    const now = Date.now();
    if (now - lastPaint > FETCH_PROGRESS_THROTTLE) { lastPaint = now; bumpFetchStatus(); }
  }
  const buf = new Uint8Array(received);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return { text: new TextDecoder().decode(buf), byteLength: received };
}

// Must measure exactly as fetchWordlist's `fetchedSize` does: Content-Length is
// the *encoded* size, so mixing it with a decoded body length reads every check
// as an update.
async function remoteSize(url) {
  if (revalidatesOnGet(url)) {
    const resp = await fetch(url);
    return resp.ok ? String((await resp.arrayBuffer()).byteLength) : null;
  }
  const resp = await fetch(url, { method: 'HEAD' });
  return resp.ok ? resp.headers.get('content-length') : null;
}

const UPDATE_CHECK_INTERVAL = 4 * 60 * 60 * 1000; // 4 hours

export function getAutoUpdate() { return lsLoad('autoUpdate') !== 'off'; }

export async function checkForUpdates() {
  // A null shipped total means "not yet known" (selfReady pending, or a build that
  // failed), NOT "empty" — requiring total > 0 there would silently exclude a
  // populated source from update checks indefinitely, so fall back to `populated`.
  const candidates = state.sources.filter(l => {
    if (!l.url || !l.fetchedSize) return false;
    const total = sourceTotal(l);
    return total == null ? l.populated : total > 0;
  });
  if (!candidates.length) return;

  const autoUpdate = getAutoUpdate();
  let anyChanged = false;
  await Promise.all(candidates.map(async wordlist => {
    try {
      const size = await remoteSize(wordlist.url);
      if (!size || size === wordlist.fetchedSize) return;
      if (autoUpdate) {
        await fetchWordlist(wordlist, null, { silent: true, viaToast: true });
      } else if (!wordlist._updateAvailable) {
        wordlist._updateAvailable = true;
        anyChanged = true;
      }
    } catch { /* offline or network error — silently ignore */ }
  }));

  if (anyChanged) {
    renderSources();
    WordlistSelector.refresh();
  }
}

export function importToWordlist(wordlist, event) {
  if (event) event.stopPropagation();
  ImportGuideDialog.open(wordlist);
}

export function ingestFile(file, wordlist, nameOverride) {
  loadStarted();
  const reader = new FileReader();
  reader.onerror = () => { showToast('Error reading file'); loadSettled(); };
  reader.onabort = () => { showToast('File read cancelled'); loadSettled(); };
  reader.onload = e => ingestText(e.target.result, file, wordlist, nameOverride)
    .catch(err => showSaveFailure(wordlist, err))
    .finally(loadSettled);
  reader.readAsText(file);
}

function compareWithFile(current, fileEntries) {
  const byKey = new Map(current.map(e => [mergeKey(e.norm, e.display), e]));
  const added = [], conflicts = [];
  let unchanged = 0;
  for (const entry of fileEntries) {
    const mine = byKey.get(mergeKey(entry.norm, entry.display));
    if (!mine) added.push(entry);
    else if (mine.score !== entry.score || mine.comment !== entry.comment) conflicts.push(entry);
    else unchanged++;
  }
  return { added, conflicts, unchanged };
}

async function ingestText(text, file, wordlist, nameOverride) {
  if (!wordlist) return;

  const entries = parseWordlist(text);
  if (!entries.length && text.trim()) {
    showToast('No valid wordlist entries found — check the file format');
    return;
  }

  // My Edits: always combine instead of replace
  if (wordlist.type === 'edits' && wordlist.rawEntries.length > 0) {
    let { added, conflicts, unchanged } = compareWithFile(wordlist.rawEntries, entries);
    let resolution = null;
    if (conflicts.length) {
      resolution = await showMergeConflict(conflicts.length);
      if (resolution === null) return; // cancelled
      // My Edits can change behind the dialog: another tab, or the synced file.
      ({ added, conflicts, unchanged } = compareWithFile(wordlist.rawEntries, entries));
    }

    const merged = wordlist.rawEntries.map(e => ({ ...e }));
    applyEditsWriteSet(merged, { deletes: [], upserts: resolution === 'file' ? [...conflicts, ...added] : added });
    await storeWordlistText(wordlist, serializeEntries(merged));

    wordlist.rawEntries = merged;
    wordlist.lastUpdated = Date.now();
    reconcileEditsRulesAfterImport(wordlist);
    invalidateWordlistCaches(wordlist);
    compileRescoreRules(wordlist);
    persistMeta();
    EditsSync.scheduleWrite();
    DiscoveryBanner.dismissMyEdits();
    // This My Edits combine path bumps no cacheVersion$ (it repaints directly),
    // so the completeness hook never fires — this post-write re-sync is its only
    // trigger, and reads the fresh IDB text the worker rebuilds from.
    resyncWorkerConfig();

    renderSources();
    renderMergedDetail();

    const parts = [];
    if (added.length)     parts.push(`${added.length.toLocaleString()} new`);
    if (conflicts.length) parts.push(`${conflicts.length.toLocaleString()} ${resolution === 'file' ? 'updated from file' : 'conflicts kept'}`);
    if (unchanged)        parts.push(`${unchanged.toLocaleString()} unchanged`);
    showToast(parts.length ? `Merged — ${parts.join(', ')}` : 'File already merged — no changes');
    return;
  }

  if (wordlist.type === 'edits') DiscoveryBanner.dismissMyEdits();
  await applyWordlistText(wordlist, text, { originalFilename: file.name, nameOverride, source: file.name });
}

// ─── My Edits: add entry & delete ────────────────────────────────────────────

export function deleteFromEdits({ norm, display }, refreshFn) {
  const refresh = refreshFn ?? (() => {
    const scroller = getEntriesScroller();
    scroller._invalidateSortCache();
    scroller._sortAndRender();
  });
  return batchDelete([{ norm, display }], refresh, esc(display));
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

function newEntrySeedQuery() {
  const q = AppView.searchQuery.trim();
  if (!isLiteralQuery(q)) return '';
  // The add-FAB seed checks the run's SCOPE (existsInScope), the worker's answer
  // for the active scope; a null answer (no run / blank query) defaults to seeding
  // the query — main holds no corpus to check it against.
  const exists = !!getEntriesScroller()?._existsInScope;
  return exists ? '' : q;
}

// ─── Event wiring ─────────────────────────────────────────────────────────────

const HELP_HASH = /^#\/help(?:\/([\w-]+))?$/;

function syncHelp() {
  const m = HELP_HASH.exec(location.hash);
  if (m) HelpDialog.open(m[1]);
  else if (HelpDialog.isOpen()) HelpDialog.close();
}

// Deliberately partial: scope and score range are localStorage, not URL state, so
// a reload keeps them and so does this.
function resetView() {
  closeMenus();
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
  if (!location.search) return;   // every resettable bit round-trips the URL, so a bare one is already reset
  history.replaceState(history.state, '', location.pathname);
  Router.applyURL();
  renderMergedDetail();
}

export function bindEvents() {
  // Header chrome
  const logo = document.querySelector('.header-logo-link');
  logo.href = location.pathname;   // kept despite the handler below: ⌘-click and middle-click must still open a clean app
  logo.onclick = e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    resetView();
  };
  document.getElementById('btn-settings').onclick = () => SettingsDialog.open();
  document.getElementById('btn-help').onclick = () => { location.hash = '/help'; };
  window.addEventListener('hashchange', syncHelp);
  document.getElementById('add-fab').onclick = openCreateEntry;

  ToolStack.init();

  document.addEventListener('keydown', onShortcut);
}

const PAGE_SHORTCUTS = {
  KeyS: focusPermanentSearch,
  KeyW: toggleMatchMode,
  KeyC: focusScoreRange,
  KeyL: focusLengthRange,
  KeyA: openCreateEntry,
  KeyT: () => ToolIndex.open(),
};

function onShortcut(e) {
  const dialogOpen = !!document.querySelector('dialog[open]');
  const runOnPage = action => { if (!dialogOpen && !EntryPanel.isOpen()) action(); };

  if (hasShortcutMod(e) && !e.altKey && e.key.toLowerCase() === 'k') {
    runOnPage(() => ToolIndex.open());
    e.preventDefault();
    return;
  }
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
  let handled = true;
  if (digit) handled = !dialogOpen && handleScoreDigitShortcut(parseInt(digit[1], 10));
  else if (e.code === 'KeyM') cycleDarkMode();
  else if (PAGE_SHORTCUTS[e.code]) runOnPage(PAGE_SHORTCUTS[e.code]);
  else handled = false;
  if (handled) e.preventDefault();
}

function openCreateEntry() {
  // Already up: don't re-open, which would discard what's being typed.
  if (EntryPanel.isOpen()) return;
  EntryPanel.openForCreate(newEntrySeedQuery(), getEntriesScroller());
}

function focusPermanentSearch() {
  const input = document.querySelector('#app input[data-row="bar"][data-key="pattern"]');
  if (input) { input.focus(); input.select(); }
}

function focusScoreRange() {
  const input = document.getElementById('score-range-input');
  if (input) { input.focus(); input.select(); }
}

function focusLengthRange() {
  const input = document.getElementById('length-range-input');
  if (input && !input.disabled) { input.focus(); input.select(); }
}

function toggleMatchMode() {
  const row = document.activeElement?.closest('.tool-row, .search-bar');
  let cb = row?.querySelector('.tool-row-match input[type="checkbox"]');
  if (!cb) cb = document.querySelector('#app .search-bar .tool-row-match input[type="checkbox"]');
  if (!cb) return;
  cb.checked = !cb.checked;
  cb.dispatchEvent(new Event('input', { bubbles: true }));
  cb.dispatchEvent(new Event('change', { bubbles: true }));
}

// ─── Merge & Download ─────────────────────────────────────────────────────────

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

// The merged download has no main-side fallback, so never save empty: a retry reply
// (merge mid-rebuild) waits and re-asks a bounded number of times; a null reply (dead
// worker) gives up at once. Returns text, or null for the caller to toast on.
const MERGED_DOWNLOAD_RETRIES = 6;
const MERGED_DOWNLOAD_RETRY_MS = 300;
async function fetchMergedSerialize() {
  for (let attempt = 0; attempt < MERGED_DOWNLOAD_RETRIES; attempt++) {
    const res = await fetchWorkerSerialize(MERGED_ID, getOutputFormat());
    if (res == null) return null;
    if (res.text != null) return res.text;
    await new Promise(r => setTimeout(r, MERGED_DOWNLOAD_RETRY_MS));
  }
  return null;
}

export async function downloadMergedWordlistFromPanel() {
  const text = await fetchMergedSerialize();
  if (text == null) { showToast('The merged list is still preparing. Try again in a moment.'); return; }
  triggerDownload(text, rescoredFilename(MERGED_ID));
  showToast(`Downloaded ${pluralize(mergedEntryCount(), 'entry', 'entries')}`);
}

export function triggerDownload(text, filename) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function readForDownload(wordlist) {
  return Storage.readWordlist(wordlist).catch(err => { console.error('reading a wordlist failed', err); return null; });
}

export async function downloadSourceWordlist(wordlist) {
  if (!wordlist || !sourceTotal(wordlist)) return;
  // On a miss (retry, or a dead worker) this re-reads the stored text, else it downloads empty.
  let text = (await fetchWorkerSerialize(wordlist.dbKey, getOutputFormat()))?.text;
  if (text == null) {
    const stored = await readForDownload(wordlist);
    if (stored == null) { showToast(`Couldn’t read ${esc(wordlist.name)}. Try again.`); return; }
    text = serializeEntries(applyRescoring(parseWordlist(stored), wordlist.rescoreRules || []), getOutputFormat());
  }
  triggerDownload(text, rescoredFilename(wordlist));
  showToast(`Downloaded ${pluralize(sourceTotal(wordlist), 'entry', 'entries')}`);
}

export async function downloadOriginalWordlist(wordlist) {
  if (!wordlist || !sourceTotal(wordlist)) return;
  // Serve the imported file verbatim from IndexedDB — reconstructing from parsed
  // wlEntries would lose the comment formatting, line endings, and ordering the
  // user's file had, none of which round-trip through serializeEntries.
  const text = await readForDownload(wordlist);
  if (!text) { showToast('Original file not available'); return; }
  triggerDownload(text, `${sanitizeFilenameStem(wordlist.name)}.txt`);
  showToast(`Downloaded ${pluralize(sourceTotal(wordlist), 'entry', 'entries')}`);
}

// ─── Export ──────────────────────────────────────────────────────────
// See docs/design.md § Entries-table export.

export function buildShareControlHTML() {
  return `<div class="split-btn">` +
    `<button class="more-menu-btn more-menu-labeled" onclick="openCopyPopover(event)" title="Share results" aria-haspopup="dialog">Share${buildMenuCaretHTML()}</button>` +
    `</div>`;
}

// Fold repeats of the previous atom's entry (a multi-search row stacks the same
// word under several highlights). Keyed by (norm, display), not norm: a Space out
// re-spacing shares its input's norm, and a norm key silently exports the glued input.
function* contentAtoms(chain) {
  let prevKey = null;
  for (const atom of chain.atoms) {
    const key = mergeKey(atom.wlEntry.norm, atom.wlEntry.display);
    if (key === prevKey) continue;
    yield atom;
    prevKey = key;
  }
}

export function chainContentEntries(chain) {
  return Array.from(contentAtoms(chain), atom => atom.wlEntry);
}

function currentContentAtomCount(stack) {
  let count = 1;
  for (const row of stack) {
    if (row.isInert()) continue;
    if (row.kind() === 'transform') count++;
  }
  return count;
}

export function* iterDisplayChains(rows, grouped) {
  if (grouped) {
    for (const g of rows) for (const chain of g.chains) yield { group: g, chain };
  } else {
    for (const chain of rows) yield { group: null, chain };
  }
}

// A tuple row is one result; summing its lanes over-counts by the tuple arity
// (the Umiaq ×4 bug this fixes).
export function exportCountPhrase(rows, tier, omitted = 0) {
  let n = rows.length;
  if (tier === 'group') {
    n = 0;
    for (const g of rows) n += g.chains.length;
  }
  return tierCountPhrase(n - omitted, tier);
}

function tierCountPhrase(n, tier) {
  return tier === 'tuple' ? pluralize(n, 'result', 'results') : pluralize(n, 'entry', 'entries');
}

function exportToolsMetadata(stack) {
  const out = [];
  stack.forEach((row, i) => {
    const isBar = i === stack.length - 1 && row.tool === 'search';
    if (isBar && row.isInert()) return;
    const entry = { name: row.tool };
    const params = {};
    for (const p of row.def.params) {
      const v = row.params[p.key];
      if (p.type === 'checkbox') { if (v) params[p.key] = true; }
      else if (v !== undefined && v !== '') params[p.key] = v;
    }
    if (Object.keys(params).length) entry.params = params;
    if (row.grouped) entry.grouped = true;
    if (row.inverted()) entry.invert = true;
    out.push(entry);
  });
  return out;
}

function exportScoreRangeMetadata() {
  const ranges = parseRanges(AppView.scoreRange);
  return ranges && ranges.map(({ min, max }) => max === null ? { min } : { min, max });
}

function exportSortMetadata() {
  const list = AppView.sortList;
  const out = { by: list[0].key, dir: list[0].dir };
  if (list.length > 1) out.levels = list.map(s => ({ by: s.key, dir: s.dir }));
  return out;
}

export function exportFilenameSegment(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[*?#@\[\]/\\:|"<>]/g, '')
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function exportFilename(stack, ext) {
  const parts = ['grawlix'];
  stack.forEach((row, i) => {
    const isBar = i === stack.length - 1 && row.tool === 'search';
    if (isBar && row.isInert()) return;
    parts.push(exportFilenameSegment(row.reversed() ? row.def.reverseSlug : row.tool));
    if (row.grouped) parts.push('all');
    if (row.inverted()) parts.push('not');
    const firstParam = row.def.params.find(p => row.params[p.key] && p.type !== 'checkbox');
    if (firstParam) {
      const seg = exportFilenameSegment(String(row.params[firstParam.key]));
      if (seg) parts.push(seg);
    }
  });
  if (parts.length === 1) parts.push('all');
  let name = parts.join('-');
  if (name.length > 100) name = name.slice(0, 100).replace(/-+$/, '');
  return `${name}.${ext}`;
}

// ── Copy ──

function chainCopyText(chain) {
  const parts = [];
  for (const atom of contentAtoms(chain)) {
    const wlE = atom.wlEntry;
    const piece = `${wlE.norm.length} ${displayOf(wlE).toUpperCase()}`;
    parts.push(atom.glyph ? `${atom.glyph} ${piece}` : piece);
  }
  return parts.join(' ');
}

function flagLabel(row, p) {
  const v = row.params[p.key];
  if (p.repeat) return null;
  if (p.type === 'checkbox') return v ? p.label.toLowerCase() : null;
  if (v === undefined || v === '' || v === p.default) return null;
  const choice = p.choices?.find(c => c.value === v);
  const text = choice ? choice.label.toLowerCase() : p.type === 'number' ? String(v) : '`' + v + '`';
  if (p.type === 'match') return text;
  return `${(p.label || p.key).toLowerCase()}: ${text}`;
}

function flagsSuffix(row, params) {
  const labels = params.map(p => flagLabel(row, p)).filter(Boolean);
  return labels.length ? ` (${labels.join(', ')})` : '';
}

// Backtick the params: a wildcard like `*EARNING` would otherwise trigger
// italic-on-rest-of-line in markdown renderers that parse formatting inside
// link text — a silent breakage in Discord/GitHub, invisible in plain text.
export function buildCopyLinkMarkdown(stack) {
  const url = location.href;
  const labels = [];
  stack.forEach((row, i) => {
    const isBar = i === stack.length - 1 && row.tool === 'search';
    if (isBar && row.isInert()) return;
    const { def, params } = row;
    const replacing = def.findReplace && isReplacing(params);
    let label = row.name();
    const rest = (row.grouped ? def.params.slice(1) : def.params).filter(p => p.key !== 'replace');
    const primary = rest.find(p => (!p.type || p.type === 'number') && params[p.key]);
    if (primary) {
      const v = params[primary.key];
      label += primary.type === 'number' ? ` ${v}` : ' `' + v + '`';
    }
    label += flagsSuffix(row, rest.filter(p => p !== primary && !p.replaceScoped));
    if (replacing) {
      label += params.replace ? ' → `' + params.replace + '`' : ' → empty';
      label += flagsSuffix(row, rest.filter(p => p.replaceScoped));
    }
    if (row.grouped) label = '✱ ' + label;
    if (row.inverted()) label = '🚫 ' + label;
    labels.push(label);
  });
  const desc = labels.length ? labels.join(' › ') : 'Grawlix';
  return `[${desc}](${url})`;
}

export function buildCopyResults(rows, grouped) {
  if (grouped) return rows.map(g => g.chains.map(chainCopyText).join(', ')).join('\n');
  return flatCopyLines(rows).join('\n');
}

export function flatCopyLines(chains) {
  const piecesPerChain = chains.map(chain => {
    const pieces = [];
    for (const atom of contentAtoms(chain)) {
      const wlE = atom.wlEntry;
      pieces.push({ glyph: atom.glyph || '', len: String(wlE.norm.length), entry: displayOf(wlE).toUpperCase() });
    }
    return pieces;
  });

  // The whole result reaches here, and spreading it into Math.max past ~125k args
  // is a RangeError, not a slow path.
  let maxCols = 0;
  for (const pieces of piecesPerChain) if (pieces.length > maxCols) maxCols = pieces.length;
  const lenW = new Array(maxCols).fill(0);
  const entryW = new Array(maxCols).fill(0);
  for (const pieces of piecesPerChain) {
    pieces.forEach((p, i) => {
      if (p.len.length > lenW[i]) lenW[i] = p.len.length;
      if (p.entry.length > entryW[i]) entryW[i] = p.entry.length;
    });
  }

  return piecesPerChain.map(pieces => pieces.map((p, i) => {
    const lenStr = p.len.padStart(lenW[i], ' ');
    const entry = i === maxCols - 1 ? p.entry : p.entry.padEnd(entryW[i], ' ');
    const piece = `${lenStr} ${entry}`;
    return p.glyph ? `${p.glyph} ${piece}` : piece;
  }).join(' '));
}

// ── Copy popover ──
// See docs/design.md § Copy to clipboard.

const COPY_PREVIEW_ROWS = 6;

function capLines(text, visible, total = null) {
  const lines = text ? text.split('\n') : [];
  const n = total ?? lines.length;
  if (n <= visible) return lines.slice(0, visible).join('\n');
  const shown = lines.slice(0, visible - 1);
  shown.push(`+${(n - shown.length).toLocaleString()} more`);
  return shown.join('\n');
}

function buildCopyPopoverHTML() {
  const copyBtn = kind => `<button type="button" class="copy-row-btn" data-copy="${kind}">Copy</button>`;
  const row = (kind, labelText, fieldHTML, control = copyBtn(kind)) =>
    `<div class="copy-row">` +
      `<div class="dialog-row-label copy-row-label" data-label="${kind}">${labelText}</div>` +
      `<div class="copy-row-field">${fieldHTML}${control}</div>` +
    `</div>`;
  const input = (kind, aria) => `<input class="copy-field" type="text" data-field="${kind}" readonly aria-label="${aria}">`;

  const arrow = `<svg width="8" height="5" aria-hidden="true"><use href="#icon-arrow"/></svg>`;
  const resultsControl =
    `<div class="split-btn copy-row-split">` +
      // copy-row-btn/data-copy keep this on the popover's delegated onCopyClick path.
      `<button type="button" class="split-btn-main copy-row-btn" data-copy="results">Copy</button>` +
      `<button type="button" class="split-btn-arrow" onclick="toggleSplitMenu(event)" title="Download results" aria-haspopup="menu" aria-expanded="false">${arrow}</button>` +
      `<div class="split-btn-menu" popover="manual" role="menu">` +
        `<button type="button" onclick="exportWordlist()">Download as wordlist</button>` +
        `<button type="button" onclick="exportCSV()">Download as CSV</button>` +
        `<button type="button" onclick="exportJSON()">Download as JSON</button>` +
      `</div>` +
    `</div>`;

  return (
    row('mdlink', 'Markdown link', input('mdlink', 'Markdown link')) +
    row('link',   'Plain link',    input('link', 'Plain link')) +
    row('results', 'Results', `<textarea class="copy-field copy-results" data-field="results" rows="6" wrap="off" readonly aria-label="Results"></textarea>`, resultsControl)
  );
}

export const openCopyPopover = (() => {
  let el, anchor, stopFollowing, isOpen = false, seq = 0;

  function ensure() {
    if (el) return;
    el = document.createElement('div');
    el.className = 'copy-popover';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Share results');
    el.tabIndex = -1;
    el.innerHTML = buildCopyPopoverHTML();
    el.addEventListener('click', onCopyClick);
    document.body.appendChild(el);
  }

  const fieldEl = kind => el.querySelector(`[data-field="${kind}"]`);

  async function onCopyClick(e) {
    const btn = e.target.closest('.copy-row-btn');
    if (!btn) return;
    const kind = btn.dataset.copy;
    let text, toast;
    if (kind === 'results') {
      const scroller = getEntriesScroller();
      const rows = scroller ? await rowsToExport(scroller) : [];
      if (!rows) return;
      text = buildCopyResults(rows, scroller ? isMultiLaneTier(scroller.sortTier) : false);
      toast = `Copied ${exportCountPhrase(rows, scroller?.sortTier)}`;
    } else if (kind === 'mdlink') { text = fieldEl(kind).value; toast = 'Markdown link copied'; }
    else                         { text = fieldEl(kind).value; toast = 'Link copied'; }
    try {
      await navigator.clipboard.writeText(text);
    } catch (err) {
      showToast('Copy failed — clipboard permission denied');
      return;
    }
    showToast(toast);
  }

  function reposition() { if (isOpen) positionMenu(el, anchor, { align: 'right', offset: 6 }); }

  const onDocClick = e => { if (isOpen && !el.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKeyDown  = e => { if (isOpen && e.key === 'Escape') { close(); anchor.focus(); } };

  function show() {
    isOpen = true;
    // Capture phase: a split menu's toggle stops the click from bubbling, so a
    // bubble-phase dismiss would silently miss it and leave this popover open.
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    stopFollowing = onViewportMove(el, reposition);
    el.classList.add('open');
  }

  function close() {
    isOpen = false;
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    stopFollowing();
    el.classList.remove('open');
  }

  async function fill(mySeq) {
    fieldEl('mdlink').value = buildCopyLinkMarkdown(ToolStack.getStack());
    fieldEl('link').value = location.href;
    fieldEl('results').value = '…';
    const scroller = getEntriesScroller();
    if (!scroller) { fieldEl('results').value = ''; return; }
    const grouped = isMultiLaneTier(scroller.sortTier);
    const total = scroller.exportRowCount();
    const rows = await scroller.exportPreviewRows(COPY_PREVIEW_ROWS);
    if (mySeq !== seq) return;   // superseded by a reopen
    fieldEl('results').value = capLines(buildCopyResults(rows, grouped), COPY_PREVIEW_ROWS, total);
    reposition();   // preview height changed
  }

  return function openCopyPopover(event) {
    event.stopPropagation();
    const trigger = event.currentTarget;
    if (isOpen && anchor === trigger) { close(); return; }
    closeMenus();
    ensure();
    anchor = trigger;
    fill(++seq);
    show();
    reposition();
  };
})();

// ── Wordlist ──

export function buildWordlistText(rows, grouped, fmt = AS_IS_FORMAT, trashScore = DEFAULT_TRASH_SCORE) {
  const best = new Map();
  let skipped = 0, emptied = 0, excluded = 0;
  for (const { chain } of iterDisplayChains(rows, grouped)) {
    const content = chainContentEntries(chain);
    if (!content.length) continue;
    const tail = content[content.length - 1];
    const formatted = formatEntryText(tail, fmt);
    if (formatted === null) { excluded++; continue; }
    if (formatted.includes(';')) { skipped++; continue; }
    if (!formatted) { emptied++; continue; }
    let score = trashScore;
    if (!tail.coined) {
      score = Infinity;
      for (const wlE of content) if (wlE.score < score) score = wlE.score;
    }
    const key = displayOf(tail);
    const cur = best.get(key);
    if (cur === undefined || score > cur.score) best.set(key, { ...tail, score });
  }
  const text = serializeEntries([...best.values()], fmt);
  return { text, count: text.split('\n').length - 1, skipped, emptied, excluded };
}

function excludedKinds(fmt) {
  return [!fmt.digits && 'digits', !fmt.symbols && 'symbols'].filter(Boolean).join(' or ');
}

async function rowsToExport(scroller) {
  const rows = await scroller.exportRows();
  if (!rows) showToast('Couldn’t get the results. Try again.');
  return rows;
}

export async function exportWordlist() {
  const scroller = getEntriesScroller();
  if (!scroller) return;
  const grouped = isMultiLaneTier(scroller.sortTier);
  const rows = await rowsToExport(scroller);
  if (!rows) return;
  const fmt = getOutputFormat();
  const { text, count, skipped, emptied, excluded } = buildWordlistText(rows, grouped, fmt, getTrashScore());
  triggerDownload(text, exportFilename(ToolStack.getStack(), 'txt'));
  const notes = [];
  if (skipped) notes.push(`${pluralize(skipped, 'entry', 'entries')} skipped due to semicolons`);
  if (emptied) notes.push(`${pluralize(emptied, 'entry', 'entries')} skipped as empty after stripping`);
  if (excluded) notes.push(`${pluralize(excluded, 'entry', 'entries')} with ${excludedKinds(fmt)} skipped`);
  let msg = `Downloaded ${pluralize(count, 'entry', 'entries')}`;
  if (notes.length) msg += ` (${notes.join(', ')})`;
  showToast(msg);
}

// ── CSV ──

export function csvCell(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvRow(cells) { return cells.map(csvCell).join(','); }

// A solution reads across (entry_1 beside entry_2), so a tuple gets its own shape:
// one row per tuple with the lanes spread into columns, not the grouped shape's
// one-row-per-member.
export function buildTupleCSV(rows, fmt = AS_IS_FORMAT) {
  const laneCount = rows[0]?.chains.length ?? 0;
  const header = [];
  for (let i = 1; i <= laneCount; i++) header.push(`entry_${i}`, `length_${i}`, `score_${i}`, `comment_${i}`, `source_${i}`);
  const out = [csvRow(header)];
  let excluded = 0;
  for (const tuple of rows) {
    const entries = tuple.chains.map(lane => chainContentEntries(lane)[0]);
    const texts = entries.map(wlE => wlE && formatEntryText(wlE, fmt));
    if (texts.includes(null)) { excluded++; continue; }
    const cells = [];
    entries.forEach((wlE, i) => {
      if (!wlE) cells.push('', '', '', '', '');
      else cells.push(texts[i], wlE.norm.length, wlE.score, wlE.comment || '', wlE.wordlist?.name ?? '');
    });
    out.push(csvRow(cells));
  }
  return { text: out.join('\r\n') + '\r\n', excluded };
}

export function buildCSVText(rows, grouped, stack, tuple = false, fmt = AS_IS_FORMAT) {
  if (tuple) return buildTupleCSV(rows, fmt);
  const atomCount = currentContentAtomCount(stack);
  const isMulti = atomCount > 1;
  const groupCols = grouped ? activeGroupColumns(stack) : [];
  const toolCol = grouped ? null : activeToolColumn(stack);

  const header = [];
  if (grouped) header.push('group_key', 'count');
  for (const col of groupCols) header.push(col.key);
  if (toolCol) header.push(toolCol.key);
  if (isMulti) header.push('min_score', 'max_score');
  if (atomCount === 1) {
    header.push('entry', 'length', 'score');
    if (!grouped) header.push('comment', 'source');
  } else {
    for (let i = 1; i <= atomCount; i++) {
      header.push(`entry_${i}`, `length_${i}`, `score_${i}`);
      if (!grouped) header.push(`comment_${i}`, `source_${i}`);
    }
  }

  const out = [csvRow(header)];
  let excluded = 0;
  for (const { group, chain } of iterDisplayChains(rows, grouped)) {
    const content = chainContentEntries(chain);
    const texts = content.map(wlE => formatEntryText(wlE, fmt));
    if (texts.includes(null)) { excluded++; continue; }
    const cells = [];
    if (grouped) {
      cells.push(group.key, group.chains.length);
      for (const col of groupCols) cells.push(col.value(group));
    }
    if (toolCol) cells.push(chain.columnValue ?? '');
    if (isMulti) {
      let mn = Infinity, mx = -Infinity;
      for (const wlE of content) { if (wlE.score < mn) mn = wlE.score; if (wlE.score > mx) mx = wlE.score; }
      cells.push(mn, mx);
    }
    for (let i = 0; i < atomCount; i++) {
      const wlE = content[i];
      if (!wlE) {
        cells.push('', '', '');
        if (!grouped) cells.push('', '');
      } else {
        cells.push(texts[i], wlE.norm.length, wlE.coined ? '' : wlE.score);
        if (!grouped) cells.push(wlE.comment || '', wlE.wordlist?.name ?? '');
      }
    }
    out.push(csvRow(cells));
  }
  return { text: out.join('\r\n') + '\r\n', excluded };
}

export async function exportCSV() {
  const scroller = getEntriesScroller();
  if (!scroller) return;
  const tier = scroller.sortTier;
  const rows = await rowsToExport(scroller);
  if (!rows) return;
  const fmt = getOutputFormat();
  const { text, excluded } = buildCSVText(rows, isMultiLaneTier(tier), ToolStack.getStack(), tier === 'tuple', fmt);
  triggerDownload(text, exportFilename(ToolStack.getStack(), 'csv'));
  let msg = `Downloaded ${exportCountPhrase(rows, tier, excluded)}`;
  if (excluded) msg += ` (${tierCountPhrase(excluded, tier)} with ${excludedKinds(fmt)} skipped)`;
  showToast(msg);
}

// ── JSON ──

export function buildExportJSONObject(rows, grouped, stack, tuple = false) {
  const obj = { url: location.href, tools: exportToolsMetadata(stack) };
  const range = exportScoreRangeMetadata();
  if (range) obj.score_range = range;
  obj.sort = exportSortMetadata();
  const groupCols = grouped ? activeGroupColumns(stack) : [];
  const toolCol = grouped ? null : activeToolColumn(stack);

  function chainObj(chain, includeProvenance) {
    const entries = chainContentEntries(chain).map(wlE => {
      const e = { entry: displayOf(wlE), score: wlE.coined ? null : wlE.score };
      if (includeProvenance) {
        e.comment = wlE.comment || '';
        e.source = wlE.wordlist?.name ?? null;
      }
      return e;
    });
    return toolCol ? { [toolCol.key]: chain.columnValue ?? null, entries } : { entries };
  }

  if (tuple) {
    obj.tuples = rows.map(t => ({
      words: t.chains.map(lane => {
        const wlE = chainContentEntries(lane)[0];
        return wlE ? { entry: displayOf(wlE), score: wlE.score, comment: wlE.comment || '', source: wlE.wordlist?.name ?? null } : null;
      }),
    }));
    return obj;
  }

  if (grouped) {
    obj.groups = rows.map(g => {
      const out = { group_key: g.key };
      for (const col of groupCols) out[col.key] = col.value(g);
      out.chains = g.chains.map(c => chainObj(c, false));
      return out;
    });
  } else {
    obj.groups = [{ chains: rows.map(c => chainObj(c, true)) }];
  }
  return obj;
}

export async function exportJSON() {
  const scroller = getEntriesScroller();
  if (!scroller) return;
  const grouped = isMultiLaneTier(scroller.sortTier);
  const rows = await rowsToExport(scroller);
  if (!rows) return;
  const obj = buildExportJSONObject(rows, grouped, ToolStack.getStack(), scroller.sortTier === 'tuple');
  triggerDownload(JSON.stringify(obj, null, 2) + '\n', exportFilename(ToolStack.getStack(), 'json'));
  showToast(`Downloaded ${exportCountPhrase(rows, scroller.sortTier)}`);
}
