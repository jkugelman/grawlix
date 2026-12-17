'use strict';

import { VOWELS } from '../search.js';

const NON_VOWEL = new RegExp(`[^${VOWELS}]`, 'g');
export const vowelSkeleton = s => (s || '').replace(NON_VOWEL, '');

export default {
  name: 'Vowelcy', icon: '🅰️', category: 'lookalikes',
  desc: 'Same vowels in order; consonants may differ',
  details: "Strip the consonants from both entries and what's left is identical.",
  keywords: 'vowels skeleton consonants',
  examples: [
    { in: 'outhouse', out: ['out of use', 'Toulouse', 'bound volumes'] },
    { in: 'same vowels', out: ['Take On Me', 'game over', 'cakehole'] },
  ],
  params: [{ placeholder: 'entry', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  prepare(params) { return vowelSkeleton(params.entry); },
  run(entry, skeleton, wordlist) {
    if (!skeleton) return true;
    return vowelSkeleton(entry) === skeleton;
  },
  group: {
    key: entry => vowelSkeleton(entry),
    columns: [
      { label: 'Vowels', value: g => g.key.length, firstSort: 'desc' },
    ],
  },
};
