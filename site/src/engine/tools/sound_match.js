'use strict';

import { hasCmuDict } from '../cmu-dict.js';
import { SPACING_PASS } from '../space-out.js';
import { phoneticSpacing, spacedReading, typedReading } from '../phone-reading.js';

// A tool that matches or groups entries by a key of how they sound. `keysOf(reading, mode)`
// gives an entry's keys, one per way to say it. `repeatOf(reading)`, where given, names what
// two entries can share without counting as a match.
export function makeSoundMatchTool({ modes, keysOf, repeatOf = null, columns, ...about }) {
  return {
    category: 'phonetics',
    ...about,
    assets: ['cmudict', 'cmuSupplement', 'unigrams'],
    passes: [SPACING_PASS],
    params: [
      { placeholder: 'entry' },
      { key: 'match', type: 'range', default: 'loose', choices: modes.map(label => ({ value: label.toLowerCase(), label })) },
    ],
    kind: 'filter', input: 'plain', output: 'plain',
    matchOn: 'display',
    isInert: params => !(params.entry || '').trim(),
    async prepare(params, ctx) {
      const spacing = await phoneticSpacing(ctx);
      const entry = typedReading((params.entry || '').trim(), spacing);
      const mode = params.match || 'loose';
      return { targetKeys: keysOf(entry, mode), repeat: repeatOf?.(entry), mode, spacing };
    },
    run(display, { targetKeys, repeat, mode, spacing }) {
      if (!hasCmuDict() || !targetKeys.length) return false;
      const reading = spacedReading(display, spacing);
      if (repeatOf && repeatOf(reading) === repeat) return false;
      return keysOf(reading, mode).some(key => targetKeys.includes(key));
    },
    group: {
      passes: [SPACING_PASS],
      weights: { keys: 4, groups: 3 },
      async prepare(params, ctx) {
        return { mode: params.match || 'loose', spacing: await phoneticSpacing(ctx) };
      },
      key: (display, { mode, spacing }) => keysOf(spacedReading(display, spacing), mode),
      // Read off the spaced form, so ROADRAGE and PARKINGRAGE count as one RAGE.
      ...(repeatOf && { keepGroup: (members, { spacing }) => new Set(members.map(m => repeatOf(spacedReading(m, spacing)))).size >= 2 }),
      ...(columns && { columns }),
    },
  };
}
