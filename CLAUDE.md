# Grawlix

**Live site:** https://grawlix.wtf (hosted via GitHub Pages)

Grawlix is a browser-based wordlist manager for crossword constructors.
Wordlists in the wild are each scored on their own arbitrary scales, making it hard to combine them.
Grawlix solves this with per-wordlist rescoring rules that map everything to a common scale, then merges the results into a single unified view.
It ships with curated default rules for the popular wordlists so most users get a good experience out of the box, with full customization available for those who want it.

Code lives in ES modules under `site/src/` (`site/index.html` is just the shell; CSS is in `site/css/`).
See the *Architecture* section below and [`docs/design.md`](docs/design.md) § *Code structure* for the layout.

**Don't smoke-test by running `python -m http.server`.**
Serving the module graph locally only verifies that the filesystem can read it, which is theatre.
For real verification, syntax-check changed JS modules with `node --check <file>`, read the diff carefully, and say "I can't visually verify" when that's the truth — visual inspection requires the user's browser.
Two test tiers: the Playwright browser suite ([`tests/browser/`](tests/browser/), `npm run test:browser`) covers user-visible behavior; a `node:test` unit tier ([`tests/unit/`](tests/unit/), `npm run test:unit`) covers pure logic by importing the engine/data modules directly.
`npm test` is the everyday gate: unit tier, then **chromium only** against the bundled `dist` (~1 min).
`npm run test:all` adds firefox and webkit (~4 min); run it before a push that touches storage, the File System Access API, workers, or rendering geometry.
CI runs all three engines on every push to any branch touching site, tests, or config, except that a commit that already passed on another branch isn't tested again.
Only `main` deploys, and only a build that passed, so an engine-specific break blocks the release.
See [`docs/testing.md`](docs/testing.md) for what's covered and what isn't.
**The full browser matrix must run against the bundled `dist`, not the raw `site/`** — `npm test`, `npm run test:all`, and `npm run test:dist` all build first; `npm run test:browser` runs against the unbundled `site/`, which flakes on webkit under the cold-load module waterfall, so use it only for single-browser chromium iteration.
**Don't re-run the suite just to recover results you already have** — the last run is saved under `test-results/` (`.last-run.json` for status + failed-test IDs, one folder per failed test).
Read those instead of re-running, and prefer targeted runs (`npm run test:browser -- <file> --project=chromium`) over the full matrix when verifying a fix.
**While the user is making quick visual tweaks, hold the full suite until they're happy with the result.**
Show each edit with the `/preview` skill, syntax-check it, then run the tests once at the end, before merging.
**Browser runs serialize repo-wide** through [`scripts/with-test-lock.sh`](scripts/with-test-lock.sh), so only one worktree runs the suite at a time: `another worktree is running tests, waiting for the lock...` is expected and can last minutes, not a hang — don't kill it and don't route around it.
A bare `npx playwright test` bypasses the lock; the `npm run test:browser -- …` form takes it.

**In a cloud session** (`CLAUDE_CODE_REMOTE=true`), the machine is small and starts without the right browsers.
- `npm ci` and `npm run test:unit` work as they are.
- Browser tests need the browsers this Playwright version expects, and WebKit's system libraries: `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD= npx playwright install --with-deps` (under a minute).
  The Chromium that comes with the machine is the wrong version.
- Run the specs for what you changed, in all three engines if it's engine-shaped, then push your branch and let CI run the full matrix.
  CI takes about 6 minutes; chromium alone takes about 8 on a cloud machine.
  Check that CI's run passed before calling the work done.
- Wordlists to test with are public, at the URLs in `site/src/core/constants.js` (codeberg.org is blocked, but Nediger's GitHub repo has a copy).
  The exception is XWord Info's, a paid list: never commit it or share it publicly.
  If it isn't in the session, anything measured on the user's full merged wordlist has to run on their Mac.

**For tricky bugs, ask for dev-tools output.**
If you're having difficulty reasoning through a complicated bug or feature, write a console snippet and ask the user to paste the result.

## Before non-trivial work: read the relevant docs

For any feature work, redesign, brainstorming, or structural change — **not** targeted bug fixes or small tweaks — open the docs that touch the area before proposing or implementing.
Adjacent docs may share screen real estate or constrain the answer; treat the topical index below as a checklist, not a suggestion.

Design (each doc holds both the user-visible behavior of its area and the whys behind it; when shipping a user-facing change, update the doc that owns the area):
- [`docs/design.md`](docs/design.md) — present-tense design + whys: shell, the single-screen app view, the tool index and the per-tool designs, entries table, URL state, code structure (the ES-module layering + dev/prod build), caches & reactivity, non-features.
- [`docs/pipeline.md`](docs/pipeline.md) — how a tool stack runs: the executor and per-row tool API, the chain-row and group-row models, the length filter, inversion, the cooperative runtime (supersession, yielding), streaming results and the prefix/result caches, symmetric unification, row display, sort axes per tier (including the family key), and the highlights pipeline.
  Read before touching the executor or a tool's `run`/`prepare`.
- [`docs/wordlists.md`](docs/wordlists.md) — wordlist data and its management: scope (the selected wordlist is the corpus), the wordlist bar, the manage panel and its rescore/scoring editor, rich entries (`norm`/`display`) and merge semantics, disk sync, output format, fetching & updates, fetch status, rescore rules.
- [`docs/style.md`](docs/style.md) — coding-style conventions: CSS, JS, Markdown, terminology, commit messages.
  Read before formatting changes.
- [`docs/components.md`](docs/components.md) — **single source of truth for the shared UI vocabulary**: every export of `ui/components.js`, the cross-cutting helpers (dialogs, icons, toasts, score badges, text), and the CSS classes they emit.
  Read before adding any component, builder, or CSS class — it exists so existing pieces get reused instead of rebuilt.
- [`docs/testing.md`](docs/testing.md) — two-tier test handbook (Playwright browser suite + `node:test` unit tier) + strategy.
  Read before adding/modifying tests.
- [`docs/worker-protocol.md`](docs/worker-protocol.md) — the main↔pipeline-worker contract: data ownership, the message protocol, cancellation/supersession.
  Read before touching the worker boundary; keep it current in the same commit as any protocol change.
  The streaming invariant it enforces has its own section, *Streaming is authoritative*, below.
- [`docs/migration.md`](docs/migration.md) — storage migration policy: every `SCHEMA_VERSION` bump registers a `MIGRATIONS` step that carries data forward; the reset prompt is the last-resort floor.
- [`docs/tools.md`](docs/tools.md) — **single source of truth for the tool catalog**: every shipped and planned tool, with its icon, name, description, example, and implementation status.
  `design.md` and `planned/tools.md` defer to it.
  Read before adding, renaming, or recategorizing any tool.
- [`docs/umiaq.md`](docs/umiaq.md) — **single source of truth for the Umiaq dialect**: elements, variables, the *term* concept, constraints, the deliberate divergences from Qat/Umiaq, the Umiaq roadmap (implemented + planned, kept together on purpose), and how the tool runs (the tuple tier, its three search strategies, the memory ceiling).
  Read before touching the Umiaq language.
- [`docs/segmenter.md`](docs/segmenter.md) — **single source of truth for the segmenter**, which guesses where the spaces go in run-together entries: Norvig's algorithm, the wordfreq corpus, every scoring refinement with its measured tradeoff, and the spacing table that Rhymes, Phone search, Initialisms, Optional letters, and the word-relative match modes share.
  Opens with a human-readable overview worth linking to outsiders.
  Read before tuning segmentation.
- [`docs/phonetics.md`](docs/phonetics.md) — the sound-based tools and their shared CMU pronunciation core: how words are read, Phone search's ARPABET sound dialect and the translation of typed words into it, matching and replace, and the letter–sound alignment behind highlights.
  Read before touching `engine/phones.js`, `cmu-dict.js`, `phonetics.js`, `phone-*.js`, `rhyme-keys.js`, or any phonetic tool.
- [`docs/cmu-supplement.md`](docs/cmu-supplement.md) — Grawlix's own pronunciation dictionary layered over CMU: what's in it, the tokens judged to need no entry, and the LLM passes and scripts (`scripts/cmu-supplement/`) for adding to it.
  Read before editing `site/data/cmu-supplement.dict`.
- [`docs/entry-panel.md`](docs/entry-panel.md) — the entry panel: opening and closing, the cross-wordlist provenance view, raw editing and the create-vs-rename planner, the Score combobox, the canonical-form rename hint, tiered loading, Related entries, and the Prev/Next walk.
  Read before touching `EntryPanel` or the edit planner.
- [`docs/wordlisted.md`](docs/wordlisted.md) — reference catalogue of Wordlisted's search modes; source material for the tool catalog.

Plans (forward-looking, not yet shipped).
`docs/planned/` is for plans that stay in version control for a while and aren't about to be implemented — it's the long-lived home for a standalone plan doc.
- [`docs/planned/tools.md`](docs/planned/tools.md) — runtime support sequencing, result download, tool API extensions (indexed lookups, annotations, escape hatches), open questions.
  The chain-row pipeline (executor, per-row tool API, symmetric unification, search-as-tool, per-atom-count sort, highlights) and the group-row model (group tools, group rows, the +N-more reveal) are shipped — see `pipeline.md`.
  The tool catalog itself lives in `docs/tools.md`.
- [`docs/planned/editing.md`](docs/planned/editing.md) — entries-table editing, **forward-looking remainder only** (Phase 1 and the panel walk shipped → `design.md` § *Keyboard navigation & multi-select*).
  What's left: the parked extensions (multi-atom transform/group tiers, multi-entry panel editor, family-as-selection, type-ahead — all *additive* to the shipped atom-keyed selection) and the undesigned **bulk-editing stretch goal** with the motivating real-world cases captured verbatim (spacing out unspaced families, adding punctuation, conjugation-matched comments, name-variant comments).
- [`docs/planned/phonetics.md`](docs/planned/phonetics.md) — planned sound-based tools: the CMU-vs-eSpeak NG engine question (eSpeak evaluated, not adopted), its runtime and GPLv3 licensing costs, spoonerisms of typed text, a slant-rhyme tier, homophone groups.
  What shipped is in `phonetics.md`.
- [`docs/planned/settings-backup.md`](docs/planned/settings-backup.md) — deferred manual export/import of settings to a file (for users who version-control their config), the successor to the dropped `grawlix.json` mirror.
- [`docs/planned/clue-lookup.md`](docs/planned/clue-lookup.md) — a Past clues section in the entry panel, fed by the xd crossword corpus: per-answer JSON files built nightly from gxd, served from Cloudflare R2 behind a rate-limited Worker on the free tier.
  Grawlix's first server-side component.
- [`docs/planned/faq.md`](docs/planned/faq.md) — backlog of candidate FAQ questions not yet written into the in-app Help dialog (`ui/dialogs/help.js`).

Future (longer-horizon ideas, not actively planned):
- [`docs/future/puz-to-pdf.md`](docs/future/puz-to-pdf.md) — feasibility sketch for in-browser .PUZ → printable PDF rendering.
- [`docs/future/query-language.md`](docs/future/query-language.md) — searching with the rescore rules' `field: value` query language: which tools it could absorb, where it rubs, and four options from a new tool to replacing the stack.

When a plan ships, run the `distill-design-doc` skill to fold it into the doc that owns its area.
Run it as part of finishing the feature, without stopping to ask, and say you've done it.
The distillation goes in the same commit as the feature work; if the feature is already committed and unpushed, amend it in.
Describe it in the commit message by the doc changes the commit contains: a plan doc that was never committed has no retirement to narrate.
(The header `?` button opens the in-app Help dialog (`HelpDialog`) — an FAQ with a folded-in Acknowledgements section, deep-linkable at `#/help`, that renders its diagrams and credits from the live catalog.)

## Architecture

ES modules under `site/src/`, organized by dependency layer — imports flow strictly **downward**, a lower layer never importing an upper one:

```
core  <  engine  <  data  <  model  <  ui  <  app
```

- `core/` — leaf utilities (constants, platform, the signals primitive, string helpers).
- `engine/` — pure, DOM-free, worker-ready core: norm, range, search/regex, segmenter, the tool catalog (each tool its own `engine/tools/<slug>.js`; `engine/tools.js` is the thin assembler), the executor, pure stats/histogram cores.
- `data/` — `state` and everything derived from it: storage, migrations, rescoring, merge, derived stats/histogram wrappers, disk-sync, persist, publishers.
- `model/` — thin band: tier-label logic + state-coupled score-display.
- `ui/` — components, dialogs, scrollers, rendering.
- `app/` — router, startup, event wiring, action dispatcher and the actions.

`main.js` is the thin entry that calls `boot()` from `boot.js`; `test-api.js` is the only every-layer importer (imported last).
`site/index.html` is just the shell (FOUC script + `<link>`s + `<script type="module" src="src/main.js">`); CSS lives in `site/css/`.

**Importing a module only *defines*** — no DOM, no `effect()`, no `window` touch, no cross-layer reach at import time.
All side effects run from one ordered `boot()` in `boot.js`, whose mount/inject order is a load-bearing contract.
Cross-layer calls that would point upward (ui→app, or into a not-yet-available dep) are inverted via `configureX({...})` injection seams wired at boot; disk-sync repaints route through a `syncStatus$` signal rather than calling ui directly.
Circular imports within `ui/` and within `engine/worker/` are permitted (the strict rule is cross-layer acyclicity).
The whys for all of this live in [`docs/design.md`](docs/design.md) § *Code structure*.

**Dev serves the raw module graph; deploy bundles it.**
No build step in the local loop — serve `site/` statically and refresh.
`npm run build` runs esbuild from `main.js` into one minified `dist/` bundle (run by [`.github/workflows/ci.yml`](.github/workflows/ci.yml)).
CI tests the bundle (`GRAWLIX_SITE_DIR=dist`).

**Lab pages** (`site/lab/<name>/`, served at `/lab/<name>/`) are unlisted copies of the app with extra tools, for sharing an experiment with a few people; the main bundle carries none of their code.
Their `index.html` shells and big data files are generated, never checked in (`npm run lab`, `npm run lab:data`).
A lab's tools are documented only in `docs/lab/<name>.md` and tested only in `lab-<name>` test files; keep them out of the other docs, including `docs/tools.md`.
See [`docs/design.md`](docs/design.md) § *Lab pages*.

Sections within a module are delimited by banner comments like:
```
// ─── Parsing ──────────────────────────────────────────
```

## Streaming is authoritative — no settling

When a run streams, the streamed snapshots *are* the result.
The terminal `result` does end-of-stream **bookkeeping only** — flip out of the busy state, ship the final window, adopt the streamed order/histogram/stats — and must **never** recompute, re-sort, re-filter, or finalize a streamed result.
A terminal recompute runs a different code path than streaming, so it silently overwrites (masks) any streaming bug instead of surfacing it.
A full compute at completion is legitimate **only** on the non-streamed path — a result small enough it never streamed.
Details in [`docs/worker-protocol.md`](docs/worker-protocol.md).

## Data model

`state` holds `sources` (the per-wordlist data), `scoring` (tier labels for the unified score scale, used everywhere scores are displayed — each score badge names its tier in a hover tooltip), `scoringDirty` (true when tier labels diverge from `DEFAULT_SCORING`), and search state.
Each wordlist has metadata, `rawEntries` (parsed wordlist-entry records, shape `{ norm, display, score, comment }`), `rescoreRules` (My Edits seeds `editsLegend()`, the blank-output legend mirroring the live `state.scoring` tiers; custom lists start `[]`), and a `dirty` flag against `getWordlistDefaultRules` (the legend for My Edits, the publisher's `defaultRules` for publisher-bound lists, null for custom lists — propagation skips null).
Scores that no rule maps and no tier labels cover pass through silently — Grawlix does not flag misalignment; see *Rescore rules* in `docs/wordlists.md`.

**Terminology** — *wordlist* (data source), *wordlist entry* (`wlEntry`, the `{ norm, display, score, comment }` record), *entry* (the string — its `norm`/`display` slots), *word* (reserved for literal English, e.g. "Whole word" search).
Full glossary in [`docs/style.md`](docs/style.md#terminology).

**Wordlist fields** — every source carries:
- `dbKey` — opaque `newDbKey()` string; used exclusively as the IndexedDB storage key.
  Never appears in HTML or UI code.
  `state.selected` stores the selected wordlist object (or `MERGED_ID`) — not the dbKey.
- `type` — `'edits'` for My Edits; absent for all regular sources.
  Test it with `wordlist.type === 'edits'`, never against a string-constant ID.
- `icon` — a descriptor object (or `null` for auto-generated initials).
  Two shapes: `{ type: 'emoji', value: '✏️' }` or `{ type: 'img', url: 'https://…' }`.
  **Never store generated HTML** — render at display time via `buildIconHTML(descriptor, name, seed)`, which dispatches to `buildEmojiIconHTML`, `buildImgIconHTML`, or `buildInitialsIconHTML`.
  `getWordlistIcon(wordlist)` is the standard call site.
  The color seed is derived by `colorSeed(obj)` = `obj.url || obj.name` — same function works on both wordlist objects and publishers, ensuring publisher-based wordlists look consistent for all users.
  Limited to fields present at creation so the color doesn't shift as transient fields like `dbKey` or `originalFilename` populate during the import lifecycle.
- `originalFilename` — the filename last used to import or fetch data into this wordlist (e.g. `'jkugelman-wordlist.txt'`).
  Set by both `importToWordlist` and `fetchWordlist`.
  Used as the default download filename.
  Importing a file clears `wordlist.url`; a wordlist is either auto-fetch or file-based, not both.
- `publisherId` — optional weak reference to the publisher last applied (`'xwi'`, `'jkugelman'`, etc.).
  Display/reset purposes only; never a behavioral gate.

**Publishers** (`WORDLIST_PUBLISHERS`) — the known wordlists (JK, XWI, Nediger, STWL, Broda) are config bundles, not identities.
Each carries an `id`, a fetch `url`, `defaultRules`, and display fields (`name`, `author`, `icon`, `homepage`, `popularity`, the `sourcePage`/`sourceNote`/`subscriptionNote` blurbs).
`getPublisher(wordlist)` looks up by `wordlist.publisherId`, and that reference is the only way to resolve one — nothing infers a publisher from a wordlist's key, name, or filename.

**Wordlist file format** — one entry per line:
```
ENTRY;SCORE
ENTRY;SCORE;COMMENT
```

Parsing dedupes exact `(norm, display)` repeats, keeping the first (`parseWordlist` / the columnar `gatherColumns`) — so a doubly-listed entry collapses to one row while distinct spellings (`eta`/`ETA`, `theirs`/`the IRS`) coexist.
Enforced at the parse boundary, so the merge, entries table, counts, and provenance panel all see one entry with no special-casing.
The stored IDB text is untouched, so **Download original** still emits the file verbatim; the rescored **Download** and disk mirror reflect the dedupe.

**Rescore rules** (every wordlist, including My Edits) map a condition, a `field: value` query over the list's own entries (`score: 50 and is: proper`), to an output score.
First matching rule wins; rescoring is total — every raw entry maps to exactly one rescored entry, never dropped.
Rescoring is optional: raw scores not matched by any rule pass through unchanged, and nothing nags the user about the gap.

**Scoring rules** (`state.scoring`) are the user's tier labels for the unified score scale: single source of truth for what each score range means.
Edited on All Wordlists' page in Manage wordlists; each source's page there edits its rescore rules.
Labeling is optional too — merged scores with no tier label still display, just without a tooltip name.

## Persistence

- **localStorage** (prefix `grawlix_`): wordlist metadata and settings.
  `persistMeta()` saves all wordlist metadata.
- **IndexedDB**: raw wordlist text per wordlist (keyed `data_<dbKey>`) plus per-list disk-sync targets (keyed `sync_main_<dbKey | __merged__>`: a `FileSystemFileHandle`; `sync_worker_<editsKey>`: My Edits' baseline), plus the worker's derived per-source column cache (`cols_<dbKey>`; see [`worker-protocol.md`](docs/worker-protocol.md) § *Column cache*) and its slow-to-build tables (`artifact_<key>`; [`worker-protocol.md`](docs/worker-protocol.md) § *Saved artifacts*).
  Wordlists can be hundreds of thousands of entries, too large for localStorage.
  Main and the worker both go through `core/idb.js`, whose calls reject on failure: never turn a failed read into "no data", or the next save wipes the list.
  `storeWordlistText(wordlist, text)` (`app/fetch-import.js`) saves one wordlist's text, before anything in memory changes.

**Several tabs can be open at once.**
The worker merges each My Edits save into what is stored, and `app/tab-sync.js` adopts the settings other tabs save.
See [`worker-protocol.md`](docs/worker-protocol.md) § *The My Edits store*.

**Disk sync is a per-list layer on IDB, not a backend.**
IDB is always canonical; `Storage` is the sole storage object — one venue, no backend abstraction to dispatch through.
A list optionally syncs to a file: My Edits is bidirectional (watched + 3-way merged against a baseline), every other list is a one-way output mirror.
See [`wordlists.md`](docs/wordlists.md) § *Disk sync*.

**Never store generated code (HTML, SVG markup) in localStorage or IndexedDB — store the parameters and render at read time.**
Otherwise users with stale data continue to render with the old code shape after you change the renderer.

**Bump `SCHEMA_VERSION` and ship a migration when you change the shape of stored data.**
Any change to `meta`'s field formats, the descriptor objects it contains, or the IDB record shape requires a bump; a changed first-boot default or publisher setting is config, which a bump can't push (`migration.md` § *When the config diverges but the shape doesn't (unsolved)*).
Grawlix is live with real users, so register a `MIGRATIONS` step (keyed by the *from* version) — plus a frozen before→after fixture test, always — that upgrades existing data in place rather than letting the version-mismatch dialog wipe it.
The reset prompt is a last-resort floor only (data newer than this code, older than the squash horizon, or corrupt) — see [`docs/migration.md`](docs/migration.md).
Without the bump, old and new code silently disagree about the stored shape and the app misbehaves.

**Migrate stored data; don't wipe it, and keep the parser strict.**
A schema change to localStorage or IndexedDB migrates forward (above); resetting the user's data is not an option.
Migrations upgrade the stored blob *before* parse, so `wordlistFromMeta` and the rest of the read path only ever see the current shape — never tolerate-then-drop old shapes inline.
Cleanup-for-its-own-sake still isn't worth it: don't `lsDel` orphaned localStorage keys to garbage-collect them; an unused key costs nothing.

**URL routing: ask before breaking a shared link.**
The link is public, so renaming or dropping a tool slug or URL key breaks links in the wild.
Don't decide that unilaterally in either direction — surface the break and let the user choose case-by-case whether to keep the old form working (an alias/fallback to the new key) or let it rot.
A broken link costs a re-share, not data, so neither answer is forced.
See [`docs/design.md`](docs/design.md) § *Stable links*.

## Key concepts

**My Edits** — a special wordlist created automatically on first boot, identified by `wordlist.type === 'edits'`.
It carries rescore rules like any source (no special-casing in `compileRescoreRules` / `getRescoredEntries`); user-typed scores are stored raw in `rawEntries` and rescored into the merge.
It ships seeded with `editsLegend()` (the blank-output tier legend, mirroring the live `state.scoring` tiers); `getWordlistDefaultRules` returns it so reset/dirty/propagation apply, and `reconcileEditsRulesAfterImport` swaps it for an auto-seed when an imported file's scores don't fit the tiers.
Its rules are edited on its page in Manage wordlists, like any source's.
It gets the same split Download / Download original as other sources.
Clicking a score cell in the entries table opens an inline editor — `ScorePicker` when quick-pick options are configured, otherwise `EntryPanel` focused on the score (a comment click selects the row); saving routes the edit into My Edits regardless of which wordlist sourced the row.
From the My Edits scope the user can also add new entries and delete entries (with undo).
It is pinned on top of the list and always enabled (Manage gives it no drag handle or toggle, and boot restores either if an older version changed them), and it can't be deleted.
It wins the merge whenever it's eligible, under every merge mode (`pickWinner`, `engine/corpus.js`).

**Merged wordlist** — `MERGED_ID = '__merged__'` selects a union of all enabled sources, deduped by entry.
A global merge mode, set in Manage wordlists, picks the winner: **First wins** (the default, the highest-priority enabled source that contributes), **Highest score wins** (the highest rescored score, ties to the higher-priority list), or **Lowest score wins**; My Edits wins in every mode.
Displayed as `All Wordlists` (the value of `MERGED_NAME`) at the top of the scope selector dropdown (`WordlistSelector`).
The worker builds the merge (`buildCorpus`/`resolveCorpus`, `engine/corpus.js`), resolving the winner per `(norm, display)` with `pickWinner` while bucketing all enabled sources' rescored entries; main holds no merged corpus, only the already-resolved rows the worker ships, so the entries scroller has no raw-vs-effective distinction of its own.
My Edits edits apply optimistically via `applyEditsChange` (write-set into `rawEntries` + cache invalidation) and drive an `editEntry` worker command that splices the worker's owned corpus in O(affected norms); the merged view then refreshes by re-running the pipeline (`refreshMergedScroller`), not by patching a cached main-side merge.

**One spelling per norm** — a norm can carry several spellings (`eta`/`ETA`, `theirs`/`the IRS`), each with its own score and comment.
`norms` (a `Set` on the corpus) answers existence only; anywhere one spelling must stand for all of them, call `bestRowForNorm(merged, norm)` — highest score, then the shorter spelling, then code-unit order.
Never re-derive that pick at a call site, and never reach for a row when membership is the question.

**Virtual scroller** — `BaseVirtualScroller` renders only visible rows (`EntriesScroller` extends it).
Row height is fixed, except that the selected row can open one extra line.

**Event delegation** — wordlist-card interactions use delegated listeners, and the bound object is stashed on the DOM element at render time rather than encoded in HTML attributes; handlers retrieve it via `e.target.closest('.wordlist-card')`.
No wordlist ID or `dbKey` appears in HTML attributes.
Two surfaces use cards: the scope selector dropdown (`WordlistSelector`) stashes `card._scope` (a source or `MERGED_ID`) and dispatches clicks to `setScope`; the Manage wordlists dialog (`ManagePanel`) stashes `card._wordlist` and dispatches enable-toggle, drag-reorder and opening the row's page against its staging shadow.

## CSS custom properties

All colors are CSS variables on `html.dark-mode` / `html.light-mode`.
The naming convention:
- `--desk`, `--bg`, `--surface` — background layers (`--desk` is the page behind the boxes; `--bg` is the table and dialogs; `--surface` is a slightly-tinted layer for bars, sidebars, popovers)
- `--border`, `--border2`, `--border3` — border layers
- `--text`, `--muted`, `--faint` — text strength layers
- `--accent`, `--accent-hover` — brand purple
- `--score-{tier}-bg/fg` — score badge colors

## Commit messages

Conventional commit prefix (`feat:`, `fix:`, `refactor:`, `chore:`, etc.), no parenthetical scope — just `fix:` not `fix(scope):`.
Include a body unless the commit is trivial.
Hard-wrap the body at 72 columns.
Write messages and comments in the repo owner's voice, never about the owner in the third person.
See [`docs/style.md`](docs/style.md).

**Keep the history on `main` well curated.**
A branch's history can be messy while work is under way, but tidy it before review and merging: fold follow-up fixes into the commits they fix, and put the commits in a sensible order.
Keep it flat, except to group: when several commits serve one request, land them under a merge commit whose message says what was asked for and why.
Never merge just to catch up or because the work happened on a branch; rebase instead.
Each commit should work by itself, so don't knowingly commit a partial change.
That doesn't take a full test run on every commit: match the testing to the risk.
A small, safe change can go without; a large or risky one can't.

## Coding style

- **Don't over-comment.**
  Well-named identifiers and short functions do the work; self-explanatory code doesn't need commentary.
  Comment the **why**, not the **what** — *why* vanishes silently and is expensive to reconstruct.
  A comment is earned by *stakes*, not by mere non-obviousness: before writing one, ask what breaks if it's missing.
  If the answer is a glitch someone would spot immediately, or a detail verifiable by looking at the running result — most CSS tuned by eye, a value that just matches a sibling — that's minutia; leave it bare.
  Reserve comments for what fails silently and is costly to rediscover, and keep them proportional: a clause, never a three-line block over one fiddly value.
  A hard-to-reconstruct *what* earns a comment only when getting it wrong is also costly — clever alone doesn't qualify.
- **Reuse before you build.**
  Before adding a component or a CSS class, grep `site/src/ui/` and `site/css/` for the name you're about to give it — not for what it will look like — and read the whole module you're extending, not just the function.
  A related-but-different hit is not a negative result; keep looking.
  The shared vocabulary is catalogued in [`docs/components.md`](docs/components.md).
- **Never look up outside text in a plain object.**
  A word, URL key, or saved value can be `constructor` or `toString`, and `table[word]` or `word in table` then finds JavaScript's built-in property.
  Use a `Map` or `Set`, or check `Object.hasOwn` first where the table has to stay an object.
- **Prefer a broad rule to special cases.**
  Take the simple rule even when it covers a little less.
  A fact about one word belongs in the data, such as the [pronunciation supplement](docs/cmu-supplement.md), not in a condition in the code.
  Twins is the exception: its many tuning numbers are deliberate, fitted to rated pairs ([`docs/design.md`](docs/design.md) § *Twins*).
- **Don't optimize for less churn.**
  Choose the approach that gives the best code, even when it touches more lines.
  Existing patterns can be questioned, so raise the better design even when it's the larger change.
- **Budget memory before you cache.**
  Mobile browsers kill tabs that use too much.
  Before keeping anything that grows with the wordlist (a module-level `Map`, a property on every entry, a tool's `prepare` result), read [`docs/design.md`](docs/design.md#adding-a-cache) § *Adding a cache*: pack it, count it against the shared budget or give it a small limit, and measure what it holds.
- **No inline styles.**
  Prefer adding CSS to `site/css/` over `style="..."` attributes on elements.
- **Dark mode and light mode have equal weight.**
  Don't treat one as the default and the other as an override — both get first-class parallel treatment in the CSS.
- **"Download" means output only.**
  Use "download" exclusively for saving a processed wordlist from Grawlix to disk (`downloadMergedWordlistFromPanel`, `downloadSourceWordlist`, `downloadOriginalWordlist`).
  Use "fetch" for getting a wordlist into Grawlix from a URL (`fetchWordlist`), and "import" for the user loading a file.
  Template properties that refer to a third-party source page use `sourcePage` / `sourceNote`.
- **Help text.**
  In-app Help/FAQ answers (`ui/dialogs/help.js`) are brief and non-technical; don't over-explain.
  No em dashes.

## Component architecture

The JS is organized into two patterns:

**HTML builders** (`buildXxxHTML`) — pure functions that return HTML strings.
Stateless.
Used for repeated elements and sub-components inside template literals.

**Lifecycle components** — own their DOM subtree, generate their own HTML, and wire their own events.
Two forms:
- *IIFE* (`const XxxComponent = (() => { ... })()`) — singletons: dialogs, panels, sidebars
- *Class* (`class XxxComponent`) — multi-instance: scrollers, rule editors, entry tables

Every lifecycle component **creates its own DOM element** (`document.createElement(...)`) and appends it to the document at init time.
Dialog and overlay elements are **never** baked into the static HTML body — if you're adding a dialog, create it in JS, not in HTML.

Generic builders live in `ui/components.js`; domain builders live in their consumer module.
Nothing outside a component should reach into its DOM subtree.
[`docs/components.md`](docs/components.md) catalogues what `ui/components.js` already provides.

**Dialog helpers** — `createDialog(id, opts)` returns `{el, body}` and delegates dismiss clicks (backdrop, `.dialog-close-btn`, `.dialog-cancel-btn`) to close the dialog.
A dialog with unsaved edits passes `opts.isDirty`, and the ✕, backdrop, and Escape confirm "Discard changes?" while it's true; Cancel is an explicit discard and never confirms.
`showDialog(el, onClose?)` opens the dialog: captures the opener for refocus-on-close, clears `el.returnValue`, runs an optional close callback, and falls back to focusing the dialog body itself when no descendant has `autofocus`.
Put `autofocus` on the primary input/button if there is one — otherwise the helper handles initial focus.
Don't manually wire backdrop close, dismiss-button onclick, `tabIndex=-1`, or post-`showModal` `.focus()` calls.

**Promise-returning dialogs** (Confirm, Alert, Download, MergeConflict) wrap their body in `<form method="dialog">`.
Result-producing buttons declare their result via the standard `value` attribute; the browser closes the dialog and sets `el.returnValue` to the clicked button's value on submit.
The close callback reads `el.returnValue` to resolve the promise.
The X close button stays *outside* the form and is `type="button"`; cancel buttons are inside the form but `type="button"` so they close via `.dialog-cancel-btn` delegation rather than submitting an empty value.
For dialogs whose primary button has a computed result (Download), do the harvest in the close callback after checking `el.returnValue === 'ok'`.

## Understanding Grawlix

Grawlix today serves two activities: building a unified wordlist (curation, rescoring, merging, downloading) and using it as a construction aid (search/filter while filling a grid).
Each feature's user-visible behavior is described in the doc that owns its area (index above); what users themselves read is the in-app Help dialog (`ui/dialogs/help.js`).
