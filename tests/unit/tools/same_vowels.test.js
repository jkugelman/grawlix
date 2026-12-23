import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visible, sameVisible, groups, groupSeeds } from './harness.js';

test('matches entries sharing the same vowel sequence in order', async () => {
  sameVisible(await visible(['poem', 'node', 'hole', 'zone', 'peel', 'code'],
    [{ tool: 'same_vowels', params: { entry: 'POEM' } }]),
    ['code', 'hole', 'node', 'poem', 'zone']);
});

test('vowel order matters — same vowels in a different order do not match', async () => {
  sameVisible(await visible(['tails', 'tials', 'pains'],
    [{ tool: 'same_vowels', params: { entry: 'TAILS' } }]),
    ['pains', 'tails']);
});

test('Y counts as a vowel — CRY has skeleton Y and filters out non-Y entries', async () => {
  sameVisible(await visible(['cry', 'try', 'cat'],
    [{ tool: 'same_vowels', params: { entry: 'CRY' } }]),
    ['cry', 'try']);
});

test('empty param is inert — the full merged view passes through', async () => {
  sameVisible(await visible(['cat', 'dog'],
    [{ tool: 'same_vowels', params: { entry: '' } }]),
    ['cat', 'dog']);
});

test('grouped: clusters entries by vowel sequence', async () => {
  const gs = await groups(['poem', 'node', 'hole', 'cat', 'bar'],
    [{ tool: 'same_vowels', grouped: true }]);
  assert.deepEqual(gs.map(g => groupSeeds(g).sort()).sort(),
    [['bar', 'cat'], ['hole', 'node', 'poem']]);
});
