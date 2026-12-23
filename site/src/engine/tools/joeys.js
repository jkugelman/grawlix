'use strict';

export default {
  name: 'Joeys', icon: '🍼', category: 'hidden', released: '2026-05-25',
  desc: 'Words contained in the input spread out',
  details: 'The reverse of Kangaroos: start with the long entry and see what it carries.',
  keywords: 'contained subsequence kangaroo inside',
  examples: [
    { in: 'major key', out: ['joey', 'Mork', 'Mary'] },
    { in: "joke's on you", out: ['joey', 'Jen', 'Ken'] },
  ],
  params: [{ placeholder: 'entry', norm: true }],
  kind: 'filter', input: 'plain', output: 'plain',
  isInert: params => !params.entry,
  prepare: params => params.entry,
  run(entry, kangaroo, wordlist) {
    if (!kangaroo) return true;
    if (entry.length >= kangaroo.length) return false;
    let i = 0;
    for (let j = 0; j < kangaroo.length && i < entry.length; j++) {
      if (kangaroo[j] === entry[i]) i++;
    }
    return i === entry.length;
  },
};
