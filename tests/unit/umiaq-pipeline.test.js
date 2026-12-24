import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executePipeline, rowLastEntry } from '../../site/src/engine/executor.js';
import umiaqTool from '../../site/src/engine/tools/umiaq.js';
import { parseUmiaqQuery } from '../../site/src/engine/umiaq.js';

function toolRow(def, params) {
  return {
    tool: 'umiaq', def, params, grouped: false, invert: false,
    kind: () => (typeof def.kind === 'function' ? def.kind(params, false) : def.kind),
    isInert: () => (def.isInert ? def.isInert(params) : false),
    glyph: () => (def.glyph ? def.glyph(params) : null),
    inverted: () => false,
    reversed: () => false, marksMany: () => false,
    inputHi: () => def.input === 'highlight',
    outputHi: () => def.output === 'highlight',
    inputShown: () => def.input !== 'hidden',
    outputShown: () => def.output !== 'hidden',
  };
}

const inertSearch = {
  tool: 'search', def: { input: 'highlight' }, params: {}, grouped: false, invert: false,
  kind: () => 'filter', isInert: () => true, glyph: () => null, inverted: () => false,
  reversed: () => false, marksMany: () => false, inputHi: () => true, outputHi: () => false,
};

function mergedWordlist(norms) {
  const entries = norms.map((n, i) => ({ norm: n, display: null, score: 100 - i, comment: '', _i: i }));
  return { entries, norms: new Set(entries.map(e => e.norm)) };
}

async function run(query, norms) {
  const wl = mergedWordlist(norms);
  return executePipeline(wl, [toolRow(umiaqTool, { query: query }), inertSearch], null);
}

test('pipeline: a single-pattern query is an arity-1 filter', async () => {
  const res = await run('c?t', ['cat', 'cot', 'dog', 'cut']);
  assert.equal(res.laneKind, 'single');
  assert.equal(res.atomCount, 1);
  assert.deepEqual(res.rows.map(r => rowLastEntry(r).norm).sort(), ['cat', 'cot', 'cut']);
});

test('pipeline: a single variable pattern filters per word', async () => {
  const res = await run('AA', ['gaga', 'mama', 'cat', 'tutu']);
  assert.equal(res.laneKind, 'single');
  assert.deepEqual(res.rows.map(r => rowLastEntry(r).norm).sort(), ['gaga', 'mama', 'tutu']);
});

test('pipeline: a multi-pattern query produces arity-N tuples', async () => {
  const res = await run('AB;BA', ['ape', 'pea', 'bro', 'rob', 'dog']);
  assert.equal(res.laneKind, 'record');
  assert.equal(res.atomCount, 1);
  const tuples = res.rows.map(g => g.chains.map(c => rowLastEntry(c).norm))
    .sort((a, b) => a.join().localeCompare(b.join()));
  assert.deepEqual(tuples, [['ape', 'pea'], ['bro', 'rob'], ['pea', 'ape'], ['rob', 'bro']]);
});

test('pipeline: an affix-path query flows through the executor like any tuple run', async () => {
  const res = await run('AandB;X;AX;XB', ['cockandbull', 'pit', 'cockpit', 'pitbull', 'dog']);
  assert.equal(res.laneKind, 'record');
  const tuples = res.rows.map(g => g.chains.map(c => rowLastEntry(c).norm));
  assert.deepEqual(tuples, [['cockandbull', 'pit', 'cockpit', 'pitbull']]);
});

test('pipeline: each tuple is a multi-lane row, one single-atom chain per lane', async () => {
  const res = await run('AB;BA;|A|=1', ['ape', 'pea']);
  assert.equal(res.rows.length, 1);
  const tuple = res.rows[0];
  assert.equal(tuple.chains.length, 2);
  for (const chain of tuple.chains) assert.equal(chain.atoms.length, 1);
  assert.equal(tuple._count, 2);
});

test('pipeline: an empty or invalid query is inert (transparent)', async () => {
  for (const q of ['', '//abc']) {
    const res = await run(q, ['cat', 'dog']);
    assert.equal(res.laneKind, 'single');
    assert.deepEqual(res.rows.map(r => rowLastEntry(r).norm).sort(), ['cat', 'dog']);
  }
});

test('pipeline: a non-capped tuple run reports capped false', async () => {
  const res = await run('AB;BA', ['ape', 'pea', 'bro', 'rob']);
  assert.equal(res.capped, false);
});

test('pipeline: a tuple run that hit its ceiling propagates capped through the result', async () => {
  const wl = mergedWordlist(['ape', 'pea']);
  const stubTupleTool = {
    kind: () => 'tuple', isInert: () => false,
    prepare: p => p, findTuples: () => ({ tuples: [], capped: true }),
  };
  const res = await executePipeline(wl, [toolRow(stubTupleTool, {}), inertSearch], null);
  assert.equal(res.capped, true);
});

test('pipeline: a truncated tuple run folds into capped (one "there are more" fact)', async () => {
  const wl = mergedWordlist(['ape', 'pea']);
  const stubTupleTool = {
    kind: () => 'tuple', isInert: () => false,
    prepare: p => p, findTuples: () => ({ tuples: [], capped: false, truncated: true }),
  };
  const res = await executePipeline(wl, [toolRow(stubTupleTool, {}), inertSearch], null);
  assert.equal(res.capped, true);
});

test('parse: a broken query reports its message; a valid or half-typed one is silent', () => {
  const parseError = query => { const p = parseUmiaqQuery(query); return p.ok || p.empty ? null : p.error; };
  assert.match(parseError('a.b'), /unexpected character/);
  assert.match(parseError('a[bc'), /unclosed/);
  assert.equal(parseError('AB'), null);
  assert.equal(parseError(''), null);
  assert.equal(parseError('AB;'), null);
});
