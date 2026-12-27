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
    .map(t => ({ id: t.id, name: text(t.name), notes: text(t.notes), rows: t.rows.filter(isThemeRow) }));
  return { themes, current: (themes.find(t => t.id === raw.current) ?? themes[0])?.id ?? null };
}

let _held = null;       // what's stored, parsed
let _savedKeys = null;  // the current theme's row keys

const held = () => _held ??= read();

export function reloadThemes() {
  _held = _savedKeys = null;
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
export const currentTheme = () => held().themes.find(t => t.id === held().current) ?? null;

export function isBookmarked(row) {
  _savedKeys ??= new Set(currentTheme()?.rows.map(themeRowKey));
  return _savedKeys.has(themeRowKey(row));
}

function untitledName(themes) {
  const taken = new Set(themes.map(t => t.name));
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'Untitled theme' : `Untitled theme ${n}`;
    if (!taken.has(name)) return name;
  }
}

function addTheme(data) {
  const theme = { id: newDbKey(), name: untitledName(data.themes), notes: '', rows: [] };
  data.themes.push(theme);
  data.current = theme.id;
  return theme;
}

export const createTheme = () => change(addTheme);

export const selectTheme = id => change(data => { data.current = id; });

export const updateTheme = (id, fields) => change(data => {
  const theme = data.themes.find(t => t.id === id);
  if (theme) Object.assign(theme, fields);
});

// Puts rows in a theme, or takes them out. With no `id` they go in the current theme, and
// the first bookmark ever starts one.
export function setBookmarked(rows, on, id = null) {
  const keys = new Set(rows.map(themeRowKey));
  return change(data => {
    const theme = data.themes.find(t => t.id === (id ?? data.current)) ?? (on && id == null ? addTheme(data) : null);
    if (!theme) return;
    theme.rows = theme.rows.filter(r => !keys.has(themeRowKey(r)) || (on && keys.delete(themeRowKey(r))));
    if (on) theme.rows.push(...rows.filter(r => keys.delete(themeRowKey(r))));
  });
}

export function deleteTheme(id) {
  const at = allThemes().findIndex(t => t.id === id);
  const theme = allThemes()[at];
  if (!change(data => { data.themes = data.themes.filter(t => t.id !== id); })) return null;
  return () => change(data => {
    if (data.themes.some(t => t.id === id)) return;
    data.themes.splice(at, 0, theme);
    data.current = id;
  });
}
