'use strict';

export default {
  name: 'Monovocalics', icon: '👩‍🎤', category: 'curiosities', released: '2026-05-22',
  desc: 'Only one distinct vowel',
  keywords: 'vowels single univocalic',
  examples: [
    { out: ["and that's a wrap", 'rendered speechless', 'fighting spirit', 'down to clown', 'Hulu Plus'] },
  ],
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    let vowel = '';
    let prevWasLetter = false;
    for (const ch of entry) {
      if (ch < 'a' || ch > 'z') { prevWasLetter = false; continue; }
      let v = '';
      if (ch === 'a' || ch === 'e' || ch === 'i' || ch === 'o' || ch === 'u') v = ch;
      else if (ch === 'y' && prevWasLetter) v = 'y';
      if (v) {
        if (!vowel) vowel = v;
        else if (v !== vowel) return false;
      }
      prevWasLetter = true;
    }
    return !!vowel;
  },
};
