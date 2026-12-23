'use strict';

import { bestRowForNorm } from '../corpus.js';

// Step by 2: a centered core's length matches the word's parity, so stepping by
// 1 would emit off-center substrings that still pass downstream as dead-center.
export function centeredCores(s) {
  const cores = [];
  for (let k = s.length - 2; k >= 1; k -= 2) {
    const pad = (s.length - k) / 2;
    cores.push(s.slice(pad, pad + k));
  }
  return cores;
}

export default {
  name: 'Dead center', icon: '🎯', category: 'hidden', released: '2026-06-30',
  desc: 'Input sits at the exact center of a longer word',
  details: 'The same number of letters on each side of your word.',
  keywords: 'middle heart core',
  examples: [
    { in: 'dead', out: ['Mau[de Ad]ams'] },
    { in: 'abe', out: ['alph[abe]tize', 'gets [a be]ad on', 'pap[a be]ars'] },
  ],
  params: [{ placeholder: 'entry', norm: true }],
  kind: 'filter', input: 'highlight', output: 'plain',
  isInert: params => !params.entry,
  prepare: params => params.entry,
  run(entry, core, wordlist) {
    if (!core) return true;
    const pad = entry.length - core.length;
    if (pad < 2 || pad % 2 !== 0) return false;
    const start = pad / 2;
    if (entry.slice(start, start + core.length) !== core) return false;
    return [{ start, end: start + core.length, kind: 'search:0' }];
  },
  group: {
    key: entry => centeredCores(entry),
    anchor: (key, wordlist) => bestRowForNorm(wordlist, key),
    anchorLabel: 'Center',
    memberHighlights: (member, key) => {
      const start = (member.length - key.length) / 2;
      return [{ start, end: start + key.length, kind: 'search:0' }];
    },
  },
};
