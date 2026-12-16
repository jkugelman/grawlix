'use strict';

export default {
  name: 'Kangaroos', icon: '🦘', category: 'pairs',
  desc: 'Words containing the input spread out',
  example: 'kanga → milk and sugar',
  params: [{ placeholder: 'entry', norm: true }],
  kind: 'filter', input: 'highlight', output: 'plain',
  isInert: params => !params.entry,
  prepare: params => params.entry,
  run(entry, joey, wordlist) {
    if (!joey) return true;
    if (entry.length <= joey.length) return false;
    const ranges = [];
    let i = 0;
    for (let j = 0; j < entry.length && i < joey.length; j++) {
      if (entry[j] === joey[i]) {
        ranges.push({ start: j, end: j + 1, kind: 'search:0' });
        i++;
      }
    }
    return i === joey.length ? ranges : false;
  },
};
