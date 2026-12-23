'use strict';

export default {
  name: 'Kangaroos', icon: '🦘', category: 'hidden', released: '2026-05-25',
  desc: 'Words containing the input spread out',
  details: 'Your letters appear in order with other letters between them.',
  keywords: 'contains subsequence scattered joey',
  examples: [
    { in: 'kanga', out: [
      'mil[k] [a][n]d su[g][a]r', 'star[k] r[a]vi[n][g] m[a]d', '[K]iss Kiss B[a][n][g] B[a]ng',
      '[k]ept [a] ru[n]nin[g] t[a]b', 'Mi[k]e Fl[a][n]a[g][a]n',
    ] },
  ],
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
