'use strict';

// ─── Themes ───────────────────────────────────────────────────────────────────
// Stored as { current, themes: [{ id, name, notes, rows }] }; see engine/theme-rows.js for
// a row. Every change starts from what's stored, not from what this tab last read, so two
// tabs can bookmark into the same theme without undoing each other.

import { signal } from '../core/signals.js';
import { themeRowKey, isThemeRow } from '../engine/theme-rows.js';
import { lsLoad, lsSave } from './storage.js';
import { newDbKey } from './state.js';

export const THEMES_KEY = 'themes';
export const themes$ = signal(0);

let _onSaveFailed = () => {};
export function configureThemes({ onSaveFailed }) { _onSaveFailed = onSaveFailed; }

const text = v => (typeof v === 'string' ? v : '');

function read() {
  let raw = null;
  try { raw = JSON.parse(lsLoad(THEMES_KEY)); } catch { /* reads as no themes */ }
  const themes = (Array.isArray(raw?.themes) ? raw.themes : [])
    .filter(t => typeof t?.id === 'string' && Array.isArray(t.rows))
    .map(t => ({
      id: t.id, name: text(t.name), notes: text(t.notes), query: text(t.query),
      rows: t.rows.filter(isThemeRow).map(r => ({ ...r, stars: r.stars ?? 1 })),
      starring: t.starring ?? !!(t.rows.length || t.name || t.notes), hide: Array.isArray(t.hide) ? t.hide : [0],
    }));
  // There's always one to work in. Its id is fixed so that every tab makes up the same one.
  if (!themes.length) themes.push(blankTheme('default'));
  return { themes, current: (themes.find(t => t.id === raw?.current) ?? themes[0]).id };
}

const blankTheme = id => ({ id, name: '', notes: '', query: '', rows: [], starring: false, hide: [0] });

// Which one is open belongs to the browser tab, like the URL. The stored `current` is the
// last one opened anywhere, for a new visit to start from.
const OPEN_KEY = 'grawlix_openTheme';
const openId = () => { try { return sessionStorage.getItem(OPEN_KEY); } catch { return null; } };
const setOpenId = id => { try { sessionStorage.setItem(OPEN_KEY, id); } catch { /* the stored one stands in */ } };

let _held = null;       // what's stored, parsed
let _stars = null;      // the current theme's stars, by row key

const held = () => _held ??= read();

export function reloadThemes() {
  _held = _stars = null;
  themes$.set(themes$.peek() + 1);
}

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

export function starsOf(row) {
  _stars ??= new Map(currentTheme().rows.map(r => [themeRowKey(r), r.stars]));
  return _stars.get(themeRowKey(row)) ?? null;
}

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
  const { rows, hide, starring } = currentTheme();
  if (!starring) return { keys: [], keep: false };
  const keep = hide.includes(UNRATED);
  return { keep, keys: rows.filter(r => hide.includes(r.stars) !== keep).map(themeRowKey) };
}

export const updateRow = (row, fields) => change(data => {
  const key = themeRowKey(row);
  const found = openIn(data).rows.find(r => themeRowKey(r) === key);
  if (found) Object.assign(found, fields);
});

// Null stars takes the rows out. With no `id` this is the open theme.
export function setStars(rows, stars, id = null) {
  const keys = new Set(rows.map(themeRowKey));
  return change(data => {
    const theme = id == null ? openIn(data) : data.themes.find(t => t.id === id);
    if (!theme) return;
    if (stars === null) { theme.rows = theme.rows.filter(r => !keys.has(themeRowKey(r))); return; }
    for (const r of theme.rows) if (keys.delete(themeRowKey(r))) r.stars = stars;
    theme.rows.push(...rows.filter(r => keys.delete(themeRowKey(r))).map(r => ({ ...r, stars })));
  });
}

// Puts rows back as they were: `before` holds the stored ones, and the rest of `rows` had none.
export function restoreRows(rows, before, id) {
  const keys = new Set(rows.map(themeRowKey));
  return change(data => {
    const theme = data.themes.find(t => t.id === id);
    if (theme) theme.rows = [...theme.rows.filter(r => !keys.has(themeRowKey(r))), ...before];
  });
}

export function storedRows(rows) {
  const keys = new Set(rows.map(themeRowKey));
  return currentTheme().rows.filter(r => keys.has(themeRowKey(r)));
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
