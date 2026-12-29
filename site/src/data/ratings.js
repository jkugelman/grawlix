'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The rows one list has rated, stored under `stars_<id>` in IndexedDB. Weeding out a big
// result hides hundreds of thousands of rows, so those are kept as bare keys:
// `zeros` holds every hidden row with nothing written on it, and `rated` holds everything else whole.

import { idbDel, idbGet, idbGetAllKeys, idbUpdate } from '../core/idb.js';
import { themeRowKey, themeRowOfKey } from '../engine/theme-rows.js';
import { newDbKey } from './state.js';

const PREFIX = 'stars_';

const unsaved = new Set();   // the lists with edits still to save
export const hasUnsavedRatings = () => unsaved.size > 0;

export class RatingList {
  rated = new Map();
  zeros = new Set();
  loaded = false;
  _rev = null;       // the stored version this holds, less what's pending
  _pending = [];     // edits not yet saved: { change, held, made }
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
    if (legacyRows && !stored) this.edit(list => { for (const row of legacyRows) list.put(row); });
    this._onChange();
  }

  reload() { return this._load(); }

  _adopt(stored) {
    this._rev = stored?.rev ?? null;
    this.rated = new Map((stored?.rated ?? []).map(row => [themeRowKey(row), row]));
    this.zeros = new Set(stored?.zeros ? stored.zeros.split('\n') : []);
    for (const edit of this._pending) edit.made = false;
    this._make(this._pending.filter(edit => !edit.held));
  }

  _make(edits) {
    for (const edit of edits) if (!edit.made) { edit.made = true; edit.change(this); }
  }

  starsOf(key) { return this.rated.get(key)?.stars ?? (this.zeros.has(key) ? 0 : null); }
  rowOf(key) { return this.rated.get(key) ?? (this.zeros.has(key) ? { ...themeRowOfKey(key), stars: 0 } : null); }

  remove(key) { this.rated.delete(key); this.zeros.delete(key); }

  // `stars` is the likes, and 0 is hidden. Keeps a row it already has in its place.
  put({ atoms, stars, note, tags }) {
    const key = themeRowKey({ atoms });
    if (stars === 0 && !note && !tags?.length) { this.rated.delete(key); this.zeros.add(key); return; }
    this.zeros.delete(key);
    this.rated.set(key, { atoms, stars, ...(note && { note }), ...(tags?.length && { tags }) });
  }

  // Resolves to whether it was saved. `change` may run again, over what another tab saved
  // in the meantime. A `held` one shows only once it's saved: a big save takes long enough
  // that someone could see it done, reload, and lose it.
  edit(change, { held = false } = {}) {
    const edit = { change, held, made: false };
    this._pending.push(edit);
    unsaved.add(this);
    if (this.loaded && !held) { this._make([edit]); this._onChange(); }
    return this._flushing ??= this._flush();
  }

  async _flush() {
    try {
      await this.ready;
      while (this._pending.length) {
        let saving;
        await idbUpdate(PREFIX + this.id, stored => {
          if ((stored?.rev ?? null) !== this._rev) this._adopt(stored);
          this._make(this._pending);
          saving = this._pending.length;
          this._rev = newDbKey();
          return { rev: this._rev, rated: [...this.rated.values()], zeros: [...this.zeros].join('\n') };
        });
        this._pending.splice(0, saving);
        this._onSaved(this, this._rev);
      }
      this._settled();
      return true;
    } catch (err) {
      console.error('saving ratings failed', err);
      this._pending = [];
      this._settled();
      this._onFailed();
      await this.reload().catch(() => {});
      return false;
    }
  }

  // In step with the last look at what's pending, or an edit made in between would wait on
  // a save that's already over.
  _settled() { this._flushing = null; unsaved.delete(this); }
}

// A closed list's ratings outlive it, so that closing can be undone, until the next visit.
// `listIds` is asked again for each: another tab can start or reopen a list meanwhile.
export async function sweepRatings(listIds) {
  for (const key of await idbGetAllKeys()) {
    if (String(key).startsWith(PREFIX) && !listIds().includes(key.slice(PREFIX.length))) await idbDel(key);
  }
}
