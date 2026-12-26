// Node side of the Twins scorer: loads the wordlist, segmenter and
// WordNet extract for site/src/engine/twins.js, which holds the scorer itself.
import os from 'node:os';
import fs from 'node:fs';
import { configureCommonWords, configureSpellings, collectRowVocab } from '../../site/src/engine/morphology.js';
import { COMMON_WORDS, LEMMA_BASES } from '../../site/src/engine/common-words-data.js';
import { SPELLINGS } from '../../site/src/engine/spellings-data.js';
import { prep as prepWith, prepServices, makeScorer as scorerWith } from '../../site/src/engine/twins.js';
import { toNorm } from '../../site/src/engine/norm.js';
import { letterModel } from '../../site/src/engine/twins-run.js';
import { describe, query } from './query.mjs';
import { initSegmenter } from './segment.mjs';
import { parseRelations, makeRelations } from '../../site/src/engine/twins-wordnet.js';

configureCommonWords(COMMON_WORDS, LEMMA_BASES);
configureSpellings(SPELLINGS);

// loadCorpus and loadAll fill in the rest, so make scorers after loading.
export const scorerServices = {
  relationOf: makeRelations(parseRelations(fs.readFileSync(new URL('../../site/data/twins-wordnet.txt', import.meta.url), 'utf8'))),
};
// Every hit carries `diff`, its edits spelled out. `exact` scores every entry, unfiltered.
export function makeScorer(overrides = {}, { exact = false } = {}) {
  const scorer = scorerWith(overrides, scorerServices);
  const told = (h) => h && { ...h, diff: describe(h) };
  return {
    ...scorer,
    score: (...args) => told(scorer.score(...args)),
    detail: (...args) => told(scorer.detail(...args)),
    query: (q, opts) => query(scorer, q, { exact, overrides, ...opts }).map(told),
  };
}

export const LIST = `${os.homedir()}/wordlist/all-wordlists.txt`;

export function loadCorpus(minScore = 40, file = LIST) {
  const byNorm = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const [display, sc] = line.split(';');
    const score = +sc;
    if (!display) continue;
    const norm = toNorm(display);
    if (!norm) continue;
    const prev = byNorm.get(norm);
    if (!prev || score > prev.score || (score === prev.score && /\s/.test(display) && !/\s/.test(prev.display)))
      byNorm.set(norm, { norm, display, score });
  }
  const all = [...byNorm.values()];
  // Segmentation and family keys read the whole list, as the tool reads the
  // merged corpus; only the scored entries are floored.
  wordlist = { entries: [...all].sort((a, b) => (a.norm < b.norm ? -1 : 1)), norms: new Set(byNorm.keys()), vocab: collectRowVocab(all) };
  scorerServices.runBits = letterModel(wordlist.norms);
  const segmented = initSegmenter();
  svc = prepServices(wordlist);
  if (!segmented) svc.segment = null;
  const entries = all.filter((e) => e.score >= minScore).map(prep);
  return { entries, allByNorm: byNorm, byNorm: new Map(entries.map((e) => [e.norm, e])), wordlist };
}

let wordlist = null, svc = null;

export const prep = (e) => prepWith(e, svc);
export const services = () => svc;
