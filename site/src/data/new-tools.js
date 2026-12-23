'use strict';

import { TOOLS } from '../engine/tools.js';
import { isRecentRelease, unseenToolSlugs } from '../engine/new-tools.js';
import { lsLoadArray, lsSave } from './storage.js';

const KEY = 'seenTools';

// The catalog frozen as of the release before the reveal shipped — deliberately
// a static list, NOT Object.keys(TOOLS) minus the new ones. Returning users who
// predate the feature baseline to exactly this; computing it live would fold any
// tool added before their next visit into the baseline and never reveal it.
export const RETURNING_BASELINE = [
  'anagrams', 'letter_bank', 'restricted_alphabet', 'scrabble',
  'repeaters', 'neckouts', 'isograms', 'supervocalics', 'monovocalics',
  'alphabetical', 'reverse_alphabetical', 'same_consonants', 'same_vowels',
  'kangaroos', 'joeys', 'palindromes', 'semordnilap', 'rhymes',
  'space_out', 'search', 'regex', 'initialisms', 'head_off', 'back_off', 'rebus',
];

export function pendingNewTools(isReturning) {
  const all = Object.keys(TOOLS);
  const seen = lsLoadArray(KEY);
  // Seed on first boot; without it a brand-new visitor gets the whole catalog
  // dumped on them — a regression only first-time visitors would ever hit.
  if (seen === null) {
    const baseline = isReturning ? RETURNING_BASELINE : all;
    lsSave(KEY, JSON.stringify(baseline));
    return unseenToolSlugs(all, baseline);
  }
  return unseenToolSlugs(all, seen);
}

const revealedThisLoad = new Set();

export const isNewTool = slug => revealedThisLoad.has(slug) || isRecentRelease(TOOLS[slug].released);

export function markToolsRevealed(slugs) {
  for (const slug of slugs) revealedThisLoad.add(slug);
  const seen = lsLoadArray(KEY) ?? [];
  lsSave(KEY, JSON.stringify([...new Set([...seen, ...slugs])]));
}
