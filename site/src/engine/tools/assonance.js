'use strict';

import { makeSoundSkeletonTool } from './sound_skeleton.js';

export default makeSoundSkeletonTool({
  name: 'Assonance', icon: '👄', released: '2026-12-23',
  desc: 'Same vowel sounds in order',
  keywords: 'poem phonetic pronunciation',
  examples: [
    { in: 'outhouse', out: ['brown cow', 'cow town'] },
    { in: 'cost a pretty penny', out: ['drop and give me twenty'] },
    { in: 'doctor-recommended', out: ['watermelon helmet'] },
    { in: 'pizza Margherita', out: ['deepest darkest secret'] },
    { in: 'profit and loss statement', out: ['Amundsen-Scott Station'] },
    { in: 'saguaro cactus', out: ['supporting actress'] },
  ],
  kind: 'vowels', column: 'Vowels',
});
