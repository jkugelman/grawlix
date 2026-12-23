import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visible, sameVisible, run, rowByFirst } from './harness.js';

const TOOL = 'interrupting_letter';
const find = (entries, entry, letters) => visible(entries, [{ tool: TOOL, params: { entry, letters } }]);
const marks = async (display, entry, letters) => {
  const { rows } = await run([display], [{ tool: TOOL, params: { entry, letters } }]);
  const atom = rowByFirst(rows, display).atoms.at(-1);
  return atom.highlights.map(r => [atom.wlEntry.norm.slice(r.start, r.end), r.kind]);
};

test('finds a puzzle theme by the letters of its message', async () => {
  const theme = {
    angel: 'orange glaze', tinsel: 'vacation selfie', elves: 'she loves me', santa: 'walks and talks',
    star: 'fast car', tree: 'smooth reentry', gift: 'huge if true', cards: 'scared straight', lights: 'legal rights',
  };
  for (const [word, entry] of Object.entries(theme)) {
    assert.deepEqual(await find(Object.values(theme), word, 'good cheer'), [entry]);
  }
});

test('blank letters allow any interruption', async () => {
  sameVisible(await find(['she loves me', 'nine lives', 'relieves'], 'elves', ''), ['she loves me', 'nine lives']);
});

test('letters outside the list are rejected', async () => {
  sameVisible(await find(['she loves me', 'nine lives'], 'elves', 'good cheer'), ['she loves me']);
});

test('the letter must fall strictly inside the word', async () => {
  sameVisible(await find(['elves', 'shelves', 'elvesx', 'ele'], 'elves'), []);
});

test('an entry that is just the interrupted word matches', async () => {
  sameVisible(await find(['eleves', 'elvers'], 'elves'), ['eleves', 'elvers']);
});

test('marks the word in one color and the letter in another', async () => {
  assert.deepEqual(await marks('she loves me', 'elves'),
    [['el', 'search:0'], ['o', 'search:1'], ['ves', 'search:0']]);
});

test('a doubled letter marks one of the pair', async () => {
  assert.deepEqual(await marks('speed', 'sped'),
    [['spe', 'search:0'], ['e', 'search:1'], ['d', 'search:0']]);
  assert.deepEqual(await marks('ballleague', 'ball'),
    [['bal', 'search:0'], ['l', 'search:1'], ['l', 'search:0']]);
});

test('marks every separate match, skipping ones with other letters', async () => {
  const entry = 'nine lives she loves me';
  assert.deepEqual((await marks(entry, 'elves')).filter(m => m[1] === 'search:1').map(m => m[0]), ['i', 'o']);
  assert.deepEqual((await marks(entry, 'elves', 'o')).filter(m => m[1] === 'search:1').map(m => m[0]), ['o']);
});

test('inert below two letters: every entry passes', async () => {
  sameVisible(await find(['ab', 'abc'], 'a', 'x'), ['ab', 'abc']);
});
