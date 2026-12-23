'use strict';

export default {
  name: 'Letter bank', icon: '🏦', category: 'letters', released: '2026-05-23',
  desc: 'Only the given letters, each at least once',
  details: 'Every letter you give must appear, and any of them can repeat. No other letters are allowed.',
  keywords: 'repeat letters bank reuse',
  examples: [
    { in: 'hardest', out: ['Death Star', 'hard reset', 'hate-reads'] },
    { in: 'goddess', out: ['good eggs', 'does good'] },
  ],
  params: [{ placeholder: 'letters', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  isInert: params => !params.letters,
  prepare: params => new Set(params.letters),
  run(entry, alphabet, wordlist) {
    if (alphabet.size === 0) return true;
    const present = new Set();
    for (const ch of entry) {
      if (!alphabet.has(ch)) return false;
      present.add(ch);
    }
    return present.size === alphabet.size;
  },
  group: {
    key: entry => [...new Set(entry)].sort().join(''),
    columns: [
      { label: 'Letters', value: g => g.key.length, firstSort: 'desc' },
    ],
  },
};
