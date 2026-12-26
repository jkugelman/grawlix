import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WordSounds } from '../../site/src/engine/word-sounds.js';

test('words are found by sound past every regrowth, and homophones share a list', () => {
  const words = new WordSounds(), all = [];
  for (let i = 0; i < 5000; i++) all.push([[i % 40, (i / 40 | 0) % 40, i / 1600 | 0, ...Array(i % 7).fill(9)], `w${i}`]);
  for (const [phones, word] of all) words.add(phones, word);
  words.add(all[17][0], 'again');
  words.trim();
  for (const [phones, word] of all) assert.deepEqual(words.get(phones), word === 'w17' ? ['w17', 'again'] : [word]);
  assert.equal(words.get([39, 39, 39]), undefined);
  assert.equal(words.get(all[3][0]), words.get(all[3][0]));
});
