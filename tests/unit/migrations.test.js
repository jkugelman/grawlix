import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canMigrate, migrateLs, remapStoredUrls, splitSyncRecord, MIGRATIONS, SCHEMA_VERSION } from '../../site/src/data/migrations.js';
import { WORDLIST_PUBLISHERS } from '../../site/src/core/constants.js';
import { rescoreRulesEqual } from '../../site/src/engine/rescore.js';

// Migrations can touch localStorage (the v11 `ls` step renames a key), and a
// settings fixture runs the whole chain from its version — so the node env needs
// a localStorage. Minimal in-memory stand-in.
const _ls = {};
globalThis.localStorage = {
  getItem: k => (k in _ls ? _ls[k] : null),
  setItem: (k, v) => { _ls[k] = String(v); },
  removeItem: k => { delete _ls[k]; },
};

test('v9 → v10 rewrites the dropped "ignore" rescore output to "0"', () => {
  const blob = {
    sources: [
      { name: 'A', rescoreRules: [{ input: '0', output: 'ignore' }, { input: '50', output: '80' }] },
      { name: 'B', rescoreRules: [{ input: '0', output: ' Ignore ' }] },
    ],
  };
  migrateLs(blob, 9);
  assert.equal(blob.sources[0].rescoreRules[0].output, '0');
  assert.equal(blob.sources[0].rescoreRules[1].output, '80');
  assert.equal(blob.sources[1].rescoreRules[0].output, '0');
});

test('v11 → v12 renames the standalone welcomeSeen flag to returningVisitor and drops the old key', () => {
  _ls.grawlix_welcomeSeen = '1';
  delete _ls.grawlix_returningVisitor;
  migrateLs({}, 11);
  assert.equal(_ls.grawlix_returningVisitor, '1');
  assert.equal('grawlix_welcomeSeen' in _ls, false);
});

test('v12 → v13 renames merged tool slugs in the seenTools reveal list, deduped', () => {
  _ls.grawlix_seenTools = JSON.stringify(['anagrams', 'behead', 'curtail', 'add_prefix', 'joeys', 'kangaroos', 'rebus']);
  migrateLs({}, 12);
  assert.deepEqual(JSON.parse(_ls.grawlix_seenTools), ['anagrams', 'head_off', 'back_off', 'joeys', 'kangaroos', 'rebus']);
});

test('v12 → v13 leaves seenTools alone when no reveal list is stored', () => {
  delete _ls.grawlix_seenTools;
  migrateLs({}, 12);
  assert.equal('grawlix_seenTools' in _ls, false);
});

test('remapStoredUrls rewrites a relocated url, reports the change, and no-ops otherwise', () => {
  const remaps = [{ to: 'https://grawlix.wtf/wordlists/new.txt', from: ['https://grawlix.wtf/old.txt'] }];
  const metas = [
    { name: 'moved', url: remaps[0].from[0] },
    { name: 'unrelated', url: 'https://example.com/keep.txt' },
    { name: 'imported', url: null },
  ];
  assert.equal(remapStoredUrls(metas, remaps), true);
  assert.equal(metas[0].url, remaps[0].to);                    // relocated → rewritten
  assert.equal(metas[1].url, 'https://example.com/keep.txt');  // unrelated → untouched
  assert.equal(metas[2].url, null);                            // file-based → untouched

  assert.equal(remapStoredUrls(metas, remaps), false);         // idempotent: nothing left to remap
});

test('remapStoredUrls sends every historical url for a destination straight to it', () => {
  const remaps = [{
    to: 'https://grawlix.wtf/c.txt',
    from: ['https://grawlix.wtf/a.txt', 'https://grawlix.wtf/b.txt'],
  }];
  const metas = [
    { name: 'oldest', url: 'https://grawlix.wtf/a.txt' },
    { name: 'newer',  url: 'https://grawlix.wtf/b.txt' },
  ];
  assert.equal(remapStoredUrls(metas, remaps), true);
  assert.equal(metas[0].url, 'https://grawlix.wtf/c.txt');
  assert.equal(metas[1].url, 'https://grawlix.wtf/c.txt');
});

test('remapStoredUrls rewrites a relocated image icon and leaves other icons alone', () => {
  const remaps = [{ to: 'https://example.com/new.png', from: ['https://example.com/old.ico'] }];
  const metas = [
    { name: 'moved',   url: null, icon: { type: 'img', url: 'https://example.com/old.ico' } },
    { name: 'custom',  url: null, icon: { type: 'img', url: 'https://example.com/mine.png' } },
    { name: 'emoji',   url: null, icon: { type: 'emoji', value: '✏️' } },
    { name: 'initials', url: null, icon: null },
  ];
  assert.equal(remapStoredUrls(metas, remaps), true);
  assert.deepEqual(metas[0].icon, { type: 'img', url: 'https://example.com/new.png' });
  assert.equal(metas[1].icon.url, 'https://example.com/mine.png');
  assert.deepEqual(metas[2].icon, { type: 'emoji', value: '✏️' });
  assert.equal(metas[3].icon, null);
  assert.equal(remapStoredUrls(metas, remaps), false);
});

test('the live URL_REMAPS move the STWL icon off its dead favicon.ico', () => {
  const icon = WORDLIST_PUBLISHERS.find(p => p.id === 'stwl').icon;
  const metas = [{ name: 'stwl', icon: { type: 'img', url: 'https://www.spreadthewordlist.com/favicon.ico' } }];
  remapStoredUrls(metas);
  assert.deepEqual(metas[0].icon, icon);
});

test('the live URL_REMAPS resolve every old Nediger url to its current home', () => {
  const nedigerUrl = WORDLIST_PUBLISHERS.find(p => p.id === 'nediger').url;
  const metas = [
    { name: 'nediger-hosted', url: 'https://grawlix.wtf/Nediger list.txt' },
    { name: 'nediger-pages',  url: 'https://raw.codeberg.page/bewilderingly/Nediger-list/@main/nediger list.txt' },
  ];
  remapStoredUrls(metas);
  assert.equal(metas[0].url, nedigerUrl);
  assert.equal(metas[1].url, nedigerUrl);
});

test('the live URL_REMAPS resolve every old STWL and Broda host to their current homes', () => {
  const stwl  = WORDLIST_PUBLISHERS.find(p => p.id === 'stwl').url;
  const broda = WORDLIST_PUBLISHERS.find(p => p.id === 'broda').url;
  const metas = [
    { name: 'stwl-root',    url: 'https://grawlix.wtf/spreadthewordlist.txt' },
    { name: 'stwl-hosted',  url: 'https://grawlix.wtf/wordlists/spreadthewordlist.txt' },
    { name: 'stwl-mirror',  url: 'https://raw.githubusercontent.com/jkugelman/wordlist/refs/heads/main/spreadthewordlist.txt' },
    { name: 'broda-root',   url: 'https://grawlix.wtf/peter-broda-wordlist.txt' },
    { name: 'broda-hosted', url: 'https://grawlix.wtf/wordlists/peter-broda-wordlist.txt' },
  ];
  remapStoredUrls(metas);
  assert.equal(metas[0].url, stwl);
  assert.equal(metas[1].url, stwl);
  assert.equal(metas[2].url, stwl);
  assert.equal(metas[3].url, broda);
  assert.equal(metas[4].url, broda);
});

test('canMigrate gates future versions, non-finite input, and gaps in the step chain', () => {
  assert.equal(canMigrate(9), true);
  assert.equal(canMigrate(SCHEMA_VERSION), true);
  assert.equal(canMigrate(SCHEMA_VERSION + 1), false);
  assert.equal(canMigrate(NaN), false);
  assert.equal(canMigrate(8), false);
});

// v10 → v11 (disk-sync IDB record split) is IDB-only. splitSyncRecord is its pure
// core; the real IDB read/write/delete is the round-trip oracle in disk-sync.spec.js.

// A real FileSystemFileHandle can't be reconstructed from serialized state, so the
// split must pass it through by identity — this stand-in is asserted unchanged by ===.
const HANDLE = { __handle: 'opaque' };

test('v10 → v11 is IDB-only: canMigrate(10) holds but its MIGRATIONS entry has no ls step', () => {
  assert.equal(canMigrate(10), true);
  assert.equal(MIGRATIONS[10].ls, undefined);
});

test('splitSyncRecord splits an edits record (with baseline) into main + worker records', () => {
  const before = structuredClone({ handle: HANDLE, baseline: 'FOO;50\n' });
  before.handle = HANDLE;   // structuredClone can't carry the opaque handle; restore by reference
  const after = splitSyncRecord(before);
  assert.deepEqual(after, { main: { handle: HANDLE }, worker: { baseline: 'FOO;50\n' } });
  assert.ok(after.main.handle === HANDLE, 'handle passes through by reference, not cloned');
});

test('splitSyncRecord splits a mirror record (no baseline) into a main record + null', () => {
  // The mirror case — a one-way output list, and '__merged__' too: the splitter is
  // key-agnostic, so the same shape covers a source dbKey and MERGED_ID alike.
  const after = splitSyncRecord({ handle: HANDLE });
  assert.deepEqual(after, { main: { handle: HANDLE }, worker: null });
  assert.ok(after.main.handle === HANDLE, 'handle passes through by reference, not cloned');
});

test('splitSyncRecord treats an empty-string baseline as real (My Edits empty ancestor)', () => {
  const after = splitSyncRecord({ handle: HANDLE, baseline: '' });
  assert.deepEqual(after.worker, { baseline: '' });   // '' !== undefined → a record, not null
});

test('v13 → current renames the accents axis to diacritics and lands on symbols, carrying values verbatim', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: true, punctuation: false, accents: false, comments: true } } };
  migrateLs(blob, 13);
  assert.deepEqual(blob.mergedSettings.outputFormat,
    { spaces: true, punctuation: false, digits: true, diacritics: false, symbols: true, comments: true });
});

test('v13 → current defaults the widest axis to keep, so nothing that survives today is newly stripped', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: false, punctuation: false, accents: false, comments: false } } };
  migrateLs(blob, 13);
  assert.equal(blob.mergedSettings.outputFormat.symbols, true);
});

test('v14 → current renames the ascii axis to symbols, carrying the value verbatim', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: true, punctuation: false, diacritics: false, ascii: false, comments: true } } };
  migrateLs(blob, 14);
  assert.deepEqual(blob.mergedSettings.outputFormat,
    { spaces: true, punctuation: false, digits: true, diacritics: false, symbols: false, comments: true });
});

test('v14 → current carries a kept ascii axis across as a kept symbols axis', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: true, punctuation: true, diacritics: true, ascii: true, comments: true } } };
  migrateLs(blob, 14);
  assert.deepEqual(blob.mergedSettings.outputFormat,
    { spaces: true, punctuation: true, digits: true, diacritics: true, symbols: true, comments: true });
});

test('v15 → current adds a kept digits axis and lands on symbols, leaving the stored axes verbatim', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: false, punctuation: false, diacritics: false, unicode: false, comments: false } } };
  migrateLs(blob, 15);
  assert.deepEqual(blob.mergedSettings.outputFormat,
    { spaces: false, punctuation: false, digits: true, diacritics: false, symbols: false, comments: false });
});

test('v16 → v17 renames the unicode axis to symbols, carrying the value verbatim', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: true, punctuation: true, digits: true, diacritics: true, unicode: false, comments: true } } };
  migrateLs(blob, 16);
  assert.deepEqual(blob.mergedSettings.outputFormat,
    { spaces: true, punctuation: true, digits: true, diacritics: true, symbols: false, comments: true });
});

test('v16 → v17 carries a kept unicode axis across as kept symbols, whatever punctuation says', () => {
  const blob = { mergedSettings: { outputFormat: { spaces: true, punctuation: false, digits: false, diacritics: true, unicode: true, comments: false } } };
  migrateLs(blob, 16);
  assert.deepEqual(blob.mergedSettings.outputFormat,
    { spaces: true, punctuation: false, digits: false, diacritics: true, symbols: true, comments: false });
});

test('v16 → v17 no-ops when no output format was ever stored', () => {
  const blob = { mergedSettings: {} };
  migrateLs(blob, 16);
  assert.equal(blob.mergedSettings.outputFormat, undefined);
});

test('v15 → v16 no-ops when no output format was ever stored', () => {
  const blob = { mergedSettings: {} };
  migrateLs(blob, 15);
  assert.equal(blob.mergedSettings.outputFormat, undefined);
});

test('v14 → v15 no-ops when no output format was ever stored', () => {
  const blob = { mergedSettings: {} };
  migrateLs(blob, 14);
  assert.equal(blob.mergedSettings.outputFormat, undefined);
});

test('v13 → current no-ops when no output format was ever stored', () => {
  const blob = { mergedSettings: {} };
  migrateLs(blob, 13);
  assert.equal(blob.mergedSettings.outputFormat, undefined);
});

test('v13 → v14 tolerates a missing mergedSettings', () => {
  const blob = {};
  migrateLs(blob, 13);
  assert.equal(blob.mergedSettings, undefined);
});

// Frozen verbatim from v17's core/constants.js. If these stopped migrating to
// today's defaults, propagateDefaults would mark every publisher list dirty.
const V17_DEFAULT_RULES = {
  jkugelman: [
    { input:'60', length:'', output:'', note:'Good (colorful phrases, interesting full names)' },
    { input:'50', length:'', output:'', note:'Average (dictionary words)' },
    { input:'40', length:'', output:'', note:'Okay in moderation (proper names, abbreviations, prepositional phrases)' },
    { input:'30', length:'', output:'', note:'Not good (crosswordese, plural names, contrived inflections)' },
    { input:'20', length:'', output:'', note:'Junk (partials, variant spellings, Roman numerals)' },
    { input:'10', length:'', output:'', note:'Offensive' },
    { input:'0',  length:'', output:'', note:'Gibberish' },
  ],
  xwi: [
    { input:'60', length:'', output:'',   note:'Entries considered "assets" to a puzzle' },
    { input:'50', length:'', output:'',   note:'Fine entries' },
    { input:'30', length:'', output:'',   note:'' },
    { input:'25', length:'', output:'30', note:'Partials, odd abbreviations, very esoteric names, short Roman numerals, etc.' },
    { input:'20', length:'', output:'20', note:'Five-letter entries that would be hard to defend as fine' },
    { input:'15', length:'', output:'20', note:'Random Roman numerals that are longer than three letters' },
    { input:'10', length:'', output:'20', note:'' },
    { input:'5',  length:'', output:'20', note:'Entries that Will Shortz or other editors have identified as "puzzle-killers"' },
  ],
  nediger: [
    { input:'99', length:'1-2', output:'40', note:'Short fill', scoring:false },
    { input:'51', length:'1-2', output:'30', note:'Short fill', scoring:false },
    { input:'25', length:'1-2', output:'20', note:'Short fill', scoring:false },
    { input:'99', length:'8+',  output:'60', note:'Asset' },
    { input:'99', length:'',    output:'50', note:'Good for any venue' },
    { input:'51', length:'',    output:'50', note:'Decent to good' },
    { input:'49', length:'',    output:'10', note:'Racy' },
    { input:'25', length:'',    output:'40', note:'Not great' },
  ],
  stwl: [
    { input:'50+',   length:'', output:'50', note:'Clean' },
    { input:'40-49', length:'', output:'30', note:'Decent' },
    { input:'30-39', length:'', output:'20', note:'Dubious' },
    { input:'1-29',  length:'', output:'0',  note:'Dubious' },
    { input:'0',     length:'', output:'10', note:'Offensive' },
  ],
  broda: [
    { input:'76-100', length:'7+', output:'60',     scoring:false },
    { input:'0-100',  length:'',   output:'20' },
  ],
};

test('v17 → v18: every publisher\'s v17 default rules migrate to its current defaults', () => {
  for (const p of WORDLIST_PUBLISHERS) {
    const blob = { sources: [{ publisherId: p.id, rescoreRules: structuredClone(V17_DEFAULT_RULES[p.id]) }] };
    migrateLs(blob, 17);
    const migrated = blob.sources[0].rescoreRules;
    assert.equal(rescoreRulesEqual(migrated, p.defaultRules), true, p.id);
    assert.deepEqual(migrated.map(r => r.scoring !== false), p.defaultRules.map(r => r.scoring !== false), p.id);
  }
});

test('v17 → v18 folds score and length into one query, keeping output, note and scoring:false', () => {
  const blob = { sources: [{ rescoreRules: [
    { input: ' 50+ ', length: '', output: '60+', note: 'shift' },
    { input: '30-49', length: '4-6', output: '20-39', note: '', scoring: false },
    { input: '10', output: '0' },
  ] }] };
  migrateLs(blob, 17);
  assert.deepEqual(blob.sources[0].rescoreRules, [
    { query: 'score: 50+', output: '60+', note: 'shift' },
    { query: 'score: 30-49 and length: 4-6', output: '20-39', note: '', scoring: false },
    { query: 'score: 10', output: '0', note: '' },
  ]);
});

test('v17 → v18 drops rules that could never match and the compiled fields v17 persisted', () => {
  const blob = { sources: [{ rescoreRules: [
    { input: '50,60', length: '', output: '10', note: 'comma' },
    { input: '', length: '', output: '10', note: 'blank' },
    { input: '60-50', length: '', output: '10', note: 'backward' },
    { input: '50', length: 'any', output: '10', note: 'bad length' },
    { input: '50', length: '', output: 'lots', note: 'bad output' },
    { input: '50', length: '', output: '0-100', note: 'degenerate range' },
    { input: '50-60', length: '', output: '70+', note: 'shape mismatch' },
    { input: '40', length: '', output: '30', note: 'kept', _scoreIntervals: [{ min: 40, max: 40 }], _lenIntervals: null, _output: 30 },
  ] }] };
  migrateLs(blob, 17);
  assert.deepEqual(blob.sources[0].rescoreRules, [{ query: 'score: 40', output: '30', note: 'kept' }]);
});

test('v18 → v19 renames the consonantcy and vowelcy slugs in the seen and favorite lists, keeping order', () => {
  _ls.grawlix_seenTools = JSON.stringify(['anagrams', 'consonantcy', 'vowelcy', 'rebus']);
  _ls.grawlix_favoriteTools = JSON.stringify(['vowelcy', 'a_lab_tool', 'consonantcy']);
  migrateLs({}, 18);
  assert.deepEqual(JSON.parse(_ls.grawlix_seenTools), ['anagrams', 'same_consonants', 'same_vowels', 'rebus']);
  assert.deepEqual(JSON.parse(_ls.grawlix_favoriteTools), ['same_vowels', 'a_lab_tool', 'same_consonants']);
});

test('v18 → v19 leaves both lists unset when neither is stored', () => {
  delete _ls.grawlix_seenTools;
  delete _ls.grawlix_favoriteTools;
  migrateLs({}, 18);
  assert.equal('grawlix_seenTools' in _ls, false);
  assert.equal('grawlix_favoriteTools' in _ls, false);
});
