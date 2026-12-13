import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeToolRow } from '../../../site/src/engine/tools.js';
import { executePipeline } from '../../../site/src/engine/executor.js';
import { setUnigramCorpus, invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { merged, run, rowWords, highlightTexts } from './harness.js';

const lanesOf = rows => rows.map(g => g.chains.map(rowWords).join(' | ')).sort();

async function dates(specs, params, opts) {
  const res = await run(specs, [{ tool: 'double_date', params }], opts);
  assert.equal(res.laneKind, 'record');
  return lanesOf(res.rows);
}

async function withCorpus(freqs, fn) {
  setUnigramCorpus(freqs);
  try { return await fn(); } finally { invalidateUnigramCorpus(); }
}

const HOUSE = ['green light', 'greenhouse', 'lighthouse', 'boat party', 'houseboat', 'house party',
  'work light', 'housework', 'power boat', 'powerhouse'];

test('each side is set independently, all four ways', async () => {
  const ask = (a, b) => dates(HOUSE, { first: 'house', 'first-side': a, 'second-side': b });
  assert.deepEqual(await ask('after', 'after'), ['green light | greenhouse | lighthouse']);
  assert.deepEqual(await ask('before', 'before'), ['boat party | houseboat | house party']);
  assert.deepEqual(await ask('before', 'after'), ['work light | housework | lighthouse']);
  assert.deepEqual(await ask('after', 'before'), ['power boat | powerhouse | houseboat']);
});

test('the two words can have different partners, matched in order', async () => {
  const list = ['fast food', 'fastball', 'food chain'];
  assert.deepEqual(await dates(list, { first: 'ball', second: 'chain' }), ['fast food | fastball | food chain']);
  assert.deepEqual(await dates(list, { first: 'chain', second: 'ball' }), []);
});

test('a blank partner borrows the other, whichever box is filled', async () => {
  const expected = ['green light | greenhouse | lighthouse'];
  assert.deepEqual(await dates(HOUSE, { first: 'house', second: ' ' }), expected);
  assert.deepEqual(await dates(HOUSE, { second: 'house' }), expected);
});

test('a term is inert only when neither box holds a letter', () => {
  assert.equal(makeToolRow('double_date', {}).isInert(), true);
  assert.equal(makeToolRow('double_date', { first: ' - ' }).isInert(), true);
  assert.equal(makeToolRow('double_date', { second: 'x' }).isInert(), false);
});

test('terms and compounds ignore case, spaces, and punctuation', async () => {
  assert.deepEqual(await dates(['Safe Light', 'SAFE HOUSE', 'light-house'], { first: ' House' }),
    ['Safe Light | SAFE HOUSE | light-house']);
});

test('only two-word phrases count', async () => {
  assert.deepEqual(await dates(['go green light', 'greenlight', 'greenhouse', 'lighthouse', 'go greenhouse'], { first: 'house' }), []);
});

test('a spaced compound must break where the word meets its partner', async () => {
  assert.deepEqual(await dates(['no any', 'now here', 'anywhere'], { first: 'where' }), []);
  assert.deepEqual(await dates(['no any', 'nowhere', 'anywhere'], { first: 'where' }), ['no any | nowhere | anywhere']);
});

test('a phrase is never one of its own compounds', async () => {
  assert.deepEqual(await dates(['fast food', 'food chain'], { first: 'food', second: 'chain' }), []);
});

test('a repeated word can use the same compound twice', async () => {
  const list = ['chop-chop', 'chophouse', 'chopstick'];
  assert.deepEqual(await dates(list, { first: 'house' }), ['chop-chop | chophouse | chophouse']);
  assert.deepEqual(await dates(list, { first: 'house', second: 'stick' }), ['chop-chop | chophouse | chopstick']);
});

test('a word plus a suffix is not a compound', async () => {
  for (const first of ['s', 'es', 'd', 'ed', 'ing', 'r', 'er', 'ers', 'y', 'ly', 'ness', 'able']) {
    const list = ['role model', `role${first}`, `model${first}`];
    assert.deepEqual(await dates(list, { first }), [], first);
    assert.equal((await dates(['role model', `${first}role`, `${first}model`],
      { first, 'first-side': 'before', 'second-side': 'before' })).length, 1, first);
  }
});

test('RE and UN before a word need a space, since a hyphen still makes a prefix', async () => {
  const ask = (list, first) => dates(list, { first, 'first-side': 'before', 'second-side': 'before' });
  assert.deepEqual(await ask(['buried alive', 'unburied', 'un-alive'], 'un'), []);
  assert.deepEqual(await ask(['add view', 're-add', 'review'], 're'), []);
  assert.deepEqual(await ask(['day member', 'UN Day', 'U.N. member'], 'un'), ['day member | UN Day | U.N. member']);
});

test('the article A is not a partner, but a joined or capital A is', async () => {
  const ask = list => dates(list, { first: 'a', 'first-side': 'before', 'second-side': 'before' });
  assert.deepEqual(await ask(['nose drive', 'a nose', 'A drive']), []);
  assert.deepEqual(await ask(['nose drive', 'a nose', 'anose', 'a drive', 'A drive']), ['nose drive | anose | A drive']);
});

test('a suffix set off as its own word is a compound', async () => {
  assert.deepEqual(await dates(['role model', 'Role S', 'models', 'Model S'], { first: 's' }), ['role model | Role S | Model S']);
  assert.deepEqual(await dates(['sex op', 'sex ed', 'op-ed'], { first: 'ed' }), ['sex op | sex ed | op-ed']);
});

test('a partner of S before a word counts, joined or not', async () => {
  assert.deepEqual(await dates(['tier list', 'S-tier', 'slist'], { first: 's', 'first-side': 'before', 'second-side': 'before' }),
    ['tier list | S-tier | slist']);
});

test('an unspaced phrase is read by the segmenter; a one-word entry is not a phrase', async () => {
  const list = ['greenlight', 'greenhouse', 'lighthouse'];
  const freqs = { green: -3, light: -3, house: -3, greenhouse: -4, lighthouse: -4 };
  await withCorpus(freqs, async () => {
    assert.deepEqual(await dates([...list, 'green', 'light', 'house'], { first: 'house' }),
      ['greenlight | greenhouse | lighthouse']);
  });
  await withCorpus({ ...freqs, greenlight: -1 }, async () => {
    assert.deepEqual(await dates([...list, 'green', 'light', 'house'], { first: 'house' }), []);
  });
});

test('a phrase listed spaced and unspaced is one row, spelled with its space', async () => {
  await withCorpus({ green: -3, light: -3, house: -3 }, async () => {
    assert.deepEqual(await dates([{ entry: 'greenlight', score: 90 }, { entry: 'green light', score: 10 },
      'greenhouse', 'lighthouse', 'green', 'light', 'house'], { first: 'house' }),
    ['green light | greenhouse | lighthouse']);
  });
});

test('compounds come from the selected wordlist', async () => {
  assert.deepEqual(await dates(['green light', 'greenhouse'], { first: 'house' },
    { vocab: ['green light', 'greenhouse', 'lighthouse'] }), []);
});

test('a filter above narrows the phrases, not their compounds', async () => {
  const { rows } = await run(HOUSE, [
    { tool: 'search', params: { pattern: '* light' } },
    { tool: 'double_date', params: { first: 'house' } },
  ]);
  assert.deepEqual(lanesOf(rows), ['green light | greenhouse | lighthouse']);
});

test('each word keeps one color in the phrase and its compound', async () => {
  const { rows } = await run(HOUSE, [{ tool: 'double_date', params: { first: 'house', 'first-side': 'before' } }]);
  const [phrase, one, two] = rows[0].chains.map(c => c.atoms[0]);
  assert.deepEqual([phrase, one, two].map(highlightTexts), [['work', 'light'], ['work'], ['light']]);
  assert.equal(phrase.highlights[0].kind, one.highlights[0].kind);
  assert.equal(phrase.highlights[1].kind, two.highlights[0].kind);
  assert.notEqual(one.highlights[0].kind, two.highlights[0].kind);
});

test('a streamed run emits the rows it returns', async () => {
  const batches = [];
  const out = await executePipeline(merged(HOUSE), [makeToolRow('double_date', { first: 'house' })], null,
    { emit: b => batches.push(b) });
  assert.deepEqual(lanesOf(batches.flat()), lanesOf(out.rows));
  assert.equal(batches.flat().length, 1);
});
