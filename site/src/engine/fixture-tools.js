'use strict';

// ─── Test-only tools ─────────────────────────────────────────────────────────
//
// Installed by test hooks only: listing them in tools.js would put them in the tool index.

import { registerTools } from './tools.js';
import { bestRowForNorm } from './corpus.js';

// Emits corpus entries out of norm order, the one way to drop a family anchor
// mid-stream (the seed `zzX` yields `X` under Z; `X` itself yields nothing, so it
// appears once). Make it norm-ordered and the anchor-repair spec tests nothing.
const late_twin = {
  name: 'Late twin', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [{ key: 'mark' }],
  kind: 'transform', input: 'hidden',
  output: params => (params.mark ? 'highlight' : 'plain'),
  run(entry, params, wordlist) {
    const emit = e => [params.mark ? { entry: e, outputHighlights: [{ start: 0, end: 1, kind: 'search:0' }] } : { entry: e }];
    if (entry.startsWith('zz')) {
      const twin = entry.slice(2);
      return wordlist.norms.has(twin) ? emit(twin) : [];
    }
    if (wordlist.norms.has('zz' + entry)) return [];
    return emit(entry);
  },
};

// Shows its input and emits it back (plus its reverse when listed). Must stay
// glyph-less, which no shipped input-showing transform is, or the atom-count spec
// tests nothing.
const echo = {
  name: 'Echo', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [],
  kind: 'transform', input: 'plain', output: 'plain',
  run(entry, params, wordlist) {
    const rev = [...entry].reverse().join('');
    return rev !== entry && wordlist.norms.has(rev) ? [{ entry }, { entry: rev }] : [{ entry }];
  },
};

// Group by the norm minus its trailing digits (`ab042` → `ab`), so a spec sizes and
// orders its groups with a plain loop instead of fitting a real tool's key.
// Digit-less entries join no group.
const groupKey = entry => /\d$/.test(entry) ? entry.replace(/\d+$/, '') : null;

const prefix_group = {
  name: 'Prefix group', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [],
  kind: 'filter', input: 'plain', output: 'plain',
  run: entry => groupKey(entry) !== null,
  group: { key: groupKey },
};

// The same, anchored: a group survives only when its key is itself an entry.
const prefix_group_anchored = {
  ...prefix_group,
  name: 'Anchored prefix group',
  group: { key: groupKey, anchor: (key, wordlist) => bestRowForNorm(wordlist, key), anchorLabel: 'Prefix' },
};

// A transform whose outputs the spec lists: `pairs: 'spark>park devil>lived'` maps
// each seed to its listed outputs that are corpus entries. `input: 'highlight'`
// marks the whole input word, for an input-marked shape.
const parsePairs = text => {
  const map = new Map();
  for (const pair of (text || '').split(/[\s,]+/).filter(Boolean)) {
    const [from, to] = pair.split('>');
    if (!map.has(from)) map.set(from, []);
    map.get(from).push(to);
  }
  return map;
};

const pair_map = {
  name: 'Pair map', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [{ key: 'pairs' }, { key: 'input' }],
  kind: 'transform', glyph: () => '→',
  input: params => params.input || 'plain', output: 'plain',
  isInert: params => !(params && params.pairs),
  prepare: params => ({ map: parsePairs(params.pairs), markInput: params.input === 'highlight' }),
  run(entry, { map, markInput }, wordlist) {
    return (map.get(entry) || []).filter(to => wordlist.norms.has(to)).map(to => markInput
      ? { entry: to, inputHighlights: [{ start: 0, end: entry.length, kind: 'search:0' }] }
      : { entry: to });
  },
};

// Keeps every entry and scans the `lead` norm first, as Twins does with its typed
// entry, which needs the pronunciation assets. Each row costs a little work, or a
// scan fits in one yield and never streams more than one batch.
const leading = {
  name: 'Leading', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [{ key: 'lead' }],
  kind: 'filter', input: 'plain', output: 'plain',
  run(entry) {
    let h = 0;
    for (let i = 0; i < 2000; i++) h = (h * 31 + entry.charCodeAt(i % entry.length)) | 0;
    return h !== 0.5;
  },
  lead: params => params.lead || null,
};

// A filter that throws from the stage `at` names (`run` or `prepare`) and passes
// everything otherwise, so a spec "fixes" it by clearing the param.
const THROWS_MESSAGE = 'deliberate test failure';
const throws = {
  name: 'Throws', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [{ key: 'at' }],
  kind: 'filter', input: 'plain', output: 'plain',
  prepare(params) {
    if (params.at === 'prepare') throw new Error(THROWS_MESSAGE);
    return params;
  },
  run(entry, params) {
    if (params.at === 'run') throw new Error(THROWS_MESSAGE);
    return true;
  },
};

// A tuple producer pairing each entry with its reverse when listed, streaming a
// batch every HELD_PAIRS_BATCH pairs, so a streamed run's batch count depends on the
// corpus, never on machine speed. With `hold` set, it flushes its first pair and
// stops until the spec calls `releaseFixtureHold`.
const HELD_PAIRS_BATCH = 64;
let holdOpen = true;
export function releaseFixtureHold() { holdOpen = true; }

const held_pairs = {
  name: 'Held pairs', icon: '🧪', category: 'lookalikes',
  desc: 'Test fixture',
  params: [{ key: 'hold' }],
  kind: 'tuple',
  isInert: () => false,
  prepare: params => ({ hold: !!params?.hold }),
  async findTuples(pool, { hold }, ctx) {
    const byNorm = new Map(pool.map(e => [e.norm, e]));
    const tuples = [], pending = [];
    const flush = async () => { if (ctx.onBatch && pending.length) await ctx.onBatch(pending.splice(0)); };
    if (hold && ctx.onBatch) holdOpen = false;
    for (const entry of pool) {
      const rev = [...entry.norm].reverse().join('');
      const partner = rev !== entry.norm && byNorm.get(rev);
      if (!partner) continue;
      const lanes = [{ entry, highlights: null }, { entry: partner, highlights: null }];
      tuples.push(lanes);
      pending.push(lanes);
      if (!holdOpen) {
        await flush();
        while (!holdOpen) await ctx.y.yield();
      }
      if (pending.length >= HELD_PAIRS_BATCH) { await flush(); await ctx.y.yield(); }
    }
    await flush();
    return { tuples, retained: true, truncated: false, capped: false };
  },
};

const each_letter = {
  name: 'Each letter', icon: '🧪', category: 'transforms',
  desc: 'Test fixture',
  params: [{ key: 'letter' }, { key: 'needs' }],   // needs: 'rest' leans on the entry without the marked letter
  kind: 'filter', input: 'highlight', marksMany: true,
  isInert: params => !params?.letter,
  run(entry, { letter, needs }) {
    const marks = [...entry].flatMap((c, i) => (c === letter ? [{
      ranges: [{ start: i, end: i + 1, kind: 'search:0' }],
      ...(needs && { needs: [[entry.slice(0, i) + entry.slice(i + 1)]] }),
    }] : []));
    return marks.length > 0 && marks;
  },
};

export function installFixtureTools() {
  registerTools({ each_letter, late_twin, echo, prefix_group, prefix_group_anchored, pair_map, throws, held_pairs, leading });
}
