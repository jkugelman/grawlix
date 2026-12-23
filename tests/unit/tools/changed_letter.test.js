import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visible, sameVisible, run, rowByFirst } from './harness.js';

const TOOL = 'changed_letter';
const find = (entries, entry, letters) => visible(entries, [{ tool: TOOL, params: { entry, letters } }]);
const marks = async (display, entry, letters) => {
  const { rows } = await run([display], [{ tool: TOOL, params: { entry, letters } }]);
  const atom = rowByFirst(rows, display).atoms.at(-1);
  return atom.highlights.map(r => [atom.wlEntry.norm.slice(r.start, r.end), r.kind]);
};

test('finds a puzzle theme by the letters of its message', async () => {
  const theme = {
    ohio: "ooh I'm so scared", vermont: 'Denver Mint', maryland: 'Mars lander', idaho: 'flip a house',
    maine: 'drum lines', utah: 'what a hoot', texas: 'not exactly', iowa: 'I owe you one', nevada: 'gained a day',
  };
  for (const [word, entry] of Object.entries(theme)) {
    assert.deepEqual(await find([entry], word, 'misplaced'), [entry]);
  }
});

test('blank letters allow any change; a list restricts the new letter', async () => {
  const entries = ['not exactly', 'whitewash'];
  sameVisible(await find(entries, 'texas'), entries);
  sameVisible(await find(entries, 'texas', 'c'), ['not exactly']);
  sameVisible(await find(entries, 'texas', 's'), []);
});

test('needs exactly one change', async () => {
  sameVisible(await find(['Texas', 'texts', 'tests', 'texa'], 'texas'), ['texts']);
});

test('marks the word in one color and the new letter in another', async () => {
  assert.deepEqual(await marks('whitewash', 'texas'),
    [['te', 'search:0'], ['w', 'search:1'], ['as', 'search:0']]);
});

test('the first and last letters can change', async () => {
  assert.deepEqual(await marks('what a hoot', 'utah'), [['a', 'search:1'], ['tah', 'search:0']]);
  assert.deepEqual(await marks('not exactly', 'texas'), [['texa', 'search:0'], ['c', 'search:1']]);
});

test('overlapping matches mark only the first', async () => {
  assert.deepEqual(await marks('abcb', 'ab', 'c'), [['c', 'search:1'], ['b', 'search:0']]);
  assert.deepEqual(await marks('axb', 'ab'), [['a', 'search:0'], ['x', 'search:1']]);
});

test('inert below two letters: every entry passes', async () => {
  sameVisible(await find(['ab', 'abc'], 'a', 'x'), ['ab', 'abc']);
});
