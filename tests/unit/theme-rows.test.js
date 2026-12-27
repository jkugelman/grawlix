import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainThemeRow, entryRowKey, entryThemeRow, tupleThemeRow, themeRowKey, themeRowOfKey, longestFirst, themeCopyText, isThemeRow } from '../../site/src/engine/theme-rows.js';

const atom = (norm, { display = null, glyph = null } = {}) => ({ wlEntry: { norm, display, score: 50 }, highlights: null, glyph });
const row = (...atoms) => ({ atoms });
const PAIR = row({ entry: 'closing time' }, { entry: 'losing time', glyph: '→' });

test('a chain keeps its entries and glyphs, less the repeats a search stacks', () => {
  const chain = { atoms: [
    atom('closingtime', { display: 'closing time' }), atom('closingtime', { display: 'closing time' }),
    atom('losingtime', { display: 'losing time', glyph: '→' }),
  ] };
  assert.deepEqual(chainThemeRow(chain), PAIR);
});

test('a tuple keeps its lanes apart', () => {
  const tuple = tupleThemeRow({ chains: [{ atoms: [atom('great')] }, { atoms: [atom('apes')] }] });
  assert.deepEqual(tuple, row({ entry: 'great' }, { entry: 'apes' }));
  assert.equal(themeCopyText([tuple]), '5 GREAT, 4 APES');
});

test('copying gives a line per row, with lengths, like the Share results', () => {
  assert.equal(themeCopyText([PAIR, row({ entry: 'ate' })]), '11 CLOSING TIME → 10 LOSING TIME\n3 ATE');
});

test('rows that differ in spelling, glyph, or lanes have different keys', () => {
  const rows = [
    row({ entry: 'theirs' }), row({ entry: 'the IRS' }), PAIR,
    row({ entry: 'closing time' }, { entry: 'losing time' }), row({ entry: 'closing time' }),
  ];
  assert.equal(new Set(rows.map(themeRowKey)).size, rows.length);
});

test('rows sort longest first by letters, ties in the order added', () => {
  const rows = ['a b c', 'four', 'ab cd', 'longest'].map(entry => row({ entry }));
  assert.deepEqual(longestFirst(rows).map(r => r.atoms[0].entry), ['longest', 'four', 'ab cd', 'a b c']);
});

test('a stored row must have entries with letters in them', () => {
  assert.ok(isThemeRow(PAIR));
  for (const bad of [null, [], row(), row({}), row({ entry: '?!' }), row({ entry: 5 })]) assert.ok(!isThemeRow(bad));
});

test('a key turns back into its row', () => {
  const lanes = row({ entry: 'closing time' }, { entry: 'losing time', glyph: '→' }, { entry: 'ate' });
  for (const r of [PAIR, lanes, row({ entry: '>_<a' })]) assert.deepEqual(themeRowOfKey(themeRowKey(r)), r);
  assert.equal(entryRowKey('the IRS'), themeRowKey(entryThemeRow('the IRS')));
});
