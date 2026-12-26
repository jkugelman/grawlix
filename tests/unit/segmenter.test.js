import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  msgpackDecode, buildCorpusFromMsgpack, morphemeStemLogFreq,
  unigramLogFreq, rankedSplits, bestCompoundSplit, setUnigramCorpus, configureSpaceOutBigrams,
  SPACE_OUT_PART_PENALTY, SPACE_OUT_MORPHEME_PENALTY, SPACE_OUT_OOV_PER_LETTER,
  SPACE_OUT_OVERRIDES, SPACE_OUT_COMPOUND_FLOOR,
} from '../../site/src/engine/segmenter.js';
import { toNorm } from '../../site/src/engine/norm.js';

const LN10 = Math.LN10;

// The segmenter's corpus is module-level singleton state, so corpus() mutates
// it rather than returning an isolated fixture — the returned functions all read
// whatever the latest corpus() call set.
const corpus = (entries, minLog = -10) => {
  setUnigramCorpus(Object.fromEntries(entries), minLog);
  return {
    msgpackDecode, buildCorpusFromMsgpack, morphemeStemLogFreq, unigramLogFreq, rankedSplits,
    SPACE_OUT_PART_PENALTY, SPACE_OUT_MORPHEME_PENALTY, SPACE_OUT_OOV_PER_LETTER,
  };
};

const pure = corpus([]);
const decode = (...bytes) => pure.msgpackDecode(new Uint8Array(bytes));
const allowed = (...words) => ({ norms: new Set(words) });

test('msgpackDecode: positive fixint covers 0x00..0x7f verbatim', () => {
  assert.equal(decode(0x00), 0);
  assert.equal(decode(0x05), 5);
  assert.equal(decode(0x7f), 127);
});

test('msgpackDecode: fixstr (0xa0|len) decodes its UTF-8 bytes', () => {
  assert.equal(decode(0xa0), '');
  assert.equal(decode(0xa2, 0x68, 0x69), 'hi');
});

test('msgpackDecode: fixstr length is a BYTE count, so multi-byte UTF-8 decodes whole', () => {
  // 'é' is two UTF-8 bytes; a char-counting length (1) would truncate it.
  assert.equal(decode(0xa2, 0xc3, 0xa9), 'é');
});

test('msgpackDecode: fixarray (0x90|n) reads n following values', () => {
  assert.deepEqual(decode(0x90), []);
  assert.deepEqual(decode(0x92, 0x01, 0x02), [1, 2]);
});

test('msgpackDecode: fixmap (0x80|n) reads n key/value pairs', () => {
  assert.deepEqual(decode(0x81, 0xa1, 0x61, 0x01), { a: 1 });
});

test('msgpackDecode: str8 (0xd9) takes a 1-byte length', () => {
  assert.equal(decode(0xd9, 0x03, 0x61, 0x62, 0x63), 'abc');
});

test('msgpackDecode: str16 (0xda) takes a 2-byte big-endian length', () => {
  assert.equal(decode(0xda, 0x00, 0x02, 0x68, 0x69), 'hi');
});

test('msgpackDecode: str32 (0xdb) takes a 4-byte big-endian length', () => {
  assert.equal(decode(0xdb, 0x00, 0x00, 0x00, 0x02, 0x6f, 0x6b), 'ok');
});

test('msgpackDecode: array16 (0xdc) takes a 2-byte count', () => {
  assert.deepEqual(decode(0xdc, 0x00, 0x02, 0x01, 0x02), [1, 2]);
});

test('msgpackDecode: array32 (0xdd) takes a 4-byte count', () => {
  assert.deepEqual(decode(0xdd, 0x00, 0x00, 0x00, 0x02, 0x01, 0x02), [1, 2]);
});

test('msgpackDecode: map16 (0xde) takes a 2-byte pair count', () => {
  assert.deepEqual(decode(0xde, 0x00, 0x01, 0xa1, 0x61, 0x02), { a: 2 });
});

test('msgpackDecode: map32 (0xdf) takes a 4-byte pair count', () => {
  assert.deepEqual(decode(0xdf, 0x00, 0x00, 0x00, 0x01, 0xa1, 0x61, 0x02), { a: 2 });
});

test('msgpackDecode: the shared cursor advances through nested arrays (corpus shape)', () => {
  // The real corpus is an array-of-buckets; a cursor that fails to advance past a
  // nested length would silently misalign every later bucket.
  const bytes = [
    0x92,
    0x91, 0xa3, 0x74, 0x68, 0x65,
    0x92, 0xa3, 0x63, 0x61, 0x74, 0xa3, 0x64, 0x6f, 0x67,
  ];
  assert.deepEqual(decode(...bytes), [['the'], ['cat', 'dog']]);
});

test('msgpackDecode: the cursor advances through a map whose values are arrays', () => {
  const bytes = [
    0x82,
    0xa1, 0x78, 0x92, 0x01, 0x02,
    0xa1, 0x79, 0x91, 0x03,
  ];
  assert.deepEqual(decode(...bytes), { x: [1, 2], y: [3] });
});

test('msgpackDecode: an unsupported tag throws rather than silently mis-decoding', () => {
  assert.throws(() => decode(0xc0), /unsupported type 0xc0/);
});

test('buildCorpusFromMsgpack: bucket index N maps every word to logFreq -N*LN10/100', () => {
  // Bucket 0 is never read (the loop starts at 1) and empty buckets are skipped;
  // minLog tracks the LAST non-empty bucket, not the highest index seen.
  const decoded = [['skip0'], ['the', 'of'], [], ['cat']];
  const { map, minLog } = pure.buildCorpusFromMsgpack(decoded);
  assert.equal(map.has('skip0'), false);
  assert.equal(map.get('the'), -1 * LN10 / 100);
  assert.equal(map.get('of'), -1 * LN10 / 100);
  assert.equal(map.get('cat'), -3 * LN10 / 100);
  assert.equal(minLog, -3 * LN10 / 100);
});

test('buildCorpusFromMsgpack: an all-empty decode yields an empty map and the bucket-1 floor', () => {
  const { map, minLog } = pure.buildCorpusFromMsgpack([[], []]);
  assert.equal(map.size, 0);
  // lastNonEmpty never moves off its initial 1, so the floor is -1*LN10/100.
  assert.equal(minLog, -1 * LN10 / 100);
});

test('unigramLogFreq: a direct corpus hit returns the stored log-frequency', () => {
  const { unigramLogFreq } = corpus([['cat', -1]]);
  assert.equal(unigramLogFreq('cat'), -1);
});

test('unigramLogFreq: an out-of-vocabulary word falls to minLog - len*OOV_PER_LETTER', () => {
  const { unigramLogFreq, SPACE_OUT_OOV_PER_LETTER } = corpus([['cat', -1]], -10);
  assert.equal(unigramLogFreq('zzz'), -10 - 3 * SPACE_OUT_OOV_PER_LETTER);
});

test('morphemeStemLogFreq: an "s" suffix strips to a corpus stem', () => {
  const { morphemeStemLogFreq } = corpus([['race', -2]]);
  assert.equal(morphemeStemLogFreq('races'), -2);
});

test('morphemeStemLogFreq: "ing" restores a dropped "e" (racing -> race)', () => {
  // The bare stem 'rac' is absent; matching only happens because ed/ing/er/est
  // also probe stem+'e'.
  const { morphemeStemLogFreq } = corpus([['race', -2]]);
  assert.equal(morphemeStemLogFreq('racing'), -2);
});

test('morphemeStemLogFreq: "ied" restores a "y" (tried -> try)', () => {
  // The bare stem 'tr' is absent; ies/ied additionally probe stem+'y'.
  const { morphemeStemLogFreq } = corpus([['try', -3]]);
  assert.equal(morphemeStemLogFreq('tried'), -3);
});

test('morphemeStemLogFreq: "ness" strips to a corpus stem, plural included', () => {
  const { morphemeStemLogFreq } = corpus([['agile', -4]]);
  assert.equal(morphemeStemLogFreq('agileness'), -4);
  assert.equal(morphemeStemLogFreq('agilenesses'), -4);
});

test('morphemeStemLogFreq: "iness" restores a "y" (savoriness -> savory)', () => {
  const { morphemeStemLogFreq } = corpus([['savory', -5]]);
  assert.equal(morphemeStemLogFreq('savoriness'), -5);
  assert.equal(morphemeStemLogFreq('savorinesses'), -5);
});

test('morphemeStemLogFreq: "ier", "iest", "ily" restore a "y" (slinkiest -> slinky)', () => {
  const { morphemeStemLogFreq } = corpus([['slinky', -6]]);
  assert.equal(morphemeStemLogFreq('slinkier'), -6);
  assert.equal(morphemeStemLogFreq('slinkiest'), -6);
  assert.equal(morphemeStemLogFreq('slinkily'), -6);
});

test('morphemeStemLogFreq: "ful" strips to a corpus stem, plural included', () => {
  const { morphemeStemLogFreq } = corpus([['jug', -5]]);
  assert.equal(morphemeStemLogFreq('jugful'), -5);
  assert.equal(morphemeStemLogFreq('jugfuls'), -5);
});

test('morphemeStemLogFreq: no stemmable suffix returns -Infinity', () => {
  const { morphemeStemLogFreq } = corpus([['race', -2]]);
  assert.equal(morphemeStemLogFreq('zzz'), -Infinity);
});

test('unigramLogFreq: a stem hit pays the morpheme penalty (stem - MORPHEME_PENALTY)', () => {
  const { unigramLogFreq, SPACE_OUT_MORPHEME_PENALTY } = corpus([['race', -2]]);
  assert.equal(unigramLogFreq('racing'), -2 - SPACE_OUT_MORPHEME_PENALTY);
});

test('rankedSplits: an empty string yields no splits', () => {
  const { rankedSplits } = corpus([['space', -1]]);
  assert.deepEqual(rankedSplits('', 2, allowed('space')), []);
});

test('rankedSplits: a single in-corpus word stays whole', () => {
  const { rankedSplits } = corpus([['space', -1]]);
  assert.deepEqual(rankedSplits('space', 2, allowed('space')), [['space']]);
});

test('rankedSplits: frequency forces the two-word split when no whole word exists', () => {
  const { rankedSplits } = corpus([['space', -1], ['out', -1]]);
  assert.deepEqual(
    rankedSplits('spaceout', 10, allowed('space', 'out')),
    [['space', 'out']],
  );
});

test('rankedSplits: the part penalty makes a high-freq whole word beat the split', () => {
  // One part scores -1-7=-8 vs the split's 2*(-1-7)=-16, so the whole word ranks
  // first; the test would pass even with a broken penalty unless we also pin that
  // the split appears SECOND, which only holds if the recurrence sums correctly.
  const { rankedSplits } = corpus([['space', -1], ['out', -1], ['spaceout', -1]]);
  assert.deepEqual(
    rankedSplits('spaceout', 10, allowed('space', 'out', 'spaceout')),
    [['spaceout'], ['space', 'out']],
  );
});

test('rankedSplits: a rare whole word loses to its frequent parts (DP picks lowest cost)', () => {
  // Whole word -30-7=-37 vs split 2*(-1-7)=-16: the split wins. Paired with the
  // previous test, this proves the ranking is cost-driven, not part-count-driven.
  const { rankedSplits } = corpus([['space', -1], ['out', -1], ['spaceout', -30]]);
  assert.deepEqual(
    rankedSplits('spaceout', 10, allowed('space', 'out', 'spaceout')),
    [['space', 'out']],
  );
});

test('rankedSplits: with no known parts only short (<=2 char) pieces are allowed', () => {
  const { rankedSplits } = corpus([]);
  const out = rankedSplits('xyzqk', 2, allowed());
  assert.equal(out[0].length, 3);
  assert.ok(out.every(parts => parts.join('') === 'xyzqk'));
  assert.ok(out.every(parts => parts.every(p => p.length <= 2)));
});

test('rankedSplits: a -ness word the corpus lacks stays whole through its stem', () => {
  // Without the stem credit SAVORINESS is out-of-vocabulary, and the three cheap
  // real words SAVOR I NESS outscore it.
  const { rankedSplits } = corpus([['savor', -5], ['savory', -5], ['i', -2], ['ness', -5]]);
  const [top] = rankedSplits('savoriness', 5, allowed('savor', 'savory', 'ness', 'savoriness'));
  assert.deepEqual(top, ['savoriness']);
});

test('rankedSplits: a superlative the corpus lacks stays whole through its stem', () => {
  const { rankedSplits } = corpus([['weepy', -6], ['weepies', -6], ['t', -3]]);
  const [top] = rankedSplits('weepiest', 5, allowed('weepy', 'weepies', 'weepiest'));
  assert.deepEqual(top, ['weepiest']);
});

test('rankedSplits: "less" earns no stem credit, so FAR LESS stays two words', () => {
  const { rankedSplits } = corpus([['far', -4], ['less', -4]]);
  const [top] = rankedSplits('farless', 5, allowed('far', 'less', 'farless'));
  assert.deepEqual(top, ['far', 'less']);
});

test('rankedSplits: a rare glued token splits into its far commoner pieces', () => {
  const { rankedSplits } = corpus([['high', -5], ['road', -5], ['highroad', -13]]);
  const [top] = rankedSplits('highroad', 5, allowed('high', 'road', 'highroad'));
  assert.deepEqual(top, ['high', 'road']);
});

test('rankedSplits: a common compound keeps its own frequency and stays whole', () => {
  const { rankedSplits } = corpus([['high', -5], ['road', -5], ['highroad', -10]]);
  const [top] = rankedSplits('highroad', 5, allowed('high', 'road', 'highroad'));
  assert.deepEqual(top, ['highroad']);
});

test('rankedSplits: a two-letter piece never marks a token glued (INGROWN stays whole)', () => {
  const { rankedSplits } = corpus([['in', -2], ['grown', -6], ['ingrown', -13]]);
  const [top] = rankedSplits('ingrown', 5, allowed('grown', 'ingrown'));
  assert.deepEqual(top, ['ingrown']);
});

test('rankedSplits: a stem-credited word inherits its glued stem\'s discount', () => {
  const { rankedSplits } = corpus([
    ['duty', -6], ['free', -5], ['dutyfree', -13], ['shop', -7], ['hop', -9],
  ]);
  const [top] = rankedSplits('dutyfreeshop', 5,
    allowed('duty', 'free', 'dutyfree', 'dutyfrees', 'shop', 'hop', 'dutyfreeshop'));
  assert.deepEqual(top, ['duty', 'free', 'shop']);
});

test('rankedSplits: a stranded plural or possessive S rejoins its word', () => {
  const { rankedSplits } = corpus([['harley', -5], ['davidson', -5], ['bowser', -5], ['castle', -4], ['s', -3]]);
  const vocab = allowed('harley', 'davidson', 'bowser', 'castle');
  assert.deepEqual(rankedSplits('harleydavidsons', 5, vocab)[0], ['harley', 'davidsons']);
  assert.deepEqual(rankedSplits('bowserscastle', 5, vocab)[0], ['bowsers', 'castle']);
});

test('rankedSplits: a stranded prefix or suffix rejoins into one word, listed once', () => {
  const { rankedSplits } = corpus([['abating', -5], ['sulfur', -5], ['ize', -6]]);
  const vocab = allowed('abating', 'unabating', 'sulfur', 'ize', 'sulfurize');
  assert.deepEqual(rankedSplits('unabating', 5, vocab), [['unabating']]);
  assert.deepEqual(rankedSplits('sulfurize', 5, vocab), [['sulfurize']]);
});

test('rankedSplits: affix joins chain, so IS ATION comes back through ISATION', () => {
  const { rankedSplits } = corpus([['channel', -5], ['is', -2], ['ation', -6]]);
  assert.deepEqual(rankedSplits('channelisation', 5, allowed('channel', 'ation'))[0], ['channelisation']);
});

test('rankedSplits: an initial keeps its S, and a prefix leaves a two-letter word alone', () => {
  const { rankedSplits } = corpus([['h', -4], ['m', -4], ['s', -3], ['pinafore', -6], ['do', -3], ['re', -5], ['mi', -5]]);
  assert.deepEqual(rankedSplits('hmspinafore', 5, allowed('pinafore'))[0], ['h', 'm', 's', 'pinafore']);
  assert.deepEqual(rankedSplits('doremi', 5, allowed())[0], ['do', 're', 'mi']);
});

test('rankedSplits: a well-formed roman numeral is never split', () => {
  const { rankedSplits } = corpus([['dccc', -6], ['lxxvii', -6], ['i', -2], ['mix', -4]]);
  assert.deepEqual(rankedSplits('dccclxxviii', 5, allowed('dccc', 'lxxvii', 'i')), [['dccclxxviii']]);
  assert.deepEqual(rankedSplits('mix', 5, allowed('mi', 'x')), [['mix']]);
});

// All-roman-letter is not the test: these are real phrases whose glued form would
// vanish under one, and none is a valid numeral.
test('rankedSplits: roman letters that spell no numeral still split', () => {
  const { rankedSplits } = corpus([['did', -3], ['i', -2], ['mm', -4], ['civil', -3]]);
  assert.deepEqual(rankedSplits('didi', 5, allowed('did', 'i'))[0], ['did', 'i']);
  assert.deepEqual(rankedSplits('mmmmmmmmmmmm', 5, allowed('mm'))[0].length > 1, true);
  assert.deepEqual(rankedSplits('civil', 5, allowed('civil')), [['civil']]);
});

test('rankedSplits: a lone i merges forward into a latin ending, never into a verb', () => {
  const { rankedSplits } = corpus([['acronym', -5], ['i', -2], ['zing', -5], ['all', -2], ['do', -2]]);
  assert.deepEqual(rankedSplits('acronymizing', 5, allowed('acronym', 'zing'))[0], ['acronymizing']);
  assert.deepEqual(rankedSplits('allido', 5, allowed('all', 'do'))[0], ['all', 'i', 'do']);
});

test('rankedSplits: a numeric run is never cut mid-digit', () => {
  const { rankedSplits } = corpus([['cat', -1]]);
  const out = rankedSplits('cat12', 10, allowed('cat'));
  assert.ok(out.every(parts => !parts.join('|').includes('1|2')));
});

test('rankedSplits: an override re-splits a glued part in the middle of a longer entry', () => {
  // 'ofthe' is an allowed part here (a run-together entry the list carries), so the
  // scorer glues it into the top split; the override must break it into of+the even
  // though it's the middle part — the ageofthepyramids/aheadofthetimes case.
  const { rankedSplits } = corpus([['age', -1], ['pyramids', -1], ['ofthe', -5]]);
  const out = rankedSplits('ageofthepyramids', 10, allowed('age', 'ofthe', 'pyramids'));
  assert.deepEqual(out[0], ['age', 'of', 'the', 'pyramids']);
});

test('rankedSplits: an override also applies when the glued form is the whole entry', () => {
  const { rankedSplits } = corpus([['ofthe', -5]]);
  assert.deepEqual(rankedSplits('ofthe', 10, allowed('ofthe'))[0], ['of', 'the']);
});

test('rankedSplits: override expansion dedupes a glued and a natural split that coincide', () => {
  // When the list carries `of`, `the`, AND the glued `ofthe`, the scorer emits both
  // [age, ofthe, pyramids] and [age, of, the, pyramids] within the window; expanding
  // ofthe->of the makes them identical, so the result must list it once, not twice.
  const { rankedSplits } = corpus([['age', -1], ['pyramids', -1], ['ofthe', -5], ['of', -1], ['the', -1]]);
  const out = rankedSplits('ageofthepyramids', 10, allowed('age', 'ofthe', 'the', 'pyramids'));
  assert.deepEqual(out, [['age', 'of', 'the', 'pyramids']]);
});

test('SPACE_OUT_OVERRIDES: every value norms back to its key', () => {
  // The override re-spaces an entry; a value that norms to anything but its key
  // would change the entry's letters, so Space out would emit a different word.
  for (const [key, spacing] of SPACE_OUT_OVERRIDES) {
    assert.equal(toNorm(spacing), key, `"${spacing}" must norm to "${key}"`);
  }
});

test('rankedSplits: an override rendering merges with the scorer\'s own bare spacing', () => {
  // The table ships real orthography, and `i`/`dont` are reachable as bare parts too,
  // so a case-sensitive dedup would list `I don't` and `i dont` as two results.
  const { rankedSplits } = corpus([['i', -1], ['dont', -1], ['idont', -5], ['know', -1]]);
  const out = rankedSplits('idontknow', 10, allowed('i', 'dont', 'idont', 'know'));
  assert.deepEqual(out, [['I', "don't", 'know']]);
});

test('rankedSplits: a part named like an inherited Object key splits normally', () => {
  // `constructor` is a real wordlist entry, so it reaches the override lookup as a
  // part; on a plain-object table it resolves to Object itself and throws mid-split.
  const { rankedSplits } = corpus([['crossword', -1], ['constructor', -1]]);
  assert.deepEqual(
    rankedSplits('crosswordconstructor', 10, allowed('crossword', 'constructor')),
    [['crossword', 'constructor']]);
});

test('rankedSplits: a bigram promotes an attested pair over the unigram-preferred split', () => {
  // Frequencies alone rank `these a` over `the sea` (these + a beat the + sea). A shipped
  // bigram for `the sea` and none for `these a` must flip the winner — the whole point of
  // the re-rank. The null reset leaves module state clean for later tests.
  const { rankedSplits } = corpus([['the', -2], ['sea', -8], ['these', -3], ['a', -3]]);
  const w = allowed('the', 'sea', 'these', 'a');
  assert.deepEqual(rankedSplits('thesea', 5, w)[0], ['these', 'a']);   // pure unigram
  try {
    configureSpaceOutBigrams('the sea 100');
    assert.deepEqual(rankedSplits('thesea', 5, w)[0], ['the', 'sea']);
  } finally {
    configureSpaceOutBigrams('');
  }
});

test('configureSpaceOutBigrams: an empty table is a no-op, leaving the unigram order', () => {
  // Guards the import-time invariant — with no injected table the ranking is exactly the
  // pure-unigram enumeration, so importing the segmenter changes no behavior on its own.
  configureSpaceOutBigrams('');
  const { rankedSplits } = corpus([['the', -2], ['sea', -8], ['these', -3], ['a', -3]]);
  assert.deepEqual(rankedSplits('thesea', 5, allowed('the', 'sea', 'these', 'a'))[0], ['these', 'a']);
});

test('rankedSplits: the re-rank only reaches a bigram-favoured split inside the window', () => {
  // `these a` out-scores `the sea` on unigrams by more than the tightest window spans, so
  // the bigram rescues `the sea` only once the window is wide enough to enumerate it. This
  // is why the rename hint segments with `few`, not `one` (worker/lookups.js handleFetchSpaceOut).
  const { rankedSplits } = corpus([['the', -2], ['sea', -6], ['these', -2], ['a', -2.5]]);
  const w = allowed('the', 'sea', 'these', 'a');
  try {
    configureSpaceOutBigrams('the sea 1000');
    assert.deepEqual(rankedSplits('thesea', 2, w)[0], ['these', 'a']);   // tightest: unreachable
    assert.deepEqual(rankedSplits('thesea', 5, w)[0], ['the', 'sea']);   // wider: re-rank reaches it
  } finally {
    configureSpaceOutBigrams('');
  }
});

// ─── Compound readings ───────────────────────────────────────────────────────

// wordfreq's own numbers. Round them off and rankedSplits starts finding the split
// by itself, leaving every test below green without exercising bestCompoundSplit.
const RICKROLL = [['rickroll', -17.57], ['rick', -10.80], ['roll', -9.81]];

test('bestCompoundSplit: reads a compound rankedSplits calls already-one-word', () => {
  const { rankedSplits } = corpus(RICKROLL, -17.57);
  const w = allowed('rickroll', 'rick', 'roll');
  assert.deepEqual(rankedSplits('rickroll', 10, w)[0], ['rickroll']);
  assert.deepEqual(bestCompoundSplit('rickroll', w), ['rick', 'roll']);
});

test('bestCompoundSplit: the frequency floor holds at its own value and rejects under it', () => {
  const w = allowed('appel', 'lee');
  corpus([['appellee', -14], ['appel', SPACE_OUT_COMPOUND_FLOOR], ['lee', -9]], -14);
  assert.deepEqual(bestCompoundSplit('appellee', w), ['appel', 'lee']);
  corpus([['appellee', -14], ['appel', SPACE_OUT_COMPOUND_FLOOR - 0.01], ['lee', -9]], -14);
  assert.equal(bestCompoundSplit('appellee', w), null);
});

test('bestCompoundSplit: declines a tail too short to carry a syllable', () => {
  corpus([['catup', -13], ['cat', -8], ['up', -6]], -13);
  assert.equal(bestCompoundSplit('catup', allowed('cat', 'up')), null);
});

test('bestCompoundSplit: every part has to be a wordlist entry, not just a corpus word', () => {
  corpus(RICKROLL, -17.57);
  assert.equal(bestCompoundSplit('rickroll', allowed('roll')), null);
});

test('bestCompoundSplit: splits an inflection’s stem and re-attaches the ending', () => {
  corpus(RICKROLL, -17.57);
  const w = allowed('rick', 'roll');
  assert.deepEqual(bestCompoundSplit('rickrolling', w), ['rick', 'rolling']);
  assert.deepEqual(bestCompoundSplit('rickrolls', w), ['rick', 'rolls']);
});

// Split CALLUSING itself and CALL USING passes every confidence gate there is, so the
// stem-first order is the only thing standing between the rhyme tool and thousands of
// inflected entries read as compounds. Flip the two and this is what fails.
test('bestCompoundSplit: an inflection whose stem will not split stays whole', () => {
  corpus([['callus', -12], ['call', -6], ['using', -7], ['cal', -14], ['us', -6]], -14);
  assert.equal(bestCompoundSplit('callusing', allowed('call', 'using', 'cal', 'us')), null);
});

test('bestCompoundSplit: drops the e or y the stem search restored', () => {
  corpus([['airbrake', -12], ['air', -8], ['brake', -8],
    ['crybaby', -12], ['cry', -8], ['baby', -8]], -12);
  assert.deepEqual(bestCompoundSplit('airbraking', allowed('air', 'brake')), ['air', 'braking']);
  assert.deepEqual(bestCompoundSplit('crybabies', allowed('cry', 'baby')), ['cry', 'babies']);
});
