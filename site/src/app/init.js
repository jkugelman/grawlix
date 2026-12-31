'use strict';

// ─── Init ──────────────────────────────────────────────────────────────────────

import { seedSample } from './sample.js';
import { SAMPLE, MERGED_ID, EDITS_ICON, WORDLIST_PUBLISHERS, DEFAULT_SCORING } from '../core/constants.js';
import { parseWordlist } from '../engine/norm.js';
import { parseRanges } from '../engine/range.js';
import { TOOLS } from '../engine/tools.js';
import { pendingNewTools, markToolsRevealed } from '../data/new-tools.js';
import { NewToolsReveal } from '../ui/new-tools-reveal.js';
import { ThemeHelp } from '../ui/theme-help.js';
import { sources$, state, wrapWordlist, newDbKey, getEditsWordlist } from '../data/state.js';
import { tidyRatings, scheduleThemesIntro, selectTheme, ratingsReady } from '../data/themes.js';
import { lsLoad, lsSave, lsDel, Storage, requestPersistentStorage, resetAllDataAndReload } from '../data/storage.js';
import { idbGet, idbGetAllKeys, openDB } from '../core/idb.js';
import { SCHEMA_VERSION, canMigrate, migrateLocalStorage, migrateIdbRecords, remapStoredUrls } from '../data/migrations.js';
import { defaultScoreRange } from '../data/serialize.js';
import { compileRescoreRules } from '../engine/rescore.js';
import { editsLegend } from '../data/rescoring.js';
import { persistMeta, persistScoring } from '../data/persist.js';
import { partitionSyncPermissions, activateSyncTarget, loadSyncTargets } from '../data/disk-sync.js';
import { propagateDefaults } from '../model/scoring.js';
import { showToast } from '../ui/toasts.js';
import { afterTransition } from '../ui/components.js';
import { showConfirm, showAlert } from '../ui/dialogs/confirm.js';
import { AppView } from '../ui/app-view.js';
import { renderAll, firstPaint } from '../ui/rendering.js';
import { syncWorkerConfig, checkWorkerAssets } from '../ui/pipeline-worker.js';
import { ReconnectSplash } from '../ui/reconnect-splash.js';
import { Router } from './router.js';
import { bindEvents, syncHelp } from './events.js';
import { checkForUpdates, UPDATE_CHECK_INTERVAL, fetchWordlist } from './fetch-import.js';

export function wordlistFromMeta(m) {
  const wordlist = wrapWordlist({
    ...(m.type     ? { type: m.type }         : {}),
    dbKey:         m.dbKey || newDbKey(),
    icon:            m.icon || null,
    publisherId:     m.publisherId || null,
    name: m.name, url: m.url || null,
    enabled: !!m.enabled,
    populated: false,
    lastUpdated: m.lastUpdated || null,
    fetchedSize: m.fetchedSize || null,
    rescoreRules: m.rescoreRules || [],
    dirty: !!m.dirty,
    originalFilename: m.originalFilename || null,
    rawEntries: [],
    _loading: false,
  });
  compileRescoreRules(wordlist);
  return wordlist;
}

export function parseInto(wordlist, text, m) {
  wordlist.rawEntries = text ? parseWordlist(text) : [];
  // Set populated AFTER rawEntries (and here, not at wrapper-build): consumers
  // read it as "entries loaded," so a populated-but-empty window would race them.
  wordlist.populated = !!(m.populated || text || m.lastUpdated);
}

// Resolves when init() fully completes. The test bridge awaits this before
// driving the UI: `_db` (set early in openDB) goes non-null long before
// applyURL/renderAll, so a test gated on it alone races init's tail, which
// resets the tool stack and re-runs the first render over the test's own.
let _signalReady;
export const _ready = new Promise(r => { _signalReady = r; });

// Going on without the stored lists would show My Edits as empty, and the next edit
// would save it that way.
function orStopLoading(promise) {
  return promise.catch(async err => {
    console.error('reading the stored wordlists failed', err);
    await showAlert("Grawlix couldn't read your saved wordlists. Nothing has been changed. Reload to try again.");
    location.reload();
    return new Promise(() => {});
  });
}

export async function init() {
  if (SAMPLE) await seedSample();
  const storedSchema = Storage.schemaVersion();
  const hasOldData   = Storage.hasData();
  let schemaOk = true;   // false only if a needed migration couldn't run and the user declined reset
  if (hasOldData && storedSchema !== SCHEMA_VERSION) {
    schemaOk = canMigrate(storedSchema) && migrateLocalStorage(storedSchema);
    if (!schemaOk) {
      const reset = await showConfirm(
        `Grawlix's data format has changed since your last visit. The site may not work correctly until reset.`,
        { confirmText: 'Reset', cancelText: 'I\'ll take my chances' }
      );
      if (reset) {
        await orStopLoading(resetAllDataAndReload());
      }
    }
  }

  await orStopLoading(openDB());

  // Stamp only after BOTH phases (settings-blob pre-open, IDB-records here): a
  // stamp between them would let a crash strand half-migrated IDB records on the
  // new version, so neither idempotent phase re-runs to finish them next boot.
  if (schemaOk) {
    if (Number.isFinite(storedSchema) && storedSchema < SCHEMA_VERSION) await orStopLoading(migrateIdbRecords(storedSchema));
    if (storedSchema !== SCHEMA_VERSION) Storage.setSchemaVersion(SCHEMA_VERSION);
  }

  const meta = Storage.readMeta();
  let toParse = [];   // { wordlist, m } per source still owed a read + parse
  if (meta) {
    if (remapStoredUrls(meta)) Storage.writeMeta(meta);
    try {
      state.sources = meta.map(m => {
        const m2 = { ...m, dbKey: m.dbKey || newDbKey() };
        const wordlist = wordlistFromMeta(m2);
        toParse.push({ wordlist, m: m2 });
        return wordlist;
      });
    } catch { state.sources = defaultSources(); toParse = []; }
  } else {
    state.sources = defaultSources();
    persistMeta();
  }

  // Scope must land before the score ranges (the active range is keyed off the
  // restored scope) and before the first render (the selector + panel read
  // state.selected). Scope is localStorage-only, never the URL, so it's
  // independent of Router.applyURL below.
  restoreSelectedScope();
  ensureScoring();
  AppView.restoreScoreRange(restoreScoreRange());

  // Temporary, for previewing the themes balloon: ?balloon brings it back. Remove before merging.
  const replayBalloon = new URLSearchParams(location.search).has('balloon');
  if (replayBalloon) { history.replaceState(history.state, '', location.pathname); selectTheme(''); }
  Router.restoreTheme();
  tidyRatings().catch(err => console.error('tidying ratings failed', err));
  Router.applyURL();

  ensureEdits();
  propagateDefaults();

  // Post syncConfig before the wordlist text is read: the payload is final (rules
  // from propagateDefaults, scope from restoreSelectedScope) and the worker reads
  // its own text from IDB, so its build runs concurrently with the reads + parse
  // below. selfReady may now land before the first paint's run is registered; both
  // orderings settle via the ownedFreshScope mirror — see docs/worker-protocol.md.
  const workerReady = syncWorkerConfig(state.sources);

  // Commit the splash fade to the compositor before the synchronous parse below
  // blocks the main thread, else the logo reveal stalls mid-fade.
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

  // Only My Edits parses on main (it seeds edits + the legend); the worker reads every
  // other source's text from its own IDB. Derive `populated` from actual IDB presence, not a
  // surviving `lastUpdated`: localStorage (meta) and IndexedDB (text) evict independently, so a
  // list whose data the browser dropped must read as unpopulated, or the re-fetch gate below
  // trusts the stale flag and strands it on "No data" forever with no recovery.
  const dataKeys = new Set(await orStopLoading(idbGetAllKeys()));
  await orStopLoading(Promise.all(toParse.map(async ({ wordlist, m }) => {
    if (wordlist.type !== 'edits') { wordlist.populated = dataKeys.has('data_' + wordlist.dbKey); return; }
    const text = await Storage.readWordlist(m) ?? await idbGet('data_' + m.id);
    if (!wordlist.populated) parseInto(wordlist, text, m);   // else adoptStoredEdits has filled it with newer text
  })));

  await ratingsReady();

  AppView.show();
  Router.navigate();
  renderAll();

  // Ahead of workerReady, not after it: the corpus build is seconds of worker CPU that
  // none of the panel's own render needs, and a shared link's whole payload is the panel.
  // The splash deliberately stays up behind it (z-200 vs the panel's z-600) until the
  // build lands — it covers the still-empty table and its "0 entries" for exactly the
  // stretch those would read as a wrong answer rather than an unfinished one.
  Router.openPendingEntry();

  await Promise.all([firstPaint, workerReady]);

  try { await loadSyncTargets(); }
  catch (err) {
    console.error('loading the synced files failed', err);
    showToast('Couldn’t resume disk sync. Reload to try again.');
  }
  const { granted, prompt } = await partitionSyncPermissions();
  const isReturning = !!lsLoad('returningVisitor');
  lsSave('returningVisitor', '1');
  if (replayBalloon) lsDel('themesIntro');
  scheduleThemesIntro(isReturning);
  ThemeHelp.introduce();
  const newToolSlugs = pendingNewTools(isReturning);
  const revealNewTools = () => {
    if (!newToolSlugs.length) return;
    markToolsRevealed(newToolSlugs);
    NewToolsReveal.show(newToolSlugs.map(k => [k, TOOLS[k]]));
  };

  const _overlay = document.getElementById('splash-screen');
  if (prompt.length) {
    ReconnectSplash.show(prompt);
  } else if (_overlay) {
    _overlay.classList.add('done');
    afterTransition(_overlay, () => { _overlay.remove(); revealNewTools(); }, { property: 'opacity', timeout: 600 });
  } else {
    revealNewTools();
  }
  Promise.all(granted.map(activateSyncTarget)).catch(err => console.error('sync resume failed', err));

  bindEvents();
  syncHelp();
  requestPersistentStorage();
  checkForUpdates();
  checkWorkerAssets();
  setInterval(() => { checkForUpdates(); checkWorkerAssets(); }, UPDATE_CHECK_INTERVAL);

  state.sources
    .filter(l => l.url && !l.populated)
    .forEach(l => fetchWordlist(l, null, { silent: true }));

  _signalReady();
}

function defaultSources() {
  return WORDLIST_PUBLISHERS.map(t => {
    const wordlist = wrapWordlist({
      dbKey: newDbKey(),
      icon: t.icon ? { ...t.icon } : null,
      publisherId: t.id,
      name: t.name,
      url: t.url || null,
      enabled: false,
      populated: false,
      rawEntries: [],
      lastUpdated: null,
      _loading: false,
      rescoreRules: t.defaultRules ? JSON.parse(JSON.stringify(t.defaultRules)) : [],
    });
    compileRescoreRules(wordlist);
    return wordlist;
  });
}

// A stored dbKey scopes to that source even when disabled — disabled sources
// stay viewable when scoped to, so don't add an enabled guard here.
function restoreSelectedScope() {
  const stored = lsLoad('selectedScope');
  if (!stored || stored === MERGED_ID) return;
  const source = state.sources.find(w => w.dbKey === stored);
  if (source) state.selected = source;
}

// null (never-set / pre-default user) and a stored '' (deliberately cleared) must
// stay distinct: collapse them and everyone who cleared the filter silently gets
// the default forced back on.
function restoreScoreRange() {
  const dflt = defaultScoreRange();
  const stored = lsLoad('scoreRange');
  if (stored === null) return dflt;
  const trimmed = stored.trim();
  if (trimmed === '') return '';
  return parseRanges(trimmed) !== null ? trimmed : dflt;
}

// ─── First-boot defaults ───────────────────────────────────────────────────────

export function ensureEdits() {
  const edits = getEditsWordlist();
  if (edits) {
    if (!edits.icon) edits.icon = EDITS_ICON;
    // Older versions let My Edits be demoted or disabled, which silently drops edits
    // from the merge.
    if (state.sources[0] !== edits || !edits.enabled) {
      state.sources.splice(state.sources.indexOf(edits), 1);
      state.sources.unshift(edits);
      edits.enabled = true;
      sources$.bump();
      persistMeta();
    }
  } else {
    const newEdits = wrapWordlist({
      type: 'edits',
      dbKey: newDbKey(),
      icon: EDITS_ICON,
      name: 'My Edits',
      url: null,
      enabled: true,
      populated: true,
      rawEntries: [],
      lastUpdated: null,
      _loading: false,
      rescoreRules: editsLegend(),
    });
    compileRescoreRules(newEdits);
    state.sources.unshift(newEdits);
    sources$.bump();
    persistMeta();
  }
}

// Load tier labels from storage, or seed defaults on first boot.
function ensureScoring() {
  const stored = Storage.readScoring();
  if (stored && Array.isArray(stored.scoring)) {
    state.scoring = stored.scoring;
    state.scoringDirty = stored.dirty;
    return;
  }
  state.scoring = DEFAULT_SCORING.map(r => ({ ...r }));
  state.scoringDirty = false;
  persistScoring();
}
