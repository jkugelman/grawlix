'use strict';

// ─── Numbered byte strings ───────────────────────────────────────────────────
// Numbers each distinct run of bytes from 0 in the order added: a hash table over one
// byte array, in a fraction of the memory of a Map keyed by strings.

export const hashOf = (bytes) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h ^ (h >>> 15)) >>> 0;
};

export const grown = (array, need) => {
  if (need <= array.length) return array;
  const bigger = new array.constructor(Math.max(need, array.length * 2));
  bigger.set(array);
  return bigger;
};

export class ByteKeys {
  #bytes = new Uint8Array(1 << 12);
  #starts = new Uint32Array(1 << 10);   // one more than `size`: each key ends where the next starts
  #slots = new Int32Array(1 << 10).fill(-1);
  size = 0;

  #slotOf(key) {
    const mask = this.#slots.length - 1;
    for (let slot = hashOf(key) & mask; ; slot = (slot + 1) & mask) {
      const id = this.#slots[slot];
      if (id < 0) return slot;
      const from = this.#starts[id];
      if (this.#starts[id + 1] - from !== key.length) continue;
      let k = 0;
      while (k < key.length && this.#bytes[from + k] === key[k]) k++;
      if (k === key.length) return slot;
    }
  }

  find(key) { return this.#slots[this.#slotOf(key)]; }

  add(key) {
    const slot = this.#slotOf(key);
    if (this.#slots[slot] >= 0) return this.#slots[slot];
    const id = this.size++, from = this.#starts[id], end = from + key.length;
    this.#bytes = grown(this.#bytes, end);
    this.#starts = grown(this.#starts, id + 2);
    this.#bytes.set(key, from);
    this.#starts[id + 1] = end;
    this.#slots[slot] = id;
    if (this.size > this.#slots.length * 0.75) this.#rehash();
    return id;
  }

  // A view, good until the next `add`.
  at(id) { return this.#bytes.subarray(this.#starts[id], this.#starts[id + 1]); }

  #rehash() {
    const slots = new Int32Array(this.#slots.length * 2).fill(-1), mask = slots.length - 1;
    for (let id = 0; id < this.size; id++) {
      let slot = hashOf(this.at(id)) & mask;
      while (slots[slot] >= 0) slot = (slot + 1) & mask;
      slots[slot] = id;
    }
    this.#slots = slots;
  }

  trim() {
    this.#bytes = this.#bytes.slice(0, this.#starts[this.size]);
    this.#starts = this.#starts.slice(0, this.size + 1);
  }

  get bytes() { return this.#bytes.byteLength + this.#starts.byteLength + this.#slots.byteLength; }
}
