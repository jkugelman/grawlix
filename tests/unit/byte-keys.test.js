import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteKeys } from '../../site/src/engine/byte-keys.js';

const key = n => Uint8Array.from(String(n), c => c.charCodeAt(0));

test('keys keep their numbers and bytes as the table grows', () => {
  const keys = new ByteKeys();
  for (let n = 0; n < 5000; n++) assert.equal(keys.add(key(n)), n);
  assert.equal(keys.add(key(42)), 42, 'a repeat keeps its number');
  keys.trim();
  for (let n = 0; n < 5000; n++) {
    assert.equal(keys.find(key(n)), n);
    assert.deepEqual(keys.at(n), key(n));
  }
  assert.equal(keys.find(key(5000)), -1);
  assert.equal(keys.add(key(5000)), 5000, 'and still takes more once trimmed');
  assert.equal(keys.find(new Uint8Array(0)), -1);
});
