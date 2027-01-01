import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TOOLS, TOOL_CATEGORIES, DEFAULT_FAVORITES } from '../../site/src/engine/tools.js';
import { parseExample, renderExample, switchedInfo } from '../../site/src/engine/tool-examples.js';
import { displayOf, toNorm, projectRangesToDisplay } from '../../site/src/engine/norm.js';
import { renderHighlightedText } from '../../site/src/engine/search.js';
import { rowAtoms } from '../../site/src/engine/executor.js';
import { setCmuDict, parseCmuDict } from '../../site/src/engine/cmu-dict.js';
import { setUnigramCorpus, invalidateUnigramCorpus } from '../../site/src/engine/segmenter.js';
import { configureAssetIO } from '../../site/src/engine/data-asset.js';
import { wordnetAsset } from '../../site/src/engine/twins-wordnet.js';
import { run } from './tools/harness.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

setCmuDict(parseCmuDict(read('./fixtures/example-words.dict')));
configureAssetIO({
  idbGet: async key => (key === wordnetAsset.dataIdbKey ? read('../../site/data/twins-wordnet.txt') : null),
  idbPut: async () => {},
});
await wordnetAsset.load();

const texts = markup => parseExample(markup).entries.map(e => e.text);
const renderEntries = markup => parseExample(markup).entries.map(e => renderHighlightedText(e.text, e.ranges));
const marked = markup => parseExample(markup).entries.flatMap(e => e.ranges.map(r => toNorm(e.text.slice(r.start, r.end))));
const renderAtom = a => renderHighlightedText(displayOf(a.wlEntry), projectRangesToDisplay(a.highlights, a.wlEntry));
const circled = s => [...s].find(c => /[Ⓐ-Ⓩⓐ-ⓩ]/u.test(c));
const uncircled = s => s.replace(/[Ⓐ-Ⓩⓐ-ⓩ]/gu, c => c.normalize('NFKD').toLowerCase());

function setup(tool, { in: input = '', note }, out) {
  const outs = texts(out), ins = input ? texts(input) : [];
  const key = TOOLS[tool].params[0]?.key;
  switch (tool) {
    case 'head_off': case 'back_off': case 'remove':
      return { params: { [key]: marked(input)[0] }, entries: [...ins, ...outs] };
    case 'rebus':
      return { params: { string: [marked(input)[0]], symbol: [circled(outs[0])] }, entries: ins };
    case 'optional_letters':
      return { params: {}, entries: [uncircled(outs[0]), outs[0].replace(circled(outs[0]), '')] };
    case 'space_out': return { params: {}, entries: [...ins, ...outs[0].split(' ')] };
    case 'semordnilap': return { params: {}, entries: [...ins, ...outs] };
    case 'spoonerisms': if (note?.startsWith('DIY')) return { params: { match: 'diy' }, entries: [...outs, ...note.split(': ')[1].split(' ')] };
      return { params: { match: note?.startsWith('loose') ? 'loose' : 'strict' }, entries: outs };
    case 'twins': return { params: { [key]: input }, entries: TWINS_LIST };
    case 'double_date': {
      // The … stands where the phrase's word goes: `blue…` is a partner before it.
      const words = outs[0].split(' '), [first, second = first] = ins;
      const sideOf = partner => (partner.endsWith('…') ? 'before' : 'after');
      return {
        params: { first, second, 'first-side': sideOf(first), 'second-side': sideOf(second) },
        entries: [outs[0], first.replace('…', words[0]), second.replace('…', words[1])],
      };
    }
    case 'caesar': return { params: { [key]: input, shift: String(Number(note)) }, entries: outs };
    case 'weave': return { params: { [key]: ins[0] }, entries: [...ins, ...outs] };
    default: return { params: input ? { [key]: input } : {}, entries: outs };
  }
}

function shown(tool, row) {
  if (row.chains) return row.chains.map(c => renderAtom(rowAtoms(c).at(-1)));
  const atoms = rowAtoms(row);
  return [atoms[0], atoms.at(-1)].map(renderAtom);
}

// Twins weighs shared letters by how rare they are across the list, so its
// examples need each other around them: alone, `psilocybin` finds nothing.
const TWINS_LIST = TOOLS.twins.examples.flatMap(e => [e.in, ...e.out]);

async function finds(tool, example, out) {
  const { params, entries } = setup(tool, example, out);
  const { rows, laneKind } = await run(entries, [{ tool, params }]);
  const want = renderEntries(out);
  const wantIn = example.in ? renderEntries(example.in) : [];
  const results = rows.map(r => shown(tool, r));
  const has = results.some(lanes => {
    if (tool === 'weave') return lanes[0] === want[0] && wantIn.every(w => lanes.includes(w));
    if (laneKind !== 'single' || want.length > 1) return want.every(w => lanes.includes(w));
    if (tool === 'semordnilap') return lanes.includes(want[0]) && lanes.includes(wantIn[0]);
    if (['head_off', 'back_off', 'remove'].includes(tool)) return lanes[0] === wantIn[0] && lanes[1] === want[0];
    return lanes.at(-1) === want[0];
  });
  return { has, results };
}

for (const [tool, def] of Object.entries(TOOLS)) {
  test(`${tool}: finds its own examples, highlighted as shown`, async () => {
    assert.ok(def.examples.length);
    if (tool === 'space_out') setUnigramCorpus({ space: -3, out: -2, what: -2, a: -1, rip: -4, got: -3, the: -1, stink: -5, eye: -4 });
    else invalidateUnigramCorpus();
    for (const example of def.examples) {
      for (const out of example.out) {
        const { has, results } = await finds(tool, example, out);
        assert.ok(has, `${example.in ?? ''} → ${out}\nthe tool shows: ${JSON.stringify(results)}`);
      }
    }
  });
}

for (const [tool, def] of Object.entries(TOOLS).filter(([, d]) => d.reversible)) {
  test(`${tool}: finds its examples when switched, highlighted as shown`, async () => {
    const info = switchedInfo(def);
    assert.ok(info.desc && info.details.includes(`Switch to ${def.name}`), 'switched text');
    assert.ok(def.details.includes(`Switch to ${def.reverseName}`), 'text');
    for (const { in: input, out: [out] } of info.examples) {
      const params = { pattern: marked(out)[0] };
      const { rows } = await run([...texts(input), ...texts(out)], [{ tool, params, reverse: true }]);
      const results = rows.map(r => shown(tool, r));
      assert.ok(results.some(([a, b]) => a === renderExample(input) && b === renderExample(out)),
        `${input} → ${out}\nthe tool shows: ${JSON.stringify(results)}`);
    }
  });
}

test('every tool has a category, a description, and keywords', () => {
  const ids = new Set(TOOL_CATEGORIES.map(c => c.id));
  for (const [tool, def] of Object.entries(TOOLS)) {
    assert.ok(ids.has(def.category), `${tool}: category ${def.category}`);
    assert.ok(def.desc && def.keywords, tool);
  }
  for (const tool of DEFAULT_FAVORITES) assert.ok(TOOLS[tool], tool);
});

test('renderExample separates the entries of one result', () => {
  assert.equal(renderExample('[A:low]-[B:cal] · [-:x]y'),
    '<span class="hl-umiaq-var-0">low</span>-<span class="hl-umiaq-var-1">cal</span>'
    + '<span class="example-sep">·</span><span class="hl-removed">x</span>y');
});
