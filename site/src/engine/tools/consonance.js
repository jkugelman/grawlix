'use strict';

import { makeSoundSkeletonTool } from './sound_skeleton.js';

export default makeSoundSkeletonTool({
  name: 'Consonance', icon: '👅', released: '2026-12-23',
  desc: 'Same consonant sounds in order',
  keywords: 'poem phonetic pronunciation',
  examples: [
    { in: 'carrot cake', out: ['karate kick'] },
    { in: 'Easter Eggs', out: ['stargaze'] },
    { in: 'bad apples', out: ['body pillows'] },
    { in: 'hot diggity', out: ['hotdog it'] },
    { in: 'no-look pass', out: ['in all caps'] },
    { in: 'know your enemy', out: ['new year, new me'] },
  ],
  kind: 'consonants', column: 'Consonants',
});
