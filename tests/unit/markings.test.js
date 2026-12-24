import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFixtureTools } from '../../site/src/engine/fixture-tools.js';
import { makeToolRow } from '../../site/src/engine/tools.js';
import { displayOf } from '../../site/src/engine/norm.js';
import { executePipeline, needsPredicate, rowAtoms, rowLastEntry } from '../../site/src/engine/executor.js';
import { compileFlatHighlighters, materializeFlatRow } from '../../site/src/engine/flat-highlight.js';
import { sortChainRows } from '../../site/src/engine/sort.js';
import { rowCode, codeIndex, codeMarking, countRepeats, neighborRows, FlatRowCodes } from '../../site/src/engine/flat-row.js';
import { parseViewFilter } from '../../site/src/engine/range.js';
import { run, merged } from './tools/harness.js';

installFixtureTools();
const marks = letter => ({ tool: 'each_letter', params: { letter } });
const projectRow = row => [row.marking ?? 0, displayOf(rowLastEntry(row)),
  ...rowAtoms(row).map(a => (a.highlights ?? []).map(h => h.start).join())];

test('an entry has a row per marking, and one that has none drops out', async () => {
  const { rows } = await run(['banana', 'cat', 'dog'], [marks('a')]);
  assert.deepEqual(rows.map(projectRow), [
    [0, 'banana', '1'], [1, 'banana', '3'], [2, 'banana', '5'], [0, 'cat', '1'],
  ]);
});

test('a later filter keeps every marking of an entry', async () => {
  const { rows } = await run(['banana', 'cat'], [marks('a'), { tool: 'search', params: { pattern: 'ban*' } }]);
  assert.deepEqual(rows.map(r => [r.marking ?? 0, displayOf(rowLastEntry(r))]), [[0, 'banana'], [1, 'banana'], [2, 'banana']]);
});

test('inverted, the filter keeps the entries it cannot mark, once each', async () => {
  const { rows } = await run(['banana', 'dog'], [{ ...marks('a'), invert: true }]);
  assert.deepEqual(rows.map(projectRow), [[0, 'dog', '']]);
});

test('repainting numbers stacked markings as the run did', async () => {
  const corpus = merged(['banana', 'nan', 'cat']);
  const stack = ['a', 'n'].map(l => makeToolRow('each_letter', { letter: l }));
  const { rows } = await executePipeline(corpus, stack, null);
  assert.equal(rows.length, 3 * 2 + 1 * 2);
  const highlighters = compileFlatHighlighters(stack, { vocab: corpus, cache: { get: () => null } });
  const strip = row => rowAtoms(row).map(a => a.highlights);
  for (const row of rows) {
    assert.deepEqual(strip(materializeFlatRow(rowLastEntry(row), highlighters, row.marking)), strip(row));
  }
});

test('a group and a hidden-input transform see each entry once', async () => {
  const grouped = await run(['tart', 'trat', 'tat'], [marks('t'), { tool: 'anagrams', grouped: true }]);
  assert.deepEqual(grouped.rows.map(g => g.chains.map(c => displayOf(rowLastEntry(c)))), [['tart', 'trat']]);
  const transformed = await run(['zzbob', 'bob'], [marks('z'), { tool: 'late_twin', params: {} }]);
  assert.deepEqual(transformed.rows.map(r => displayOf(rowLastEntry(r))), ['bob']);
});

test('a transform that shows its input keeps the rows apart, in order', async () => {
  const stack = [marks('p'), { tool: 'pair_map', params: { pairs: 'pop>cat' } }];
  const { rows } = await run(['pop', 'cat'], stack);
  assert.deepEqual(rows.map(r => r.marking ?? 0), [0, 1]);
  const sorted = sortChainRows([...rows].reverse(), [{ key: 'entry', dir: 'asc' }], stack.map(s => makeToolRow(s.tool, s.params)));
  assert.deepEqual(sorted.map(r => r.marking ?? 0), [0, 1]);
});

test('row codes survive a typed array', () => {
  const codes = FlatRowCodes.from([[7, 0], [7, 1], [2000000, 5000]].map(([i, m]) => rowCode(i, m)));
  assert.deepEqual([...codes].map(c => [codeIndex(c), codeMarking(c)]), [[7, 0], [7, 1], [2000000, 5000]]);
});

test('repeats and neighbors go by the rows in view, whichever markings those are', () => {
  const codes = FlatRowCodes.from([[3, 2], [3, 4], [5, 1], [8, 0]].map(([i, m]) => rowCode(i, m)));
  assert.equal(countRepeats(codes), 1);
  assert.deepEqual([0, 1, 2].map(i => neighborRows(codes, i)), [{ before: 0, after: 1 }, { before: 1, after: 0 }, { before: 0, after: 0 }]);
});

test('needs add up across stacked filters and survive one that reports none', async () => {
  const needy = letter => ({ tool: 'each_letter', params: { letter, needs: 'rest' } });
  const { rows } = await run(['cab'], [needy('c'), needy('a'), { tool: 'search', params: { pattern: '*b' } }]);
  assert.deepEqual(rows.map(r => r.needs), [[['ab'], ['cb']]]);
});

test('each need is met by any one of its words, scored by any of its spellings', () => {
  const corpus = merged([{ entry: 'flied', score: 60 }, { entry: 'prag', score: 20 }, { entry: 'e-ta', score: 10 }, { entry: 'eta', score: 50 }]);
  const ok = needsPredicate(parseViewFilter({ scoreRange: '50+' }), corpus);
  assert.equal(ok([['flied'], ['prag']]), false);
  assert.equal(ok([['flied'], ['prag', 'eta']]), true);
  assert.equal(ok([['gone']]), false);
  assert.equal(ok(undefined), true);
  assert.equal(needsPredicate(parseViewFilter({ lengthRange: '3' }), corpus), null);
});
