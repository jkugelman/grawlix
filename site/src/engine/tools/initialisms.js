'use strict';
import { bestRowForNorm } from '../corpus.js';
import { toNorm, isUnspaced, splitWords } from '../norm.js';
import { buildSpacingTable, spacingReader, loadSpacingCorpus, SPACING_PASS } from '../space-out.js';

// Initials come off each part's norm, since the target is a norm too: a leading
// quote or accent is never in it, and neither is a word that is all symbols (rock & roll).
const initialsOf = parts => parts.map(p => toNorm(p)[0] ?? '').join('');

// Marks only a guessed reading, where nothing else on the row says where the words
// are. Norm coordinates, because the parts are slices of the norm: the renderer maps
// them onto a display that may carry punctuation between the letters.
function initialRanges(parts) {
  let at = 0;
  return parts.map(p => {
    const range = { start: at, end: at + 1, kind: 'search:0', coord: 'norm' };
    at += toNorm(p).length;
    return range;
  });
}

// The initials of a phrase of two words or more, which all-mode looks up as an entry.
function phraseInitials(displayText, spacing) {
  const initials = initialsOf(splitWords(displayText));
  if (initials.length >= 2) return { initials, parts: null };
  const parts = isUnspaced(displayText) && spacing.best(toNorm(displayText));
  return parts ? { initials: initialsOf(parts), parts } : null;
}

const prepared = (params, ctx, spacing) =>
  ({ target: ctx.grouped ? null : params.word, spacing, vocab: ctx.vocab, needs: new Map() });

export default {
  name: 'Initialisms', icon: '🔠', category: 'phrases', released: '2026-05-28',
  desc: 'Starting letters spell a word',
  details: 'Reads the first letter of each word. Show all finds every phrase whose initials are an entry.',
  keywords: 'acronym first letters initials abbreviation',
  examples: [
    { in: 'hot', out: ['Helen of Troy', 'hang on tight', "hold one's tongue"] },
  ],
  assets: ['unigrams'],
  passes: (params, all) => (all ? [SPACING_PASS] : []),
  params: [{ placeholder: 'word', norm: true }],
  kind: 'filter', input: 'highlight', output: 'plain', allMode: true,
  matchOn: 'display',
  isInert: params => !params.word,
  async prepare(params, ctx) {
    await loadSpacingCorpus();
    return prepared(params, ctx, ctx.grouped ? await buildSpacingTable(ctx) : spacingReader(ctx));
  },
  // A stream compiles its column before prepare has built the table, so look for it on first use.
  replay(params, ctx) {
    let reader = null;
    return { ...prepared(params, ctx, null), get spacing() { return (reader ??= spacingReader(ctx)); } };
  },
  run(displayText, { target, spacing, vocab }) {
    if (target == null) {
      const phrase = phraseInitials(displayText, spacing);
      return !!phrase && vocab.norms.has(phrase.initials) && (!phrase.parts || initialRanges(phrase.parts));
    }
    if (initialsOf(splitWords(displayText)) === target) return true;
    if (target.length < 2 || !isUnspaced(displayText)) return false;
    // Reading an entry costs a segmenter pass, so rule it out on its letters first.
    const norm = toNorm(displayText);
    if (norm.length < target.length || norm[0] !== target[0]) return false;
    const parts = spacing.best(norm);
    return !!parts && initialsOf(parts) === target && initialRanges(parts);
  },
  needs(displayText, { target, spacing, needs }) {
    if (target != null) return undefined;
    const { initials } = phraseInitials(displayText, spacing);
    if (!needs.has(initials)) needs.set(initials, [[initials]]);
    return needs.get(initials);
  },
  column: {
    key: 'initialism', label: 'Initialism', allOnly: true,
    entry: (displayText, { spacing, vocab }) => bestRowForNorm(vocab, phraseInitials(displayText, spacing)?.initials),
    width: () => 8,
  },
};
