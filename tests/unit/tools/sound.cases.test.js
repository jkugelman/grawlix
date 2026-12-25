import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCmuDict, setCmuDict } from '../../../site/src/engine/phonetics.js';
import { invalidateUnigramCorpus } from '../../../site/src/engine/segmenter.js';
import { sameVisible, visible } from './harness.js';
import { CASES } from './sound.cases.js';

const read = path => parseCmuDict(readFileSync(new URL(path, import.meta.url), 'utf8'));
const CMU = read('../fixtures/cmu-cases.dict'), SUPPLEMENT = read('../../../site/data/cmu-supplement.dict');

for (const { tool, typed, match, finds, misses } of CASES) {
  const about = [...finds, ...misses.map(entry => `not ${entry}`)].join(', ');
  test(`${tool} ${match ?? ''} ${typed}: ${about}`, async () => {
    invalidateUnigramCorpus();
    setCmuDict(CMU, SUPPLEMENT);
    sameVisible(await visible([...finds, ...misses], [{ tool, params: { entry: typed, ...(match && { match }) } }]), finds);
  });
}
