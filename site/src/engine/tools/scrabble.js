'use strict';

export default {
  name: 'Scrabble', icon: '🧱', category: 'letters', released: '2026-05-23',
  desc: 'Can be spelled with the given tiles',
  details: 'Each letter you type is one tile, used at most once.',
  keywords: 'tiles rack subset spell words with friends',
  examples: [
    { in: 'Scrabble', out: ['clabber', 'braces', 'blares', 'cables', 'blabs'] },
  ],
  params: [{ key: 'tiles', placeholder: 'tiles', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  isInert: params => !params.tiles,
  prepare(params) {
    const bank = new Map();
    for (const ch of params.tiles) bank.set(ch, (bank.get(ch) || 0) + 1);
    return bank;
  },
  run(entry, bank, wordlist) {
    const used = new Map();
    for (const ch of entry) {
      const n = (used.get(ch) || 0) + 1;
      if (n > (bank.get(ch) || 0)) return false;
      used.set(ch, n);
    }
    return true;
  },
};
