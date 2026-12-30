'use strict';

// ─── Export ────────────────────────────────────────────────────────────────────
// See docs/design.md § Entries-table export.

import { esc, pluralize } from '../core/util.js';
import { displayOf } from '../engine/norm.js';
import { parseRanges } from '../engine/range.js';
import { isReplacing } from '../engine/tools/shared.js';
import { serializeEntries, formatEntryText, AS_IS_FORMAT } from '../engine/serialize.js';
import { getOutputFormat, getTrashScore, DEFAULT_TRASH_SCORE } from '../data/serialize.js';
import { mergeKey } from '../engine/corpus.js';
import { showToast } from '../ui/toasts.js';
import { positionMenu, onViewportMove, closeMenus, buildMenuCaretHTML } from '../ui/components.js';
import { moveFocus } from '../ui/focus.js';
import { AppView } from '../ui/app-view.js';
import { isMultiLaneTier, activeToolColumn, activeGroupColumns } from '../engine/sort.js';
import { ToolStack } from '../ui/tool-stack.js';
import { getEntriesScroller } from '../ui/rendering.js';
import { triggerDownload } from './downloads.js';

export function buildShareControlHTML() {
  return `<div class="split-btn">` +
    `<button class="more-menu-btn more-menu-labeled" onclick="openCopyPopover(event)" title="Share results" aria-haspopup="dialog">Share${buildMenuCaretHTML()}</button>` +
    `</div>`;
}

// Fold repeats of the previous atom's entry (a multi-search row stacks the same
// word under several highlights). Keyed by (norm, display), not norm: a Space out
// re-spacing shares its input's norm, and a norm key silently exports the glued input.
function* contentAtoms(chain) {
  let prevKey = null;
  for (const atom of chain.atoms) {
    const key = mergeKey(atom.wlEntry.norm, atom.wlEntry.display);
    if (key === prevKey) continue;
    yield atom;
    prevKey = key;
  }
}

export function chainContentEntries(chain) {
  return Array.from(contentAtoms(chain), atom => atom.wlEntry);
}

function currentContentAtomCount(stack) {
  let count = 1;
  for (const row of stack) {
    if (row.isInert()) continue;
    if (row.kind() === 'transform') count++;
  }
  return count;
}

export function* iterDisplayChains(rows, grouped) {
  if (grouped) {
    for (const g of rows) for (const chain of g.chains) yield { group: g, chain };
  } else {
    for (const chain of rows) yield { group: null, chain };
  }
}

// A tuple row is one result; summing its lanes over-counts by the tuple arity
// (the Umiaq ×4 bug this fixes).
export function exportCountPhrase(rows, tier, omitted = 0) {
  let n = rows.length;
  if (tier === 'group') {
    n = 0;
    for (const g of rows) n += g.chains.length;
  }
  return tierCountPhrase(n - omitted, tier);
}

function tierCountPhrase(n, tier) {
  return tier === 'tuple' ? pluralize(n, 'result', 'results') : pluralize(n, 'entry', 'entries');
}

function exportToolsMetadata(stack) {
  const out = [];
  stack.forEach((row, i) => {
    const isBar = i === stack.length - 1 && row.tool === 'search';
    if (isBar && row.isInert()) return;
    const entry = { name: row.tool };
    const params = {};
    for (const p of row.def.params) {
      const v = row.params[p.key];
      if (p.type === 'checkbox') { if (v) params[p.key] = true; }
      else if (v !== undefined && v !== '') params[p.key] = v;
    }
    if (Object.keys(params).length) entry.params = params;
    if (row.grouped) entry.grouped = true;
    if (row.inverted()) entry.invert = true;
    out.push(entry);
  });
  return out;
}

function exportScoreRangeMetadata() {
  const ranges = parseRanges(AppView.scoreRange);
  return ranges && ranges.map(({ min, max }) => max === null ? { min } : { min, max });
}

function exportSortMetadata() {
  const list = AppView.sortList;
  const out = { by: list[0].key, dir: list[0].dir };
  if (list.length > 1) out.levels = list.map(s => ({ by: s.key, dir: s.dir }));
  return out;
}

export function exportFilenameSegment(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[*?#@\[\]/\\:|"<>]/g, '')
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function exportFilename(stack, ext) {
  const parts = ['grawlix'];
  stack.forEach((row, i) => {
    const isBar = i === stack.length - 1 && row.tool === 'search';
    if (isBar && row.isInert()) return;
    parts.push(exportFilenameSegment(row.reversed() ? row.def.reverseSlug : row.tool));
    if (row.grouped) parts.push('all');
    if (row.inverted()) parts.push('not');
    const firstParam = row.def.params.find(p => row.params[p.key] && p.type !== 'checkbox');
    if (firstParam) {
      const seg = exportFilenameSegment(String(row.params[firstParam.key]));
      if (seg) parts.push(seg);
    }
  });
  if (parts.length === 1) parts.push('all');
  let name = parts.join('-');
  if (name.length > 100) name = name.slice(0, 100).replace(/-+$/, '');
  return `${name}.${ext}`;
}

// ── Copy ──

function copyPieces(chain) {
  return Array.from(contentAtoms(chain), ({ glyph, wlEntry }) => ({
    glyph: glyph || '',
    len: String(wlEntry.norm.length),
    entry: displayOf(wlEntry).toUpperCase(),
  }));
}

function chainCopyText(chain) {
  return copyPieces(chain).map(({ glyph, len, entry }) => `${glyph && glyph + ' '}${len} ${entry}`).join(' ');
}

function flagLabel(row, p) {
  const v = row.params[p.key];
  if (p.repeat) return null;
  if (p.type === 'checkbox') return v ? p.label.toLowerCase() : null;
  if (v === undefined || v === '' || v === p.default) return null;
  const choice = p.choices?.find(c => c.value === v);
  const text = choice ? choice.label.toLowerCase() : p.type === 'number' ? String(v) : '`' + v + '`';
  if (p.type === 'match') return text;
  return `${(p.label || p.key).toLowerCase()}: ${text}`;
}

function flagsSuffix(row, params) {
  const labels = params.map(p => flagLabel(row, p)).filter(Boolean);
  return labels.length ? ` (${labels.join(', ')})` : '';
}

// Backtick the params: a wildcard like `*EARNING` would otherwise trigger
// italic-on-rest-of-line in markdown renderers that parse formatting inside
// link text — a silent breakage in Discord/GitHub, invisible in plain text.
export function buildCopyLinkMarkdown(stack) {
  const url = location.href;
  const labels = [];
  stack.forEach((row, i) => {
    const isBar = i === stack.length - 1 && row.tool === 'search';
    if (isBar && row.isInert()) return;
    const { def, params } = row;
    const replacing = def.findReplace && isReplacing(params);
    let label = row.name();
    const rest = (row.grouped ? def.params.slice(1) : def.params).filter(p => p.key !== 'replace');
    const primary = rest.find(p => (!p.type || p.type === 'number') && params[p.key]);
    if (primary) {
      const v = params[primary.key];
      label += primary.type === 'number' ? ` ${v}` : ' `' + v + '`';
    }
    label += flagsSuffix(row, rest.filter(p => p !== primary && !p.replaceScoped));
    if (replacing) {
      label += params.replace ? ' → `' + params.replace + '`' : ' → empty';
      label += flagsSuffix(row, rest.filter(p => p.replaceScoped));
    }
    if (row.grouped) label = '✱ ' + label;
    if (row.inverted()) label = '🚫 ' + label;
    labels.push(label);
  });
  const desc = labels.length ? labels.join(' › ') : 'Grawlix';
  return `[${desc}](${url})`;
}

export function buildCopyResults(rows, grouped) {
  if (grouped) return rows.map(g => g.chains.map(chainCopyText).join(', ')).join('\n');
  return flatCopyLines(rows).join('\n');
}

export function flatCopyLines(chains) {
  const piecesPerChain = chains.map(copyPieces);

  // The whole result reaches here, and spreading it into Math.max past ~125k args
  // is a RangeError, not a slow path.
  let maxCols = 0;
  for (const pieces of piecesPerChain) if (pieces.length > maxCols) maxCols = pieces.length;
  const lenW = new Array(maxCols).fill(0);
  const entryW = new Array(maxCols).fill(0);
  for (const pieces of piecesPerChain) {
    pieces.forEach((p, i) => {
      if (p.len.length > lenW[i]) lenW[i] = p.len.length;
      if (p.entry.length > entryW[i]) entryW[i] = p.entry.length;
    });
  }

  return piecesPerChain.map(pieces => pieces.map((p, i) => {
    const lenStr = p.len.padStart(lenW[i], ' ');
    const entry = i === maxCols - 1 ? p.entry : p.entry.padEnd(entryW[i], ' ');
    const piece = `${lenStr} ${entry}`;
    return p.glyph ? `${p.glyph} ${piece}` : piece;
  }).join(' '));
}

// Spreadsheets turn 9/11 into a date, 007 into 7 and =) into a formula unless the
// cell is marked as text. Only entries at risk carry the mark: it's longer than they are.
function entryCellHTML(entry) {
  const attr = /^[=+\-@]|\d/.test(entry) ? ` style='mso-number-format:"\\@"'` : '';
  return `<td${attr}>${esc(entry)}</td>`;
}

// Same rows and order as buildCopyResults, one cell per length and entry.
export function buildCopyTableHTML(rows, grouped) {
  const rowHTML = chains => {
    const cells = chains.flatMap(copyPieces).map(({ len, entry }) => `<td>${len}</td>${entryCellHTML(entry)}`);
    return `<tr>${cells.join('')}</tr>`;
  };
  return `<table>${rows.map(row => rowHTML(grouped ? row.chains : [row])).join('')}</table>`;
}

async function writeClipboard(text, html) {
  if (!html || typeof ClipboardItem === 'undefined') return navigator.clipboard.writeText(text);
  const blob = (type, data) => new Blob([data], { type });
  return navigator.clipboard.write([new ClipboardItem({
    'text/plain': blob('text/plain', text),
    'text/html': blob('text/html', html),
  })]);
}

// ── Copy popover ──
// See docs/design.md § Copy to clipboard.

const COPY_PREVIEW_ROWS = 6;

function capLines(text, visible, total = null) {
  const lines = text ? text.split('\n') : [];
  const n = total ?? lines.length;
  if (n <= visible) return lines.slice(0, visible).join('\n');
  const shown = lines.slice(0, visible - 1);
  shown.push(`+${(n - shown.length).toLocaleString()} more`);
  return shown.join('\n');
}

function buildCopyPopoverHTML() {
  const copyBtn = (kind, label) => `<button type="button" class="copy-row-btn" data-copy="${kind}" aria-label="Copy ${label}">Copy</button>`;
  const row = (kind, labelText, fieldHTML, control = copyBtn(kind, labelText.toLowerCase())) =>
    `<div class="copy-row">` +
      `<div class="dialog-row-label copy-row-label" data-label="${kind}">${labelText}</div>` +
      `<div class="copy-row-field">${fieldHTML}${control}</div>` +
    `</div>`;
  const input = (kind, aria) => `<input class="copy-field" type="text" data-field="${kind}" readonly aria-label="${aria}">`;

  const arrow = `<svg width="8" height="5" aria-hidden="true"><use href="#icon-arrow"/></svg>`;
  const resultsControl =
    `<div class="split-btn copy-row-split">` +
      // copy-row-btn/data-copy keep this on the popover's delegated onCopyClick path.
      `<button type="button" class="split-btn-main copy-row-btn" data-copy="results" aria-label="Copy results">Copy</button>` +
      `<button type="button" class="split-btn-arrow" onclick="toggleSplitMenu(event)" title="Download results" aria-haspopup="menu" aria-expanded="false">${arrow}</button>` +
      `<div class="split-btn-menu" popover="manual" role="menu">` +
        `<button type="button" role="menuitem" onclick="exportWordlist()">Download as wordlist</button>` +
        `<button type="button" role="menuitem" onclick="exportCSV()">Download as CSV</button>` +
        `<button type="button" role="menuitem" onclick="exportJSON()">Download as JSON</button>` +
      `</div>` +
    `</div>`;

  return (
    row('mdlink', 'Markdown link', input('mdlink', 'Markdown link')) +
    row('link',   'Plain link',    input('link', 'Plain link')) +
    row('results', 'Results', `<textarea class="copy-field copy-results" data-field="results" rows="6" wrap="off" readonly aria-label="Results"></textarea>`, resultsControl)
  );
}

export const openCopyPopover = (() => {
  let el, anchor, stopFollowing, isOpen = false, seq = 0;

  function ensure() {
    if (el) return;
    el = document.createElement('div');
    el.className = 'copy-popover';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Share results');
    el.tabIndex = -1;
    el.innerHTML = buildCopyPopoverHTML();
    el.addEventListener('click', onCopyClick);
    el.addEventListener('focusout', e => {
      const to = e.relatedTarget;
      if (isOpen && to && !el.contains(to) && to !== anchor && !to.closest('dialog')) close();
    });
    document.body.appendChild(el);
  }

  const fieldEl = kind => el.querySelector(`[data-field="${kind}"]`);

  async function onCopyClick(e) {
    const btn = e.target.closest('.copy-row-btn');
    if (!btn) return;
    const kind = btn.dataset.copy;
    let text, html, toast;
    if (kind === 'results') {
      const scroller = getEntriesScroller();
      const rows = scroller ? await rowsToExport(scroller) : [];
      if (!rows) return;
      const grouped = scroller ? isMultiLaneTier(scroller.sortTier) : false;
      text = buildCopyResults(rows, grouped);
      html = buildCopyTableHTML(rows, grouped);
      toast = `Copied ${exportCountPhrase(rows, scroller?.sortTier)}`;
    } else if (kind === 'mdlink') { text = fieldEl(kind).value; toast = 'Markdown link copied'; }
    else                         { text = fieldEl(kind).value; toast = 'Link copied'; }
    try {
      await writeClipboard(text, html);
    } catch (err) {
      showToast('Copy failed — clipboard permission denied');
      return;
    }
    showToast(toast);
  }

  function reposition() { if (isOpen) positionMenu(el, anchor, { align: 'right', offset: 6 }); }

  const onDocClick = e => { if (isOpen && !el.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKeyDown  = e => { if (isOpen && e.key === 'Escape') close(); };

  function show() {
    isOpen = true;
    // Capture phase: a split menu's toggle stops the click from bubbling, so a
    // bubble-phase dismiss would silently miss it and leave this popover open.
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    stopFollowing = onViewportMove(el, reposition);
    el.classList.add('open');
  }

  function close() {
    isOpen = false;
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    stopFollowing();
    if (el.contains(document.activeElement)) moveFocus(anchor);
    el.classList.remove('open');
  }

  async function fill(mySeq) {
    fieldEl('mdlink').value = buildCopyLinkMarkdown(ToolStack.getStack());
    fieldEl('link').value = location.href;
    fieldEl('results').value = '…';
    const scroller = getEntriesScroller();
    if (!scroller) { fieldEl('results').value = ''; return; }
    const grouped = isMultiLaneTier(scroller.sortTier);
    const total = scroller.exportRowCount();
    const rows = await scroller.exportPreviewRows(COPY_PREVIEW_ROWS);
    if (mySeq !== seq) return;   // superseded by a reopen
    fieldEl('results').value = capLines(buildCopyResults(rows, grouped), COPY_PREVIEW_ROWS, total);
    reposition();   // preview height changed
  }

  return function openCopyPopover(event) {
    event.stopPropagation();
    const trigger = event.currentTarget;
    if (isOpen && anchor === trigger) { close(); return; }
    closeMenus();
    ensure();
    anchor = trigger;
    fill(++seq);
    show();
    reposition();
    moveFocus(el.querySelector('.copy-row-btn'));
  };
})();

// ── Wordlist ──

export function buildWordlistText(rows, grouped, fmt = AS_IS_FORMAT, trashScore = DEFAULT_TRASH_SCORE) {
  const best = new Map();
  let skipped = 0, emptied = 0, excluded = 0;
  for (const { chain } of iterDisplayChains(rows, grouped)) {
    const content = chainContentEntries(chain);
    if (!content.length) continue;
    const tail = content[content.length - 1];
    const formatted = formatEntryText(tail, fmt);
    if (formatted === null) { excluded++; continue; }
    if (formatted.includes(';')) { skipped++; continue; }
    if (!formatted) { emptied++; continue; }
    let score = trashScore;
    if (!tail.coined) {
      score = Infinity;
      for (const wlE of content) if (wlE.score < score) score = wlE.score;
    }
    const key = displayOf(tail);
    const cur = best.get(key);
    if (cur === undefined || score > cur.score) best.set(key, { ...tail, score });
  }
  const text = serializeEntries([...best.values()], fmt);
  return { text, count: text.split('\n').length - 1, skipped, emptied, excluded };
}

function excludedKinds(fmt) {
  return [!fmt.digits && 'digits', !fmt.symbols && 'symbols'].filter(Boolean).join(' or ');
}

async function rowsToExport(scroller) {
  const rows = await scroller.exportRows();
  if (!rows) showToast('Couldn’t get the results. Try again.');
  return rows;
}

export async function exportWordlist() {
  const scroller = getEntriesScroller();
  if (!scroller) return;
  const grouped = isMultiLaneTier(scroller.sortTier);
  const rows = await rowsToExport(scroller);
  if (!rows) return;
  const fmt = getOutputFormat();
  const { text, count, skipped, emptied, excluded } = buildWordlistText(rows, grouped, fmt, getTrashScore());
  triggerDownload(text, exportFilename(ToolStack.getStack(), 'txt'));
  const notes = [];
  if (skipped) notes.push(`${pluralize(skipped, 'entry', 'entries')} skipped due to semicolons`);
  if (emptied) notes.push(`${pluralize(emptied, 'entry', 'entries')} skipped as empty after stripping`);
  if (excluded) notes.push(`${pluralize(excluded, 'entry', 'entries')} with ${excludedKinds(fmt)} skipped`);
  let msg = `Downloaded ${pluralize(count, 'entry', 'entries')}`;
  if (notes.length) msg += ` (${notes.join(', ')})`;
  showToast(msg);
}

// ── CSV ──

export function csvCell(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvRow(cells) { return cells.map(csvCell).join(','); }

// A solution reads across (entry_1 beside entry_2), so a tuple gets its own shape:
// one row per tuple with the lanes spread into columns, not the grouped shape's
// one-row-per-member.
export function buildTupleCSV(rows, fmt = AS_IS_FORMAT) {
  const laneCount = rows[0]?.chains.length ?? 0;
  const header = [];
  for (let i = 1; i <= laneCount; i++) header.push(`entry_${i}`, `length_${i}`, `score_${i}`, `comment_${i}`, `source_${i}`);
  const out = [csvRow(header)];
  let excluded = 0;
  for (const tuple of rows) {
    const entries = tuple.chains.map(lane => chainContentEntries(lane)[0]);
    const texts = entries.map(wlE => wlE && formatEntryText(wlE, fmt));
    if (texts.includes(null)) { excluded++; continue; }
    const cells = [];
    entries.forEach((wlE, i) => {
      if (!wlE) cells.push('', '', '', '', '');
      else cells.push(texts[i], wlE.norm.length, wlE.score, wlE.comment || '', wlE.wordlist?.name ?? '');
    });
    out.push(csvRow(cells));
  }
  return { text: out.join('\r\n') + '\r\n', excluded };
}

export function buildCSVText(rows, grouped, stack, tuple = false, fmt = AS_IS_FORMAT) {
  if (tuple) return buildTupleCSV(rows, fmt);
  const atomCount = currentContentAtomCount(stack);
  const isMulti = atomCount > 1;
  const groupCols = grouped ? activeGroupColumns(stack) : [];
  const toolCol = grouped ? null : activeToolColumn(stack);

  const header = [];
  if (grouped) header.push('group_key', 'count');
  for (const col of groupCols) header.push(col.key);
  if (toolCol) header.push(toolCol.key);
  if (isMulti) header.push('min_score', 'max_score');
  if (atomCount === 1) {
    header.push('entry', 'length', 'score');
    if (!grouped) header.push('comment', 'source');
  } else {
    for (let i = 1; i <= atomCount; i++) {
      header.push(`entry_${i}`, `length_${i}`, `score_${i}`);
      if (!grouped) header.push(`comment_${i}`, `source_${i}`);
    }
  }

  const out = [csvRow(header)];
  let excluded = 0;
  for (const { group, chain } of iterDisplayChains(rows, grouped)) {
    const content = chainContentEntries(chain);
    const texts = content.map(wlE => formatEntryText(wlE, fmt));
    if (texts.includes(null)) { excluded++; continue; }
    const cells = [];
    if (grouped) {
      cells.push(group.key, group.chains.length);
      for (const col of groupCols) cells.push(col.value(group));
    }
    if (toolCol) cells.push(chain.columnValue ?? '');
    if (isMulti) {
      let mn = Infinity, mx = -Infinity;
      for (const wlE of content) { if (wlE.score < mn) mn = wlE.score; if (wlE.score > mx) mx = wlE.score; }
      cells.push(mn, mx);
    }
    for (let i = 0; i < atomCount; i++) {
      const wlE = content[i];
      if (!wlE) {
        cells.push('', '', '');
        if (!grouped) cells.push('', '');
      } else {
        cells.push(texts[i], wlE.norm.length, wlE.coined ? '' : wlE.score);
        if (!grouped) cells.push(wlE.comment || '', wlE.wordlist?.name ?? '');
      }
    }
    out.push(csvRow(cells));
  }
  return { text: out.join('\r\n') + '\r\n', excluded };
}

export async function exportCSV() {
  const scroller = getEntriesScroller();
  if (!scroller) return;
  const tier = scroller.sortTier;
  const rows = await rowsToExport(scroller);
  if (!rows) return;
  const fmt = getOutputFormat();
  const { text, excluded } = buildCSVText(rows, isMultiLaneTier(tier), ToolStack.getStack(), tier === 'tuple', fmt);
  triggerDownload(text, exportFilename(ToolStack.getStack(), 'csv'));
  let msg = `Downloaded ${exportCountPhrase(rows, tier, excluded)}`;
  if (excluded) msg += ` (${tierCountPhrase(excluded, tier)} with ${excludedKinds(fmt)} skipped)`;
  showToast(msg);
}

// ── JSON ──

export function buildExportJSONObject(rows, grouped, stack, tuple = false) {
  const obj = { url: location.href, tools: exportToolsMetadata(stack) };
  const range = exportScoreRangeMetadata();
  if (range) obj.score_range = range;
  obj.sort = exportSortMetadata();
  const groupCols = grouped ? activeGroupColumns(stack) : [];
  const toolCol = grouped ? null : activeToolColumn(stack);

  function chainObj(chain, includeProvenance) {
    const entries = chainContentEntries(chain).map(wlE => {
      const e = { entry: displayOf(wlE), score: wlE.coined ? null : wlE.score };
      if (includeProvenance) {
        e.comment = wlE.comment || '';
        e.source = wlE.wordlist?.name ?? null;
      }
      return e;
    });
    return toolCol ? { [toolCol.key]: chain.columnValue ?? null, entries } : { entries };
  }

  if (tuple) {
    obj.tuples = rows.map(t => ({
      words: t.chains.map(lane => {
        const wlE = chainContentEntries(lane)[0];
        return wlE ? { entry: displayOf(wlE), score: wlE.score, comment: wlE.comment || '', source: wlE.wordlist?.name ?? null } : null;
      }),
    }));
    return obj;
  }

  if (grouped) {
    obj.groups = rows.map(g => {
      const out = { group_key: g.key };
      for (const col of groupCols) out[col.key] = col.value(g);
      out.chains = g.chains.map(c => chainObj(c, false));
      return out;
    });
  } else {
    obj.groups = [{ chains: rows.map(c => chainObj(c, true)) }];
  }
  return obj;
}

export async function exportJSON() {
  const scroller = getEntriesScroller();
  if (!scroller) return;
  const grouped = isMultiLaneTier(scroller.sortTier);
  const rows = await rowsToExport(scroller);
  if (!rows) return;
  const obj = buildExportJSONObject(rows, grouped, ToolStack.getStack(), scroller.sortTier === 'tuple');
  triggerDownload(JSON.stringify(obj, null, 2) + '\n', exportFilename(ToolStack.getStack(), 'json'));
  showToast(`Downloaded ${exportCountPhrase(rows, scroller.sortTier)}`);
}
