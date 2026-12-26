'use strict';

import { hasCmuDict } from '../cmu-dict.js';
import { SPACING_PASS } from '../space-out.js';
import { phoneticSpacing, readAloud } from '../phone-reading.js';

// A tool that matches or groups entries by a key of how they sound. Entries are read with
// `lookup`; `keysOf(reading, mode)` gives an entry's keys, one per way to say it, and
// `repeatOf(reading)`, where given, names what two entries can share without a match.
export function makeSoundMatchTool({ modes, lookup, keysOf, repeatOf = null, columns, ...about }) {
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
      const entry = readAloud((params.entry || '').trim(), spacing, lookup, true);
      const mode = params.match || 'loose';
      return { targetKeys: keysOf(entry, mode), repeat: repeatOf?.(entry), mode, spacing };
    },
    run(display, { targetKeys, repeat, mode, spacing }) {
      if (!hasCmuDict() || !targetKeys.length) return false;
      const reading = readAloud(display, spacing, lookup);
      if (repeatOf && repeatOf(reading) === repeat) return false;
      return keysOf(reading, mode).some(key => targetKeys.includes(key));
    },
    group: {
      passes: [SPACING_PASS],
      weights: { keys: 4, groups: 3 },
      async prepare(params, ctx) {
        return { mode: params.match || 'loose', spacing: await phoneticSpacing(ctx) };
      },
      key: (display, { mode, spacing }) => keysOf(readAloud(display, spacing, lookup), mode),
      // Read aloud, so ROADRAGE and PARKINGRAGE count as one RAGE.
      ...(repeatOf && { keepGroup: (members, { spacing }) => new Set(members.map(m => repeatOf(readAloud(m, spacing, lookup)))).size >= 2 }),
      ...(columns && { columns }),
    },
  };
}
