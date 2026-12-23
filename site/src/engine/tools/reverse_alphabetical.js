'use strict';

export default {
  name: 'Reverse alphabetical', icon: '📉', category: 'curiosities', released: '2026-05-22',
  desc: 'Letters in reverse alphabetical order',
  details: 'Repeated letters are fine.',
  keywords: 'sorted descending backwards order',
  examples: [
    { out: ['spoofed', 'yuppie', 'spoon-feed', 'Wookiee', 'trolled', 'uff da'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    let prev = null;
    for (const ch of entry) {
      if (ch < 'a' || ch > 'z') continue;
      if (prev && ch > prev) return false;
      prev = ch;
    }
    return true;
  },
};
