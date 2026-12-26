import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PackedRows } from '../../site/src/engine/packed-rows.js';
import { synthWlEntry } from '../../site/src/engine/norm.js';

const entries = ['art', 'cart', 'rat', 'tar'].map((norm, _i) => ({ norm, score: 50, _i }));
const corpus = { entries }, [art, cart, rat, tar] = entries;
const plain = wlEntry => ({ wlEntry, highlights: null, glyph: null });
const roundTrip = groups => new PackedRows(groups, corpus).unpack(corpus);
const flat = chains => [{ key: undefined, chains }];

test('bare rows come back as the corpus entries themselves', () => {
  const [{ chains }] = roundTrip(flat([rat, art]));
  assert.equal(chains[0], rat);
  assert.equal(chains[1], art);
});

test('marks, glyphs, columns, markings, matches and needs survive', () => {
  const list = ['tar', 'rat'], made = synthWlEntry('Tart', rat, true);
  const rows = [
    art,
    { atoms: [plain(cart), { wlEntry: cart, highlights: [{ start: 0, end: 1, kind: 'search:0' }, { start: 2, end: 4, kind: 'removed', coord: 'display' }], glyph: null }] },
    { atoms: [plain(rat), { wlEntry: made, highlights: null, glyph: '→' }, { wlEntry: tar, highlights: [], glyph: '↔', column: 'A–A' }], marking: 3 },
    { atoms: [plain(tar)], matched: false },
    { atoms: [plain(tar)], matched: true, needs: [list, ['art']] },
    { atoms: [plain(art)], needs: [list] },
  ];
  const [{ chains }] = roundTrip(flat(rows));
  assert.deepEqual(chains, rows);
  assert.equal(chains[2].atoms[1].wlEntry, made, 'an entry in no wordlist is the same object');
  assert.equal(chains[4].needs[0], list, 'the score filter judges a list once, by identity');
  assert.equal(chains[5].needs[0], list);
});

test('a row in two groups comes back as one object', () => {
  const shared = { atoms: [plain(rat)] };
  const groups = [{ key: 'art', chains: [shared, tar], anchor: art }, { key: 'b', chains: [shared, cart], anchor: null }];
  const back = roundTrip(groups);
  assert.deepEqual(back, groups);
  assert.equal(back[0].chains[0], back[1].chains[0]);
  assert.equal(back[0].anchor, art);
  assert.deepEqual(roundTrip([]), []);
});

test('an entry the corpus does not hold at its index is kept, not looked up', () => {
  const other = { norm: 'other', score: 1, _i: 2 };
  assert.equal(roundTrip(flat([other]))[0].chains[0], other);
});

test('long results cost a few bytes an atom', () => {
  const rows = Array.from({ length: 10000 }, (_, i) => ({ atoms: [plain(entries[i % 4]), { wlEntry: entries[i % 4], highlights: [{ start: i % 3, end: 3, kind: 'search:0' }], glyph: null }] }));
  assert.ok(new PackedRows(flat(rows), corpus).byteLength < 10000 * 2 * 8 + 2000);
});
