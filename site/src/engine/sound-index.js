'use strict';

import { addBucket, bucketHash, NO_BUCKETS } from './phone-dialect.js';

// ─── Readings by sound ───────────────────────────────────────────────────────
// Readings of one length sit end to end in one string. As an object and a Map key
// apiece they outgrow the prepare-artifact cache, which refuses them silently and
// leaves every query to rebuild the index.

const FLUSH = 1 << 13;
const HASH_SPAN = 2 ** 21;   // hash × HASH_SPAN + slot stays exact in a double

export function soundIndexBuilder() {
  const displays = [], byLength = [];
  return {
    add(display, codes) {
      const entry = displays.push(display) - 1;
      for (const code of codes) {
        const group = byLength[code.length] ??= { text: '', pending: [], entries: [] };
        group.entries.push(entry);
        if (group.pending.push(code) === FLUSH) flush(group);
      }
    },
    finish() {
      const groups = byLength.map((group, length) => {
        flush(group);
        return packGroup(group, length);
      });
      return new SoundIndex(displays, groups);
    },
  };
}

function flush(group) {
  group.text += group.pending.join('');
  group.pending.length = 0;
}

function packGroup({ text, entries }, length) {
  const n = entries.length;
  if (n >= HASH_SPAN) throw new Error(`Too many readings of ${length} sounds to index`);
  const keyed = new Float64Array(n);
  for (let slot = 0; slot < n; slot++) keyed[slot] = bucketHash(text.slice(slot * length, (slot + 1) * length)) * HASH_SPAN + slot;
  keyed.sort();
  return {
    text, entries: Uint32Array.from(entries),
    hashes: Uint32Array.from(keyed, k => Math.floor(k / HASH_SPAN)),
    slots: Uint32Array.from(keyed, k => k % HASH_SPAN),
  };
}

class SoundIndex {
  constructor(displays, groups) {
    this.displays = displays;
    this.groups = groups;
  }

  get bytes() {
    let bytes = 8 * this.displays.length;   // the strings themselves are the corpus's own
    this.groups.forEach(g => { bytes += g.text.length + g.entries.byteLength + g.hashes.byteLength + g.slots.byteLength; });
    return bytes;
  }

  // `choices` holds each sound's possible buckets. Two bucket strings can share a hash,
  // so a caller still checks every reading it's given.
  forBuckets(choices, visit) {
    const group = this.groups[choices.length];
    if (!group) return;
    let hashes = [NO_BUCKETS];
    for (const buckets of choices) hashes = hashes.flatMap(h => buckets.map(b => addBucket(h, b)));
    for (const hash of hashes) {
      for (let k = lowerBound(group.hashes, hash); group.hashes[k] === hash; k++) this.#visit(group, choices.length, group.slots[k], visit);
    }
  }

  forLength(length, visit) {
    const group = this.groups[length];
    if (!group) return;
    for (let slot = 0; slot < group.entries.length; slot++) this.#visit(group, length, slot, visit);
  }

  #visit({ text, entries }, length, slot, visit) {
    visit(this.displays[entries[slot]], text.slice(slot * length, (slot + 1) * length));
  }
}

function lowerBound(sorted, x) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}
