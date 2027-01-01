'use strict';

// ─── Ratings ──────────────────────────────────────────────────────────────────
// The rows one theme has rated, stored under `stars_<id>` in IndexedDB. Weeding out a big
// result rates hundreds of thousands of rows down, so the ones with nothing written on them
// are only a key and a rating in `bare`. `rated` holds everything else whole, with the
// rating as `stars`.

import { idbDel, idbGet, idbGetAllKeys, idbHasKey, idbPut, idbUpdate } from '../core/idb.js';
import { cellsOf, hasMadeEntries, startingAtoms, startingKey, themeRowKey, themeRowOfKey } from '../engine/theme-rows.js';
import { newDbKey } from './state.js';

const PREFIX = 'stars_';
const COPY_PREFIX = 'beforeCollections_';   // as it was while changed results were rated apart from their entries

const unsaved = new Set();   // the ones with edits still to save
export const hasUnsavedRatings = () => unsaved.size > 0;

export class ThemeRatings {
  rated = new Map();
  bare = new Map();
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
    const old = stored ?? (legacyRows && { rated: legacyRows });
    if (old && hasMadeEntries(old) && !await idbHasKey(this._copyKey(old))) await idbPut(this._copyKey(old), old);
    this._adopt(stored);
    this.loaded = true;
    if (legacyRows && !stored) this.edit(r => { for (const { note, ...row } of legacyRows) r.put({ clue: note, ...row }); });
    this._onChange();
  }

  reload() { return this._load(); }

  _copyKey({ rev = null }) { return `${COPY_PREFIX}${this.id}_${rev ?? 'first'}`; }

  _adopt(stored) {
    this._rev = stored?.rev ?? null;
    // The star prototypes hid rows with a 0, and kept them in `zeros`. A clue used to be `note`.
    const old = stored && !stored.bare;
    this.rated = new Map();
    this.bare = new Map();
    for (const { note, ...row } of stored?.rated ?? []) {
      this._fold({ ...row, ...(note && { clue: note }), ...(old && row.stars === 0 && { stars: -1 }) });
    }
    for (const keys of Object.values((old ? { '-1': stored.zeros } : stored?.bare) ?? {})) {
      if (keys) for (const key of keys.split('\n')) this._foldBare(startingKey(key));
    }
    for (const edit of this._pending) edit.made = false;
    this._make(this._pending.filter(edit => !edit.held));
  }

  // Several changed results can have come from one entry. It keeps the best of their ratings
  // and all of what was written on them.
  _fold(row) {
    const was = this.rated.get(themeRowKey(row));
    if (!was) { this.put(row); return; }
    const cells = { ...cellsOf(was) };
    for (const [id, value] of Object.entries(cellsOf(row))) {
      cells[id] = !cells[id] || cells[id] === value ? value : `${cells[id]}, ${value}`;
    }
    this.put({ ...was, stars: was.stars && row.stars ? Math.max(was.stars, row.stars) : was.stars || row.stars, cells });
  }

  _foldBare(key) {
    const was = this.rated.get(key);
    if (!was) this.bare.set(key, -1); else if (!was.stars) was.stars = -1;
  }

  _make(edits) {
    for (const edit of edits) if (!edit.made) { edit.made = true; edit.change(this); }
  }

  ratingOf(key) { return this.rated.get(key)?.stars ?? this.bare.get(key) ?? 0; }
  rowOf(key) { return this.rated.get(key) ?? (this.bare.has(key) ? { ...themeRowOfKey(key), stars: this.bare.get(key) } : null); }

  remove(key) { this.rated.delete(key); this.bare.delete(key); }

  // `stars` is above 0 for thumbs up and -1 for thumbs down, which the prototypes also counted.
  // A row with neither is kept only for what's written on it. One it already has keeps its place.
  put({ atoms: all, stars: given, clue, tags, cells }) {
    const atoms = startingAtoms(all), key = themeRowKey({ atoms }), stars = Math.max(given, -1);
    this.bare.delete(key);
    if (stars <= 0 && !clue && !tags?.length && !Object.keys(cells ?? {}).length) {
      this.rated.delete(key);
      if (stars) this.bare.set(key, stars);
      return;
    }
    this.rated.set(key, { atoms, stars, ...(clue && { clue }), ...(tags?.length && { tags }), ...(cells && { cells }) });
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
        await idbUpdate(PREFIX + this.id, (stored, put) => {
          if ((stored?.rev ?? null) !== this._rev) {
            if (stored && hasMadeEntries(stored)) put(this._copyKey(stored), stored);
            this._adopt(stored);
          }
          this._make(this._pending);
          saving = this._pending.length;
          this._rev = newDbKey();
          return { rev: this._rev, rated: [...this.rated.values()], bare: this._packBare() };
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

  _packBare() {
    const keys = {};
    for (const [key, rating] of this.bare) (keys[rating] ??= []).push(key);
    return Object.fromEntries(Object.entries(keys).map(([rating, its]) => [rating, its.join('\n')]));
  }

  // In step with the last look at what's pending, or an edit made in between would wait on
  // a save that's already over.
  _settled() { this._flushing = null; unsaved.delete(this); }
}

// A deleted theme's ratings outlive it, so that deleting can be undone, until the next visit.
// `themeIds` is asked again for each: another tab can start or restore a theme meanwhile.
export async function sweepRatings(themeIds) {
  for (const key of await idbGetAllKeys()) {
    if (String(key).startsWith(PREFIX) && !themeIds().includes(key.slice(PREFIX.length))) await idbDel(key);
  }
}
