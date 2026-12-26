'use strict';

import { skeletonsOf, soundSkeletonsOf } from '../rhyme-keys.js';
import { makeSoundMatchTool } from './sound_match.js';

export default makeSoundMatchTool({
  name: 'Assonance', icon: '👄', released: '2026-12-23',
  desc: 'Same vowel sounds in order',
  details: 'Compares sounds, not spelling. Strict and Loose set how closely they have to match.',
  keywords: 'poem phonetic pronunciation',
  examples: [
    { in: 'outhouse', out: ['brown cow', 'cow town'] },
    { in: 'cost a pretty penny', out: ['drop and give me twenty'] },
    { in: 'doctor-recommended', out: ['watermelon helmet'] },
    { in: 'pizza Margherita', out: ['deepest darkest secret'] },
    { in: 'profit and loss statement', out: ['Amundsen-Scott Station'] },
    { in: 'saguaro cactus', out: ['supporting actress'] },
  ],
  modes: ['Strict', 'Loose'],
  lookup: skeletonsOf,
  keysOf: (reading, mode) => soundSkeletonsOf(reading, 'vowels', mode),
  columns: [{ label: 'Vowels', value: g => g.key.split(' ').length, firstSort: 'desc' }],
});
