'use strict';

// ─── Entry lookups ── see docs/worker-protocol.md ────────────────────────────

import { rankedSplits, SPACE_OUT_WINDOWS, loadUnigramCorpus, hasUnigramCorpus } from '../segmenter.js';
import { bestSpaceOutSplit, loadSpacingCorpus, spacingReader } from '../space-out.js';
import { loadCmuDict } from '../cmu-dict.js';
import { translatePhoneQuery, queryWordReader } from '../phone-query.js';
import { toNorm, displayOf, isUnspaced } from '../norm.js';
import { countRules } from '../rule-counts.js';
import { sourceAccessor } from '../sources.js';
import {
  resolveEditSeedWinner, findRow, bestRowForNorm, mergedRowsForNorm, isDistinguishing,
  concreteDisplay, winsMergedRow,
} from '../corpus.js';
import { familyKey, generateRelativeNorms, nameParts, nameAnchorRun, NAME_RELATIVE_CAP } from '../morphology.js';
import { entryAt } from '../flat-row.js';
import { ownedMerged, ownedCorpusFresh, ownedBuilt } from './corpus-store.js';
import { lastFlatResult } from './state.js';
import { corpusFor } from './rows.js';

// ─── Edit-seed fetch ── see docs/worker-protocol.md ──────────────────────────
// The seed is ALWAYS the merged winner, even from a scoped view, so it resolves
// against ownedMerged, never ownedCorpus. ownedMerged carries no freshness flag
// of its own; ownedCorpusFresh stands in because a syncConfig clears it
// synchronously and only a committed syncConfig (which rebuilds ownedMerged) or an
// edit command re-sets it — so fresh ⇒ ownedMerged is current. A stale seed
// silently saves a wrong value, so this guard must not loosen. A miss replies null.
export function handleFetchEditSeeds({ requestId, ids, bareFallback = false }) {
  // Null `winners` is "no corpus yet", a null in it "no such entry": a save writes FROM
  // this seed, so conflating them blanks a real score.
  const winners = ownedMerged && ownedCorpusFresh ? ids.map(({ norm, display }) => {
    const row = resolveEditSeedWinner(ownedMerged, norm, display ?? null, bareFallback);
    return row && {
      norm: row.norm, display: row.display ?? null,
      score: row.score, comment: row.comment || '', sourceId: row.wordlist.dbKey,
    };
  }) : null;
  postMessage({ type: 'editSeeds', requestId, winners });
}

// ─── Related-entries fetch ── see docs/worker-protocol.md ────────────────────
// Scanned from ownedMerged (the full enabled merge), NOT the active-scope
// ownedCorpus: Related entries ignores scope, so a single-list scope still surfaces
// every relative across the merged wordlist. Membership is family ∪ same-norm ∪ name
// run (a proper-noun entry contiguously inside a longer one, Menchú ↔ Rigoberta
// Menchú), the last capped per anchor so one first name can't crowd out the rest: the
// differently-spelled same-norm siblings (Boney M. / Boney M) stay navigable here even
// when a concrete click keeps them out of the provenance table. ownedCorpusFresh gates
// ownedMerged the same way the edit-seed fetch does (see its note).
export async function handleFetchFamily({ requestId, norm, display, boundNorm = norm, boundDisplay = display ?? null }) {
  // Awaited, not fire-and-forget: a load left in flight answers this query short, and
  // main's retry only covers an un-ready CORPUS (`ready` below) — a segmenter that
  // wasn't loaded yet still reports ready, so nothing would re-ask. The stall it costs
  // is one download for a brand-new user — IDB-cached after — and the space-out query
  // fired alongside it already awaits the same asset.
  if (isUnspaced(display ?? norm) && !hasUnigramCorpus()) {
    try { await loadUnigramCorpus(); } catch { /* offline → unsegmented membership */ }
  }
  let members = [];
  // Read AFTER the await, alongside the members walk it gates: a syncConfig landing
  // during the load would otherwise be reported as a ready empty answer.
  const ready = !!(ownedMerged && ownedCorpusFresh);
  if (ready) {
    // `bound` is the entry the panel is on, flagged `current` so it renders as the
    // bold inert anchor. Mid-rename an editable panel overwrites this row with the
    // live edit, so a miss here is a genuinely absent entry, not a stale spelling.
    const bound = findRow(ownedMerged, boundNorm, boundDisplay) ?? null;
    // Re-key family from the query text, not bound.family: a live rename types a
    // spelling not yet in the corpus, whose family must pull the relatives. Equals
    // the stamped family on a real click (familyKey(displayOf(e))), so clicks are unchanged.
    const family = familyKey(display ?? norm, ownedMerged.vocab);
    // Family keys diverge once spacing differs, so respaced/inflected kin
    // (electric bill ↔ electricbills) need this second, norm-based membership source.
    const genNorms = generateRelativeNorms(display ?? norm);
    // A glued single token hides buried inflections (hadagraspon ↔ hasagraspon) until
    // segmented; the load above is what makes this reachable on a first query.
    if (isUnspaced(display ?? norm) && hasUnigramCorpus()) {
      for (const parts of rankedSplits(norm, SPACE_OUT_WINDOWS.few, ownedMerged).slice(0, 3)) {
        for (const n of generateRelativeNorms(parts.join(' '))) genNorms.add(n);
      }
    }
    const asMember = (e, viaName = false, overflow = false) => ({
      norm: e.norm, display: e.display ?? null, score: e.score,
      comment: e.comment || '', sourceId: e.wordlist.dbKey, current: e === bound,
      ...(viaName && { viaName: true }),
      ...(overflow && { overflow: true }),
    });
    const queryParts = nameParts(display ?? norm);
    // Anchor → its relatives, so the cap is a budget per name part rather than one
    // total: a three-part name is entitled to its own few via each part.
    const nameGroups = new Map();
    for (const e of ownedMerged.entries) {
      if (e.norm === norm || (family && e.family === family) || genNorms.has(e.norm)) {
        members.push(asMember(e));
        continue;
      }
      // toNorm drops spaces, so a contiguous word run is a substring of the whole
      // entry's norm — a cheap reject before paying for tokenization.
      if (!queryParts.length || !(e.norm.includes(norm) || norm.includes(e.norm))) continue;
      const anchor = nameAnchorRun(queryParts, nameParts(e.display ?? e.norm));
      if (!anchor) continue;
      const key = anchor.join(' ');
      let group = nameGroups.get(key);
      if (!group) nameGroups.set(key, group = []);
      group.push(e);
    }
    for (const group of nameGroups.values()) {
      group.sort((a, b) => b.score - a.score
        || (a.display ?? a.norm).length - (b.display ?? b.norm).length
        || (a.display ?? a.norm).localeCompare(b.display ?? b.norm));
      // Flagged, not sliced away: a silently short list is indistinguishable from a
      // complete one, and these are what the panel counts for its "+N more". Exempting
      // `bound` keeps a rename (`Lester Willis Young` → `Willis`, which reaches its own
      // bound row through this run) from hiding the never-dropped bold anchor.
      group.forEach((e, i) => members.push(asMember(e, true, i >= NAME_RELATIVE_CAP && e !== bound)));
    }
  }
  // `ready` keeps an un-ready worker's empty answer distinguishable from a genuine
  // "no relatives" — collapsing them answers "nothing is related" for EVERY entry,
  // and the panel drops the whole section on an anchor-only list, so main would have
  // no way to know it should ask again (same reasoning as handleFetchWordCase).
  postMessage({ type: 'family', requestId, members, ready });
}

export function handleFetchWinners({ requestId, ids }) {
  const members = [];
  const result = lastFlatResult;
  if (result && ownedCorpusFresh && ids?.length) {
    const entries = corpusFor(result).entries;
    const indices = result.indices;
    const wanted = new Set(ids.map(id => id.norm + '\x00' + (id.display ?? '')));
    // Emit in result order, dropping any pick the current view filters out.
    for (let i = 0; i < indices.length && wanted.size; i++) {
      const e = entryAt(entries, indices[i]);
      const key = e.norm + '\x00' + (e.display ?? '');
      if (wanted.has(key)) {
        members.push({ norm: e.norm, display: e.display ?? null, score: e.score, comment: e.comment || '', sourceId: e.wordlist.dbKey });
        wanted.delete(key);
      }
    }
  }
  postMessage({ type: 'winners', requestId, members });
}

// Reads typed words against the same vocab a run's spacing table uses, so the
// panel's lines are the very text the tool will search.
export async function handleFetchPhoneQuery({ requestId, text, replacement }) {
  let reply = { lines: [], error: null, ready: false };
  try {
    await loadCmuDict();
    await loadSpacingCorpus();
    if (ownedMerged) {
      const spacing = spacingReader({ cache: { get: () => null }, vocab: ownedMerged });
      const { lines, error } = translatePhoneQuery(text, queryWordReader(spacing), { replacement: !!replacement });
      reply = { lines, error, ready: true };
    }
  } catch { /* offline: no lines, and the panel says nothing rather than something wrong */ }
  postMessage({ type: 'phoneQuery', requestId, ...reply });
}

// Re-case a segmented part from the user's own list: its merged display carries
// deliberate casing (DNA, iOS) lowercase segmentation drops. A word the list also
// carries plainly is left alone (it, us never force-capitalized) — a distinguishing
// norm stores that plain spelling as display === norm, so a (norm, norm) row
// is the lowercase signal.
export async function handleFetchSpaceOut({ requestId, norm }) {
  let suggestion = null;
  let ready = false;
  // ownedMerged, not the scoped ownedCorpus: it's the full-merge allowed-parts
  // vocab regardless of active scope, so a scoped view still segments against
  // every entry — a scoped corpus would silently thin the splits with no error.
  if (ownedMerged && ownedCorpusFresh) {
    // Lazy multi-MB asset loaded on demand: the panel only queries while editing
    // an unspaced entry, the intent signal that justifies the one-time fetch.
    if (!hasUnigramCorpus()) {
      try { await loadUnigramCorpus(); } catch { /* offline / fetch failed → no hint */ }
    }
    if (hasUnigramCorpus()) {
      ready = true;
      const parts = bestSpaceOutSplit(norm, ownedMerged);
      if (parts) suggestion = parts.join(' ');
    }
  }
  // `ready` separates "this entry has no better spacing" from "the segmenter couldn't
  // answer" (syncConfig gap, asset evicted, offline). Both yield a null suggestion, and
  // callers CACHE the answer — conflating them lets one transient outage stick as the
  // entry's settled form long after the corpus is back.
  postMessage({ type: 'spaceOut', requestId, suggestion, ready });
}

// One norm's spelling, for the rename hint's ruling on a leading capital. `display:
// null` (no enabled source carries it) is a real answer, distinct from `ready: false`
// (no corpus to ask) — collapsing them answers "nothing carries it" for EVERY norm,
// letting a cold worker cache force-capped forms as settled.
export function handleFetchWordCase({ requestId, norm }) {
  const ready = !!(ownedMerged && ownedCorpusFresh);
  const row = ready ? bestRowForNorm(ownedMerged, norm) : null;
  postMessage({ type: 'wordCase', requestId, display: row ? displayOf(row) : null, ready });
}

// ─── Provenance + preview fetch ── see docs/worker-protocol.md ────────────────
// ownedCorpusFresh stands in for an ownedMerged/ownedBuilt freshness flag (cleared
// synchronously by syncConfig, re-set by a committed syncConfig or an edit command
// — same reasoning as handleFetchEditSeeds); a stale answer silently renders the
// wrong table. A miss → {preview:null,rows:null}, which must stay distinguishable
// from rows:[] (a real table with nothing in it): main retries a null once on the
// next committed build, because at open it has no last-good render to keep.
export function handleFetchProvenance({ requestId, typedRaw, previewRaw, clickedNorm, clickedDisplay }) {
  if (!(ownedMerged && ownedBuilt && ownedCorpusFresh)) {
    postMessage({ type: 'provenance', requestId, preview: null, rows: null });
    return;
  }

  // previewRaw is independent of typedRaw because the initial render needs the
  // footer preview for the seed text while deriving the provenance target from
  // the clicked atom (typedRaw ''); collapsing them would mis-pick the open table.
  const previewSrc = previewRaw ?? typedRaw;
  const preview = previewSrc && previewSrc.trim()
    ? bestRowForNorm(ownedMerged, toNorm(previewSrc))
    : null;

  const targetNorm = typedRaw && typedRaw.trim() ? toNorm(typedRaw) : clickedNorm;
  // A concrete click scopes provenance to that spelling (rival spellings ride
  // Related entries); a bare click (clickedDisplay null) is a wildcard, so it lists
  // every spelling it unified with. Typing a rename stays norm-scoped as a collision check.
  const targetDisplay = typedRaw && typedRaw.trim() ? null : clickedDisplay ?? null;

  const rows = [];
  if (targetNorm != null) {
    const mergedRows = mergedRowsForNorm(ownedMerged, targetNorm);
    for (const wl of ownedBuilt) {
      const group = sourceAccessor(wl).rescoredForNorm(targetNorm);
      if (group === undefined) continue;
      // Mirror the merge's display eligibility (mergedContributors) or the table
      // drifts from it: a bare entry unifies with any spelling, a concrete one must match.
      const distinguishing = isDistinguishing(group);
      for (const e of group) {
        const d = concreteDisplay(e, targetNorm, distinguishing);
        if (targetDisplay != null && d != null && d !== targetDisplay) continue;
        rows.push({
          sourceId: wl.dbKey,
          enabled: wl.enabled !== false,
          winner: winsMergedRow(mergedRows, wl, d, targetDisplay),
          entry: { norm: e.norm, display: e.display ?? null, score: e.score, rawScore: e.rawScore, comment: e.comment || '' },
        });
      }
    }
  }

  const previewOut = preview && {
    norm: preview.norm, display: preview.display ?? null,
    score: preview.score, comment: preview.comment || '', sourceId: preview.wordlist.dbKey,
  };
  postMessage({ type: 'provenance', requestId, preview: previewOut ?? null, rows });
}

// ─── Rule counts ── see docs/worker-protocol.md ──────────────────────────────
// Reads one source's raw entries, which ownedBuilt keeps across a syncConfig gap,
// so it needs no corpus freshness flag.
export function handleRuleCounts({ requestId, sourceId, rules, probes }) {
  const wl = ownedBuilt?.find(w => w.dbKey === sourceId);
  if (!wl) {
    postMessage({ type: 'ruleCounts', requestId, result: null });
    return;
  }
  postMessage({ type: 'ruleCounts', requestId, result: countRules(wl, rules, { probes }) });
}
