'use strict';

export default {
  name: 'Repeaters', icon: '🔂', category: 'curiosities', released: '2026-05-25',
  desc: 'Left and right halves are the same',
  details: 'The halves split by letter count, so the break can fall mid-word.',
  keywords: 'tautonym double twice halves',
  examples: [
    { out: ['hotshots', 'tartar', 'mirror, mirror', 'one of us! one of us!', 'shame, shame', 'murmur'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    const n = entry.length;
    if (n < 2 || n % 2 !== 0) return false;
    const half = n / 2;
    return entry.slice(0, half) === entry.slice(half);
  },
};
