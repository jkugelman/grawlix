'use strict';

// ─── Event wiring ──────────────────────────────────────────────────────────────

import { searchOf } from '../core/constants.js';
import { hasShortcutMod } from '../core/platform.js';
import { isLiteralQuery } from '../engine/search.js';
import { focusToastAction } from '../ui/toasts.js';
import { closeMenus } from '../ui/components.js';
import { SettingsDialog, cycleDarkMode } from '../ui/dialogs/settings.js';
import { HelpDialog } from '../ui/dialogs/help.js';
import { AppView } from '../ui/app-view.js';
import { EntryPanel } from '../ui/entry-panel.js';
import { handleScoreDigitShortcut } from '../ui/score-picker.js';
import { ToolStack } from '../ui/tool-stack.js';
import { ToolIndex } from '../ui/tool-index.js';
import { ThemeBar } from '../ui/theme-bar.js';
import { ratingStep } from '../ui/rating.js';
import { themeOpen } from '../data/themes.js';
import { getEntriesScroller, renderMergedDetail } from '../ui/rendering.js';
import { Router } from './router.js';

function newEntrySeedQuery() {
  const q = AppView.searchQuery.trim();
  if (!isLiteralQuery(q)) return '';
  // The add-FAB seed checks the run's SCOPE (existsInScope), the worker's answer
  // for the active scope; a null answer (no run / blank query) defaults to seeding
  // the query — main holds no corpus to check it against.
  const exists = !!getEntriesScroller()?._view.existsInScope;
  return exists ? '' : q;
}

const HELP_HASH = /^#\/help(?:\/([\w-]+))?$/;

export function syncHelp() {
  const m = HELP_HASH.exec(location.hash);
  if (m) HelpDialog.open(m[1]);
  else if (HelpDialog.isOpen()) HelpDialog.close();
}

// Deliberately partial: scope and score range are localStorage, not URL state, so
// a reload keeps them and so does this.
function resetView() {
  closeMenus();
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
  Router.showCollection(false);
  if (!location.search) return;   // every resettable bit round-trips the URL, so a bare one is already reset
  history.replaceState(history.state, '', location.pathname + searchOf(''));
  Router.applyURL();
  Router.navigate();
  renderMergedDetail();
}

export function bindEvents() {
  // Header chrome
  const logo = document.querySelector('.header-logo-link');
  logo.href = location.pathname;   // kept despite the handler below: ⌘-click and middle-click must still open a clean app
  logo.onclick = e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    resetView();
  };
  document.getElementById('btn-settings').onclick = () => SettingsDialog.open();
  document.getElementById('btn-help').onclick = () => { location.hash = '/help'; };
  window.addEventListener('hashchange', syncHelp);
  document.getElementById('add-fab').onclick = openCreateEntry;

  ToolStack.init();

  document.addEventListener('keydown', onShortcut);
}

const PAGE_SHORTCUTS = {
  KeyS: focusPermanentSearch,
  KeyW: toggleMatchMode,
  KeyC: focusScoreRange,
  KeyL: focusLengthRange,
  KeyA: openCreateEntry,
  KeyT: () => ToolIndex.open(),
  KeyB: () => ThemeBar.toggle(),
};

function onShortcut(e) {
  const dialogOpen = !!document.querySelector('dialog[open]');
  const runOnPage = action => { if (!dialogOpen && !EntryPanel.isOpen()) action(); };

  if (hasShortcutMod(e) && !e.altKey && e.key.toLowerCase() === 'k') {
    runOnPage(() => ToolIndex.open());
    e.preventDefault();
    return;
  }
  if (!e.altKey || e.ctrlKey || e.metaKey) return;
  // Notes are prose, where Option+- types a dash.
  const by = themeOpen() && !dialogOpen && !EntryPanel.isOpen() && !e.target.closest?.('#theme-panel') && ratingStep(e);
  if (by) {
    e.preventDefault();
    if (!e.repeat) getEntriesScroller()?.stepSelection(by);
    return;
  }
  if (e.shiftKey) return;
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
  let handled = true;
  if (digit) handled = !dialogOpen && handleScoreDigitShortcut(parseInt(digit[1], 10));
  else if (e.code === 'KeyM') cycleDarkMode();
  else if (e.code === 'KeyU') handled = focusToastAction();
  else if (PAGE_SHORTCUTS[e.code]) runOnPage(PAGE_SHORTCUTS[e.code]);
  else handled = false;
  if (handled) e.preventDefault();
}

function openCreateEntry() {
  // Already up: don't re-open, which would discard what's being typed.
  if (EntryPanel.isOpen()) return;
  EntryPanel.openForCreate(newEntrySeedQuery(), getEntriesScroller());
}

function focusPermanentSearch() {
  const input = document.querySelector('#app input[data-row="bar"][data-key="pattern"]');
  if (input) { input.focus(); input.select(); }
}

function focusScoreRange() {
  const input = document.getElementById('score-range-input');
  if (input) { input.focus(); input.select(); }
}

function focusLengthRange() {
  const input = document.getElementById('length-range-input');
  if (input && !input.disabled) { input.focus(); input.select(); }
}

function toggleMatchMode() {
  const row = document.activeElement?.closest('.tool-row, .search-bar');
  let cb = row?.querySelector('.tool-row-match input[type="checkbox"]');
  if (!cb) cb = document.querySelector('#app .search-bar .tool-row-match input[type="checkbox"]');
  if (!cb) return;
  cb.checked = !cb.checked;
  cb.dispatchEvent(new Event('input', { bubbles: true }));
  cb.dispatchEvent(new Event('change', { bubbles: true }));
}
