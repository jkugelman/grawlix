'use strict';

import { reverseString } from './shared.js';

export default {
  name: 'Palindromes', icon: '🪞', category: 'curiosities', released: '2026-05-19',
  desc: 'Read the same forwards and back',
  details: "Spaces and punctuation don't count.",
  keywords: 'mirror reverse backwards symmetric',
  examples: [
    { out: ['racecar', 'kayak', 'I did, did I?', 'Aoxomoxoa', 'deified'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) { return entry === reverseString(entry); },
};
