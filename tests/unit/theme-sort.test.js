import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortChainRows, sortGroups, fullSort } from '../../site/src/engine/sort.js';
import { configureThemeSort, withoutThemeSort } from '../../site/src/engine/theme-sort.js';
import { entryRowKey } from '../../site/src/engine/theme-rows.js';
import { makeToolRow } from '../../site/src/engine/tools.js';

const entry = (norm, score = 50) => ({ norm, display: null, score, family: norm });
const rows = [entry('ant'), entry('bee', 90), entry('cat'), entry('dog'), entry('eel'), entry('fox', 10)];
const keep = kept => configureThemeSort({ data: {
  bare: [[-1, entryRowKey('ant')]],
  columns: [{ id: 'tag', name: 'Tag' }, { id: 'clue', name: 'Clue' }, { id: 'col-1', name: 'Keyword' }],
  rated: Object.entries(kept).map(([name, [rating, tag, clue, keyword]]) => [entryRowKey(name), rating, { ...(tag && { tag }), ...(clue && { clue }), ...(keyword && { 'col-1': keyword }) }]),
} });
const order = (...sort) => sortChainRows(rows, fullSort(sort, []), []).map(r => r.norm).join(' ');
const by = (key, dir) => ({ key, dir });

test('ratings sort best first, with unrated above thumbs down and ties alphabetical', () => {
  keep({ cat: [3], eel: [1], dog: [3] });
  assert.equal(order(by('rating', 'desc')), 'cat dog eel bee fox ant');
  assert.equal(order(by('rating', 'asc')), 'ant bee fox eel cat dog');
  assert.equal(order(by('rating', 'desc'), by('score', 'desc')), 'cat dog eel bee fox ant');
  assert.equal(order(by('rating', 'desc'), by('score', 'asc')), 'cat dog eel fox bee ant');
});

test('blank cells come last in either direction', () => {
  keep({ cat: [0, 'zoo'], eel: [1, 'art', 'Slippery one'], dog: [0, 'zoo', '', 'bark'] });
  assert.equal(order(by('tag', 'asc')), 'eel cat dog ant bee fox');
  assert.equal(order(by('tag', 'desc')), 'cat dog eel ant bee fox');
  assert.equal(order(by('clue', 'desc')), 'eel ant bee cat dog fox');
  assert.equal(order(by('col-1', 'asc')), 'dog ant bee cat eel fox');
});

test('a tuple sorts by the rating of all its lanes together', () => {
  const lanes = (...names) => ({ key: names.join('\0'), _count: names.length, chains: names.map(n => ({ atoms: [{ wlEntry: entry(n) }] })) });
  configureThemeSort({ data: { bare: [], rated: [['\0dog\0\0\0eel', 2, {}]] } });
  const stack = [makeToolRow('umiaq', { pattern: 'A;B' })];
  const sorted = sortGroups([lanes('ant', 'bee'), lanes('dog', 'eel')], fullSort([by('rating', 'desc')], stack), stack);
  assert.equal(sorted[0].key, 'dog\0eel');
});

test('a link leaves out sorts by the theme columns', () => {
  assert.equal(withoutThemeSort('head_off=a&sort=rating:desc'), 'head_off=a');
  assert.equal(withoutThemeSort('sort=rating:desc,score:desc&search=x'), 'sort=score:desc&search=x');
  assert.equal(withoutThemeSort(''), '');
});
