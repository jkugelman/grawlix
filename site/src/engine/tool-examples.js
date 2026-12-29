'use strict';

// ─── Tool examples ────────────────────────────────────────────────────────────
//
// A tool's `examples` are `{ in?, out: [...], note? }`, hand-picked text with the
// highlights written in: `[un]` marks a match in the first search color and `[1:ed]`
// in the next, `[A:age]` an Umiaq variable, `[-:s]` removed letters, `[?:o]` an
// ambiguous span. ` · ` and ` + ` separate the entries of one result.

import { renderHighlightedText } from './search.js';

const MARK_RE = /\[(?:([0-8A-Z?-]):)?([^\]]+)\]/g;
const SEPARATOR_RE = / ([·+]) /;

function kindOf(tag = '0') {
  if (tag === '-') return 'removed';
  if (tag === '?') return 'ambiguous';
  return /\d/.test(tag) ? `search:${tag}` : `umiaq-var-${tag.charCodeAt(0) - 65}`;
}

function parseEntry(markup) {
  let text = '', at = 0;
  const ranges = [];
  for (const m of markup.matchAll(MARK_RE)) {
    text += markup.slice(at, m.index);
    ranges.push({ start: text.length, end: text.length + m[2].length, kind: kindOf(m[1]) });
    text += m[2];
    at = m.index + m[0].length;
  }
  return { text: text + markup.slice(at), ranges };
}

export function parseExample(markup) {
  const parts = markup.split(SEPARATOR_RE);
  return {
    entries: parts.filter((_, i) => i % 2 === 0).map(parseEntry),
    separator: parts[1] ?? null,
  };
}

// How a reversible tool explains itself when switched. What it removed is now what it
// adds, so that takes the search color, as in the results.
export const switchedInfo = tool => ({
  ...tool, name: tool.reverseName, reverseName: tool.name, desc: tool.reverseDesc, details: tool.reverseDetails,
  examples: tool.examples.flatMap(e => e.out.map(o => ({ in: o, out: [e.in.replaceAll('[-:', '[')] }))),
});

export const exampleArrow = tool => tool.exampleArrow ?? '→';

export function renderExample(markup) {
  const { entries, separator } = parseExample(markup);
  return entries.map(e => renderHighlightedText(e.text, e.ranges))
    .join(`<span class="example-sep">${separator}</span>`);
}
