'use strict';

import { escapeRegex, HL_COLORS } from '../search.js';
import { displayOf, projectRangesToDisplay } from '../norm.js';

function asArray(v) {
  return Array.isArray(v) ? v : (v == null ? [] : [v]);
}

function activePairs(params) {
  const strings = asArray(params.string);
  const symbols = asArray(params.symbol);
  const pairs = [];
  for (let i = 0; i < strings.length; i++) {
    const pat = strings[i];
    const symbol = symbols[i] || '';
    if (pat && symbol) pairs.push({ re: new RegExp(escapeRegex(pat), 'gi'), symbol, kind: `search:${pairs.length % HL_COLORS}` });
  }
  return pairs;
}

function hasActivePair(params) {
  const strings = asArray(params.string);
  const symbols = asArray(params.symbol);
  for (let i = 0; i < strings.length; i++) {
    if (strings[i] && symbols[i]) return true;
  }
  return false;
}

function matchSpans(globalRe, text) {
  globalRe.lastIndex = 0;
  const spans = [];
  let m;
  while ((m = globalRe.exec(text)) !== null) {
    if (m[0].length > 0) spans.push({ start: m.index, end: m.index + m[0].length });
    else globalRe.lastIndex++;   // step past a zero-width match or loop forever
  }
  return spans;
}

export default {
  name: 'Rebus', icon: '🚌', category: 'transforms', released: '2026-06-15',
  desc: 'Squeeze a letter string into one rebus cell',
  details: 'Give a string and a symbol. Add more pairs to swap several strings at once.',
  keywords: 'symbol square circled cram',
  examples: [
    { in: "I'm [bus]y", out: ["I'm [Ⓑ]y"] },
    { in: '[bus]y signal', out: ['[Ⓑ]y signal'] },
    { in: 'has no [bus]iness', out: ['has no [Ⓑ]iness'] },
    { in: 'Ghost[bus]ter', out: ['Ghost[Ⓑ]ter'] },
    { in: 'door[bus]ter deals', out: ['door[Ⓑ]ter deals'] },
  ],
  params: [
    { key: 'string', placeholder: 'letters', repeat: true, norm: true },
    { key: 'symbol', placeholder: 'symbol', repeat: true, raw: true },
  ],
  kind: 'transform',
  input: 'hidden', output: 'highlight',
  isInert: params => !hasActivePair(params),
  matchOn: 'both',
  prepare(params) {
    return { pairs: activePairs(params) };
  },
  // Emits a synthetic entry — the symbol forms aren't looked up in any wordlist,
  // so (unlike Search/Regex replace) there is no corpus existence check.
  run(wlEntry, prepared) {
    const display = displayOf(wlEntry);
    const spans = [];
    for (const { re, symbol, kind } of prepared.pairs) {
      const norm = projectRangesToDisplay(matchSpans(re, wlEntry.norm), wlEntry);
      const disp = wlEntry.display != null ? matchSpans(re, wlEntry.display) : [];
      for (const r of norm) spans.push({ start: r.start, end: r.end, symbol, kind });
      for (const r of disp) spans.push({ start: r.start, end: r.end, symbol, kind });
    }
    if (!spans.length) return [];
    spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    let out = '', pos = 0;
    const outputHighlights = [];
    for (const s of spans) {
      if (s.start < pos) continue;
      out += display.slice(pos, s.start);
      outputHighlights.push({ start: out.length, end: out.length + s.symbol.length, kind: s.kind, coord: 'display' });
      out += s.symbol;
      pos = s.end;
    }
    out += display.slice(pos);
    return [{ entry: [out], outputHighlights }];
  },
};
