'use strict';

// ─── Themes ───────────────────────────────────────────────────────────────────
// Stored as { current, themes: [{ id, name, notes, query, starring, hide, starred, rev }] },
// with each one's rated rows apart (ratings.js). Every change starts from what's stored,
// not from what this tab last read, so two tabs don't undo each other.

import { signal } from '../core/signals.js';
import { themeRowKey, themeRowOfKey, isThemeRow, longestFirst } from '../engine/theme-rows.js';
import { lsLoad, lsSave } from './storage.js';
import { newDbKey } from './state.js';
import { RatingList, sweepRatings } from './ratings.js';

export const THEMES_KEY = 'themes';
export const themes$ = signal(0);

let _onSaveFailed = () => {};
export function configureThemes({ onSaveFailed }) { _onSaveFailed = onSaveFailed; }

const text = v => (typeof v === 'string' ? v : '');

function read() {
  let raw = null;
  try { raw = JSON.parse(lsLoad(THEMES_KEY)); } catch { /* reads as no themes */ }
  const stored = (Array.isArray(raw?.themes) ? raw.themes : []).filter(t => typeof t?.id === 'string');
  const themes = stored.map(t => {
    const rows = Array.isArray(t.rows) ? t.rows.filter(isThemeRow).map(r => ({ ...r, stars: r.stars ?? 1 })) : null;
    return {
      id: t.id, name: text(t.name), notes: text(t.notes), query: text(t.query),
      // The stand-in is only ever alone.
      starring: stored.length > 1 || (t.starring ?? !!(rows?.length || t.name || t.notes)),
      hide: Array.isArray(t.hide) ? t.hide : [0], starred: t.starred ?? 0, rev: t.rev ?? null,
      ...(rows?.length && { rows, starred: rows.filter(r => r.stars > 0).length }),   // from before ratings.js; goes once they're moved
    };
  });
  // There's always one to work in. Its id is fixed so that every tab makes up the same one.
  if (!themes.length) themes.push(blankTheme('default'));
  return { themes, current: (themes.find(t => t.id === raw?.current) ?? themes[0]).id };
}

const blankTheme = id => ({ id, name: '', notes: '', query: '', starring: false, hide: [0], starred: 0, rev: null });

// Which one is open belongs to the browser tab, like the URL. The stored `current` is the
// last one opened anywhere, for a new visit to start from.
const OPEN_KEY = 'grawlix_openTheme';
const openId = () => { try { return sessionStorage.getItem(OPEN_KEY); } catch { return null; } };
const setOpenId = id => { try { sessionStorage.setItem(OPEN_KEY, id); } catch { /* the stored one stands in */ } };

let _held = null;       // what's stored, parsed
let _ratings = null;    // the open one's
let _ratingsRev = null; // the last version of them this tab has heard of
let _filter = null;

const held = () => _held ??= read();

export function reloadThemes() {
  _held = null;
  const { id, rev } = currentTheme();
  if (_ratings?.id === id && _ratingsRev !== rev) { _ratingsRev = rev; _ratings.reload().catch(() => {}); }
  changed();
}

function changed() {
  _filter = null;
  themes$.set(themes$.peek() + 1);
}

function openRatings() {
  const theme = currentTheme();
  if (_ratings?.id !== theme.id) { _ratingsRev = theme.rev; _ratings = ratingsFor(theme); }
  return _ratings;
}

function ratingsFor({ id, rows }) {
  return new RatingList(id, {
    legacyRows: rows,
    onChange: () => { if (_ratings?.id === id) changed(); },
    onSaved: (list, rev) => {
      if (_ratings === list) _ratingsRev = rev;
      change(data => {
        const theme = data.themes.find(t => t.id === id);
        if (!theme) return;
        delete theme.rows;
        Object.assign(theme, { rev, starred: starredIn(list) });
      });
    },
    onFailed: () => _onSaveFailed(),
  });
}

const starredIn = list => [...list.rated.values()].filter(r => r.stars > 0).length;

// Closed lists' leftovers; see sweepRatings.
export const tidyRatings = () => sweepRatings(() => read().themes.map(t => t.id));

function change(edit) {
  const data = read();
  edit(data);
  const saved = lsSave(THEMES_KEY, JSON.stringify(data));
  if (!saved) _onSaveFailed();
  reloadThemes();
  return saved;
}

export const allThemes = () => held().themes;
const openIn = data => data.themes.find(t => t.id === openId()) ?? data.themes.find(t => t.id === data.current) ?? data.themes[0];
export const currentTheme = () => openIn(held());

export const starsOf = row => openRatings().starsOf(themeRowKey(row));

// The tools change on every keystroke, and nothing about the rows does, so this has a
// signal of its own.
export const themeQuery$ = signal(0);
export function saveThemeQuery(query) {
  if (currentTheme().query === query) return;
  const data = read();
  openIn(data).query = query;
  lsSave(THEMES_KEY, JSON.stringify(data));
  _held = data;
  themeQuery$.set(themeQuery$.peek() + 1);
}

// Until a list is started there's a stand-in for it, which keeps the tools in use but shows
// no sign of stars. Starting one takes its place.
export const startedThemes = () => allThemes().filter(t => t.starring);
export const createTheme = (query = '', name = '') => change(data => {
  const theme = { ...blankTheme(newDbKey()), query, name, starring: true };
  data.themes = [...data.themes.filter(t => t.starring), theme];
  data.current = theme.id;
  setOpenId(theme.id);
});

export const selectTheme = id => { setOpenId(id); return change(data => { data.current = id; }); };

// Settles which one a page load opens. A reload stays where it was, and a bare address
// reopens the last one. A link brings its own tools, so it opens as a new one.
export function openThemeFor(query) {
  const theme = currentTheme();
  const same = new URLSearchParams(query).toString() === new URLSearchParams(theme.query).toString();
  if (!theme.starring) saveThemeQuery(query);
  else if (query && !same) createTheme(query);
  else setOpenId(theme.id);
  return currentTheme();
}

export const updateTheme = (id, fields) => change(data => {
  const theme = data.themes.find(t => t.id === id);
  if (theme) Object.assign(theme, fields);
});

export const UNRATED = 'unrated';
export const isShown = stars => !currentTheme().hide.includes(stars ?? UNRATED);

// What the worker needs to know to leave out the hidden ratings.
export function ratingFilter() {
  return _filter ??= findRatingFilter();
}

function findRatingFilter() {
  const { hide, starring } = currentTheme();
  if (!starring) return { keys: '', keep: false };
  const { rated, zeros } = openRatings();
  const keep = hide.includes(UNRATED);
  const listed = stars => hide.includes(stars) !== keep;
  const keys = [];
  for (const [key, row] of rated) if (listed(row.stars)) keys.push(key);
  if (listed(0)) for (const key of zeros) keys.push(key);
  return { keep, keys: keys.join('\n') };
}

// How many of the open one's rows have each number of stars.
export function ratingCounts() {
  const { rated, zeros } = openRatings();
  const counts = new Map([[0, zeros.size]]);
  for (const { stars } of rated.values()) counts.set(stars, (counts.get(stars) ?? 0) + 1);
  return counts;
}

// The open one's rows, less the hidden ratings. The bare 0s come last, and there can be
// hundreds of thousands of them: `limit` caps how many rows to make.
export function shownRows(limit = Infinity) {
  const { hide } = currentTheme();
  const { rated, zeros } = openRatings();
  const rows = longestFirst([...rated.values()].filter(r => !hide.includes(r.stars))).slice(0, limit);
  if (!hide.includes(0)) {
    for (const key of zeros) {
      if (rows.length >= limit) break;
      rows.push({ ...themeRowOfKey(key), stars: 0 });
    }
  }
  return rows;
}

export const setNote = (row, note) => openRatings().edit(list => {
  const stars = list.starsOf(themeRowKey(row));
  if (stars !== null) list.put(row, stars, note);
});

// Both raters return a way back, or null if nothing had to change.

// Null stars takes the rows out.
export function setStars(rows, stars) {
  const { id } = currentTheme();
  const list = openRatings();
  const before = rows.map(row => [themeRowKey(row), list.rowOf(themeRowKey(row))]);
  if (before.every(([, was]) => (was?.stars ?? null) === stars)) return null;
  list.edit(l => {
    for (const row of rows) {
      const key = themeRowKey(row);
      if (stars === null) l.remove(key);
      else l.put(row, stars, l.rowOf(key)?.note);
    }
  });
  return () => putBack(id, l => {
    for (const [key, was] of before) { l.remove(key); if (was) l.put(was, was.stars); }
  });
}

// Resolves once it's saved: to { count, undo }, or to null if it couldn't be.
export async function hideUnratedKeys(keys) {
  const { id } = currentTheme();
  const list = openRatings();
  await list.ready;
  const added = keys.filter(key => list.starsOf(key) === null);
  if (!added.length) return { count: 0 };
  const saved = await list.edit(l => { for (const key of added) if (l.starsOf(key) === null) l.zeros.add(key); }, { held: true });
  return saved ? { count: added.length, undo: () => putBack(id, l => { for (const key of added) l.zeros.delete(key); }) } : null;
}

const putBack = (id, edit) => {
  const theme = allThemes().find(t => t.id === id);
  if (theme) (theme.id === currentTheme().id ? openRatings() : ratingsFor(theme)).edit(edit);
};

export function deleteTheme(id) {
  const at = allThemes().findIndex(t => t.id === id);
  const theme = allThemes()[at];
  const wasOpen = currentTheme().id === id;
  const next = allThemes()[at + 1] ?? allThemes()[at - 1];
  if (wasOpen && next) setOpenId(next.id);
  if (!change(data => {
    data.themes = data.themes.filter(t => t.id !== id);
    if (data.current === id) data.current = next?.id ?? null;
  })) return null;
  return () => change(data => {
    data.themes = data.themes.filter(t => t.starring);
    data.themes.splice(at, 0, theme);
  });
}
