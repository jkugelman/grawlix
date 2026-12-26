'use strict';

import { skeletonsOf, soundSkeletonsOf } from '../rhyme-keys.js';
import { makeSoundMatchTool } from './sound_match.js';

export default makeSoundMatchTool({
  name: 'Consonance', icon: '👅', released: '2026-12-23',
  desc: 'Same consonant sounds in order',
  details: 'Compares sounds, not spelling. Strict and Loose set how closely they have to match.',
  keywords: 'poem phonetic pronunciation',
  examples: [
    { in: 'carrot cake', out: ['karate kick'] },
    { in: 'Easter Eggs', out: ['stargaze'] },
    { in: 'bad apples', out: ['body pillows'] },
    { in: 'hot diggity', out: ['hotdog it'] },
    { in: 'no-look pass', out: ['in all caps'] },
    { in: 'know your enemy', out: ['new year, new me'] },
  ],
  modes: ['Strict', 'Loose'],
  lookup: skeletonsOf,
  keysOf: (reading, mode) => soundSkeletonsOf(reading, 'consonants', mode),
  columns: [{ label: 'Consonants', value: g => g.key.split(' ').length, firstSort: 'desc' }],
});
