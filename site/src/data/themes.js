'use strict';

// ─── Themes ───────────────────────────────────────────────────────────────────
// Stored as { current, last, themes: [{ id, name, notes, query, hidden, hiddenTags, starred, rev }] },
// where `current` is '' for plain Grawlix, `last` is the one to open again, and `starred` is how
// many results are rated up.
// Each one's rated rows are apart (ratings.js). Every change starts from what's stored, not
// from what this tab last read, so two tabs don't undo each other.

import { LS_PREFIX } from '../core/constants.js';
import { signal } from '../core/signals.js';
import { themeRowKey, isThemeRow, ratingCells } from '../engine/theme-rows.js';
import { withoutThemeSort } from '../engine/theme-sort.js';
import { lsLoad, lsSave } from './storage.js';
import { newDbKey } from './state.js';
import { ThemeRatings, sweepRatings } from './ratings.js';

export const THEMES_KEY = 'themes';
export const themes$ = signal(0);

let _onSaveFailed = () => {};
export function configureThemes({ onSaveFailed }) { _onSaveFailed = onSaveFailed; }

// The ratings left out of the results: each of `levels`, and everything from `below` down,
// so that hiding thumbs down covers ones lower than any given yet. Other new levels show.
const HIDE_DOWN = { levels: [], below: -1 };

// Null until it's changed. Hiding nothing only counts as a change if it's marked `chosen`:
// themes used to start out that way.
const hiddenOf = ({ hidden }) => (hidden?.chosen || hidden?.levels.length || (hidden?.below ?? null) !== null ? hidden : null);

const text = v => (typeof v === 'string' ? v : '');

function read() {
  let raw = null;
  try { raw = JSON.parse(lsLoad(THEMES_KEY)); } catch { /* reads as no themes */ }
  const stored = (Array.isArray(raw?.themes) ? raw.themes : []).filter(t => typeof t?.id === 'string');
  // The prototypes stored a stand-in for plain Grawlix, always alone, which isn't kept.
  const themes = stored.filter(t => stored.length > 1 || (t.starring ?? !!(t.rows?.length || t.name || t.notes))).map(t => {
    const rows = Array.isArray(t.rows) ? t.rows.filter(isThemeRow).map(r => ({ ...r, stars: r.stars === 0 ? -1 : r.stars ?? 1 })) : null;
    return {
      id: t.id, name: text(t.name), notes: text(t.notes), query: text(t.query),
      hidden: hiddenOf(t), hiddenTags: Array.isArray(t.hiddenTags) ? t.hiddenTags.filter(tag => typeof tag === 'string') : [],
      starred: t.starred ?? 0, rev: t.rev ?? null,
      ...(rows?.length && { rows, starred: rows.filter(r => r.stars > 0).length }),   // from before ratings.js; goes once they're moved
    };
  });
  for (const t of themes) t.name = t.name.trim() || nextThemeName(themes);
  const idOf = id => (themes.some(t => t.id === id) ? id : '');
  return { themes, current: idOf(raw?.current), last: idOf(raw?.last ?? raw?.current) };
}

export const nextThemeName = (themes = allThemes()) =>
  `Theme ${1 + Math.max(0, ...themes.map(t => Number(/^theme (\d{1,9})$/i.exec(t.name.trim())?.[1] ?? 0)))}`;

const blankTheme = id => ({ id, name: '', notes: '', query: '', hidden: null, hiddenTags: [], starred: 0, rev: null });

// Which one is open belongs to the browser tab, like the URL, and so do the tools up in plain
// Grawlix. The stored `current` is for a new visit to start from.
const OPEN_KEY = `${LS_PREFIX}openTheme`, PLAIN_KEY = `${LS_PREFIX}plainQuery`;
const tabLoad = key => { try { return sessionStorage.getItem(key); } catch { return null; } };
const tabSave = (key, value) => { try { sessionStorage.setItem(key, value); } catch { /* the stored one stands in */ } };
const setOpenId = id => tabSave(OPEN_KEY, id);
let _plain = null;
const plain = () => _plain ??= { ...blankTheme(''), query: tabLoad(PLAIN_KEY) ?? '' };

let _held = null;       // what's stored, parsed
let _ratings = null;    // the open one's
let _ratingsRev = null; // the last version of them this tab has heard of
let _filter = null;
let _sortData = null;

const held = () => _held ??= read();

export function reloadThemes() {
  _held = null;
  const { id, rev } = currentTheme();
  if (_ratings?.id === id && _ratingsRev !== rev) { _ratingsRev = rev; _ratings.reload().catch(() => {}); }
  changed();
}

function changed() {
  _filter = _sortData = null;
  themes$.set(themes$.peek() + 1);
}

function openRatings() {
  const theme = currentTheme();
  if (_ratings?.id !== theme.id) { _ratingsRev = theme.rev; _ratings = ratingsFor(theme); }
  return _ratings;
}

function ratingsFor({ id, rows }) {
  return new ThemeRatings(id, {
    legacyRows: rows,
    onChange: () => { if (_ratings?.id === id) changed(); },
    onSaved: (ratings, rev) => {
      if (_ratings === ratings) _ratingsRev = rev;
      change(data => {
        const theme = data.themes.find(t => t.id === id);
        if (!theme) return;
        delete theme.rows;
        Object.assign(theme, { rev, starred: upCount(ratings) });
      });
    },
    onFailed: () => _onSaveFailed(),
  });
}

const upCount = ratings => [...ratings.rated.values()].filter(r => r.stars > 0).length;

// What deleted themes left behind; see sweepRatings.
export const tidyRatings = () => sweepRatings(() => read().themes.map(t => t.id));

function change(edit) {
  const data = read();
  edit(data);
  const saved = lsSave(THEMES_KEY, JSON.stringify(data));
  if (!saved) _onSaveFailed();
  reloadThemes();
  return saved;
}

const INTRO_KEY = 'themesIntro';
export const themesIntroDue = () => lsLoad(INTRO_KEY) === 'due';
export const endThemesIntro = () => { if (lsLoad(INTRO_KEY) !== 'done') lsSave(INTRO_KEY, 'done'); };
export function scheduleThemesIntro(isReturning) {
  if (lsLoad(INTRO_KEY) === null) lsSave(INTRO_KEY, isReturning ? 'due' : 'done');
}

export const allThemes = () => held().themes;
export const currentTheme = () => held().themes.find(t => t.id === (tabLoad(OPEN_KEY) ?? held().current)) ?? plain();
export const themeOpen = () => !!currentTheme().id;
export const lastTheme = () => allThemes().find(t => t.id === held().last) ?? allThemes()[0];

export const ratingsReady = () => openRatings().ready.catch(() => {});
export const ratingOf = row => openRatings().ratingOf(themeRowKey(row));

// The tools change on every keystroke, and nothing about the rows does, so this has a
// signal of its own.
export const themeQuery$ = signal(0);
export function saveThemeQuery(query) {
  const { id, query: was } = currentTheme();
  if (was === query) return;
  if (id) {
    const data = read(), theme = data.themes.find(t => t.id === id);
    if (theme) theme.query = query;
    lsSave(THEMES_KEY, JSON.stringify(data));
    _held = data;
  } else {
    _plain = { ...plain(), query };
    tabSave(PLAIN_KEY, query);
  }
  themeQuery$.set(themeQuery$.peek() + 1);
}

export const createTheme = (query = '', name = '') => {
  const theme = { ...blankTheme(newDbKey()), query, name: name || nextThemeName() };
  setOpenId(theme.id);
  return change(data => {
    data.themes.push(theme);
    data.current = data.last = theme.id;
  });
};

// '' is plain Grawlix.
export const selectTheme = id => {
  setOpenId(id);
  return change(data => { data.current = id; if (id) data.last = id; });
};

// Settles which one a page load opens. A reload stays where it was, and a bare address
// goes back to the last one open. A link brings its own tools, so it opens in plain Grawlix.
export function openThemeFor(query) {
  const theme = currentTheme();
  const same = new URLSearchParams(query).toString() === new URLSearchParams(withoutThemeSort(theme.query)).toString();
  setOpenId(theme.id && query && !same ? '' : theme.id);
  if (!themeOpen()) saveThemeQuery(query);
  return currentTheme();
}

export const updateTheme = (id, fields) => change(data => {
  const theme = data.themes.find(t => t.id === id);
  if (theme) Object.assign(theme, fields);
});

const hiddenNow = () => currentTheme().hidden ?? HIDE_DOWN;
const hides = ({ levels, below }, rating) => levels.includes(rating) || (below !== null && rating <= below);
export const isHidden = rating => hides(hiddenNow(), rating);

const setHidden = hidden => updateTheme(currentTheme().id, { hidden: { ...hidden, chosen: true } });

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

// For the worker: '-' and the rows to leave out, or '+' and the only ones to show, one key
// a line. Empty leaves none out.
export function ratingFilter() {
  return _filter ??= findRatingFilter();
}

function findRatingFilter() {
  if (!themeOpen()) return '';
  const { rated, bare } = openRatings();
  const hidden = hiddenNow(), hiddenTags = new Set(tagChoices().filter(c => !c.shown).map(c => c.tag));
  const hidesRow = (rating, tags = []) => hides(hidden, rating) || (tags.length ? tags.every(t => hiddenTags.has(t)) : hiddenTags.has(UNTAGGED));
  // Rows with no rating or tags aren't stored, so hiding them takes listing the others.
  const only = hidesRow(0);
  const keys = [];
  const add = (key, rating, tags) => { if (hidesRow(rating, tags) !== only) keys.push(key); };
  for (const [key, rating] of bare) add(key, rating);
  for (const [key, row] of rated) add(key, row.stars, row.tags);
  return only || keys.length ? (only ? '+' : '-') + keys.join('\n') : '';
}

export function sortData() {
  return _sortData ??= findSortData();
}

function findSortData() {
  const { rated, bare } = openRatings();
  const keys = new Map();
  for (const [key, rating] of bare) { if (!keys.has(rating)) keys.set(rating, []); keys.get(rating).push(key); }
  return {
    bare: Array.from(keys, ([rating, of]) => [rating, of.join('\n')]),
    rated: Array.from(rated, ([key, row]) => { const [, tags, clue] = ratingCells(row); return [key, row.stars, tags, clue]; }),
  };
}

export function tagCounts() {
  const counts = new Map();
  for (const { tags } of openRatings().rated.values()) for (const tag of tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return counts;
}

export function contentCounts() {
  const count = { rated: 0, tagged: 0, clued: 0 };
  for (const n of levelCounts().values()) count.rated += n;
  for (const { tags, clue } of openRatings().rated.values()) {
    if (tags?.length) count.tagged++;
    if (clue) count.clued++;
  }
  return count;
}

export const UNTAGGED = '';
export function tagChoices() {
  const counts = tagCounts(), { hiddenTags } = currentTheme();
  if (!counts.size) return [];
  const tags = [...counts.keys()].sort((a, b) => a.localeCompare(b));
  return [...tags, UNTAGGED].map(tag => ({ tag, count: counts.get(tag) ?? 0, shown: !hiddenTags.includes(tag) }));
}

export function showTags(tags, on) {
  const hide = new Set(tagChoices().filter(c => !c.shown).map(c => c.tag));
  for (const tag of tags) if (on) hide.delete(tag); else hide.add(tag);
  updateTheme(currentTheme().id, { hiddenTags: [...hide] });
}

// ── Rating ──
// Each resolves to a way back, or to null if nothing changed or it couldn't be saved.

export const rowOf = row => openRatings().rowOf(themeRowKey(row));

const sameRating = (a, b) => (a?.stars ?? 0) === (b?.stars ?? 0) && (a?.clue ?? '') === (b?.clue ?? '')
  && (a?.tags ?? []).join('\0') === (b?.tags ?? []).join('\0');

// Past this many it takes long enough to save to be worth waiting for; see ThemeRatings.edit.
const HELD_FROM = 1000;

// `next` gets what's stored for a row, or null, and returns what should be.
async function editRows(rows, next) {
  const { id } = currentTheme();
  const ratings = openRatings();
  await ratings.ready;
  const before = new Map(rows.map(row => [themeRowKey(row), ratings.rowOf(themeRowKey(row))]));
  if (rows.every(row => { const was = before.get(themeRowKey(row)); return sameRating(was, next(was, row)); })) return null;
  const saved = ratings.edit(r => {
    for (const row of rows) {
      const key = themeRowKey(row), kept = next(r.rowOf(key), row);
      if (kept) r.put({ ...kept, atoms: row.atoms }); else r.remove(key);
    }
  }, { held: rows.length >= HELD_FROM });
  if (rows.length >= HELD_FROM && !await saved) return null;
  return () => {
    const theme = allThemes().find(t => t.id === id);
    const target = theme && (theme.id === currentTheme().id ? openRatings() : ratingsFor(theme));
    target?.edit(r => { for (const [key, was] of before) if (was) r.put(was); else r.remove(key); });
  };
}

export const rate = (rows, next) => editRows(rows, was => ({ ...was, stars: next(was?.stars ?? 0) }));

export const setClue = (row, clue) => editRows([row], was => ({ stars: 0, ...was, clue }));

export function tagRows(rows, name, on = true) {
  // However it's typed, a tag already in use keeps its spelling.
  const tag = [...tagCounts().keys()].find(t => t.toLowerCase() === name.toLowerCase()) ?? name;
  return editRows(rows, was => {
    const tags = (was?.tags ?? []).filter(t => t !== tag);
    if (on) return { stars: 0, ...was, tags: was?.tags?.includes(tag) ? was.tags : [...tags, tag] };
    return was && { ...was, tags };
  });
}

export function deleteTheme(id) {
  const at = allThemes().findIndex(t => t.id === id);
  const theme = allThemes()[at];
  if (currentTheme().id === id) setOpenId('');
  if (!change(data => {
    data.themes = data.themes.filter(t => t.id !== id);
    if (data.current === id) data.current = '';
    if (data.last === id) data.last = '';
  })) return null;
  return () => change(data => {
    data.themes.splice(at, 0, theme);
  });
}
