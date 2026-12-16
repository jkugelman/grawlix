'use strict';

// ─── Finding a tool by name or purpose ────────────────────────────────────────

import { TOOLS, TOOL_CATEGORIES } from './tools.js';

const FILLER = new Set('a an and the of to in is or that with for words entries find'.split(' '));
const THRESHOLD = 0.6;

const categoryLabel = tool => TOOL_CATEGORIES.find(c => c.id === tool.category)?.label ?? '';

export function findTools(query, favorites = []) {
  const all = Object.keys(TOOLS);
  const q = query.trim().toLowerCase();
  if (!q) return all;
  const name = slug => TOOLS[slug].name.toLowerCase();

  const starts = all.filter(slug => name(slug).startsWith(q));
  const contains = all.filter(slug => !starts.includes(slug) && name(slug).includes(q));
  if (starts.length || contains.length) {
    return [...starts.filter(s => favorites.includes(s)), ...starts.filter(s => !favorites.includes(s)), ...contains];
  }

  const words = q.split(/\s+/).filter(w => !FILLER.has(w)).map(w => w.replace(/(?<=..)s$/, ''));
  if (!words.length) return [];
  const score = slug => {
    const tool = TOOLS[slug];
    const about = `${tool.name} ${tool.keywords ?? ''} ${tool.desc} ${categoryLabel(tool)}`.toLowerCase();
    const inName = words.some(w => w.length > 3 && name(slug).includes(w.slice(0, 5)));
    return words.filter(w => about.includes(w)).length / words.length + (inName ? 0.3 : 0);
  };
  return all.map(slug => [slug, score(slug)])
    .filter(([, s]) => s > THRESHOLD)
    .sort((a, b) => b[1] - a[1])
    .map(([slug]) => slug);
}
