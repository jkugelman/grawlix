'use strict';

import { lastWordKey, rhymeSoundsOf, rhymingPartsOf } from '../rhyme-keys.js';
import { makeSoundMatchTool } from './sound_match.js';

export default makeSoundMatchTool({
  name: 'Rhymes', icon: '🎵', released: '2026-06-16',
  desc: 'Rhyming words and phrases',
  details: 'Compares sounds, not spelling. Whole, Strict and Loose set how much has to match.',
  keywords: 'sound poem ending phonetic',
  examples: [
    { in: 'rhyme', out: ['climb', 'key lime', 'wasted no time', 'cybercrime', 'street mime', 'naptime'] },
  ],
  modes: ['Whole', 'Strict', 'Loose'],
  lookup: rhymeSoundsOf,
  needsAll: mode => mode === 'whole',
  keysOf: rhymingPartsOf,
  // The same last word is a repeat, not a rhyme: AGATHA / AUNT AGATHA.
  repeatOf: lastWordKey,
});
