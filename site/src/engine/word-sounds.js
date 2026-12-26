'use strict';

// ─── Words by sound ──────────────────────────────────────────────────────────
// Which words say a run of phones, as a hash table over one byte array: a Map of
// strings to arrays holds several times the memory. Sounds are phone numbers under 256.

const hashOf = (phones) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < phones.length; i++) h = Math.imul(h ^ phones[i], 0x01000193);
  return (h ^ (h >>> 15)) >>> 0;
};

const grown = (array, need) => {
  if (need <= array.length) return array;
  const bigger = new array.constructor(Math.max(need, array.length * 2));
  bigger.set(array);
  return bigger;
};

const BYTES_PER_LIST = 48;

export class WordSounds {
  #phones = new Uint8Array(1 << 12);
  #starts = new Uint32Array(1 << 10);
  #slots = new Int32Array(1 << 10).fill(-1);
  #lists = [];

  // Past the last sound's start sits its end, so a sound's length needs no array.
  #find(phones) {
    const mask = this.#slots.length - 1;
    for (let slot = hashOf(phones) & mask; ; slot = (slot + 1) & mask) {
      const i = this.#slots[slot];
      if (i < 0) return { i, slot };
      const from = this.#starts[i];
      if (this.#starts[i + 1] - from !== phones.length) continue;
      let k = 0;
      while (k < phones.length && this.#phones[from + k] === phones[k]) k++;
      if (k === phones.length) return { i, slot };
    }
  }

  add(phones, word) {
    const { i, slot } = this.#find(phones), n = this.#lists.length;
    if (i >= 0) {
      const list = this.#lists[i];
      if (typeof list === 'string') this.#lists[i] = [list, word]; else list.push(word);
      return;
    }
    const from = this.#starts[n], end = from + phones.length;
    this.#phones = grown(this.#phones, end);
    this.#starts = grown(this.#starts, n + 2);
    this.#phones.set(phones, from);
    this.#starts[n + 1] = end;
    this.#slots[slot] = n;
    this.#lists.push(word);
    if (this.#lists.length > this.#slots.length * 0.75) this.#rehash();
  }

  #rehash() {
    const slots = new Int32Array(this.#slots.length * 2).fill(-1), mask = slots.length - 1;
    for (let i = 0; i < this.#lists.length; i++) {
      let slot = hashOf(this.#phones.subarray(this.#starts[i], this.#starts[i + 1])) & mask;
      while (slots[slot] >= 0) slot = (slot + 1) & mask;
      slots[slot] = i;
    }
    this.#slots = slots;
  }

  trim() {
    const n = this.#lists.length;
    this.#phones = this.#phones.slice(0, this.#starts[n]);
    this.#starts = this.#starts.slice(0, n + 1);
    this.#lists = this.#lists.slice();
    return this;
  }

  // The same array every time: a result's rows keep these lists, and the score filter
  // judges each once by identity (executor.js needsPredicate).
  get(phones) {
    const { i } = this.#find(phones);
    if (i < 0) return undefined;
    const list = this.#lists[i];
    return typeof list === 'string' ? (this.#lists[i] = [list]) : list;
  }

  // Priced as if every list had been asked for.
  get bytes() {
    return this.#phones.byteLength + this.#starts.byteLength + this.#slots.byteLength + this.#lists.length * BYTES_PER_LIST;
  }
}
