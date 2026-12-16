'use strict';

export default {
  name: 'Joeys', icon: '🍼', category: 'pairs',
  desc: 'Words contained in the input spread out',
  example: 'major key → joey',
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
