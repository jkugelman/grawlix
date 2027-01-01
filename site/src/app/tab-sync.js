'use strict';

// ─── Tab sync ─────────────────────────────────────────────────────────────────
// Keeps this tab's settings and My Edits current with what other tabs save. Every save
// writes all the settings at once, so a tab holding old ones would undo the others'
// changes.

import { LS_PREFIX, MERGED_ID } from '../core/constants.js';
import { compileRescoreRules, scoringRulesEqual } from '../engine/rescore.js';
import { state, getEditsWordlist } from '../data/state.js';
import { Storage } from '../data/storage.js';
import { batchUpdate, serializeMetaEntry } from '../data/persist.js';
import { THEMES_KEY, openView, reloadThemes } from '../data/themes.js';
import { hasUnsavedRatings } from '../data/ratings.js';
import { invalidateWordlistCaches } from '../data/invalidate.js';
import { dropSyncTarget } from '../data/disk-sync.js';
import { renderAll, renderSources, setScope } from '../ui/rendering.js';
import { pullEdits, workerConfigOutdated } from '../ui/pipeline-worker.js';
import { wordlistFromMeta } from './init.js';
import { Router } from './router.js';
import { refreshDerivedDisplays } from './my-edits.js';

const SHARED_KEYS = ['meta', 'scoring', 'scoringDirty', 'mergedSettings', 'schemaVersion'];
const STORED_FIELDS = [
  'name', 'icon', 'url', 'publisherId', 'enabled', 'populated', 'lastUpdated',
  'fetchedSize', 'rescoreRules', 'dirty', 'originalFilename',
];

let schemaAtBoot;

export function startTabSync() {
  schemaAtBoot = Storage.schemaVersion();
  window.addEventListener('storage', e => {
    if (SHARED_KEYS.some(key => e.key === LS_PREFIX + key)) adoptStoredSettings();
    if (e.key === LS_PREFIX + THEMES_KEY) adoptThemes();
  });
  window.addEventListener('beforeunload', e => { if (hasUnsavedRatings()) e.preventDefault(); });
  // A sleeping tab can miss the messages, so it catches up when shown.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUp();
  });
  catchUp();   // on anything saved while this tab was loading
}

function adoptThemes() {
  const was = openView();
  reloadThemes();
  if (openView() !== was) Router.showRows();   // another tab deleted the one that was open
}

function catchUp() {
  adoptThemes();
  adoptStoredSettings();
  pullEdits();
}

// Must never save: two tabs answering each other's saves would loop.
export function adoptStoredSettings() {
  const meta = Storage.readMeta();
  const storedEdits = meta?.find(m => m.type === 'edits');
  if (!storedEdits) return;
  // Another tab upgraded or reset the data, so nothing held here applies to it.
  if (Storage.schemaVersion() !== schemaAtBoot || storedEdits.dbKey !== getEditsWordlist().dbKey) {
    location.reload();
    return;
  }
  adoptScoring();
  if (JSON.stringify(meta) !== JSON.stringify(state.sources.map(serializeMetaEntry))) adoptWordlists(meta);
  else if (workerConfigOutdated()) renderAll();   // the merge mode is stored apart from the lists
}

function adoptScoring() {
  const stored = Storage.readScoring();
  if (!Array.isArray(stored?.scoring)) return;
  state.scoringDirty = stored.dirty;
  if (scoringRulesEqual(stored.scoring, state.scoring)) return;
  state.scoring = stored.scoring;
  renderSources();
  refreshDerivedDisplays();
}

function adoptWordlists(meta) {
  const byKey = new Map(state.sources.map(wl => [wl.dbKey, wl]));
  const reloaded = meta.some(m => m.type !== 'edits'
    && (byKey.get(m.dbKey)?.lastUpdated ?? null) !== (m.lastUpdated ?? null));
  const next = meta.map(m => adoptWordlist(byKey.get(m.dbKey), m));
  const removed = state.sources.filter(wl => !next.includes(wl));
  batchUpdate(() => { state.sources = next; });
  for (const wl of removed) dropSyncTarget(wl.dbKey);
  if (removed.includes(state.selected)) setScope(MERGED_ID);
  if (reloaded || workerConfigOutdated()) renderAll();
}

// Updates the list in place: the open panel and dialogs hold the object.
function adoptWordlist(wordlist, m) {
  const stored = wordlistFromMeta(m);
  stored.populated = !!m.populated;
  if (!wordlist) return stored;
  if (wordlist.fetchedSize !== stored.fetchedSize) wordlist._updateAvailable = false;
  for (const field of STORED_FIELDS) wordlist[field] = stored[field];
  compileRescoreRules(wordlist);
  invalidateWordlistCaches(wordlist);
  return wordlist;
}
