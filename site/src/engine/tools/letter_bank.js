'use strict';

export default {
  name: 'Letter bank', icon: '🏦', category: 'bank',
  desc: 'Only the given letters, each at least once',
  example: 'spot → stoops, tops, postop',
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
      { label: 'Letters', value: g => g.key.length },
    ],
  },
};
