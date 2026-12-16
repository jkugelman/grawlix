'use strict';

import { TOOLS, FEATURED_TOOLS } from '../engine/tools.js';
import { lsLoadArray, lsSave } from './storage.js';

const KEY = 'favoriteTools';

// Nothing is stored until the user changes a star, so everyone who never has follows
// FEATURED_TOOLS as it changes.
const current = () => lsLoadArray(KEY) ?? FEATURED_TOOLS;

export const favoriteTools = () => current().filter(slug => TOOLS[slug]);

// Slugs this page doesn't know stay stored: a lab page shares the key and its tools
// exist only there.
export function toggleFavorite(slug) {
  const slugs = current();
  lsSave(KEY, JSON.stringify(slugs.includes(slug) ? slugs.filter(s => s !== slug) : [...slugs, slug]));
}
