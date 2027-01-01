import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSearchPattern, patternLengthRange, isLiteralQuery, searchRangesFor,
  groupSpansToRanges, renderHighlightedText, HL_COLORS,
} from '../../site/src/engine/search.js';

const wl = (norm, display = null) => ({ norm, display });
const matches = (pat, s) => pat.res.some(re => s.search(re) !== -1);

test('buildSearchPattern: only the empty query compiles to null', () => {
  assert.equal(buildSearchPattern(''), null);
});

test('buildSearchPattern: whitespace is a literal space search, not inert', () => {
  const pat = buildSearchPattern(' ');
  assert.notEqual(pat, null);
  assert.equal(matches(pat, 'new york'), true);
  assert.equal(matches(pat, 'newyork'), false);
});

test('buildSearchPattern: `*` matches any run including empty', () => {
  const pat = buildSearchPattern('c*t');
  assert.equal(matches(pat, 'ct'), true);
  assert.equal(matches(pat, 'cat'), true);
  assert.equal(matches(pat, 'caaat'), true);
  assert.equal(matches(pat, 'cb'), false);
});

test('buildSearchPattern: `?` matches exactly one non-whitespace character', () => {
  const pat = buildSearchPattern('c?t');
  assert.equal(matches(pat, 'cat'), true);
  assert.equal(matches(pat, 'ct'), false);
  assert.equal(matches(pat, 'caat'), false);
  assert.equal(matches(pat, 'c t'), false);
});

test('buildSearchPattern: `#` matches a single consonant (y excluded, vowels excluded)', () => {
  const pat = buildSearchPattern('a#a');
  assert.equal(matches(pat, 'aba'), true);
  assert.equal(matches(pat, 'aya'), false);
  assert.equal(matches(pat, 'aea'), false);
});

test('buildSearchPattern: `@` matches a single vowel (y included)', () => {
  const pat = buildSearchPattern('b@d');
  assert.equal(matches(pat, 'bad'), true);
  assert.equal(matches(pat, 'bed'), true);
  assert.equal(matches(pat, 'byd'), true);
  assert.equal(matches(pat, 'bzd'), false);
});

test('buildSearchPattern: `[…]` is a literal character class', () => {
  const pat = buildSearchPattern('b[aeiou]d');
  assert.equal(matches(pat, 'bad'), true);
  assert.equal(matches(pat, 'bod'), true);
  assert.equal(matches(pat, 'bxd'), false);
});

test('buildSearchPattern: a `^`-led class negates', () => {
  const pat = buildSearchPattern('b[^aeiou]d');
  assert.equal(matches(pat, 'bxd'), true);
  assert.equal(matches(pat, 'bad'), false);
});

test('buildSearchPattern: `#`/`@` expand inside a `[…]` class body', () => {
  const pat = buildSearchPattern('a[#]a');
  assert.equal(matches(pat, 'aba'), true);
  assert.equal(matches(pat, 'aya'), false);
  assert.equal(matches(pat, 'aea'), false);
});

test('buildSearchPattern: `[a-m]` is a character range, not just its endpoints', () => {
  const pat = buildSearchPattern('h[a-e]t');
  assert.equal(matches(pat, 'hat'), true);   // endpoint
  assert.equal(matches(pat, 'hct'), true);   // interior — the range, not a literal class
  assert.equal(matches(pat, 'het'), true);   // endpoint
  assert.equal(matches(pat, 'hit'), false);  // outside the range
});

test('buildSearchPattern: ranges span any characters, including digits', () => {
  const pat = buildSearchPattern('[0-9]');
  assert.equal(matches(pat, '7up'), true);
  assert.equal(matches(pat, 'cat'), false);
});

test('buildSearchPattern: a reversed range compiles to null (treated as no pattern)', () => {
  assert.equal(buildSearchPattern('[m-a]'), null);
  assert.equal(buildSearchPattern('[9-0]'), null);
});

test('buildSearchPattern: an unclosed `[` is treated as a literal bracket', () => {
  const pat = buildSearchPattern('a[b');
  assert.equal(matches(pat, 'a[b'), true);
  assert.equal(matches(pat, 'ab'), false);
});

test('buildSearchPattern: plain text is matched case-insensitively as a substring', () => {
  const pat = buildSearchPattern('cat');
  assert.equal(matches(pat, 'CAT'), true);
  assert.equal(matches(pat, 'scatter'), true);
  assert.equal(matches(pat, 'dog'), false);
});

test('buildSearchPattern: mode=full anchors the pattern with ^…$', () => {
  const anchored = buildSearchPattern('cat', 'full');
  assert.equal(matches(anchored, 'cat'), true);
  assert.equal(matches(anchored, 'scatter'), false);
  const unanchored = buildSearchPattern('cat');
  assert.equal(matches(unanchored, 'scatter'), true);
});

test('buildSearchPattern: mode=word keeps only word-boundary-aligned matches', () => {
  const pat = buildSearchPattern('cat', 'word');
  assert.equal(pat.test(wl('catfood', 'cat food')), true);
  assert.equal(pat.test(wl('copycatfood', 'copycat food')), false);
  assert.equal(pat.test(wl('cat', null)), true);        // a plain entry is one word
  assert.equal(pat.test(wl('scat', null)), false);
});

test('buildSearchPattern: mode=word may cover several complete words', () => {
  const pat = buildSearchPattern('catfood', 'word');
  assert.equal(pat.test(wl('catfoodbowl', 'cat food bowl')), true);
  assert.equal(pat.test(wl('tomcatfoodbowl', 'tomcat food bowl')), false);
});

test('buildSearchPattern: mode=span keeps only matches that cross a word break', () => {
  const pat = buildSearchPattern('tsa', 'span');
  assert.equal(pat.test(wl('itsararity', "it's a rarity")), true);   // spans "it's|a"
  assert.equal(pat.test(wl('tsar', 'tsar')), false);                 // within one word
  assert.equal(pat.test(wl('tsar', null)), false);                   // no breaks to span
});

test('buildSearchPattern: mode=span highlights only the spanning matches', () => {
  const pat = buildSearchPattern('at', 'span');
  // "at" occurs inside "data" (norm 1–3) and across the break (norm 3–5);
  // only the break-crossing hit survives.
  assert.deepEqual(pat.searchRanges(wl('datatable', 'data table')), [
    { start: 3, end: 5, kind: 'search:0', coord: 'norm' },
  ]);
});

const reader = readings => ({ best: norm => readings[norm] ?? null });

test('buildSearchPattern: mode=span reads an unspaced entry through the reader', () => {
  const pat = buildSearchPattern('at', 'span', { reader: reader({ datatable: ['data', 'table'] }) });
  assert.equal(pat.test(wl('datatable')), true);
  assert.equal(pat.test(wl('database')), false);
  assert.deepEqual(pat.searchRanges(wl('datatable')), [
    { start: 3, end: 5, kind: 'search:0', coord: 'norm' },
  ]);
});

test('buildSearchPattern: mode=word reads an unspaced entry through the reader', () => {
  const pat = buildSearchPattern('cat', 'word', { reader: reader({ catfood: ['cat', 'food'] }) });
  assert.equal(pat.test(wl('catfood')), true);
  assert.equal(pat.test(wl('copycat')), false);
  assert.equal(pat.test(wl('cat')), true);
});

test('buildSearchPattern: a display-arm match on an unspaced entry is gated in norm coordinates', () => {
  const pat = buildSearchPattern('kan', 'span', { reader: reader({ rockandroll: ['rock', 'and', 'roll'] }) });
  const e = wl('rockandroll', 'RockAndRoll');
  assert.equal(pat.test(e), true);
  assert.deepEqual(pat.searchRanges(e), [{ start: 3, end: 6, kind: 'search:0', coord: 'display' }]);
});

test('buildSearchPattern: authored spacing wins over the reader', () => {
  const pat = buildSearchPattern('eir', 'span', { reader: reader({ theirs: ['th', 'eirs'] }) });
  assert.equal(pat.test(wl('theirs', 'the IRS')), true);    // the|IRS
  assert.equal(pat.test(wl('theirs')), false);              // th|eirs
});

test('buildSearchPattern: mode=span rejects a one-letter match before consulting the reader', () => {
  let reads = 0;
  const pat = buildSearchPattern('a', 'span', { reader: { best: () => { reads++; return ['a', 'b']; } } });
  assert.equal(pat.test(wl('ab')), false);
  assert.equal(reads, 0);
});

test('buildSearchPattern: literal mode treats every wildcard character as plain text', () => {
  const pat = buildSearchPattern('c*t', '', { literal: true });
  assert.equal(matches(pat, 'cat'), false);   // '*' is a literal, not "any run"
  assert.equal(matches(pat, 'c*t'), true);
  const cls = buildSearchPattern('a[bc]', '', { literal: true });
  assert.equal(matches(cls, 'ab'), false);     // '[bc]' is not a character class
  assert.equal(matches(cls, 'a[bc]'), true);
});

test('buildSearchPattern: test() matches when either norm or display matches', () => {
  const pat = buildSearchPattern('irs');
  assert.equal(pat.test(wl('theirs', 'the IRS')), true);
  assert.equal(pat.test(wl('xyz', 'the IRS')), true);
  assert.equal(pat.test(wl('xyz', null)), false);
});

test('buildSearchPattern: query separators and accents force display-coordinate matching', () => {
  const theirs = wl('theirs', 'the IRS'), bareTheirs = wl('theirs', null);
  assert.equal(buildSearchPattern('theirs').test(theirs), true);
  assert.equal(buildSearchPattern('theirs').test(bareTheirs), true);

  assert.equal(buildSearchPattern('the IRS').test(theirs), true);
  assert.equal(buildSearchPattern('the IRS').test(bareTheirs), false);

  assert.equal(buildSearchPattern('co-op').test(wl('coop', 'co-op')), true);
  assert.equal(buildSearchPattern('co-op').test(wl('coop', null)), false);

  assert.equal(buildSearchPattern('resume').test(wl('resume', 'Resume')), true);
  assert.equal(buildSearchPattern('resume').test(wl('resume', 'résumé')), true);

  assert.equal(buildSearchPattern('résumé').test(wl('resume', 'résumé')), true);
  assert.equal(buildSearchPattern('résumé').test(wl('resume', 'Resume')), false);
});

test('buildSearchPattern: searchRanges highlights the literal runs, skipping the wildcard gap', () => {
  const pat = buildSearchPattern('c*t');
  assert.deepEqual(pat.searchRanges(wl('cat', 'cat')), [
    { start: 0, end: 1, kind: 'search:0', coord: 'display' },
    { start: 2, end: 3, kind: 'search:1', coord: 'display' },
  ]);
});

test('buildSearchPattern: searchRanges falls back to the norm arm when display has no hit', () => {
  const pat = buildSearchPattern('cat');
  assert.deepEqual(pat.searchRanges(wl('cat', 'DOG')), [
    { start: 0, end: 3, kind: 'search:0', coord: 'norm' },
  ]);
});

const hl = (start, end, coord = 'norm') => ({ start, end, kind: 'search:0', coord });

test('pipes: an entry matches if any side does, wildcards included', () => {
  const pat = buildSearchPattern('ale|p*er|#pa');
  for (const s of ['pale', 'porter', 'spa']) assert.equal(pat.test(wl(s)), true, s);
  for (const s of ['lager', 'ipa']) assert.equal(pat.test(wl(s)), false, s);
});

test('pipes: the match mode applies to every side', () => {
  const ok = (mode, s) => buildSearchPattern('ale|porter', mode).test(wl(s));
  assert.deepEqual(['ale', 'porter', 'alehouse', 'reporter'].map(s => ok('full', s)), [true, true, false, false]);
  assert.deepEqual(['alehouse', 'porterhouse', 'pale', 'reporter'].map(s => ok('start', s)), [true, true, false, false]);
  assert.deepEqual(['pale', 'reporter', 'alehouse', 'porterhouse'].map(s => ok('end', s)), [true, true, false, false]);
});

test('pipes: a side the word gate rejects does not hide a longer one at the same spot', () => {
  for (const q of ['cat|cats', 'cats|cat']) {
    const word = buildSearchPattern(q, 'word');
    assert.deepEqual(word.searchRanges(wl('cats')), [hl(0, 4)], q);
    assert.equal(word.test(wl('catsup')), false, q);
  }
  assert.deepEqual(buildSearchPattern('he|heir', 'span').searchRanges(wl('theirs', 'the IRS')), [hl(1, 5)]);
});

test('pipes: every side is highlighted wherever it matches', () => {
  assert.deepEqual(buildSearchPattern('ale|porter').searchRanges(wl('portersale')), [hl(0, 6), hl(7, 10)]);
});

test('pipes: an empty side is ignored', () => {
  for (const q of ['ale|', '|ale', 'ale||']) {
    assert.equal(buildSearchPattern(q).test(wl('pale')), true, q);
    assert.equal(buildSearchPattern(q).test(wl('porter')), false, q);
  }
  assert.equal(buildSearchPattern('|'), null);
});

test('pipes: a pipe inside [ ] or in literal mode is a plain character', () => {
  const cls = buildSearchPattern('a[b|c]d');
  assert.equal(cls.test(wl('acd')), true);
  assert.equal(cls.test(wl('cd')), false);
  assert.equal(buildSearchPattern('ale|porter', '', { literal: true }).test(wl('ale')), false);
});

test('patternLengthRange: pipes span the shortest and longest sides', () => {
  assert.deepEqual(patternLengthRange('un|[aeiou]nti|re'), { min: 2, max: 4 });
  assert.deepEqual(patternLengthRange('???|a*'), { min: 1, max: Infinity });
});

test('isLiteralQuery: a plain query with no metacharacters is literal', () => {
  assert.equal(isLiteralQuery('cat'), true);
  assert.equal(isLiteralQuery('hello world'), true);
});

test('isLiteralQuery: any wildcard metacharacter makes a query non-literal', () => {
  assert.equal(isLiteralQuery('c*t'), false);
  assert.equal(isLiteralQuery('c?t'), false);
  assert.equal(isLiteralQuery('a#'), false);
  assert.equal(isLiteralQuery('a@'), false);
  assert.equal(isLiteralQuery('a[bc]'), false);
  assert.equal(isLiteralQuery('a|b'), false);
});

test('isLiteralQuery: an empty query is not literal', () => {
  assert.equal(isLiteralQuery(''), false);
});

test('searchRangesFor: highlights only the captured literal runs, not the wildcard gap', () => {
  const hlRe = new RegExp('(c).*(t)', 'giud');
  assert.deepEqual(searchRangesFor('cat', [hlRe]), [
    { start: 0, end: 1, kind: 'search:0' },
    { start: 2, end: 3, kind: 'search:1' },
  ]);
});

test('searchRangesFor: a zero-width-capable pattern terminates (advance guard)', () => {
  // `(a*)` can match the empty string; without the lastIndex++ guard exec would
  // re-match the same index forever. Reaching the assertions proves it advances.
  const hlRe = new RegExp('(a*)', 'giud');
  assert.deepEqual(searchRangesFor('baab', [hlRe]), [
    { start: 0, end: 0, kind: 'search:0' },
    { start: 1, end: 3, kind: 'search:0' },
    { start: 3, end: 3, kind: 'search:0' },
    { start: 4, end: 4, kind: 'search:0' },
  ]);
});

test('searchRangesFor: no match yields no ranges', () => {
  const hlRe = new RegExp('(z)', 'giud');
  assert.deepEqual(searchRangesFor('cat', [hlRe]), []);
});

const matchWith = (n, text) => new RegExp('(.)'.repeat(n), 'd').exec(text);

test('groupSpansToRanges: assigns kinds cycling search:0..N-1', () => {
  const m = matchWith(3, 'abc');
  assert.deepEqual(groupSpansToRanges(m), [
    { start: 0, end: 1, kind: 'search:0' },
    { start: 1, end: 2, kind: 'search:1' },
    { start: 2, end: 3, kind: 'search:2' },
  ]);
});

test('groupSpansToRanges: the color index wraps modulo HL_COLORS', () => {
  const m = matchWith(HL_COLORS + 1, 'a'.repeat(HL_COLORS + 1));
  const out = groupSpansToRanges(m);
  assert.equal(out.length, HL_COLORS + 1);
  assert.equal(out[HL_COLORS - 1].kind, `search:${HL_COLORS - 1}`);
  assert.equal(out[HL_COLORS].kind, 'search:0');
});

test('groupSpansToRanges: skips groups that did not participate', () => {
  const m = /(a)|(b)/d.exec('b');
  assert.deepEqual(groupSpansToRanges(m), [
    { start: 0, end: 1, kind: 'search:0' },
  ]);
});

test('groupSpansToRanges: a match with no indices (no `d` flag) yields []', () => {
  assert.deepEqual(groupSpansToRanges(/(a)/.exec('a')), []);
});

test('groupSpansToRanges: a falsy match yields []', () => {
  assert.deepEqual(groupSpansToRanges(null), []);
});

test('renderHighlightedText: no ranges returns the HTML-escaped input', () => {
  assert.equal(renderHighlightedText('cat', []), 'cat');
  assert.equal(renderHighlightedText('cat', null), 'cat');
  assert.equal(renderHighlightedText('a<img>&"', []), 'a&lt;img&gt;&amp;&quot;');
});

test('renderHighlightedText: a search:N kind wraps in <mark class="search-match search-match-N">', () => {
  const out = renderHighlightedText('cat', [{ start: 0, end: 1, kind: 'search:2' }]);
  assert.equal(out, '<mark class="search-match search-match-2">c</mark>at');
});

test('renderHighlightedText: a non-search kind wraps in <span class="hl-KIND">', () => {
  const out = renderHighlightedText('cat', [{ start: 0, end: 1, kind: 'anagram' }]);
  assert.equal(out, '<span class="hl-anagram">c</span>at');
});

test('renderHighlightedText: interleaves un-highlighted text between ranges verbatim', () => {
  const out = renderHighlightedText('cat', [
    { start: 0, end: 1, kind: 'search:0' },
    { start: 2, end: 3, kind: 'search:1' },
  ]);
  assert.equal(out, '<mark class="search-match search-match-0">c</mark>a<mark class="search-match search-match-1">t</mark>');
});

test('renderHighlightedText: entry text is HTML-escaped (entries can come from untrusted wordlists)', () => {
  const out = renderHighlightedText('a<b&c', [{ start: 0, end: 3, kind: 'search:0' }]);
  assert.equal(out, '<mark class="search-match search-match-0">a&lt;b</mark>&amp;c');
});

test('renderHighlightedText: overlapping later ranges are skipped entirely', () => {
  const out = renderHighlightedText('cat', [
    { start: 0, end: 2, kind: 'search:0' },
    { start: 1, end: 3, kind: 'search:1' },
  ]);
  assert.equal(out, '<mark class="search-match search-match-0">ca</mark>t');
});

test('renderHighlightedText: a zero-or-negative-width range is skipped', () => {
  const out = renderHighlightedText('cat', [{ start: 1, end: 1, kind: 'search:0' }]);
  assert.equal(out, 'cat');
});

test('renderHighlightedText: a find kind wraps in <mark class="find-hit">', () => {
  const out = renderHighlightedText('cat', [{ start: 0, end: 2, kind: 'find' }]);
  assert.equal(out, '<mark class="find-hit">ca</mark>t');
});

test('renderHighlightedText: a find-current kind adds the find-current class', () => {
  const out = renderHighlightedText('cat', [{ start: 0, end: 2, kind: 'find-current' }]);
  assert.equal(out, '<mark class="find-hit find-current">ca</mark>t');
});

test('renderHighlightedText: a co-starting find hit wins the slot over a search mark', () => {
  const out = renderHighlightedText('cat', [
    { start: 0, end: 1, kind: 'search:0' },
    { start: 0, end: 2, kind: 'find-current' },
  ]);
  assert.equal(out, '<mark class="find-hit find-current">ca</mark>t');
});
