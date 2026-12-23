'use strict';

export default {
  name: 'Restricted alphabet', icon: '🔡', category: 'letters', released: '2026-05-23',
  desc: 'Uses only the given letters',
  details: "Like Letter bank, but you needn't use every letter. Good for mini themes such as entries made only of musical notes.",
  keywords: 'limited subset letters only',
  examples: [
    { in: 'spot', out: ['stoop', 'top', 'pop', 'too-too', 'Otto', 'pop-pop'] },
  ],
  params: [{ placeholder: 'letters', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  isInert: params => !params.letters,
  prepare: params => new Set(params.letters),
  run(entry, alphabet, wordlist) {
    for (const ch of entry) if (!alphabet.has(ch)) return false;
    return true;
  },
};
