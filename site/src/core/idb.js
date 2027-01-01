// ─── IndexedDB ────────────────────────────────────────────────────────────────
// Every call settles, and rejects when it fails. A swallowed error is how data gets
// lost: a failed read looks like an empty list, and the next save writes it.

import { DB_NAME } from './constants.js';

const STORE = 'data';

let opening = null;
let db = null;

export function getDb() { return db; }

export function openDB() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      db = req.result;
      db.onclose = forget;
      resolve(db);
    };
    req.onerror = () => { forget(); reject(req.error); };
  });
  return opening;
}

function forget() { opening = null; db = null; }

// Settles on the transaction, not its requests: a full disk aborts the commit without
// failing any request, and an unheard abort leaves the caller waiting forever.
async function transact(mode, body) {
  const attempt = conn => new Promise((resolve, reject) => {
    const tx = conn.transaction(STORE, mode);
    let result, failure;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted'));
    body(tx.objectStore(STORE), value => { result = value; }, err => { failure = err; tx.abort(); });
  });
  try {
    return await attempt(await openDB());
  } catch (err) {
    // The browser can drop an idle connection (iOS does); reopen it once.
    if (err?.name !== 'InvalidStateError') throw err;
    forget();
    return attempt(await openDB());
  }
}

export function idbGet(key) {
  return transact('readonly', (store, done) => {
    const req = store.get(key);
    req.onsuccess = () => done(req.result ?? null);
  });
}

export function idbPut(key, value) {
  return transact('readwrite', store => { store.put(value, key); });
}

export function idbDel(key) {
  return transact('readwrite', store => { store.delete(key); });
}

// Reports presence without deserializing the value, which can be megabytes.
export function idbHasKey(key) {
  return transact('readonly', (store, done) => {
    const req = store.getKey(key);
    req.onsuccess = () => done(req.result !== undefined);
  });
}

export function idbGetAllKeys() {
  return transact('readonly', (store, done) => {
    const req = store.getAllKeys();
    req.onsuccess = () => done(req.result);
  });
}

// Read, compute, and write in one transaction, so no other tab can write in between.
// `compute` must be synchronous; returning undefined writes nothing. It can save under
// another key too, with the `put` it's given.
export function idbUpdate(key, compute) {
  return transact('readwrite', (store, done, fail) => {
    const req = store.get(key);
    req.onsuccess = () => {
      try {
        const next = compute(req.result ?? null, (other, value) => store.put(value, other));
        if (next !== undefined) store.put(next, key);
      } catch (err) { fail(err); }
    };
  });
}

export function idbClear() {
  return transact('readwrite', store => { store.clear(); });
}
