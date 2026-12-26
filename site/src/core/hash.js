'use strict';

// ─── Text hashing ────────────────────────────────────────────────────────────
// Plain JS, not crypto.subtle: browsers only provide that over HTTPS or on
// localhost, and a phone reaches the dev server by LAN address over HTTP.
// Two 32-bit lanes (cyrb53's mixing, kept to 64 bits) plus the length.

function mixer() {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57, length = 0;
  return {
    mix(text) {
      for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
      }
      length += text.length;
    },
    digest() {
      const a = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      const b = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
      const hex = h => (h >>> 0).toString(16).padStart(8, '0');
      return `${length.toString(16)}-${hex(b)}${hex(a)}`;
    },
  };
}

export function hashText(text) {
  const m = mixer();
  m.mix(text);
  return m.digest();
}

// Many texts as one hash, each ended by a newline so AB+C and A+BC differ.
export function textHasher() {
  const m = mixer();
  return { add(text) { m.mix(text); m.mix('\n'); }, digest: m.digest };
}
