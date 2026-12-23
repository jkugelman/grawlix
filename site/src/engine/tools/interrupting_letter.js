'use strict';

import { ODD_LETTERS_PARAM, isOddLetterInert, prepareOddLetter, markOddLetters } from './shared.js';

function interruptedAt(entry, word, start) {
  let i = 0;
  while (i < word.length - 1 && entry[start + i] === word[i]) i++;
  return i > 0 && entry.startsWith(word.slice(i), start + i + 1)
    ? start + i : -1;
}

export default {
  name: 'Interrupting letter', shortName: 'Interrupting', icon: '🐮', category: 'hidden', released: '2026-12-23',
  desc: 'Words containing the input with one extra letter inside it',
  details: 'Fill in Letters to allow only certain interruptions, such as a meta answer you want to spell.',
  keywords: 'interrupted insert inserted added extra split contains',
  examples: [
    { in: 'pig', out: ['Olym[pi][1:c] [g]old'] },
    { in: 'hen', out: ['T[he] [1:O][n]ion'] },
    { in: 'horse', out: ['muc[h] [1:w][orse]'] },
  ],
  params: [{ placeholder: 'entry', norm: true }, ODD_LETTERS_PARAM],
  kind: 'filter', input: 'highlight', output: 'plain',
  isInert: isOddLetterInert,
  prepare: prepareOddLetter,
  run: (entry, { word, letters }) =>
    markOddLetters(entry, word.length + 1, letters, start => interruptedAt(entry, word, start)),
};
