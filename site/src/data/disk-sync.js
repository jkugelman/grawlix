'use strict';

// ─── Disk sync (per-list file sync) ───────────────────────────────────────────

import { MERGED_ID, MERGED_NAME } from '../core/constants.js';
import { state, syncKey, getEditsWordlist, bumpSyncStatus } from './state.js';
import { idbGet, idbPut, idbDel } from '../core/idb.js';
import { serializeEntries } from '../engine/serialize.js';
import { getOutputFormat } from './serialize.js';
import { applyRescoring } from '../engine/rescore.js';
import { parseWordlist } from '../engine/norm.js';

const SYNC_MAIN_PREFIX       = 'sync_main_';
const SYNC_WORKER_PREFIX     = 'sync_worker_';
const EDITS_DEFAULT_FILENAME = 'My Edits.txt';
const DISK_SYNC_POLL_INTERVAL = 2000;
const MIRROR_WRITE_DELAY      = 500;
const PERMISSION_CHECK_TIMEOUT = 2000;
const MIRROR_RETRY_DELAY      = 30_000;

// Dialog callbacks injected by the app layer (configureSyncDialogs). Keeping the
// references here instead of importing the ui dialogs is what lets data/ avoid an
// upward edge to ui/ — disk-sync raises permission/conflict UI through these hooks.
let _alert = async () => {};
let _resolveConflict = async () => 'device';

export function configureSyncDialogs({ alert, resolveConflict }) {
  if (alert) _alert = alert;
  if (resolveConflict) _resolveConflict = resolveConflict;
}

// Injected by the app layer (configureMirrorSerializer), like the dialog hooks
// above: the SORTED worker-serialize attempt ({ text } | { retry } | null) for a scope
// (MERGED_ID or a source dbKey), kept here so data/ avoids an upward edge to ui/.
let _mirrorSerializer = null;
export function configureMirrorSerializer(fn) { _mirrorSerializer = fn; }

// Injected like the dialog/serializer hooks above: the worker runs the My Edits
// 3-way merge (it holds the corpus), and data/ can't import ui/, so the
// app layer injects the bridge. Both sync directions route through mergeDisk — the
// outbound push is a reconcile against the unchanged file (see _flushWrite).
let _editsMerger = { mergeDisk: async () => null };
export function configureEditsMerger(fns) { _editsMerger = fns; }

// key → { handle }. The My Edits 3-way-merge baseline lives in the
// sync_worker_<editsKey> record, not in this map.
const syncTargets = new Map();
const syncStatus  = new Map();

function isMirrorList(list)  { return list === MERGED_ID || list.type !== 'edits'; }
function editsSyncKey()      { const e = getEditsWordlist(); return e ? e.dbKey : null; }
function listForSyncKey(key) { return key === MERGED_ID ? MERGED_ID : state.sources.find(s => s.dbKey === key) || null; }
function syncFilename(key)   { return syncTargets.get(key)?.handle?.name || ''; }
// A write to a stalled handle never settles either, which would pin the status
// on 'writing' for good.
function isStalled(key)      { return syncStatus.get(key) === 'stalled'; }

const SyncStatus = {
  get(key) { return syncTargets.has(key) ? (syncStatus.get(key) || 'synced') : null; },
  set(key, status) { syncStatus.set(key, status); bumpSyncStatus(); },
  clear(key) { syncStatus.delete(key); bumpSyncStatus(); },
};

async function loadSyncTargets() {
  for (const key of [MERGED_ID, ...state.sources.map(s => s.dbKey)]) {
    const hrec = await idbGet(SYNC_MAIN_PREFIX + key);
    if (!hrec || !hrec.handle) continue;
    syncTargets.set(key, { handle: hrec.handle });
  }
}

// Called when a list's file is picked or dropped. The baseline goes either way: against a
// different file it makes every entry that file lacks look deleted.
async function persistSyncTarget(key) {
  const t = syncTargets.get(key);
  await idbDel(SYNC_WORKER_PREFIX + key);
  if (!t) { await idbDel(SYNC_MAIN_PREFIX + key); return; }
  await idbPut(SYNC_MAIN_PREFIX + key, { handle: t.handle });
}

function dropSyncTarget(key) {
  if (key === editsSyncKey()) EditsSync.stop();
  syncTargets.delete(key);
  SyncStatus.clear(key);
}

// Another tab may have turned this sync off, which deletes the baseline. Merging
// without one brings back every entry deleted on either side.
async function stillSynced(key) {
  if (!syncTargets.has(key)) return false;
  if (await idbGet(SYNC_MAIN_PREFIX + key)) return true;
  dropSyncTarget(key);
  return false;
}

// Tabs share the file and its baseline, so only one may be between reading the file and
// recording what it wrote.
function withSyncLock(fn) {
  return navigator.locks ? navigator.locks.request('grawlix_disk_sync', fn) : fn();
}

function reportSyncFailure(key, err) {
  console.error('disk sync failed', err);
  SyncStatus.set(key, err?.name === 'NotFoundError' ? 'unavailable' : 'failed');
}

// InvalidStateError means a cloud-sync client (Dropbox, OneDrive) touched the file
// underneath the handle mid-operation, not an app bug — retry rather than fail.
const FS_RETRY_ATTEMPTS = 5;
const FS_RETRY_BASE_MS  = 200;

async function withFsRetry(op) {
  for (let attempt = 1; ; attempt++) {
    try { return await op(); }
    catch (e) {
      if (e?.name !== 'InvalidStateError' || attempt >= FS_RETRY_ATTEMPTS) throw e;
      await new Promise(r => setTimeout(r, FS_RETRY_BASE_MS * attempt));
    }
  }
}

const Disk = {
  isSupported() {
    return typeof window.showOpenFilePicker === 'function'
        && typeof window.showSaveFilePicker === 'function';
  },

  async pickExisting() {
    if (!Disk.isSupported()) return null;
    try {
      const [handle] = await window.showOpenFilePicker({ id: 'grawlix', multiple: false });
      return handle || null;
    } catch (e) { if (e?.name === 'AbortError') return null; throw e; }
  },
  async pickNew(suggestedName) {
    if (!Disk.isSupported()) return null;
    try {
      return await window.showSaveFilePicker({ id: 'grawlix', suggestedName });
    } catch (e) { if (e?.name === 'AbortError') return null; throw e; }
  },

  async queryPermission(handle, mode = 'readwrite') {
    if (!handle) return 'denied';
    try { return (await handle.queryPermission?.({ mode })) ?? 'prompt'; }
    catch { return 'prompt'; }
  },
  async requestPermission(handle, mode = 'readwrite') {
    if (!handle) return false;
    try { return (await handle.requestPermission?.({ mode })) === 'granted'; }
    catch { return false; }
  },

  async read(handle) {
    return withFsRetry(async () => {
      try { return await (await handle.getFile()).text(); }
      catch (e) { if (e?.name === 'NotFoundError') return null; throw e; }
    });
  },
  async lastModified(handle) {
    return withFsRetry(async () => {
      try { return (await handle.getFile()).lastModified; }
      catch (e) { if (e?.name === 'NotFoundError') return null; throw e; }
    });
  },
  async write(handle, text) {
    return withFsRetry(async () => {
      const w = await handle.createWritable();
      await w.write(text);
      await w.close();
    });
  },
};

const MirrorSync = {
  _timers: new Map(),

  schedule(list) {
    const key = syncKey(list);
    if (!syncTargets.has(key) || !isMirrorList(list) || isStalled(key)) return;
    this._debounce(key, () => this._flush(key));
  },
  scheduleMerged() {
    if (!syncTargets.has(MERGED_ID) || isStalled(MERGED_ID)) return;
    this._debounce(MERGED_ID, () => this._flush(MERGED_ID));
  },
  _debounce(key, fn, delay = MIRROR_WRITE_DELAY) {
    clearTimeout(this._timers.get(key));
    this._timers.set(key, setTimeout(fn, delay));
  },

  async _flush(key) {
    const t = syncTargets.get(key);
    if (!t || isStalled(key)) return;
    // Above the serialize, not below: serializing All Wordlists is the expensive
    // half of a save, so flagging only Disk.write makes it look instantaneous.
    SyncStatus.set(key, 'writing');
    try {
      if (!await stillSynced(key)) return;
      const res = await this._serialize(key);
      // Never write a retry as empty: that zeroes the synced file. Re-arm instead, so a
      // later refresh writes real content rather than leaving the file stale — staying
      // 'writing' across the re-arm, since the save is still outstanding.
      if (res.retry) {
        this._debounce(key, () => this._flush(key));
        return;
      }
      await Disk.write(t.handle, res.text);
      SyncStatus.set(key, 'synced');
    } catch (err) {
      reportSyncFailure(key, err);
      if (SyncStatus.get(key) === 'failed') this._debounce(key, () => this._flush(key), MIRROR_RETRY_DELAY);
    }
  },
  async _serialize(key) {
    const res = _mirrorSerializer ? await _mirrorSerializer(key, getOutputFormat()) : null;
    if (res?.text != null) return res;              // worker shipped text (possibly "")
    if (key === MERGED_ID) return { retry: true };  // no resident main corpus to fall back to
    const list = listForSyncKey(key);
    const stored = await idbGet('data_' + list.dbKey);
    if (stored === null) return { retry: true };
    return { text: serializeEntries(applyRescoring(parseWordlist(stored), list.rescoreRules || []), getOutputFormat()) };
  },
};

const EditsSync = {
  _pollId: null,
  _snapshotMtime: null,
  _held: 0,
  _ownWritePending: false,
  _writeTimer: null,
  _reconcileInFlight: false,

  handle()   { const t = syncTargets.get(editsSyncKey()); return t?.handle || null; },
  isActive() { return !!this.handle(); },

  async connect(handle) {
    const key = editsSyncKey();
    syncTargets.set(key, { handle });
    await persistSyncTarget(key);
    SyncStatus.set(key, 'synced');
    await this.reconcile();
    this.start();
    bumpSyncStatus();
  },

  start() {
    if (this._pollId || !this.isActive()) return;
    // The first tick re-establishes the mtime baseline, absorbing any write
    // connect() just did — so a leftover own-write mark must not survive into it,
    // or the next genuine external edit gets consumed as ours and skipped.
    this._snapshotMtime = null;
    this._ownWritePending = false;
    this._pollId = setInterval(() => this._tick(), DISK_SYNC_POLL_INTERVAL);
    document.addEventListener('visibilitychange', this._onVisibility);
  },
  stop() {
    if (this._pollId) { clearInterval(this._pollId); this._pollId = null; }
    document.removeEventListener('visibilitychange', this._onVisibility);
    this._snapshotMtime = null;
  },
  _onVisibility() {
    if (document.visibilityState === 'visible') EditsSync._tick();
  },

  scheduleWrite() {
    if (!this.isActive() || isStalled(editsSyncKey())) return;
    clearTimeout(this._writeTimer);
    this._writeTimer = setTimeout(() => this._flushWrite(), MIRROR_WRITE_DELAY);
  },
  // Route the push through the 3-way merge, not a blind write: overwriting a file that
  // diverged externally since the baseline clobbers it and advances the baseline past
  // the change — silent data loss. Serialized with the poll via _reconcileInFlight; if
  // the poll holds it, re-arm rather than drop, else (the poll reconciles only on an
  // external change) the local edit sits unflushed until the next one.
  async _flushWrite() {
    if (!syncTargets.get(editsSyncKey()) || isStalled(editsSyncKey())) return;
    if (this._reconcileInFlight) { this.scheduleWrite(); return; }
    await this.reconcile();
  },
  // `_held` skips ticks for the whole write so the watcher can't read a half-written
  // file; `_ownWritePending` consumes the mtime bump the write causes so the next
  // tick doesn't mistake it for an external edit and reconcile against itself.
  async _ownWrite(handle, text) {
    this._held++;
    try {
      await Disk.write(handle, text);
      this._ownWritePending = true;
    } finally {
      this._held--;
    }
  },

  async _tick() {
    if (document.visibilityState === 'hidden' || this._held > 0 || this._reconcileInFlight) return;
    const t = syncTargets.get(editsSyncKey());
    if (!t) return;
    const retrying = SyncStatus.get(editsSyncKey()) === 'failed';
    let mtime;
    try { mtime = await Disk.lastModified(t.handle); }
    catch (err) { reportSyncFailure(editsSyncKey(), err); return; }
    if (mtime === null) { SyncStatus.set(editsSyncKey(), 'unavailable'); return; }
    if (!retrying) {
      if (this._snapshotMtime === null) { this._snapshotMtime = mtime; return; }
      if (mtime === this._snapshotMtime) return;
    }
    this._snapshotMtime = mtime;
    if (this._ownWritePending && !retrying) { this._ownWritePending = false; return; }
    await this.reconcile();
  },

  async reconcile() {
    const key = editsSyncKey();
    const choices = {};   // conflict id → 'file' | 'device'
    this._reconcileInFlight = true;
    try {
      for (;;) {
        const conflicts = await withSyncLock(() => this._mergeWithFile(key, choices));
        if (!conflicts) return;
        SyncStatus.set(key, 'conflict');
        const choice = await _resolveConflict(syncFilename(key), conflicts);
        for (const c of conflicts) choices[c.id] = choice;
      }
    } catch (err) {
      reportSyncFailure(key, err);
    } finally {
      this._reconcileInFlight = false;
    }
  },

  // Resolves with the conflicts that still need a choice, or null when there are none.
  // The file can change while the user is choosing, so each attempt reads it again.
  async _mergeWithFile(key, choices) {
    if (!await stillSynced(key)) return null;
    const { handle } = syncTargets.get(key);
    const fileText = await Disk.read(handle);
    if (fileText === null) { SyncStatus.set(key, 'unavailable'); return null; }
    const baseline = (await idbGet(SYNC_WORKER_PREFIX + key))?.baseline ?? '';

    const res = await _editsMerger.mergeDisk(fileText, baseline, choices);
    if (!res) throw new Error('My Edits could not be merged with the synced file');
    if (res.conflicts.length) return res.conflicts;

    if (res.mergedText !== fileText) await this._ownWrite(handle, res.mergedText);
    // Only once the file holds these entries: a baseline ahead of the file makes the next
    // merge read them as deleted from it, and delete them here too.
    await idbPut(SYNC_WORKER_PREFIX + key, { baseline: res.mergedText });
    SyncStatus.set(key, 'synced');
    return null;
  },
};

async function attachMirrorSync(list, { existing = false } = {}) {
  let handle;
  if (existing) {
    handle = await Disk.pickExisting();
    if (handle && !await Disk.requestPermission(handle, 'readwrite')) {
      await _alert(`Grawlix needs permission to write ${handle.name} to sync it.`);
      return false;
    }
  } else {
    handle = await Disk.pickNew(rescoredFilename(list));
  }
  if (!handle) return false;
  const key = syncKey(list);
  syncTargets.set(key, { handle });
  await persistSyncTarget(key);
  await MirrorSync._flush(key);
  bumpSyncStatus();
  return true;
}

async function attachEditsSync({ existing }) {
  let handle;
  if (existing) {
    handle = await Disk.pickExisting();
    if (handle && !await Disk.requestPermission(handle, 'readwrite')) {
      await _alert(`Grawlix needs permission to write ${handle.name} to sync it.`);
      return false;
    }
  } else {
    handle = await Disk.pickNew(EDITS_DEFAULT_FILENAME);
  }
  if (!handle) return false;
  await EditsSync.connect(handle);
  return true;
}

async function detachSync(list) {
  const key = syncKey(list);
  if (!syncTargets.has(key)) return true;
  dropSyncTarget(key);
  await persistSyncTarget(key);   // no-target branch deletes both records
  return true;
}

function rescoredFilename(list) {
  return `${sanitizeFilenameStem(list === MERGED_ID ? MERGED_NAME : list.name)} rescored.txt`;
}

const RESERVED_DEVICE_NAMES = new Set(
  ['CON', 'PRN', 'AUX', 'NUL']
    .concat(Array.from({ length: 9 }, (_, i) => `COM${i + 1}`))
    .concat(Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`))
);
function sanitizeFilenameStem(name) {
  const stem = (name || '')
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (!stem || RESERVED_DEVICE_NAMES.has(stem.toUpperCase())) return `${stem || 'Wordlist'}_`;
  return stem;
}

// Chrome's File System Access backend can wedge so that every call on a stored
// handle never settles, with nothing logged. Boot awaits this before retiring
// the splash, so a target that doesn't answer in time is marked stalled instead,
// and resumes if the answer ever arrives.
async function partitionSyncPermissions() {
  const TIMED_OUT = Symbol('timed out');
  const checks = [...syncTargets].map(([key, t]) => {
    const query = Disk.queryPermission(t.handle, 'readwrite');
    const deadline = new Promise(r => setTimeout(() => r(TIMED_OUT), PERMISSION_CHECK_TIMEOUT));
    return Promise.race([query, deadline]).then(perm => ({ key, t, query, perm }));
  });
  const granted = [], prompt = [];
  for (const { key, t, query, perm } of await Promise.all(checks)) {
    if (perm !== TIMED_OUT) { (perm === 'granted' ? granted : prompt).push(key); continue; }
    SyncStatus.set(key, 'stalled');
    query.then(late => {
      if (late !== 'granted' || syncTargets.get(key) !== t || !isStalled(key)) return;
      SyncStatus.set(key, 'synced');
      activateSyncTarget(key).catch(err => console.error('sync resume failed', err));
    });
  }
  return { granted, prompt };
}

async function activateSyncTarget(key) {
  if (key === editsSyncKey()) {
    EditsSync.start();
    await EditsSync.reconcile();
  } else if (key === MERGED_ID) {
    MirrorSync.scheduleMerged();
  } else {
    MirrorSync.schedule(listForSyncKey(key));
  }
}

export {
  SYNC_MAIN_PREFIX, SYNC_WORKER_PREFIX, EDITS_DEFAULT_FILENAME, DISK_SYNC_POLL_INTERVAL, MIRROR_WRITE_DELAY,
  FS_RETRY_ATTEMPTS, FS_RETRY_BASE_MS, RESERVED_DEVICE_NAMES,
  syncTargets, syncStatus,
  isMirrorList, editsSyncKey, listForSyncKey, syncFilename,
  SyncStatus, loadSyncTargets, persistSyncTarget, dropSyncTarget, withFsRetry, Disk, MirrorSync,
  EditsSync,
  attachMirrorSync, attachEditsSync, detachSync, rescoredFilename, sanitizeFilenameStem,
  partitionSyncPermissions, activateSyncTarget,
};
