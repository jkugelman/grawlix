'use strict';

// ─── Find and locate ── see docs/worker-protocol.md ──────────────────────────

import { rowAtoms } from '../executor.js';
import { findOccurrences, findEntryOccurrences, buildFindMatcher, FIND_MATCH_CAP } from '../find.js';
import { entryAt } from '../flat-row.js';
import { retainedResult, corpusFor, groupResultLength, materializePackedRow } from './rows.js';
import { lastFlatResult, lastTransformResult, lastGroupedResult } from './state.js';

// ─── Find-in-page scan ── see docs/worker-protocol.md ───────────────────────
export function handleFind({ requestId, runId, query }) {
  const matcher = buildFindMatcher(query);
  if (!matcher) { postMessage({ type: 'findResult', requestId, runId, matches: [], capped: false }); return; }
  const commentNeedle = (query ?? '').toLowerCase();
  const r = retainedResult(runId);
  if (!r) return;
  const out = r === lastFlatResult ? scanFlatForFind(matcher, commentNeedle)
    : r === lastTransformResult ? scanTransformForFind(matcher, commentNeedle)
    : scanGroupedForFind(matcher);
  postMessage({ type: 'findResult', requestId, runId, matches: out.matches, capped: out.capped });
}

// Flat rows stack their atoms on ONE shared entry (multiple highlight searches of
// the same word), so a hit is scanned once and main lights every atom line.
function scanFlatForFind(matcher, commentNeedle) {
  const { indices } = lastFlatResult;
  const entries = corpusFor(lastFlatResult).entries;
  const matches = [];
  for (let i = 0; i < indices.length; i++) {
    const e = entryAt(entries, indices[i]);
    for (const { start, end } of findEntryOccurrences(matcher, e)) {
      matches.push({ row: i, atom: 0, field: 'entry', start, end });
      if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
    }
    if (e.comment) for (const { start, end } of findOccurrences(e.comment, commentNeedle)) {
      matches.push({ row: i, atom: 0, field: 'comment', start, end });
      if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
    }
  }
  return { matches, capped: false };
}

function scanTransformForFind(matcher, commentNeedle) {
  const { chains } = lastTransformResult;
  const matches = [];
  for (let i = 0; i < chains.length; i++) {
    const atoms = rowAtoms(chains[i]);
    for (let a = 0; a < atoms.length; a++) {
      const wl = atoms[a].wlEntry;
      for (const { start, end } of findEntryOccurrences(matcher, wl)) {
        matches.push({ row: i, atom: a, field: 'entry', start, end });
        if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
      }
      if (wl.comment) for (const { start, end } of findOccurrences(wl.comment, commentNeedle)) {
        matches.push({ row: i, atom: a, field: 'comment', start, end });
        if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
      }
    }
  }
  return { matches, capped: false };
}

// Entry text only (group/tuple rows have no comment cell). Scans EVERY member,
// including those hidden behind "+N more" — main auto-reveals a hidden hit, so
// scanning only visible members would strand matches with nowhere to land.
function scanGroupedForFind(matcher) {
  const r = lastGroupedResult;
  const corpus = corpusFor(r);
  const n = groupResultLength(r);
  const matches = [];
  for (let i = 0; i < n; i++) {
    const g = r.packed ? materializePackedRow(r, corpus, i) : r.groups[i];
    if (g.anchor) for (const { start, end } of findEntryOccurrences(matcher, g.anchor)) {
      matches.push({ row: i, member: -1, atom: 0, start, end });
      if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
    }
    const chains = g.chains;
    for (let ci = 0; ci < chains.length; ci++) {
      const atoms = rowAtoms(chains[ci]);
      for (let a = 0; a < atoms.length; a++) {
        for (const { start, end } of findEntryOccurrences(matcher, atoms[a].wlEntry)) {
          matches.push({ row: i, member: ci, atom: a, start, end });
          if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true };
        }
      }
    }
  }
  return { matches, capped: false };
}

// ─── Row locate ── see docs/worker-protocol.md ──────────────────────────────
// Exact (norm, display) wins, same-norm falls back — findResultEntry's rule, so a
// link naming a spelling the result no longer carries still lands on the entry.
export function handleLocate({ requestId, runId, norm, display }) {
  const target = display ?? null;
  const r = retainedResult(runId);
  if (!r) return;
  const row = r === lastFlatResult ? locateFlatRow(norm, target)
    : r === lastTransformResult ? locateTransformRow(norm, target)
    : locateGroupedRow(norm, target);
  postMessage({ type: 'locateResult', requestId, runId, row });
}

function locateFlatRow(norm, display) {
  const { indices } = lastFlatResult;
  const entries = corpusFor(lastFlatResult).entries;
  let fallback = -1;
  for (let i = 0; i < indices.length; i++) {
    const e = entryAt(entries, indices[i]);
    if (e.norm !== norm) continue;
    if ((e.display ?? null) === display) return i;
    if (fallback < 0) fallback = i;
  }
  return fallback;
}

function locateTransformRow(norm, display) {
  const { chains } = lastTransformResult;
  let fallback = -1;
  for (let i = 0; i < chains.length; i++) {
    for (const { wlEntry } of rowAtoms(chains[i])) {
      if (wlEntry.norm !== norm) continue;
      if ((wlEntry.display ?? null) === display) return i;
      if (fallback < 0) fallback = i;
    }
  }
  return fallback;
}

function locateGroupedRow(norm, display) {
  const r = lastGroupedResult;
  const corpus = corpusFor(r);
  const n = groupResultLength(r);
  let fallback = -1;
  for (let i = 0; i < n; i++) {
    const g = r.packed ? materializePackedRow(r, corpus, i) : r.groups[i];
    if (g.anchor && g.anchor.norm === norm) {
      if ((g.anchor.display ?? null) === display) return i;
      if (fallback < 0) fallback = i;
    }
    for (const chain of g.chains) {
      for (const { wlEntry } of rowAtoms(chain)) {
        if (wlEntry.norm !== norm) continue;
        if ((wlEntry.display ?? null) === display) return i;
        if (fallback < 0) fallback = i;
      }
    }
  }
  return fallback;
}
