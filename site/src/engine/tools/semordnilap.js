'use strict';

import { reverseString } from './shared.js';

export default {
  name: 'Semordnilap', icon: '⬅️', category: 'curiosities', released: '2026-05-14',
  desc: 'Reverse to get a different word',
  details: 'Every row pairs an entry with its reversal.',
  keywords: 'reverse backwards mirror flip',
  exampleArrow: '↔',
  examples: [
    { in: 'stressed', out: ['desserts'] },
    { in: 'palindromes', out: ['semordnilap'] },
    { in: 'Alucard', out: ['Dracula'] },
    { in: 'Manet', out: ['ten a.m.'] },
    { in: 'Obecalp', out: ['placebo'] },
    { in: 'loots', out: ['stool'] },
  ],
  params: [],
  kind: 'transform', input: 'plain', output: 'plain',
  glyph: () => '→',
  run(entry, params, wordlist) {
    // Bidirectional emit — a row whenever the reverse is also an entry, in
    // both directions. The post-executor `unify` pass collapses
    // the matched mirror pair into one row with a ↔ glyph; a downstream
    // transform breaks the symmetry and the two directions stay separate.
    // Palindromes are skipped — reversing them yields the same word.
    const reversed = reverseString(entry);
    if (reversed === entry) return [];
    if (!wordlist.norms.has(reversed)) return [];
    return [{ entry: reversed }];
  },
};
