import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainThemeRow, entryRowKey, entryThemeRow, tupleThemeRow, themeRowKey, themeRowOfKey, isThemeRow, startingKey } from '../../site/src/engine/theme-rows.js';

const atom = (norm, { display = null, glyph = null } = {}) => ({ wlEntry: { norm, display, score: 50 }, highlights: null, glyph });
const row = (...atoms) => ({ atoms });
const PAIR = row({ entry: 'closing time' }, { entry: 'losing time' });

test('a chain is known by the entry it started from', () => {
  const chain = { atoms: [
    atom('closingtime', { display: 'closing time' }), atom('closingtime', { display: 'closing time' }),
    atom('losingtime', { display: 'losing time', glyph: '→' }),
  ] };
  assert.deepEqual(chainThemeRow(chain), entryThemeRow('closing time'));
});

test('a tuple keeps its lanes apart', () => {
  const tuple = tupleThemeRow({ chains: [{ atoms: [atom('great')] }, { atoms: [atom('apes')] }] });
  assert.deepEqual(tuple, row({ entry: 'great' }, { entry: 'apes' }));
});

test('rows that differ in spelling or lanes have different keys', () => {
  const rows = [row({ entry: 'theirs' }), row({ entry: 'the IRS' }), PAIR, row({ entry: 'closing time' })];
  assert.equal(new Set(rows.map(themeRowKey)).size, rows.length);
});

test('an old row and its key lose what the tools made', () => {
  const old = row({ entry: 'closing time' }, { entry: 'losing time', glyph: '→' }, { entry: 'ate' });
  const now = themeRowKey(row({ entry: 'closing time' }, { entry: 'ate' }));
  assert.equal(themeRowKey(old), now);
  assert.equal(startingKey('\0closing time\0\0>\0losing time\0\0\0ate'), now);
});

test('a stored row must have entries with letters in them', () => {
  assert.ok(isThemeRow(PAIR));
  for (const bad of [null, [], row(), row({}), row({ entry: '?!' }), row({ entry: 5 })]) assert.ok(!isThemeRow(bad));
});

test('a key turns back into its row', () => {
  for (const r of [PAIR, row({ entry: '>_<a' })]) assert.deepEqual(themeRowOfKey(themeRowKey(r)), r);
  assert.equal(entryRowKey('the IRS'), themeRowKey(entryThemeRow('the IRS')));
});
