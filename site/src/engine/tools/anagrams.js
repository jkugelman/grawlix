'use strict';

import { sortLetters } from './shared.js';

export default {
  name: 'Anagrams', icon: '🔀', category: 'letters', released: '2026-05-13',
  desc: 'Same letters, rearranged',
  details: 'Uses every letter exactly once. Show all sorts the whole wordlist into anagram sets.',
  keywords: 'rearrange scramble mix jumble letters',
  examples: [
    { in: 'elvis', out: ['lives', "Levi's"] },
    { in: 'omigod', out: ["I'm good"] },
    { in: 'Marisa Tomei', out: ["it's a me, Mario!"] },
  ],
  params: [{ placeholder: 'entry', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  prepare(params) { return sortLetters(params.entry); },
  run(entry, target, wordlist) {
    if (!target) return true;
    return sortLetters(entry) === target;
  },
  group: {
    key: entry => sortLetters(entry),
    columns: [
      { label: 'Letters', value: g => g.key.length, firstSort: 'desc' },
    ],
  },
};
