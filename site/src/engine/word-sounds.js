'use strict';

import { ByteKeys } from './byte-keys.js';

// ─── Words by sound ──────────────────────────────────────────────────────────
// Which words say a run of phones. Sounds are phone numbers under 256.

const BYTES_PER_LIST = 48;

export class WordSounds {
  #sounds = new ByteKeys();
  #lists = [];

  add(phones, word) {
    const id = this.#sounds.add(phones), list = this.#lists[id];
    if (list === undefined) this.#lists.push(word);
    else if (typeof list === 'string') this.#lists[id] = [list, word];
    else list.push(word);
  }

  trim() {
    this.#sounds.trim();
    this.#lists = this.#lists.slice();
    return this;
  }

  // The same array every time: a result's rows keep these lists, and the score filter
  // judges each once by identity (executor.js needsPredicate).
  get(phones) {
    const id = this.#sounds.find(phones);
    if (id < 0) return undefined;
    const list = this.#lists[id];
    return typeof list === 'string' ? (this.#lists[id] = [list]) : list;
  }

  // Priced as if every list had been asked for.
  get bytes() { return this.#sounds.bytes + this.#lists.length * BYTES_PER_LIST; }
}
