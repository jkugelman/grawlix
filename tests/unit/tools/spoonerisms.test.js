import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setCmuDict } from '../../../site/src/engine/phonetics.js';
import { invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { readEntry, prepReading } from '../../../site/src/engine/twins-sound.js';
import { tableSplits } from '../../../site/src/engine/phone-reading.js';
import { tradesOf, makeTrades, sameSounds, sharedSuffix, spoonKey } from '../../../site/src/engine/spoonerisms.js';
import { TOOLS } from '../../../site/src/engine/tools.js';
import { rowAtoms } from '../../../site/src/engine/executor.js';
import { displayOf } from '../../../site/src/engine/norm.js';
import { run, groups, merged } from './harness.js';

const DICT = {
  TREE: 'T R IY1', POSE: 'P OW1 Z', PETE: 'P IY1 T', ROSE: 'R OW1 Z',
  KILL: 'K IH1 L', ME: 'M IY1', MILKY: 'M IH1 L K IY0',
  MACH: 'M AA1 K', ONE: 'W AH1 N', WALKMAN: 'W AA1 K M AH0 N',
  NO: 'N OW1', FEE: 'F IY1', PHONY: 'F OW1 N IY0',
  BUTTERFLY: 'B AH1 T ER0 F L AY2', FLUTTERBY: 'F L AH1 T ER0 B AY2',
  BRUSHLAND: 'B R AH1 SH L AE2 N D', SHRUBLAND: 'SH R AH1 B L AE2 N D',
  OFF: 'AO1 F', KEY: 'K IY1', COFFEE: 'K AO1 F IY0',
  NEW: 'N UW1', YOU: 'Y UW1', KNEW: 'N UW1',
  LEAPING: 'L IY1 P IH0 NG', PEALING: 'P IY1 L IH0 NG',
  KEERY: 'K IH1 R IY0', RICKEY: 'R IH1 K IY0',
  PIE: 'P AY1', TIN: 'T IH1 N', TIE: 'T AY1', PIN: 'P IH1 N',
  LOT: 'L AA1 T', MITTEN: 'M IH1 T AH0 N', TOT: 'T AA1 T', MILLEN: 'M IH1 L AH0 N',
  PRETTY: 'P R IH1 T IY0', TRIPPY: 'T R IH1 P IY0', PESTERED: 'P EH1 S T ER0 D', SCEPTRED: 'S EH1 P T ER0 D',
  ACING: 'EY1 S IH0 NG', SAYING: 'S EY1 IH0 NG', COLD: 'K OW1 L D', SORES: 'S AO1 R Z', OLD: 'OW1 L D', SCORES: 'S K AO1 R Z',
  ZEBRA: 'Z IY1 B R AH0', VOLE: 'V OW1 L', VEEVEE: 'V IY1 V IY0', TOLE: 'T OW1 L',
};
const TIERS = { exact: 0, inner: 1, partial: 2, loose: 3 };
const entry = (display) => ({ display, sound: prepReading(readEntry(display, tableSplits())) });
const keyOf = (display) => spoonKey(entry(display).sound.vs[0].full);

test('a trade works from one side only, and a pair takes the better side', () => {
  setCmuDict(DICT);
  assert.equal(tradesOf(entry('tree pose').sound, TIERS).get(keyOf('pete rose')), TIERS.exact);
  assert.equal(tradesOf(entry('pete rose').sound, TIERS).has(keyOf('tree pose')), false, "PETE ROSE's T and R sit in different words");
  const trades = makeTrades(TIERS);
  assert.equal(trades.pair(entry('tree pose'), entry('pete rose')), TIERS.exact);
  assert.equal(trades.pair(entry('pete rose'), entry('tree pose')), TIERS.exact);
  assert.equal(trades.pair(entry('phony'), entry('no fee')), TIERS.exact, 'PHONY alone trades an inner cluster');
  assert.equal(sameSounds(entry('tree pose'), entry('pete rose')), true);
  assert.equal(sameSounds(entry('tree pose'), entry('zebra')), false);
});

test('each tier, and the trades that recolor a vowel are out', () => {
  setCmuDict(DICT);
  const pair = (a, b) => makeTrades(TIERS).pair(entry(a), entry(b));
  assert.equal(pair('pie tin', 'tie pin'), TIERS.exact);
  assert.equal(pair('butterfly', 'flutterby'), TIERS.inner);
  assert.equal(pair('brushland', 'shrubland'), TIERS.partial);
  assert.equal(pair('off key', 'coffee'), TIERS.loose);
  assert.equal(pair('new you', 'you knew'), TIERS.loose);
  assert.equal(pair('keery', 'rickey'), Infinity, 'an R leaving a vowel recolors it');
  assert.equal(sharedSuffix('leaping', 'pealing'), 'ing');
  assert.equal(sharedSuffix('leaping', 'pealed'), null);
});

const LIST = ['tree pose', 'Pete Rose', 'kill me', 'milky', 'Mach one', 'Walkman', 'no fee', 'phony',
  'butterfly', 'flutterby', 'brushland', 'shrubland', 'off key', 'coffee', 'leaping', 'pealing',
  'new you', 'you knew', 'tin pin', 'pin tin', 'keery', 'rickey', 'TV vole', 'veevee tole', 'pie tin', 'tie pin', 'lot mitten', 'tot millen', 'acing', 'saying', 'cold sores', 'old scores', 'pretty', 'trippy', 'pestered', 'sceptred', 'zebra'];
const PAIRS = [
  ['tree pose', 'Pete Rose'], ['kill me', 'milky'], ['Mach one', 'Walkman'], ['no fee', 'phony'],
  ['butterfly', 'flutterby'], ['pretty', 'trippy'], ['off key', 'coffee'], ['acing', 'saying'],
  ['new you', 'you knew'], ['TV vole', 'veevee tole'], ['leaping', 'pealing'],
  ['pie tin', 'tie pin'], ['lot mitten', 'tot millen'],
];
const STRICT = [['TV vole', 'veevee tole'], ['pie tin', 'tie pin'], ['new you', 'you knew']];

async function typed(text, match = 'loose') {
  const out = await run(LIST, [{ tool: 'spoonerisms', params: { entry: text, match } }]);
  return out.rows.map((r) => displayOf(rowAtoms(r)[0].wlEntry));
}

test('typing either entry of a pair finds the other', async () => {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  for (const [a, b] of PAIRS) {
    assert.deepEqual(await typed(a), [b], a);
    assert.deepEqual(await typed(b), [a], b);
  }
  // Typed text arrives lowercased, and lowercase TV no longer reads as letters.
  assert.deepEqual(await typed('tv vole'), ['veevee tole']);
  assert.deepEqual(await typed('tin pin'), [], 'the same words spelled the same are a reorder');
  assert.deepEqual(await typed('keery'), []);
  assert.deepEqual(await typed('pestered'), [], 'the S ends PES-');
  assert.deepEqual(await typed('brushland'), [], 'the SH ends BRUSH-');
  assert.deepEqual(await typed('cold sores'), [], 'the K leaves its own onset to join SCORES\' S: a sound shift');
});

test('all mode groups every spoonerism pair once', async () => {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  const gs = await groups(LIST, [{ tool: 'spoonerisms', grouped: true, params: { match: 'loose' } }]);
  assert.deepEqual(gs.map((g) => g.chains.map((c) => c[0]).sort()).sort(), PAIRS.map((p) => [...p].sort()).sort());
});

test('a row the index never saw, as from an upstream transform, still pairs', async () => {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  const wl = merged(LIST);
  const ctx = { wordlist: wl, vocab: wl, cache: { get: () => null, peek: () => null, put() {} }, forEach: async (items, fn) => { let i = 0; for (const x of items) fn(x, i++); } };
  const { pairsWith } = await TOOLS.spoonerisms.prepare({ entry: 'tree pose', match: 'loose' }, ctx);
  assert.equal(pairsWith({ norm: 'peterose', display: 'PETE ROSE' }), true);
  assert.equal(pairsWith({ norm: 'zebra', display: 'ZEBRA' }), false);
});

test('typed accents and punctuation are ignored, and a listed entry needs no spaces', async () => {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  const find = async (list, entry) => (await run(list, [{ tool: 'spoonerisms', params: { entry, match: 'loose' } }])).rows.map((r) => displayOf(rowAtoms(r)[0].wlEntry));
  assert.deepEqual(await find(['Pete Rose', 'zebra'], 'Trée-pose!'), ['Pete Rose']);
  assert.deepEqual(await find(['Pete Rose', 'tree pose'], 'treepose'), ['Pete Rose']);
});

test('strict keeps only two words trading their openings in place', async () => {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  for (const [a, b] of PAIRS) {
    const want = STRICT.some((p) => p.includes(a)) ? [b] : [];
    assert.deepEqual(await typed(a, 'strict'), want, a);
    assert.deepEqual(await typed(b, 'strict'), want.length ? [a] : [], b);
  }
  const gs = await groups(LIST, [{ tool: 'spoonerisms', grouped: true, params: { match: 'strict' } }]);
  assert.deepEqual(gs.map((g) => g.chains.map((c) => c[0]).sort()).sort(), STRICT.map((p) => [...p].sort()).sort());
});
