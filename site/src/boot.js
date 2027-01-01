'use strict';

import { esc } from './core/util.js';
import { configureSite } from './core/site.js';
import { effect } from './core/signals.js';
import { TOOLS } from './engine/tools.js';
import { syncStatus$, state, getEditsWordlist } from './data/state.js';
import { fetchStatus$ } from './data/fetch-status.js';
import { Storage, configureStorage } from './data/storage.js';
import { serializeEntries } from './engine/serialize.js';
import { getOutputFormat, setOutputFormat } from './data/serialize.js';
import { configureThemes, themeColumns } from './data/themes.js';
import { configureThemeColumns } from './engine/theme-sort.js';
import { persistMeta, persistScoring } from './data/persist.js';
import { configureSyncDialogs, configureMirrorSerializer, configureEditsMerger } from './data/disk-sync.js';
import { mountClearableInputs, buildClearableInputHTML, toggleSplitMenu, mountMenus } from './ui/components.js';
import { mountPatternAssist } from './ui/pattern-assist.js';
import { showConfirm, showAlert, showMergeConflict, showEditsConflict } from './ui/dialogs/confirm.js';
import { openUpdateSummaryDialog } from './ui/dialogs/update-summary.js';
import { SettingsDialog, configureSettings } from './ui/dialogs/settings.js';
import { HelpDialog } from './ui/dialogs/help.js';
import { NewToolsReveal } from './ui/new-tools-reveal.js';
import { SyncDialog, configureSyncDialog } from './ui/dialogs/sync.js';
import { AddWordlistDialog, configureAddWordlist } from './ui/dialogs/add-wordlist.js';
import { ImportGuideDialog, configureImportGuide } from './ui/dialogs/import-guide.js';
import { AppView, buildScoreRangeButtonHTML, mountScoreRangeControl, configureAppView, lengthFilterDisabled } from './ui/app-view.js';
import { configureEntriesTable } from './ui/entries-table.js';
import { GroupMorePopover } from './ui/group-more-popover.js';
import { ErrorPopover } from './ui/error-popover.js';
import { ToolStack, configureToolStack, mountGroupColumnStyle } from './ui/tool-stack.js';
import { ToolIndex } from './ui/tool-index.js';
import { ToolTip } from './ui/tool-tip.js';
import { ControlTip } from './ui/control-tip.js';
import { ThemeBar, configureThemeBar } from './ui/theme-bar.js';
import { ThemeView } from './ui/theme-view.js';
import { RowSheet } from './ui/row-sheet.js';
import { VoteStrip } from './ui/vote-strip.js';
import { FloatField } from './ui/float-field.js';
import { mountThemeColumns } from './ui/theme-columns.js';
import { mountThemeMenus } from './ui/theme-menus.js';
import { SelectionBar } from './ui/selection-bar.js';
import { EntryPeek } from './ui/entry-peek.js';
import { mountDicePreroll } from './ui/dice-preroll.js';
import { mountHistogramPointer, onHistogramPointerDown } from './ui/histogram-view.js';
import {
  configureRescoreEditor, startNoteEdit, onRuleInput, saveRuleField, deleteRule, addRule, resetRescoreRules, neutralizeRescoreRules, saveScoringField, deleteScoringRow, addScoringRow, resetScoringRules,
  makeRescorePermanent,
} from './ui/rescore-editor.js';
import { WordlistSelector, renderSyncIndicators } from './ui/scope-selector.js';
import { renderFetchStatus } from './ui/fetch-status.js';
import { configurePipelineWorker, fetchWorkerSerialize, fetchWorkerMergeDisk, retryEditsSave } from './ui/pipeline-worker.js';
import { configureManagePanel, ManagePanel } from './ui/manage-panel.js';
import { configureDiscoveryBanner, DiscoveryBanner } from './ui/discovery-banner.js';
import {
  configureRendering, renderAll, renderMergedDetail, mountStatsBarOverflowObservers, attachHelpPopups,
} from './ui/rendering.js';
import { showToast, showNotice, clearNotice, mountToasts } from './ui/toasts.js';
import { mountAnnouncer } from './ui/announce.js';
import { startTabSync } from './app/tab-sync.js';
import { Router } from './app/router.js';
import {
  WordlistActions, regenerateFillOutputs, bakeMenuOpts, bakeRescoring, addNewWordlist,
  deleteWordlist,
} from './app/actions.js';
import { init } from './app/init.js';
import {
  adoptStoredEdits, deleteFromEdits, saveEdit, attachExternalEditHandlers, refreshDerivedDisplays,
} from './app/my-edits.js';
import { applyWordlistText, fetchWordlist, checkForUpdates, ingestFile, getAutoUpdate } from './app/fetch-import.js';
import { downloadSourceWordlist, downloadOriginalWordlist, downloadMergedWordlistFromPanel } from './app/downloads.js';
import {
  buildShareControlHTML, buildWordlistText, openCopyPopover, exportWordlist, exportCSV, exportJSON,
} from './app/export.js';

// ─── Components ──────────────────────────────────────────────────────────────

// The × button carries no per-call wiring: clicking it empties the field and
// dispatches an `input` event, so the field's own handler reacts as if the
// user erased the text by hand.
function buildScoreRangeInputHTML(inputId, value, viewName) {
  const input = `<input type="text" id="${inputId}" data-help="filter/score" aria-label="Scores" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(value)}" oninput="${viewName}.onScoreRange(this.value)">`;
  return `<label class="stat range-filter score-range-label" title="Filter by score (Alt-C)"><span class="stat-label">Scores</span><span class="clearable-input">${input}${buildScoreRangeButtonHTML(value)}</span></label>`;
}

function buildLengthRangeInputHTML(inputId, value, viewName) {
  const off = lengthFilterDisabled();
  const title = off
    ? "Length is off here: each row is several entries at once, so there's no one length to filter on"
    : 'Filter by length (Alt-L)';
  const input = `<input type="text" id="${inputId}" data-help="filter/length" aria-label="Lengths" autocapitalize="off" autocorrect="off" spellcheck="false"${off ? ' disabled' : ''} value="${esc(value)}" oninput="${viewName}.onLengthRange(this.value)">`;
  return `<label class="stat range-filter length-range-label${off ? ' length-range-off' : ''}" title="${esc(title)}"><span class="stat-label">Lengths</span>${buildClearableInputHTML(input, !off && !!value)}</label>`;
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

// Two callers reach module-scoped names through `window`, which can't see this
// module's private scope: inline on*= handlers in generated HTML, and the
// Playwright suite's page.evaluate bodies. Expose the production names the
// inline handlers depend on. (The test-only surface — `window.__grawlixTest`
// and `window._db` — is assigned by ./test-api.js, imported last below.)
function exposeWindowGlobals() {
  Object.assign(window, {
    WordlistActions, SyncDialog, AppView,
    toggleSplitMenu, startNoteEdit, onRuleInput, onHistogramPointerDown,
    saveRuleField, deleteRule, addRule, resetRescoreRules, neutralizeRescoreRules,
    saveScoringField, deleteScoringRow, addScoringRow, resetScoringRules,
    makeRescorePermanent,
    openCopyPopover, exportWordlist, exportCSV, exportJSON,
    state, Router, ToolStack, SettingsDialog, Storage, TOOLS,
    getOutputFormat, setOutputFormat, persistMeta,
    downloadSourceWordlist, downloadOriginalWordlist, downloadMergedWordlistFromPanel, checkForUpdates, saveEdit,
    serializeEntries, buildWordlistText, applyWordlistText, renderMergedDetail,
    getEditsWordlist,
  });
}

// Hide the splash screen immediately if no wordlists have data. (When data
// exists, init's reconnect/fade path retires it instead.)
function maybeRemoveSplashEarly() {
  const meta = Storage.readMeta() || [];
  if (!meta.some(l => l.lastUpdated)) document.getElementById('splash-screen')?.remove();
}

function showReloadNotice(msg) {
  showNotice('reload', msg, 'Reload', () => location.reload());
}

function reportEditsSaved(ok) {
  if (ok) clearNotice('edits');
  else showNotice('edits', 'Couldn’t save your latest edits. Keep this tab open.', 'Retry', retryEditsSave);
}

function reportSettingsSaved(ok) {
  if (ok) clearNotice('settings');
  else showNotice('settings', 'Couldn’t save your settings. Your browser’s storage may be full.', 'Retry', () => { persistMeta(); persistScoring(); });
}

// Module evaluation only *defines*; the side effects run here, and their order
// is a load-bearing contract — each step below assumes the prior ones already
// ran (configureX injections before the components that call them, dialogs
// before init opens them, app-shell before init's first renderAll). Most
// configureX seams default to no-ops, so a wrong order usually fails silently
// rather than throwing. The per-step notes spell out each dependency; init()
// must come last.
export function boot({ workerURL, siteRoot }) {
  // Window exposure first: components below render HTML with inline on*= handlers
  // that resolve through `window`.
  exposeWindowGlobals();

  configureSite({ root: siteRoot });
  configurePipelineWorker({
    workerURL,
    hooks: {
      onEditsChanged: adoptStoredEdits,
      onEditsSaved: reportEditsSaved,
      onWorkerLost: () => showReloadNotice('Grawlix stopped working.'),
      onBuildFailed: () => showReloadNotice('Grawlix couldn’t load your wordlists.'),
      onRunFailed: () => showToast('Something went wrong getting the results. Try again.'),
    },
  });
  configureStorage({ onSettingsSaved: reportSettingsSaved });
  configureThemes({
    onCollecting: rows => ThemeView.flyTo(rows),
    onSaveFailed: () => showToast('Couldn’t save your ratings. Your browser’s storage may be full.'),
  });

  configureSyncDialog({ WordlistActions });
  configureAddWordlist({ addNewWordlist, fetchWordlist, ingestFile });
  configureImportGuide({ ingestFile });

  // Inject the app-layer callees the extracted ui views can't import upward.
  configureRendering({
    refreshDerivedDisplays,
    deleteFromEdits,
    attachExternalEditHandlers,
    buildScoreRangeInputHTML,
    buildLengthRangeInputHTML,
    buildShareControlHTML,
  });
  configureAppView({ navigate: () => Router.navigate() });
  configureEntriesTable({
    navigate: (opts) => Router.navigate(opts),
  });
  configureToolStack({
    navigate: () => Router.navigate(),
    showRowError: (btn, msg) => ErrorPopover.toggle(btn, msg),
    attachHelpPopups,
  });
  configureRescoreEditor({
    bakeMenuOpts,
    bake: bakeRescoring,
  });
  configureManagePanel({ deleteWordlist });
  configureDiscoveryBanner({
    runImport: () => WordlistActions.action('import'),
  });
  configureSettings({
    checkForUpdates,
    regenerateFillOutputs,
    getAutoUpdate,
  });

  // Document-level / pure wiring — no dependency on the app-shell DOM existing.
  mountGroupColumnStyle();
  mountClearableInputs();
  mountPatternAssist();
  mountScoreRangeControl();
  mountHistogramPointer();
  mountMenus();
  mountToasts();
  mountAnnouncer();
  mountDicePreroll(() => ToolStack.shownStack());

  // Dialog/overlay singletons append to <body>. showConfirm must exist before
  // init() (init's migration path calls it); the rest before any UI opens them.
  SettingsDialog.mount();
  HelpDialog.mount();
  NewToolsReveal.mount();
  showEditsConflict.mount();
  showConfirm.mount();
  showAlert.mount();
  showMergeConflict.mount();
  openUpdateSummaryDialog.mount();
  SyncDialog.mount();
  AddWordlistDialog.mount();
  ImportGuideDialog.mount();
  GroupMorePopover.mount();

  // Must precede init()'s sync reconnect work, or it raises the no-op default
  // dialogs and permission/conflict prompts silently vanish. showAlert renders
  // its message as HTML, so escape the data-built string here.
  configureSyncDialogs({
    alert: msg => showAlert(esc(msg)),
    resolveConflict: (filename, conflicts) => showEditsConflict(filename, conflicts),
  });

  configureMirrorSerializer((scope, fmt) => fetchWorkerSerialize(scope, fmt));

  // Injected (not imported) so data/disk-sync stays off the ui/ worker client.
  configureEditsMerger({
    mergeDisk: fetchWorkerMergeDisk,
  });

  // App-shell components must exist before init()'s renderAll: the render
  // effect's first run calls WordlistSelector.refresh() + DiscoveryBanner.refresh().
  WordlistSelector.mount();
  ManagePanel.mount();
  ToolIndex.mount();
  configureThemeBar({
    open: id => Router.openTheme(id),
    create: name => Router.newTheme(name),
  });
  mountThemeMenus();
  configureThemeColumns(themeColumns);
  RowSheet.mount();
  VoteStrip.mount();
  FloatField.mount();
  mountThemeColumns();
  SelectionBar.mount();
  ThemeBar.mount();
  ThemeView.mount({ show: on => Router.showCollection(on) });
  ToolTip.mount();
  ControlTip.mount();
  EntryPeek.mount();
  DiscoveryBanner.mount();

  // The signal hop (vs. disk-sync calling renderSyncIndicators directly) is what
  // keeps data/ off ui/; without this effect, sync-status changes never repaint.
  effect(() => { syncStatus$.get(); renderSyncIndicators(); });
  effect(() => { fetchStatus$.get(); renderFetchStatus(); });

  mountStatsBarOverflowObservers();

  maybeRemoveSplashEarly();
  init().then(startTabSync);
}
