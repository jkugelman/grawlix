import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setCmuDict } from '../../../site/src/engine/cmu-dict.js';
import { invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { prepReading, readEntry, tableSplits } from '../../../site/src/engine/phone-reading.js';
import { tradesOf, makeTrades, sameSounds, sharedSuffix, spoonKey } from '../../../site/src/engine/spoonerisms.js';
import { run, rowWords } from './harness.js';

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

const sorted = (pairs) => pairs.map((p) => [...p].sort()).sort();
async function pairsOf(list, params) {
  invalidateUnigramCorpus();
  setCmuDict(DICT);
  const { rows } = await run(list, [{ tool: 'spoonerisms', params }]);
  assert.ok(rows.every((r) => r.atoms.at(-1).glyph === '↔'), 'both directions fold into one row');
  return sorted(rows.map(rowWords));
}

// The misses are in LIST: TIN PIN / PIN TIN is the same words reordered, KEERY /
// RICKEY recolors a vowel, PESTERED's S and BRUSHLAND's SH end their syllables,
// and COLD SORES / OLD SCORES is a sound shift.
test('loose lists every spoonerism pair once', async () => {
  assert.deepEqual(await pairsOf(LIST, { match: 'loose' }), sorted(PAIRS));
});

test('a match setting no menu offers reads as loose', async () => {
  assert.deepEqual(await pairsOf(LIST, { match: 'constructor' }), sorted(PAIRS));
});

test('strict keeps only two words trading their openings in place', async () => {
  assert.deepEqual(await pairsOf(LIST, { match: 'strict' }), sorted(STRICT));
});

test('every spelling of an entry gets its own pair', async () => {
  assert.deepEqual(await pairsOf(['pie tin', 'Pie Tin', 'tie pin'], { match: 'strict' }), [['Pie Tin', 'tie pin'], ['pie tin', 'tie pin']]);
});
