'use strict';

export default {
  name: 'Isograms', icon: '1️⃣', category: 'curiosities', released: '2026-05-22',
  desc: 'No repeated letters',
  details: 'Sort by length to see the showpieces.',
  keywords: 'unique distinct letters once heterogram',
  examples: [
    { out: ['cyberpunk', 'juxtapose', 'dopamine rush', 'Superbad', 'in dog years', 'bask in the glory'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    const seen = new Set();
    for (const ch of entry) {
      if (ch < 'a' || ch > 'z') continue;
      if (seen.has(ch)) return false;
      seen.add(ch);
    }
    return true;
  },
};
