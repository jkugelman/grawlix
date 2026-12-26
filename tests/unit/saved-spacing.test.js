import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packSpacingTable, unpackSpacingTable, vocabStamp, spacingReader, SPACING_TABLE_KEY } from '../../site/src/engine/space-out.js';
import { setUnigramCorpus } from '../../site/src/engine/segmenter.js';

const FREQS = { road: -3, rage: -3, arm: -3, code: -3, page: -3, bake: -3, sale: -3 };
const vocabOf = words => {
  const norms = [...new Set(words)].sort();
  return { entries: norms.map(norm => ({ norm, display: null })), norms: new Set(norms) };
};
const WORDS = ['road', 'rage', 'roadrage', 'arm', 'code', 'codepage', 'page', 'zzz'];

function tableFor(vocab) {
  const table = { best: new Map(), compound: new Map(), complete: true, saved: false, elapsedMs: 0 };
  const reader = spacingReader({ vocab, cache: { get: key => (key === SPACING_TABLE_KEY ? table : null) } });
  for (const { norm } of vocab.entries) reader.read(norm);
  return table;
}
const readingsOf = ({ best, compound }) => ({ best: Object.fromEntries(best), compound: Object.fromEntries(compound) });

test('a saved table reads back the same for the same vocab', () => {
  setUnigramCorpus(FREQS);
  const vocab = vocabOf(WORDS), table = tableFor(vocab);
  assert.equal(table.best.get('roadrage'), 'road rage');
  const back = unpackSpacingTable(packSpacingTable(table, vocab), vocab, 5);
  assert.deepEqual(readingsOf(back), readingsOf(table));
  assert.equal(back.saved, true);
  assert.equal(back.elapsedMs, 5);
});

// The filler flips past containsAny's switch to substring lookups.
for (const filler of [0, 40]) {
  test(`a vocab ${filler + 2} words different re-reads what they touch`, () => {
    setUnigramCorpus(FREQS);
    const before = vocabOf([...WORDS, 'armrage']);
    const extra = Array.from({ length: filler }, (_, i) => `qq${i}`);
    const after = vocabOf([...WORDS.filter(w => w !== 'rage'), 'armrage', 'sale', ...extra]);
    const back = unpackSpacingTable(packSpacingTable(tableFor(before), before), after, 0);
    assert.equal(back.saved, false);
    assert.equal(back.best.has('roadrage'), false);
    assert.equal(back.best.has('armrage'), false);
    assert.equal(back.best.get('codepage'), 'code page');
    const fresh = tableFor(after);
    for (const [norm, reading] of back.best) assert.equal(reading, fresh.best.get(norm), norm);
  });
}

test('the stamp follows the vocab', () => {
  assert.equal(vocabStamp(vocabOf(WORDS)), vocabStamp(vocabOf([...WORDS].reverse())));
  assert.notEqual(vocabStamp(vocabOf(['ab', 'c'])), vocabStamp(vocabOf(['a', 'bc'])));
});
