'use strict';

// ─── Entry panel ───────────────────────────────────────────────────────────────

import { MERGED_ID, MERGED_NAME } from '../core/constants.js';
import { esc } from '../core/util.js';
import { hoverCapable } from '../core/platform.js';
import { displayOf, toNorm, buildUserWlEntry } from '../engine/norm.js';
import { entriesAtNorms } from '../engine/edit-plan.js';
import { state, getEditsWordlist } from '../data/state.js';
import { shownScope } from '../data/themes.js';
import { getTrashScore, getMergeMode } from '../data/serialize.js';
import { rescoreEntry, getRescoredByNorm, groupEntries } from '../engine/rescore.js';
import { buildScoreBadgeHTML, buildScoreCellHTML } from '../model/score-display.js';
import { showToast } from './toasts.js';
import { moveFocus, keepFocus } from './focus.js';
import { buildWordlistNameIconHTML } from './scope-selector.js';
import { buildTrashIconHTML } from './components.js';
import { LookupSection, STALE_GRACE_MS } from './lookup.js';
import { resolveEntryCanonical } from './canonical.js';
import { isRicher } from '../engine/canonical.js';
import { getEntriesScroller } from './rendering.js';
import {
  fetchWorkerEditSeed, fetchWorkerFamily, fetchWorkerWinners, fetchWorkerProvenance,
  fetchWorkerEditPlan, fetchWorkerSpaceOut, whenWorkerCommitted,
} from './pipeline-worker.js';
import { _navigate } from './entries-table.js';
import { ScorePicker, scopeIsEditable, ScoreCombo, optionForDigit, buildScoreOptions } from './score-picker.js';
import { SortMenu } from './entries-header.js';
import { GroupMorePopover } from './group-more-popover.js';

export function entryPanelSeedDebug() {
  return EntryPanel.seedDebug();
}

export function entryPanelProvenanceDebug() {
  return EntryPanel.provenanceDebug();
}

export function entryPanelFamilyDebug() {
  return EntryPanel.familyDebug();
}

// ─── Input helpers ────────────────────────────────────────────────────────────

function blockSemicolon(e) {
  if (!e.data?.includes(';')) return;
  e.preventDefault();
  const el = e.target;
  el.classList.remove('shake');
  void el.offsetWidth; // force reflow so re-triggering restarts the animation
  el.classList.add('shake');
  el.addEventListener('animationend', () => el.classList.remove('shake'), { once: true });
  showToast('Semicolons are not allowed');
}

// ─── Shared editor helpers ───────────────────────────────────────────────────

const editsAt = norm => entriesAtNorms(getEditsWordlist()?.rawEntries ?? [], [norm]).get(norm);

export function seedFromWinnerRow(row, winnerIsEdits, editsRows = editsAt(row.norm)) {
  let score = row.score;
  // Seed the score field from My Edits' RAW score, not the displayed effective:
  // the field edits raw, so seeding effective would re-rescore it on every save
  // and silently drift My Edits. A bare My Edits winner (display null, unified with
  // a foreign spelling) backs the row too, so fall back to it.
  if (winnerIsEdits) {
    const backing = editsRows.find(e => displayOf(e) === displayOf(row)) ?? editsRows.find(e => e.display == null);
    if (backing) score = backing.score;
  }
  return {
    entry: displayOf(row),
    score,
    comment: row.comment || '',
    norm: row.norm,
    display: row.display ?? null,
  };
}

function resolveScopedEntry(norm, display) {
  const wl = shownScope();
  if (wl === MERGED_ID) return null;
  const group = groupEntries(getRescoredByNorm(wl).get(norm));
  return group.find(e => (e.display ?? null) === (display ?? null))
      ?? group.find(e => e.display == null)
      ?? group[0] ?? null;
}

// The My Edits entry an edit/rescore should rewrite. When a row is owned only
// through a bare wildcard (display null, unified with a foreign spelling), feeding
// that rich spelling as the planner's "clicked" reads as no rename and silently
// leaves the bare behind as a concrete same-norm sibling — so rewrite the bare.
export function editBaselineFor(base, editsRows = editsAt(base.norm)) {
  const baseDisplay = base.display ?? base.norm;
  if (editsRows.some(e => displayOf(e) === baseDisplay)) return base;
  const bare = editsRows.find(e => e.display == null);
  return bare ? { norm: bare.norm, display: null, score: bare.score, comment: bare.comment ?? '' } : base;
}

// ─── EntryPanel ──────────────────────────────────────────────────────────────

export const EntryPanel = (() => {
  // How long a target must hold still before the panel starts network work. A click
  // or deep link is already settled; a walk step and a keystroke are scrub gestures,
  // where firing per target fans a few reference requests out into a few hundred.
  const OPEN_SETTLE_MS = 0;
  const WALK_SETTLE_MS = 200;
  const TYPING_SETTLE_MS = 600;
  const LOCAL_TIER_MS = 300;   // pair up prov + family so they cost one shift, not two

  let el = null;
  let scrim = null;
  let activeRow = null;
  let familyMembers = [];
  let familyEntry = null;
  let familyExpanded = false;
  let familyToken = 0;
  let famQueriesFired = 0;
  let famRetriesFired = 0;
  // No "applied" counter to pair with these: an un-ready reply is written too (see
  // renderFamily), so a count of writes wouldn't distinguish anything.
  function familyDebug() { return { famQueriesFired, famRetriesFired }; }
  let renameSuggestion = null;
  let renameSuggestionFor = null;
  let renameToken = 0;
  let renameTimer = null;
  let renameStandInTimer = null;
  let localTierOpen = false;
  let localTierToken = 0;
  let localTierTimer = null;
  // Non-null bounds the walk to a multi-select ({ members, index }); null is the
  // no-selection walk that steps the table cursor and shows the current family.
  let walkSelection = null;
  let walkToken = 0;
  // Field to re-focus after a walk step; null means don't steal focus — a view-first
  // open never focused a field, and forcing it would pop the mobile keyboard.
  let lastFocusField = null;
  // A fresh open selects the focused field's text (retype-a-score); a walk step only
  // focuses, so continuing to type in the same column doesn't wipe the value.
  let selectFieldOnFocus = true;
  let activeWlEntry = null;
  let activeSeed = null;
  let activeScroller = null;
  let activeMode = 'edit';
  let activeReadOnly = false;
  let stagedDelete = null;
  let stagedAdopt = false;
  // Monotonic token for an in-flight scoped-seed worker query; a re-open or close
  // bumps it so a late reply for a stale panel is dropped rather than re-seeding
  // the wrong row.
  let seedQueryToken = 0;
  let seedQueriesFired = 0;
  let seedWinnersApplied = 0;
  function seedDebug() { return { seedQueriesFired, seedWinnersApplied }; }
  // Last-good-until-refined: held across an in-flight query and replaced when a newer
  // reply lands, so the table/footer don't flash on a null (not-fresh) reply. Held only
  // while the query is for the SAME text; dropStaleBlocks clears it once the entry has
  // moved on.
  let provQueryToken = 0;
  let shippedProvRows = null;
  let provEntry = null;
  let provPending = false;
  let staleGraceTimer = null;
  let lastProvHTML = null;
  let lastNoteHTML = null;
  let provQueriesFired = 0;
  let provRepliesApplied = 0;
  let provRetriesFired = 0;
  function provenanceDebug() { return { provQueriesFired, provRepliesApplied, provRetriesFired }; }

  // The worker plans the edit; previewPlan reads this cache synchronously. The
  // STRUCTURAL plan depends only on entry text / mode / seed — never score or
  // comment (planEntryWrite folds those into upserts but never branches on them) —
  // so a score/comment keystroke re-renders from the cache + local vals with no
  // re-fetch. Held last-good so a null (not-fresh) reply doesn't flash the table.
  let planQueryToken = 0;
  let _cachedPlan = null;
  // The panel element focus is in or transitioning to. Tracked via capture-
  // phase blur (relatedTarget says where focus is *headed*) because an
  // edit-commit re-render runs in a microtask between blur and focusin, when
  // document.activeElement is transiently <body> — reading it then would
  // wrongly close the panel or clobber an input mid-tab.
  let focusEl = null;
  // The open panel rides the URL (?entry=…), so Back/Forward, reload, and shared
  // links all drive it. ownsHistoryEntry is true for any entry WE pushed — a fresh
  // open, or a Back/Forward that lands back on one (recognized by its history.state
  // tag). Closing those pops the entry; a cold deep link has nothing of ours behind
  // it, so it strips the param in place instead.
  let ownsHistoryEntry = false;
  let scoreCombo = null;
  let opener = null;   // { el, ringed }, what to refocus on close

  function ensureElement() {
    if (el) return el;
    scrim = document.createElement('div');
    scrim.id = 'entry-panel-backdrop';
    scrim.addEventListener('click', dismiss);
    document.body.appendChild(scrim);

    el = document.createElement('div');
    el.id = 'entry-panel';
    el.tabIndex = -1;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'entry-panel-title');
    el.addEventListener('click', e => {
      if (e.target.closest('.dialog-close-btn')) { dismiss(); return; }
      if (e.target.closest('.entry-panel-note-link')) { editExisting(); return; }
      if (e.target.closest('.entry-panel-suggest-link')) { applyRename(); return; }
      if (e.target.closest('.entry-panel-prov-untrash')) { toggleStagedAdopt(); return; }
      const trash = e.target.closest('.entry-panel-prov-trash');
      if (trash) { toggleStagedDelete(trash.dataset.norm, trash.dataset.display); return; }
      if (e.target.closest('.entry-panel-prev')) { walkPrev(); return; }
      if (e.target.closest('.entry-panel-next')) { walkNext(); return; }
      if (e.target.closest('.entry-family-more')) { expandFamily(); return; }
      const famItem = e.target.closest('.entry-family-item');
      if (famItem) { clickFamilyRow(+famItem.dataset.famIdx); return; }
      if (e.target.closest('.entry-panel-adopt-btn')) toggleStagedAdopt();
    });
    el.addEventListener('focus', e => {
      focusEl = e.target;
      const f = fieldNameOf(e.target);
      if (f) lastFocusField = f;
    }, true);
    el.addEventListener('blur', e => {
      focusEl = e.relatedTarget && el.contains(e.relatedTarget) ? e.relatedTarget : null;
    }, true);
    window.addEventListener('popstate', onPopState);
    document.body.appendChild(el);
    return el;
  }

  function routeValue() {
    // null in create mode: a not-yet-existing entry has nothing to name in the URL.
    if (!isOpen() || activeMode === 'create' || !activeWlEntry) return null;
    return displayOf(activeWlEntry);
  }

  // Reconcile the panel to the URL on Back/Forward. Idempotent on purpose — our own
  // close()→back() and the help-hash both fire popstate, and both must no-op here.
  function onPopState() {
    const value = new URLSearchParams(location.search).get('entry');
    if (!value) { if (isOpen()) { commitPending(); hideAndClear(); } return; }
    const norm = toNorm(value);
    if (isOpen() && activeWlEntry && activeWlEntry.norm === norm && displayOf(activeWlEntry) === value) return;
    openFromRoute({ norm, display: value });
  }

  function isOpen() { return el != null && el.classList.contains('open'); }

  // No history ops here: close() and the popstate reconcile both call this and
  // each handles history itself — touching it here would double up with close().
  function hideAndClear() {
    el.classList.remove('open');
    scrim.classList.remove('open');
    if (activeRow) activeRow.classList.remove('active');
    activeRow = null;
    activeWlEntry = null;
    activeSeed = null;
    activeScroller = null;
    activeMode = 'edit';
    activeReadOnly = false;
    focusEl = null;
    lastFocusField = null;
    walkSelection = null;
    stagedDelete = null;
    stagedAdopt = false;
    ownsHistoryEntry = false;
    scoreCombo = null;
    renameSuggestion = null;
    renameSuggestionFor = null;
    clearTimeout(renameTimer);
    renameTimer = null;
    clearTimeout(renameStandInTimer);
    renameStandInTimer = null;
    clearTimeout(localTierTimer);
    localTierTimer = null;
    localTierOpen = false;
    localTierToken++;
    seedQueryToken++;
    provQueryToken++;
    planQueryToken++;
    walkToken++;
    renameToken++;
    clearStaleGrace();
    setSeedPending(false);
    shippedProvRows = null;
    provEntry = null;
    provPending = false;
    familyMembers = [];
    familyEntry = null;
    lastProvHTML = null;
    lastNoteHTML = null;
    _cachedPlan = null;
    document.removeEventListener('keydown', onKeydown, true);
    setPageInert(false);
    if (opener?.el.isConnected) moveFocus(opener.el, opener.ringed);
    opener = null;
  }

  // Toasts, the scrim and dialogs sit outside header and main, so they stay usable.
  function setPageInert(on) {
    for (const part of document.querySelectorAll('body > header, body > main')) part.inert = on;
  }

  function rememberOpener() {
    const from = document.activeElement;
    // Refocusing a text field on a phone would bring its keyboard back up.
    const reopensKeyboard = !hoverCapable().matches && from.matches('input, textarea');
    opener = from === document.body || reopensKeyboard ? null : { el: from, ringed: from.matches(':focus-visible') };
  }

  function close() {
    if (!isOpen()) return;
    const owned = ownsHistoryEntry;
    hideAndClear();
    if (owned) history.back();
    else _navigate();
  }

  function hasUnsavedChanges() {
    if (!isOpen()) return false;
    if (stagedDelete || stagedAdopt) return true;
    const inp = el.querySelector('.entry-input');
    if (!inp || inp.disabled || activeReadOnly) return false;
    const vals = readNewValues();
    return activeMode === 'create' ? valuesValid(vals) : pendingWritesChange(vals);
  }

  // The gate every leave gesture shares — the scrim, the ✕, a Related-entry click.
  // hasUnsavedChanges is what makes an incomplete create leavable: it has nothing to
  // write, so it must not block the way a refused write does. The nudge is what keeps
  // a genuine refusal from reading as a dead click.
  function commitBeforeLeaving() {
    if (!hasUnsavedChanges()) return true;
    if (commitPending()) return true;
    nudgeFooter();
    return false;
  }

  // Wired to the scrim and to the ✕, which `app.css` swaps for a back arrow below
  // 1000px — a back arrow that discarded would contradict its own glyph. Hence the ✕
  // commits and only Cancel/Escape discard; re-pairing it with them breaks mobile.
  function dismiss() {
    if (commitBeforeLeaving()) close();
  }

  // The one write path behind every commit: Save/Enter, a walk step, a dismissal.
  // False means a pending edit CANNOT be written — invalid values, or a plan the
  // worker blocked — and the offending field has been focused; true means nothing is
  // pending any more, whether it wrote or there was nothing to write. It deliberately
  // never closes, because the callers end differently: submit() closes, a walk step
  // navigates, and Back has already left — which is also why Back can ignore a false
  // where the others must not. Folding close() in here would fire a second
  // history.back() on that already-completed pop.
  function commitPending() {
    if (activeReadOnly) return true;
    if (stagedDelete) {
      const scroller = activeScroller, target = stagedDelete;
      stagedDelete = null;
      scroller._onDeleteRow?.(target);
      return true;
    }
    const vals = readNewValues();
    if (activeMode === 'edit' && !stagedAdopt && !pendingWritesChange(vals)) return true;
    if (!valuesValid(vals)) {
      el.querySelector(vals.raw.length === 0 ? '.entry-input' : '.score-input')?.focus();
      return false;
    }
    if (saveBlocked()) { el.querySelector('.entry-input')?.focus(); return false; }
    const mode = stagedAdopt ? 'adopt' : activeMode;
    activeScroller._onSave?.(mode, mode === 'create' ? null : editBaselineFor(saveBaseline()), vals);
    syncWalkMember(vals);
    return true;
  }

  // A multi-select walk holds its members as an in-memory copy, so a commit has to
  // land on the one we're standing on or stepping back would repaint the stale value.
  function syncWalkMember({ raw, score, comment }) {
    const m = walkSelection?.members[walkSelection.index];
    if (m) { m.score = score; m.comment = comment; m.display = raw; m.norm = toNorm(raw); }
  }

  function nudgeFooter() {
    const foot = el.querySelector('.entry-panel-foot');
    if (!foot) return;
    foot.classList.remove('nudge');
    void foot.offsetWidth;   // reflow so a repeat click replays the animation
    foot.classList.add('nudge');
  }

  function containsFocus() {
    return isOpen() && focusEl !== null && el.contains(focusEl);
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      if (scoreCombo?.isOpen()) { e.preventDefault(); e.stopPropagation(); scoreCombo.close(); return; }
      e.preventDefault();
      close();
      return;
    }
    // Alt+Up/Down walk entries even with the tier list open: the combo claims only
    // the plain vertical arrows, so these never collide with it.
    if (activeMode !== 'create' && e.altKey) {
      if (e.key === 'ArrowUp')   { e.preventDefault(); walkPrev(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); walkNext(); return; }
    }
    // The exclusion defers to controls that own Enter: without it this capture-phase
    // handler would preempt the combobox's tier-pick and turn Enter on Cancel into a
    // save. Left over is the unfocused panel (a view-first open), where Enter saves
    // when dirty and closes when pristine.
    if (e.key === 'Enter' && !e.target.closest('input, textarea, select, button, a[href], [role="button"]')) {
      e.preventDefault();
      submitOrClose();
    }
  }

  // Reached only in an editable scope — a read-only foreign scope resolves its seed
  // locally before this. My Edits (editable, non-merged) still needs the worker: the
  // merge winner can be a higher-priority list main can't read without its corpus.
  // Merged seeds synchronously (clicked IS the winner); a route open has no clicked
  // row, so it asks the worker too.
  function needsWorkerSeed(clicked, route) {
    return route || (shownScope() !== MERGED_ID && clicked?.norm != null);
  }

  // The forced reflow is load-bearing: without it the add/remove of no-anim coalesces
  // into one style pass and the slide fires anyway. Removing it lets a later close slide.
  function revealModal(animate) {
    if (!animate) { el.classList.add('no-anim'); scrim.classList.add('no-anim'); }
    el.classList.add('open');
    scrim.classList.add('open');
    if (!animate) {
      void el.offsetWidth;
      el.classList.remove('no-anim');
      scrim.classList.remove('no-anim');
    }
  }

  // Set up the panel DOM + state for a target. Does NOT touch history — open()
  // and openFromRoute() wrap it and own that.
  // `focus` names the field to focus and select, or is null for a view-first open:
  // entry-cell clicks, navigation, and deep links pass null because auto-focusing
  // there only pops the mobile keyboard for what is really a read.
  function doOpen(wlEntry, rowEl, scroller, focus, mode,
                  { route = false, animate = true, selectField = true, settleMs = OPEN_SETTLE_MS } = {}) {
    selectFieldOnFocus = selectField;
    // The panel is modal — its scrim covers the page. Dismiss the other floating
    // surfaces (the z-600 popovers and the z-700 find bar) that would otherwise
    // float above the scrim and stay live.
    ScorePicker.close();
    SortMenu.close();
    GroupMorePopover.close();
    scroller?.closeFind?.({ refocus: false });
    const panel = ensureElement();
    if (!isOpen()) rememberOpener();
    if (activeRow) activeRow.classList.remove('active');
    activeMode = mode;
    activeReadOnly = mode === 'edit' && !scopeIsEditable();
    // Read-only shows the scoped list's own entry, not the merged winner. A route open
    // or Related click hands us some other list's row (or none), so rebuild from scope.
    if (activeReadOnly && wlEntry.wordlist !== shownScope()) {
      const scoped = resolveScopedEntry(wlEntry.norm, wlEntry.display ?? null);
      if (scoped) wlEntry = { ...scoped, wordlist: shownScope() };
    }
    activeWlEntry = wlEntry;
    activeRow = rowEl;
    activeScroller = scroller;
    if (rowEl) rowEl.classList.add('active');
    clearStaleGrace();
    setSeedPending(false);
    shippedProvRows = null;
    provEntry = null;
    provPending = false;
    familyMembers = [];
    familyEntry = null;
    _cachedPlan = null;
    lastNoteHTML = null;
    // Reset per-target state here, not only in close(): a route reopen (Back/Forward
    // or a deep link landing on a different entry) reuses the panel without closing,
    // so a stale staged delete or focus ref from the previous target must clear here.
    stagedAdopt = false;
    stagedDelete = null;
    focusEl = null;
    // Cleared before the render below, which now paints this: a reused panel would
    // otherwise open the new entry showing the previous one's suggestion.
    renameSuggestion = null;
    renameSuggestionFor = null;

    // Seed from the clicked row: in the merged view it IS the merge winner; an editable
    // scoped view (or a route open) holds no winner, refined below from the worker.
    const seed = seedFromWinnerRow(wlEntry, getEditsWordlist() != null && wlEntry.wordlist === getEditsWordlist());

    keepFocus(panel, () => { panel.innerHTML = renderHTML(wlEntry, seed); });
    lastProvHTML = provWrapHTML();
    lastNoteHTML = renderNotesHTML();
    revealModal(animate);
    wireFields(settleMs);
    armLocalTier(
      renderFamily(activeWlEntry.norm, activeWlEntry.display ?? null),
      fireInitialProvenanceQuery(seed.entry),
    );
    refreshRenameSuggestion(activeWlEntry.display ?? activeWlEntry.norm, settleMs);
    updateNav();

    if (!activeReadOnly && needsWorkerSeed(wlEntry, route)) refineScopedSeed(wlEntry, focus, route);

    if (focus && !activeReadOnly) focusSeedField(focus);
    const at = document.activeElement;
    if (!panel.contains(at) || at.disabled) panel.focus({ preventScroll: true });
    setPageInert(true);

    document.addEventListener('keydown', onKeydown, true);
  }

  function open(wlEntry, rowEl, scroller, focus = 'score', mode = 'edit', selectField = true) {
    const reopening = isOpen();
    // A fresh open starts a fresh walk; walkTo() reseeds without coming through here.
    // The bump cancels an in-flight openSelectionWalk, whose reply would reopen over this.
    walkSelection = null;
    walkToken++;
    lastFocusField = null;
    doOpen(wlEntry, rowEl, scroller, focus, mode, { selectField });
    if (reopening) _navigate();
    else {
      ownsHistoryEntry = true;
      _navigate({ push: true });
      // Tag the pushed entry so a Back/Forward that later lands back on it knows we
      // own it and closes by popping — untagged, the re-entered panel would strip
      // its param instead, lighting the Forward button on one close but not the next.
      history.replaceState({ ...history.state, entryPanel: true }, '');
    }
  }

  // Open from the URL (deep link, or Back/Forward into an entry): synthesize a
  // target, let the worker seed it, and DON'T navigate — the URL is already there.
  function openFromRoute({ norm, display }, { animate = true } = {}) {
    walkSelection = null;
    lastFocusField = null;
    // A value equal to its own norm is a bare entry rendered as the norm; seed it
    // as bare (display null) so the worker's bare fallback resolves the winner.
    const seedDisplay = display === norm ? null : display;
    doOpen({ norm, display: seedDisplay, score: '', comment: '', wordlist: null },
      null, getEntriesScroller(), null, 'edit', { route: true, animate });
    // Tagged → an entry we pushed (Back/Forward re-entered it), ours to pop on close.
    // Untagged → a cold deep link with nothing of ours behind it, so close strips.
    ownsHistoryEntry = !!history.state?.entryPanel;
    activeScroller?.revealRouteEntry({ norm, display: seedDisplay });
  }

  // The seed is a correctness input — a save writes FROM it into My Edits — so the
  // fields stay disabled until the worker's winner refines the placeholder; a save
  // against the un-refined scoped value would be wrong. A null reply (stale/disabled
  // scope) keeps the clicked placeholder.
  function refineScopedSeed(clicked, focus, route = false) {
    const token = ++seedQueryToken;
    seedQueriesFired++;
    setFieldsDisabled(true);
    const stale = () => token !== seedQueryToken || !isOpen() || activeWlEntry !== clicked;
    const ask = () => fetchWorkerEditSeed(clicked.norm, clicked.display ?? null, route);
    const apply = winner => {
      setSeedPending(false);
      // Re-enable before applySeedToFields: focus/select no-op on a disabled input,
      // so deferring this until after would drop the score-cell auto-focus.
      setFieldsDisabled(false);
      if (winner) {
        const src = state.sources.find(s => s.dbKey === winner.sourceId) || null;
        const row = { ...winner, wordlist: src };
        activeSeed = seedFromWinnerRow(row, src != null && src === getEditsWordlist());
        applySeedToFields(activeSeed, focus);
        seedWinnersApplied++;
      }
      refreshSaveEnabled();
    };
    return (async () => {
      for (;;) {
        const { winner, ready } = await ask();
        if (stale()) return;
        // Un-ready means the corpus was mid-build (a deep link opens ahead of it), not
        // that the entry is absent. Applying it would enable the fields over a blank
        // seed, and one save would write that blank over the entry's real score.
        if (ready) { apply(winner); return; }
        // Armed only once un-ready is *known*: on a warm corpus the reply lands in a few
        // ms, and arming before asking would flash the shimmer on every ordinary open.
        setSeedPending(true);
        // Loops rather than retrying once, because whenWorkerCommitted gives up after its
        // own timeout and a build legitimately outruns that on a large corpus or a slow
        // phone. Bounded by the panel: stale() ends it on close or on a newer query, so
        // a wedged worker leaves the panel readable and un-saveable instead of enabling
        // fields over a blank it never resolved.
        await whenWorkerCommitted();
        if (stale()) return;
      }
    })();
  }

  function setSeedPending(pending) {
    el?.classList.toggle('seed-pending', pending);
  }

  function setFieldsDisabled(disabled) {
    // The combo toggle rides the same gate as the score field it opens: left live, it
    // offers a tier pick that the arriving seed then silently overwrites.
    for (const sel of ['.entry-input', '.score-input', '.comment-input', '.entry-panel-save', '.score-combo-toggle']) {
      const node = el?.querySelector(sel);
      if (node) node.disabled = disabled;
    }
    if (disabled) scoreCombo?.close();
  }

  function applySeedToFields(seed, focus) {
    const entryInp = el.querySelector('.entry-input');
    const scoreInp = el.querySelector('.score-input');
    const commentInp = el.querySelector('.comment-input');
    if (entryInp) entryInp.value = seed.entry;
    if (scoreInp) scoreInp.value = seed.score;
    if (commentInp) commentInp.value = seed.comment;
    LookupSection.setEntry(seed.entry);
    firePlanQuery();   // the refined winner is the new `clicked` baseline
    renderProvWrap();
    refreshSaveEnabled();
    updateModeLabels();
    // The seed sets the score field directly (no `input` event), so the Related-
    // entries anchor won't pick it up on its own — push the seeded score in.
    refreshFamilyScore();
    if (focus) focusSeedField(focus);
  }

  function focusSeedField(focus) {
    const sel = focus === 'entry'   ? '.entry-input'
              : focus === 'comment' ? '.comment-input'
              : '.score-input';
    const input = el?.querySelector(sel);
    // preventScroll: focus-into-view has nothing to do but yank the page when the
    // mobile keyboard opens.
    input?.focus({ preventScroll: true });
    if (selectFieldOnFocus) input?.select();
    // Land a caret at the end (typing appends) rather than whatever the focus left —
    // number inputs reject setSelectionRange, so guard on type.
    else if (input && input.type !== 'number') input.setSelectionRange(input.value.length, input.value.length);
  }

  function openForCreate(entryStr, scroller) {
    open(buildUserWlEntry(entryStr, '', ''), null, scroller, 'entry', 'create');
  }

  function renderFooterHTML(entryText) {
    if (activeReadOnly) return `<button class="entry-panel-close" type="button">Close</button>`;
    return `<span class="entry-panel-adopt"></span>`
      + `<button class="entry-panel-close" type="button">Close</button>`
      + `<button class="entry-panel-cancel" type="button">Cancel</button>`
      + `<button class="entry-panel-save" type="button">${esc(saveLabel(entryText))}</button>`;
  }

  function renderProvenanceTableHTML() {
    const table = renderProvenanceRowsHTML(applyPreviewOverlay(buildBaseRows()));
    if (!table) return '';
    return `<div class="lookup-sec"><div class="lookup-sec-head">Appears in</div>${table}</div>`;
  }

  function buildBaseRows() {
    const edits = getEditsWordlist();
    const rows = [];
    for (const { sourceId, enabled, winner, entry } of (shippedProvRows ?? [])) {
      const wordlist = state.sources.find(s => s.dbKey === sourceId);
      if (!wordlist) continue;
      rows.push({ wordlist, entry, enabled, winner, isEdits: wordlist === edits, saved: true });
    }
    return rows;
  }

  // Gate for the preview overlay and the Save button — both need a valid score.
  // Distinct from hasEditToPlan, the score-free gate for the plan fetch and the
  // duplicate-block note: the block is structural, so it must surface from a typed
  // entry before any score exists.
  function planGuardsPass() {
    const inp = el.querySelector('.entry-input');
    if (!inp || inp.disabled || stagedDelete || activeReadOnly) return false;
    const vals = readNewValues();
    if (!valuesValid(vals)) return false;
    if (activeMode === 'edit' && !stagedAdopt && !pendingWritesChange(vals)) return false;
    return true;
  }

  function previewPlan() {
    return planGuardsPass() ? _cachedPlan : null;
  }

  // Fetch gate. Deliberately broader than the display gate: it does NOT check
  // pendingWritesChange, so the plan is cached at open and ready the instant a
  // score-only change (or adopt staging) makes the edit displayable — neither fires
  // firePlanQuery, and the structural plan is identical whether or not values changed.
  function hasEditToPlan() {
    const inp = el.querySelector('.entry-input');
    if (!inp || inp.disabled || stagedDelete || activeReadOnly) return false;
    return !!readNewValues().raw;
  }

  // Must fire on every input to the structural plan: open, reset, entry-text edit,
  // staged-delete toggle, AND seed refine (the refined winner changes `clicked`). NOT
  // score/comment/adopt — those re-render from the cached plan (see _cachedPlan).
  function firePlanQuery() {
    const token = ++planQueryToken;
    if (!hasEditToPlan()) { _cachedPlan = null; return; }
    const vals = readNewValues();
    const clicked = activeMode === 'edit' ? editBaselineFor(saveBaseline()) : null;
    const typed = { raw: vals.raw, score: isNaN(vals.score) ? 0 : vals.score, comment: vals.comment };
    fetchWorkerEditPlan({ mode: activeMode, clicked, typed, trashScore: getTrashScore() })
      .then(plan => {
        if (token !== planQueryToken || !isOpen()) return;
        if (plan == null) return;   // not-fresh/timeout: keep last-good
        _cachedPlan = plan;
        renderProvWrap();
        refreshSaveEnabled();
      });
  }

  function applyPreviewOverlay(rows) {
    const edits = getEditsWordlist();
    if (!edits) return rows;
    if (stagedDelete) {
      const i = rows.findIndex(r => r.isEdits && r.entry.norm === stagedDelete.norm && displayOf(r.entry) === stagedDelete.display);
      if (i >= 0) rows[i] = { ...rows[i], diff: 'deleted', isStaged: true };
      return rows;
    }
    const plan = previewPlan();
    if (!plan || plan.blockedReason) return rows;
    const vals = readNewValues();
    const extras = [];
    for (const d of plan.deletes) {
      const i = rows.findIndex(r => r.isEdits && r.entry.norm === d.norm && displayOf(r.entry) === d.display && r.diff !== 'deleted');
      if (i >= 0) { rows[i] = { ...rows[i], diff: 'deleted' }; continue; }
      const orig = edits.rawEntries.find(e => e.norm === d.norm && displayOf(e) === d.display);
      if (orig) {
        const eff = rescoreEntry(orig, edits.rescoreRules);
        extras.push({ wordlist: edits, entry: { norm: orig.norm, display: orig.display ?? null, score: eff, rawScore: orig.score, comment: orig.comment || '' }, enabled: true, isEdits: true, saved: true, diff: 'deleted' });
      }
    }
    const p = plan.primary;
    const effective = rescoreEntry({ norm: p.norm, display: p.display, score: vals.score }, edits.rescoreRules);
    const entry = { norm: p.norm, display: p.display, score: effective, rawScore: vals.score, comment: vals.comment };
    const i = rows.findIndex(r => r.isEdits && r.entry.norm === p.norm && displayOf(r.entry) === (p.display ?? p.norm) && r.diff !== 'deleted');
    let primaryIdx;
    if (i >= 0) { rows[i] = { wordlist: edits, entry, enabled: true, isEdits: true, saved: true, diff: 'changed', adoptStaged: stagedAdopt }; primaryIdx = i; }
    else { rows.unshift({ wordlist: edits, entry, enabled: true, isEdits: true, saved: false, diff: 'added', adoptStaged: stagedAdopt }); primaryIdx = 0; }
    for (const n of plan.notes) {
      const eff = rescoreEntry(n, edits.rescoreRules);
      extras.push({ wordlist: edits, entry: { norm: n.norm, display: n.display, score: eff, rawScore: n.score, comment: n.comment || '' }, enabled: true, isEdits: true, saved: false, diff: 'added' });
    }
    if (extras.length) rows.splice(primaryIdx + 1, 0, ...extras);
    return rows;
  }

  // Gated on the fetched plan, NOT previewPlan (as saveBlocked/the preview are):
  // the duplicate block is structural, so it must show before a score is typed;
  // previewPlan would re-couple it to the score field being valid.
  function renderNotesHTML() {
    if (!hasEditToPlan()) return '';
    const link = '<button type="button" class="entry-panel-note-link">Edit it instead.</button>';
    const note = lead => `<div class="entry-panel-note">${lead} ${link}</div>`;
    // Both notes read the same and look the same — they say the same helpful thing, and
    // the Save button already carries the one difference (My Edits' own duplicate is the
    // only one that can't be added). Styling the save-gate twice would be the tell that
    // isn't needed, and would make the common, perfectly fine case look like a fault.
    if (_cachedPlan?.blockedReason === 'exists') return note('That entry already exists.');
    // The entry is on some other wordlist, where adding it is legitimate (that's an
    // override). Named when the merged spelling differs from what's typed — that's the
    // case worth reading, and the reason to jump rather than add a rival spelling.
    const existing = _cachedPlan?.existing;
    if (!existing) return '';
    const rendered = existing.display ?? existing.norm;
    const typed = _cachedPlan.primary.display ?? _cachedPlan.primary.norm;
    return note(rendered === typed ? 'That entry already exists.' : `${esc(rendered)} already exists.`);
  }

  // Pass the backing row's full seed, not just {norm, display}: seedFromWinnerRow
  // re-derives the score from rawEntries but not the comment, so a partial seed
  // would silently blank a commented entry's comment field.
  function editExisting() {
    if (_cachedPlan?.blockedReason !== 'exists') { editExistingElsewhere(); return; }
    const edits = getEditsWordlist();
    if (!edits) return;
    const { norm, display } = _cachedPlan.primary;
    const rendered = display ?? norm;
    const backing = edits.rawEntries.find(e => e.norm === norm && displayOf(e) === rendered)
                 ?? edits.rawEntries.find(e => e.norm === norm && e.display == null);
    if (!backing) return;
    open({ norm: backing.norm, display: backing.display ?? null, score: backing.score,
           comment: backing.comment ?? '', wordlist: edits },
      null, activeScroller, null, 'edit');
  }

  // Mirror saveEdit's no-op check so an untouched panel shows no preview row.
  function pendingWritesChange({ raw, score, comment }) {
    const base = saveBaseline();
    const baseDisplay = base.display ?? base.norm;
    return !(base.norm === toNorm(raw) && baseDisplay === raw
      && base.score === score && (base.comment ?? '') === comment);
  }

  function winnerTitle(wordlist) {
    const why = wordlist.type === 'edits' ? 'your edit'
      : getMergeMode() !== 'first' ? `${getMergeMode()} score`
      : 'first list with this entry';
    return `Used in ${MERGED_NAME}: ${why}`;
  }

  function renderProvenanceRowsHTML(rows) {
    if (!rows.length) return '';
    const adoptLabel = `Don't ${adoptWillReplace() ? 'update' : 'add to'} My Edits`;
    // The flags describe the saved merge, which a pending edit is about to change.
    const markWinners = !rows.some(r => r.diff);
    const body = rows.map(({ wordlist, entry, enabled, winner, diff, saved, isEdits, isStaged, adoptStaged }) => {
      const isScopedRow = activeReadOnly && wordlist === shownScope();
      const disabled = wordlist ? wordlist.enabled === false : enabled === false;
      const cls = ['entry-panel-prov-row'];
      if (disabled && !isScopedRow) cls.push('entry-panel-prov-row--disabled');
      if (diff) cls.push(`entry-panel-prov-row--${diff}`);
      // Read-only scope: keep the scoped list's own row at full strength as the focus
      // and recede the rest (same dim as a disabled row / an out-of-scope Source icon).
      if (activeReadOnly && !isScopedRow) cls.push('entry-panel-prov-row--muted');
      const comment = entry.comment || '';
      const label = isStaged ? 'Restore this edit' : 'Delete this edit';
      // A rename's predicted-delete row (diff 'deleted', not user-staged) gets no
      // trash — only a genuinely saved row, or the staged-delete row to restore it.
      const trash = activeReadOnly ? '' : adoptStaged
        ? `<button class="entry-panel-prov-trash entry-panel-prov-untrash" type="button"`
          + ` title="${adoptLabel}" aria-label="${adoptLabel}">${buildTrashIconHTML()}</button>`
        : saved && isEdits && (diff !== 'deleted' || isStaged)
        ? `<button class="entry-panel-prov-trash${isStaged ? ' staged' : ''}" type="button"`
          + ` data-norm="${esc(entry.norm)}" data-display="${esc(displayOf(entry))}"`
          + ` title="${label}" aria-label="${label}">${buildTrashIconHTML()}</button>`
        : '';
      const mark = markWinners && winner
        ? `<span class="entry-panel-prov-winner" title="${esc(winnerTitle(wordlist))}" aria-label="${esc(winnerTitle(wordlist))}">▸</span>`
        : '';
      return `<tr class="${cls.join(' ')}" role="row">`
        + `<td class="entry-panel-prov-mark" role="cell">${mark}</td>`
        + `<td class="entry-panel-prov-entry" role="cell" data-text="${esc(displayOf(entry))}">${esc(displayOf(entry))}</td>`
        + `<td class="entry-panel-prov-score" role="cell">${buildScoreCellHTML(entry, true)}</td>`
        + `<td class="entry-panel-prov-comment" role="cell"${comment ? ` title="${esc(comment)}"` : ''}>${esc(comment)}</td>`
        + `<td class="entry-panel-prov-source" role="cell">${buildWordlistNameIconHTML(wordlist, { bold: false })}</td>`
        + `<td class="entry-panel-prov-action" role="cell">${trash}</td>`
        + `</tr>`;
    }).join('');
    // Invisible stand-ins hold the ▸ and trash columns at full width, so staging an
    // edit (which hides the ▸s and adds a trash) doesn't shift the other columns.
    const reserveTrash = activeReadOnly ? ''
      : `<span class="entry-panel-prov-trash-reserve entry-panel-prov-reserve" aria-hidden="true">${buildTrashIconHTML()}</span>`;
    return `<table class="entry-panel-prov" role="table">`
      + `<thead role="rowgroup"><tr role="row">`
      + `<th class="entry-panel-prov-mark" role="columnheader"><span class="entry-panel-prov-winner entry-panel-prov-reserve" aria-hidden="true">▸</span></th>`
      + `<th class="entry-panel-prov-entry" role="columnheader">Entry</th>`
      + `<th class="entry-panel-prov-score" role="columnheader">Score</th>`
      + `<th class="entry-panel-prov-comment" role="columnheader">Comment</th>`
      + `<th class="entry-panel-prov-source" role="columnheader">Source</th>`
      + `<th class="entry-panel-prov-action" role="columnheader">${reserveTrash}</th>`
      + `</tr></thead>`
      + `<tbody role="rowgroup">${body}</tbody>`
      + `</table>`;
  }

  function toggleStagedDelete(norm, display) {
    const same = stagedDelete && stagedDelete.norm === norm && stagedDelete.display === display;
    stagedDelete = same ? null : { norm, display };
    setInputsDisabled(!!stagedDelete);
    firePlanQuery();   // staging/unstaging flips hasEditToPlan
    refreshSaveEnabled();
    renderProvWrap();
    updateModeLabels();
  }

  function toggleStagedAdopt() {
    stagedAdopt = !stagedAdopt;
    renderProvWrap();   // the plan is already cached (fetched at open); just re-show it
    refreshSaveEnabled();
  }

  function unstageAdopt() { stagedAdopt = false; }

  function adoptWillReplace() {
    const base = saveBaseline();
    return !!getEditsWordlist()?.rawEntries.some(e => e.norm === base.norm && e.display == null);
  }

  function adoptable() {
    if (activeMode !== 'edit' || stagedDelete || activeReadOnly) return false;
    const edits = getEditsWordlist();
    if (!edits) return false;
    const inp = el?.querySelector('.entry-input');
    if (!inp || inp.disabled) return false;
    const vals = readNewValues();
    if (!valuesValid(vals) || pendingWritesChange(vals)) return false;
    const base = saveBaseline();
    const display = base.display ?? base.norm;
    return !edits.rawEntries.some(e => e.norm === base.norm && displayOf(e) === display);
  }

  function refreshAdoptLink() {
    const slot = el?.querySelector('.entry-panel-adopt');
    if (!slot) return;
    slot.innerHTML = adoptable() && !stagedAdopt
      ? `<button class="entry-panel-adopt-btn" type="button">`
        + `${esc(adoptWillReplace() ? 'Update My Edits' : 'Add to My Edits')}</button>`
      : '';
  }

  function setInputsDisabled(disabled) {
    for (const sel of ['.entry-input', '.score-input', '.comment-input']) {
      const node = el?.querySelector(sel);
      if (node) node.disabled = disabled;
    }
    if (disabled) scoreCombo?.close();
  }

  function renderHTML(wlEntry, seedOverride) {
    const seed = activeSeed = seedOverride
      ?? seedFromWinnerRow(wlEntry, getEditsWordlist() != null && wlEntry.wordlist === getEditsWordlist());
    const ro = activeReadOnly ? ' readonly' : '';
    return `
      <div class="entry-panel-header">
        <button class="dialog-close-btn" type="button" aria-label="Close">
          <span class="entry-panel-close-x" aria-hidden="true">✕</span>
          <span class="entry-panel-close-back" aria-hidden="true">←</span>
        </button>
        <div class="entry-panel-titlerow">
          <div id="entry-panel-title" class="entry-panel-title">${esc(headerText(seed.entry))}</div>
          ${renderNavHTML()}
        </div>
      </div>
      <div class="entry-panel-body">
        <div class="entry-panel-fields">
          <label for="entry-panel-entry">Entry</label>
          <input id="entry-panel-entry" class="entry-input" type="text" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(seed.entry)}"${ro}>
          <div class="entry-panel-note-slot">${activeReadOnly ? '' : renderNotesHTML()}</div>
          <div class="entry-panel-suggest-slot">${renderRenameHTML()}</div>
          <label for="entry-panel-score">Score</label>
          <div class="entry-panel-score-row">
            <div class="score-combo">
              <input id="entry-panel-score" class="score-input" type="number" min="0" value="${seed.score}"
                role="combobox" aria-expanded="false" aria-controls="entry-panel-score-list" aria-autocomplete="list" autocomplete="off"${ro}>
              ${ro ? '' : `<button type="button" class="score-combo-toggle" tabindex="-1" aria-expanded="false" aria-controls="entry-panel-score-list" aria-label="Show score tiers"><svg class="score-combo-chevron" width="8" height="5" aria-hidden="true"><use href="#icon-arrow"/></svg></button>`}
              <ul id="entry-panel-score-list" class="score-listbox score-combo-list" role="listbox" aria-label="Score tiers" hidden></ul>
            </div>
            <span class="entry-panel-length"><span class="entry-panel-length-label">Length</span><span class="entry-panel-length-value">${toNorm(seed.entry).length}</span></span>
          </div>
          <label for="entry-panel-comment">Comment</label>
          <input id="entry-panel-comment" class="comment-input" type="text" value="${esc(seed.comment)}"${ro}>
        </div>
        <div class="entry-panel-async"><div class="entry-panel-prov-wrap">${provWrapHTML()}</div></div>
        <div class="entry-panel-async"><div class="entry-panel-family"></div></div>
        <div class="entry-panel-async"><div class="entry-panel-lookup"></div></div>
      </div>
      <div class="entry-panel-foot">${renderFooterHTML(seed.entry)}</div>`;
  }

  function renderNavHTML() {
    if (activeMode === 'create') return '';
    const caret = up => `<svg class="entry-walk-caret${up ? ' entry-walk-caret--up' : ''}" viewBox="0 0 8 5" aria-hidden="true"><use href="#icon-chevron"/></svg>`;
    return `<div class="entry-panel-nav">
      <button class="entry-panel-prev" type="button" aria-label="Previous entry" title="Previous entry (Alt+↑)">${caret(true)}</button>
      <span class="entry-panel-walkpos" aria-live="polite"></span>
      <button class="entry-panel-next" type="button" aria-label="Next entry" title="Next entry (Alt+↓)">${caret(false)}</button>
    </div>`;
  }

  // Entry text is passed in, not read from `.entry-input`: during renderHTML `el`
  // still holds the previous panel's input, which would mis-flag a fresh open.
  function isRenaming(entryText) {
    if (activeMode !== 'edit') return false;
    const raw = entryText.trim();
    const seed = activeSeed;
    return !!(seed && raw && (toNorm(raw) !== seed.norm || raw !== (seed.display ?? seed.norm)));
  }

  function entryInputValue() {
    const inp = el && el.querySelector('.entry-input');
    return inp ? inp.value : '';
  }

  function headerText(entryText, changed = false) {
    if (activeReadOnly) return 'View entry (read-only)';
    if (stagedDelete) return 'Delete entry';
    if (activeMode === 'create') return 'Add entry';
    if (isRenaming(entryText)) return 'Rename entry';
    return changed ? 'Edit entry' : 'View entry';
  }

  function saveLabel(entryText) {
    if (stagedDelete) return 'Delete';
    if (activeMode === 'create') return 'Add';
    return isRenaming(entryText) ? 'Rename' : 'Save';
  }

  function updateModeLabels() {
    const entryText = entryInputValue();
    const t = el && el.querySelector('.entry-panel-title');
    if (t) t.textContent = headerText(entryText, pendingWritesChange(readNewValues()));
    const s = el && el.querySelector('.entry-panel-save');
    if (s) s.textContent = saveLabel(entryText);
  }

  // `resetInputs: true` re-renders the inputs too (when the user isn't mid-edit);
  // the default leaves them alone so an edit-commit (e.g. tabbing from score to
  // comment) preserves focus and the just-typed value.
  function refresh({ resetInputs = false, skipExistsCheck = false } = {}) {
    if (!isOpen()) return;
    // rebindEntry already proved the entry is in the result (it re-anchored to it),
    // and post-flip resultHasEntry can't re-confirm a re-bound entry whose display
    // differs from the run's rebindQuery (no local corpus to fall back on) — so it
    // would wrongly return false and skip the provenance refresh (a deleted-edit
    // revert then keeps the stale provenance). Skip the re-check on a fresh rebind.
    if (!skipExistsCheck && !activeScroller.resultHasEntry(activeWlEntry)) return;
    if (resetInputs) {
      el.innerHTML = renderHTML(activeWlEntry);
      lastProvHTML = provWrapHTML();
      lastNoteHTML = renderNotesHTML();
      wireFields();
      setSeedPending(false);   // new inputs cancel the seed lookup that would have cleared it
      const inp = el.querySelector('.entry-input');
      armLocalTier(
        renderFamily(activeWlEntry.norm, activeWlEntry.display ?? null),
        fireProvenanceQuery('', inp ? inp.value : ''),
      );
      refreshRenameSuggestion(activeWlEntry.display ?? activeWlEntry.norm, OPEN_SETTLE_MS);
      updateNav();
      return;
    }
    refreshDynamicBits();
  }

  function refreshDynamicBits() {
    if (!isOpen()) return;
    const inp = el.querySelector('.entry-input');
    const typed = inp ? inp.value : '';
    const norm = toNorm(typed);
    armStaleGrace();
    fireProvenanceQuery(typed, typed);
    renderFamily(norm, typed);
    refreshRenameSuggestion(typed);
    renderProvWrap();
    updateModeLabels();
    updateLengthDisplay(norm.length);
  }

  function updateLengthDisplay(len) {
    const valEl = el?.querySelector('.entry-panel-length-value');
    if (valEl) valEl.textContent = String(len);
  }

  function provWrapHTML() {
    return provPending ? provSkeletonHTML() : renderProvenanceTableHTML();
  }

  function provSkeletonHTML() {
    return `<div class="lookup-sec entry-panel-prov-skel"><div class="lookup-sec-head">Appears in</div>`
      + `<div class="skeleton-bar"></div><div class="skeleton-bar"></div><div class="skeleton-bar"></div></div>`;
  }

  // The note lives above the Score field, clear of the score combo's drop zone —
  // in the body it sat under the open combo and its Edit-it link was unclickable.
  function renderNoteSlot() {
    if (!isOpen()) return;
    const slot = el.querySelector('.entry-panel-note-slot');
    if (!slot) return;
    const html = renderNotesHTML();
    if (html === lastNoteHTML) return;
    const had = !!lastNoteHTML;
    lastNoteHTML = html;
    slot.innerHTML = html;
    // The hint below is suppressed while a note shows, so its slot has to follow the
    // note's async arrival — the plan routinely lands after the rename suggestion did.
    if (had !== !!html) renderRenameSlot();
  }

  // Skip the rewrite when the markup is unchanged. An identical rewrite still
  // detaches the trash node, and a detach between a click's mousedown and mouseup
  // makes the browser fire no click at all — silently dropping the staged-delete
  // toggle when an async reply (a plan/prov fetch) lands mid-click.
  //
  // The reveal is asserted on EVERY pass, outside that memo (mirroring paintFamily),
  // because it lives in DOM state the memo doesn't track: `revealed` on the async
  // wrapper, which any re-render of the panel shell drops. A re-bind re-render
  // (refresh({resetInputs: true})) paints already-shipped rows inline into a fresh,
  // collapsed wrapper, so the re-fired query's identical markup hit the memo and
  // returned before revealing — a fully rendered Appears-in table at 0fr/opacity 0.
  // revealBlock is idempotent and self-correcting (it un-reveals an empty block),
  // so calling it on an unchanged block costs a classList check.
  function renderProvWrap() {
    if (!isOpen()) return;
    renderNoteSlot();
    if (!localTierOpen) return;
    const provEl = el.querySelector('.entry-panel-prov-wrap');
    if (!provEl) return;
    const html = provWrapHTML();
    if (html !== lastProvHTML) {
      lastProvHTML = html;
      provEl.innerHTML = html;
    }
    revealBlock(provEl);
  }

  function armLocalTier(...replies) {
    const token = ++localTierToken;
    localTierOpen = false;
    clearTimeout(localTierTimer);
    localTierTimer = setTimeout(() => liftLocalTier(token), LOCAL_TIER_MS);
    Promise.allSettled(replies).then(() => liftLocalTier(token));
  }

  function liftLocalTier(token) {
    if (token !== localTierToken || localTierOpen || !isOpen()) return;
    clearTimeout(localTierTimer);
    localTierOpen = true;
    renderProvWrap();
    paintFamily();
  }

  function armStaleGrace() {
    if (staleGraceTimer) return;   // not per-keystroke, for LookupSection.armStale's reason
    staleGraceTimer = setTimeout(dropStaleBlocks, STALE_GRACE_MS);
  }

  function clearStaleGrace() {
    clearTimeout(staleGraceTimer);
    staleGraceTimer = null;
  }

  // Keyed on the queried text, not on whether the newest query has replied: an
  // un-ready reply for the SAME text must keep its last-good render, and only a text
  // change makes what's on screen describe something else.
  function dropStaleBlocks() {
    staleGraceTimer = null;
    if (!isOpen()) return;
    const typed = entryInputValue();
    let dropped = false;
    if (shippedProvRows && provEntry !== typed) { shippedProvRows = null; provEntry = null; dropped = true; }
    if (familyMembers.length && familyEntry !== typed) { familyMembers = []; familyEntry = null; dropped = true; }
    if (!dropped) return;
    renderProvWrap();
    paintFamily();
  }

  // The collapsed→expanded transition needs a frame at the old height to animate from;
  // setting content and the class in one task lands on the end state with no motion.
  function revealBlock(node) {
    const wrap = node?.closest('.entry-panel-async');
    if (!wrap) return;
    if (!node.innerHTML) { wrap.classList.remove('revealed'); return; }
    if (wrap.classList.contains('revealed')) return;
    requestAnimationFrame(() => wrap.classList.add('revealed'));
  }

  // No debounce: every keystroke (and the open) fires. The monotonic token drops
  // all but the latest reply, so a fast typist's stale reply can't overwrite the
  // live table.
  function fireProvenanceQuery(typedRaw, previewRaw) {
    firePlanQuery();   // the structural plan rides the same entry-text/open triggers
    const token = ++provQueryToken;
    provQueriesFired++;
    const firedFor = entryInputValue();
    const clickedNorm = activeWlEntry?.norm ?? null;
    // Raw display, not displayOf's norm fallback: collapsing a bare entry to its norm
    // makes the worker filter drop the concrete siblings it unified with, with no error.
    const clickedDisplay = activeWlEntry?.display ?? null;
    // Match by norm, not identity: each run rebuilds activeWlEntry fresh, so an
    // identity check would drop every reply after a re-bind.
    const stale = () => token !== provQueryToken || !isOpen()
                     || activeWlEntry?.norm !== clickedNorm;
    const ask = () => fetchWorkerProvenance(typedRaw, previewRaw, clickedNorm, clickedDisplay);
    const apply = rows => {
      if (stale() || rows == null) return false;
      provPending = false;
      shippedProvRows = rows;
      provEntry = firedFor;
      provRepliesApplied++;
      renderProvWrap();
      return true;
    };
    return ask().then(({ rows }) => {
      // `rows == null` is "the worker didn't answer" — its corpus was mid-rebuild, or
      // the fetch timed out — as opposed to `[]`, a real table with nothing in it.
      // Leaving the last-good render in place is right for a re-query of the same text
      // (blanking flashes; a changed entry is dropped by dropStaleBlocks instead), but
      // at OPEN there is no last-good: doOpen just nulled
      // shippedProvRows, and nothing re-fires provenance when the rebuild commits, so
      // the table would stay blank until the panel was reopened. Wait out the gap and
      // retry ONCE — the shape planForSave uses for a null edit plan — then let the
      // last-good rule stand. The token guard rides both attempts, so a newer query's
      // answer is never overwritten by a straggling retry.
      if (apply(rows) || stale()) return;
      // Same rule as the seed shimmer: armed only once un-ready is known, so a warm
      // corpus never flashes a placeholder it is about to replace in the same frame.
      provPending = true;
      renderProvWrap();
      provRetriesFired++;
      // Loops with the seed for the same reason: a build can outrun whenWorkerCommitted's
      // timeout, and giving up after one attempt would leave the panel permanently without
      // its provenance table even once the corpus lands.
      return (async () => {
        for (;;) {
          await whenWorkerCommitted();
          if (stale()) return;
          const retried = await ask();
          if (stale() || apply(retried.rows)) return;
        }
      })();
    });
  }

  // The open-time query: typedRaw '' so the worker's provTarget falls to the
  // clicked atom, while previewRaw seeds the footer from seed.entry — the two
  // targets the open uses, which a single typedRaw can't express.
  function fireInitialProvenanceQuery(seedEntry) {
    return fireProvenanceQuery('', seedEntry);
  }

  function readNewValues() {
    return {
      raw: el.querySelector('.entry-input').value.trim(),
      score: parseInt(el.querySelector('.score-input').value, 10),
      comment: el.querySelector('.comment-input').value,
    };
  }

  function valuesValid({ raw, score }) {
    return raw.length > 0 && !isNaN(score) && score >= 0;
  }

  // Diff against the seed (what's shown/edited), not the clicked atom: from a
  // scoped lower-priority view those differ, so an unchanged save would
  // otherwise write a spurious My Edits entry no one asked for.
  function saveBaseline() {
    if (activeSeed) {
      return { norm: activeSeed.norm, display: activeSeed.display, score: activeSeed.score, comment: activeSeed.comment };
    }
    return activeWlEntry;
  }

  // Create always stays dirty so its Enter still targets the missing field rather
  // than closing; edit/read-only defer to hasUnsavedChanges. Not the save-enabled
  // predicate — a changed-but-blocked edit stays dirty (disabled Save, its reason shown).
  function panelHasChanges() {
    if (activeMode !== 'edit' && !activeReadOnly) return true;
    return hasUnsavedChanges();
  }

  function submitOrClose() {
    panelHasChanges() ? submit() : close();
  }

  function submit() {
    if (!commitPending()) return false;
    close();
    return true;
  }

  function wireFooter() {
    el.querySelector('.entry-panel-close')?.addEventListener('click', close);
    el.querySelector('.entry-panel-cancel')?.addEventListener('click', close);
    if (activeReadOnly) return;
    el.querySelector('.entry-panel-save').addEventListener('click', submit);
    refreshSaveEnabled();
  }

  // Save commits a staged deletion, so it stays enabled while one is pending
  // (its inputs are disabled then, but the validity gate must not block it).
  function refreshSaveEnabled() {
    const saveBtn = el.querySelector('.entry-panel-save');
    if (saveBtn) {
      if (stagedDelete || stagedAdopt) saveBtn.disabled = false;
      else {
        const vals = readNewValues();
        saveBtn.disabled = !valuesValid(vals) || saveBlocked()
          || (activeMode === 'edit' && !pendingWritesChange(vals));
      }
    }
    el.querySelector('.entry-panel-foot')?.classList.toggle('dirty', panelHasChanges());
    refreshAdoptLink();
  }

  function saveBlocked() {
    const plan = previewPlan();
    return !!(plan && plan.blockedReason);
  }

  function mountLookup(entryInp, settleMs) {
    const host = el.querySelector('.entry-panel-lookup');
    if (host) LookupSection.mount(host, entryInp.value, { settleMs, onChange: () => revealBlock(host) });
  }

  function wireFields(settleMs = OPEN_SETTLE_MS) {
    const entryInp = el.querySelector('.entry-input');
    const scoreInp = el.querySelector('.score-input');
    const commentInp = el.querySelector('.comment-input');

    if (activeReadOnly) {
      scoreCombo = null;
      wireFooter();
      mountLookup(entryInp, settleMs);
      return;
    }

    entryInp.addEventListener('beforeinput', blockSemicolon);
    commentInp.addEventListener('beforeinput', blockSemicolon);
    for (const inp of [entryInp, scoreInp, commentInp]) {
      inp.addEventListener('input', unstageAdopt);
    }
    // An entry edit changes the norm → re-query the worker for contributors;
    // score/comment only move the local My Edits preview row.
    entryInp.addEventListener('input', refreshDynamicBits);
    entryInp.addEventListener('input', () => LookupSection.setEntry(entryInp.value));
    for (const inp of [scoreInp, commentInp]) {
      inp.addEventListener('input', renderProvWrap);
      inp.addEventListener('input', updateModeLabels);
    }
    scoreInp.addEventListener('input', refreshFamilyScore);

    for (const inp of [entryInp, scoreInp, commentInp]) {
      inp.addEventListener('input', refreshSaveEnabled);
    }
    // The score field's Enter is owned by its combobox (pick a tier, or fall to
    // submitOrClose); the other two go straight to submitOrClose.
    for (const inp of [entryInp, commentInp]) {
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); submitOrClose(); }
      });
    }
    scoreCombo = new ScoreCombo(scoreInp, { onSubmit: submitOrClose });

    wireFooter();

    mountLookup(entryInp, settleMs);
  }

  function currentPanelScore() {
    const typed = parseInt(el.querySelector('.score-input')?.value, 10);
    if (Number.isFinite(typed)) return typed;
    return Number.isFinite(activeWlEntry?.score) ? activeWlEntry.score : null;
  }

  function renderFamily(norm, display) {
    const token = ++familyToken;
    famQueriesFired++;
    const firedFor = entryInputValue();
    // The bound entry rides alongside the query so the worker excludes it from the
    // corpus siblings — the panel owns the current row (below) instead.
    const boundNorm = activeWlEntry?.norm ?? norm;
    const boundDisplay = activeWlEntry ? activeWlEntry.display ?? null : display ?? null;
    const stale = () => token !== familyToken || !isOpen();
    const ask = () => fetchWorkerFamily(norm, display ?? null, boundNorm, boundDisplay);
    const apply = members => {
      if (stale()) return;
      // An editable panel overwrites the anchor with the live edit (typed name and
      // score) so the list reads as the post-save view and holds through a rename;
      // read-only has no pending edit, so the worker's row stands as-is.
      if (!activeReadOnly) {
        // Matched on rendered text, not the worker's `current` flag alone: a create
        // panel binds to its empty seed, so the flag never lands — and typing an entry
        // that already exists would append a second, badge-less twin beside the real
        // row, inert by the anchor rule and so a dead click.
        const rendered = display ?? norm;
        const cur = members.find(m => m.current)
                 ?? members.find(m => m.norm === norm && (m.display ?? m.norm) === rendered);
        if (cur) { cur.current = true; cur.display = display ?? null; cur.score = currentPanelScore(); }
        else members.push({ norm, display: display ?? null, score: currentPanelScore(), current: true });
      }
      familyMembers = members.sort(
        (a, b) => (a.viaName === true) - (b.viaName === true)
               || a.norm.localeCompare(b.norm) || (a.display ?? a.norm).localeCompare(b.display ?? b.norm));
      // Keyed on the text, not on each reply: an un-ready retry re-applies the same
      // query, and re-collapsing under the user there would undo a reveal they made.
      if (familyEntry !== firedFor) familyExpanded = false;
      familyEntry = firedFor;
      paintFamily();
    };
    return (async () => {
      // The corpus comes FIRST, before the opening ask — this is the one panel read that
      // must not run early. It has nothing to answer from pre-build (relatives are
      // wordlist-derived), and asking anyway starts the segmenter asset load in parallel
      // with the build, so which of the two lands first decides whether a cold deep link
      // lists its segmented kin. On a warm corpus this resolves in a microtask, so an
      // ordinary click is unchanged. `apply` still runs on an un-ready answer, so a
      // previous entry's relatives can never linger under this one.
      for (;;) {
        await whenWorkerCommitted();
        if (stale()) return;
        const { members, ready } = await ask();
        if (stale()) return;
        apply(members);
        if (ready) return;
        famRetriesFired++;
      }
    })();
  }

  function paintFamily() {
    if (!isOpen() || !localTierOpen) return;
    const h = el?.querySelector('.entry-panel-family');
    if (!h) return;
    h.innerHTML = buildFamilyHTML(familyMembers);
    revealBlock(h);
  }

  // A score edit re-queries no siblings (they can't change), so patch the current
  // row's badge in place — else the anchor keeps its pre-edit score.
  function refreshFamilyScore() {
    const cur = familyMembers.find(m => m.current);
    if (!cur) return;
    cur.score = currentPanelScore();
    paintFamily();
  }

  function renderRenameHTML() {
    // A live note outranks the hint: "this already exists, edit it" beats "rename it
    // to X", and two stacked ↳ lines under one field read as a pile, not a suggestion.
    if (!renameSuggestion || renderNotesHTML()) return '';
    return `<div class="entry-panel-suggest">Rename to `
      + `<button type="button" class="entry-panel-suggest-link">${esc(renameSuggestion)}</button></div>`;
  }

  function renderRenameSlot() {
    const slot = el?.querySelector('.entry-panel-suggest-slot');
    if (slot) slot.innerHTML = renderRenameHTML();
  }

  function setRenameSuggestion(s) {
    if (s === renameSuggestion) return;
    renameSuggestion = s;
    renderRenameSlot();
  }

  // Set well past a healthy resolution on purpose: a stand-in is a second answer the
  // resolution then rewrites, so lowering this makes the two-answer flicker routine.
  const RENAME_STANDIN_MS = 1000;

  // A bare entry (display === norm) takes any canonical form, ungated — it only ever
  // enriches the norm. An already-rich entry takes the reference form only when
  // strictly richer (isRicher), never one that lowercases or de-accents. Clear *and*
  // return when ineligible or a stale hint lingers.
  function refreshRenameSuggestion(display, settleMs = TYPING_SETTLE_MS) {
    const token = ++renameToken;
    clearTimeout(renameTimer);
    clearTimeout(renameStandInTimer);
    // A hint belongs to the exact text it was computed for, so a changed one drops it
    // up front. Without this the un-ready early-returns below would leave the previous
    // keystroke's hint sitting on the new text, where clicking it renames to the wrong
    // spelling. Re-renders pass the SAME text and so keep their hint.
    if (display !== renameSuggestionFor) {
      renameSuggestionFor = display;
      setRenameSuggestion(null);
    }
    const norm = toNorm(display);
    if (activeReadOnly || !norm) { setRenameSuggestion(null); return; }
    const bare = display === norm;
    const start = () => {
      let settled = false;
      // The spacing is resolveEntryCanonical's own fallback, so firing it up front for
      // a faster hint just posts an answer the resolution then rewrites.
      if (bare) renameStandInTimer = setTimeout(() => {
        fetchWorkerSpaceOut(norm).then(({ suggestion, ready }) => {
          // An un-ready segmenter knows nothing about this entry, so it must not speak
          // for it — clearing here would erase a hint the reference pass had upgraded.
          if (settled || token !== renameToken || !isOpen() || !ready) return;
          setRenameSuggestion(suggestion && suggestion !== display ? suggestion : null);
        });
      }, RENAME_STANDIN_MS);
      resolveEntryCanonical(display).then(({ value, complete, local }) => {
        settled = true;
        if (token !== renameToken || !isOpen()) return;
        clearTimeout(renameStandInTimer);   // past the token check, the pending timer is ours
        // A degraded answer still shows when it's the local fallback — an outage degrades
        // to the spacing, not to no hint. A degraded *reference* form is suppressed: its
        // leading capital was settled with no evidence, so it can force-cap (Ground frost).
        if (!complete && !local) return;
        const ok = value && value !== display && (bare || isRicher(value, display));
        setRenameSuggestion(ok ? value : null);
      });
    };
    if (settleMs) renameTimer = setTimeout(start, settleMs);
    else start();
  }

  function applyRename() {
    if (!renameSuggestion) return;
    const inp = el?.querySelector('.entry-input');
    if (!inp || inp.disabled) return;
    inp.value = renameSuggestion;
    // The dispatched input event is load-bearing, not cosmetic: it drives the
    // rename-mode flip, provenance preview, and Save-enable. Setting value alone
    // fills the field but stages nothing.
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }

  // The walk's first member is the worker's to name — main can't order a hand-picked set
  // (Ctrl-click order, and off-window picks aren't in the row window) — so the panel
  // waits on the reply. Opening first and re-seeding on arrival would re-render the panel
  // out from under the user's first keystroke, discarding it.
  async function openSelectionWalk(walkIds, cursorWlEntry, rowEl, scroller) {
    const token = ++walkToken;
    const members = await fetchWorkerWinners(walkIds);
    if (token !== walkToken) return;
    const first = members[0];
    if (!first) { open(cursorWlEntry, rowEl, scroller, 'entry', 'edit', false); return; }
    scroller?.setPanelCursor?.({ norm: first.norm, display: first.display ?? null });
    open(memberTarget(first), null, scroller, 'entry', 'edit', false);
    walkSelection = { members, index: 0 };
    updateNav();
  }

  function buildFamilyHTML(members) {
    // Show only when a sibling is present, else an entry with no relatives renders
    // as a lone bold self. (Empty members — no anchor at all — falls out the same way.)
    if (members.every(m => m.current)) return '';
    let hidden = 0;
    const items = members.map((m, i) => {
      if (m.overflow && !familyExpanded) { hidden++; return ''; }
      const cls = m.current ? 'entry-family-item entry-family-item--current' : 'entry-family-item';
      const badge = Number.isFinite(m.score) ? ` ${buildScoreBadgeHTML(m.score)}` : '';
      return `<span class="${cls}" data-fam-idx="${i}" tabindex="0">`
        + `<span class="entry-family-entry">${esc(displayOf(m))}</span>${badge}</span>`;
    }).filter(Boolean);
    if (hidden) items.push(`<button type="button" class="entry-family-more lookup-more">+${hidden} more</button>`);
    return `<div class="lookup-sec"><div class="lookup-sec-head">Related entries</div>`
      + `<div class="entry-family-list">${items.join(' · ')}</div></div>`;
  }

  function updateNav() {
    if (!isOpen()) return;
    const prev = el.querySelector('.entry-panel-prev');
    const next = el.querySelector('.entry-panel-next');
    const pos = el.querySelector('.entry-panel-walkpos');
    if (!prev || !next) return;
    let atFirst, atLast, label = '';
    if (walkSelection) {
      atFirst = walkSelection.index <= 0;
      atLast = walkSelection.index >= walkSelection.members.length - 1;
      label = walkSelection.members.length ? `${walkSelection.index + 1} / ${walkSelection.members.length}` : '';
    } else {
      const edges = activeScroller?.panelWalkEdges?.(currentWalkId()) ?? { atFirst: false, atLast: false };
      atFirst = edges.atFirst; atLast = edges.atLast;
    }
    prev.disabled = atFirst;
    next.disabled = atLast;
    if (pos) pos.textContent = label;
  }

  function fieldNameOf(node) {
    if (!node || !node.classList) return null;
    if (node.classList.contains('entry-input')) return 'entry';
    if (node.classList.contains('score-input')) return 'score';
    if (node.classList.contains('comment-input')) return 'comment';
    return null;
  }

  function memberTarget(m) {
    const wl = state.sources.find(s => s.dbKey === m.sourceId) ?? null;
    return { norm: m.norm, display: m.display ?? null, score: m.score, comment: m.comment, wordlist: wl };
  }

  async function walkStep(delta) {
    if (!isOpen() || activeMode === 'create') return;
    const focus = lastFocusField;
    if (!commitPending()) return;
    if (walkSelection) {
      const target = walkSelection.index + delta;
      if (target < 0 || target >= walkSelection.members.length) return;
      walkSelection.index = target;
      const m = walkSelection.members[target];
      activeScroller?.setPanelCursor?.({ norm: m.norm, display: m.display ?? null });
      walkTo(memberTarget(m), focus);
    } else {
      const wlEntry = await activeScroller?.stepPanelCursor?.(delta, currentWalkId());
      if (wlEntry) walkTo(wlEntry, focus);
    }
  }
  function currentWalkId() {
    return activeWlEntry ? { norm: activeWlEntry.norm, display: activeWlEntry.display ?? null } : null;
  }
  function walkPrev() { walkStep(-1); }
  function walkNext() { walkStep(1); }

  // Focus follows the reveal because the repaint destroys the button it was on, and a
  // modal panel that drops focus to <body> restarts Tab at the top of the page.
  function expandFamily() {
    const first = familyMembers.findIndex(m => m.overflow);
    familyExpanded = true;
    paintFamily();
    if (first >= 0) el.querySelector(`.entry-family-item[data-fam-idx="${first}"]`)?.focus();
  }

  function clickFamilyRow(i) {
    const m = familyMembers[i];
    if (!m || m.current) return;
    if (!commitBeforeLeaving()) return;
    // A relative can sit outside the current result, so open it fresh (a history push,
    // Back returns here) instead of moving the table cursor onto a maybe-absent row.
    const wordlist = state.sources.find(s => s.dbKey === m.sourceId) ?? null;
    open({ norm: m.norm, display: m.display ?? null, score: m.score, comment: m.comment, wordlist }, null, getEntriesScroller(), null);
  }

  // The advisory note's jump. Deliberately the same gesture as a Related-entries
  // click — leave gate included, so a savable create commits on the way out and an
  // unwritable one nudges instead of dying — since it lands on the same kind of row.
  function editExistingElsewhere() {
    const existing = _cachedPlan?.existing;
    if (!existing || !commitBeforeLeaving()) return;
    const wordlist = state.sources.find(s => s.dbKey === existing.sourceId) ?? null;
    open({ norm: existing.norm, display: existing.display ?? null, score: existing.score,
           comment: existing.comment, wordlist }, null, getEntriesScroller(), null);
  }

  // Replace (not push): the whole walk is one history entry, so Back closes the
  // panel rather than rewinding member-by-member.
  function walkTo(target, focus) {
    doOpen(target, null, activeScroller, focus, 'edit', { selectField: false, settleMs: WALK_SETTLE_MS });
    activeScroller?.repaintActiveRow?.();
    _navigate();
  }

  function setScoreByDigit(digit) {
    if (!isOpen()) return false;
    const opt = optionForDigit(buildScoreOptions(), digit);
    if (!opt) return false;
    const scoreInp = el.querySelector('.score-input');
    // The lock guards are load-bearing: `disabled` while the scoped seed is in flight
    // (writing then clobbers the un-refined value); `readonly` in a foreign scope,
    // where the field is a read-only value that Alt+digit must not overwrite.
    if (!scoreInp || scoreInp.disabled || activeReadOnly) return false;
    scoreInp.value = opt.score;
    scoreInp.dispatchEvent(new Event('input', { bubbles: true }));
    scoreInp.focus();
    scoreInp.select();
    return true;
  }

  function activeNorm(scroller) {
    if (!isOpen()) return null;
    if (scroller && activeScroller !== scroller) return null;
    return activeWlEntry ? activeWlEntry.norm : null;
  }

  function rebindRow(rowEl) {
    if (!isOpen()) return;
    if (activeRow) activeRow.classList.remove('active');
    activeRow = rowEl;
    rowEl.classList.add('active');
  }

  // Must move in step with renameInSelection: unpaired, the panel silently keeps
  // the pre-rename spelling and every lookup keyed on it misses.
  function renameActive(oldId, nextId) {
    if (!activeWlEntry) return;
    if (activeWlEntry.norm !== oldId.norm) return;
    if ((activeWlEntry.display ?? null) !== (oldId.display ?? null)) return;
    activeWlEntry = { ...activeWlEntry, norm: nextId.norm, display: nextId.display ?? null };
  }

  // Rides the run (mirrors existsInScope) instead of awaiting the worker at
  // rebind time: rebindEntry runs in updateEntries' synchronous render, so
  // async-ifying findResultEntry/resultHasEntry would ripple a dual path through
  // it. The run resolves this target against the owned corpus and ships it back.
  function rebindQuery() {
    return isOpen() && activeWlEntry
      ? { norm: activeWlEntry.norm, display: activeWlEntry.display ?? null }
      : null;
  }

  function rebindEntry(scroller) {
    if (!isOpen() || activeScroller !== scroller) return;
    const found = scroller.findResultEntry(activeWlEntry.norm, activeWlEntry.display);
    if (!found) return;
    activeWlEntry = found;
    const editing = containsFocus() && focusEl.matches('.entry-input, .score-input, .comment-input');
    refresh({ resetInputs: !editing, skipExistsCheck: true });
  }

  return { open, openSelectionWalk, openForCreate, openFromRoute, close, isOpen, containsFocus, activeNorm, rebindRow, rebindEntry, rebindQuery, renameActive, routeValue, setScoreByDigit, seedDebug, provenanceDebug, familyDebug };
})();

export function entryPanelRebindQuery() {
  return EntryPanel.rebindQuery();
}

export function entryPanelRouteValue() {
  return EntryPanel.routeValue();
}
