'use strict';

import { TOOLS, makeToolRow, isGroupOnly, hasAllToggle } from '../engine/tools.js';

// ─── URL ⇄ tool-stack codec ──────────────────────────────────────────────────
// Must stay UI-free: node unit tests import this directly, so folding it back
// into the Router (UI layer) would break them. URL shape: docs/design.md § URL state.

// `entry` is the open entry-panel target (parsed by the Router, not a tool row).
// It's safe to reserve even though several tools have an `entry`-keyed first
// param: a first param always rides its tool-slug key, so `entry=` is never
// emitted as a standalone key by tool encoding — only the panel emits it.
// `length` is the stats-bar length filter; no tool slug, reverse slug, or param
// key is named `length`, so reserving it costs no tool its URL key.
const RESERVED = new Set(['sort', 'sort-dir', 'entry', 'length']);

const REVERSE_SLUGS = new Map(Object.entries(TOOLS).filter(([, def]) => def.reverseSlug).map(([key, def]) => [def.reverseSlug, key]));

// Retired slugs → the renamed tool + direction. The old count-based behead/curtail
// digit-migrate (?behead=3 → ???); the pre-merge affix slugs stay literal
// (?add_prefix=3 is the prefix "3"), per each entry's `migrate`.
const LEGACY_SLUGS = new Map(Object.entries({
  behead:        { tool: 'head_off', reverse: false, migrate: true },
  curtail:       { tool: 'back_off', reverse: false, migrate: true },
  remove_prefix: { tool: 'head_off', reverse: false, migrate: false },
  add_prefix:    { tool: 'head_off', reverse: true,  migrate: false },
  remove_suffix: { tool: 'back_off', reverse: false, migrate: false },
  add_suffix:    { tool: 'back_off', reverse: true,  migrate: false },
  consonantcy:   { tool: 'same_consonants', reverse: false, migrate: false },
  vowelcy:       { tool: 'same_vowels', reverse: false, migrate: false },
}));

function encodeTailParams(row, schema, start = 1) {
  const parts = [];
  for (const p of schema.slice(start)) {
    if (p.repeat) continue;
    const v = row.params[p.key];
    if (v === p.default && !p.alwaysEncode) continue;   // a value at its default decodes from absence; don't serialize it
    if (p.type === 'checkbox') { if (v) parts.push(p.value ? encodeURIComponent(p.key) + '=' + encodeURIComponent(p.value) : encodeURIComponent(p.key)); }
    else if (v || (p.encodeEmpty && v !== undefined)) parts.push(encodeURIComponent(p.key) + '=' + encodeURIComponent(v));
  }
  return parts;
}

function encodeRepeatRow(row, schema, slug) {
  const reps = schema.filter(p => p.repeat);
  const n = Math.max(1, ...reps.map(p => (row.params[p.key] || []).length));
  const first = schema[0];
  const firstVal = first.repeat ? ((row.params[first.key] || [])[0] || '') : (row.params[first.key] || '');
  const parts = [slug + '=' + encodeURIComponent(firstVal)];
  for (let i = 0; i < n; i++) {
    for (const p of reps) {
      if (i === 0 && p === first) continue;
      const v = (row.params[p.key] || [])[i] || '';
      parts.push(encodeURIComponent(p.key) + '=' + encodeURIComponent(v));
    }
  }
  return parts.concat(encodeTailParams(row, schema));
}

// One tool row → its URL key(s). The first param rides on the tool-name key so
// the row always has an anchor (kept even when empty, so an unfilled row
// survives reload); a param-less tool is a bare tool key. Grouped rows keep their
// secondary params (the `all` toggle drops only the irrelevant first/entry param).
// An inverted row carries a bare `not`; a grouped one never does, since inverted()
// gates on filter kind.
export function encodeRow(row) {
  const { def } = row;
  const schema = def.params;
  const slug = encodeURIComponent(row.reversed() ? def.reverseSlug : row.tool);
  if (row.grouped && !isGroupOnly(def)) return [slug, 'all', ...encodeTailParams(row, schema)];
  // A checkbox has no text to ride the tool key: collapsing it writes the boolean
  // into the slug (?optional_letters=true, or a bare `=` when off) and a valued one
  // loses its key entirely. The slug alone is already the anchor, so it keeps every
  // param in the tail.
  const leadCheckbox = schema.length > 0 && schema[0].type === 'checkbox';
  const parts = !schema.length ? [slug]
    : leadCheckbox ? [slug, ...encodeTailParams(row, schema, 0)]
    : schema.some(p => p.repeat) ? encodeRepeatRow(row, schema, slug)
    : [slug + '=' + encodeURIComponent(row.params[schema[0].key] || ''), ...encodeTailParams(row, schema)];
  if (row.inverted()) parts.push('not');   // at the row's tail: decode binds a bare flag to the current row
  return parts;
}

// Clearing the repeat arrays drops the single-empty seed makeToolRow stamps for
// fresh UI rows — else a spurious '' leads the decoded array. `migrate` runs
// decodeFirstParam; legacy affix slugs pass false so ?add_prefix=3 stays the
// literal prefix "3", not 3 digit-migrated wildcards.
function makeSlugRow(tool, value, reverse, migrate) {
  const def = TOOLS[tool];
  const row = makeToolRow(tool);
  for (const p of def.params) if (p.repeat) row.params[p.key] = [];
  const first = def.params[0];
  if (first && first.type !== 'checkbox' && (value || first.default === undefined)) {
    const v = value || '';
    row.params[first.key] = first.repeat ? [v] : (migrate && def.decodeFirstParam ? def.decodeFirstParam(v) : v);
  }
  if (reverse) row.reverse = true;
  return row;
}

// Decode the pipeline rows from a URLSearchParams. Returns the rows plus a flag
// for a genuinely unknown key (a likely-removed tool). Reserved view-config keys
// (sort, sort-dir) are skipped — the Router parses those itself. Each key is one
// of three things: a tool name (starts a new row, its value is the first param),
// the `all` grouping toggle, or a successive param of the most recent row (a bare
// key sets a checkbox true; a repeatable param appends).
export function decodeRows(params) {
  const rows = [];
  let droppedUnknown = false;
  const knownParam = new Set(Object.values(TOOLS).flatMap(t => t.params.map(p => p.key)));
  for (const [key, value] of params) {
    if (RESERVED.has(key)) continue;
    if (key === 'all') {
      const cur = rows[rows.length - 1];
      if (cur && hasAllToggle(cur.def) && !cur.grouped) {
        if (rows.some(r => r.grouped)) rows.pop();
        else { cur.grouped = true; cur.params = {}; }
      }
      continue;
    }
    if (key === 'not') {
      const cur = rows[rows.length - 1];
      if (cur) cur.invert = true;
      continue;
    }
    const reverseTool = REVERSE_SLUGS.get(key);
    if (reverseTool) {
      rows.push(makeSlugRow(reverseTool, value, true, true));
      continue;
    }
    const legacy = LEGACY_SLUGS.get(key);
    if (legacy) {
      rows.push(makeSlugRow(legacy.tool, value, legacy.reverse, legacy.migrate));
      continue;
    }
    if (Object.hasOwn(TOOLS, key)) {
      const row = makeSlugRow(key, value, false, true);
      if (!(row.grouped && rows.some(r => r.grouped))) rows.push(row);
      continue;
    }
    const cur = rows[rows.length - 1];
    const pdef = cur && cur.def.params.find(p => p.key === key);
    if (pdef) {
      if (pdef.repeat) (cur.params[pdef.key] ||= []).push(value || '');
      else if (pdef.type === 'checkbox') cur.params[key] = pdef.value ? (value === pdef.value ? value : '') : true;
      else cur.params[key] = value || '';
      continue;
    }
    // Legacy alias: `whole-word` predates the `mode` key and anchored the
    // whole entry, so it decodes as mode=full — links in the wild carry it.
    if (key === 'whole-word') {
      if (cur && cur.def.params.some(p => p.key === 'mode')) cur.params.mode = 'full';
      continue;
    }
    if (!knownParam.has(key)) droppedUnknown = true;
  }
  // Not at the `not` key itself: `?search=a&not&replace=b` only becomes a transform
  // once a later key lands, so the kind test is only conclusive with every key in.
  for (const row of rows) if (row.invert && !row.inverted()) row.invert = false;
  return { rows, droppedUnknown };
}
