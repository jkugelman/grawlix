'use strict';

// ─── Fetch, import and update ──────────────────────────────────────────────────

import { esc, pluralize, revalidatesOnGet } from '../core/util.js';
import { putFetchHandle, dropFetchHandle, bumpFetchStatus } from '../data/fetch-status.js';
import { parseWordlist } from '../engine/norm.js';
import { applyEditsWriteSet } from '../engine/edit-plan.js';
import { state, setResultsStale } from '../data/state.js';
import { lsLoad, Storage } from '../data/storage.js';
import { serializeEntries } from '../engine/serialize.js';
import { compileRescoreRules, maybeAutoSeedRescoreRules } from '../engine/rescore.js';
import { reconcileEditsRulesAfterImport } from '../data/rescoring.js';
import { sourceTotal } from '../data/merge.js';
import { mergeKey } from '../engine/corpus.js';
import { invalidateWordlistCaches } from '../data/invalidate.js';
import { persistMeta, batchUpdate } from '../data/persist.js';
import { MirrorSync, EditsSync } from '../data/disk-sync.js';
import { showToast, showActionToast } from '../ui/toasts.js';
import { showAlert, showMergeConflict } from '../ui/dialogs/confirm.js';
import { openUpdateSummaryDialog } from '../ui/dialogs/update-summary.js';
import { WordlistSelector, buildWordlistNameHTML } from '../ui/scope-selector.js';
import {
  renderSources, renderMergedDetail, refreshMergedScroller, reprojectMergedScroller,
  repatchMergedScroller, repaintAfterConfigChange,
} from '../ui/rendering.js';
import { resyncWorkerConfig, sendEditsReplaced, sendApplyFetched, sendFreeDiff } from '../ui/pipeline-worker.js';
import { ImportGuideDialog } from '../ui/dialogs/import-guide.js';
import { DiscoveryBanner } from '../ui/discovery-banner.js';
import { applyConfigAck } from './my-edits.js';

// Every whole-list save goes through here, before anything in memory changes, so a
// failed save leaves the list as it was.
export async function storeWordlistText(wordlist, text) {
  await Storage.writeWordlist(wordlist, text);
  if (wordlist.type === 'edits') sendEditsReplaced();
}

export async function trySave(wordlist, text) {
  try { await storeWordlistText(wordlist, text); return true; }
  catch (err) { showSaveFailure(wordlist, err); return false; }
}

function showSaveFailure(wordlist, err) {
  console.error('saving a wordlist failed', err);
  showToast(`Couldn’t save ${esc(wordlist.name)}. Your browser’s storage may be full.`);
}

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

export const UPDATE_CHECK_INTERVAL = 4 * 60 * 60 * 1000; // 4 hours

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
