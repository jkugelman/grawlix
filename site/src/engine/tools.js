'use strict';

// ─── Tool catalog & tool helpers ─────────────────────────────────────────────

import { SCORE_RANGE_HELP, TIER_RANGE_HELP, LENGTH_HELP } from './range.js';
import { toNorm } from './norm.js';
import { isReplacing } from './tools/shared.js';
import anagrams from './tools/anagrams.js';
import hidden_anagram from './tools/hidden_anagram.js';
import letter_bank from './tools/letter_bank.js';
import restricted_alphabet from './tools/restricted_alphabet.js';
import scrabble from './tools/scrabble.js';
import caesar, { caesarKey, caesarShift } from './tools/caesar.js';
import cryptogram, { patternKey } from './tools/cryptogram.js';
import repeaters from './tools/repeaters.js';
import neckouts from './tools/neckouts.js';
import isograms from './tools/isograms.js';
import supervocalics from './tools/supervocalics.js';
import monovocalics from './tools/monovocalics.js';
import alphabetical from './tools/alphabetical.js';
import reverse_alphabetical from './tools/reverse_alphabetical.js';
import same_consonants, { consonantSkeleton } from './tools/same_consonants.js';
import same_vowels, { vowelSkeleton } from './tools/same_vowels.js';
import kangaroos from './tools/kangaroos.js';
import joeys from './tools/joeys.js';
import interrupting_letter from './tools/interrupting_letter.js';
import changed_letter from './tools/changed_letter.js';
import weave, { configureWeave } from './tools/weave.js';
import palindromes from './tools/palindromes.js';
import semordnilap from './tools/semordnilap.js';
import phone_search from './tools/phone_search.js';
import rhymes from './tools/rhymes.js';
import assonance from './tools/assonance.js';
import consonance from './tools/consonance.js';
import stress_shift from './tools/stress_shift.js';
import spoonerisms from './tools/spoonerisms.js';
import space_out from './tools/space_out.js';
import search from './tools/search.js';
import regex from './tools/regex.js';
import umiaq, { configureUmiaq } from './tools/umiaq.js';
import initialisms from './tools/initialisms.js';
import double_date from './tools/double_date.js';
import head_off from './tools/head_off.js';
import back_off from './tools/back_off.js';
import dead_center from './tools/dead_center.js';
import bookends from './tools/bookends.js';
import twins from './tools/twins.js';
import rebus from './tools/rebus.js';
import remove from './tools/remove.js';
import optional_letters from './tools/optional_letters.js';
import { reverseString, sortLetters } from './tools/shared.js';

export { reverseString, sortLetters, consonantSkeleton, vowelSkeleton, caesarKey, caesarShift, patternKey, configureUmiaq, configureWeave };

export const TOOL_CATEGORIES = [
  { id: 'patterns',    label: 'Patterns' },
  { id: 'phonetics',   label: 'Phonetics' },
  { id: 'letters',     label: 'Same letters' },
  { id: 'hidden',      label: 'Hidden words' },
  { id: 'phrases',     label: 'Phrases' },
  { id: 'lookalikes',  label: 'Lookalikes' },
  { id: 'transforms',  label: 'Transforms' },
  { id: 'curiosities', label: 'Curiosities' },
];

export const DEFAULT_FAVORITES = ['regex', 'umiaq', 'phone_search', 'twins'];

// In display order: the tool index lists each category's tools as they come here.
export const TOOLS = {
  search,
  regex,
  umiaq,

  phone_search,
  rhymes,
  spoonerisms,
  assonance,
  consonance,
  stress_shift,

  anagrams,
  letter_bank,
  restricted_alphabet,
  scrabble,

  hidden_anagram,
  kangaroos,
  joeys,
  bookends,
  dead_center,
  interrupting_letter,
  changed_letter,
  weave,

  initialisms,
  space_out,
  double_date,

  twins,
  same_consonants,
  same_vowels,

  rebus,
  head_off,
  back_off,
  remove,
  optional_letters,
  caesar,
  cryptogram,

  palindromes,
  semordnilap,
  repeaters,
  neckouts,
  isograms,
  supervocalics,
  monovocalics,
  alphabetical,
  reverse_alphabetical,
};

// Pure: gather the group-column keys across the catalog and build the CSS that
// sizes each `.group-col`. boot() mounts it via mountGroupColumnStyle.
export function groupColumnCSS() {
  const keys = new Set();
  for (const tool of Object.values(TOOLS)) {
    for (const col of tool.group?.columns || []) keys.add(col.key);
  }
  if (!keys.size) return '';
  return [...keys].map(k =>
    `.group-col[data-col="${k}"] { min-width: var(--group-col-${k}-w, 2ch); }`
  ).join('\n');
}

// Keyed `toolKey/paramKey` to match the `data-help` attribute that input
// builders emit — attachHelpPopups joins the two. Keep the formats in sync.
export const PARAM_HELP = {};

// For tools outside the shipped catalog (lab pages, test fixtures). The worker has
// its own copy of the catalog, so a caller registers in both realms or the worker
// can't run the tool.
export function registerTools(tools) {
  for (const [toolKey, tool] of Object.entries(tools)) {
    // A param's `key` defaults to a slug of its label (or placeholder); declare
    // `key` explicitly only when the internal name should differ from that text.
    for (const p of tool.params) {
      if (!p.key) p.key = (p.label || p.placeholder || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (p.help) PARAM_HELP[`${toolKey}/${p.key}`] = p.help;
    }
    for (const col of tool.group?.columns || []) {
      if (!col.key) col.key = col.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
    }
    TOOLS[toolKey] = tool;
  }
}
registerTools(TOOLS);

// Non-tool inputs share the same data-help mechanism; each key must match the
// `data-help` its input builder emits — the stats-bar score/length filters in
// buildScoreRangeInputHTML and buildLengthRangeInputHTML, the scoring tiers' score
// field in buildRulesListHTML.
PARAM_HELP['filter/score']  = SCORE_RANGE_HELP;
PARAM_HELP['filter/length'] = LENGTH_HELP;
PARAM_HELP['rule/score']    = TIER_RANGE_HELP;

// Flag a param `norm` when only its letters matter: unflagged, a typed space or
// accent matches no entry's norm and the tool silently finds nothing. `raw` opts out
// altogether: lowercasing a regex pattern corrupts its `\D` classes and group names.
export function normalizeParams(params, schema) {
  const flags = new Map((schema || []).map(p => [p.key, p]));
  const out = {};
  for (const [k, v] of Object.entries(params || {})) {
    const p = flags.get(k);
    const clean = s => (typeof s !== 'string' || p?.raw ? s : p?.norm ? toNorm(s) : s.toLowerCase());
    out[k] = Array.isArray(v) ? v.map(clean) : clean(v);
  }
  return out;
}

// A declaration may depend on params. The Search bar never leaves the stack, so
// a flat declaration there would pin the ~100 MB unigram corpus for the session.
export function toolAssets(def, params) {
  const assets = typeof def.assets === 'function' ? def.assets(params) : def.assets;
  return assets || [];
}

// A tool with `groupedWhen(params)` groups by its params instead of a ✱ (Spoonerisms).
// A tool with `allMode` and no `group` keeps its kind under ✱ (Initialisms).
// A group-only tool (static `kind: 'group'`, like Stress shift) has no flat mode
// and so no ✱ toggle. Its rows are always grouped, which is what keeps it under
// the one-✱-per-stack rule that every gate reads off `row.grouped`.
export const isGroupOnly = def => def.kind === 'group' || !!def.groupedWhen;
export const hasAllToggle = def => !!(def.group || def.allMode) && !isGroupOnly(def);

export function makeToolRow(tool, params = {}, grouped = false, invert = false, reverse = false) {
  const def = TOOLS[tool];
  if (isGroupOnly(def)) grouped = true;
  if (!grouped || isGroupOnly(def)) {
    for (const p of def.params) {
      if (p.repeat) {
        if (!Array.isArray(params[p.key])) params[p.key] = [''];
      } else if (p.default !== undefined && params[p.key] === undefined) {
        params[p.key] = p.default;
      }
    }
  }
  const row = {
    tool, params, def, grouped, invert, reverse,
    kind() {
      // A function `kind` decides the all-mode (`*`) case itself, rather than
      // defaulting to group: Caesar's `*` is a transform when a shift is set.
      if (typeof def.kind === 'function') return def.kind(row.params, row.grouped);
      return row.grouped && def.group ? 'group' : def.kind;
    },
    // Read this, never `row.invert`: `?search=a&replace=b&not` sets the flag on a
    // non-filter row, where a reader skipping the kind test diverges from the stage.
    inverted() { return !!row.invert && row.kind() === 'filter' && !def.reversible; },   // a reversible filter's label hosts direction, not invert
    reversed() { return !!row.reverse && !!def.reversible; },
    name() {
      if (row.reversed()) return def.reverseName;
      return (def.findReplace && isReplacing(row.params) && def.replaceName) || def.name;
    },
    // reversed() swaps which side highlights: the converse of a front-cut that marks
    // its INPUT is a front-grow that marks its OUTPUT. Read the wrong side and the
    // atom count reserves a slot on the wrong atom — rows overlap in the scroller, no error.
    side(decl) { return (typeof decl === 'function' ? decl(row.params) : decl) ?? 'plain'; },
    inputSide()  { return row.side(row.reversed() ? def.output : def.input); },
    outputSide() { return row.side(row.reversed() ? def.input : def.output); },
    inputHi() { return row.inputSide() === 'highlight'; },
    outputHi() { return row.outputSide() === 'highlight'; },
    // Such a filter must declare `input: 'highlight'`: its rows differ only by their marks.
    marksMany() { return !!def.marksMany && row.kind() === 'filter' && !row.inverted(); },
    inputShown() { return row.inputSide() !== 'hidden'; },
    outputShown() { return row.outputSide() !== 'hidden'; },
    isInert() {
      if (row.grouped) return false;
      return def.isInert ? def.isInert(normalizeParams(row.params, def.params)) : false;
    },
    // An input-showing transform needs a glyph even when it declares none: a glyph-less
    // output equal to its input folds into it (collapseRepeatAtoms), leaving the row an
    // atom short of currentAtomCount, so rows overlap in the scroller.
    glyph() {
      if (def.glyph) return def.glyph(row.params);
      return row.kind() === 'transform' && row.inputShown() ? '→' : null;
    },
  };
  if (def.groupedWhen) {
    Object.defineProperty(row, 'grouped', { enumerable: true, get: () => def.groupedWhen(row.params), set() {} });
  }
  return row;
}
