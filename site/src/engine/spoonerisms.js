// Spoonerism trades over twins-sound.js readings: every way two consonant
// runs of an entry can trade places, each with a tier. Shared by Twins'
// spoonerism route and the Spoonerisms tool (docs/phonetics.md § Spoonerisms);
// docs/design.md § Twins and scripts/twins/README.md § Findings record the
// rules' ratings.
import { PHONES } from './twins-sound.js';
import { splitCluster } from './phonetics.js';

export const spoonKey = (p) => String.fromCharCode(...p);
const isVowelPhone = (p) => /^[AEIOU]/.test(PHONES[p]);

// A shared -ING or -ED leaves the play to the stems: John rated none of
// those good (LEAPING / PEALING), while pairs sharing -ER, -S or -Y rated
// about as well as the rest.
const BORING_SUFFIX = /...(ings?|ed)$/;
export function sharedSuffix(a, b) {
  const s = a.match(BORING_SUFFIX)?.[1];
  return s && s === b.match(BORING_SUFFIX)?.[1] ? s : null;
}

// An R leaving or reaching a vowel recolors it, as does a nasal beside AE:
// KEERY / RICKEY, ARDOR / RODDER and NAPPER / PANNER were rated junk.
const [R_, AE_] = ['R', 'AE'].map((x) => PHONES.indexOf(x)), NASAL = new Set(['M', 'N', 'NG'].map((x) => PHONES.indexOf(x)));
const colors = (piece, prev) => piece.length > 0 && prev != null && ((piece[0] === R_ && isVowelPhone(prev)) || (NASAL.has(piece[0]) && prev === AE_));

// Where the syllable after a cluster inside a word begins: PES-tered, AUC-tion.
// A lone consonant always opens the next one, though splitCluster would leave
// it behind a stressed short vowel: DE-mo / MEA-dow is a good trade.
function onsetAt(v, p, { s, e, initial }) {
  if (initial || e - s < 2) return s;
  return s + splitCluster(p.slice(s, e).map((x) => PHONES[x]), PHONES[p[s - 1]] + v.s[s - 1])[0].length;
}

// Runs stay within a word, so a trade can work from one side only: TREE
// POSE trades into PETE ROSE, never back. A caller checking one side alone
// silently misses spoonerisms; `pair` tries both.
export function eachTrade(v, tiers, visit) {
  const p = [...v.full], word = [], starts = [];
  for (let k = 0, at = 0; k < v.wl.length; at += v.wl[k++]) { starts.push(at); for (let x = 0; x < v.wl[k]; x++) word.push(k); }
  const runs = [];
  for (let k = 0; k < v.wl.length; k++) {
    const end = starts[k] + v.wl[k];
    for (let x = starts[k]; x < end;) {
      let y = x;
      while (y < end && !isVowelPhone(p[y])) y++;
      if (y < end && (y > x || x === starts[k])) runs.push({ s: x, e: y, initial: x === starts[k] });
      x = y + 1;
    }
  }
  for (const r of runs) r.onset = onsetAt(v, p, r);
  const before = (k) => (k > 0 && word[k - 1] === word[k] ? p[k - 1] : null);
  const pieces = (r) => {
    const out = [[r.s, r.e, true]];
    for (let k = 1; k < r.e - r.s; k++) out.push([r.s, r.s + k, false], [r.e - k, r.e, false]);
    return out;
  };
  const bag = (wl, q) => { const w = []; for (let k = 0, at = 0; k < wl.length; at += wl[k++]) w.push(q.slice(at, at + wl[k]).join()); return w.sort().join('|'); };
  const orig = bag(v.wl, p);
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const ri = runs[i], rj = runs[j];
    if (!ri.initial && !rj.initial) continue;
    for (const [as, ae, af] of pieces(ri)) for (const [bs, be, bf] of pieces(rj)) {
      const A = p.slice(as, ae), B = p.slice(bs, be);
      if (A.join() === B.join()) continue;
      const landA = bs > ae ? before(bs) : B.length ? B[B.length - 1] : before(as);
      if (colors(A, before(as)) || colors(B, before(bs)) || colors(B, before(as)) || colors(A, landA)) continue;
      const t = [...p.slice(0, as), ...B, ...p.slice(ae, bs), ...A, ...p.slice(be)];
      const wl = [...v.wl];
      wl[word[as]] += B.length - A.length;
      wl[word[bs]] += A.length - B.length;
      let tier;
      const inner = !ri.initial || !rj.initial || word[as] === word[bs];
      if (bag(wl, t) === orig) tier = tiers.loose;
      else if (!af || !bf) tier = tiers.partial;
      else if (inner) tier = tiers.inner;
      else if (!A.length || !B.length) tier = tiers.loose;
      else tier = tiers.exact;
      visit({
        phones: t, wl, tier,
        openings: !inner && af && bf && A.length > 0 && B.length > 0,
        onsets: as >= ri.onset && bs >= rj.onset && (A.length > 0 || bf) && (B.length > 0 || af),
      });
    }
  }
}

// `strict` trades swap two words' whole openings, each word keeping its place,
// so a trade's key carries its word lengths: without them TREE POSE, whose T
// lands in the other word, still matches PETE ROSE.
// `onsets` trades only sounds that open a syllable, so PES-TERED keeps its S
// (SCEPTRED), and a vowel's empty onset only for a whole one: ACING / SAYING
// trades, while in COLD SORES / OLD SCORES a sound just moves.
export function tradesOf(sound, tiers, { strict = false, onsets = false } = {}) {
  const out = new Map();
  const keep = (key, tier) => { if (tier !== Infinity && !(out.get(key) <= tier)) out.set(key, tier); };
  for (const v of sound.vs) eachTrade(v, tiers, (t) => {
    if (onsets && !t.onsets) return;
    if (!strict) keep(spoonKey(t.phones), t.tier);
    else if (t.openings) keep(spoonKey(t.phones) + '|' + t.wl, t.tier);
  });
  return out;
}

const looseKey = (v) => (v.key ??= spoonKey(v.full));
const strictKey = (v) => (v.strictKey ??= spoonKey(v.full) + '|' + v.wl);
const sumOf = (v) => (v.sum ??= v.full.reduce((t, p) => t + p, 0));
const bagOf = (v) => (v.bag ??= spoonKey([...v.full].sort((a, b) => a - b)));
export const sameSounds = (a, b) => a.sound.vs.some((x) => b.sound.vs.some((y) =>
  x.full.length === y.full.length && sumOf(x) === sumOf(y) && bagOf(x) === bagOf(y)));

export function makeTrades(tiers, rules = {}) {
  const cache = new WeakMap(), keyOf = rules.strict ? strictKey : looseKey;
  const of = (x) => {
    let out = cache.get(x);
    if (!out) cache.set(x, (out = tradesOf(x.sound, tiers, rules)));
    return out;
  };
  const loose = (x, y) => {
    const trades = of(x);
    let best = Infinity;
    for (const v of y.sound.vs) best = Math.min(best, trades.get(keyOf(v)) ?? Infinity);
    return best;
  };
  return {
    of, loose,
    has: (x) => cache.has(x),
    hits: (x, y) => { const trades = of(x); return y.sound.vs.some((v) => trades.has(keyOf(v))); },
    pair(x, y) {
      let best = loose(x, y);
      if (best > tiers.exact && sameSounds(x, y)) best = Math.min(best, loose(y, x));
      return best;
    },
  };
}
