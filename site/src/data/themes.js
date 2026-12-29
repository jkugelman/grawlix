'use strict';

// ─── Themes ───────────────────────────────────────────────────────────────────
// Stored as { current, themes: [{ id, name, notes, query, starring, hidden, view, starred, rev }] },
// with each one's rated rows apart (ratings.js). Every change starts from what's stored,
// not from what this tab last read, so two tabs don't undo each other.

import { signal } from '../core/signals.js';
import { themeRowKey, themeRowOfKey, isThemeRow, sortRows } from '../engine/theme-rows.js';
import { lsLoad, lsSave } from './storage.js';
import { newDbKey } from './state.js';
import { RatingList, sweepRatings } from './ratings.js';

export const THEMES_KEY = 'themes';
export const themes$ = signal(0);

let _onSaveFailed = () => {};
export function configureThemes({ onSaveFailed }) { _onSaveFailed = onSaveFailed; }

// How the sidebar shows a list. `min` is the fewest thumbs up, or 'all' for the thumbs down
// too, and `tag` null is any.
const VIEW = { sort: 'length', group: '', min: 1, tag: null };

// The ratings left out of the results: each of `levels`, and everything from `below` down,
// so that hiding thumbs down covers ones lower than any given yet. Other new levels show.
const HIDE_NONE = { levels: [], below: null };
const HIDE_DOWN = { levels: [], below: -1 };

// Null is a list from the prototypes that hid what they rated down; see settleOld.
function hiddenOf({ hidden, hideDown, hide, showHidden }) {
  if (hidden !== undefined) return hidden;
  if (typeof hideDown === 'boolean') return hideDown ? HIDE_DOWN : HIDE_NONE;
  return (Array.isArray(hide) ? !hide.includes(0) : !!showHidden) ? HIDE_NONE : null;
}

const text = v => (typeof v === 'string' ? v : '');

function read() {
  let raw = null;
  try { raw = JSON.parse(lsLoad(THEMES_KEY)); } catch { /* reads as no themes */ }
  const stored = (Array.isArray(raw?.themes) ? raw.themes : []).filter(t => typeof t?.id === 'string');
  const themes = stored.map(t => {
    const rows = Array.isArray(t.rows) ? t.rows.filter(isThemeRow).map(r => ({ ...r, stars: r.stars === 0 ? -1 : r.stars ?? 1 })) : null;
    return {
      id: t.id, name: text(t.name), notes: text(t.notes), query: text(t.query),
      // The stand-in is only ever alone.
      starring: stored.length > 1 || (t.starring ?? !!(rows?.length || t.name || t.notes)),
      hidden: hiddenOf(t),
      view: { ...VIEW, ...t.view }, starred: t.starred ?? 0, rev: t.rev ?? null,
      ...(rows?.length && { rows, starred: rows.filter(r => r.stars > 0).length }),   // from before ratings.js; goes once they're moved
    };
  });
  // There's always one to work in. Its id is fixed so that every tab makes up the same one.
  if (!themes.length) themes.push(blankTheme('default'));
  return { themes, current: (themes.find(t => t.id === raw?.current) ?? themes[0]).id };
}

const blankTheme = id => ({ id, name: '', notes: '', query: '', starring: false, hidden: HIDE_NONE, view: VIEW, starred: 0, rev: null });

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
  if (_ratings?.id !== theme.id) { _ratingsRev = theme.rev; _ratings = ratingsFor(theme); settleOld(theme.id, _ratings); }
  return _ratings;
}

// Hiding is a filter now, off to begin with. A list that's hiding some keeps it on.
function settleOld(id, list) {
  if (currentTheme().hidden !== null) return;
  list.ready.then(() => updateTheme(id, { hidden: countDown(list) > 0 ? HIDE_DOWN : HIDE_NONE }), () => {});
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

const hiddenNow = () => currentTheme().hidden ?? HIDE_DOWN;
const hides = ({ levels, below }, stars) => levels.includes(stars) || (below !== null && stars <= below);
export const isHidden = stars => hides(hiddenNow(), stars);
export const hidesDown = () => hiddenNow().below === -1;

const setHidden = hidden => updateTheme(currentTheme().id, { hidden });
export const setHidesDown = on => setHidden({ levels: hiddenNow().levels.filter(n => n >= 0), below: on ? -1 : null });

export function levelCounts() {
  const { rated, bare } = openRatings();
  const counts = new Map();
  const add = n => { if (n) counts.set(n, (counts.get(n) ?? 0) + 1); };
  for (const row of rated.values()) add(row.stars);
  for (const n of bare.values()) add(n);
  return counts;
}

export const ratingLevels = () => [...new Set([1, 0, -1, ...levelCounts().keys()])].sort((a, b) => b - a);

export function showLevel(level, on) {
  const listed = ratingLevels(), was = hiddenNow();
  const hide = new Set([...listed.filter(n => hides(was, n)), ...was.levels]);
  if (on) hide.delete(level); else hide.add(level);
  let below = null;
  for (const n of listed.reverse()) { if (n >= 0 || !hide.has(n)) break; below = n; }
  setHidden({ levels: [...hide].filter(n => below === null || n > below), below });
}

export const showAllLevels = on => setHidden(on ? HIDE_NONE : { levels: ratingLevels().filter(n => n >= 0), below: -1 });

// For the worker: '-' and the rows to leave out, or '+' and the only ones to show, one key
// a line. Empty leaves none out.
export function ratingFilter() {
  return _filter ??= findRatingFilter();
}

function findRatingFilter() {
  if (!currentTheme().starring) return '';
  const hidden = hiddenNow();
  const { rated, bare } = openRatings();
  // Unrated rows aren't stored, so hiding them takes listing the others.
  const only = hides(hidden, 0);
  const keys = [];
  const add = (key, stars) => { if (stars && hides(hidden, stars) !== only) keys.push(key); };
  for (const [key, stars] of bare) add(key, stars);
  for (const [key, row] of rated) add(key, row.stars);
  return only || keys.length ? (only ? '+' : '-') + keys.join('\n') : '';
}

function countDown({ rated, bare }) {
  let n = bare.size;
  for (const row of rated.values()) if (row.stars < 0) n++;
  return n;
}
export const downCount = () => countDown(openRatings());
export const hiddenCount = () => [...levelCounts()].reduce((sum, [n, count]) => sum + (isHidden(n) ? count : 0), 0);

export function tagCounts() {
  const counts = new Map();
  for (const { tags } of openRatings().rated.values()) for (const tag of tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return counts;
}

// The open list's rows as the sidebar shows them, and how many there are in all. The bare
// ones come last, and there can be hundreds of thousands: `limit` caps what's made.
export function viewRows(limit = Infinity) {
  const { view: { sort, min, tag } } = currentTheme();
  const { rated, bare } = openRatings();
  const listed = [...rated.values()].filter(r => (min === 'all' || r.stars >= min) && (tag === null || r.tags?.includes(tag)));
  const rows = sortRows(listed, sort).sort((a, b) => (a.stars < 0) - (b.stars < 0)).slice(0, limit);
  if (min !== 'all' || tag !== null) return { rows, total: listed.length };
  for (const [key, stars] of bare) {
    if (rows.length >= limit) break;
    rows.push({ ...themeRowOfKey(key), stars });
  }
  return { rows, total: listed.length + bare.size };
}

// ── Rating ──
// Each resolves to a way back, or to null if nothing changed or it couldn't be saved.

export const rowOf = row => openRatings().rowOf(themeRowKey(row));

const sameRating = (a, b) => (a?.stars ?? 0) === (b?.stars ?? 0) && (a?.note ?? '') === (b?.note ?? '')
  && (a?.tags ?? []).join('\0') === (b?.tags ?? []).join('\0');

// Past this many it takes long enough to save to be worth waiting for; see RatingList.edit.
const HELD_FROM = 1000;

// `next` gets what's stored for a row, or null, and returns what should be.
async function editRows(rows, next) {
  const { id } = currentTheme();
  const list = openRatings();
  await list.ready;
  const before = new Map(rows.map(row => [themeRowKey(row), list.rowOf(themeRowKey(row))]));
  if (rows.every(row => { const was = before.get(themeRowKey(row)); return sameRating(was, next(was, row)); })) return null;
  const saved = list.edit(l => {
    for (const row of rows) {
      const key = themeRowKey(row), kept = next(l.rowOf(key), row);
      if (kept) l.put({ ...kept, atoms: row.atoms }); else l.remove(key);
    }
  }, { held: rows.length >= HELD_FROM });
  if (rows.length >= HELD_FROM && !await saved) return null;
  return () => {
    const theme = allThemes().find(t => t.id === id);
    const target = theme && (theme.id === currentTheme().id ? openRatings() : ratingsFor(theme));
    target?.edit(l => { for (const [key, was] of before) if (was) l.put(was); else l.remove(key); });
  };
}

// Moves ratings by one, up or down. Among several, the ones without a rating go first, and
// the rest stay put: picking out a few and then rating everything down spares the few.
export function rate(rows, by) {
  const firsts = rows.some(row => !starsOf(row));
  return editRows(rows, was => {
    const stars = was?.stars ?? 0;
    return firsts && stars ? was : { ...was, stars: stars + by };
  });
}

// Writing on a row keeps it, so one that isn't rated gets a like.
const written = was => (was ? { ...was } : { stars: 1 });
export const setNote = (row, note) => editRows([row], was => ({ ...written(was), note }));

export function tagRows(rows, name, on = true) {
  // However it's typed, a tag already in use keeps its spelling.
  const tag = [...tagCounts().keys()].find(t => t.toLowerCase() === name.toLowerCase()) ?? name;
  return editRows(rows, was => {
    const tags = (was?.tags ?? []).filter(t => t !== tag);
    if (on) return { ...written(was), tags: was?.tags?.includes(tag) ? was.tags : [...tags, tag] };
    return was && { ...was, tags };
  });
}

// ── Other lists ──

// Resolves to whether it was new there.
export async function addToTheme(id, row) {
  const list = ratingsFor(allThemes().find(t => t.id === id));
  await list.ready;
  if (list.starsOf(themeRowKey(row)) > 0) return false;
  await list.edit(l => { const was = l.rowOf(themeRowKey(row)); if (!(was?.stars > 0)) l.put({ ...was, atoms: row.atoms, stars: 1 }); });
  return true;
}

export function addToNewTheme(name, row) {
  const theme = { ...blankTheme(newDbKey()), name, starring: true };
  if (change(data => { data.themes.push(theme); })) addToTheme(theme.id, row);
}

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
