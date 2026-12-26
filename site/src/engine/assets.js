'use strict';

import { unigrams } from './segmenter.js';
import { cmuBase, cmuSupplement } from './cmu-dict.js';
import { wordnetAsset } from './twins-wordnet.js';

export const DATA_ASSETS = [unigrams, cmuBase, cmuSupplement, wordnetAsset];

export function getDataAsset(key) {
  return DATA_ASSETS.find(a => a.key === key) || null;
}

export function anyAssetAutoUpdates() {
  return DATA_ASSETS.some(a => a.autoUpdate);
}
