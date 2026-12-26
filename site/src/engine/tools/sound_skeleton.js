'use strict';

import { hasCmuDict } from '../cmu-dict.js';
import { soundSkeletonsOf } from '../rhyme-keys.js';
import { SPACING_PASS } from '../space-out.js';
import { phoneticSpacing, spacedReading, typedReading } from '../phone-reading.js';

export function makeSoundSkeletonTool({ name, icon, released, desc, keywords, examples, kind, column }) {
  const keysOf = (text, mode) => soundSkeletonsOf(text, kind, mode);
  return {
    name, icon, category: 'phonetics', released, desc, keywords, examples,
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
      const spacing = await phoneticSpacing(ctx);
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
        return { mode: params.match || 'loose', spacing: await phoneticSpacing(ctx) };
      },
      key: (display, prepared) => keysOf(spacedReading(display, prepared.spacing), prepared.mode),
      columns: [
        { label: column, value: g => g.key.split(' ').length, firstSort: 'desc' },
      ],
    },
  };
}
