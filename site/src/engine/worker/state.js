'use strict';

// ─── Worker state ────────────────────────────────────────────────────────────

import { idbGet, idbPut } from '../../core/idb.js';
import { TOOLS, makeToolRow } from '../tools.js';

// The assets are only cached here, so a failure means a re-download, not lost data.
export const cacheIO = {
  idbGet: key => idbGet(key).catch(() => null),
  idbPut: (key, value) => idbPut(key, value).catch(() => {}),
};

export let latestRunId = -1;       // the supersession key; a `run`/`cancel` advances it
export let pending = null;
export let running = false;
export function supersedeRun(by = latestRunId + 1) { latestRunId = by; }
export function setPending(req) { pending = req; }
export function setRunning(on) { running = on; }

export let lastFlatResult = null;  // { runId, indices, scope, highlighters }
export let lastGroupedResult = null;  // eager set: { runId, groups, join, scope }; packed record: { runId, packed, join, view, scope }
export let lastTransformResult = null;  // { runId, chains, scope, version } — sorted+filtered transform chains; grows mid-stream, version bumped per batch for the fetch-drop guard
export function retain({ flat = null, grouped = null, transform = null }) {
  lastFlatResult = flat;
  lastGroupedResult = grouped;
  lastTransformResult = transform;
}

// Set by the `__test*` messages.
export const testHooks = {
  stopAfterTotal: 0, holdAtTotal: 0, releaseRun: null,
  prerollHold: null,   // a probe parks after its first batch until released
  failNextBuild: false, stallBuild: null, releaseBuild: null,
};

// ─── Stack deserialization ───────────────────────────────────────────────────
// makeToolRow seeds param defaults; the wire params then overwrite. Reversed,
// defaults would clobber the user's params and the executor would silently run a
// different stack than the URL/main thread describes.
export function deserializeStack(serialized) {
  const rows = [];
  for (const { tool, params, grouped, invert, reverse } of serialized) {
    if (!TOOLS[tool]) continue;
    const row = makeToolRow(tool);
    if (params) row.params = { ...row.params, ...params };
    if (grouped) row.grouped = true;
    if (invert) row.invert = true;
    if (reverse) row.reverse = true;
    rows.push(row);
  }
  return rows;
}

// ─── Run loop & supersession ─────────────────────────────────────────────────
// A superseded run must post NOTHING (it just stops): the protocol has the
// client reap it by runId, and a stray late `result` for a stale run would
// overwrite the live one on the main thread with no error anywhere.
export function makeSignalShim(thisRunId) {
  return {
    get aborted() { return thisRunId !== latestRunId; },
    get reason() { return undefined; },
  };
}

export function isAbortError(e) {
  return e?.name === 'AbortError';
}
