// Fetches the wordfreq large_en corpus (https://github.com/rspeer/wordfreq),
// Apache-2.0, for the generators that rank words by it: a Map of word to
// frequency. Attribution rides in each generated file's header and
// THIRD-PARTY-NOTICES.
import { gunzipSync } from 'node:zlib';
import { UNIGRAM_CORPUS_URL, msgpackDecode, buildCorpusFromMsgpack } from '../site/src/engine/segmenter.js';

export async function fetchWordFrequencies() {
  const res = await fetch(UNIGRAM_CORPUS_URL);
  if (!res.ok) throw new Error(`fetch ${UNIGRAM_CORPUS_URL}: ${res.status}`);
  const { map } = buildCorpusFromMsgpack(msgpackDecode(gunzipSync(Buffer.from(await res.arrayBuffer()))));
  return new Map([...map].map(([word, logFreq]) => [word, Math.exp(logFreq)]));
}
