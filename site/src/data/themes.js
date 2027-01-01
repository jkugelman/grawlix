'use strict';

// ─── Themes ───────────────────────────────────────────────────────────────────
// Stored as { current, last, themes: [{ id, name, notes, hidden, columns, hiddenCells, sort, starred, rev }] },
// where `current` is '' for plain Grawlix, `last` is the one to open again, and `starred` is how
// many results are rated up. `columns` is [{ id, name }], or null until they're changed. `sort`
// is the order of its collection. Some have a `query`, from when themes kept their own tools.
// Each one's rated rows are apart (ratings.js). Every change starts from what's stored, not
// from what this tab last read, so two tabs don't undo each other.

import { LS_PREFIX, MERGED_ID } from '../core/constants.js';
import { signal } from '../core/signals.js';
import { themeRowKey, isThemeRow, isOneEntry, cellsOf, TAG_COLUMN, CLUE_COLUMN } from '../engine/theme-rows.js';
import { lsLoad, lsSave } from './storage.js';
import { newDbKey, state } from './state.js';
import { ThemeRatings, sweepRatings } from './ratings.js';

export const THEMES_KEY = 'themes';
export const themes$ = signal(0);

let _onSaveFailed = () => {}, _onCollecting = () => {};
export function configureThemes({ onSaveFailed, onCollecting }) { _onSaveFailed = onSaveFailed; _onCollecting = onCollecting; }

// The ratings left out of the results. New levels show.
const HIDE_DOWN = { levels: [-1] };

// Null until it's changed. Hiding nothing only counts as a change if it's marked `chosen`:
// themes used to start out that way. `below` is from when there were several thumbs down.
function hiddenOf({ hidden }) {
  if (!hidden) return null;
  const { levels = [], below = null, chosen } = hidden;
  if (!chosen && !levels.length && below === null) return null;
  return { levels: [...new Set([...levels.filter(n => n >= -1), ...(below === -1 ? [-1] : [])])], chosen: true };
}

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
      columns: Array.isArray(t.columns) ? t.columns.filter(c => typeof c?.id === 'string').map(({ id, name }) => ({ id, name: text(name) })) : null,
      sort: Array.isArray(t.sort) ? t.sort.filter(s => typeof s?.key === 'string') : null,
      hiddenCells: t.hiddenCells && typeof t.hiddenCells === 'object' ? t.hiddenCells : {},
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

const blankTheme = id => ({ id, name: '', notes: '', hidden: null, hiddenTags: [], columns: null, sort: null, hiddenCells: {}, starred: 0, rev: null });

// Which one is open belongs to the browser tab, like the URL, and so does whether its
// collection is up. The stored `current` is for a new visit to start from.
const OPEN_KEY = `${LS_PREFIX}openTheme`, VIEW_KEY = `${LS_PREFIX}themeView`, QUERY_KEY = `${LS_PREFIX}tabQuery`;
const tabLoad = key => { try { return sessionStorage.getItem(key); } catch { return null; } };
const tabSave = (key, value) => { try { sessionStorage.setItem(key, value); } catch { /* the stored one stands in */ } };
const setOpenId = id => tabSave(OPEN_KEY, id);
const PLAIN = blankTheme('');

let _held = null;       // what's stored, parsed
let _ratings = null;    // the open one's
let _ratingsRev = null; // the last version of them this tab has heard of
let _filter = null;
let _sortData = null;
let _cellCounts = null;
let _collected = null;

const held = () => _held ??= read();

export function reloadThemes() {
  _held = null;
  const { id, rev } = currentTheme();
  if (_ratings?.id === id && _ratingsRev !== rev) { _ratingsRev = rev; _ratings.reload().catch(() => {}); }
  changed();
}

function changed() {
  _filter = _sortData = _cellCounts = _collected = null;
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
export const currentTheme = () => held().themes.find(t => t.id === (tabLoad(OPEN_KEY) ?? held().current)) ?? PLAIN;
export const themeOpen = () => !!currentTheme().id;
export const lastTheme = () => allThemes().find(t => t.id === held().last) ?? allThemes()[0];

export const ratingsReady = () => openRatings().ready.catch(() => {});
export const ratingOf = row => openRatings().ratingOf(themeRowKey(row));

// ── The collection ──
// Everything with a rating or something in a column, whatever the tools are up to. The
// table shows either that or the tools' results.

export const collecting = () => themeOpen() && tabLoad(VIEW_KEY) === 'collected';
export function setCollecting(on) { tabSave(VIEW_KEY, on ? 'collected' : 'results'); changed(); }

// `left` are the results made of several entries, which the table can't show among single
// ones. `passing` is how many get through the bar's own filters.
export function collectedCounts() {
  if (!_collected) {
    const kept = [...openRatings().rated.values()].filter(row => row.stars >= 0), shown = kept.filter(isOneEntry).length;
    const passing = ratingFilter().slice(1).split('\n').filter(key => key && !key.includes('\0\0')).length;
    _collected = { shown, left: kept.length - shown, passing };
  }
  return _collected;
}

export const leavesView = (row, rating) => isHidden(rating) || (collecting() && !rating && !Object.keys(cellsOf(rowOf(row))).length);

export const openView = () => `${currentTheme().id} ${collecting()}`;
export const shownScope = () => (collecting() ? MERGED_ID : state.selected);
export const shownScopeKey = () => (shownScope() === MERGED_ID ? MERGED_ID : shownScope()?.dbKey ?? MERGED_ID);

// The tools in the URL, along with any sort by the theme's columns, which the URL leaves out.
export const saveTabQuery = query => tabSave(QUERY_KEY, query);
export const tabQuery = () => tabLoad(QUERY_KEY) ?? '';

export const createTheme = name => {
  const theme = { ...blankTheme(newDbKey()), name: name || nextThemeName() };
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

// Settles which one a page load opens. A new tab from a link opens in plain Grawlix, so the
// theme's filter can't hide any of what was shared.
export const openThemeFor = query => setOpenId(tabLoad(OPEN_KEY) === null && query ? '' : currentTheme().id);

export const updateTheme = (id, fields) => change(data => {
  const theme = data.themes.find(t => t.id === id);
  if (theme) Object.assign(theme, fields);
});

const hiddenNow = () => currentTheme().hidden ?? HIDE_DOWN;
export const isHidden = rating => hiddenNow().levels.includes(rating);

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
  const others = hiddenNow().levels.filter(n => n !== level);
  updateTheme(currentTheme().id, { hidden: { levels: on ? others : [...others, level], chosen: true } });
}

export const showOnlyLevel = level =>
  updateTheme(currentTheme().id, { hidden: { levels: ratingLevels().filter(n => n !== level), chosen: true } });
export const showAllLevels = () => updateTheme(currentTheme().id, { hidden: { levels: [], chosen: true } });

// For the worker: '-' and the rows to leave out, or '+' and the only ones to show, one key
// a line. Empty leaves none out.
export function ratingFilter() {
  return _filter ??= findRatingFilter();
}

function findRatingFilter() {
  if (!themeOpen()) return '';
  const { rated, bare } = openRatings();
  const { levels } = hiddenNow();
  const hides = themeColumns().map(({ id }) => [id, columnFilter(id)]).filter(([, f]) => f)
    .map(([id, { values, blank }]) => ({ id, off: new Set(values.filter(v => !v.shown).map(v => v.value).concat(blank ? [] : [BLANK])) }));
  const hidesRow = (rating, cells = {}) => levels.includes(rating) || hides.some(({ id, off }) => off.has(cells[id] ?? BLANK));
  // Rows with nothing kept on them aren't stored, so hiding them takes listing the others.
  const only = collecting() || hidesRow(0);
  const keys = [];
  const add = (key, rating, cells) => { if (hidesRow(rating, cells) !== only) keys.push(key); };
  for (const [key, rating] of bare) add(key, rating);
  for (const [key, row] of rated) add(key, row.stars, cellsOf(row));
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
    columns: themeColumns(),
    rated: Array.from(rated, ([key, row]) => [key, row.stars, cellsOf(row)]),
  };
}

// ── Columns ──

export function themeColumns() {
  const { id, columns } = currentTheme();
  if (!id) return [];
  if (columns) return columns;
  return [...openRatings().rated.values()].some(row => row.tags?.length) ? [TAG_COLUMN, CLUE_COLUMN] : [CLUE_COLUMN];
}

const setColumns = columns => updateTheme(currentTheme().id, { columns });

export function addColumn(name) {
  const column = { id: `col-${newDbKey()}`, name };
  setColumns([...themeColumns(), column]);
  return column;
}

export const renameColumn = (id, name) => setColumns(themeColumns().map(c => (c.id === id ? { id, name } : c)));

export function moveColumn(id, to) {
  const columns = themeColumns().filter(c => c.id !== id);
  columns.splice(to, 0, themeColumns().find(c => c.id === id));
  setColumns(columns);
}

// What was typed in it stays stored, so it can come back.
export function deleteColumn(id) {
  const theme = currentTheme().id, was = themeColumns();
  setColumns(was.filter(c => c.id !== id));
  return () => updateTheme(theme, { columns: was });
}

export function cellCounts(id) {
  if (!_cellCounts) {
    _cellCounts = new Map();
    for (const row of openRatings().rated.values()) {
      for (const [column, value] of Object.entries(cellsOf(row))) {
        if (!_cellCounts.has(column)) _cellCounts.set(column, new Map());
        const counts = _cellCounts.get(column);
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
    }
  }
  return _cellCounts.get(id) ?? new Map();
}

const sum = counts => [...counts.values()].reduce((a, n) => a + n, 0);

export function isProse(id) {
  const values = [...cellCounts(id).keys()];
  return values.length > 50 || values.reduce((n, v) => n + v.length, 0) > 20 * values.length;
}

export const BLANK = '', FILLED = '\n';   // FILLED can't be typed in a cell

// Which of a column's values show, or null when it's empty. Hiding them all is stored as
// FILLED, so that what's typed later is hidden too.
export function columnFilter(id) {
  const counts = cellCounts(id), hidden = new Set(currentTheme().hiddenCells[id]);
  if (!counts.size) return null;
  const values = [...counts.keys()].sort((a, b) => a.localeCompare(b))
    .map(value => ({ value, count: counts.get(value), shown: !hidden.has(FILLED) && !hidden.has(value) }));
  return { values, filled: sum(counts), blank: !hidden.has(BLANK) };
}

const hideCells = (id, hidden) => updateTheme(currentTheme().id, { hiddenCells: { ...currentTheme().hiddenCells, [id]: hidden } });

export function showCells(id, value, on) {
  const { values, blank } = columnFilter(id);
  const stays = v => (value === BLANK ? v.shown : value === FILLED || v.value === value ? on : v.shown);
  const hide = values.filter(v => !stays(v)).map(v => v.value);
  hideCells(id, [...(hide.length === values.length ? [FILLED] : hide), ...((value === BLANK ? on : blank) ? [] : [BLANK])]);
}

export function showOnlyCells(id, value) {
  const others = () => columnFilter(id).values.map(v => v.value).filter(v => v !== value);
  hideCells(id, value === BLANK ? [FILLED] : value === FILLED ? [BLANK] : [BLANK, ...others()]);
}
export const showAllCells = id => hideCells(id, []);

export const contentCounts = () => ({
  rated: sum(levelCounts()),
  columns: themeColumns().map(({ id, name }) => ({ name, count: sum(cellCounts(id)) })),
});

export function fillCells(picks, id, rowFrom, valueOf) {
  const values = new Map();
  for (const pick of picks) {
    const row = rowFrom(pick), key = themeRowKey(row), value = valueOf(pick);
    if (!value) continue;
    if (!values.has(key)) values.set(key, { row, all: new Set() });
    values.get(key).all.add(value);
  }
  return editRows([...values.values()].map(v => v.row), (was, row) => {
    return { stars: 0, ...was, cells: { ...cellsOf(was), [id]: [...values.get(themeRowKey(row)).all].join(', ') } };
  });
}

// ── Rating ──
// Each resolves to a way back, or to null if nothing changed or it couldn't be saved.

export const rowOf = row => openRatings().rowOf(themeRowKey(row));

const isCollected = kept => !!kept && kept.stars >= 0 && !!(kept.stars || Object.keys(cellsOf(kept)).length);
const sameRating = (a, b) => (a?.stars ?? 0) === (b?.stars ?? 0)
 && sameCells(cellsOf(a), cellsOf(b));
const sameCells = (a, b) => [...Object.keys(a), ...Object.keys(b)].every(id => a[id] === b[id]);

// Past this many it takes long enough to save to be worth waiting for; see ThemeRatings.edit.
const HELD_FROM = 1000;

// `next` gets what's stored for a row, or null, and returns what should be.
async function editRows(rows, next) {
  const { id } = currentTheme();
  const ratings = openRatings();
  await ratings.ready;
  const before = new Map(rows.map(row => [themeRowKey(row), ratings.rowOf(themeRowKey(row))]));
  if (rows.every(row => { const was = before.get(themeRowKey(row)); return sameRating(was, next(was, row)); })) return null;
  const added = rows.filter(row => { const was = before.get(themeRowKey(row)); return isOneEntry(row) && !isCollected(was) && isCollected(next(was, row)); });
  if (added.length) _onCollecting(added);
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

export const setCells = (rows, id, value) => editRows(rows, was => {
  const { [id]: _, ...cells } = cellsOf(was);
  return { stars: 0, ...was, cells: value ? { ...cells, [id]: value } : cells };
});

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
