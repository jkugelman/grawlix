import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setCmuDict } from '../../../site/src/engine/cmu-dict.js';
import { readAloud } from '../../../site/src/engine/phone-reading.js';
import { skeletonsOf, soundSkeletonsOf } from '../../../site/src/engine/rhyme-keys.js';
import { invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { TOOLS } from '../../../site/src/engine/tools.js';
import { visible, sameVisible, groups, groupSeeds } from './harness.js';

const CMU = {
  RABBIT: ['R AE1 B AH0 T'], PACKET: ['P AE1 K IH0 T'], BIT: ['B IH1 T'], BUT: ['B AH1 T'],
  DON: ['D AA1 N'], DAWN: ['D AO1 N'], CARD: ['K AA1 R D'], CORD: ['K AO1 R D'],
  FELLOW: ['F EH1 L OW0'], FELLA: ['F EH1 L AH0'], BUTTER: ['B AH1 T ER0'], BUTTON: ['B AH1 T AH0 N'],
  HOT: ['HH AA1 T'], DOG: ['D AO1 G'], LOCKJAW: ['L AA1 K JH AO2'], TIRE: ['T AY1 ER0'], SPIRE: ['S P AY1 R'],
  HERO: ['HH IY1 R OW0'], LIVES: ['L AY1 V Z', 'L IH1 V Z'], FIVES: ['F AY1 V Z'], GIVES: ['G IH1 V Z'],
  VETERAN: ['V EH1 T ER0 AH0 N', 'V EH1 T R AH0 N'], ERA: ['EH1 R AH0', 'IH1 R AH0'],
  HAPPY: ['HH AE1 P IY0'], AT: ['AE1 T'], EASE: ['IY1 Z'], CUP: ['K AH1 P'], OF: ['AH1 V'], TEA: ['T IY1'],
  UP: ['AH1 P'], A: ['AH0', 'EY1'], TREE: ['T R IY1'], FAIR: ['F EH1 R'], FED: ['F EH1 D'], MARQUEE: ['M AA0 R K IY1'], PERCEIVE: ['P ER0 S IY1 V'], CAT: ['K AE1 T'], CATS: ['K AE1 T S'], BAT: ['B AE1 T'],
  THE: ['DH AH0', 'DH IY0'], APPLE: ['AE1 P AH0 L'], BE: ['B IY1'],
  ILL: ['IH1 L'], "I'LL": ['AY1 L'], WELL: ['W EH1 L'], "WE'LL": ['W IY1 L'],
};

// Corpus state is module-global; a seeded unigram corpus from another file would
// start spacing out these fixtures.
const seed = () => { invalidateUnigramCorpus(); setCmuDict(CMU); };
const keys = (text, mode, spacing = null) => soundSkeletonsOf(readAloud(text, spacing, skeletonsOf), 'vowels', mode);
const filter = (entry, match) => [{ tool: 'assonance', params: { entry, match } }];

test('a key is every vowel in order, stressed or not', () => {
  seed();
  assert.deepEqual(keys('rabbit', 'strict'), ['AE1 AH0']);
  assert.deepEqual(keys('hot dog', 'strict'), ['AA1 AA1']);
});

test('Loose folds an unstressed reducible vowel to schwa; Strict keeps it', async () => {
  seed();
  assert.deepEqual(keys('rabbit', 'loose'), ['AE1 AX']);
  sameVisible(await visible(['rabbit', 'packet'], filter('rabbit', 'loose')), ['rabbit', 'packet']);
  sameVisible(await visible(['rabbit', 'packet'], filter('rabbit', 'strict')), ['rabbit']);
});

test('Loose reduces an unstressed OW, as Whole rhyme does', async () => {
  seed();
  sameVisible(await visible(['fellow', 'fella'], filter('fellow', 'loose')), ['fellow', 'fella']);
  sameVisible(await visible(['fellow', 'fella'], filter('fellow', 'strict')), ['fellow']);
});

test('Loose keeps an unstressed ER distinct from schwa', async () => {
  seed();
  sameVisible(await visible(['butter', 'button'], filter('butter', 'loose')), ['butter']);
});

test('stressed vowels never fold', async () => {
  seed();
  sameVisible(await visible(['bit', 'but'], filter('bit', 'loose')), ['bit']);
});

test('the cot–caught merger folds AO into AA, except before R', async () => {
  seed();
  sameVisible(await visible(['don', 'dawn'], filter('don', 'strict')), ['don', 'dawn']);
  sameVisible(await visible(['card', 'cord'], filter('card', 'loose')), ['card']);
});

test('the vowel folds against its own coda: HERO keeps its IY', () => {
  seed();
  assert.deepEqual(keys('hero', 'strict'), ['IY1 OW0']);
});

test('AY ER counts one vowel, so TIRE matches SPIRE', async () => {
  seed();
  sameVisible(await visible(['tire', 'spire'], filter('spire')), ['tire', 'spire']);
});

test('a vowel before a coda R is its own vowel: ERA is not VET-ran, FAIR not FED', async () => {
  seed();
  assert.deepEqual(keys('era', 'strict'), ['EHR1 AH0', 'IHR1 AH0']);
  sameVisible(await visible(['veteran', 'era'], filter('era')), ['era']);
  sameVisible(await visible(['fair', 'fed'], filter('fair')), ['fair']);
});

test('Loose hears a reduced vowel before R as ER', async () => {
  seed();
  sameVisible(await visible(['marquee', 'perceive'], filter('marquee', 'loose')), ['marquee', 'perceive']);
  sameVisible(await visible(['marquee', 'perceive'], filter('marquee', 'strict')), ['marquee']);
});

test('stress has to line up: HAPPY is not AT EASE', async () => {
  seed();
  assert.deepEqual(keys('happy', 'loose'), ['AE1 IY0']);
  sameVisible(await visible(['happy', { entry: 'at ease' }], filter('happy')), ['happy']);
});

test('a function word in a phrase is unstressed: CUP OF TEA meets UP A TREE', async () => {
  seed();
  assert.deepEqual(keys('cup of tea', 'loose'), ['AH1 AX IY1']);
  sameVisible(await visible([{ entry: 'cup of tea' }, { entry: 'up a tree' }], filter('cup of tea')),
    ['cup of tea', 'up a tree']);
});

test('a function word on its own keeps its stress', () => {
  seed();
  assert.deepEqual(keys('of', 'loose'), ['AH1']);
});

test('THE is "thee" only before a vowel sound', () => {
  seed();
  assert.deepEqual(keys('the cat', 'strict'), ['AH0 AE1']);
  assert.deepEqual(keys('the apple', 'strict'), ['AH0 AE1 AH0', 'IY0 AE1 AH0']);
});

test('a contraction is unstressed in a phrase, the word with its letters stressed', () => {
  seed();
  assert.deepEqual(keys("I'll be", 'strict'), ['AY0 IY0']);
  assert.deepEqual(keys('ill be', 'strict'), ['IH1 IY0']);
  assert.deepEqual(keys('we’ll be', 'strict'), ['IY0 IY0']);
  assert.deepEqual(keys('illbe', 'strict', { guess: () => ['ill', 'be'] }), ['AY0 IY0', 'IH1 IY0']);
});

test('word breaks are ignored', async () => {
  seed();
  sameVisible(await visible([{ entry: 'hot dog' }, 'lockjaw', 'don'], filter('lockjaw')),
    ['hot dog', 'lockjaw']);
});

test('an entry with an unreadable word has no key', async () => {
  seed();
  assert.deepEqual(keys('hot xyzzy', 'loose'), []);
  sameVisible(await visible(['hot', { entry: 'hot xyzzy' }], filter('xyzzy')), []);
});

test('group mode files a two-pronunciation word under each reading', async () => {
  seed();
  const gs = await groups(['lives', 'fives', 'gives'], [{ tool: 'assonance', grouped: true }]);
  const byKey = Object.fromEntries(gs.map(g => [g.key, groupSeeds(g).sort()]));
  assert.deepEqual(byKey, { AY1: ['fives', 'lives'], IH1: ['gives', 'lives'] });
});


test('the Vowels column counts the key’s vowels', () => {
  const [col] = TOOLS.assonance.group.columns;
  assert.equal(col.label, 'Vowels');
  assert.equal(col.value({ key: 'AE AX IY' }), 3);
});
