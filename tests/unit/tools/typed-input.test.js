import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS } from '../../../site/src/engine/tools.js';
import { setUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { visible, sameVisible, run, rowWords } from './harness.js';

setUnigramCorpus({ hot: -4 });

const CASES = {
  anagrams:            ['Marisa Toméi', ["it's a me, Mario!", 'Mars'], ["it's a me, Mario!"]],
  hidden_anagram:      ['In-Sidé',      ['windiest', 'dog'], ['windiest']],
  letter_bank:         ['S. Pót',       ['stoops', 'top'], ['stoops']],
  restricted_alphabet: ['S. Pót',       ['stoop', 'stoic'], ['stoop']],
  scrabble:            ['Pa-réntal',    ['plane', 'planes'], ['plane']],
  caesar:              ['Ché-ryl',      ['purely', 'surely'], ['purely']],
  cryptogram:          ['Hóng-Kong',    ['Tush Push', 'ping pong'], ['Tush Push']],
  same_consonants:     ['Piñ a',        ['pane', 'paw'], ['pane']],
  same_vowels:         ['Ca-fé',        ['make', 'mat'], ['make']],
  kangaroos:           ['Kán ga',       ['milk and sugar', 'milk'], ['milk and sugar']],
  joeys:               ["Jóke's on you", ['joey', 'jokes on you', 'zebra'], ['joey']],
  weave:               ['Wál-let',      ['wallet', 'socks', 'wall sockets'], [['wall sockets', 'wallet', 'socks']]],
  initialisms:         ['H. Ó. T.',     ['Helen of Troy', 'Helen'], ['Helen of Troy']],
  dead_center:         ['Á-be',         ['alphabetize', 'abet'], ['alphabetize']],
  bookends:            ['Bó ok',        ['Babadook', 'book'], ['Babadook']],
  interrupting_letter: ['Él-ves',       ['she loves me', 'elves'], ['she loves me'], { letters: 'G. Oó' }],
  changed_letter:      ['Té-xas',       ['not exactly', 'Texas'], ['not exactly'], { letters: 'Ç !' }],
  rebus:               ['B-ús',         ["I'm busy"], ["I'm Ⓑy"], { symbol: ['Ⓑ'] }],
  remove:              ['É-x',          ['exam', 'am'], [['exam', 'am']]],
};

const wordsOf = row => (row.chains ? row.chains.map(c => rowWords(c)) : rowWords(row));

for (const [tool, [typed, entries, expected, extra]] of Object.entries(CASES)) {
  test(`${tool}: reads the letters out of typed text`, async () => {
    const p = TOOLS[tool].params[0];
    const params = { [p.key]: p.repeat ? [typed] : typed, ...extra };
    sameVisible((await run(entries, [{ tool, params }])).rows.map(wordsOf), expected);
  });
}

test('typed text with no letters in it is the same as a blank input', async () => {
  for (const tool of Object.keys(CASES).filter(t => t !== 'weave')) {
    const p = TOOLS[tool].params[0];
    const params = { [p.key]: p.repeat ? ['– !'] : '– !', ...CASES[tool][3] };
    sameVisible(await visible(['cat', 'dog'], [{ tool, params }]), ['cat', 'dog']);
  }
});

test('every text param matches on letters alone, or is listed as reading more', () => {
  const other = Object.entries(TOOLS).flatMap(([tool, def]) => def.params
    .filter(p => !p.type && !p.norm).map(p => `${tool}/${p.key}`));
  assert.deepEqual(other.sort(), [
    'assonance/entry', 'back_off/pattern', 'consonance/entry', 'head_off/pattern',
    'phone_search/entry', 'phone_search/replace', 'rebus/symbol', 'regex/pattern',
    'regex/replace', 'rhymes/entry', 'search/pattern', 'search/replace', 'spoonerisms/entry',
    'twins/entry', 'umiaq/query',
  ], 'Flag a param that holds only letters `norm: true`; list one whose spaces or symbols matter.');
});
