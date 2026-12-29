'use strict';

import { makeAffixTool } from './affix.js';

export default makeAffixTool({
  name: 'Head off', icon: '🍈', category: 'transforms', released: '2026-05-14',
  desc: 'Remove letters from the front',
  details: 'Give a prefix, or <code>???</code> for any three letters. Switch to Head on to add letters.',
  keywords: 'behead prefix first remove start front',
  examples: [
    { in: '[-:s]top that', out: ['top that'] },
    { in: '[-:L]ego Mania', out: ['egomania'] },
    { in: '[-:h]air conditioner', out: ['air conditioner'] },
    { in: '[-:g]astronomically', out: ['astronomically'] },
    { in: '[-:p]articulates', out: ['articulates'] },
    { in: '[-:s]ex position', out: ['exposition'] },
  ],
  reverseDesc: 'Add letters to the front',
  reverseDetails: 'Give a prefix, or <code>???</code> for any three letters. Switch to Head off to remove letters.',
  reverseName: 'Head on', reverseSlug: 'head_on',
  side: 'front',
});
