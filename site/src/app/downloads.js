'use strict';

// ─── Downloads ─────────────────────────────────────────────────────────────────

import { MERGED_ID } from '../core/constants.js';
import { esc, pluralize } from '../core/util.js';
import { parseWordlist } from '../engine/norm.js';
import { Storage } from '../data/storage.js';
import { serializeEntries } from '../engine/serialize.js';
import { getOutputFormat } from '../data/serialize.js';
import { applyRescoring } from '../engine/rescore.js';
import { mergedEntryCount, sourceTotal } from '../data/merge.js';
import { rescoredFilename, sanitizeFilenameStem } from '../data/disk-sync.js';
import { showToast } from '../ui/toasts.js';
import { fetchWorkerSerialize } from '../ui/pipeline-worker.js';

// The merged download has no main-side fallback, so never save empty: a retry reply
// (merge mid-rebuild) waits and re-asks a bounded number of times; a null reply (dead
// worker) gives up at once. Returns text, or null for the caller to toast on.
const MERGED_DOWNLOAD_RETRIES = 6;
const MERGED_DOWNLOAD_RETRY_MS = 300;
async function fetchMergedSerialize() {
  for (let attempt = 0; attempt < MERGED_DOWNLOAD_RETRIES; attempt++) {
    const res = await fetchWorkerSerialize(MERGED_ID, getOutputFormat());
    if (res == null) return null;
    if (res.text != null) return res.text;
    await new Promise(r => setTimeout(r, MERGED_DOWNLOAD_RETRY_MS));
  }
  return null;
}

export async function downloadMergedWordlistFromPanel() {
  const text = await fetchMergedSerialize();
  if (text == null) { showToast('The merged list is still preparing. Try again in a moment.'); return; }
  triggerDownload(text, rescoredFilename(MERGED_ID));
  showToast(`Downloaded ${pluralize(mergedEntryCount(), 'entry', 'entries')}`);
}

export function triggerDownload(text, filename) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function readForDownload(wordlist) {
  return Storage.readWordlist(wordlist).catch(err => { console.error('reading a wordlist failed', err); return null; });
}

export async function downloadSourceWordlist(wordlist) {
  if (!wordlist || !sourceTotal(wordlist)) return;
  // On a miss (retry, or a dead worker) this re-reads the stored text, else it downloads empty.
  let text = (await fetchWorkerSerialize(wordlist.dbKey, getOutputFormat()))?.text;
  if (text == null) {
    const stored = await readForDownload(wordlist);
    if (stored == null) { showToast(`Couldn’t read ${esc(wordlist.name)}. Try again.`); return; }
    text = serializeEntries(applyRescoring(parseWordlist(stored), wordlist.rescoreRules || []), getOutputFormat());
  }
  triggerDownload(text, rescoredFilename(wordlist));
  showToast(`Downloaded ${pluralize(sourceTotal(wordlist), 'entry', 'entries')}`);
}

export async function downloadOriginalWordlist(wordlist) {
  if (!wordlist || !sourceTotal(wordlist)) return;
  // Serve the imported file verbatim from IndexedDB — reconstructing from parsed
  // wlEntries would lose the comment formatting, line endings, and ordering the
  // user's file had, none of which round-trip through serializeEntries.
  const text = await readForDownload(wordlist);
  if (!text) { showToast('Original file not available'); return; }
  triggerDownload(text, `${sanitizeFilenameStem(wordlist.name)}.txt`);
  showToast(`Downloaded ${pluralize(sourceTotal(wordlist), 'entry', 'entries')}`);
}
