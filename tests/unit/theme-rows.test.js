import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainThemeRow, entryRowKey, entryThemeRow, tupleThemeRow, themeRowKey, themeRowOfKey, sortRows, groupRows, themeTable, themeCopyText, isThemeRow } from '../../site/src/engine/theme-rows.js';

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
  assert.deepEqual(sortRows(rows, 'length').map(r => r.atoms[0].entry), ['longest', 'four', 'ab cd', 'a b c']);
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

const kept = (entry, stars, tags) => ({ ...row({ entry }), stars, ...(tags && { tags }) });
const KEPT = [kept('steeler', 1, ['eel']), kept('bobcat', 4, ['cat', 'eel']), kept('zoo', 2)];
const names = rows => rows.map(r => r.atoms[0].entry);

test('rows sort by likes, by tag with the untagged last, and by when they were added', () => {
  assert.deepEqual(names(sortRows(KEPT, 'rating')), ['bobcat', 'zoo', 'steeler']);
  assert.deepEqual(names(sortRows(KEPT, 'tag')), ['bobcat', 'steeler', 'zoo']);
  assert.deepEqual(names(sortRows(KEPT, 'added')), ['zoo', 'bobcat', 'steeler']);
});

test('a row is grouped under each of its tags', () => {
  assert.deepEqual(groupRows(KEPT, 'tag').map(g => [g.key, names(g.rows)]),
    [['cat', ['bobcat']], ['eel', ['steeler', 'bobcat']], ['', ['zoo']]]);
});

test('a spreadsheet gets the rating, below 0 for thumbs down, then the tags and note', () => {
  assert.equal(themeTable([KEPT[1], { ...kept('ant', -2), note: 'dull' }], { header: true }),
    'entry\tlength\trating\ttags\tnote\nbobcat\t6\t4\tcat, eel\t\nant\t3\t-2\t\tdull');
});
