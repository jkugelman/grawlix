'use strict';

import { TOOLS, DEFAULT_FAVORITES } from '../engine/tools.js';
import { lsLoadArray, lsSave } from './storage.js';

const KEY = 'favoriteTools';

// Nothing is stored until the user changes a star, so everyone who never has follows
// DEFAULT_FAVORITES as it changes.
const current = () => lsLoadArray(KEY) ?? DEFAULT_FAVORITES;

export const favoriteTools = () => current().filter(slug => Object.hasOwn(TOOLS, slug));

// Slugs this page doesn't know stay stored: a lab page shares the key and its tools
// exist only there.
export function toggleFavorite(slug) {
  const slugs = current();
  lsSave(KEY, JSON.stringify(slugs.includes(slug) ? slugs.filter(s => s !== slug) : [...slugs, slug]));
}
