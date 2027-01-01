'use strict';

// Shared (not worker-copied) so main and the worker can't drift the sort order —
// a divergence no error would catch. Lives in engine/ (not ui/) so the worker
// sorts every tier exactly the way main labels its headers. `stack` is always an
// explicit argument, never a ToolStack default, because the engine has no ToolStack.

import { rowLastEntry, rowAtoms, isGroupChain, isTupleChain, isFilterOnlyChain, currentAtomCount } from './executor.js';
import { displayOf } from './norm.js';
import { TOOLS } from './tools.js';

// ─── Chain-tier sort axes (single / multi) ───────────────────────────────────
//
// The chain tiers sort materialized chain rows (object-shaped axes), unlike the
// flat tier's index-shaped FLAT_SORT_AXES copy in the worker. Each axis declares
// a primary projection and a tiebreaker chain — when the primary ties, fall to
// whichever direction surfaces the most interesting rows first (longer > shorter,
// higher score > lower), alphabetical asc as the final stable tiebreaker.
// Flipping the asc/desc toggle reverses only the primary; a tiebreaker with a
// declared `dir` keeps it, so "score asc" still shows the longest among the
// lowest-scoring rows first instead of letting short junk float up a tied bucket.
// A tiebreaker that OMITS `dir` instead follows the toggle — for axes (Entry)
// whose tiebreaker continues the primary's own ordering rather than ranking ties.
//
// A multi-output transform (anagram) branches one input into rows that share
// their whole first atom; rowChainTail breaks those ties by the later atoms.
// A bare seed row (no `.atoms`) is a single undecorated entry: its own first entry,
// its only score, with no later atoms to tie-break on.
const rowFirstEntry = r => r.atoms ? r.atoms[0].wlEntry : r;
export const rowMinScore = r => r.atoms ? Math.min(...r.atoms.map(a => a.wlEntry.score)) : r.score;
export const rowMaxScore = r => r.atoms ? Math.max(...r.atoms.map(a => a.wlEntry.score)) : r.score;
export const rowMinLength = r => r.atoms ? Math.min(...r.atoms.map(a => a.wlEntry.norm.length)) : r.norm.length;
export const rowMaxLength = r => r.atoms ? Math.max(...r.atoms.map(a => a.wlEntry.norm.length)) : r.norm.length;
// Letters first, spelling second: a space or mark costs no position, so spacing
// out a run-together entry leaves it beside its bare twin instead of moving it.
export const collationKey = wlEntry => [wlEntry.norm, displayOf(wlEntry)];
const rowFirstDisplay = r => collationKey(rowFirstEntry(r));
const rowLastDisplay = r => collationKey(rowLastEntry(r));
// Later atoms joined with a low separator: a string compare then orders them
// atom-by-atom, since every row in a run carries the same atom count.
const rowChainTail = r => !r.atoms ? '' : r.atoms.slice(1).map(a => a.wlEntry.norm).join('\u0000');

// ─── Family anchoring ────────────────────────────────────────────────────────
//
// The family key GROUPS; it must never COLLATE. Being a morphological reduction it
// can name a spelling no row has (`AM band` → `be band`), filing a family under a
// letter the user cannot account for. A family collates at its alphabetically first
// VISIBLE member instead — visible, since a member the filter hides is one the user
// cannot see either.

// True only when the anchor DROPPED, obliging the caller to repair already-placed
// rows. A seed places nothing, so reporting it costs a repair pass per new family.
export function foldAnchor(anchors, wlEntry) {
  const family = wlEntry.family;
  if (!family) return false;
  // Article and all: the family key strips a leading article to group `the best`
  // with `best`, but collating without it would file the letter A of `A shapes` under S.
  const text = wlEntry.norm;
  const cur = anchors.get(family);
  if (cur === undefined) { anchors.set(family, text); return false; }
  if (compareValues(text, cur) >= 0) return false;
  anchors.set(family, text);
  return true;
}

// Anchor and family as ONE composite primary, never two ranks: a second sort pick
// composes AHEAD of an axis's own tiebreakers, so ranking them separately lets that
// pick interleave two families that share an anchor and shatters the table's
// family brackets. A row with no family key keeps collating on its own letters.
export function entrySortKey(wlEntry, anchors) {
  const family = wlEntry.family;
  if (!family) return [wlEntry.norm, wlEntry.norm];
  return [anchors?.get(family) ?? family, family];
}

const entryPrimary = anchors => r => entrySortKey(rowFirstEntry(r), anchors);

export function foldChainAnchor(anchors, row) {
  return foldAnchor(anchors, rowFirstEntry(row));
}

export const chainFamily = row => rowFirstEntry(row).family;

export function usesEntryAxis(sortList) {
  const list = (sortList || []).filter(Boolean);
  return !list.length || list.some(s => s.key === 'entry');
}

const SORT_AXES = {
  single: {
    entry: {
      label: 'Entry',
      primary: entryPrimary(null),
      // Display omits dir to follow the toggle: within a family it's the same
      // alphabetical axis as the primary, so giving it a fixed dir would silently
      // leave Entry desc with reversed clusters but members still ascending.
      // Score keeps a fixed dir — a genuine most-interesting tie.
      tiebreakers: [
        { project: rowFirstDisplay                         },
        { project: r => rowFirstEntry(r).score, dir: 'desc' },
      ],
    },
    length: {
      label: 'Length',
      primary: r => rowFirstEntry(r).norm.length,
      tiebreakers: [
        { project: r => rowFirstEntry(r).score, dir: 'desc' },
        { project: rowFirstDisplay,             dir: 'asc'  },
      ],
    },
    score: {
      label: 'Score',
      primary: r => rowFirstEntry(r).score,
      tiebreakers: [
        { project: r => rowFirstEntry(r).norm.length, dir: 'desc' },
        { project: rowFirstDisplay,                   dir: 'asc'  },
      ],
    },
    comment: {
      label: 'Comment',
      primary: r => rowFirstEntry(r).comment || '',
      tiebreakers: [
        { project: rowFirstDisplay, dir: 'asc' },
      ],
    },
  },
  multi: {
    entry: {
      label: 'Entry',
      primary: entryPrimary(null),
      // Both omit dir so Entry desc mirrors a transform's output branches too,
      // not just the family interior (see single): seed display, then chain tail.
      tiebreakers: [
        { project: rowFirstDisplay },
        { project: rowChainTail    },
      ],
    },
    length: {
      label: 'Length',
      primary: r => rowFirstEntry(r).norm.length,
      // First-atom score then entry replays the tool-less Length order; the
      // chain tail then separates a multi-output transform's branches.
      tiebreakers: [
        { project: r => rowFirstEntry(r).score, dir: 'desc' },
        { project: rowFirstDisplay,             dir: 'asc'  },
        { project: rowChainTail,                dir: 'asc'  },
      ],
    },
    'min-length': {
      label: 'Min length',
      primary: rowMinLength,
      tiebreakers: [
        { project: r => rowLastEntry(r).score, dir: 'desc' },
        { project: rowLastDisplay,             dir: 'asc'  },
      ],
    },
    'max-length': {
      label: 'Max length',
      primary: rowMaxLength,
      tiebreakers: [
        { project: r => rowLastEntry(r).score, dir: 'desc' },
        { project: rowLastDisplay,             dir: 'asc'  },
      ],
    },
    'min-score': {
      label: 'Min score',
      primary: rowMinScore,
      tiebreakers: [
        { project: r => rowLastEntry(r).norm.length, dir: 'desc' },
        { project: rowLastDisplay,                   dir: 'asc'  },
      ],
    },
    'max-score': {
      label: 'Max score',
      primary: rowMaxScore,
      tiebreakers: [
        { project: r => rowLastEntry(r).norm.length, dir: 'desc' },
        { project: rowLastDisplay,                   dir: 'asc'  },
      ],
    },
    comment: {
      label: 'Comment',
      primary: r => rowFirstEntry(r).comment || '',
      tiebreakers: [
        { project: rowFirstDisplay, dir: 'asc' },
        { project: rowChainTail,    dir: 'asc' },
      ],
    },
  },
};
export const DEFAULT_SORT_BY_TIER = { single: 'entry', multi: 'entry', group: 'entry', tuple: 'entry' };

// A flat tool column with a `defaultSort` direction (Twins' Similarity)
// replaces Entry as the default while it's active: its rows mean nothing in
// alphabetical order.
export function defaultSortFor(stack) {
  const tier = chainSortTier(stack);
  const col = activeToolColumn(stack);
  return col?.defaultSort ? { key: col.key, dir: col.defaultSort } : { key: DEFAULT_SORT_BY_TIER[tier], dir: 'asc' };
}

// Never use this to decode a URL: a `sort=` level with no `:dir` means ascending
// on every axis, and shared links would silently change order.
const DESC_FIRST_AXES = new Set(['score', 'min-score', 'max-score', 'max-length', 'count']);
export function firstSortDir(key) {
  if (DESC_FIRST_AXES.has(key)) return 'desc';
  for (const tool of Object.values(TOOLS)) {
    const axis = tool.column && toolColumnAxes(tool.column)[key];
    if (axis) return axis.firstDir ?? 'asc';
    const groupCol = tool.group?.columns?.find(col => col.key === key);
    if (groupCol) return groupCol.firstSort ?? 'asc';
  }
  return 'asc';
}

// Group and tuple rows share the multi-lane render/window machinery; they differ
// only in chrome (a group has a key/anchor/columns and can overflow; a tuple is
// bare fixed-N lanes). Callers branch on this where the shared machinery applies.
export function isMultiLaneTier(tier) { return tier === 'group' || tier === 'tuple'; }

// Multi needs a transform AND more than one atom: min/max collapse onto one number
// on a lone atom, which hiding either side leaves — so the count, not a side check,
// is the gate. Filter-only stays single at >1 atom: repeats are the same word.
export function chainSortTier(stack) {
  if (isGroupChain(stack)) return 'group';
  if (isTupleChain(stack)) return 'tuple';
  return isFilterOnlyChain(stack) || currentAtomCount(stack) === 1 ? 'single' : 'multi';
}
export function sortAxes(tier, stack, anchors = null) {
  if (isMultiLaneTier(tier)) return groupSortAxes(stack);
  let axes = SORT_AXES[tier];
  const col = tier === 'single' ? activeFlatColumn(stack) : null;
  if (col) axes = { ...axes, ...toolColumnAxes(col) };
  const chainCol = activeChainColumn(stack);
  if (chainCol) {
    axes = { ...axes, [chainCol.key]: {
      label: chainCol.label,
      primary: rowColumnValue,
      tiebreakers: [
        { project: rowFirstDisplay, dir: 'asc' },
        { project: rowLastDisplay,  dir: 'asc' },
      ],
    } };
  }
  if (!anchors) return axes;
  return { ...axes, entry: { ...axes.entry, primary: entryPrimary(anchors) } };
}
export function isValidSortAxis(key) {
  if ([SORT_AXES.single, SORT_AXES.multi, GROUP_SORT_AXES].some(axes => Object.hasOwn(axes, key))) return true;
  if (Object.values(TOOLS).some(tool => tool.column && Object.hasOwn(toolColumnAxes(tool.column), key))) return true;
  for (const tool of Object.values(TOOLS)) {
    for (const col of tool.group?.columns || []) {
      if (col.key === key) return true;
    }
  }
  return false;
}

// ─── Group-tier sort axes ────────────────────────────────────────────────────

export const groupMinScore     = g => g._minScore;
export const groupMaxScore     = g => g._maxScore;
export const groupMinLength    = g => g._minLength;
export const groupMaxLength    = g => g._maxLength;
export const groupCount        = g => g._count;
export const groupChainEntries = g => g.chains.map(c => rowFirstDisplay(c));

export const GROUP_SORT_AXES = {
  entry: {
    label: 'Entry',
    primary: groupChainEntries,
    tiebreakers: [{ project: groupCount, dir: 'desc' }],
  },
  count: {
    label: 'Count',
    primary: groupCount,
    tiebreakers: [{ project: g => g.key, dir: 'asc' }],
  },
  'min-score': {
    label: 'Min score',
    primary: groupMinScore,
    tiebreakers: [
      { project: groupCount, dir: 'desc' },
      { project: g => g.key, dir: 'asc'  },
    ],
  },
  'max-score': {
    label: 'Max score',
    primary: groupMaxScore,
    tiebreakers: [
      { project: groupCount, dir: 'desc' },
      { project: g => g.key, dir: 'asc'  },
    ],
  },
  'min-length': {
    label: 'Min length',
    primary: groupMinLength,
    tiebreakers: [
      { project: groupCount, dir: 'desc' },
      { project: g => g.key, dir: 'asc'  },
    ],
  },
  'max-length': {
    label: 'Max length',
    primary: groupMaxLength,
    tiebreakers: [
      { project: groupCount, dir: 'desc' },
      { project: g => g.key, dir: 'asc'  },
    ],
  },
};

export function activeGroupRow(stack) {
  return stack.find(r => r.kind() === 'group' && !r.isInert()) ?? null;
}
// The sorts a tool column offers. One whose cells are entries also sorts by their length
// and score; `of` reads each from the entry.
export function toolColumnAxes({ key, label, entry, defaultSort }) {
  if (!entry) return { [key]: { label, firstDir: defaultSort } };
  return {
    [key]:             { label,                       of: e => e?.norm ?? '' },
    [`${key}-length`]: { label: `${label} length`, of: e => e?.norm.length ?? 0 },
    [`${key}-score`]:  { label: `${label} score`,  of: e => e?.score ?? 0, firstDir: 'desc' },
  };
}
// Main's header and the worker's row values both gate on this; a forked gate would
// silently render a column of empty cells.
export function activeFlatColumn(stack) {
  if (!stack || !isFilterOnlyChain(stack) || isGroupChain(stack) || isTupleChain(stack)) return null;
  const row = stack.find(r => r.def.column && r.kind() === 'filter' && !r.isInert()
    && r.inputHi() && !r.inverted() && (r.grouped || !r.def.column.allOnly));
  return row ? { row, ...row.def.column } : null;
}
// A transform's column value rides on its output atom (`out.column`), through the
// wire (encodeAtom/decodeAtom) and the caches: a path that rebuilds atoms without
// it leaves the cells silently blank.
export function activeChainColumn(stack) {
  if (!stack || isFilterOnlyChain(stack) || isGroupChain(stack) || isTupleChain(stack)) return null;
  const row = stack.find(r => r.def.column && r.kind() === 'transform' && !r.isInert());
  return row ? { row, ...row.def.column } : null;
}
export function activeToolColumn(stack) {
  return activeFlatColumn(stack) ?? activeChainColumn(stack);
}
export const rowColumnValue = r => rowAtoms(r).find(a => a.column !== undefined)?.column;
export function activeGroupColumns(stack) {
  return activeGroupRow(stack)?.def.group?.columns || [];
}
export function activeGroupAnchorLabel(stack) {
  return activeGroupRow(stack)?.def.group?.anchorLabel || null;
}

function buildColumnAxis(primaryCol) {
  const tiebreakers = primaryCol.tiebreakers ?? [
    { project: groupCount,        dir: 'desc' },
    { project: groupMinScore,     dir: 'desc' },
    { project: groupMaxScore,     dir: 'desc' },
    { project: groupChainEntries, dir: 'asc'  },
  ];
  return {
    label: primaryCol.label,
    primary: g => primaryCol.value(g),
    tiebreakers,
  };
}

export function groupSortAxes(stack) {
  const cols = activeGroupColumns(stack);
  const spec = activeGroupRow(stack)?.def.group || null;
  const anchorLabel = spec?.anchorLabel || null;
  const extraTiebreakers = cols
    .filter(c => c.tiebreaker !== false)
    .map(c => ({ project: g => c.value(g), dir: 'desc' }));
  const baseAxes = {};
  for (const [key, axis] of Object.entries(GROUP_SORT_AXES)) {
    let updated = axis;
    if (key === 'entry' && anchorLabel) {
      updated = {
        ...axis,
        label: anchorLabel,
        primary: g => collationKey(g.anchor),
        tiebreakers: [{ project: groupCount, dir: 'desc' }],
      };
    }
    baseAxes[key] = extraTiebreakers.length
      ? { ...updated, tiebreakers: [...updated.tiebreakers, ...extraTiebreakers] }
      : updated;
  }
  if (anchorLabel) {
    baseAxes['length'] = {
      label: `${anchorLabel} length`,
      primary: g => g.anchor.norm.length,
      tiebreakers: [
        { project: g => collationKey(g.anchor), dir: 'asc' },
        { project: groupCount,               dir: 'desc' },
      ],
    };
    baseAxes['score'] = {
      label: `${anchorLabel} score`,
      primary: g => g.anchor.score,
      tiebreakers: [
        { project: g => collationKey(g.anchor), dir: 'asc' },
        { project: groupCount,               dir: 'desc' },
      ],
    };
  }
  const columnAxes = {};
  for (const col of cols) {
    if (col.sort === false) continue;
    if (baseAxes[col.key]) continue;
    columnAxes[col.key] = buildColumnAxis(col);
  }
  return { ...baseAxes, ...columnAxes };
}

// Each non-primary sort pick rides as a fixed-direction tiebreaker — its own dir,
// never flipped by primaryDir — ahead of the primary axis's built-in tiebreakers.
// Get that order or those directions wrong and ties resolve subtly off, no error.
export function composeSortAxis(sortList, axes) {
  const list = (sortList || []).filter(s => s && axes[s.key]);
  if (!list.length) return null;
  const base = axes[list[0].key];
  return {
    primary: base.primary,
    tiebreakers: [
      ...list.slice(1).map(s => ({ project: axes[s.key].primary, dir: s.dir })),
      ...base.tiebreakers,
    ],
  };
}

// primaryDir flips the primary and any dir-less tiebreaker (which rides along with
// the primary's ordering); a tiebreaker with its own dir stays put, so flipping
// asc/desc can't reshuffle the genuine tie-rankers within a bucket.
export function compareItems(a, b, axis, primaryDir) {
  const sign = dir => dir === 'asc' ? 1 : -1;
  const primCmp = compareValues(axis.primary(a), axis.primary(b)) * sign(primaryDir);
  if (primCmp !== 0) return primCmp;
  for (const tb of axis.tiebreakers) {
    const cmp = compareValues(tb.project(a), tb.project(b)) * sign(tb.dir ?? primaryDir);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

export function compareValues(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compareValues(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

export function sortGroupChains(groups, sortKey) {
  const seedScore = c => rowFirstEntry(c).score;
  const byNorm = (a, b) => compareValues(rowFirstDisplay(a), rowFirstDisplay(b));
  const byScore = (a, b) => seedScore(b) - seedScore(a) || byNorm(a, b);
  const cmp = sortKey === 'entry' ? byNorm : byScore;
  for (const g of groups) g.chains.sort(cmp);
}

// A tuple's group comparator must be a TOTAL order, or the streaming emitter's
// incremental merge wouldn't equal a from-scratch sort and completion would
// reshuffle: the group axes tiebreak down to groupCount, constant N for a
// fixed-arity tuple. g.key (the lanes' spellings joined by \0) is unique per
// tuple, so it's the total tiebreak — and it only fixes otherwise-arbitrary
// ties, so the buffered path's order is unchanged. The worker's stream merge
// imports this so the two orders can't drift.
export function groupRowComparator(sortList, stack) {
  const axis = composeSortAxis(sortList, groupSortAxes(stack));
  if (!axis) return null;
  const dir = sortList[0].dir;
  if (!isTupleChain(stack)) return (a, b) => compareItems(a, b, axis, dir);
  return (a, b) => compareItems(a, b, axis, dir) || compareKeys(String(a.key), String(b.key));
}

// Code-unit order, not localeCompare: ICU collation ignores the \0 lane separator,
// so 'a\0bc' and 'ab\0c' would tie and the tiebreak would stop being total.
export const compareKeys = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Chains sort before the groups (the Entry group axis projects off chain seed
// order via groupChainEntries) and unconditionally — gating the chain sort on the
// score range silently reorders chains off the designed seed order under a filter.
export function sortGroups(groups, sortList, stack) {
  const cmp = groupRowComparator(sortList, stack);
  if (!cmp) return groups;
  // A group's members are an unordered set, so the chain sort seeds their display
  // order; a tuple's lanes are positional (APE/PEA ≠ PEA/APE), so reordering them
  // would collapse distinct solutions — sort the rows, never a tuple's lanes.
  if (!isTupleChain(stack)) sortGroupChains(groups, sortList[0].key);
  return [...groups].sort(cmp);
}

// Total order (like groupRowComparator): the joined atom-norm key breaks chain-axis
// ties so the streamed transform merge equals a from-scratch sort. Drop the tiebreak
// and completion silently reshuffles tied rows out from under the stream.
export function chainRowComparator(sortList, stack, anchors = null) {
  const axis = composeSortAxis(sortList, sortAxes(chainSortTier(stack), stack, anchors));
  if (!axis) return null;
  const dir = sortList[0].dir;
  const key = r => rowAtoms(r).map(a => a.wlEntry.norm).join('\0');
  return (a, b) => compareItems(a, b, axis, dir) || key(a).localeCompare(key(b)) || (a.marking ?? 0) - (b.marking ?? 0);
}

export function sortChainRows(rows, sortList, stack, anchors = null) {
  const cmp = chainRowComparator(sortList, stack, anchors);
  return cmp ? [...rows].sort(cmp) : rows;
}

export function chainAnchors(rows, sortList) {
  if (!usesEntryAxis(sortList)) return null;
  const anchors = new Map();
  for (const row of rows) foldChainAnchor(anchors, row);
  return anchors;
}
