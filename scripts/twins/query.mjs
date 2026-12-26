// Searches a whole corpus with the Twins scorer, and spells out what a hit matched on.
import { DEFAULTS } from '../../site/src/engine/twins.js';
import { PHONES } from '../../site/src/engine/phones.js';

// The filter's thresholds are fit to DEFAULTS, so an override that lowers a cost
// would silently lose hits to it. Moving these knobs this way only raises looseness,
// which the filter tolerates.
const STRICTER = {
  up: 'subVowel subSound1 subSound2 subLR subOther gapOpen extVowel extCons extSoft extHard swap blockSwap doubles chunkBase chunkPer shared sharedDilute affixDilute siteSq siteGap sound soundConsFloor soundMove soundSiteSq related affix abortSlack'.split(' '),
  down: ['sharedFloor', 'soundMoveRest'],
};
const ROUTE_KNOB = /^(rhyme|run|wordSwap|spoon|anagram|reorder|reversal|toolCutoff$)/;
const filterHolds = (overrides) => Object.entries(overrides).every(([k, v]) =>
  ROUTE_KNOB.test(k) || v === DEFAULTS[k] || (STRICTER.up.includes(k) && v >= DEFAULTS[k]) || (STRICTER.down.includes(k) && v <= DEFAULTS[k]));

// Entries pass the tool's own gate, at no tighter than its cutoff: the filter for a
// lower one would drop spoonerisms and anagrams the tool finds.
export function query(scorer, q, { maxLoose = 0.45, corpus, overrides = {}, exact = false }) {
  let rhymes = null;
  const gate = exact || !filterHolds(overrides) ? null
    : scorer.gate(q, Math.max(maxLoose, scorer.K.toolCutoff), () => rhymes);
  const hits = [];
  for (const e of corpus) {
    rhymes = e.rhymes;
    if (gate && !gate(e.norm, e.display)) continue;
    const h = scorer.score(q, e, maxLoose);
    if (h && h.loose <= maxLoose) hits.push(h);
  }
  return hits.sort((x, y) => x.loose - y.loose || (x.e.norm < y.e.norm ? -1 : 1));
}

// ─── Hits in words ───────────────────────────────────

function letterEdits(runs) {
  return runs.map((r) => {
    if (r.t === '=') return r.s;
    if (r.t === '~') return `[${r.s}${r.swap ? '⇄' : '→'}${r.other}]`;
    if (r.t === 'C+') return `(+⧉${r.s})`;
    if (r.t === 'C-') return `(-⧉${r.s})`;
    return r.t === '-' ? `(-${r.s})` : `(+${r.s})`;
  }).join('');
}

function phoneEdits({ path, readings: [x, y] }) {
  const nm = (v, i) => PHONES[v.p[i]];
  return path.map((o) => {
    if (o.t === '=') return nm(x, o.i);
    if (o.t === '~') return `[${nm(x, o.i)}${o.move ? '⇄' : '→'}${nm(y, o.j)}]`;
    if (o.t === '≈') return o.i2 !== undefined ? `[${nm(x, o.i)} ${nm(x, o.i2)}→${nm(y, o.j)}]` : `[${nm(x, o.i)}→${nm(y, o.j)} ${nm(y, o.j2)}]`;
    return o.t === '-' ? `(-${o.move ? '↷' : ''}${nm(x, o.i)})` : `(+${o.move ? '↷' : ''}${nm(y, o.j)})`;
  }).join(' ');
}

const ROUTES = {
  letters: letterEdits,
  sound: (how) => '♪ ' + phoneEdits(how),
  rhyme: ({ near, syl }) => `♫ ${near ? 'near ' : ''}${syl}-syllable rhyme`,
  swap: (pairs) => '⇄ ' + pairs.map((pair) => pair.join('~')).join(', '),
  spoon: (tier) => `⇄ ${tier === 'exact' ? '' : tier + ' '}spoonerism`,
  anagram: (kind) => (kind === 'reversed' ? '⇆ reversal' : '⇆ anagram'),
  reorder: (kind) => (kind === 'glued' ? '⇄ words glued reordered' : '⇄ same words reordered'),
  run: ({ atStart, run }) => `⋯ shares ${atStart ? 'opening' : 'ending'} ${run.toUpperCase()}`,
  blockSwap: ({ blocks, runs }) => `⇆${blocks.join('|')} ${letterEdits(runs)}`,
  rebreak: () => '␣ word breaks moved',
};
export const describe = ({ route, how }) => ROUTES[route](how);
