import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GdsCache, ArtifactCache } from '../../site/src/engine/gds-cache.js';

const cacheOf = () => new ArtifactCache(new GdsCache({ maxBytes: 100 }), 'artifact', { minMs: 1000, maxEntryBytes: 100 });

test('an artifact the pool refused or evicted is found while something holds it', () => {
  const cache = cacheOf(), quick = { name: 'quick' }, slow = { name: 'slow' };
  assert.equal(cache.admit('quick', { value: quick, scope: 's' }, 10, () => 5), false);
  assert.deepEqual(cache.peek('quick'), { value: quick, scope: 's' });
  cache.admit('slow', { value: slow }, 2000, () => 60);
  cache.admit('slower', { value: {} }, 90000, () => 60);
  assert.equal(cache.size, 1);
  assert.equal(cache.peek('slow').value, slow);
});

test('a purge, a delete or a clear reaches the artifacts outside the pool', () => {
  const cache = cacheOf(), held = [{}, {}, {}];
  held.forEach((value, i) => cache.admit(`k${i}`, { value, i }, 10, () => 5));
  cache.purge(e => e.i === 0);
  cache.delete('k1');
  assert.deepEqual([0, 1, 2].map(i => cache.peek(`k${i}`)?.i), [undefined, undefined, 2]);
  cache.clear();
  assert.equal(cache.peek('k2'), null);
});

test('a patch hears of every artifact once, pooled or not', () => {
  const cache = cacheOf(), a = {}, b = {};
  cache.admit('a', { value: a }, 10, () => 5);
  cache.admit('b', { value: b }, 5000, () => 5);
  assert.deepEqual([...cache.entries()].map(e => e.value), [a, b]);
});
