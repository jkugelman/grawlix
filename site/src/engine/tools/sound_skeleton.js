'use strict';

import { loadCmuDict, hasCmuDict, soundSkeletonsOf } from '../phonetics.js';
import { buildSpacingTable, loadSpacingCorpus, SPACING_PASS } from '../space-out.js';
import { spacedReading, typedReading } from '../phone-reading.js';

async function ensureDict() {
  try {
    await loadCmuDict();
  } catch {
    throw new Error('Couldn’t load the pronunciation dictionary — check your connection.');
  }
}

async function prepareSpacing(ctx) {
  await ensureDict();
  await loadSpacingCorpus();
  return buildSpacingTable(ctx);
}

export function makeSoundSkeletonTool({ name, icon, desc, keywords, examples, kind, column }) {
  const keysOf = (text, mode) => soundSkeletonsOf(text, kind, mode);
  return {
    name, icon, category: 'phonetics', desc, keywords, examples,
    details: 'Compares sounds, not spelling. Strict and Loose set how closely they have to match.',
    assets: ['cmudict', 'cmuSupplement', 'unigrams'],
    passes: [SPACING_PASS],
    params: [
      { placeholder: 'entry' },
      { key: 'match', type: 'range', default: 'loose',
        choices: [
          { value: 'strict', label: 'Strict' },
          { value: 'loose', label: 'Loose' },
        ] },
    ],
    kind: 'filter', input: 'plain', output: 'plain',
    matchOn: 'display',
    isInert: params => !(params.entry || '').trim(),
    async prepare(params, ctx) {
      const spacing = await prepareSpacing(ctx);
      const mode = params.match || 'loose';
      return { targetKeys: keysOf(typedReading((params.entry || '').trim(), spacing), mode), mode, spacing };
    },
    run(display, prepared) {
      if (!hasCmuDict() || !prepared.targetKeys.length) return false;
      return keysOf(spacedReading(display, prepared.spacing), prepared.mode)
        .some(key => prepared.targetKeys.includes(key));
    },
    group: {
      passes: [SPACING_PASS],
      weights: { keys: 4, groups: 3 },
      async prepare(params, ctx) {
        return { mode: params.match || 'loose', spacing: await prepareSpacing(ctx) };
      },
      key: (display, prepared) => keysOf(spacedReading(display, prepared.spacing), prepared.mode),
      columns: [
        { label: column, value: g => g.key.split(' ').length, firstSort: 'desc' },
      ],
    },
  };
}
