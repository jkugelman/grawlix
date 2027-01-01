import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setUnigramCorpus, invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { executePipeline, needsPredicate } from '../../../site/src/engine/executor.js';
import { makeToolRow } from '../../../site/src/engine/tools.js';
import { compileFlatColumn } from '../../../site/src/engine/flat-highlight.js';
import { defaultSortFor, firstSortDir, isValidSortAxis, sortAxes } from '../../../site/src/engine/sort.js';
import { parseRanges } from '../../../site/src/engine/range.js';
import { visible, sameVisible, merged, run, rowByFirst, highlightTexts } from './harness.js';

const LIB = ['what the fuck', 'world tour finals', 'cat', 'co-op', "don't", 'big easy'];

test('matches displays whose word-initial letters spell the initialism', async () => {
  sameVisible(await visible(LIB, [{ tool: 'initialisms', params: { word: 'WTF' } }]),
    ['what the fuck', 'world tour finals']);
});

test('dashes and slashes are word boundaries', async () => {
  sameVisible(await visible(LIB, [{ tool: 'initialisms', params: { word: 'CO' } }]),
    ['co-op']);
  sameVisible(await visible(['AC/DC', 'rock \u2013 roll', 'ACDC'], [{ tool: 'initialisms', params: { word: 'AD' } }]),
    ['AC/DC']);
  sameVisible(await visible(['AC/DC', 'rock \u2013 roll'], [{ tool: 'initialisms', params: { word: 'RR' } }]),
    ['rock \u2013 roll']);
});

test('single-letter pattern matches every one-word entry that starts with it', async () => {
  sameVisible(await visible(LIB, [{ tool: 'initialisms', params: { word: 'C' } }]),
    ['cat']);
});

test("apostrophes aren't word boundaries — DT doesn't match \"don't\"", async () => {
  sameVisible(await visible(LIB, [{ tool: 'initialisms', params: { word: 'DT' } }]), []);
});

test('a word that is all symbols has no initial, typed or listed', async () => {
  for (const word of ['R&R', 'RR']) {
    sameVisible(await visible(['rock & roll', 'rest and relaxation'], [{ tool: 'initialisms', params: { word } }]),
      ['rock & roll']);
  }
});

test('accents and leading quotes do not hide an initial', async () => {
  sameVisible(await visible(['\u00c9lan vital', "'Tis true"], [{ tool: 'initialisms', params: { word: 'ev' } }]),
    ['\u00c9lan vital']);
  sameVisible(await visible(['\u00c9lan vital', "'Tis true"], [{ tool: 'initialisms', params: { word: 'tt' } }]),
    ["'Tis true"]);
});

// ─── All-mode ────────────────────────────────────────────────────────────────

const ALL = [{ tool: 'initialisms', grouped: true }];

test('all-mode: one row per phrase whose initials are an entry, however few share them', async () => {
  sameVisible(await visible(['WTF', 'what the fuck', 'who the fudge', 'CC', 'cool cat', 'big easy'], ALL),
    ['what the fuck', 'who the fudge', 'cool cat']);
});

test('all-mode: skips single-word entries, whose one initial is just their first letter', async () => {
  sameVisible(await visible(['C', 'cat', 'cow'], ALL), []);
});

test('all-mode: hyphens are word boundaries too', async () => {
  sameVisible(await visible(['CO', 'Cycle Op', 'co-op'], ALL), ['Cycle Op', 'co-op']);
});

test('all-mode: ignores a word left in the box', async () => {
  sameVisible(await visible(['CC', 'cool cat'], [{ tool: 'initialisms', params: { word: 'wtf' }, grouped: true }]), ['cool cat']);
});

test('all-mode: looks the initials up in every wordlist, not just the one in view', async () => {
  const { rows } = await run(['cool cat'], ALL, { vocab: ['CC', 'cool cat'] });
  assert.deepEqual(rows.map(r => r.atoms[0].wlEntry.norm), ['coolcat']);
});

test('all-mode: the score range judges the initialism as well as the phrase', async () => {
  const { rows, wordlist } = await run(
    [{ entry: 'CC', score: 20 }, { entry: 'BE', score: 60 }, { entry: 'cool cat', score: 50 }, { entry: 'big easy', score: 50 }], ALL);
  const ok = needsPredicate({ score: parseRanges('50+') }, wordlist);
  assert.deepEqual(rows.filter(r => ok(r.needs)).map(r => r.atoms[0].wlEntry.norm), ['bigeasy']);
});

test('all-mode can be inverted, leaving everything whose initials spell nothing', async () => {
  sameVisible(await visible(['CC', 'cool cat', 'big easy'], [{ tool: 'initialisms', grouped: true, invert: true }]), ['CC', 'big easy']);
});

const column = (wordlist, params, grouped) =>
  compileFlatColumn([makeToolRow('initialisms', params, grouped)], { vocab: wordlist, cache: { get: () => null } });

test('the Initialism column shows the initialism as it is best listed, and only in all-mode', async () => {
  const { rows, wordlist } = await run([{ entry: 'ada', score: 40 }, { entry: 'Ada', score: 50 }, 'a dog ate'], ALL);
  const col = column(wordlist, {}, true);
  const cells = rows.map(r => r.atoms[0].wlEntry);
  assert.deepEqual(cells.map(col.value), ['Ada']);
  assert.deepEqual(cells.map(e => col.entry(e).score), [50]);
  assert.equal(column(wordlist, { word: 'ada' }, false), null);
});

test('the Initialism column sorts by the initialism, its length or its score, and only when asked', () => {
  const stack = [makeToolRow('initialisms', {}, true)];
  assert.deepEqual(defaultSortFor(stack), { key: 'entry', dir: 'asc' });
  const axes = sortAxes('single', stack);
  for (const [key, label, dir] of [
    ['initialism', 'Initialism', 'asc'],
    ['initialism-length', 'Initialism length', 'asc'],
    ['initialism-score', 'Initialism score', 'desc'],
  ]) {
    assert.equal(axes[key].label, label);
    assert.equal(firstSortDir(key), dir);
    assert.ok(isValidSortAxis(key));
  }
});

// ─── Unspaced entries ────────────────────────────────────────────────────────

const FREQS = {
  helen: -5, of: -2, troy: -5, hot: -4, time: -3, is: -2, short: -4,
  tis: -6, notable: -4, no: -3, table: -4, not: -3, able: -4,
};
const spaced = () => setUnigramCorpus(FREQS);

test('an unspaced entry matches on its guessed spacing', async () => {
  spaced();
  sameVisible(await visible(['helenoftroy', 'helen', 'of', 'troy', 'hotel'],
    [{ tool: 'initialisms', params: { word: 'HOT' } }]), ['helenoftroy']);
});

test('an entry the segmenter reads as one word stays one word', async () => {
  spaced();
  sameVisible(await visible(['notable', 'no', 'table', 'not', 'able'],
    [{ tool: 'initialisms', params: { word: 'NT' } }]), []);
});

test('without the word-frequency corpus an unspaced entry is one word', async () => {
  invalidateUnigramCorpus();
  sameVisible(await visible(['helenoftroy', 'helen', 'of', 'troy'],
    [{ tool: 'initialisms', params: { word: 'HOT' } }]), []);
});

test('all-mode: reads unspaced entries beside spaced ones', async () => {
  spaced();
  sameVisible(await visible(['TIS', 'the irate senator', 'timeisshort', 'time', 'is', 'short'], ALL),
    ['the irate senator', 'timeisshort']);
});

test('all-mode builds the spacing table; the filter reads through it without building', async () => {
  spaced();
  const wl = merged([{ entry: 'TIS', score: 60 }, 'the irate senator', 'timeisshort', 'time', 'is', 'short']);
  const store = new Map();
  const cache = { get: k => store.get(k) ?? null, peek: k => store.get(k) ?? null, put: (k, v) => store.set(k, v) };
  const run = (params, grouped) =>
    executePipeline(wl, [makeToolRow('initialisms', params, grouped)], null, { prepareCache: cache });

  await run({ word: 'tis' }, false);
  assert.equal(store.size, 0);
  await run({}, true);
  assert.equal(store.size, 1);
  const [table] = store.values();
  const before = table.best.size;
  await run({ word: 'tis' }, false);
  assert.equal(table.best.size, before);
});

// ─── Highlights ──────────────────────────────────────────────────────────────

const tailMarks = row => highlightTexts(row.atoms[row.atoms.length - 1]);

test('marks the initials of an unspaced match, and leaves a spaced one bare', async () => {
  spaced();
  const { rows } = await run(['helenoftroy', 'Helen of Troy', 'helen', 'of', 'troy'],
    [{ tool: 'initialisms', params: { word: 'HOT' } }]);
  assert.deepEqual(tailMarks(rowByFirst(rows, 'helenoftroy')), ['h', 'o', 't']);
  assert.deepEqual(tailMarks(rowByFirst(rows, 'Helen of Troy')), []);
});

test('marks sit in norm coordinates, so punctuation in the display cannot shift them', async () => {
  spaced();
  const { rows } = await run([{ entry: "helen'oftroy" }, 'helen', 'of', 'troy'],
    [{ tool: 'initialisms', params: { word: 'HOT' } }]);
  const [atom] = rowByFirst(rows, "helen'oftroy").atoms.slice(-1);
  assert.deepEqual(atom.highlights.map(r => [r.start, r.coord]), [[0, 'norm'], [5, 'norm'], [7, 'norm']]);
});

test('all-mode: marks the initials of unspaced entries only', async () => {
  spaced();
  const { rows } = await run(['TIS', 'the irate senator', 'timeisshort', 'time', 'is', 'short'], ALL);
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.atoms[0].wlEntry.norm, tailMarks(r)])),
    { timeisshort: ['t', 'i', 's'], theiratesenator: [] });
});
