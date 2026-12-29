'use strict';

// stride 1 keeps overlapping occurrences, which cut to different strings —
// `aba` sits at 0 and 2 in `ababa`, leaving `ba` or `ab`.
function occurrences(word, pat, stride) {
  const out = [];
  for (let i = word.indexOf(pat); i !== -1; i = word.indexOf(pat, i + stride)) out.push(i);
  return out;
}

function removals(word, pat, all) {
  if (all) {
    const at = occurrences(word, pat, pat.length);
    if (!at.length) return [];
    let cut = '', pos = 0;
    for (const i of at) { cut += word.slice(pos, i); pos = i + pat.length; }
    return [{ word: cut + word.slice(pos), spans: at.map(i => [i, i + pat.length]) }];
  }
  const seen = new Set(), out = [];
  for (const i of occurrences(word, pat, 1)) {
    const cut = word.slice(0, i) + word.slice(i + pat.length);
    if (seen.has(cut)) continue;   // overlapping occurrences can cut to the same string
    seen.add(cut);
    out.push({ word: cut, spans: [[i, i + pat.length]] });
  }
  return out;
}

function push(map, key, val) {
  const arr = map.get(key);
  if (arr) arr.push(val); else map.set(key, [val]);
}

export default {
  name: 'Remove string', icon: '✂️', category: 'transforms', released: '2026-08-02',
  desc: 'Remove a string from anywhere in an entry',
  details: 'Takes out every occurrence, or one at a time. Switch to Add string to go the other way.',
  keywords: 'delete drop cut take out add string',
  examples: [
    { in: '[-:X]bo[-:x] One', out: ['Boone'] },
    { in: 'Tampa[-:x]', out: ['Tampa'] },
    { in: 'T. re[-:x]es', out: ['trees'] },
    { in: 'e[-:x]-spouse', out: ['espouse'] },
    { in: 'commi[-:x]es', out: ['commies'] },
  ],
  reverseDesc: 'Add a string anywhere in an entry',
  reverseDetails: 'Adds it any number of times, or just once. Switch to Remove string to go the other way.',
  reverseName: 'Add string', reverseSlug: 'add',
  params: [
    { key: 'pattern', placeholder: 'letters', norm: true },
    { key: 'mode', type: 'segmented', default: 'all', alwaysEncode: true,
      label: 'Occurrences', title: 'Take out every occurrence at once, or one at a time',
      choices: [{ value: 'all', label: 'All' }, { value: 'one', label: 'One' }] },
  ],
  kind: 'transform', reversible: true,
  input: 'highlight', output: 'plain',   // forward = cut (marks the removed span); reversed() flips to grow
  glyph: () => '→',
  isInert: params => !params.pattern,
  async prepare(params, ctx) {
    const pat = params.pattern;
    if (!pat) return null;
    const all = params.mode !== 'one';
    if (!(ctx && ctx.reversed)) return { pat, all, reversed: false };
    const index = new Map();
    for (const w of ctx.wordlist.norms) {
      for (const r of removals(w, pat, all)) push(index, r.word, { word: w, spans: r.spans });
      if (ctx.due()) await ctx.yield();
    }
    return { index, reversed: true };
  },
  run(entry, prepared, wordlist) {
    if (!prepared) return [];
    if (prepared.reversed) {
      const hits = prepared.index.get(entry);
      return hits ? hits.map(h => ({
        entry: h.word,
        outputHighlights: h.spans.map(([s, e]) => ({ start: s, end: e, kind: 'search:0' })),
      })) : [];
    }
    const { pat, all } = prepared;
    const out = [];
    for (const r of removals(entry, pat, all)) {
      if (!wordlist.norms.has(r.word)) continue;
      out.push({ entry: r.word, inputHighlights: r.spans.map(([s, e]) => ({ start: s, end: e, kind: 'removed' })) });
    }
    return out;
  },
};
