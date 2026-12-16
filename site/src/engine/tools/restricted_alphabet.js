'use strict';

export default {
  name: 'Restricted alphabet', icon: '🔡', category: 'bank',
  desc: 'Uses only the given letters',
  example: 'spot → stoop, top, pop',
  params: [{ placeholder: 'letters', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  isInert: params => !params.letters,
  prepare: params => new Set(params.letters),
  run(entry, alphabet, wordlist) {
    for (const ch of entry) if (!alphabet.has(ch)) return false;
    return true;
  },
};
