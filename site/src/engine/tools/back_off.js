'use strict';

import { makeAffixTool } from './affix.js';

export default makeAffixTool({
  name: 'Back off', icon: '🍑', category: 'transforms', released: '2026-05-14',
  desc: 'Remove letters from the back',
  details: 'Give a suffix, or <code>???</code> for any three letters. Switch to Back on to add letters.',
  keywords: 'curtail suffix last remove end back',
  examples: [
    { in: 'death star[-:e]', out: ['Death Star'] },
    { in: 'Fear Factor[-:y]', out: ['Fear Factor'] },
    { in: 'weather van[-:e]', out: ['weather van'] },
    { in: 'open-heart[-:h]', out: ['open-heart'] },
    { in: 'patter son[-:g]', out: ['Patterson'] },
    { in: 'big ten[-:t]', out: ['Big Ten'] },
  ],
  reverseDesc: 'Add letters to the back',
  reverseDetails: 'Give a suffix, or <code>???</code> for any three letters. Switch to Back off to remove letters.',
  reverseName: 'Back on', reverseSlug: 'back_on',
  side: 'back',
});
