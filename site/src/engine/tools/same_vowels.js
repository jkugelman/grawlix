'use strict';

import { VOWELS } from '../search.js';

const NON_VOWEL = new RegExp(`[^${VOWELS}]`, 'g');
export const vowelSkeleton = s => (s || '').replace(NON_VOWEL, '');

export default {
  name: 'Same vowels', icon: '🅰️', category: 'lookalikes', released: '2026-05-23',
  desc: 'Same vowels in order; consonants may differ',
  keywords: 'vowelcy skeleton consonants',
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
