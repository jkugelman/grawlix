'use strict';

import { ODD_LETTERS_PARAM, isOddLetterInert, prepareOddLetter, markOddLetters } from './shared.js';

function changedAt(entry, word, start) {
  let at = -1;
  for (let i = 0; i < word.length; i++) {
    if (entry[start + i] === word[i]) continue;
    if (at >= 0) return -1;
    at = start + i;
  }
  return at;
}

export default {
  name: 'Changed letter', shortName: 'Changed', icon: '🦎', category: 'hidden', released: '2026-12-23',
  desc: 'Words containing the input with one letter changed',
  details: 'Fill in Letters to allow only certain new letters, such as a meta answer you want to spell.',
  keywords: 'substitute substitution replace swap different wrong misspelled typo contains',
  examples: [
    { in: 'texas', out: ['no[t exa][1:c]tly', 'whi[te][1:w][as]h'] },
    { in: 'vermont', out: ['Den[ver M][1:i][nt]', 'dry [vermo][1:u][t]h'] },
    { in: 'idaho', out: ['cand[id] [1:p][ho]to', 'd[id a] [1:s][o]lid'] },
  ],
  params: [{ placeholder: 'entry', norm: true }, ODD_LETTERS_PARAM],
  kind: 'filter', input: 'highlight', output: 'plain',
  isInert: isOddLetterInert,
  prepare: prepareOddLetter,
  run: (entry, { word, letters }) =>
    markOddLetters(entry, word.length, letters, start => changedAt(entry, word, start)),
};
