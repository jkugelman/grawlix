'use strict';

import { CONSONANTS } from '../search.js';

const NON_CONSONANT = new RegExp(`[^${CONSONANTS}]`, 'g');
export const consonantSkeleton = s => (s || '').replace(NON_CONSONANT, '');

export default {
  name: 'Consonantcy', icon: '🅱️', category: 'lookalikes',
  desc: 'Same consonants in order; vowels may differ',
  details: "Strip the vowels from both entries and what's left is identical.",
  keywords: 'consonants skeleton vowels',
  examples: [
    { in: 'pro sports', out: ['poor spirits'] },
    { in: 'contrails', out: ['Central Asia'] },
    { in: 'spray tan', out: ['soy protein'] },
    { in: 'Ariana Grande', out: ['orange rind'] },
    { in: 'barbells', out: ['beer bellies'] },
  ],
  params: [{ placeholder: 'entry', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  prepare(params) { return consonantSkeleton(params.entry); },
  run(entry, skeleton, wordlist) {
    if (!skeleton) return true;
    return consonantSkeleton(entry) === skeleton;
  },
  group: {
    key: entry => consonantSkeleton(entry),
    columns: [
      { label: 'Consonants', value: g => g.key.length, firstSort: 'desc' },
    ],
  },
};
