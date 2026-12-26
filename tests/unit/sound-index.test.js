import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soundIndexBuilder } from '../../site/src/engine/sound-index.js';
import { bucketsOfSet } from '../../site/src/engine/phone-dialect.js';
import { codeOf } from '../../site/src/engine/phones.js';

const code = pron => pron.split(' ').map(codeOf).join('');
const buckets = (...sets) => sets.map(names => bucketsOfSet(new Set(names.split(' ').map(codeOf))));

function build(words) {
  const builder = soundIndexBuilder();
  for (const [display, ...prons] of words) builder.add(display, new Set(prons.map(code)));
  return builder.finish();
}
const found = (index, method, arg) => {
  const out = [];
  index[method](arg, (display, c) => out.push([display, c]));
  return out;
};

const WORDS = [['bat', 'B AE1 T'], ['bad', 'B AE1 D'], ['Bette', 'B EH1 T', 'B EH1 T IY0'], ['cat', 'K AE1 T'], ['I', 'AY1']];

test('a lookup finds each reading in its buckets, in the order added', () => {
  const index = build(WORDS);
  assert.deepEqual(found(index, 'forBuckets', buckets('B', 'AE1', 'T')),
    [['bat', code('B AE1 T')], ['bad', code('B AE1 D')], ['Bette', code('B EH1 T')]]);
  assert.deepEqual(found(index, 'forBuckets', buckets('K B', 'AE1', 'T')).map(([d]) => d), ['cat', 'bat', 'bad', 'Bette']);
  assert.deepEqual(found(index, 'forBuckets', buckets('S', 'AE1', 'T')), []);
  assert.deepEqual(found(index, 'forBuckets', buckets('S', 'S', 'S', 'S', 'S', 'S')), []);
});

test('a scan by length finds every reading that long', () => {
  const index = build(WORDS);
  assert.deepEqual(found(index, 'forLength', 3).map(([d]) => d), ['bat', 'bad', 'Bette', 'cat']);
  assert.deepEqual(found(index, 'forLength', 4), [['Bette', code('B EH1 T IY0')]]);
  assert.deepEqual(found(index, 'forLength', 9), []);
});

test('sounds take one byte each, or the index doubles', () => {
  assert.ok([...code('ZH UW2 AA0 B')].every(c => c.charCodeAt(0) < 256));
});
