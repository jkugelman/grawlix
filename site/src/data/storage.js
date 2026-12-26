'use strict';

// ─── Storage ──────────────────────────────────────────────────────────────────

import { LS_PREFIX } from '../core/constants.js';
import { idbGet, idbPut, idbDel, idbClear } from '../core/idb.js';

export function lsSave(key, value) {
  try { localStorage.setItem(LS_PREFIX + key, value); return true; }
  catch { return false; }
}
export function lsLoad(key) { return localStorage.getItem(LS_PREFIX + key); }
export function lsLoadArray(key) {
  try {
    const v = JSON.parse(lsLoad(key));
    return Array.isArray(v) ? v : null;
  } catch { return null; }
}
export function lsDel(key)  { localStorage.removeItem(LS_PREFIX + key); }

export async function resetAllDataAndReload() {
  await Storage.reset();
  location.reload();
  // location.reload() is asynchronous — JS keeps running until the navigation
  // actually fires. Block the caller so it can't re-persist the state we just
  // wiped (init() in particular would write a fresh `meta` back to localStorage
  // and leave the SCHEMA_VERSION warning re-armed for the next load).
  await new Promise(() => {});
}

// Ask for durable storage so a best-effort eviction can't silently drop the IDB
// wordlist text while the localStorage metadata lingers — the exact desync that
// strands a user on "No data". Idempotent; re-request each boot so a grant that
// the browser's engagement heuristics only warrant later still lands.
export async function requestPersistentStorage() {
  try {
    if (await navigator.storage?.persisted?.()) return;
    await navigator.storage?.persist?.();
  } catch { /* Storage API blocked/unavailable — best-effort remains the fallback */ }
}

let _onSettingsSaved = () => {};
export function configureStorage({ onSettingsSaved }) { _onSettingsSaved = onSettingsSaved; }

const unsavedSettings = new Set();
function saveSetting(key, value) {
  if (lsSave(key, value)) unsavedSettings.delete(key); else unsavedSettings.add(key);
  _onSettingsSaved(!unsavedSettings.size);
}

export const Storage = {
  schemaVersion() { const v = parseInt(lsLoad('schemaVersion'), 10); return Number.isFinite(v) ? v : null; },
  setSchemaVersion(v) { lsSave('schemaVersion', String(v)); },
  hasData() { return lsLoad('meta') !== null; },

  readMeta() {
    const raw = lsLoad('meta');
    if (!raw) return null;
    try { return JSON.parse(raw); }
    catch { return null; }
  },
  writeMeta(sources) { saveSetting('meta', JSON.stringify(sources)); },

  readScoring() {
    const raw = lsLoad('scoring');
    if (!raw) return null;
    try { return { scoring: JSON.parse(raw), dirty: lsLoad('scoringDirty') === '1' }; }
    catch { return null; }
  },
  writeScoring(scoring, dirty) {
    saveSetting('scoring', JSON.stringify(scoring));
    lsSave('scoringDirty', dirty ? '1' : '0');
  },

  readMergedSettings() {
    try { return JSON.parse(lsLoad('mergedSettings')) || {}; }
    catch { return {}; }
  },
  writeMergedSettings(s) { saveSetting('mergedSettings', JSON.stringify(s)); },

  async readWordlist(wordlist) { return idbGet('data_' + wordlist.dbKey); },
  async writeWordlist(wordlist, text) { await idbPut('data_' + wordlist.dbKey, text); },
  async deleteWordlist(wordlist) { await idbDel('data_' + wordlist.dbKey); await idbDel('cols_' + wordlist.dbKey); },

  async reset() {
    // Emptied, not deleted: a delete waits for every other connection to close, and the
    // worker's never does.
    await idbClear();
    Object.keys(localStorage).filter(k => k.startsWith(LS_PREFIX)).forEach(k => localStorage.removeItem(k));
  },
};
