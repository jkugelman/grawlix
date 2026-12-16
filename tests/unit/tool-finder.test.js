import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTools } from '../../site/src/engine/tool-finder.js';
import { TOOLS } from '../../site/src/engine/tools.js';

test('a blank query lists every tool', () => {
  assert.deepEqual(findTools('  '), Object.keys(TOOLS));
});

test('a name that starts with the query beats one that contains it', () => {
  const hits = findTools('an');
  assert.equal(hits[0], 'anagrams');
  assert.ok(hits.includes('hidden_anagram'));
});

test('favorites lead among names that start alike', () => {
  assert.equal(findTools('r', ['rebus'])[0], 'rebus');
  assert.equal(findTools('r')[0], 'regex');
});

test('with no name matching, the query is read as a description', () => {
  for (const [query, tool] of [['acronym', 'initialisms'], ['remove last letter', 'back_off'], ['words that rhyme', 'rhymes'], ['tautonym', 'repeaters'], ['rotate letters', 'caesar']]) {
    assert.ok(findTools(query).slice(0, 3).includes(tool), `${query}: ${findTools(query)}`);
  }
});

test('nonsense and filler alone find nothing', () => {
  assert.deepEqual(findTools('zzzz'), []);
  assert.deepEqual(findTools('that with'), []);
});
