'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The rows one list has rated, stored under `stars_<id>` in IndexedDB. Weeding out a big
// result gives 0 stars to hundreds of thousands of rows, so those are kept as bare keys:
// `zeros` holds every 0-star row without a note, and `rated` holds everything else whole.

import { idbDel, idbGet, idbGetAllKeys, idbUpdate } from '../core/idb.js';
import { themeRowKey, themeRowOfKey } from '../engine/theme-rows.js';
import { newDbKey } from './state.js';

const PREFIX = 'stars_';

export class RatingList {
  rated = new Map();
  zeros = new Set();
  loaded = false;
  _rev = null;       // the stored version this holds, less what's pending
  _pending = [];     // edits not yet saved, already made here
  _flushing = null;

  // `legacyRows`: from before ratings had a store of their own.
  constructor(id, { legacyRows = null, onChange, onSaved, onFailed }) {
    this.id = id;
    this._onChange = onChange;
    this._onSaved = onSaved;
    this._onFailed = onFailed;
    this.ready = this._load(legacyRows);
    this.ready.catch(err => console.error('reading ratings failed', err));
  }

  async _load(legacyRows = null) {
    const stored = await idbGet(PREFIX + this.id);
    this._adopt(stored);
    this.loaded = true;
    if (legacyRows && !stored) this.edit(list => { for (const row of legacyRows) list.put(row, row.stars); });
    this._onChange();
  }

  reload() { return this._load(); }

  _adopt(stored) {
    this._rev = stored?.rev ?? null;
    this.rated = new Map((stored?.rated ?? []).map(row => [themeRowKey(row), row]));
    this.zeros = new Set(stored?.zeros ? stored.zeros.split('\n') : []);
    for (const edit of this._pending) edit(this);
  }

  starsOf(key) { return this.rated.get(key)?.stars ?? (this.zeros.has(key) ? 0 : null); }
  rowOf(key) { return this.rated.get(key) ?? (this.zeros.has(key) ? { ...themeRowOfKey(key), stars: 0 } : null); }

  remove(key) { this.rated.delete(key); this.zeros.delete(key); }

  put(row, stars, note = row.note) {
    const key = themeRowKey(row);
    this.remove(key);
    if (stars === 0 && !note) this.zeros.add(key);
    else this.rated.set(key, { atoms: row.atoms, stars, ...(note && { note }) });
  }

  // Resolves to whether it was saved. `change` may run again, over what another tab saved
  // in the meantime.
  edit(change) {
    this._pending.push(change);
    if (this.loaded) { change(this); this._onChange(); }
    return this._flushing ??= this._flush().finally(() => { this._flushing = null; });
  }

  async _flush() {
    try {
      await this.ready;
      while (this._pending.length) {
        let saving;
        await idbUpdate(PREFIX + this.id, stored => {
          if ((stored?.rev ?? null) !== this._rev) this._adopt(stored);
          saving = this._pending.length;
          this._rev = newDbKey();
          return { rev: this._rev, rated: [...this.rated.values()], zeros: [...this.zeros].join('\n') };
        });
        this._pending.splice(0, saving);
        this._onSaved(this, this._rev);
      }
      return true;
    } catch (err) {
      console.error('saving ratings failed', err);
      this._pending = [];
      this._onFailed();
      await this.reload().catch(() => {});
      return false;
    }
  }
}

// A closed list's ratings outlive it, so that closing can be undone, until the next visit.
export async function sweepRatings(ids) {
  const keep = new Set(ids.map(id => PREFIX + id));
  for (const key of await idbGetAllKeys()) {
    if (String(key).startsWith(PREFIX) && !keep.has(key)) await idbDel(key);
  }
}
