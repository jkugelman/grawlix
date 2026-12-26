import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setCmuDict } from '../../../site/src/engine/cmu-dict.js';
import { readAloud } from '../../../site/src/engine/phone-reading.js';
import { skeletonsOf, soundSkeletonsOf } from '../../../site/src/engine/rhyme-keys.js';
import { invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { TOOLS } from '../../../site/src/engine/tools.js';
import { visible, sameVisible, groups, groupSeeds } from './harness.js';

const CMU = {
  BAD: ['B AE1 D'], PAT: ['P AE1 T'], PIT: ['P IH1 T'], BIT: ['B IH1 T'],
  I: ['AY1'], SAID: ['S EH1 D'], NO: ['N OW1'], SO: ['S OW1'], DONE: ['D AH1 N'],
  BIRD: ['B ER1 D'], BRED: ['B R EH1 D'], BUD: ['B AH1 D'],
  LADDER: ['L AE1 D ER0'], LATTER: ['L AE1 T ER0'], THIGH: ['TH AY1'], THY: ['DH AY1'],
  OH: ['OW1'], OWE: ['OW1'], LIVES: ['L AY1 V Z', 'L IH1 V Z'], LEAVES: ['L IY1 V Z'],

};

const seed = () => { invalidateUnigramCorpus(); setCmuDict(CMU); };
const keys = (text, mode) => soundSkeletonsOf(readAloud(text, null, skeletonsOf), 'consonants', mode);
const filter = (entry, match) => [{ tool: 'consonance', params: { entry, match } }];

test('a key is every consonant in order, across word breaks', async () => {
  seed();
  assert.deepEqual(keys('i said no', 'strict'), ['S D N']);
  sameVisible(await visible([{ entry: 'i said no' }, { entry: 'so done' }, 'bad'], filter('so done')),
    ['i said no', 'so done']);
});

test('vowels are free', async () => {
  seed();
  sameVisible(await visible(['pat', 'pit', 'bad'], filter('pat', 'strict')), ['pat', 'pit']);
});

test('Loose merges a voicing pair; Strict keeps it apart', async () => {
  seed();
  assert.deepEqual(keys('bad', 'loose'), ['P T']);
  sameVisible(await visible(['bad', 'pat', 'bit'], filter('bad', 'loose')), ['bad', 'pat', 'bit']);
  sameVisible(await visible(['bad', 'pat', 'bit'], filter('bad', 'strict')), ['bad']);
  sameVisible(await visible(['thigh', 'thy'], filter('thy', 'loose')), ['thigh', 'thy']);
  sameVisible(await visible(['thigh', 'thy'], filter('thy', 'strict')), ['thy']);
});

test('ER carries an R: BIRD meets BRED, not BUD', async () => {
  seed();
  assert.deepEqual(keys('bird', 'strict'), ['B R D']);
  sameVisible(await visible(['bird', 'bred', 'bud'], filter('bird', 'strict')), ['bird', 'bred']);
});

test('Strict hears no flap: LATTER is not LADDER', async () => {
  seed();
  sameVisible(await visible(['ladder', 'latter'], filter('ladder', 'strict')), ['ladder']);
  sameVisible(await visible(['ladder', 'latter'], filter('ladder', 'loose')), ['ladder', 'latter']);
});

test('an entry with no consonants has no key', async () => {
  seed();
  assert.deepEqual(keys('oh', 'loose'), []);
  sameVisible(await visible(['oh', 'owe', 'bad'], filter('oh')), []);
  assert.deepEqual(await groups(['oh', 'owe'], [{ tool: 'consonance', grouped: true }]), []);
});

test('group mode files a two-pronunciation word under each reading', async () => {
  seed();
  const gs = await groups(['lives', 'leaves'], [{ tool: 'consonance', grouped: true, params: { match: 'strict' } }]);
  assert.deepEqual(gs.map(g => [g.key, groupSeeds(g).sort()]), [['L V Z', ['leaves', 'lives']]]);
});


test('the Consonants column counts the key’s consonants', () => {
  const [col] = TOOLS.consonance.group.columns;
  assert.equal(col.label, 'Consonants');
  assert.equal(col.value({ key: 'S D N' }), 3);
});
