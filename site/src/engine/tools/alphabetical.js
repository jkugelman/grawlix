'use strict';

export default {
  name: 'Alphabetical', icon: '📈', category: 'curiosities',
  desc: 'Letters in alphabetical order',
  details: 'Repeated letters are fine.',
  keywords: 'sorted order abecedarian ascending',
  examples: [
    { out: ['chintz', 'knotty', 'Flopsy', 'Beetz', 'add in', 'ghost'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    let prev = null;
    for (const ch of entry) {
      if (ch < 'a' || ch > 'z') continue;
      if (prev && ch < prev) return false;
      prev = ch;
    }
    return true;
  },
};
