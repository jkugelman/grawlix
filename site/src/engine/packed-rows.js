'use strict';

import { Grow } from './packed-join.js';

// ─── Packed chain rows ───────────────────────────────────────────────────────
// How the caches keep rows a tool has marked or transformed, as the executor holds
// them between stages or finishes with them. As objects a marked row takes 100 to
// 250 bytes. Packed, an atom is two numbers: its entry's index in the corpus, and a
// style, one of a short list of distinct (highlights, glyph) pairs.
//
// Valid only while each entry stays at its index, which the caches guarantee by
// dropping what is bound to a corpus when rows move in it.

const PLAIN = 0;                       // the style of an originator: no highlights, no glyph
const BYTES_PER_STYLE = 160;           // the pair, its key and its Map slot
const BYTES_PER_RANGE = 48;
const BYTES_PER_OUTSIDER = 160;        // an entry in no wordlist, with its text
const BYTES_PER_GROUP = 80;
const BYTES_PER_REF = 8;
const BYTES_PER_STRING = 16;
const BYTES_PER_NEED_SET = 64;

// Highlights are compared by value and shared once unpacked: nothing downstream writes to one.
class StyleTable {
  styles = [{ highlights: null, glyph: null }];
  bytes = 0;
  #ids = new Map();
  #words = [];

  #wordId(word) {
    const at = this.#words.indexOf(word);
    return at < 0 ? this.#words.push(word) - 1 : at;
  }

  idOf({ highlights, glyph }) {
    if (highlights === null && glyph === null) return PLAIN;
    let key = String.fromCharCode(this.#wordId(glyph), highlights === null ? 0 : 1);
    if (highlights) for (const r of highlights) key += String.fromCharCode(r.start, r.end, this.#wordId(r.kind), this.#wordId(r.coord));
    let id = this.#ids.get(key);
    if (id === undefined) {
      this.#ids.set(key, id = this.styles.length);
      this.styles.push({ highlights, glyph });
      this.bytes += BYTES_PER_STYLE + BYTES_PER_RANGE * (highlights?.length ?? 0);
    }
    return id;
  }

  seal() { this.#ids = null; this.#words = null; }
}

class PerRow {
  constructor(Ctor) { this.Ctor = Ctor; this.same = undefined; this.each = null; this.length = 0; }
  push(v) {
    if (this.length === 0) this.same = v;
    else if (!this.each && v !== this.same) {
      this.each = new Grow(this.Ctor, this.length * 2);
      for (let i = 0; i < this.length; i++) this.each.push(this.same);
    }
    this.each?.push(v);
    this.length++;
  }
  at(i) { return this.each ? this.each.a[i] : this.same; }
  get bytes() { return this.each ? this.each.a.byteLength : 0; }
}

const MATCHED = [undefined, false, true];

export class PackedRows {
  #entries = new Grow(Int32Array);     // each atom's corpus index, or -1 - its place in #outsiders
  #styles = new Grow(Uint32Array);
  #atoms = new PerRow(Uint8Array);     // atoms in the row; 0 for a bare entry
  #markings = new PerRow(Uint32Array);
  #matched = new PerRow(Uint8Array);   // into MATCHED
  #outsiders = [];
  #table = new StyleTable();
  #columns = null;                     // atom → its tool column's value
  #needs = new PerRow(Uint32Array);    // into #needSets
  #needSets = [undefined];             // each distinct set of lists a row needs
  #groups = null;
  #members = null;                     // each group's rows, by number; rows may be in several
  byteLength = 0;

  constructor(groups, corpus) {
    const needIds = { lists: new Map(), sets: new Map() };
    if (groups.length === 1 && groups[0].key === undefined) {
      for (const row of groups[0].chains) this.#addRow(row, corpus.entries, needIds);
    } else {
      this.#groups = [];
      this.#members = new Grow(Uint32Array);
      const ids = new Map();           // a row two groups share must come back as one object
      for (const { chains, key, anchor } of groups) {
        for (const row of chains) {
          let id = ids.get(row);
          if (id === undefined) { ids.set(row, id = this.#atoms.length); this.#addRow(row, corpus.entries, needIds); }
          this.#members.push(id);
        }
        this.#groups.push({ key, anchor, end: this.#members.length });
        this.byteLength += BYTES_PER_GROUP + (key?.length ?? 0);
      }
    }
    this.#table.seal();
    for (const column of [this.#entries, this.#styles, this.#members]) column?.trim();
    for (const column of [this.#atoms, this.#markings, this.#matched, this.#needs]) column.each?.trim();
    this.byteLength += this.#table.bytes + this.#outsiders.length * BYTES_PER_OUTSIDER
      + [this.#entries, this.#styles, this.#members].reduce((n, g) => n + (g?.a.byteLength ?? 0), 0)
      + [this.#atoms, this.#markings, this.#matched, this.#needs].reduce((n, p) => n + p.bytes, 0);
  }

  #addEntry(entry, entries) {
    if (entries[entry._i] === entry) this.#entries.push(entry._i);
    else this.#entries.push(-this.#outsiders.push(entry));
  }

  #addRow(row, entries, needIds) {
    const atoms = row.atoms;
    this.#markings.push((atoms && row.marking) || 0);
    this.#matched.push(atoms ? MATCHED.indexOf(row.matched) : 0);
    this.#atoms.push(atoms?.length ?? 0);
    if (!atoms) { this.#addEntry(row, entries); this.#styles.push(PLAIN); this.#needs.push(0); return; }
    for (const atom of atoms) {
      if (atom.column !== undefined) {
        (this.#columns ??= new Map()).set(this.#entries.length, atom.column);
        this.byteLength += 4 * BYTES_PER_REF + BYTES_PER_STRING + String(atom.column).length;
      }
      this.#addEntry(atom.wlEntry, entries);
      this.#styles.push(this.#table.idOf(atom));
    }
    this.#needs.push(row.needs ? this.#needSetId(row.needs, needIds) : 0);
  }

  #needSetId(needs, { lists, sets }) {
    const key = needs.map(list => {
      if (!lists.has(list)) lists.set(list, lists.size);
      return lists.get(list);
    }).join();
    let id = sets.get(key);
    if (id === undefined) {
      sets.set(key, id = this.#needSets.push(needs) - 1);
      this.byteLength += BYTES_PER_NEED_SET + needs.length * BYTES_PER_REF;
    }
    return id;
  }

  unpack(corpus) {
    const entries = corpus.entries, { styles } = this.#table, rows = new Array(this.#atoms.length);
    const entryAt = i => { const e = this.#entries.a[i]; return e >= 0 ? entries[e] : this.#outsiders[-1 - e]; };
    for (let r = 0, at = 0; r < rows.length; r++) {
      const count = this.#atoms.at(r);
      if (count === 0) { rows[r] = entryAt(at++); continue; }
      const atoms = new Array(count);
      for (let k = 0; k < count; k++, at++) {
        const { highlights, glyph } = styles[this.#styles.a[at]];
        atoms[k] = { wlEntry: entryAt(at), highlights, glyph };
        if (this.#columns?.has(at)) atoms[k].column = this.#columns.get(at);
      }
      const row = rows[r] = { atoms }, marking = this.#markings.at(r), matched = this.#matched.at(r), needs = this.#needSets[this.#needs.at(r)];
      if (marking) row.marking = marking;
      if (matched) row.matched = MATCHED[matched];
      if (needs) row.needs = needs;
    }
    if (!this.#groups) return [{ key: undefined, chains: rows }];
    let from = 0;
    return this.#groups.map(({ key, anchor, end }) => {
      const chains = Array.from(this.#members.a.subarray(from, end), id => rows[id]);
      from = end;
      return { key, chains, anchor };
    });
  }
}
