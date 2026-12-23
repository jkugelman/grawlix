'use strict';

import { sortLetters } from './shared.js';

export default {
  name: 'Neckouts', icon: '🦒', category: 'curiosities', released: '2026-05-25',
  desc: 'Left and right halves are anagrams',
  keywords: 'anagram halves balanced',
  examples: [
    { out: ["stuck one's neck out", 'demo mode', 'let it lie', 'intestines', 'legal age', 'teammate'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    const n = entry.length;
    if (n < 2 || n % 2 !== 0) return false;
    const half = n / 2;
    const left = entry.slice(0, half);
    const right = entry.slice(half);
    if (left === right) return false;
    return sortLetters(left) === sortLetters(right);
  },
};
