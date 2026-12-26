'use strict';

// ─── Column cache ── see docs/worker-protocol.md § Column cache ──────────────

import { idbPut } from '../../core/idb.js';
import { hashText } from '../../core/hash.js';
import { parseWordlistColumns, rescoreColumns, colsToRecord, colsFromRecord } from '../sources.js';
import { cacheIO, running, pending } from './state.js';
import { ownedBuilt } from './corpus-store.js';
import { WARM_IDLE_MS } from './assets.js';

// The text is hashed, not tracked by a writer-bumped generation, so no write path
// can forget to invalidate and silently serve another text's columns.

const COLS_CACHE_VERSION = 1;
// Injected by scripts/build.js as a hash of the parse code. Unbundled dev has none,
// so the IDB record is off there: a parser edit would otherwise serve stale columns.
export const PARSE_BUILD_ID = typeof __GRAWLIX_PARSE_BUILD_ID__ !== 'undefined' ? __GRAWLIX_PARSE_BUILD_ID__ : null;
const COLS_PREFIX = 'cols_';
export const colsStats = { reused: 0, rescored: 0, recordHits: 0, recordRescored: 0, parsed: 0, writes: 0 };
export const colsWrites = new Map();   // dbKey → source awaiting an idle record write
// Each source's most recently loaded columns from ANY build, not just the committed
// ownedBuilt: a cold boot's overlapping syncConfigs otherwise each re-parse every
// list, since the superseded builds never commit what they parsed.
export const latestCols = new Map();
let colsWriteTimer = null;

// A note doesn't change a score, so it doesn't invalidate.
const rulesSig = rules => JSON.stringify((rules ?? []).map(r => [r.query, r.output]));

export async function loadColumns(wl, text, prev, stale = () => false) {
  if (stale()) return false;
  const textHash = hashText(text);
  const sig = rulesSig(wl.rescoreRules);
  wl.textHash = textHash;
  wl.rulesSig = sig;
  if (prev?.cols && prev.textHash === textHash) {
    if (prev.rulesSig === sig) {
      wl.cols = prev.cols;
      colsStats.reused++;
      // The prior build's queued write skips once that build is replaced.
      if (prev.colsPersisted) wl.colsPersisted = true; else queueColsWrite(wl);
    } else { wl.cols = rescoreColumns(prev.cols, wl.rescoreRules); colsStats.rescored++; queueColsWrite(wl); }
    return true;
  }
  const rec = PARSE_BUILD_ID ? await cacheIO.idbGet(COLS_PREFIX + wl.dbKey) : null;
  if (stale()) return false;
  if (rec && rec.v === COLS_CACHE_VERSION && rec.buildId === PARSE_BUILD_ID && rec.textHash === textHash) {
    const cols = colsFromRecord(rec);
    if (rec.rulesSig === sig) { wl.cols = cols; wl.colsPersisted = true; colsStats.recordHits++; }
    else { wl.cols = rescoreColumns(cols, wl.rescoreRules); colsStats.recordRescored++; queueColsWrite(wl); }
    return true;
  }
  wl.cols = parseWordlistColumns(text, wl.rescoreRules);
  colsStats.parsed++;
  queueColsWrite(wl);
  return true;
}

// Idle and one source per tick: a put structured-clones megabytes synchronously,
// which would land on the first keystroke's run if written at commit.
function queueColsWrite(wl) {
  if (!PARSE_BUILD_ID) return;
  colsWrites.set(wl.dbKey, wl);
  scheduleColsWrite();
}

function scheduleColsWrite() {
  if (colsWriteTimer || !colsWrites.size) return;
  colsWriteTimer = setTimeout(async () => {
    colsWriteTimer = null;
    if (running || pending) { scheduleColsWrite(); return; }
    const [dbKey, wl] = colsWrites.entries().next().value;
    colsWrites.delete(dbKey);
    // Written only if still the live store: a superseded build's or a since-swapped
    // source's columns would persist under a hash they no longer match.
    if (wl.textHash && ownedBuilt?.includes(wl)) {
      try {
        await idbPut(COLS_PREFIX + dbKey, { v: COLS_CACHE_VERSION, buildId: PARSE_BUILD_ID,
          textHash: wl.textHash, rulesSig: wl.rulesSig, ...colsToRecord(wl.cols) });
        wl.colsPersisted = true;
        colsStats.writes++;
      } catch { /* quota or clone failure: the cache is optional */ }
    }
    scheduleColsWrite();
  }, WARM_IDLE_MS);
}

// A swap outside loadColumns (a fetch applied in place) re-keys its columns here.
export function adoptSwappedColumns(wl, text) {
  wl.textHash = hashText(text);
  wl.colsPersisted = false;
  wl.rulesSig = rulesSig(wl.rescoreRules);
  queueColsWrite(wl);
}
