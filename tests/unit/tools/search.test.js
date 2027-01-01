import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visible, sameVisible, run, rowByFirst, highlightTexts, atomWord, merged } from './harness.js';
import { makeToolRow, TOOLS, toolAssets } from '../../../site/src/engine/tools.js';
import { executePipeline } from '../../../site/src/engine/executor.js';
import { setUnigramCorpus, invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';

const LIB = ['untested', 'united', 'retested', 'cat', 'cot', 'cart', 'cats', 'scat'];
const search = (pattern, p = {}) => [{ tool: 'search', params: { pattern, ...p } }];

test('a literal query matches anywhere in the entry', async () => {
  sameVisible(await visible(LIB, search('test')), ['retested', 'untested']);
});

test('`*` matches any run of characters', async () => {
  sameVisible(await visible(LIB, search('un*ed')), ['united', 'untested']);
});

test('`?` matches exactly one character', async () => {
  sameVisible(await visible(LIB, search('c?t')), ['cat', 'cats', 'cot', 'scat']);
});

test('`#` matches any consonant and `@` matches any vowel (Y is a vowel)', async () => {
  const lib = ['bad', 'bed', 'bid', 'bod', 'bud', 'byd', 'bzd'];
  sameVisible(await visible(lib, search('b@d')), ['bad', 'bed', 'bid', 'bod', 'bud', 'byd']);
  sameVisible(await visible(lib, search('b#d')), ['bzd']);
});

test('`[abc]` matches any listed letter and `[^abc]` matches any unlisted letter', async () => {
  const lib = ['bat', 'cat', 'rat', 'hat', 'mat'];
  sameVisible(await visible(lib, search('[bcr]at')), ['bat', 'cat', 'rat']);
  sameVisible(await visible(lib, search('[^bcr]at')), ['hat', 'mat']);
});

test('mode=full anchors the query to the entry boundaries', async () => {
  sameVisible(await visible(LIB, search('cat')), ['cat', 'cats', 'scat']);
  sameVisible(await visible(LIB, search('cat', { mode: 'full' })), ['cat']);
});

test('mode=start and mode=end anchor only that end of the entry', async () => {
  sameVisible(await visible(LIB, search('cat', { mode: 'start' })), ['cat', 'cats']);
  sameVisible(await visible(LIB, search('cat', { mode: 'end' })), ['cat', 'scat']);
  sameVisible(await visible(['the IRS', 'Theirs', 'heir'], search('heir', { mode: 'start' })), ['heir']);
});

test('`*` spans separators, so a prefix matches a multi-word entry even when mode=full', async () => {
  const lib = ['A Book from the Sky', 'abacus'];
  sameVisible(await visible(lib, search('abook*')), ['A Book from the Sky']);
  sameVisible(await visible(lib, search('abook*', { mode: 'full' })), ['A Book from the Sky']);
});

test('mode=full forgives separators at the entry edges, not just between letters', async () => {
  const lib = ['Yahoo!', 'U.S.A.', 'scat'];
  sameVisible(await visible(lib, search('yahoo', { mode: 'full' })), ['Yahoo!']);
  sameVisible(await visible(lib, search('usa', { mode: 'full' })), ['U.S.A.']);
});

test('mode=word keeps matches aligned to word boundaries', async () => {
  const lib = ['cat', 'cat food', 'copycat food', 'scat'];
  sameVisible(await visible(lib, search('cat', { mode: 'word' })), ['cat', 'cat food']);
});

test('mode=word may cover several complete words', async () => {
  const lib = ['cat food bowl', 'tomcat food bowl'];
  sameVisible(await visible(lib, search('catfood', { mode: 'word' })), ['cat food bowl']);
});

test('mode=span keeps only matches that cross a word break', async () => {
  const lib = ['tsar', "it's a rarity", 'satsang'];
  sameVisible(await visible(lib, search('tsa', { mode: 'span' })), ["it's a rarity"]);
});

test('mode=span rejects a break the match merely touches at its edge', async () => {
  const lib = ['the IRS', 'theirs'];
  sameVisible(await visible(lib, search('the', { mode: 'span' })), []);
  sameVisible(await visible(lib, search('heir', { mode: 'span' })), ['the IRS']);
});

test('dashes and slashes count as word breaks; apostrophes, periods and ampersands do not', async () => {
  const lib = ['x-ray', "isn't"];
  sameVisible(await visible(lib, search('xr', { mode: 'span' })), ['x-ray']);
  sameVisible(await visible(lib, search('nt', { mode: 'span' })), []);
  const pairs = ['a/d', 'A&D', 'A.D.', 'a\u2013d', 'a\u2014d', 'a\td', 'a\u00a0d'];
  sameVisible(await visible(pairs, search('ad', { mode: 'span' })),
    ['a/d', 'a\u2013d', 'a\u2014d', 'a\td', 'a\u00a0d']);
});

test('`?` fills exactly one letter or digit — never a separator, space, or nothing', async () => {
  const lib = ['hisc', 'hi9c', 'hi-c', 'hi c', 'hic'];
  sameVisible(await visible(lib, search('hi?c')), ['hisc', 'hi9c']);
});

test('`?` matches an accented display character across a literal-space (display-arm) query', async () => {
  const lib = ['CAFÉS ROYAL', 'CAFES ROYALS'];
  sameVisible(await visible(lib, search('????? ?????', { mode: 'full' })), ['CAFÉS ROYAL']);
});

test('mode=full matches an entry whose letters equal the query across its separators', async () => {
  const lib = ['the IRS', 'Theirs', 'theirsy'];
  sameVisible(await visible(lib, search('theirs', { mode: 'full' })), ['the IRS', 'Theirs']);
});

test('an empty query is inert — the full merged view passes through', async () => {
  assert.equal((await visible(LIB, search(''))).length, 8);
});

test('a query with no match leaves the view empty', async () => {
  sameVisible(await visible(LIB, search('zzz')), []);
});

test('the matched span carries a highlight range, split at wildcard boundaries', async () => {
  const { rows } = await run(LIB, search('test'));
  assert.deepEqual(highlightTexts(rowByFirst(rows, 'untested').atoms[0]), ['test']);

  const wild = await run(LIB, search('c?t'));
  assert.deepEqual(highlightTexts(rowByFirst(wild.rows, 'cot').atoms[0]), ['c', 't']);
});

// Search-replace needs the output words present too — the transform keeps a
// rewritten entry only when it is itself a wordlist entry.
const REPLACE_LIB = ['cat', 'cats', 'scat', 'dog', 'dogs'];

test('a filled replacement rewrites matched entries as a transform; non-entry outputs drop', async () => {
  // `scat` matches but its output `sdog` is not a wordlist entry, so it drops.
  sameVisible(await visible(REPLACE_LIB, search('cat', { replace: 'dog' })),
    [['cat', 'dog'], ['cats', 'dogs']]);
});

test('mode=full constrains a replacement to entries that match in full', async () => {
  sameVisible(await visible(REPLACE_LIB, search('cat', { replace: 'dog', mode: 'full' })),
    [['cat', 'dog']]);
});

test('mode=span constrains a replacement to break-crossing matches', async () => {
  // "heir" spans the break in "the IRS" but sits whole inside a word of
  // "to heir is human", so only the first entry is rewritten.
  const lib = ['the IRS', 'theirs', 'to heir is human'];
  sameVisible(await visible(lib, search('heir', { replace: 'x', unlisted: true, mode: 'span' })),
    [['the IRS', 'txS']]);
});

test('replace highlights the matched span in and the replacement out, same color', async () => {
  const { rows } = await run(REPLACE_LIB, search('cat', { replace: 'dog' }));
  const row = rowByFirst(rows, 'cats');
  assert.deepEqual(highlightTexts(row.atoms[0]), ['cat']);
  assert.deepEqual(highlightTexts(row.atoms[1]), ['dog']);
  assert.equal(row.atoms[0].highlights[0].kind, row.atoms[1].highlights[0].kind);
});

test('an empty replacement is a transform that deletes the match', async () => {
  sameVisible(await visible(REPLACE_LIB, search('s', { replace: '' })),
    [['cats', 'cat'], ['scat', 'cat'], ['dogs', 'dog']]);
});

test('an empty replacement makes the row a transform with the arrow glyph', () => {
  const row = makeToolRow('search', { pattern: 's', replace: '' });
  assert.equal(row.kind(), 'transform');
  assert.equal(row.def.glyph(row.params), '→');
});

test('a replacing Search row is named Replace; Regex keeps its name', () => {
  assert.equal(makeToolRow('search', { pattern: 's' }).name(), 'Search');
  assert.equal(makeToolRow('search', { pattern: 's', replace: '' }).name(), 'Replace');
  assert.equal(makeToolRow('search', { pattern: 's', replace: 'x' }).name(), 'Replace');
  assert.equal(makeToolRow('regex', { pattern: 's', replace: 'x' }).name(), 'Regex');
});

test('an empty replacement highlights the deleted span in and nothing out', async () => {
  const { rows } = await run(REPLACE_LIB, search('s', { replace: '' }));
  const row = rowByFirst(rows, 'cats');
  assert.equal(row.atoms.length, 2);
  assert.deepEqual(highlightTexts(row.atoms[0]), ['s']);
  assert.deepEqual(highlightTexts(row.atoms[1]), []);
});

const CHAIN_LIB = ['carts', 'cart', 'cat', 'act', 'dog'];
const replaceRow = (pattern, replace) => ({ tool: 'search', params: { pattern, replace } });

test('a deletion leaves its output unmarked, so the next replace marks that same line', async () => {
  const { rows, atomCount } = await run(CHAIN_LIB, [replaceRow('s', ''), replaceRow('r', '')]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].atoms.map(atomWord), ['carts', 'cart', 'cat']);
  assert.deepEqual(rows[0].atoms.map(highlightTexts), [['s'], ['r'], []]);
  assert.deepEqual(rows[0].atoms.map(a => a.glyph), [null, '→', '→']);
  assert.equal(atomCount, 3);
});

test('a filled replacement marks its output, so the next replace marks a line of its own', async () => {
  const { rows, atomCount } = await run(CHAIN_LIB, [replaceRow('act', 'cat'), replaceRow('cat', 'dog')]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].atoms.map(atomWord), ['act', 'cat', 'cat', 'dog']);
  assert.deepEqual(rows[0].atoms.map(highlightTexts), [['act'], ['cat'], ['cat'], ['dog']]);
  assert.equal(atomCount, 4);
});

test('an unlisted output is coined: it carries its source score for the download but is marked unscored', async () => {
  const lib = [{ entry: 'scat', score: 50 }];
  const { rows } = await run(lib, search('cat', { replace: 'dog', unlisted: true }));
  const out = rows[0].atoms[1].wlEntry;
  assert.equal(out.norm, 'sdog');
  assert.equal(out.coined, true);
  assert.equal(out.score, 50);
});

test('a same-letters rewrite is coined like any other unlisted output', async () => {
  const { rows } = await run([{ entry: 'the IRS', score: 60 }], search(' ', { replace: '-', unlisted: true }));
  const out = rows[0].atoms[1].wlEntry;
  assert.equal(out.display, 'the-IRS');
  assert.equal(out.coined, true);
});

test('an output that is itself an entry is real, not coined, even with unlisted allowed', async () => {
  const lib = [{ entry: 'cats', score: 50 }, { entry: 'dogs', score: 30 }];
  const { rows } = await run(lib, search('cat', { replace: 'dog', unlisted: true }));
  const out = rows[0].atoms[1].wlEntry;
  assert.equal(out.coined, undefined);
  assert.equal(out.score, 30);
});

test('a deletion that empties the entry emits nothing, even with unlisted allowed', async () => {
  sameVisible(await visible(['cat', 'cats'], search('cat', { replace: '', unlisted: true })),
    [['cats', 's']]);
});

// ─── Unspaced entries ────────────────────────────────────────────────────────

const FREQS = { the: -2, irs: -6, theirs: -4, data: -3, table: -3, cat: -3, food: -3, copy: -3, copycat: -4 };
const spaced = () => setUnigramCorpus(FREQS);

test('mode=span reads a run-together entry through the segmenter', async () => {
  spaced();
  sameVisible(await visible(['datatable', 'database', 'data', 'table'], search('at', { mode: 'span' })),
    ['datatable']);
});

test('mode=span: an entry the segmenter reads as one word has no break to span', async () => {
  spaced();
  sameVisible(await visible(['theirs', 'the', 'irs'], search('heir', { mode: 'span' })), []);
});

test('mode=word reads a run-together entry through the segmenter', async () => {
  spaced();
  sameVisible(await visible(['catfood', 'copycat', 'cat', 'food', 'copy'], search('cat', { mode: 'word' })),
    ['cat', 'catfood']);
});

test('mode=span highlights only the crossing match of a run-together entry', async () => {
  spaced();
  const { rows } = await run(['datatable', 'data', 'table'], search('at', { mode: 'span' }));
  const row = rowByFirst(rows, 'datatable');
  assert.deepEqual(highlightTexts(row.atoms[row.atoms.length - 1]), ['at']);
});

test('mode=span constrains a replacement on a run-together entry to the crossing match', async () => {
  spaced();
  sameVisible(await visible(['datatable', 'data', 'table'], search('at', { replace: 'x', unlisted: true, mode: 'span' })),
    [['datatable', 'datxable']]);
});

test('without the word-frequency corpus a run-together entry is one word', async () => {
  invalidateUnigramCorpus();
  sameVisible(await visible(['datatable', 'data', 'table'], search('at', { mode: 'span' })), []);
  sameVisible(await visible(['catfood', 'cat', 'food'], search('cat', { mode: 'word' })), ['cat']);
});

test('a word-relative mode builds the spacing table; a later run reuses it', async () => {
  spaced();
  const wl = merged(['datatable', 'data', 'table']);
  const store = new Map();
  const cache = { get: k => store.get(k) ?? null, peek: k => store.get(k) ?? null, put: (k, v) => store.set(k, v) };
  const runSearch = params => executePipeline(wl, [makeToolRow('search', params)], null, { prepareCache: cache });

  await runSearch({ pattern: 'at' });
  assert.equal(store.size, 0);
  await runSearch({ pattern: 'at', mode: 'span' });
  assert.equal(store.size, 1);
  const [table] = store.values();
  assert.equal(table.best.get('datatable'), 'data table');
  const before = table.best.size;
  await runSearch({ pattern: 'ta', mode: 'word' });
  assert.equal(store.size, 1);
  assert.equal(table.best.size, before);
});

test('the unigram corpus is declared only while a word-relative mode is on', () => {
  assert.deepEqual(toolAssets(TOOLS.search, { pattern: 'cat' }), []);
  assert.deepEqual(toolAssets(TOOLS.search, { pattern: 'cat', mode: 'full' }), []);
  assert.deepEqual(toolAssets(TOOLS.search, { pattern: 'cat', mode: 'word' }), ['unigrams']);
  assert.deepEqual(toolAssets(TOOLS.search, { pattern: 'cat', mode: 'span' }), ['unigrams']);
  assert.deepEqual(toolAssets(TOOLS.regex, { pattern: 'c.t', mode: 'span' }), ['unigrams']);
  assert.deepEqual(toolAssets(TOOLS.hidden_anagram, { entry: 'salt', mode: 'span' }), ['unigrams']);
  assert.deepEqual(toolAssets(TOOLS.rhymes, {}), ['cmudict', 'cmuSupplement', 'unigrams']);
});

test('pipes: replace rewrites whichever side matched, under the word gate too', async () => {
  sameVisible(await visible(['cats', 'cat', 'dog', 'catsup'], search('cat|cats', { mode: 'word', replace: 'dog' })),
    [['cat', 'dog'], ['cats', 'dog']]);
  sameVisible(await visible(['pale', 'porter', 'pipa', 'ppa'], search('al|i', { replace: 'p', unlisted: true })),
    [['pale', 'ppe'], ['pipa', 'pppa']]);
});
