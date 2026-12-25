import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCmuDict, setCmuDict } from '../../../site/src/engine/phonetics.js';
import { invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { displayOf } from '../../../site/src/engine/norm.js';
import { rowAtoms } from '../../../site/src/engine/executor.js';
import { makeToolRow, hasAllToggle } from '../../../site/src/engine/tools.js';
import { encodeRow } from '../../../site/src/app/url-codec.js';
import { swapsOf, phrasesOf, replaySwaps } from '../../../site/src/engine/spoonerize.js';
import { run, merged } from './harness.js';

const DICT = {
  LIGHT: 'L AY1 T', RAIN: 'R EY1 N', RIGHT: 'R AY1 T', WRITE: 'R AY1 T', LANE: 'L EY1 N',
  RACE: 'R EY1 S', FAIN: 'F EY1 N', LACE: 'L EY1 S', FIGHT: 'F AY1 T',
  FACE: 'F EY1 S', PAINTING: 'P EY1 N T IH0 NG', PACE: 'P EY1 S', FAINTING: 'F EY1 N T IH0 NG',
  FAT: 'F AE1 T', CAT: 'K AE1 T', THE: 'DH AH0', PEEK: 'P IY1 K', PEAK: 'P IY1 K',
};
async function results(words, dict = DICT) {
  invalidateUnigramCorpus();
  setCmuDict(dict);
  const { rows } = await run(words, [{ tool: 'spoonerisms', params: { match: 'diy' } }]);
  return rows.map((r) => {
    const { wlEntry, highlights } = rowAtoms(r).at(-1), text = displayOf(wlEntry);
    return [text, ...highlights.map((h) => `${text.slice(h.start, h.end)} ${h.kind.at(-1)}`)];
  }).sort();
}

test('an original shows with each new word in one color, whatever its punctuation', async () => {
  assert.deepEqual(await results(['The face-painting!', 'pace', 'fainting']), [['The face-painting!', 'f 1', 'ace 0', 'p 0', 'ainting 1']]);
});

test('an entry has a row for each pair of words that can trade', async () => {
  assert.deepEqual(await results(['light rain face', 'right', 'lane', 'race', 'fain', 'reign', 'lace', 'fight']), [
    ['light rain face', 'l 1', 'ight 0', 'f 0', 'ace 1'],
    ['light rain face', 'l 1', 'ight 0', 'r 0', 'ain 1'],
    ['light rain face', 'r 1', 'ain 0', 'f 0', 'ace 1'],
  ]);
});

test('spellings of one entry each keep their own marks', async () => {
  assert.deepEqual(await results(['light rain', 'LIGHT-RAIN', 'right', 'lane']), [
    ['LIGHT-RAIN', 'L 1', 'IGHT 0', 'R 0', 'AIN 1'], ['light rain', 'l 1', 'ight 0', 'r 0', 'ain 1'],
  ]);
});

test('both new words must be listed', async () => {
  assert.deepEqual(await results(['face painting', 'pace']), []);
});

test('reordered words are no trade', async () => {
  assert.deepEqual(await results(['fat cat', 'fat', 'cat']), []);
});

test('a contraction is no plain word with its letters, and goes unstressed like any other', async () => {
  const dict = parseCmuDict(['well W EH1 L', "we'll W IY1 L", "we'll(2) W IH1 L", 'see S IY1', 'sell S EH1 L', 'we W IY1', 'seal S IY1 L'].join('\n'));
  const words = ['see', 'well', 'sell', 'we', 'seal'];
  assert.deepEqual(await results(["We'll see", ...words], dict), []);
  assert.equal((await results(['well see', ...words], dict)).length, 1);
});

test('identical openings trade nothing', async () => {
  assert.deepEqual(await results(['peek pace', 'peak', 'pace']), []);
});

test('the mode decides whether the row groups, and no ✱ is offered', () => {
  const row = makeToolRow('spoonerisms');
  assert.deepEqual([row.grouped, row.kind()], [false, 'filter']);
  assert.deepEqual(encodeRow(row), ['spoonerisms=diy']);
  row.params = { match: 'strict' };
  assert.deepEqual([row.grouped, row.kind()], [true, 'group']);
  assert.deepEqual(encodeRow(row), ['spoonerisms=strict']);
  assert.equal(hasAllToggle(row.def), false);
});

test('a row reports every word that could be either new one', async () => {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  const { rows } = await run(['light rain', 'right', 'write', 'lane'], [{ tool: 'spoonerisms', params: { match: 'diy' } }]);
  assert.deepEqual(rows.map((r) => r.needs), [[['right', 'write'], ['lane']]]);
});

test('a phrase spelled only with a space is no new word, though its sound is known', async () => {
  const words = ['light rain', 'lane'];
  assert.deepEqual(await results([...words, 'ri ght']), []);
  assert.equal((await results([...words, 'ri ght', 'right'])).length, 1);
});

function phrases(phrase, scores, min = 0) {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  const corpus = merged([{ entry: phrase, score: 50 }, ...Object.entries(scores).map(([entry, score]) => ({ entry, score }))]);
  const entry = corpus.entries.find((e) => displayOf(e) === phrase);
  const lookup = (norms) => corpus.entries.filter((e) => norms.includes(e.norm) && e.score >= min).sort((a, b) => b.score - a.score);
  const [swap] = swapsOf(entry, replaySwaps({ vocab: corpus, cache: { get: () => null } }));
  return phrasesOf(entry, swap, lookup);
}

test('a swap spells out each new phrase, its best-scoring words first', () => {
  const { phrases: found, total } = phrases('The light-rain!', { right: 20, write: 50, lane: 50 });
  assert.deepEqual(found.map((p) => p.text), ['The write-lane!', 'The right-lane!']);
  assert.deepEqual(found[0].ranges.map((r) => [found[0].text.slice(r.start, r.end), r.kind.at(-1)]), [['write', '0'], ['lane', '1']]);
  assert.equal(total, 2);
});

test('the lookup decides which words a phrase can use', () => {
  assert.deepEqual(phrases('light rain', { right: 20, write: 50, lane: 50 }, 50).phrases.map((p) => p.text), ['write lane']);
});
