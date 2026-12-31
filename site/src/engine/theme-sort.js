'use strict';

// ─── Sorting by the open theme ────────────────────────────────────────────────

import { chainThemeRow, tupleThemeRow, entryRowKey, themeRowKey } from './theme-rows.js';
import { displayOf } from './norm.js';

const NONE = { rating: 0, tag: '', clue: '' };
let kept = new Map();
let found = new WeakMap();

export function configureThemeSort({ data }) {
  kept = new Map();
  found = new WeakMap();
  for (const [rating, keys] of data?.bare ?? []) {
    const it = { ...NONE, rating };
    for (const key of keys.split('\n')) kept.set(key, it);
  }
  for (const [key, rating, tag, clue] of data?.rated ?? []) kept.set(key, { rating, tag, clue });
}

function lookUp(cell, keyOf) {
  let it = found.get(cell);
  if (!it) found.set(cell, it = kept.get(keyOf()) ?? NONE);
  return it;
}

export const keptForEntry = e => lookUp(e, () => entryRowKey(displayOf(e)));
export const keptForChain = r => (r.atoms ? lookUp(r.atoms, () => themeRowKey(chainThemeRow(r))) : keptForEntry(r));
export const keptForTuple = g => lookUp(g.chains, () => themeRowKey(tupleThemeRow(g)));

export function keptForRecord(join, ord, entriesOf) {
  let its = found.get(join);
  if (!its) found.set(join, its = []);
  return its[ord] ??= kept.get(entriesOf(ord).map(e => entryRowKey(displayOf(e))).join('\0\0')) ?? NONE;
}

// ─── Axes ─────────────────────────────────────────────────────────────────────

// A `no-` axis goes ahead of its column's own, to put the blanks last in either direction.
const PROJECTIONS = {
  rating:    it => it.rating,
  tag:       it => it.tag,
  clue:      it => it.clue,
  'no-tag':  it => (it.tag ? 0 : 1),
  'no-clue': it => (it.clue ? 0 : 1),
};
const LABELS = { rating: 'Rating', tag: 'Tag', clue: 'Clue' };

export const isThemeAxis = key => Object.hasOwn(PROJECTIONS, key);
export const isThemeColumn = key => Object.hasOwn(LABELS, key);

export const themeAxes = keptFor => Object.fromEntries(Object.entries(PROJECTIONS).map(([key, project]) =>
  [key, { label: LABELS[key], primary: (...row) => project(keptFor(...row)), tiebreakers: [] }]));

export function withThemeTies(sortList, usual) {
  if (!sortList.some(s => isThemeAxis(s.key))) return sortList;
  const list = sortList.flatMap(s => (isThemeAxis(`no-${s.key}`) ? [{ key: `no-${s.key}`, dir: 'asc' }, s] : [s]));
  return sortList.every(s => isThemeAxis(s.key)) ? [...list, usual] : list;
}

// A link leaves these out: whoever opens it hasn't got the ratings.
export const withoutThemeSort = query => query.split('&').flatMap(part => {
  if (!part.startsWith('sort=')) return [part];
  const levels = part.slice(5).split(',').filter(level => !isThemeAxis(level.split(':')[0]));
  return levels.length ? [`sort=${levels.join(',')}`] : [];
}).join('&');
