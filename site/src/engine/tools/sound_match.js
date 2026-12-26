'use strict';

import { hasCmuDict } from '../cmu-dict.js';
import { SPACING_PASS } from '../space-out.js';
import { lastWordAloud, phoneticSpacing, readAloud, typedAloud } from '../phone-reading.js';

// A tool that matches or groups entries by a key of how they sound. Entries are read with
// `lookup`; `keysOf(reading, mode)` gives one's keys, one per way to say it, and `repeatOf(reading)`,
// where given, names what two entries can share without a match, from the last word alone.
// Where `needsAll(mode)` is false, the keys need no more than that either.
export function makeSoundMatchTool({ modes, lookup, keysOf, needsAll = () => true, repeatOf = null, columns, ...about }) {
  const read = (display, mode, spacing) => (needsAll(mode) ? readAloud : lastWordAloud)(display, spacing, lookup);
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
      const mode = params.match || 'loose';
      const entry = typedAloud((params.entry || '').trim(), spacing, lookup);
      return { targetKeys: keysOf(entry, mode), repeat: repeatOf?.(entry), mode, spacing };
    },
    run(display, { targetKeys, repeat, mode, spacing }) {
      if (!hasCmuDict() || !targetKeys.length) return false;
      const reading = read(display, mode, spacing);
      return keysOf(reading, mode).some(key => targetKeys.includes(key)) && !(repeatOf && repeatOf(reading) === repeat);
    },
    group: {
      passes: [SPACING_PASS],
      weights: { keys: 4, groups: 3 },
      async prepare(params, ctx) {
        return { mode: params.match || 'loose', spacing: await phoneticSpacing(ctx) };
      },
      key: (display, { mode, spacing }) => keysOf(read(display, mode, spacing), mode),
      // Read aloud, so ROADRAGE and PARKINGRAGE count as one RAGE.
      ...(repeatOf && {
        keepGroup(members, { spacing }) {
          const repeat = member => repeatOf(lastWordAloud(member, spacing, lookup));
          const first = repeat(members[0]);
          return members.some(member => repeat(member) !== first);
        },
      }),
      ...(columns && { columns }),
    },
  };
}
