// What the sound tools find and don't, checked against real CMU pronunciations and
// the real supplement: typing `typed` into `tool` keeps every entry in `finds` and
// none in `misses`. After adding a row with new words, refresh their pronunciations:
//
//   node scripts/phone-cases-dict.js
export const CASES = [
  { tool: 'rhymes', typed: 'pinch', finds: ['flinch'], misses: ['all in', 'log in'] },
  { tool: 'rhymes', typed: 'vision', finds: ['division'], misses: ['on TV', 'reality TV'] },
  { tool: 'rhymes', typed: 'York', finds: ['pork', 'Albany, NY'], misses: [] },
  { tool: 'rhymes', typed: 'quiz', finds: ['Dear Ms.'], misses: [] },
  { tool: 'rhymes', typed: 'be', finds: ['on TV'], misses: [] },
  { tool: 'rhymes', typed: 'store', finds: ['Act IV'], misses: ['on TV'] },
  { tool: 'phone_search', typed: 'eighth', finds: ['Henry VIII'], misses: ['Leo XIII'] },
  { tool: 'phone_search', typed: 'mount', finds: ['Mt. Everest'], misses: [] },
  { tool: 'phone_search', typed: 'knee', finds: ['honey'], misses: ['and co'] },
  // Weak forms still count in Rhymes, unlike in the other sound tools.
  { tool: 'rhymes', typed: 'sit', finds: ['go get'], misses: [] },

  { tool: 'rhymes', typed: 'day', finds: ['a la carte tray'], misses: ['K9', 'A24', '4K'] },
  { tool: 'rhymes', typed: 'street', finds: ['feet'], misses: ['1st', '101st'] },
  { tool: 'rhymes', typed: 'snow', finds: ['dough'], misses: ['H2O', 'C-3PO'] },
  { tool: 'rhymes', typed: 'luck', finds: ['buck'], misses: ['buck22'] },
  { tool: 'rhymes', typed: 'eleventh', match: 'whole', finds: [], misses: ['7th'] },
  { tool: 'phone_search', typed: 'buck', finds: ['buckle'], misses: ['buck22'] },

  { tool: 'rhymes', typed: 'day', finds: ['Q&A'], misses: [] },
  { tool: 'assonance', typed: 'rock and roll', finds: ['rock & roll', 'rock&roll'], misses: ['rock roll'] },
  { tool: 'consonance', typed: 'salt and pepper', finds: ['salt & pepper'], misses: ['salt pepper'] },
  { tool: 'phone_search', typed: 'stand', finds: ['best & brightest'], misses: [] },

  { tool: 'rhymes', typed: 'feel', finds: ["yes we'll"], misses: ['yes well'] },
  { tool: 'assonance', typed: 'eat', finds: ["we'll"], misses: ['well'] },
];
