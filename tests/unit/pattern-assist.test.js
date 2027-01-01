import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeUmiaq } from '../../site/src/engine/assist-umiaq.js';
import { analyzeRegex, analyzeReplacement } from '../../site/src/engine/assist-regex.js';
import { analyzeSearch } from '../../site/src/engine/assist-search.js';
import { analyzePhone } from '../../site/src/engine/assist-phone.js';
import { errorVisible, tokenAt } from '../../site/src/engine/assist.js';
import { parseUmiaqQuery, variableColors } from '../../site/src/engine/umiaq.js';

const text = html => html.replace(/<[^>]+>/g, '');
const fixLabels = list => (list || []).map(f => f.label);

// ─── Umiaq ────────────────────────────────────────────────────────────────────

test('Umiaq variables carry the same colors the results use', () => {
  const q = 'ZAB;BAZ';
  const want = variableColors(parseUmiaqQuery(q).variables);
  for (const t of analyzeUmiaq(q).tokens.filter(t => t.kind === 'var')) assert.equal(t.color, want[t.v]);
});

test('Umiaq reads a tuple query back in plain English', () => {
  const r = analyzeUmiaq('AB;BA');
  assert.equal(text(r.reading), 'Finds pairs of entries. The first is a chunk A, then a chunk B. The second is B again, then A again. Each chunk is at least one letter.');
});

test('a dot in Umiaq is a positioned error with fixes, not a raw parser message', () => {
  const r = analyzeUmiaq('l.ve');
  assert.deepEqual([r.error.s, r.error.e], [1, 2]);
  assert.deepEqual(fixLabels(r.error.fixes), ['Use ?', 'Use \\.']);
});

test("Qat's [!…] negation offers the [^…] fix", () => {
  const r = analyzeUmiaq('AB;BA;A=[!aeiou]*');
  assert.deepEqual(fixLabels(r.error.fixes), ['Use [^']);
});

test('a semantic Umiaq error underlines the clause its message quotes', () => {
  const q = 'AB;|*|=3;|A|=5';
  const r = analyzeUmiaq(q);
  assert.ok(r.error);
  assert.ok(['|*|=3', '|A|=5'].includes(q.slice(r.error.s, r.error.e)));
});

test('the lexer never invents an error the parser accepts', () => {
  for (const q of ['A B;B A', 'u\\.s\\.', '\\Nasa', '7-9:A*', '/triangle', 'AB=boardroom;A;B', 'A;~A', '|A-C|>=0;ABC']) {
    assert.equal(analyzeUmiaq(q).error, null, q);
  }
});

test('an all-capitals word hints that capitals are variables', () => {
  const [h] = analyzeUmiaq('CAT').hints;
  assert.match(text(h.msg), /Capital letters are variables/);
  assert.deepEqual(h.fixes, [{ label: 'Search for cat', text: 'cat' }]);
  assert.equal(analyzeUmiaq('ABBA').hints.length, 0);
});

test('a tuple with a variable at an edge hints at |*|>=0, unless one may already be empty', () => {
  assert.deepEqual(analyzeUmiaq('AtenB;AB').hints[0].fixes, [{ label: 'Add |*|>=0', text: 'AtenB;AB;|*|>=0' }]);
  assert.equal(analyzeUmiaq('AtenB;AB;|*|>=0').hints.length, 0);
});

test('a constraint on a variable no pattern uses hints that it does nothing', () => {
  assert.match(text(analyzeUmiaq('A;|B|=3').hints[0].msg), /B isn't in any pattern/);
});

// ─── Regex ────────────────────────────────────────────────────────────────────

test('Regex reads the match mode into its sentence', () => {
  assert.equal(text(analyzeRegex('c.t').reading), 'Finds entries that contain C, then any character, then T anywhere inside.');
  assert.equal(text(analyzeRegex('c.t', { mode: 'full' }).reading), 'Finds entries that are exactly C, then any character, then T.');
  assert.equal(text(analyzeRegex('^(un|re).+ing$').reading), 'Finds entries that are exactly group 1 (either UN or RE), then at least one character, then ING.');
});

test('each Regex capture group is a region in the color its match gets', () => {
  assert.deepEqual(analyzeRegex('^(un|re)(?:x)(.)$').regions, [{ s: 1, e: 8, color: 0 }, { s: 13, e: 16, color: 1 }]);
  assert.deepEqual(analyzeRegex('c.t').regions, []);
});

test('a Regex backreference takes its group\'s color; past the group count it is an escape', () => {
  const r = analyzeRegex('(a)(b)\\2\\1\\3');
  assert.deepEqual(r.regions.slice(2), [{ s: 6, e: 8, color: 1 }, { s: 8, e: 10, color: 0 }]);
  assert.equal(text(r.reading), 'Finds entries that contain group 1 (A), then group 2 (B), then group 2 again, then group 1 again, then 3 anywhere inside.');
});

test('a replacement\'s `$N` takes group N\'s color, and a missing group is bad', () => {
  const r = analyzeReplacement('$2-$1$&$3', '(a)(b)');
  assert.deepEqual(r.regions, [{ s: 0, e: 2, color: 1 }, { s: 3, e: 5, color: 0 }, { s: 5, e: 7, color: 0 }]);
  assert.deepEqual(r.tokens.map(t => t.kind), ['esc', 'esc', 'esc', 'bad']);
  assert.deepEqual(analyzeReplacement('$&s', 'cat').regions, []);
  assert.deepEqual(analyzeReplacement('$1', 'cat').tokens, [{ s: 0, e: 2, kind: 'bad' }]);
});

test('a quantifier points at the atom it repeats, and a paren at its partner', () => {
  const r = analyzeRegex('(ab)+');
  const plus = tokenAt(r.tokens, 5);
  assert.deepEqual(plus.target, [0, 4]);
  assert.deepEqual(tokenAt(r.tokens, 1).pair, [3, 4]);
});

test('Search syntax typed into Regex gets a hint with both fixes', () => {
  const [h] = analyzeRegex('un*ed').hints;
  assert.match(text(h.msg), /any number of Ns/);
  assert.deepEqual(fixLabels(h.fixes), ['Use un.*ed', 'Use Search']);
});

test('an anchored regex Search can express offers to move it there', () => {
  const h = analyzeRegex('^c.t$').hints.find(x => x.tip);
  assert.deepEqual(h.fixes, [{ label: 'Use Search', tool: 'search', text: 'c?t', mode: 'full' }]);
  assert.equal(analyzeRegex('^c.+t$').hints.length, 0);
});

test('Regex errors only when the browser rejects the pattern', () => {
  assert.deepEqual([analyzeRegex('^(ab').error.s, analyzeRegex('^(ab').error.e], [1, 2]);
  assert.deepEqual(fixLabels(analyzeRegex('*ing').error.fixes), ['Use .*']);
  assert.equal(analyzeRegex('a{2,4}?').error, null);
});

// ─── Search ───────────────────────────────────────────────────────────────────

test('a backwards range in Search is an error with a swap fix', () => {
  const r = analyzeSearch('[z-a]*');
  assert.deepEqual([r.error.s, r.error.e], [1, 4]);
  assert.deepEqual(r.error.fixes, [{ label: 'Use a-z', s: 1, e: 4, text: 'a-z' }]);
});

test('punctuation and an unclosed [ stay literals in Search', () => {
  assert.equal(analyzeSearch('u.s.').error, null);
  assert.equal(analyzeSearch('u.s.').hints.length, 0);
  assert.equal(analyzeSearch('[ab').error, null);
});

test('regex-only constructs in Search hint at the Regex tool', () => {
  assert.deepEqual(fixLabels(analyzeSearch('^cat.*').hints[0].fixes), ['Use Regex']);
});

test('pipes in Search read as either/or', () => {
  assert.equal(text(analyzeSearch('ale|p*r', { mode: 'full' }).reading), 'Finds entries that are exactly either ALE or P, then anything, then R.');
  assert.equal(text(analyzeSearch('ale|').reading), 'Finds entries that contain ALE anywhere inside.');
  assert.equal(analyzeSearch('|').reading, null);
});

// ─── Shared ───────────────────────────────────────────────────────────────────

test('an unfinished construct at the end stays quiet while the caret is on it', () => {
  const r = analyzeRegex('^(ab');
  assert.equal(errorVisible(r.error, '^(ab', 4), false);
  assert.equal(errorVisible(r.error, '^(ab', -1), true);
  const dot = analyzeUmiaq('l.ve');
  assert.equal(errorVisible(dot.error, 'l.ve', 4), true);
});

const DIALECT = { umiaq: analyzeUmiaq, regex: analyzeRegex, search: analyzeSearch };

// [dialect, query typed so far, does its error show with the caret at the end?]
const AT_END = [
  // More typing can't fix these, so they show at once.
  ['umiaq', 'l.', true],
  ['umiaq', 'ab$', true],
  ['umiaq', 'ab(', true],
  ["umiaq", "ab'", true],
  ['umiaq', 'ab\\c', true],
  ['umiaq', 'ab/', true],
  ['umiaq', '//', true],
  ['umiaq', '/(', true],
  ['umiaq', '/abC', true],
  ['umiaq', 'A;A=b?C', true],
  ['umiaq', '[aB]', true],
  ['umiaq', '[!a]', true],
  ['umiaq', 'x:', true],
  ['umiaq', 'A;|~A|=3', true],
  ['umiaq', 'A;|A|>3-5', true],
  ['umiaq', 'A;A B=x', true],
  ['umiaq', 'ab-', true],
  ['umiaq', 'ab+', true],
  ['umiaq', '7-a', true],
  ['regex', 'ab)', true],
  ['regex', '*', true],
  ['regex', 'a(+', true],
  ['regex', 'a|?', true],
  ['regex', 'a(*', true],
  ['regex', 'a{5,3}', true],
  ['regex', '(?x', true],
  ['search', '[z-a]', true],
  ['search', '[#-a]', true],
  // The next keystroke may fix these, so they wait.
  ['umiaq', '[ab', false],
  ['umiaq', '~', false],
  ['umiaq', 'ab\\', false],
  ['umiaq', 'A!', false],
  ['umiaq', '7-', false],
  ['umiaq', '10+', false],
  ['umiaq', '7-9', false],
  ['umiaq', 'A!=', false],
  ['umiaq', 'A=', false],
  ['umiaq', '|A', false],
  ['umiaq', 'A;|A|', false],
  ['umiaq', 'A;|A|=|B', false],
  ['umiaq', 'A;|A|=', false],
  ['umiaq', '/', false],
  ['regex', '(ab', false],
  ['regex', '[ab', false],
  ['regex', 'ab\\', false],
  ['regex', '(?', false],
  ['regex', '(?<', false],
  ['regex', '(?<na', false],
];

test('an error shows at the end at once exactly when more typing cannot fix it', () => {
  for (const [dialect, q, shown] of AT_END) {
    const { error } = DIALECT[dialect](q);
    assert.ok(error, `${dialect} ${q} should have an error`);
    assert.equal(errorVisible(error, q, q.length), shown, `${dialect} ${q}`);
  }
});

test('a waiting error shows once the caret moves off it or the box loses focus', () => {
  for (const [dialect, q, shown] of AT_END) {
    if (shown) continue;
    const { error } = DIALECT[dialect](q);
    assert.equal(errorVisible(error, q, -1), true, `${dialect} ${q} unfocused`);
    if (error.s > 0) assert.equal(errorVisible(error, q, error.s - 1), true, `${dialect} ${q} caret before it`);
  }
});

// Typing a valid query one character at a time must never flash an error at the caret.
const VALID = {
  umiaq: ['AB;A!=B', '7-9:A~A', '10+:AB', 'A;|A|=3-5', 'A;|A|>=2', 'AB;|A|=|B|', 'A;A=[^aeiou]*', '/abc?', 'l\\.ve', 'ab\\ cd', 'A;|A|!=3'],
  regex: ['(?:ab)+', '(?<n>a)\\k<n>', '(?=a)b', '(?<!x)y', '(?!q)u', '[a-z]{2,4}?', '^a|b$', 'a\\.b', '(a|b)\\1', 'x{3}'],
  search: ['[a-m]*', 'c?t', 'ale|p*r', '[^aeiou]#@', 'u.s.'],
};

test('typing a valid query never shows an error along the way', () => {
  for (const [dialect, queries] of Object.entries(VALID)) {
    for (const q of queries) {
      assert.equal(DIALECT[dialect](q).error, null, `${dialect} ${q} should be valid`);
      for (let n = 1; n <= q.length; n++) {
        const prefix = q.slice(0, n);
        assert.equal(errorVisible(DIALECT[dialect](prefix).error, prefix, n), false, `${dialect} ${q} at ${prefix}`);
      }
    }
  }
});

test('errorVisible applies each timing at the end, mid-text and unfocused', () => {
  const span = { s: 2, e: 3 };
  const cases = [
    [{}, 'ab.', 3, false],
    [{}, 'ab. ', 4, false],
    [{}, 'ab.c', 4, true],
    [{}, 'ab.c', 3, true],
    [{ pending: true }, 'ab.', 3, false],
    [{ pending: true }, 'ab.c', 4, false],
    [{ pending: true }, 'ab.c', 1, true],
    [{ final: true }, 'ab.', 3, true],
    [{ final: true }, 'ab.c', 4, true],
  ];
  for (const [timing, text, caret, visible] of cases) {
    const err = { ...span, ...timing };
    assert.equal(errorVisible(err, text, caret), visible, `${JSON.stringify(timing)} ${text} @${caret}`);
    assert.equal(errorVisible(err, text, -1), true);
  }
  assert.equal(errorVisible(null, 'ab', 2), false);
});

// ─── Phone search ─────────────────────────────────────────────────────────────

test('Phone search colors sounds and wildcards, and leaves words plain', () => {
  const kinds = analyzePhone('S no [AA AO] @').tokens.map(t => t.kind);
  assert.deepEqual(kinds, ['sound', 'op', 'op', 'sound', 'sound', 'wild']);
});

test('capitals that aren’t sounds are an error offering the word', () => {
  const r = analyzePhone('KNIGHT');
  assert.deepEqual([r.error.s, r.error.e], [2, 3]);
  assert.deepEqual(fixLabels(r.error.fixes), ['Use the word knight']);
  assert.deepEqual(fixLabels(analyzePhone('I').error.fixes), ['Use the word i']);
});

test('a lone lowercase letter hints at its sound', () => {
  const r = analyzePhone('s');
  assert.equal(r.error, null);
  assert.deepEqual(r.hints.flatMap(h => fixLabels(h.fixes)), ['Use S']);
  assert.deepEqual(analyzePhone('a').hints, []);
});

test('Phone search errors: stress, parentheses, and what a replacement can’t hold', () => {
  assert.match(text(analyzePhone('B1').error.msg), /consonant/);
  assert.match(text(analyzePhone('AA4').error.msg), /stress/);
  assert.match(text(analyzePhone('S (N) OW').error.msg), /start or the end/);
  assert.ok(analyzePhone('[AA AO').error.pending);
  assert.match(text(analyzePhone('S *', { replacement: true }).error.msg), /replacement/);
  assert.equal(analyzePhone('S [AA AO] T | K @ (NG)|(^ S) N OW (^ Z)').error, null);
});
