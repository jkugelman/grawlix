'use strict';

import { hasCmuDict } from '../cmu-dict.js';
import { rhymingPartsOf, lastWordKey } from '../rhyme-keys.js';
import { SPACING_PASS } from '../space-out.js';
import { phoneticSpacing, spacedReading, typedReading } from '../phone-reading.js';

export default {
  name: 'Rhymes', icon: '🎵', category: 'phonetics', released: '2026-06-16',
  desc: 'Rhyming words and phrases',
  details: 'Compares sounds, not spelling. Whole, Strict and Loose set how much has to match.',
  keywords: 'sound poem ending phonetic',
  examples: [
    { in: 'rhyme', out: ['climb', 'key lime', 'wasted no time', 'cybercrime', 'street mime', 'naptime'] },
  ],
  assets: ['cmudict', 'cmuSupplement', 'unigrams'],
  passes: [SPACING_PASS],
  params: [
    { placeholder: 'entry' },
    { key: 'match', type: 'range', default: 'loose',
      choices: [
        { value: 'whole', label: 'Whole' },
        { value: 'strict', label: 'Strict' },
        { value: 'loose', label: 'Loose' },
      ] },
  ],
  kind: 'filter', input: 'plain', output: 'plain',
  matchOn: 'display',
  isInert: params => !(params.entry || '').trim(),
  async prepare(params, ctx) {
    const spacing = await phoneticSpacing(ctx);
    const entry = typedReading((params.entry || '').trim(), spacing);
    const mode = params.match || 'loose';
    return { targetParts: rhymingPartsOf(entry, mode), targetLastWord: lastWordKey(entry), mode, spacing };
  },
  run(display, prepared) {
    if (!hasCmuDict() || !prepared.targetParts.length) return false;
    const reading = spacedReading(display, prepared.spacing);
    // Same last word is a repeat, not a rhyme — "Agatha"/"Aunt Agatha", or a word with itself.
    if (lastWordKey(reading) === prepared.targetLastWord) return false;
    for (const part of rhymingPartsOf(reading, prepared.mode)) {
      if (prepared.targetParts.includes(part)) return true;
    }
    return false;
  },
  group: {
    passes: [SPACING_PASS],
    weights: { keys: 4, groups: 3 },
    async prepare(params, ctx) {
      return { mode: params.match || 'loose', spacing: await phoneticSpacing(ctx) };
    },
    key: (display, prepared) => rhymingPartsOf(spacedReading(display, prepared.spacing), prepared.mode),
    // All one word ("Agatha"/"Aunt Agatha") is a repeat; a real family needs ≥2 distinct
    // rhyming words. Read off the spaced form, so ROADRAGE and PARKINGRAGE count as one.
    keepGroup: (members, prepared) =>
      new Set(members.map(m => lastWordKey(spacedReading(m, prepared.spacing)))).size >= 2,
  },
};
