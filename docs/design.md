# Design

The shape of Grawlix's UI and the architectural choices behind it.
Each section describes both what the user sees (labels, defaults, keys, edge cases) and why it is built that way — what alternatives were rejected, what constraints shape things — plus the architectural surfaces a contributor needs to orient.

Subsystems with enough design to stand alone have their own docs, which hold their user-visible behavior and their whys in the same way, and this one defers to them: [`wordlists.md`](wordlists.md) (wordlist data and management), [`entry-panel.md`](entry-panel.md), [`pipeline.md`](pipeline.md) (how a tool stack runs), [`segmenter.md`](segmenter.md), [`umiaq.md`](umiaq.md), [`tools.md`](tools.md) (the tool catalog), and [`worker-protocol.md`](worker-protocol.md).
As plans ship, the `distill-design-doc` skill folds them into this file or the subsystem doc that owns the area.

## Workspace and sidekick

Constructors use Grawlix in two modes that share one UI:

- **Workspace** — typical during theme generation.
  The user lives in Grawlix: plays with tools, searches and filters the wordlist, grooms My Edits.
  Sessions are longer; exploration is open-ended.
- **Sidekick** — typical while filling a grid in another tool (Crossfire, Ingrid, Crossword Compiler, Crosserville).
  The user pops over to look something up, rescore an entry, type a comment, and goes back to filling.

Neither mode is primary.
The workspace-leaning design accommodates sidekick mode for free as long as load is fast and chrome isn't loud — sidekick is just "brief use, leave."

Entry lookups (Wiktionary definitions, Wikipedia, and thesaurus inline, plus link-outs to Google, OneLook, XWord Info, Crosserville, Crossword Reference, and Puzzmo) are differentially valuable to constructors using grid software without built-in lookup.
Crossfire and Crossword Compiler are the populations that benefit most; Ingrid has Google integration and Crosserville has clue lookup, so those populations need Grawlix-side lookup less.

Mobile is a third mode — theme research on the go (subway, Discord), where a constructor wants to act on an idea before it evaporates.
It runs the same UI as desktop, responsively narrowed — no control is recomposed for mobile, only narrowed.
The one exception is overlays.
Below 760px, modal dialogs dock to the bottom as full-width sheets that slide up (a `@starting-style`/`allow-discrete` transition, disabled under reduced-motion), because a centered dialog at its fixed pixel width overflows a phone.
The entry panel is its own responsive case ([`entry-panel.md`](entry-panel.md) § *Opening and closing*): a fixed-width column floating over the table's right edge on wide viewports, and below ~1000px a full-screen overlay.
Both shells slide in from the right (a `@starting-style`/`transform` transition, disabled under reduced-motion) and are dismissed by the browser Back gesture/button (it parks a history entry while open — [`entry-panel.md`](entry-panel.md) § *Opening and closing*).
Both are positioned entirely in CSS — no cell anchoring, no inline coordinates — so the surface holds still while you type.

## The shell

**Everything stays in the browser.**
There is no account, no login, and no server-side storage: wordlists, edits, and settings live in the browser's localStorage and IndexedDB on that device.

**The whole document scrolls.**
The brand header, the screen, and everything in it share one document-level scroll — no nested scroll container.
The header and the wordlist bar scroll away with the page; the screen fills the full content width below them.
As the user scrolls into the entries table, a sticky region (tool stack → stats bar → entry headers, the search bar being the tool stack's last row) pins to the top of the viewport — the only chrome that pins, so a phone keeps most of its height for entries.
One scrollbar, the document's.

`html` carries `overflow-y: scroll` to keep the scrollbar gutter present whether or not content overflows, so a short result set (no scrollbar) and a tall one (scrollbar) lay out at the same width — the page doesn't jump horizontally as filtering grows or shrinks the list.
On mobile the scrollbars are overlay-drawn and reserve no space, so the declaration is inert there — which is fine, since the shift it prevents only happens with classic desktop scrollbars.

A scoped scroll container — a centered, max-width card inside a viewport-height `<main>` that owns the only scrollbar — behaves badly on mobile: it kills pull-to-refresh, and pinch-zoom leaves the pinned header chrome stranded off-screen.
So the app uses a plain document scroll with a full-width screen.

**Three boxes on a darker page.**
The wordlist bar, the tools (tool bar, tool stack, and search bar), and the entries table with its stats bar each sit in their own rounded box, a few pixels apart on `--desk`.
The gaps show what belongs together: everything that shapes the results is in the tools box, and the stats bar describes the table it's joined to.
The gap above the tools stays when they pin, except where there are no side gutters, and the pinned layers are painted `--desk` so entries scrolling behind don't show through the gaps or the rounded corners.
On a screen under 600px wide the boxes run edge to edge, with gaps only between them, so entries lose no width; while scrolling, the tools pin flush with the top of the screen.
The entries box ends with the same gap below it, and a short list stretches the box to the bottom of the window, so the page doesn't change shape as filtering shrinks the list.

**Header is brand chrome only.**
Wordmark on the left, the personal text (the byline, whose name links to email, plus GitHub) in the center, settings/help on the right.
Per-wordlist state, sync indicators, and wordlist pickers stay out — those would tie the header to ephemeral state, and they have their own home on the wordlist bar below.
There is no top-level navigation, because there are no top-level views to navigate between: Grawlix is one screen, and the personal text sits in the brand row's center where nav would otherwise go.

**Settings.**
The header gear opens the **Settings** dialog (`ui/dialogs/settings.js`), one row per setting:

- **Dark mode** — a segmented **Auto** / **☀ Light** / **☽ Dark** control, stored in the standalone `darkMode` localStorage key (default `auto`).
  Auto follows `prefers-color-scheme` and re-applies live when the OS setting flips.
  Alt-M cycles the three from anywhere and confirms with a toast (`Dark mode: Light`).
- **Auto-update wordlists** — [`wordlists.md`](wordlists.md) § *Fetching & updates*.
- **Output format** — [`wordlists.md`](wordlists.md) § *Output format*.
- **Reset browser data** — a **Reset** button that, behind a confirm, wipes Grawlix's localStorage keys and IndexedDB and reloads (`resetAllDataAndReload`).
  It empties the database rather than deleting it, because a delete waits for the worker to close its connection.

**The wordmark is the start-over button.**
It's a real `<a>` pointing at the bare URL — the affordance every site trains you to expect — but a plain click doesn't reload.
`resetView` clears the query string, re-runs `Router.applyURL()` over the now-bare URL, re-renders the panel, and scrolls to the top: the same end state a reload reaches, without re-reading IndexedDB and rebuilding the worker's corpus.
It does all this even when the URL is already bare, because the Search bar holds state the URL leaves out: an unchecked match mode keeps showing the last mode picked, and a reset puts it back to **Whole entry**.
Re-applying the empty URL rather than hand-clearing the stack and sort keeps one definition of "default state" — the boot path's.
Only URL state resets; scope and score filter are localStorage, so they survive exactly as they would across a reload (§ *Out of scope for the URL*).
The `href` stays real so ⌘-click and middle-click still open a clean app, and modified clicks are passed through untouched.

**One screen — the selected wordlist is the corpus.**
A single screen: wordlist bar, then the sticky region (tool bar → tool stack → stats bar → entry headers) over the entries table.
`state.selected` — either `MERGED_ID` (the merged `All Wordlists` view) or one source wordlist — names *what the user is looking at*, and the entries table, the tool pipeline, the stats bar, and the histogram all reflect it.
Selecting `All Wordlists` is the merged view and the 95% case; selecting a source scopes everything to that source.
The data model underneath is untouched (merge, rescore, pipeline, caches, disk sync) — the screen is a composition of the view layer plus one new capability, scoping.
The keystone — *scope, not filter* — and the editing model that follows from it are the subject of [`wordlists.md`](wordlists.md) § *Scope: the selected wordlist is the corpus*.

Per-wordlist scope is the organizing idea, and it's the load-bearing reason the wordlist picker is just a dropdown on the bar: scope is a selection, not a place to navigate to, so the picker needs no UI region of its own.
Filtering tools by wordlist, sorting and editing a single wordlist's entries, and viewing the merge are then all the same screen with a different selection.

**The tool bar pins above the tool stack.**
It holds a Tools button, which drops down the index of every tool, and the user's favorite tools, one click each (§ *Tool index & stack*).
Every tool stays in reach however far the table is scrolled, for 41px of height.

**Stats bar always renders, even for empty wordlists** — a zero entries count and a flat histogram baseline.
Uniformity over an "empty placeholder" treatment.

**Score ranges come from data, never from code.**
Wordlist scoring conventions vary widely — 0–100, 0–60, 1–10, 200–2000, even negative numbers.
Anything that depends on a min or max — histogram bins, score colors, filter ranges — derives them from the rescored entries actually present in the merged set.
This applies to the empty-data path too: when nothing has loaded, the range is *unknown*, not a hardcoded default.
Stamping in `0–100` or `0–60` as a fallback is a recurring source of the same bug — it works in testing and quietly misrepresents anyone whose scores sit elsewhere.

**Table is always visible**, even at idle with no search active.
The idle and search views are *the same view, just filtered*; live keystroke-to-result feedback depends on continuity.
Filling sessions also treat the table as the working surface (type a word, edit its score, clear the search, repeat).
Smart-default landings (recent edits, top-scoring, etc.) were considered and rejected; alphabetical-by-default is consistent with how filtering narrows during search.

**Landing: `All Wordlists` on first run, last scope thereafter.**
The four publisher wordlists fetch automatically in the background, so the app has data to query right away and a new user can start doing wordlist tricks immediately without thinking about wordlist management.
`state.selected` is sticky ([`wordlists.md`](wordlists.md) § *Scope: the selected wordlist is the corpus*) — a returning user reopens to whatever they were last looking at; only a fresh user, or one whose last scope has vanished, lands on `All Wordlists`.

**Sticky region: tool bar → tool stack → stats bar → entry headers.**
Four pinned bands: the tools to pick from, then in pipeline-output order the stack the user is editing, the readout describing its output, and the column headers labelling the rows.
The tool bar sticks to the top of the window, and the other three stick below it as one block, `.sticky-stack`.
`publishBarHeights` measures the bar into `--tool-bar-h`, the block's `top`, and the whole region into `--pinned-h`, for anything that scrolls a row into view.
The tool stack always ends with the permanent search bar as its last row, and shows just that bar before the user adds a tool, so Grawlix with no tools looks like a plain search box — see *Tool index & stack* below.

**One bar, one story.**
The stats bar carries the counts, the score-range control paired with its histogram, the length filter, and the Share control.
The count describes the score-range-filtered output; the histogram projects the unfiltered pipeline output with the bracket overlaid, so dragging the range narrower shows what's being trimmed instead of bars disappearing past the bracket.
A comma-list range draws one bracket per run of adjacent matching bars, so the gap between `30-40` and `60+` reads as unselected; dragging always writes a single range.
The histogram sits *between* the counts and the score box: it's stats about the entries on one side and the filter's visual twin on the other, so the middle is where it belongs, with the exact control (the box) and the visual one (the histogram) adjacent.
Left → right: `Entries N   Groups N` · `histogram + Scores [range] + Lengths [range]` · `Share ▾`.
**Entries** counts what reached the end of the pipeline: chain rows on a flat pipeline, surviving member chains across every visible group with a tool in all-mode, where **Groups** rides alongside.
A tuple search (Umiaq with a `;`, Weave, Double date) reads **Results** instead, with a trailing `+` and a *Results incomplete* tooltip when the tool hit its result cap.
So does a filter that can show an entry on several rows, since the count is of rows ([`pipeline.md`](pipeline.md) § *Repeated rows*).
Clicking a histogram bar sets the score range to that bar's bin, and dragging across bars sets the span they cover; clicking a bar already inside the current range clears the filter.
The two filter boxes are load-bearing and always hold; when the bar would overflow the histogram collapses first, then the counts.
Both share the `.range-filter` class, which is what the overflow guard measures — a filter box added without it silently overlaps the Share control instead of triggering the collapse.
On a phone the histogram is the price of the second box — a second filter's width moves the collapse threshold up, so it sheds at a wider window than it would with one box.
No exact figure is recorded here on purpose: it shifts with any padding or box-width tweak, and `stats-bar-layout.spec.js` pins the ordering (histogram sheds, then the counts; the filter boxes never do) rather than a number, for the same reason.
Sorting lives on the column headers below, not in this bar — see [`pipeline.md`](pipeline.md) § *Sort axes per tier*.

**No side panel.**
The tools drop down from the pinned tool bar, and disk sync's signals live where the scoped list lives — the sync button in the wordlist bar (see [`wordlists.md`](wordlists.md) § *Disk sync* below) — rather than in the global chrome.
A collapsible side panel was considered and rejected: it would pull these surfaces off the main vertical flow into a persistent secondary region, working against the single-screen layout.

**Installable as a PWA.**
A web app manifest (`site/manifest.webmanifest`) plus icons (`site/icons/`) and a `theme-color` make Grawlix installable through the browser's own install affordance (the address-bar install icon, "Add to Home Screen", etc.) — there is no in-app install button.
No service worker: Grawlix is online-only by choice, which trades offline support for a much smaller blast radius — it sidesteps the failure mode where a stale cached service worker bricks installed users after a deploy.

**Mechanics worth knowing:**

- The screen uses `overflow: clip`, not `overflow: hidden`.
  The latter establishes a scroll container that breaks `position: sticky` for descendants, trapping the sticky region.
  `overflow: clip` contains stray child overflow without that side effect.
- The sticky region's heights (`--tool-bar-h` and `--pinned-h`) are re-measured by a ResizeObserver; the entries table uses `--pinned-h` to keep a keyboard-scrolled row out from under the region.
- The virtual scroller listens for `scroll` events in **capture mode** on `window`, computes its visible slice from the host's `getBoundingClientRect()` against `window.innerHeight`, and slices a window of rows out of a full-height sizer.
  Capture is required because scroll events don't bubble.
  The math is viewport-relative and works directly against the document scroll.

## Keyboard shortcuts

The global shortcuts, where Ctrl/Cmd means Cmd on Apple platforms and Ctrl elsewhere, never both, so macOS text fields keep their Ctrl+F and Ctrl+K cursor bindings:

- **Ctrl/Cmd+F** — find in the entries table (§ *Find in page*).
- **Ctrl/Cmd+G** or **F3**, plus **Shift** — find next or previous match.
- **Alt-T**, or **Ctrl/Cmd+K** — open the tool index.
- **Alt-S** — focus the permanent search bar's pattern.
- **Alt-W** — toggle the match-mode checkbox of the focused Search, Regex, or Phone search row, else the permanent search bar's (§ *Match modes*).
- **Alt-C** — focus the score-range box.
- **Alt-L** — focus the length box, unless it's disabled for a tuple tool ([`pipeline.md`](pipeline.md) § *Length filter*).
- **Alt-A** — add an entry, same as the floating **+** button: a blank entry panel that saves into My Edits; inert while the panel is already open.
- **Alt-↑ / Alt-↓** — walk to the previous / next entry with the entry panel open, saving the current edit ([`entry-panel.md`](entry-panel.md) § *Walking a set*); with it closed, they move the table cursor like the plain arrows.
- **Alt-U** — focus Undo, or whatever action the newest toast offers.
  The toast stays up while its button has focus, and focus goes back where it was afterward.
  The key is left alone when no toast offers an action, and in text fields on Apple platforms, where Option-U types an umlaut.
- **Alt-M** — cycle dark mode (§ *Settings*).
- **Alt-0 … Alt-9** — retier a score in All Wordlists or My Edits: the open tier picker's entry, else the selected rows; Alt-0 is the lowest tier.
  In the entry panel it fills the Score field without saving (§ *The score cell is a tier quick-pick*).

The Alt shortcuts and Ctrl/Cmd+K live in one document `keydown` handler, `onShortcut` (`app/events.js`).
While a dialog or the entry panel is open, the ones that act on the page behind it do nothing; Alt-M and Alt-U still work, and Alt-digits still work in the entry panel.
They match `e.code`, not `e.key`, because macOS Option turns `e.key` into a symbol (Option-S is `ß`).
The entries table's own keys (arrows, Shift/Ctrl selection, Space, Enter, Esc, Delete) are in § *Keyboard navigation & multi-select*.

## Wordlists & setup

Wordlist data and its management — scope, the wordlist bar, the manage panel and its rescore editor, rich entries, disk sync, output format, fetching and updates, and rescore rules — have their own doc, [`wordlists.md`](wordlists.md).
The entry panel, which edits single entries across wordlists, is in [`entry-panel.md`](entry-panel.md).

## Tool index & stack

Tools live in two places: an **index** that drops down from the pinned tool bar, and the **tool stack** beneath that bar.
The index is browseable; the stack is the user's current pipeline.
The chrome and the pipeline runtime are shipped; the tool catalog — which tools are shipped, which are planned, with their icon, name, description, and example — lives in [`tools.md`](tools.md).
Chaining extensions and other planned tool work are tracked in [`planned/tools.md`](planned/tools.md).
Tool output lands in the entries table (§ Entries table) as **chain rows** ([`pipeline.md`](pipeline.md) § *The chain-row model*) — or, with a group tool in the stack, as **group rows** ([`pipeline.md`](pipeline.md) § *The group-row model*).

**Single catalog drives every surface.**
Each tool is one record in `TOOLS` (`name`, `icon`, `category`, `released`, `desc`, optional `shortName`, `details`, `keywords`, `examples`, `params`, `kind`, `input`, `output`, a `run` for filter/transform tools or a `group` for group tools, optional `glyph` / `findReplace` / `replaceName` / `prepare`); categories come in the order of a parallel `TOOL_CATEGORIES` list, and each category's tools in the order of `TOOLS`.
`details` is HTML, for code and inline icons.
Index names, favorites, stack-row labels, and the search bar's `Search` label all render the inline icon-and-name pair through the shared `buildToolLabelHTML` helper.
Adding a tool means adding one entry — every surface that names tools picks it up — and the helper guarantees the icon-and-name pair looks identical wherever it appears.

**The index is a list of names with one card.**
Every tool's name sits under its category in columns, all visible at once on a desktop, and a detail card beside them describes one tool: what it does, examples, and buttons to add it.
Names alone keep a catalog of dozens scannable, and a single card has room to explain a tool properly.
Hovering a name previews its card, clicking selects it, and leaving the names returns to the selection.
**Add** appends the tool to the end of the user stack and closes the index; double-clicking a name does the same.
A tool that always groups, such as Stress shift, can't join a stack where another tool groups or has its `✱` on ([`pipeline.md`](pipeline.md) § *The group-row model*).
Its name and **Add** button dim, and its card says why, naming the tool in the way; trying to add it anyway shakes that line, and a click on a dimmed favorite shows it as a toast.
The reason is never only a tooltip, which touch can't reach.
On a phone the index fills the window below the tool bar, edge to edge; its names run in two columns and it opens without a card; tapping a name brings one up along the bottom edge.
Below 560px wide or 650px tall, that card is slimmed to one line of buttons, the description, and one example.
A larger window, like an unfolded iPhone Duo held upright, gets the full card, capped at 65% of the index's height so names stay in view above it; past that its examples scroll.
In a window under 300px tall, such as a page zoomed to 400%, the card follows the last name and scrolls with the list, since pinned it would leave the names no room.
Otherwise it's fixed to the window, so it holds still while the names or the page scroll; in an iOS rubber-band bounce Safari moves even fixed elements, so it travels with the page.

The index ([`ui/tool-index.js`](../site/src/ui/tool-index.js)) opens from the Tools button, `Alt-T`, or `Ctrl/Cmd+K`, in place, without scrolling the page.
Its find box filters by dimming rather than removing, so the names never move.
A phone lists only the matches instead, and puts the card away while the find box has focus, since an on-screen keyboard leaves room for a few names at most; tapping a match drops the keyboard and brings its card back.
Focus stays in that box, a combobox over a listbox of names, and the arrow keys move the selection: up and down through the names, left and right between columns, Home and End to the ends.
Once there's text in the box, left, right, Home, and End go back to moving its caret, and up and down visit only the matches.
Enter adds the selected tool, Tab moves on to the card's buttons, and tabbing past them closes the index.
Escape, the Tools button, or a click outside closes it too, but the index nearly fills a laptop screen, so it also has an ✕ at every width.
The ✕ isn't a Tab stop, since it would come between the find box and the card.
`findTools` ([`engine/tool-finder.js`](../site/src/engine/tool-finder.js)) matches names first; when none match it reads the query as a description, against each tool's `keywords`, `desc`, and category, so `acronym` finds Initialisms.

**Examples are hand-picked data.**
A tool's `examples` are literal text with the highlights written in ([`engine/tool-examples.js`](../site/src/engine/tool-examples.js) has the notation).
Computing them live from the user's list would compete for the one pipeline worker and its caches, with the phonetic tools waiting on their dictionaries, and would pick duller ones.
A unit test runs every example through its tool, so one can't drift from what the tool does.

**Favorites live on the tool bar.**
A star on the detail card adds the tool to the bar, in the order starred, and marks its name in the index without moving it.
Clicking a favorite adds the tool with no further step.
The bar starts with `DEFAULT_FAVORITES`, and nothing is stored until the user changes a star, so anyone who never has follows that list as it changes.
From then on the `favoriteTools` localStorage key holds their whole list of slugs ([`data/favorites.js`](../site/src/data/favorites.js)); slugs the page doesn't know are skipped but kept, since lab pages share the key and have tools of their own.

**Hovering a tool's name explains it.**
A hover card ([`ui/tool-tip.js`](../site/src/ui/tool-tip.js)) with the tool's description and all its examples, the same ones its index card shows, pops up under the name of any stack row, the Search bar included, and under a favorite on the bar.
It floats over the page, so nothing moves to make room.
It's the index's card without the heading, since the name is right above it.
Both cards have the **Favorite** star, and **Add** on a favorite's card adds the tool.
A row's card has no Remove, which would only repeat the row's ✕ and crowd the buttons onto a second line.
A filter row's card also has **Invert results** ([`pipeline.md`](pipeline.md) § *Inverting a filter*); a reversible tool's has **⇄ Switch to** its other direction ([`pipeline.md`](pipeline.md) § *Inverting a transform's direction*).
Both come last, after the star, and a favorite's card and the index leave them out, since they have no row to change.
Unstarring from a favorite's own card takes the favorite off the bar, and the card goes with it.
It waits a moment before appearing, then follows the mouse from one favorite to the next without waiting again.
It stays while the mouse is on the name or the card, with a short grace period for crossing between them.
A press elsewhere or any key puts it away, and it stays away until the mouse leaves the name.
On a touch screen a tap on a row's name opens and closes it; a favorite's tap adds the tool, so its explanation is in the index.
A row's name is a Tab stop: Enter or Space opens the card and moves into its buttons, and Escape, or tabbing past either end, goes back to the name.
Without that, nothing on the keyboard could invert a row.
Tabbing to a favorite shows its card too, though its buttons are for the mouse and touch: Enter already adds the tool, and the index has the star.
A favorite that can't be added right now keeps its plain tooltip saying why.

**The search bar is always present; user tools sit above it.**
`#tool-stack` always exists, holding at least the permanent Search bar as its last row.
Before the user adds a tool the stack is just the bar — which looks exactly like a standalone search bar.
Adding the first tool inserts a row above the bar.

**Search is a tool.**
The search bar *is* a `search` row — the permanent last row of `ToolStack`'s stack, and so the permanent last step of every pipeline.
`ToolStack` keeps the invariant that the stack always ends with a Search row; that row is undeletable (no remove button) and renders with its own `.search-bar` chrome instead of the plain `.tool-row` layout.
Both `.tool-row` and `.search-bar` are flat CSS grids with the same shape — drag handle, label, `.tool-row-main` (the row's center cell), and an asides slot — so the line-1 controls vertically center against each other and a row-2 replace input opens cleanly below them; see *The find/replace widget*.
The search bar holds nothing but the search inputs: pattern, the match-mode control, and (when expanded) the replace input.
Score range and sort are view-config and live in the stats bar below, not on the search row.
The pattern, replace, and match-mode state live in that row's `params`, like any tool row.
`search` is also in the index, so a user can add extra Search rows above the bar.
Search has no special-case input builder: every Search surface — the permanent bar and added Search rows — draws its inputs through `buildToolRowPartsHTML` / `buildParamHTML`, the one generic renderer every tool's params use, wired by delegated `data-row`/`data-key`.
Search carries a `replace` param like Regex (see *The find/replace widget*), so a Search row expands from a filter into a search-and-replace transform.
Folding search into the pipeline — rather than running it as a scroller-side filter outside the stack — makes it compose like any tool and lets the unification pass see search highlights ([`pipeline.md`](pipeline.md) § *Symmetric unification*).

**Search syntax.**
A Search pattern is letters plus five wildcards: `?` any letter or digit, `#` a consonant, `@` a vowel, `*` any substring, and a class `[abc]` / `[^abc]` / `[a-m]` (`[0-9]` too).
A `|` between patterns finds entries matching any of them, each side a complete pattern under the same match mode: `ale|porter` as a whole entry is exactly *ale* or *porter*.
There are no parentheses, so a pipe always splits the whole query; anything fancier is Regex's job.
An empty side is ignored, so a half-typed `ale|` is still just `ale`.
Head off, Back off and the rescore rules' `pattern` field take the same patterns, pipes included.
Every pattern runs against an entry both as written and as its letters alone, matching if either does, so `theirs` finds `the IRS` while a typed `co-op` finds only `co-op`; a `?` counts grid squares, never a separator ([`wordlists.md`](wordlists.md) § *Dual-arm search*).
Focusing the pattern pops the wildcard cheat sheet (§ *Cheat-sheet popovers are a per-param opt-in*).

**Match modes.**
Unchecked, a pattern matches anywhere in an entry; checked, the mode picker offers **Whole entry**, **Starts entry** (`cat` matches `cats`, not `scat`), **Ends entry** (the reverse), **Whole word** (`cat` matches `cat` and `cat food`, not `copycat`), and **Spans words** (`heir` matches `the IRS`, not `theirs`).
Clicking the mode name toggles the constraint, the arrow beside it opens the picker, and picking a mode turns the checkbox on.
On a run-together list the first search in a word-relative mode pauses a few seconds while every unspaced entry is read; later searches reuse the readings.
Offline, before the segmenter's corpus has been fetched, a run-together entry counts as one word.

Search and Regex carry one `mode` param (`MATCH_PARAM`, `tools/shared.js`) that constrains where a match sits relative to the entry's words: absent (anywhere), `full` (whole entry — the anchored `^…$` wrap), `start`/`end` (anchored at one end — `^…` or `…$`), `word` (whole words — the match's first letter starts a word and its last letter ends one, possibly covering *several* complete words so a norm-arm query can match an exact phrase), or `span` (spans words — the match's letters straddle a break, the hidden-theme hunt: `heir` finds `the IRS`).
A **word break is whitespace, any dash, or a slash; an apostrophe, period or ampersand is not** (`isn't`, `U.S.` and `AT&T` are each one word) — the policy lives in `WORD_BREAK_RE` (`engine/norm.js`) beside `splitWords`, `isUnspaced`, and `wordBreaks`, which answers an entry's breaks as norm offsets, and the two predicates over them, `isWholeWords` and `spansWords`.
The rule is written for well-typeset lists, where an en dash or a slash separates words, rather than tuned to how today's lists happen to be punctuated.
Only word logic shares it: literal spaces in Search and Umiaq patterns, the segmenter's space-joined encoding and the export format axes keep their own whitespace handling.
A display-coordinate match is projected onto the norm first (`displayRangeToNorm`), so both gates run in one coordinate space; the projection counts letters, which drops a separator at either edge (a `\s` a regex extends onto a space) rather than letting a one-word match that touches a break count as spanning.
**A run-together entry reads its breaks from the spacing table** ([`segmenter.md`](segmenter.md) § *The spacing table*): `wordBreaks` takes a `SpacingReader` and, for a display with no break of its own, uses the reader's `best` reading — the reading Space out's One shows and Initialisms keys on — so `at` spans `DATATABLE` and `cat` is a whole word in `catfood` on a bare list exactly as they would be on a spaced one.
It is `best`, not Rhymes' `guess`: the gates exist to reproduce authored spacing, and the compound tier answers a different question (how to split a word that is one word), which would make `roll` a whole word in `rickroll` on a bare list but not on a spaced one.
Authored spacing always wins: an entry written with a break is never re-read, since the guess can disagree with it and a gate built on the guess would contradict the spacing on the row.
Search and Regex build the table in `prepare` whenever a word-relative mode is on (`matchModeSpacing`, `tools/shared.js`) — eagerly, because a short pattern's candidates run to hundreds of thousands and reading each on the spot would cost seconds per keystroke; Hidden anagram reads on demand, since its anagram window leaves few candidates.
All three declare the unigram asset only while such a mode is on (`assets` is a function of params, read through `toolAssets`), because the Search bar never leaves the stack and a flat declaration would pin the corpus for the session; the worker reaps assets whenever the *set* its stack needs changes, so the bar's mode toggling frees and reloads the corpus like any other row.
Each declares a sync `replay` ([`pipeline.md`](pipeline.md) § *A highlight re-derived at render time gets a `ctx`*), since its `prepare` is async.
`matchModeOk` reads an entry's breaks on its first match rather than up front, so an entry the pattern rejects never costs a table lookup, and a spanning candidate shorter than two letters is rejected before the lookup.
`full`, `start`, and `end` are anchors on the compiled regex (`anchorPattern`, `engine/search.js`, non-capturing so Regex's `$N` backrefs keep their numbers); `word`/`span` are **per-match gates** (`matchModeOk`, `engine/search.js`) applied wherever matches are iterated — the Search matcher's dual arms, `regexExecAll`, and `execMatches` for replace mode, where only gate-passing matches are rewritten (an entry whose every match fails the gate drops).
One subtlety is load-bearing: when a gate rejects a match the scan resumes from **one past the match's start**, not its end, because an accepted match can overlap the rejected one (`at.` on `data table`: the rejected `ata` at 1–4 hides the spanning `ata` at 3–6).
Search also scans each side of a `|` separately under a gate (`nextMatch`), because a joined regex offers only the first side that fits at each spot: for `cat|cats` as a whole word in `cats`, the gate rejects `cat` and `cats` would never be tried.
Highlights show only gate-passing matches.
In the UI the param renders as a split control (`.tool-row-match`): a checkbox-plus-label toggle (`.match-mode-toggle`, reading Whole entry / Starts entry / Ends entry / Whole word / Spans words) sits beside a caret button (`.choice-arrow`) that opens the mode menu — the overflow-menu convention where the body performs the primary action and only the caret reveals the options.
Clicking the label toggles on/off (it's a native `<label>` over the checkbox; Alt-W toggles it too); clicking the caret opens the menu (`toggleChoiceMenu`, the shared choice dropdown in `components.js`: a top-layer `.split-btn-menu` singleton under the whole control rather than an in-row dropdown, because `.tool-row` clips overflow).
Picking a mode auto-checks the box, and unchecking leaves the wrapper's `data-mode` and label in place as the memory of what re-checking will enable — the displayed mode is the single source of truth, so the shown and applied modes can't diverge.
The URL key is `mode=full|start|end|word|span`, absent when off; the retired `whole-word` bare key decodes as `mode=full` (an alias kept per § *Stable links*) and re-encodes as the modern key.
**Hidden anagram** takes just the spanning constraint as a standalone `Spans words` checkbox — anywhere/spanning are its only meaningful extents (a whole-entry anagram is the Anagrams tool), and its window scan keeps sliding past non-spanning hits, so a later spanning window still matches.
Its param shares the `mode` key (a value-carrying checkbox, `mode=span` in the URL; any other mode value decodes as off), so growing it into the full mode menu later won't break links.

`rerenderRows` rebuilds only the user tool rows on a stack mutation, leaving the Search bar's DOM untouched — so its input focus survives an add/remove.
A rebuilt row's focus goes to the same control in the new row, or the next row's when the row is gone (`keepFocus`, `ui/focus.js`).
A full re-render (`mountPanel`) does rebuild the bar.

**The find/replace widget.**
A tool flagged `findReplace: true` — Search, Regex, and Phone search — splits its `pattern` and `replace` inputs across the tool row's two grid rows.
Row 1 carries the pattern input with a caret button to its left (both inside `.tool-row-main`, the row's center cell), vertically centered alongside the drag handle, label, match-mode control, and remove X. Row 2 carries the replace input as a `.tool-row-replace` cell in the same grid column as `.tool-row-main`, hidden until the caret expands — so the replace input lines up directly under the pattern while the row-1 controls stay pinned to row 1 instead of centering between the two lines.
Same layout at every width — no side-by-side, no breakpoint.
Expansion is the presence of the `replace` param (`isReplacing`, `tools/shared.js`): the caret adds the key when it opens — seeded from whatever the hidden input holds, empty included — and deletes it when it closes, so a shared link carrying a replacement opens already expanded.
All three are filter/transform hybrids keyed on that presence — `kind: params => isReplacing(params) ? 'transform' : 'filter'` — so an open, empty replace field is **delete mode**: the match is cut out of the entry.
The row's label reads **Replace** (**Phone replace** for Phone search) while the field is open — `row.name()` picks the catalog record's `replaceName` the way a reversible tool's picks `reverseName`, and the caret handler rewrites the name span in place rather than re-rendering the row, which would rebuild the hidden replace input and lose its kept text.
Presence is the test because a blank field's text can't say whether it was ever opened; the caret is what tells a deletion from a plain filter.
The URL carries the empty form as a bare `replace=` (the param's `encodeEmpty` flag — the encoder drops every other empty value), so delete mode survives a reload or a share.
Every caret toggle flips the row's kind, so every toggle re-runs the pipeline and rewrites the URL.
Collapsing drops `params.replace` — a collapsed row is always a pure filter — but the replace `<input>` is hidden, not destroyed, so re-expanding restores its text.
A deletion that empties the entry emits nothing (`runReplace` drops an empty output norm), so `*` in delete mode can't coin blank entries under **Allow unlisted**.
Inputs are placeholder-labelled, not `<label>`-prefixed.
The shared renderer (`buildToolRowPartsHTML` → `buildParamHTML`) packs each row's text inputs, number inputs, and checkbox asides into one `.tool-row-main` flex cell; `findReplace` just emits the extra `.tool-row-replace` child, and the surrounding tool-row grid is what makes row 2 first-class.

**The Rebus pair list.**
Rebus is the catalog's first **synthetic-emitting** transform — it produces symbol forms (`BARSTOOL → BARSⓉ`) that exist in no wordlist, so unlike Search/Regex replace it skips the `norms` existence check and emits `[entry]` tuples (just the text); the executor's synthetic-atom path gives the output a live getter onto the input entry's score.
Its `string` input is a **literal**, normalized through `toNorm` and matched case-insensitively on both norm and display, then projected back onto the display so the output keeps the entry's case and spacing; every active string→symbol pair is applied at once into a single output.
Wildcards were supported and removed: they let the replaced letters vary per entry, which is only legible while the input atom is on screen, and the input carries nothing else — you typed the string being replaced.
Hiding it (`input: 'hidden'`) is what made the flexibility a liability, and the general lesson is that capability nobody validated becomes a constraint that outlives its usefulness.
The user-visible tool is in § *Rebus*.
Its UI is the catalog's first use of **repeatable params** (`repeat: true`): `string` and `symbol` are parallel arrays rendered by `buildPairListHTML` as a vertical stack of `[string] → [symbol]` pair rows; once there are two, every row carries an inline `×`, and the last row carries the inline `+` (where the eye lands when the rows run out).
The `symbol` box opens `SymbolSuggest` — a body-parented popover sharing `PopupHelp`'s on-screen `positionPopover` — on focus, inserting a circled letter, circled digit, or symbol on click.
The pair-list branch short-circuits `buildToolRowPartsHTML` (`params.some(p => p.repeat)`), so the generic renderer is untouched.

**Tool rows are drag-reorderable.**
Each user tool row carries a drag handle (`buildDragHandleHTML`, the same `≡` affordance wordlist cards use); dragging it reorders the row within the user portion of the stack via `reorderAt`.
The handle itself is the drag source — not the whole row — so a drag begun inside a param input still selects text.
The permanent Search bar isn't draggable: it carries a hidden placeholder handle (`aria-hidden`, `visibility: hidden`) so its `Search` label still lines up with the tool labels above it, and `reorderAt` clamps both indices out of the bar's slot so it stays pinned as the last row.

**A Search row can drop *below* the bar — and only a Search row.**
The invariant that keeps the bar permanent is "the last row is a Search row," not "this particular row is the bar," so dragging one Search row below another is fine: the dropped Search row becomes the new last row (and so the new bar, picking up `.search-bar` chrome), while the displaced old bar lands in the user portion as a plain Search tool row.
Any non-Search tool is still held above the bar.
The bar joins the drag's *drop targets* (`itemSelector` gains `.search-bar`) without becoming a drag source — its handle stays `aria-hidden` — and `makeReorderable`'s optional `canDrop(fromEl, beforeEl)` veto suppresses the below-bar drop line for everything but a Search row.
The commit (`moveBelowBar`) splices the row to the stack's end and rebuilds the whole stack via `rerenderAll` — not `rerenderRows`, which preserves the bar's DOM in place and so would leave the displaced bar stale and duplicated.
Because the move is a real array reorder, it round-trips through the URL like any other (`search=&search=foo` — see § *URL state*).

**Cheat-sheet popovers are a per-param opt-in.**
A tool param declares an optional `help` HTML string on its schema; `buildHelpHTML` produces the standard markup — a `<kbd>`-and-description grid plus an optional footer link — but `help` accepts any HTML.
At load time `PARAM_HELP` is built from every param that declares `help`, keyed `toolKey/paramKey`.
`buildParamHTML` emits a matching `data-help` attribute for any text or slider param that declares `help`, and `attachHelpPopups` binds a `PopupHelp` popover to *every* `data-help` input found by a document-wide scan, resolving its content through `PARAM_HELP`.
It runs whenever the panel re-renders and an anchor may have been rebuilt — `mountPanel` and `rerenderRows` — destroying the prior popovers and rebinding from scratch each time.
Search's `pattern` param carries the wildcard cheat sheet; Regex's `pattern` and `replace` params carry regex-syntax sheets (no cheat sheet covers all of regex, so both link out to regexone.com).
Several **non-tool inputs** ride the same mechanism: the stats-bar score-range filter (`data-help="filter/score"`) and the scoring tiers' score field (`rule/score`).
`PARAM_HELP` carries their content keyed to match each input builder's emitted `data-help` — `SCORE_RANGE_HELP`, `LENGTH_HELP` and `TIER_RANGE_HELP` live in `engine/range.js` beside the parsers whose syntax they document.
`parseRange` reads one range (`n`, `lo-hi`, `lo+`) as `{ min, max }`; `parseRanges` reads a comma list of them (`13, 15`), any of which matches, as an array.
The score and length filters take lists; a scoring tier takes one range, since a tier names one stretch of the scale and the score picker offers its low end as the score to set.
The rescore rules' condition and output fields offer suggestions instead (`wordlists.md` § *Rescore and scoring*).
The rescore editor isn't reached by `mountPanel`/`rerenderRows`, so its `renderDraft` calls `attachHelpPopups` itself after writing the field DOM.
Each input keeps a short `title` — a field label, or the filter's `Alt-C` shortcut — and leaves the syntax to the cheat sheet, exactly as the search bar pairs its cheat sheet with a `Search (Alt-S)` title.
The popover is interactive — a `mousedown`-preventDefault keeps the anchored input focused — so a click on the footer link lands instead of blurring the input and dismissing the popover first.

**Hovering a favorite shows an insertion cursor.**
A `.tool-stack-cursor` — an accent caret-and-line — appears at the seam where the click will drop the new tool: between the last user tool row and the permanent Search bar, or at the top of the stack when there are no user tools yet.
It's parented in the Search bar, absolutely positioned so it adds no height, and removed on mouseleave.
A freshly added row gets a one-shot `.flash` accent pulse; `rerenderRows` rebuilds the user rows on every mutation, so the new row's element is always fresh.

**The new-tools reveal.**
When a boot finds tools the visitor hasn't seen, a full-screen overlay (`NewToolsReveal`, [`ui/new-tools-reveal.js`](../site/src/ui/new-tools-reveal.js)) opens a treasure chest and flies a card for each one out, then into the Tools button on dismiss.
The seen set is the `seenTools` localStorage key, a list of tool slugs ([`data/new-tools.js`](../site/src/data/new-tools.js)); `pendingNewTools` returns the catalog slugs missing from it and the reveal marks them seen.
A first boot seeds the key: a brand-new visitor with the whole catalog, so nothing is revealed, and a returning visitor from before the reveal shipped (one with the `returningVisitor` key) with `RETURNING_BASELINE`.
That baseline is a frozen, hand-written slug list — the catalog as of the release before the reveal — not `Object.keys(TOOLS)`, which would fold every tool added since into the baseline and never reveal it.
So adding a slug to `RETURNING_BASELINE` hides that tool from those visitors, and renaming a tool's slug reveals it again to everyone, since the old slug in each seen list no longer matches.

**New tools wear a badge in the index.**
A **New** badge follows a tool's name for a month after its `released` date, by the visitor's calendar.
Any tool the reveal shows wears one too, however old, until the page is reloaded, so someone back after many months can find what just flew out of the chest.
`isNewTool` ([`data/new-tools.js`](../site/src/data/new-tools.js)) decides, and the index asks it each time it opens, since the reveal runs after the index is built.

**How a stack runs** — the executor, the chain-row and group-row models, the length filter, inversion, the cooperative runtime and streaming, sort axes, and highlights — has its own doc, [`pipeline.md`](pipeline.md).
The sections below cover the individual tools whose design needs more than their catalog entry in [`tools.md`](tools.md).

### Bookends

Bookends finds entries that start with one piece of the typed word and end with the rest: PURSE bookends `(PURS)UIT OF JUSTIC(E)`.
The middle must be non-empty, so the word itself never matches.
An entry that also contains the word whole (PURSES GALORE) still matches, and so does one with several valid splits (PURE BRED HORSE reads as `PU|RSE` and `PUR|SE`): editors count either as a ding, not a disqualification, and a tool should err toward showing too much.

The letters that could belong to either end (the R in PURE BRED HORSE, or the E in CHANCE OF A LIFETIME, where the whole word at the start is one more reading) wear a second highlight color, `ambiguous`, at both of their positions, so the ding shows on the row.
Each entry stays one row, its splits told apart by that color alone.

Results stay flat rather than grouping by split; a **Split** column shows each row's split (`purs…e`; an ambiguous entry shows its longest start piece) and sorts by it, and the run bracket marks each split's run under that sort.
The column is the flat tool-column hook ([`pipeline.md`](pipeline.md) § *Sort axes per tier*), so it shows only in a filter-only stack: chaining a transform after Bookends drops it, leaving the highlights.
Clearing the word hides the column too, and the Split sort returns with it once a word is typed again.

### Interrupting letter and Changed letter

Two tools that find a word hidden in an entry with one letter off.
In **Interrupting letter** the word has one extra letter inside it: ELVES in `SH(E L[O]VES) ME`.
In **Changed letter** one of the word's letters is different, the first and last included: TEXAS in `NO(T EXA[C])TLY`.
The word is marked in one color and the odd letter in another.

The **Letters** box lists the odd letters to allow, any one of which will do; blank allows all of them.
It serves themes whose odd letters spell a message: with `good cheer` in the box, each theme word brings up only entries that can supply a letter of it.

An entry can also hold the word whole.
BALL LEAGUE counts as BALL interrupted by an L, erring toward showing too much as Bookends does.
When the extra letter doubles its neighbor either one could be the interruption, so only the later one is marked.
Every separate match in an entry is marked, but where matches overlap only the first is.

Both boxes stay on one line at every width, shrinking as the window narrows.
At 480px and under the row's label shortens to the tool's `shortName`, Interrupting or Changed, to leave them room.

### Initialisms

The first tool to operate on word structure rather than letter sequence.
Pattern is a literal initialism; matches displays whose word-initial letters spell the pattern, ignoring case, accents, and punctuation.
A word that is all symbols has no initial, so `RR` and `R&R` both match `rock & roll`.
Words break where Search's do (§ *Match modes*): at whitespace, dashes and slashes, so `CO` matches `co-op` and `AD` matches `AC/DC`, but never at apostrophes or periods (`don't` is one word; `DT` does not match it).
A display with no break is read through the spacing table's `best` reading ([`segmenter.md`](segmenter.md) § *The spacing table*), its initials taken from each part's norm as a spaced display's are.
The filter rules an entry out on first letter and length before asking for its reading, which leaves a few percent of a merge to segment on a cold keystroke.
So `HOT` also finds `HANGONTIGHT` and `HATSOFFTO`; an entry the reading leaves as one word stays one word, and offline, before the corpus has been fetched, run-together entries go unread.
A match on a guessed reading **marks its initials**, in norm coordinates so the renderer projects them onto a display carrying punctuation.
A spaced entry is never marked: its own spelling already shows where the words are, so a mark would only restate it.
That is also why the marks are worth carrying — on a run-together entry nothing else on the row says where the tool read the boundaries.
No wildcards, no minimum pattern length — a single-letter pattern matches every one-word display that starts with that letter.
All-mode lists every phrase whose initials are themselves an entry, one per row, with an **Initialism** column naming that entry (`Helen of Troy` beside `HOT`).
It's still a filter, not a group tool, so its rows are plain entries with everything those have: their own length, score and comment, and tools chained after it.
Each initialism carries its own score badge, which rescores it like any other badge, and the column's header sorts by the initialism, its length or its score.
Sorting by the initialism brings the phrases that share one together under a run bracket, best score first.
The initialism can come from any enabled wordlist, and the score range judges it along with the phrase, so narrowing the range drops phrases that spell junk.
Single-word entries are left out, because a one-letter initialism is just a first letter.
Run-together entries are marked as they are for a typed word.
All-mode builds the spacing table, so its first run on a large list takes a few seconds to read every run-together entry; the table then lasts until the wordlists change, and Rhymes shares it.
Other rich-format tools (Initials, Has-accent, Word-count, …) ship later as the catalog grows.

### Double date

Double date ([`engine/tools/double_date.js`](../site/src/engine/tools/double_date.js)) is a tuple tool that finds two-word phrases where each word forms a compound with a partner the user types: `BALL` after the first word and `CHAIN` after the second find `FAST FOOD`, by way of `FASTBALL` and `FOOD CHAIN`.
Each result is three lanes, the phrase and its two compounds, with each word in one color throughout.

The row has two lines, one per word of the phrase, and each shows a 1st word or 2nd word label plus the partner's text box, then a ⇄ button.
The button puts the partner on the other side of its word, and the line reads in the order of the compound: `1st word + [ball]` or `[ball] + 1st word`.
The sides are independent because themes use all four arrangements, partners on the outside included (`HOUSE` before the first word and after the second finds `WORK LIGHT`).
There is no "either side" setting: a constructor knows which arrangement the theme needs.

A blank box borrows the other box's partner and shows it as its placeholder, so a theme with one shared partner is typed once.
With both blank the tool is inert.

- **Phrases** are entries of exactly two words.
  An entry written without spaces counts when the segmenter reads it as two words ([`segmenter.md`](segmenter.md)); its compounds are looked up first, since reading every entry would cost seconds.
  A phrase listed both spaced and unspaced is one result, shown with its space.
- **Compounds** come from the selected wordlist, with or without a space (`FASTBALL`, `FAST BALL`), in their best-scoring spelling.
  A spaced compound must break where the word meets its partner, so `NOW HERE` isn't `NO` + `WHERE`.
  Tools above Double date narrow its phrases and leave its compounds alone: a filter for phrases ending in `LIGHT` would otherwise remove `GREENHOUSE`.
- A phrase that is its own compound is dropped: with `FOOD` after the first word, every `… FOOD` phrase would otherwise qualify through itself.
- A repeated word counts, though both its compounds are the same entry (`CHOP-CHOP` with `HOUSE`).
- `S`, `ES`, `D`, `ED`, `ING`, `R`, `ER`, `ERS`, `Y`, `LY`, `NESS`, and `ABLE` after a word count only when the entry sets them off as their own word (`MODEL S`, `OP-ED`).
  Joined on they are nearly always suffixes, and `S` alone would pair about 156,000 phrases of a full merge.
  Before a word they work like any partner (`S-TIER`).
- `RE` and `UN` before a word count only with a space (`UN DELEGATES`), since a hyphen still makes a prefix (`RE-ADD`, `UN-AMERICAN`).
- `A` before a word doesn't count when it's the article, a lowercase `a` and a space (`a nose`); `anose` and `A drive` do.

**The term-sides control.**
A param of `type: 'side'` names the text param it positions (`of`) and its line's label, and `buildToolRowPartsHTML` renders each pair as a `.term-side` line.
A flip only changes the line's `data-side`, which CSS mirrors, so it never rebuilds the row and a half-typed partner keeps its focus.
On a phone the labels shorten to 1st and 2nd.
Two lines then leave each box about eight letters, where Before/After buttons beside the box would leave almost none.

### Space out

Space out ([`engine/tools/space_out.js`](../site/src/engine/tools/space_out.js)) emits the most likely ways to put the spaces back in each run-together entry.
The readings come from the segmenter, which has its own reference: [`segmenter.md`](segmenter.md) covers the algorithm, the corpus, every scoring refinement, and the spacing table that Rhymes, Phone search, Stress shift, Spoonerisms, Initialisms, Optional letters, and the word-relative match modes share.
This section covers only the tool's wiring.

**Space out and rich displays.**
A split re-spaces an entry without changing its letters, so every output shares the input's norm — which is why the tool rules on real metadata *once*, before splitting: when the merged wordlist already spells this norm with spaces (`A BARREL OF LAUGHS` is itself an entry), the tool passes that entry straight through and the atom keeps its real score, comment, and source.
A passthrough also covers the segmenter's best split being the original input.
Everything else is a spacing the list does not carry, emitted as a `[joined]` synthetic (below).
There is deliberately no second lookup after splitting: sharing the input's norm is what makes it unreachable, since it could only ever re-find the row the passthrough already ruled on.

**The Splits slider sets the score window.**
Its three stops (One / Few / Many) map onto `SPACE_OUT_WINDOWS = { few: 5, many: 10 }`, readings within ~150× / ~22000× of the top.
Few is the default.
**One** is not a third window: it enumerates at `few` and keeps one result, since a narrower enumeration would mute the bigram re-rank ([`segmenter.md`](segmenter.md) § *Choosing among readings*).
Many surfaces speculative alternates, including the wrong-but-amusing parses (`INCAN DESCENT`).
The slider's URL form is the label (`splits=many`), not the position.

**A reading's score is the input entry's score, live.**
The tool emits text-only synthetic outputs; the executor's synthetic-atom path builds a `wlEntry` with `wordlist: null`, no EntryPanel edit, blank Comment and Source, and a `score` that reads live off the input entry, so editing the input's score shows through.
Space out *renders* an existing entry rather than creating one: `ABARRELOFLAUGHS` at 80 stays 80 as `A BARREL OF LAUGHS`.
The segmenter's log-likelihood is a ranking signal only, never displayed.

**Downstream chain composition is undefined.**
Chaining `[space_out, head_off]` runs Head off on a synthetic multi-word entry; Head off works on the norm (`abarreloflaughs`), which has no `norms` entry for `barreloflaughs`, so the row drops.
It degenerates harmlessly, but a downstream tool that wants to treat multi-word entries differently will need to define it.

### The sound-based tools

The sound-based tools and the CMU pronunciation core they share have their own doc.
[`phonetics.md`](phonetics.md) covers how words are read, Rhymes' modes, Assonance and Consonance, Phone search's sound dialect and how words translate into it, the letter–sound alignment, Stress shift, and Spoonerisms.

### Twins

Twins ([`engine/tools/twins.js`](../site/src/engine/tools/twins.js)) finds entries whose letters or sounds are close to the typed entry's while their meanings are unrelated: BULL MARKET / BULLET MARK, THERE'S A WAY / THERESA MAY, BASS TRACKS / BRASS TACKS.
Puzzmo calls these *apt pairs* and Crosscord *fraternal twins*.
It keeps every pair up to looseness 0.40, with no setting: pairs rated good by hand run out to about 0.30, and sorting by similarity already puts the distant ones last.
Results carry a **Similarity** column, drawn as an eight-step meter rather than a number so it needs no explaining, and sort most alike first by default, the one tool whose column is also the default sort ([`pipeline.md`](pipeline.md) § *Sort axes per tier*): its hits read as noise in alphabetical order.
The steps fall at looseness 0.07, 0.14, 0.20, 0.25, 0.30, 0.35 and 0.38, narrowing toward the cutoff.
Over random queries 95% of hits score between 0.25 and the 0.40 cutoff, half of them above 0.36, so the lower steps spread across that end, while the top bars stay rare, as good twins are.
The typed entry itself, when the list has it, leads the results with a full meter in a lighter purple, so a query shows at a glance whether the list holds it.
It is matched as Search matches a literal pattern (§ *Search syntax*), by display or by letters, case aside: `catchair` claims both CAT CHAIR and CATCH AIR, while `cat chair` claims only its own spelling and leaves CATCH AIR a twin.
The meter is a general column option (`meter: 8`, the step count; the value a level, or a word drawn as a full meter in that purple); exports carry the value.
Recall comes first: a filter earns its place only when it catches almost nothing worth seeing, since a lost good pair costs more than a few extra inflections.

**🎲 browses without a query.**
The button beside the entry field asks the worker for a random entry of the visible wordlist that passes the score and length filters, and fills the field with it; a roll with no lookalikes shows only the rolled entry, and the next click rolls again ([`worker-protocol.md`](worker-protocol.md) § *`fetchRandomEntry`*).
The worker keeps a random sample of 256 such entries in one pass over the list, about 6 ms, so a narrow filter still finds its few entries, and draws one weighted by two things.
Its score's rank within the sample, so higher-scored entries come up more, by the list's own scale: a raw-score weight would favor whichever list scores high.
And its length, favoring 7 to 12 letters: over random queries, 3–5-letter entries average 277 Twins hits and 8–10-letter ones 177 with a best match near 0.17, while 11–13-letter ones fall to 34 hits with a best near 0.25 and 14–16-letter ones to 6.
The roll keeps no index, so it costs no memory.
A tool opts in by naming the param to fill (`dice: 'entry'`).

**🎲 rolls ahead.**
Once the page has gone 1.5 s without a key or pointer press, the worker rolls entries the same way and runs the whole stack for each, so a click fills the field with a roll whose results are already cached and show at once ([`worker-protocol.md`](worker-protocol.md) § *Dice pre-roll*).
It queues up to four rolls, strong ones first; a strong roll's results, as the score and length filters show them, include a twin at 7 or more bars (the tool's `diceStrong` column level).
A strong roll that arrives at a full queue replaces the newest other one, and the worker keeps rolling until all four are strong, or until 40 rolls in a row bring none.
About one roll in six is strong and a roll takes several seconds on a full list, so filling the queue with strong rolls takes several minutes.
One threshold serves every entry, so a strong roll means the same thing everywhere, though single words reach it far more often than phrases (44% against 5%).
A click with nothing queued takes the roll still in flight: the field fills with its entry, its results so far show at once, and the rest stream in as for any search.
A key or pointer press elsewhere stops the roll in flight, and so does any run; a changed stack, scope or filter empties the queue.
The die looks the same throughout, with no progress or quality shown: users wouldn't know what the signals meant, and the die only has to land on good rolls quickly.

Internally the scorer measures **looseness**, the opposite of similarity: a cost divided by the shorter entry's length, from a weighted letter alignment ([`engine/twins.js`](../site/src/engine/twins.js)) over the entries with spaces removed:

- Sound-alike swaps (C/K/S, S/Z, I/Y, F/V…), vowel-for-vowel swaps and a collapsed doubled letter are cheap; opening a gap costs more than extending one, so inserting one chunk counts as about one edit.
  Inserted letters cost by kind (vowels least, H L N R S T next, F J K Q V W X Z most), so TOWEL OFF's added Fs cost more than EARHART's R and H.
- A few rearrangements count as one operation each: two letters trading places (TOVE LO / LOVE TO), a run of two to four letters the other entry contains (INDIGO / INDIEGOGO), and two short blocks trading places (SEMAPHORE / SOPHOMORE), the last tried only when letter counts nearly match.
- Long unbroken runs of edits cost extra, so one clean cut (MARIE ANTOINETTE / MARIONETTE) beats scattered changes.
- Shared words and shared affixes of three or more letters come out of the length the cost is divided by, never below four letters, so a pair is judged on what differs: SAINTLIEST / SPINDLIEST is a short changed core, not a long near match.
- A **sound route** scores the pair's CMU readings with a phone aligner ([`engine/twins-sound.js`](../site/src/engine/twins-sound.js)) and keeps the better of the two routes, the sound one with 0.06 added (HARRY CAREY / HARA-KIRI, DINOSAUR / DINAH SHORE).
  Every consonant change by sound costs at least 0.3, since articulatory features alone priced SEETHING / ZEVON too close.
  One phone moved elsewhere (FIRE TRUCK / FRIAR TUCK, TREE SURGEON / RESURGENT) or two neighbors swapped (KNOW BEST / NO BETS) costs 0.4 in place of its two edits, but only while everything else lines up within 0.5: a move on top of other changes (RAINBOW / BRENNER) is too hard to hear, so it keeps the full price.
  An R and an ER pair as one moved sound: CMU reads HIRE's R as part of its syllable and HONOR's as a vowel, so HIRE ON / HIGH HONOR otherwise prices as two edits at 1 bar.
- A **rhyme route** catches multirhymes, which the sound route prices far off because every consonant differs (CHERRY TREE / MARRY ME was 0.58).
  Two entries rhyme when every syllable's vowel and closing consonants match and only the opening consonants differ, Rhymes' Whole mode ([`phonetics.md`](phonetics.md) § *Rhymes*).
  The unstressed syllables before the first stress may differ too, when both entries have the same number of them: CAREER FAIR / TAHRIR SQUARE rhyme from -REER FAIR and -RIR SQUARE on.
  Skipping openings of different lengths added about three hits per random query, mostly junk (POETES MAUDITS / RECIPE, LET IT BE).
  A two-syllable rhyme scores 0.24, 0.04 less per further syllable down to 0.12; a near rhyme, where one syllable's closing consonants gain or lose one (SPRUCE TREE / BLUE SEA), adds 0.08.
  That puts rhymes among close spellings without topping the list: rated by hand, two-thirds of exact rhymes were good, against a twentieth of the letter and sound pairs near 0.32.
  Between two single words the rhyming readings need two stressed syllables: one-stress words (CRAZING / BLAMING) rhyme by the hundred, since every syllable's opening consonants are free, while two stresses lining up (STEAK FRIES / SNAKE EYES, READER RABBIT / CEDAR CABINET) is rare.
  When either entry is a phrase one stress will do, since a phrase landing on a word's syllables is the surprise (FAIREST / SWEAR IT, 7AM / THEY THEM).
- The sound and rhyme routes read an entry as Phone search and Rhymes do: an unspaced entry CMU lacks is read through the spacing table's `guess` (FLOWERBED as FLOWER BED), and each word folds on its own, so an R opening the next word colors nothing (SAW RED).
  The letter route takes its word breaks from `best`, which leaves a dictionary word whole: `guess` would break PRESENTER into PRE SENTER, a moved word break that isn't there.
  The count comes from the two readings that rhyme, never another reading of either entry: ETA's spelled-out E-T-A has three stresses, which once let CRAZING / ETA through.
  Entries sharing a word never take this route.
  Matching vowels with free consonants was tried first and more than doubled the lists, mostly with suffix rhymes (HAMITIC drew 854 -ITIC entries); requiring the closing consonants to match is what makes rhymes rare enough to keep.
- A **shared-run route** ([`engine/twins-run.js`](../site/src/engine/twins-run.js)) catches a single word whose opening or closing letters, an unlikely sequence, recur across a word break in a phrase: PSILOCYBIN / PS I LOVE YOU, ATMOSPHERE / AT MOST, JESUIT / JE SUIS CHARLIE.
  The run is five letters or more, at least 40% of both the shorter entry and the single word, and crosses a written break with two letters or more on either side.
  It must be rare: a letter-trigram model trained on the merged corpus's norms has to find at least 3 bits of surprise per letter in it, which PSILO (4.4) and ATMOS (4.4) pass and a common opening like INTER (2.7) fails.
  The phrase's piece of the run must not be a word of three letters or more, or a prefix, in the single word: that is a compound (EGGNOG / EGG NOODLE, BRICKLAYERS / THICK LAYERS), and without the check compounds outnumber the finds more than twenty to one.
  Nor may the single word be the phrase's words run together, give or take an inflection (BYWAYS / BY WAY OF EXAMPLE), which were rated junk by hand.
  The check also costs CHIMPANZEE / TAPPAN ZEE, since ZEE is a word; a looser one, rejecting only when both halves of the single word are words, finds seven times the pairs, and of 20 of its extra pairs rated by hand, none were good and 4 junk, against 5 good and 3 junk of 40 under the strict one.
  Such a pair scores 0.36, down to 0.26 as the run covers more of the shorter entry, so it lands mid-list like a rhyme.
- A **rebreak**, the same letters with their written word breaks moved (CAT CHAIR / CATCH AIR, LOSE SATURN / LOSES A TURN, QUEEN SPAWN / QUEEN'S PAWN), scores 0.06, a full meter.
  The list holds 63 such pairs at 40 and up, nearly all good.
  Both entries' breaks must be written: the segmenter's guesses moved them only in junk (HOYEON read as HOY EON).
  Breaks only added or dropped don't count, since the list's 443 such pairs are mostly spellings of one phrase (BAND CAMP / BANDCAMP, START UP / STARTUP).
- A **reorder**, the same words in another order (TIME TRAVEL / TRAVEL TIME, IS IT SO / SO IT IS), scores 0.22, three bars, without aligning.
  Two words glued into one in the other order (HOUSE CAT / CATHOUSE, GONE BY / BYGONE) score 0.12, four bars, since the glued word mostly means something new; the letter route had scored them by luck, from 0.15 to 0.42.
  A reorder that keeps its meaning scores 0.30 whatever the letters say: coordination (FORK AND KNIFE, BACK TO FRONT) and a verb phrase beside its compound adjective (HITTING HARD / HARD-HITTING, MAKING MONEY / MONEYMAKING), the commonest boring kinds among the list's 1,082 written reorders and 934 glued ones.
  These are rough: a query has a reorder or two at most, so they can sit high without crowding the list, and their order matters less than the routes that fill it; at two bars, below the three-bar pairs that fill a screen, HOUSE CAT / CATHOUSE was out of sight.
  Some change meaning and some barely do, and letters can't tell which, so all of them show; the list holds about 1,080 such groups, a row or two for the queries that have one.
  Aligning each entry with its words reordered, to catch near reorders, tripled query time and let in junk (POT SMOKING / COOKING PITS); the word-swap route below catches the ones that sound alike.
- A **word-swap route** ([`engine/twins-swap.js`](../site/src/engine/twins-swap.js)) catches two entries whose two content words match crosswise by sound, the first of one against the second of the other: FRESH MEAT / MEET IN THE FLESH, BLUE CARBON / CORBIN BLEU, WILL FERRELL / PHARRELL WILLIAMS.
  A content word has three letters or more and isn't a function word (an article, preposition, particle, pronoun or auxiliary), and an entry needs exactly two, with function words anywhere around them (X OF THE Y); only written word breaks count, since the segmenter's splits of run-together entries made junk.
  Two words match when the phone aligner puts them within 0.30, or when one starts the other in both sound and spelling, 0.05 a phone (WILL / WILLIAMS; by sound alone STAY starts STAKE).
  A pair scores 0.12 plus half the two word distances, plus 0.08 for each changed word pair whose vowels differ: with the words swapped back, hand ratings put pairs whose vowels match (SPRING MIX / SIX-STRING) far above those whose don't (PATTY-CAKE / TAKE PITY), so assonant swaps rank near the top and the rest fall among the rhymes.
  It isn't a swap when the words line up as well in their own order, or when both crosswise pairs are the same word, give or take an inflection, a respelling or an affix (BALL DROP / DROPPED THE BALL, FIBER-OPTIC / OPTICAL FIBRE).
  One word may stay the same (PRIME OF LIFE / LIFE OF CRIME, ONE-MAN BANDS / BAN KI-MOON).
  Allowing that only when both entries share the words around the two cost good pairs (RUM BABA / BABAS AU RHUM) and kept out five hits in 300 random queries, all understandable.
  `prepare` reads every entry's content words into a table beside the rhyme index (0.6 seconds, 14 MB on the full list), each word filed under four keys: its whole reading, its consonants, its first three phones and its rhyme from the last vowel on.
  A query finds its two words' sound-alikes through the keys once, then tests each row's content words, read from its display text alone; the scorer only matches words sharing a key, so it never scores a pair the tool can't surface.
  A word the table lacks, as from an edit, is read and filed the first time a query meets it.
  Of 80 pairs rated by hand, from a scan of the whole list (`scripts/twins/swapscan.mjs`), both words changed came out 24 good and 6 junk of 50, and the route rejects most of the junk while keeping nearly all the good.
  The route is rare in practice, 0.1 hits a random query, and adds a few percent to query time.
- A **spoonerism route** catches two entries that read the same once two consonant runs of one trade places: PIE TIN / TIE PIN, LIGHT RAIN / RIGHT LANE, GETTING LOW / LETTING GO, BLOW YOUR NOSE / KNOW YOUR BLOWS.
  Its trades live in [`engine/spoonerisms.js`](../site/src/engine/spoonerisms.js), shared with the Spoonerisms tool ([`phonetics.md`](phonetics.md) § *Spoonerisms*), with the tiers passed in as Twins' `spoon*` knobs.
  A run is the consonants before a vowel, a word's opening or a cluster inside it, and one of the two must open a word.
  Runs stay within a word, so a trade can work from one side only: TREE POSE trades its TR into PETE ROSE, but PETE ROSE's T and R sit in different words.
  A pair scores the better of its two sides, so typing either entry finds the other at the same score; the row's trades are tried only when the two hold the same sounds, which adds about 4% to query time.
  Spoonerisms are among the most prized wordplay, so they score near the top of the meter, by tier:
  - exact, 0.06: two words trade whole openings, and word breaks may move (TREE POSE / PETE ROSE, NO FEE / PHONY);
  - inner, 0.10: an opening trades with a cluster inside a word (BUTTERFLY / FLUTTERBY, BLEECKER / KEEBLER, CHECKUP / KETCHUP);
  - partial, 0.12: a trade takes a run's front or back part, never its middle (BRUSHLAND / SHRUBLAND, the ST or the R of STR);
  - loose, 0.20: a word opening with a vowel takes a sound across a break (OFF KEY / COFFEE), or the trade remakes the same words spelled anew (NEW YOU / YOU KNEW).
    Hand ratings gave the exact tier 24 good, 2 OK and 1 junk; inner 25, 9 and 1; partial 27, 6 and 2; loose 9, 0 and 1.
    Shared words and related meanings, which keep other routes' pairs out, are allowed: the traded runs make new words, and the old ones are often related (GET LOW / LET GO).
    Trades compare vowels as written, without the sound route's reduced vowels, T–D flap or vowels folded before R: with them, WADE IN matched DAY ONE, COTTAGE matched DOCKAGE and PEERING matched RIPPING, all rated down.
    Nor may an R leave or reach a vowel, or a nasal leave or reach AE, since either recolors the vowel (KEERY / RICKEY, ARDOR / RODDER, NAPPER / PANNER were rated junk); that also costs MAHRE / RAMI.
    When both entries end in -ING or -ED, the trade sits in the stems and the pair scores 0.10 more: none of those were rated good (LEAPING / PEALING), while pairs sharing -ER, -S or -Y rated about as well as the rest.
    Spelled-out letters never count (D.C. / CD), and the same words spelled the same (COULDA WOULDA SHOULDA) stay reorders.
    The route only scores pairs that rhyme or pass the letter filter at the tool's cutoff, both of which the tool passes on to scoring, so it surfaces every pair the route scores; it misses a few that do neither (LIKE SO / CYCLO), which the Spoonerisms tool finds.
    The list holds about 2,300 such pairs, and the route adds about a tenth to query time.
    A near-spoonerism with one sound moved (FIRE TRUCK / FRIAR TUCK) is the sound route's.
- An **anagram route** catches two entries with the same letters (MARISA TOMEI / IT'S A ME MARIO, LIVERPOOL FC / PELVIC FLOOR, VLADIMIR NABOKOV / VIVIAN DARKBLOOM), scored by length so long ones top the list and mid-length ones sit mid-list: 0.38 at seven letters, 0.04 less a letter more, down to 0.08.
  Rare letters nudge it by up to 0.04 either way, 0.02 a bit of surprise per letter from the wordlists' mean of 4.24, so RSTLNE pairs (NOISE ARTISTS / INSTA STORIES) sit a little lower; length decides far more than rarity.
  Sharing a word, or gluing the same words in another order, adds 0.06 (COSMIC HORROR / HORROR COMICS): still worth showing, with less luster.
  A letter reversal scores 0.04 better than an anagram of its length, from six letters (DRACULA / ALUCARD, LIVE ON / NO EVIL).
  The list holds about 37,000 anagram pairs, a fifth of them seven letters long; the route only ever raises a pair, and about half the long ones already showed through moved letters.
  Near anagrams, a letter off, are left out: some 215,000 pairs of eight letters or more, mostly coincidence, and a trap, since one reads as an exact anagram until a letter is found missing.
  Sound reversals (FLESHPOT / TOP-SHELF) are left out too: reversed sounds put R and the other liquids on the wrong side of their vowels, and I couldn't hear the pairs without being told.
  The route turns on the same letters, which the letter filter always passes at the tool's cutoff, so the tool surfaces every pair it scores.
- **Related meanings cost 1**: a word of one entry sharing a lemma, synset or derivation link with a word of the other in Open English WordNet ([`engine/twins-wordnet.js`](../site/src/engine/twins-wordnet.js)), skipping shared words and words of three letters or fewer.
  Hypernym and sister links stay out because they tie unrelated words (TIME~FITS).
  It is the one signal letters can't supply, since what makes a pair good is that the meanings differ: a logistic regression over the alignment's operation counts never beat the hand weights, and turning relatedness off lifts rated junk under 0.25 from 40% to 49%.

**A pair scores the same whichever entry is typed.**
The alignment breaks ties by side and the sound route reads the typed entry first, so the scorer puts each pair in a fixed order, alphabetical by norm, and scores a hit the other way too, keeping the better; block swaps are tried within both entries.
Before this, 23 of 1,169 rated and example pairs scored differently by direction (FRENCH PRESS / FRESH PRINCE 0.21 one way and 0.29 the other), so a search could find a partner from one end and miss it from the other.

A **boring** pair never scores: the same word family, another spelling of the same word (COLOR / COLOUR), a changed number, an inflection, or one entry's content words all appearing in the other (BRASS TACKS / GET DOWN TO BRASS TACKS), unless the two have exactly the same words.
A pair whose word breaks move inside the shorter side is a respacing, never an inflection, so SEETHING / SEE THINGS gets through.
Affix relatives (ENTHUSIAST / ENTHUSIASM) are charged, not dropped, so a respacing like VENTILATE / VENTI LATTE is never caught.

**Entries are read the way the rest of Grawlix reads them.**
A run-together entry is segmented by the spacing table's first tier (its compound fallback invents breaks like PRESENTER → PRE SENTER, which would read as moved word breaks), family keys come from the merged vocabulary, and readings from the CMU core.
The WordNet data is a shipped extract, [`site/data/twins-wordnet.txt`](../site/data/twins-wordnet.txt) (2.8 MB, 1.1 MB gzipped, from [`scripts/gen-twins-wordnet.js`](../scripts/gen-twins-wordnet.js)), listing each lemma's parts of speech and a set of keys (its synsets, itself, and the lemmas its derivation links reach); two words are related when lemmas of theirs share a key, which covers a shared synset, a direct link and a shared neighbor in one test.
A relation only adds cost, so it's looked up only for pairs whose score is still under the cutoff, few enough that nothing is remembered between lookups.
It is a worker data asset like CMU, freed when no row needs it.

**Speed.**
`prepare` builds the spacing table, shared with the other word-reading tools.
Each row's `run` first screens the entry's letters (letter-count difference and missing letter pairs, against thresholds fit to keep every known hit, plus a margin), then preps and scores the survivors, about two-fifths of the list.
A row the screen rejects is still checked for a shared run when it opens or closes with the query's first or last five letters, and for a rhyme, since most rhymes fail the screen.
The screen reads letters only.
Also keeping entries whose phones alone are close was tried: it added a few hits between 0.29 and 0.40 at the tool's cutoff (KOREAN AIR / CRENEL, JACUZZI / JOKERS), mostly junk, for about 400 MB of readings, 3 seconds to read every entry, and queries half again as slow.
`prepare` reads every entry's rhyme keys into an index by display text, builds the word-swap table, and trains the shared-run letter model, one artifact in `ctx.cache` ([`pipeline.md`](pipeline.md) § *Pipeline execution*): about 5.6 seconds and 27 MB on a 740k-entry list, shown as its own progress pass.
The rhyme keys take 23 MB of that, packed into typed arrays: each distinct syllable is stored once, a reading is a string of syllable numbers, entries with the same keys share one copy, and a display is found by binary search on a pair of 32-bit hashes of its text.
A Map of strings would price them at 45 MB, and the index with the 18 MB spacing table would overflow the cache pool, evicting the spacing table on every query.
The word table is packed too: 3 MB for fifty thousand words that held 61 MB as objects, and finding the words that sound like a typed one scans them all.
The three share an artifact because the model and the word table each build under the cache's one-second admission floor and would be refused.
Neither is repaired on an edit: an entry's display text keys its rhyme keys, so an edited entry reads its own on first sight, and one entry barely moves the model's counts.
The index competes for the shared 64 MB cache budget, so a query after it is evicted pays the 5.6 seconds again.
Over the full wordlist a query takes about 4 seconds after the first, between the harness's 2.3 s at 0.30 and 5.3 s at 0.45.
The index holds plain data and nothing that reads it, and a query's scorer holds the index only while its run or its result on screen needs it, so an evicted index is freed.
Kept rows' scores live in a slot per query, filed under its merged corpus so a replaced corpus is freed with them, since the column, the highlights and the result caches all ask about kept rows without the same `prepared` ([`pipeline.md`](pipeline.md) § *Pipeline execution*).

**Tuning happens offline.**
[`scripts/twins/`](../scripts/twins/) runs the same modules against the live wordlists: it ranks each hand-picked example pair from both ends, counts results on random queries, and measures how well looseness separates pairs rated good by hand from junk.
Its README records what each change did, and [`EXAMPLES.md`](../scripts/twins/EXAMPLES.md) holds the example pairs.

### Rebus

Rebus ([`engine/tools/rebus.js`](../site/src/engine/tools/rebus.js)) builds a supplementary wordlist for *rebus* puzzles, where several letters share one grid square.
Each row pairs a letter string with a symbol that replaces it — `TOOL` → `Ⓣ` turns `BARSTOOL` into `BARSⓉ` — and the downloaded results let construction software fill a grid holding a few `Ⓣ`s.
The string box takes plain letters, matched as everywhere else in Grawlix (case, spaces, and accents ignored), so `A-B` and `AB` find each other.
The symbol box pops up a grid of circled letters, circled digits, and ASCII symbols, or takes any typed text.
The last pair row's `+` adds a pair and each row's `×` drops one; all pairs apply at once, so an entry matching several gets every substitution in one output.
Two stacked Rebus tools keep only entries matching both, which is rarely what's wanted, and the `+` is easy to miss.
So adding Rebus right below a Rebus adds a pair to that one instead, and a toast offers **Use a separate Rebus**, which moves the new pair, along with anything typed in it, into its own tool (`addPairInstead`, [`ui/tool-stack.js`](../site/src/ui/tool-stack.js)).
Links holding two Rebus tools open as they are.
A row shows only the squeezed form, at the input entry's score, and needn't be a real entry.
The pair-list widget and the synthetic-output wiring are in § *The Rebus pair list*.

### Optional letters

Optional letters ([`engine/tools/optional_letters.js`](../site/src/engine/tools/optional_letters.js)) finds entries with a letter that can be dropped to leave another entry, and circles it: `HART` becomes `HAⓡT`, since dropping the R leaves `HAT`.
It serves puzzles where the grid holds `HART` while the clue is for `HAT`.
It takes no text input; its one param is the **Include plurals** checkbox.

- **Every position gets its own row**, a doubled letter included (`HOLLY` gives `HOⓛLY` and `HOLⓛY`), because the circled square crosses a different entry depending on where it sits.
- **The score is the lower of the two entries'**, since a marked entry is only as good as its weaker half ([`pipeline.md`](pipeline.md) § *The chain-row model*).
- **A plural's own S is skipped** unless **Include plurals** is ticked: an optional S on a plural is a thin theme with a great many candidates.
  The rule applies to every word in an entry (`LANDS A BLOW` is skipped too) and only to the S itself, so `CARTS` still offers its R (leaving `CATS`).
  A plural is whatever `looksPlural` accepts (ends in S, not SS), minus a short keep-list whose S is worth having: `HIS`, `AS`, `IS`, `HAS`, `YES`, `DOES`, `NEWS`.
  Possessives like `ITS` and `YOURS` stay skipped, since a hidden possessive S is as dull as a plural one.
- **Run-together entries are read into words** through the spacing table's `best` reading ([`segmenter.md`](segmenter.md) § *The spacing table*), so the S of `CATS` in `CATSANDDOGS` is skipped too.
  It reads on demand rather than building the table, since only an S whose removal leaves an entry needs its word read.
  Offline, an unspaced entry counts as one word and only its last S is skipped.
- **One row per norm**: a norm with several spellings marks only its `bestRowForNorm` spelling, since the grid slot holds the same letters either way.

The circled forms are symbols to the output format, so unchecking **Symbols** ([`wordlists.md`](wordlists.md) § *Output format*) leaves them out of the download.

### Remove string

Remove string ([`engine/tools/remove.js`](../site/src/engine/tools/remove.js)) cuts a string out of an entry wherever it appears, keeping the results that are themselves entries — `XBOX ONE` minus its Xs gives `BOONE`.
The string is plain letters matched on the norm, so it can't remove a space or a hyphen.
An **All | One** switch (`mode`, always encoded in the URL — § *Tool stack encoding*) sets how many copies go: **All**, the default, cuts every non-overlapping occurrence at once; **One** cuts them one at a time, a row per distinct result, overlapping occurrences included.
`DERRIERES` minus all its ERs gives `DRIES`; minus one gives `DRIERES`.
Reversed with ⇄ it becomes **Add string** ([`pipeline.md`](pipeline.md) § *Inverting a transform's direction*), finding the longer entries an entry grows into (`BOONE` finds `XBOX ONE`).
Reversal indexes the forward cut over the whole wordlist, so reversed **All** asks which entries cut *down* to this one, and an entry still containing the string has no answer: `DRIERES` finds `DERRIERES` on **One** but nothing on **All**.

### Weave

Weave ([`engine/tools/weave.js`](../site/src/engine/tools/weave.js)) is a tuple tool that finds an entry whose letters split into two other entries, each keeping its letter order — `WALL SOCKETS` is `WALLET` and `SOCKS` woven together.
An empty box scans the whole wordlist; a typed entry pins one side of every weave.
Each side must be at least four letters.
The **Runs** box (minimum 3) sets how many alternating pieces the split must break into.
The default, 4, is the least that puts both entries in two or more pieces, which reads as woven rather than one entry stuck on another's end; 3 also admits one entry tucked whole inside the other (`BLANKETS` = `BETS` around `LANK`).
A pair is judged by the *fewest* runs it can be read in, so raising Runs never surfaces a pair that also has a looser reading.
Results stream as three-lane tuple rows and stop at a per-platform result cap ([`pipeline.md`](pipeline.md) § *Streaming results*).

**The corpus index is a sorted norm array used as a trie.**
Every prefix owns a contiguous range of the sorted array, so descending one letter is a binary search within the current range and costs no memory beyond the array; an explicit trie over a full merge runs to ~3M nodes and ~500 MB, which a worker can't hold.
Ranges for prefixes up to three letters are memoized; deeper ones are narrow and number in the millions.
`rangeFor` skips an entry that *is* the prefix (`wall` beside `wallet`): it sorts first in its range and has no letter at that depth, which breaks the binary searches' monotone predicate, and without the skip a descent silently lands on an unrelated norm.

**A pair scores by its fewest runs.**
Repeated letters let a plain concatenation also be read as a four-run weave, so judging a pair by its best-looking assignment would admit exactly the splits the Runs floor rejects.
`findWeaves` therefore records every complete assignment in `best`, keeping the lowest run count per pair, and filters on Runs only afterward.
Filtering before `best` would take the minimum over the surviving assignments only, which admits the concatenation just as judging by the most runs would (the "max-runs bug").
The input's first letter is pinned to pile A, so each split isn't also emitted as its mirror.

**Retention drops whole.**
Past `weaveRetainLimit` (50,000) tuples a streamed run's batches are the only copy and the run retains nothing, rather than a truncated set the executor would take as complete and cache as a prefix tile that answers later runs with tuples silently missing.

### Caesar shift

Caesar shift ([`engine/tools/caesar.js`](../site/src/engine/tools/caesar.js)) takes an entry and an optional **Shift**.
As a filter, a blank Shift keeps every Caesar shift of the entry (the entry itself excluded) and a set Shift keeps only that rotation.
In all-mode a blank Shift groups entries into shift classes (STEEDS and TUFFET cluster), while a set Shift rotates every entry by that amount and keeps the results that are entries — a transform shown as chain rows, the one all-mode that isn't a grouping ([`pipeline.md`](pipeline.md) § *The group-row model*).

### Pattern assist

The Umiaq, Regex, Search and Phone search boxes (the search bar included) color their syntax as you type and open a **helper panel** beside the box while it has focus.
A param opts in with `assist: 'umiaq' | 'regex' | 'search' | 'phone'`; Affix keeps the plain `PopupHelp` cheat sheet.
Regex's replace box (`assist: 'regex-replace'`) gets the coloring but no panel: its syntax is four `$` forms, which its `PopupHelp` already lists.
The panel holds, nearest the box first:

- **The error, in place.**
  The bad span gets a wavy underline (`.q-err`, shared with the rescore editor), the panel says what's wrong in plain words, and a fix button applies the obvious repair when there is one (`.` → `?` in Umiaq, `[!` → `[^`, a backwards range swapped).
  An error waits only when more typing could still fix it, so the panel doesn't nag mid-keystroke: an unfinished construct like `^(ab`, `7-9` (a length prefix missing its `:`) or Regex's `(?<na` waits until the caret leaves the end, and one the next keystroke might complete, like Umiaq's `A!` on its way to `A!=`, waits while the caret sits right after it.
  An error no typing can fix, like Umiaq's `.` or Regex's stray `)`, shows the moment it's typed.
  Each analyzer tags its errors `PENDING` or `FINAL` (`engine/assist.js`); errors only the parser or the browser catch stay untagged and wait, since their messages don't say whether they're half-typed.
- **The query read back** (Umiaq, Regex): the whole query as a sentence, including the match mode — `ABBA` reads "Finds entries made of a chunk A, then a chunk B, then B again, then A again."
  Together with the cheat sheet it explains every piece, so the panel says nothing about the token at the caret; the box itself only outlines a paren's partner and tints the atom a quantifier repeats.
- **Mix-up hints**: valid syntax that probably means something else, each with a fix.
  Search syntax typed into Regex (`un*ed`, where `*` repeats the N), capitals typed into Umiaq as a word (`CAT`), a tuple whose edge variables can't be empty (`AtenB;AB` misses TENOR), a regex in Search.
  A fix can move the query to the right tool: a stack row is swapped in place, and the search bar hands its query to a new row above it and empties itself (`ToolStack.moveQueryTo`).
- **The cheat sheet**, farthest from the box, every row clickable to insert at the caret.
  Umiaq's clause rows (`|A|>=0`, `A=#@#`) append a clause named after the query's first variable; `7-9:` goes at the start of the caret's clause.
  It never changes, so the panel looks the same from the first keystroke to the last.

Search, the box people type in most, gets no reading: its syntax is a handful of symbols, and a sentence restating `c?t` is clutter.

**Phone search shows its sounds, not a sentence.**
In place of a reading, the Phone search panel lists the query translated into sounds, one **Searching for** line per alternative (the replace box's panel says **Replacing with**), colored like the box, with each line but the last ending in the pipe that separates alternatives when typed.
That is the exact text the tool searches ([`phonetics.md`](phonetics.md) § *Phone search and letter–sound alignment*), so a lowercase word teaches its ARPABET.
Clicking the lines copies them, pipe-joined, and says so in a toast; the block is one button, so copying costs the panel no extra row.
Translating needs the pronunciation dictionary, which only the worker holds, so the panel asks with `fetchPhoneQuery` ([`worker-protocol.md`](worker-protocol.md)) and repaints when the answer lands; coloring, the dialect's own errors and the cheat sheet are local and show at once.
A word with no pronunciation comes back as an error placed on the word.
A lone lowercase consonant letter gets a hint: `s` is a word, the letter name EH S, and the fix writes the sound `S`.
The cheat sheet leads with words, since a word is what most queries are, then the wildcards; the 39 sounds and `AX` come last, each with CMU's example word, in a smaller grid under their own heading.
Inserting a sound adds a space when it would otherwise run into the sound before it, since `S` then `H` would read as `SH`.

**The panel never covers the box.**
It sits flush against the box's top or bottom edge, preferring the top, since below it would sit over the results and the entries table's sort headers.
The first few tool rows sit too near the window's top for a whole cheat sheet, so there it goes below.
It's placed only where it fits whole on screen (`fitPopover`), measured against the visual viewport so an on-screen keyboard counts as off screen.
When the whole panel fits on neither side, it drops the cheat sheet; when that still doesn't fit, or there's nothing but the cheat sheet to show, it hides until there's room again.
It's never capped to a height with a scrollbar: a scrolled sliver is hard to use on a touch screen, and errors and fixes matter more than the cheat sheet.
It fades in and out, and fades in again when it changes side or drops the cheat sheet; a move that only follows the box as the page scrolls is instant, so it never trails behind.
The fades are opacity only: a transform would throw off the measurement placement relies on.

**One panel.**
Everything, the cheat sheet included, lives in the one panel, so a focused box never has popups on both sides.
The panel also shows on phones, where `PopupHelp` is suppressed and typing `|`, `~` or `@` is the hard part anyway.
Only its buttons and links take the pointer; a click on its text lands on whatever it covers, so an open panel never blocks a sort header or another row.

**The analyzers describe; the parsers judge.**
Each dialect has a pure analyzer (`engine/assist-umiaq.js`, `assist-regex.js`, `assist-search.js`) that lexes the query into spans with descriptions, a reading, and hints.
None of them decides validity: Umiaq's is `parseUmiaqQuery`, Regex's the browser's `RegExp`, Search's `buildSearchPattern`, and an analyzer's positioned error is shown only when its parser also rejects the query.
A parser error the lexer can't place (Umiaq's semantic ones, like a length clash) underlines the clause its message quotes.
So the panel can explain a query in friendlier words without ever disagreeing with the tool about whether it runs.

**Colors match the results.**
Umiaq variables are colored with `variableColors`, the assignment the result lanes use, so the A in the query is the same color as the A chunk in every match.
A Regex capture group is colored, parentheses and contents, in the color its match gets in the results (group N in color N−1, `kindForGroup`).
A backreference `\N` takes group N's color, as the text it matched does in the results.
In the replace box, `$N` takes group N's color (`$&` group 1's, as in the output), and a `$N` past the pattern's last group shows red, since it silently inserts nothing.
A regex without groups, and every Search query, stays uncolored even though their results mark literal runs, since coloring every fixed letter of a plain query like `cat` would only be noise.
Search's replace box is plain text with no references, so it has nothing to color.
Other syntax reuses the rescore editor's `q-*` token colors.

**The colored text is a mirror.**
The input's own text is transparent and a mirror behind it (`.assist-hl`) holds the colored copy, offset by the input's computed border and padding and shifted by its `scrollLeft`.
A mismatch in font, padding or scroll leaves the caret off the letters, so the mirror reads those from the live input rather than hard-coding them.

### Umiaq: variable & pattern search

Umiaq, the variable-and-pattern search, has its own doc.
[`umiaq.md`](umiaq.md) is the dialect reference, and its [`umiaq.md`](umiaq.md) § *How the tool runs* covers the wiring: the semicolon escalation from filter to tuple search, the two arms, the tuple tier, the three search strategies, the memory ceiling, and composition.

## Entries table

The at-rest results display below the search bar.
Renders the merged `All Wordlists` view — or, with tools in the stack, the pipeline's chain rows ([`pipeline.md`](pipeline.md) § *Chain-row display*) — one or more stacked atoms per row, same view whether idle or filtered.
"Table" is meant loosely: rows are absolute-positioned divs in a virtual scroller, not a real `<table>`.
Pseudo-column alignment via CSS Grid puts each atom in a fixed sub-slot so the eye reads down them as if they were columns.

**A column of word atoms.**
Each atom carries the same shape: the word, its length, and a score badge, with a numbered position leading the row.
The list is calm content; controls live in the search bar above.

This is the pattern modern productivity apps (Linear, Notion, Things, virtually every mobile app) have settled on.
One real loss vs. a spreadsheet-style table, judged worth it:
- **2D reading.**
  A table lets you sort by one axis and visually scan another (sort by Min, eyeball Max).
  The list can't — switching axes is one click away (a column header — [`pipeline.md`](pipeline.md) § *Sort axes per tier*), but you see one ordering at a time.
  In practice users sort by their primary axis and scroll; switching is rare.

What's gained: visual calm at rest, narrow widths come nearly for free (lists scale; real tables don't), bigger friendlier fonts become natural, and the at-rest UI stays one column wide.
Nothing is in the chrome just to tabulate.

**Word atom: `1. CARE 4 50`** — count, word, length, score-badge.
Length is to the right of word ([Wordlisted](https://aaronson.org/wordlisted/)'s layout), freeing the leftmost column for the count.
The count makes scanning a long list legible and lets a user keep their place when slowly reading through.
Count and length use the sans-serif font; word and score-badge use monospace so columns of letters and digits visually align.

**Pseudo-column alignment, fixed widths from data.**
Each row is its own grid container, with count, entry, length, and score tracks sized by `--count-w`, `--entry-w`, `--len-w`, and `--score-w`, and `grid-auto-rows` for stacked atoms.
The four CSS variables are computed once per filter/sort pass from the entire result set: count digits, max entry length across every atom (capped at `ENTRY_SLOT_CAP`, 28 chars; longer entries truncate with an ellipsis), max length-number digits, max score digits.
Rows and headers share one `grid-template-columns` at every screen size; a column that doesn't apply (count on a phone, comment and source on narrow screens, the tool column without a tool that has one) has an empty track variable.
Where the tracks don't all fit, entry shrinks and the rest keep their width, so score stays on screen on a phone.
They stay fixed across scroll.
Picking widths from the visible rows would jitter under virtual scrolling; one outlier row would also blow out the layout for everyone else.
Each row is independently grid-laid-out (because rows are absolute-positioned for virtual scrolling), so the variables must be uniform — `max-content` tracks would size per-row and break cross-row alignment.

**Score badges right-aligned within their column.**
`justify-self: end` on the score atom pushes each badge to the right edge of the (uniform) score track; numbers' right digits line up across rows.
The score column width is `calc(maxScoreDigits ch + 12px)` — the 12px covers the badge's 5px-each-side padding plus a small safety margin.

**The Sources column is a presence matrix.**
Every enabled wordlist, plus the scoped one even when disabled, gets a fixed 16px slot in priority order (`sourceMatrixSlots`), and each row shows that list's icon where it carries the entry and an empty gap where it doesn't, so the icons line up into columns that read both ways: across a row, an entry's coverage; down a slot, what one list contributes.
A list is in full color when it supplies a value on screen — the displayed spelling, the winning score, or the comment — and muted to gray (`src-slot--muted`, tooltip *(overridden)*, full opacity on row hover) when it merely also carries the entry.
Each shown value has a single source, so a duplicate holding the winner's spelling and score is muted; two lists light up when a high-priority bare entry wins the score and a lower list supplies the richer spelling (`the IRS`).
The column shows in every scope; scoped to one list, only that list can be in color, so a row where it is the lone icon is unique to it.
It hides below 960px ([`pipeline.md`](pipeline.md) § *Chain-row display*), and the slot universe must mirror the worker's contributor universe (`shipContributors`), or a row's source silently renders nowhere.
Per-list spelling, score, and comment, disabled and losing lists included, are the entry panel's provenance view ([`entry-panel.md`](entry-panel.md) § *The cross-wordlist view*).

**Click targets: the entry text opens, the rest of the row selects — except the score badge.**
A plain click on a flat row's **entry text** opens its panel *and* selects the row, so the table selection and the open panel stay in sync (Esc-then-Enter reopens the same one, and a lone open's walk has a visible anchor to follow); a click anywhere **else** on the row selects it without opening.
Two things override that split: the **score badge** keeps its single-click **tier quick-pick** (in the mergeable scopes — a foreign single-list score opens the panel), and a **double-click** anywhere but the score also opens the panel, so the spreadsheet gesture — click a cell, double-click to edit — still carries over.
A modifier-click (Shift / Ctrl / Cmd) anywhere is always a selection gesture, never an open.
**Touch:** a coarse pointer (`isMobile()`) has no double-click, drag, or modifier keys, so a lone **tap opens the panel** anywhere on the row — multi-select is desktop-only (and keyboard-fed anyway), so on a phone the select-first model would strand a row you can't act on; the score badge still taps to its quick-pick.
The non-flat exploration tiers (group/transform) aren't selectable, so they open on a single click on every pointer.
Selection — not hover — is the sole target for row-level shortcuts (§ *Keyboard navigation & multi-select*).

**Run bracket.**
Under the Entry (family) sort, a thin accent down the left gutter brackets each run of two or more same-family rows; singletons are unmarked, so the list stays calm and only the clusters read.
Under a flat tool column's sort (Bookends' Split) the same bracket marks each run of equal column values.
The worker stamps a per-row `runStart` flag (true on the first row of a run) only under those sorts — the orders where equal keys are contiguous ([`pipeline.md`](pipeline.md) § *Sort axes per tier*).
The scroller reads it per rendered position to tag each row `run-start` / `run-end` / `run-member` (a row that is both a start and an end is a singleton and gets no class), and the bracket itself is a CSS `::before` riding in the row's existing left padding — no DOM, no layout shift.
Flat tier only; transform and group tiers don't bracket.
The score badges are already tier-colored, so within a bracketed family a scoring discrepancy (`cat=60` green above `cats=20` red) reads off the existing colors with no added marker — the deliberate non-feature here is any discrepancy *flag*, which would pile up like an uncleared warning.

**Search and Regex highlights** mark pattern matches in the entry slot via `<mark>` spans, colored per literal run or capture group.
Ellipsis truncation respects the markup.

**Hovering a cut-off entry shows all of it.**
A copy with its highlights opens exactly over the cell ([`ui/entry-peek.js`](../site/src/ui/entry-peek.js)), covering what's to its right and leaving the columns where they are.
Clicks and drags pass through to the row.
It works in every tier, a grouped row's clipped chains included, and it's mouse-only: on a touch screen a tap opens the entry panel, which shows the entry whole.

**Sorting is on the column headers, not the stats bar.**
The bar's right region holds the score-range input and the Share control; there's no Sort-by control here.
Sorting is on the entry/group column headers ([`pipeline.md`](pipeline.md) § *Sort axes per tier*) — clicking a header sorts by it, and a header with several axes opens a menu of them.
Keeping sort out of the bar is what leaves room for Share to read as a labeled button rather than a bare icon.

**Stats bar refresh is surgical.**
A score-range keystroke triggers a re-render of the bar's counts and stats numbers, but `.stats-bar-controls` (containing the input the user is typing into) is left untouched — `swapStatsBarReadouts` replaces only `.stats-bar-counts` and `.stats-bar-distribution`.
Rebuilding the whole bar on every keystroke would destroy the input element under the cursor and drop focus mid-edit.

**Open an atom → the entry panel.**
Which clicks open it is § *Click targets*.
The panel — opening and closing, editing, the cross-wordlist provenance view, the rename hint, Related entries, and the Prev/Next walk — has its own doc, [`entry-panel.md`](entry-panel.md).

**The score cell is a tier quick-pick in the merged and My Edits views.**
Clicking a score in All Wordlists or My Edits opens `ScorePicker`, a listbox of the tier labels (`state.scoring`) rendered as score badges, highest to lowest, with the entry's current tier marked (a score that falls between tiers marks nothing but starts the cursor on the next tier down).
Picking one — by click, or ↑/↓ then Enter — writes that tier's score into My Edits in a single action and closes, no Save step: it's the common rescoring move (click→select) without the panel's full ceremony, and it writes the tier's low bound so the entry just lands in-range.
The listbox opens positioned so the current tier's badge sits directly over the clicked badge — a native-select feel, the value you're changing staying put under the cursor rather than the list dropping below the row.
It's offered in exactly the two scopes where the clicked row *is* the value a save writes, so the new badge appears in place; in a single-source scope the score cell still opens the full panel, because an edit there routes to My Edits while the table keeps showing the source's own score (§ no override indicator) — a quick-pick would silently appear to do nothing.
The save path is shared with the panel (`seedFromWinnerRow` → `_onSave`), so retiering routes into My Edits identically; arbitrary (non-tier) scores, renames, and deletes remain the panel's job.
Every committed retier — picker click, picker Alt+digit, or a selection Alt+digit — converges in `commitRescore` (single) or `batchRescore` (a multi-row selection), which save through a `'rescore'` mode: they plan like an ordinary edit but fire an **Undo** toast naming the entry(ies) and the new score, reusing `saveEntry`'s inverse-writeset undo (the same machinery behind the panel's rename/add/adopt toasts), so undoing a rescore that *created* a My Edits entry deletes it rather than writing the source's old score back.
Re-picking the entry's current tier is a true no-op and stays silent.
Each row also carries an **Alt+digit** accelerator — `buildScoreOptions` numbers tiers from 0 = lowest upward (so the mapping holds on any scale rather than assuming a ×10 one) and surfaces the digit as a row hint.
`handleScoreDigitShortcut` routes Alt+digit three ways: it commits the tier in the open picker, fills the Score field in the entry panel without saving (`EntryPanel.setScoreByDigit`, complementing that field's tier combobox ([`entry-panel.md`](entry-panel.md) § *The Score field*) and deferring to the panel's own Save), and — with neither open — rescores the **current selection** (`EntriesScroller.rescoreSelectionByDigit`, gated to the same two scopes), one or many rows in a single write-set (§ *Keyboard navigation & multi-select*).
The picker's badge column is measured to the widest tier (`badgeWidthPx`) so the labels line up regardless of digit count.

**Virtual scrolling.**
Rows are absolute-positioned inside a height-sized `.entries-table-rows` container; the scroller materializes only rows in the current viewport ± a buffer.
Each row's `top` is `i ×` the row stride (atom count × `ROW_HEIGHT`), plus one line below an open row.

**The selected row can open a line beneath it.**
In Spoonerisms' DIY it spells out the new phrases the row's swap makes ([`phonetics.md`](phonetics.md) § *Spoonerisms*).
It's always exactly one line, so arrowing from row to row closes one and opens the next while the rest of the table holds still.
Phrases that don't fit are dropped whole and counted in **+N more**.
It shows only while a single row is selected, and never on a phone, where a tap opens the entry panel instead of selecting.
Nothing animates: with a slide, the two rows trading the line appeared to bounce.
`_rowTop` and `_rowSpan` own the offset; anything that maps between rows and pixels goes through them.

**Scroller on a shared base class.**
`BaseVirtualScroller` owns the shared mechanics — sizer DOM, capture-mode window scroll listener, ResizeObserver, the visible-range math, destroy.
`EntriesScroller` extends it with the atom-grid render, EntryPanel binding, and click-to-edit wiring.
(`UpdateSummaryScroller` is the other extension, for the update-diff dialog.)

**The entries-table footer.**
`_renderFooter` composes up to two independent lines at the very end of the table — a flow element after the full-height sizer, so it sits below the rows (at the table's end for a long result, in the empty area for a short one).
**No matches.** shows whenever the result is empty.
An **Expecting more?
Switch to All Wordlists** line (a one-click `setScope(MERGED_ID)`) shows whenever the scope isn't All Wordlists, independent of result count — a scoped view quietly caps what search and tools turn up, and it's easy to forget you're on a small list like My Edits when results come up thin.
The two stack as separate paragraphs with even spacing — each carries the footer's top inset as its own top padding, so the gap between the lines matches the gap above them: either, both, or neither.
The empty line rides the reservation/reveal parking — the sizer holds its prior height while a search/tool input is focused so "No matches." doesn't flash mid-type, revealing on the typing pause.

### Keyboard navigation & multi-select

The flat entries list is a fully keyboard-operable, virtualized `role="listbox"`.
Arrow / PgUp / PgDn / Home / End move a **cursor** (Alt+↑/↓ mirror the plain arrows, so the same up/down reflex serves the table cursor and the entry panel's walk); Shift extends a contiguous range; Ctrl/Cmd moves the cursor without disturbing the selection; Space toggles the cursor row; Ctrl/Cmd+A selects the whole filtered view; Enter opens the entry panel; Escape clears the selection; Alt+digit rescores the selection and Delete (My Edits scope) deletes it.
Only the flat tier is selectable today (§ *Parked*); the group/transform tiers leave the machinery inert.

**Selection is data, not DOM focus.**
The virtual scroller destroys a row's `<div>` the instant it scrolls out of view, so a roving `tabindex` + `.focus()` on the selected row would evaporate on scroll, taking its keydown listeners with it.
Instead focus lives permanently on the rows container (`this.sizer`), and the selection is a set re-applied on every `_render` exactly parallel to how `.active` is toggled — the standard virtualized-listbox pattern (`role="listbox"` + `aria-activedescendant` pointing at the mounted cursor row).
Rows carry `role="option"` plus `aria-setsize`/`aria-posinset` set to the **true filtered count**, not the mounted-row count, so a screen reader announces "5 of 12,458" rather than "5 of 40".
The container's outline is suppressed in favor of a ring on the cursor row (a full-height outline on the giant sizer is meaningless).

**Selection identity is the atom's `(norm, display)` pair plus its marking (below), never a row index.**
The list windows — a row's absolute index names a different entry after a scroll or a re-ingest — so membership keyed on identity is the only thing that survives.
It also makes the multi-atom tiers *additive* rather than a rewrite: a flat row is the degenerate one-atom case, and keying on the atom from day one means the transform/group tiers extend the same selection state (§ *Parked*).
The cursor carries a cached index alongside its identity — the index drives nav / scroll-into-view / `aria-activedescendant`, the identity re-anchors it when the result changes.
The cursor and the selection set are deliberately **distinct**: Ctrl/Cmd+arrow advances the cursor while leaving the set intact, and Space toggles the cursor's membership — the non-contiguous keyboard path, which the unspaced-family case needs (a family Grawlix can't detect until it's spaced sorts *apart*, so its rows aren't adjacent).
A press-and-drag across rows selects the dragged range: the rows carry `user-select: none`, so a drag is a clean row gesture rather than a native text highlight (Copy/Export handle getting text out), and the trailing `click` a drag emits is swallowed so it can't collapse the range back to one row.
Scroll-into-view brings the cursor below the sticky stack via `scroll-margin-top: var(--pinned-h)` and a manual document scroll (the list windows against the page, so `scrollIntoView` on an unmounted off-window row would no-op).

**Survival across re-render, reset when what's shown changes.**
A live result re-orders under the selection — a sort flips, a stream repaints, an edit re-runs the pipeline — and because membership is identity-keyed, the set survives every such *mechanical* re-render untouched, each rendered row re-checking the set by identity.
What resets it is any change to **which entries the table shows** — whether the *view definition* (a **scope change**, which mounts a new scroller; a **tool-stack / search edit**, `resetSelectionForViewChange` from the `pipelineVersion$` effect before the re-run; a **score-range filter**, `setScoreRange`) or the *corpus* under it (enable/disable a wordlist, reorder, edit a rescore rule — all via the `cacheVersion$` effect).
Each can drop a selected row out of the visible result, so a preserved set would leave it an invisible Alt+digit / Delete target the user can't see to deselect: a scope change carries one scope's picks into another, and a rescore-rule edit can push a selected score past the range filter and out of sight.
That the `cacheVersion$` path also fires for a background disk-sync merge into My Edits — clearing a hand-built batch with no user gesture behind it — is an accepted cost: the merge rewrites the very entries the batch names, so a full re-render dropping the highlight is the lesser surprise.
The one reproject that *doesn't* reset is a pure **sort** — it reorders the same rows, so the selection stays valid — and neither does an **edit-driven refresh**, since the user is acting *on* the selection and expects to rescore it again (and it bumps neither signal); both route through `updateEntries`, which **reconciles** (re-derives the cursor/anchor indices against the new window, membership untouched) rather than resetting.
Rows are clickable while a run streams, so each streamed or fetched window re-derives them too (`_followSelection`); otherwise the cursor ring and the open line would sit on whatever row took the old index.
Keeping the batch sticky as the filter narrows — pick a batch, then type to whittle it down — was considered and rejected: a selection scoped to a result the user has replaced shouldn't silently outlive it, and Alt+digit acting on rows scrolled out of sight by a filter is the bug that motivated the reset.
A rename is the one identity *change* the selection follows on purpose: since a rename is a delete-of-old + add-of-new, the edit path remaps the selected (and cursor/anchor) identity old→new (`renameInSelection`) so a selected entry stays selected — and stays visibly marked as it re-sorts to its new spot — instead of silently deselecting one entry at a time as you rename through a batch.

**Rows that repeat an entry select one by one.**
A tool can show an entry once for each thing it highlights ([`pipeline.md`](pipeline.md) § *Repeated rows*), and each of those rows, a **marking**, has its own number, cursor and selection.
Edits are still per entry: rescoring one row changes them all, two selected rows of an entry make one edit, and the entry panel's Prev/Next steps over an entry's other rows.
Copy and the downloads list the entry once.

**Batch actions ride one write-set and one undo.**
A multi-row rescore or delete plans the N selected atoms, merges their write-sets into one, applies it optimistically once, ships a single `editEntry`, and shows one Undo toast ("Rescored 12 entries to 60").
Hundreds of thousands of rows take seconds, so a batch or its undo that isn't done in 300 ms shows a message such as "Rescoring 200,000 entries…", and the Undo toast replaces it once the table shows the change.
A second batch waits for the first (`runBatch`), since it starts from the scores the first one writes.
The worker applies an arbitrary-size write-set in **O(affected norms)** (§ worker-protocol `editEntry`), so batch is one round-trip regardless of N — no protocol change.
`mergeWriteSets` is plain concatenation, safe only because a pure rescore renames nothing (no keep-copy/downscore siblings, no `(norm, display)` collisions); its `primary` is null (no single focus for a batch — the worker ignores it and the refresh re-runs).
Each target's seed is resolved through the same `fetchEditSeeds` the panel uses, so the batch and single-rescore paths can't drift.

**Hover is not a target.**
The row-level shortcuts act on the selection, never the *hovered* row; honoring both hover and selection would leave two "which row does Alt+# hit?" inputs that could disagree (mouse over row 12, keyboard on row 5).
One target is cleaner, and the succession workflow hover would serve — rescore several in a row — is better served by multi-select: hover costs one mouse-move plus one keypress per row; a batch is mark-the-run-once plus one keypress for the whole set.

**Enter closes the keyboard loop.**
Enter — and a click on the entry text, or a double-click — opens the panel with the **entry field focused as a caret** (no selection, so typing appends), ready to retype.
On close focus returns to the listbox with the cursor intact, so the arrow → Enter → edit → save → back-on-the-row → arrow-to-next loop makes serial editing fast.
(A touch **tap** opens view-first with no auto-focus, so the soft keyboard doesn't spring up until a field is tapped.)
A polite live region announces the result count (debounced) when a search or filter changes it: *20 entries*, or *20 entries in 7 groups*.

**Parked.**
The multi-atom tiers (transform, group) and a deeper multi-entry *panel* editor — editing a selection's shared fields (one comment template, one score) at once, past the per-member walk ([`entry-panel.md`](entry-panel.md) § *Walking a set*) — are deferred with a designed-in path, not a rewrite.
See [`planned/editing.md`](planned/editing.md), which also holds the bulk-editing stretch goal (batch-editing related entries with parallel-but-not-identical changes) that motivates the whole effort.

### Find in page (Ctrl/Cmd+F)

The browser's own find can only see the mounted rows — the virtual scroller windows the result, so native find silently misses everything off-screen.
Grawlix overrides Ctrl/Cmd+F with a custom find that searches the **whole result** and navigates + highlights across it, with parity to the browser's: a bar with an in-field `N/M` counter and prev/next carets, Enter for next and Shift+Enter for previous (both wrapping), and Escape to close.
Ctrl/Cmd+G and F3 (with Shift for previous) step from anywhere in the entries view, so a match can be acted on from the table and the sweep continues without refocusing the bar; with the bar closed they reopen it on the last query.
It is **find, not filter** — non-destructive, leaving the sort and any tool filter untouched.
On the editable **flat tier** it drives the cursor and single-selection: the current match becomes the selected row, so closing find (Esc) lands **edit-ready** — Enter opens the entry panel on it, Alt+digit retiers it — and because Alt+digit already acts on the selection, retiering works straight from the open bar too, making a type→`Alt`+digit→`Enter` sweep down every match.
Non-flat tiers aren't selectable, so there find stays navigate-only.

The full result lives only in the worker, so find is a worker scan (`find` / `findResult`, § worker-protocol) rather than a DOM walk: `engine/find.js` holds the pure occurrence finder and the 999-match cap; `worker/find-rows.js` scans the retained result of whichever tier the run produced and returns ordered match coordinates (capped, with a `capped` flag so the counter reads "N/999+").
It matches **the text each tier displays** — entry + comment in the chain tiers (flat, transform), **entry only** in group/tuple, whose rows have no comment cell.
An entry matches the way the Search bar does (§ *Search syntax*), through `buildSearchPattern` in literal mode: case-insensitive, against both the display and the letters-only norm, so `motherteresa` finds `Mother Teresa` and `theirs` finds `the IRS`, but `*`, `?`, and the other wildcards match themselves.
A comment is a plain case-insensitive substring scan (`findOccurrences`).

`EntriesScroller` owns the bar and the navigation: it builds a row→matches map for O(1) render-time lookup, scrolls a match's row into view — **centering it only when it's off-screen** (an already-visible match just moves the highlight, like the browser), generalizing the cursor scroll-to-index and fetching that window through the ordinary bridges — and composes find-hit ranges into `renderHighlightedText` — a distinct kind for the current match, given tie-break priority so it's never masked by a co-starting search highlight.
A grouped hit can land in a member hidden behind **+N more**; navigating to it **auto-reveals** the group's popover and lights the member there (fetching its chain if it's past the group's shipped chains).
Because the scroller only mounts visible rows, "highlight all" paints all *visible* hits and the counter reports the true total — the same behavior as the browser.
A sort/filter/result change reindexes rows, so find drops its stale coordinates and re-scans (non-navigating, to keep the scroll put); a superseded scan is dropped by a find sequence token.
Find and the entry panel are mutually exclusive — both dock to the right edge and the panel is modal (its scrim covers the table) — so opening the panel dismisses an open find, and Ctrl/Cmd+F is inert while the panel is up, exactly as it is under an open dialog.

## Entries-table export

**Share** is the sole stats-bar control that gets the current view out of Grawlix.
It opens a copy popover with two link rows and a **Results** row, whose action is a split button: **Copy** as the primary (the plain results list, into another app) plus a menu holding the three file downloads — **Download as wordlist**, **Download as CSV**, **Download as JSON** — wordlist for filling tools (Crossfire, Ingrid, Compiler, Crosserville), CSV for spreadsheets, JSON for scripters.
Getting results out still splits by intent — copy-into-chat reads differently from writing a file — but both intents live inside the one popover instead of each claiming a stats-bar slot, because the bar's space is scarce and the file exports rarely need to sit one click from the counts.
The split button keeps the two intents visibly distinct: Copy is the button, the downloads are behind its caret.
"Download as …" names the file exports directly, in step with the project's "download means output" rule.

**A download menu, not an Export dialog.**
For the *file* exports, an "Export…" dialog with a format chooser and live preview was considered and rejected as overcomplex for the common case; the per-format defaults are sensible enough that plain menu items keep the surface quiet.
The downloads sit in the Results split menu because that's where the user already is when deciding how to get results out — the popover shows how far the result runs, and one caret puts "write a file" beside "copy the text".
**Share** itself is a labeled trigger, not a bare icon: an icon button was considered and rejected (icon mystery vs a self-documenting name), and with sorting on the column headers the bar has the room to label it.

**Scope is the visible view.**
Every format reflects the current filter, sort, and pipeline output.
Score range applies (WYSIWYG).
Grouped pipelines export every surviving member chain — the `+N more` cap is a display artifact, not a filter.
Synthetic atoms (tool-supplied `[string]`, or `[string, score]` when the tool computes one, with no wordlist backing) are included.
A coined atom's own score is blank in the CSV and `null` in the JSON, matching the dash on screen; the wordlist download writes the trash score, since a wordlist line can't go without a number.

**Same skip rule everywhere: highlight-slot atoms collapse.**
A chain's same-word repeat atoms (the `[]`-slot atoms emitted by Search and other highlighting tools) are display constructs — their entry/score/comment match the prior atom — so exports use the chain's *content* entries (originator + transform outputs).
A repeat is the same `(norm, display)` pair as the atom before it, not merely the same norm: a Space out re-spacing shares its input's norm and is a content entry in its own right — the spaced form is the tail the wordlist download keeps and the `entry_2` CSV carries.
`currentContentAtomCount(stack)` derives the static count from the catalog records (`1 + non-inert transforms`); CSV's column count and JSON's `entries[]` length both align with it.

**The global output format governs the entry text.**
**Download as wordlist** and **Download as CSV** write entries through `formatEntryText` at the current output format ([`wordlists.md`](wordlists.md) § *Output format*), exactly as the downloads and disk mirrors do — a user who set "strip accents" because their software demands it means it for every file Grawlix writes, and having these exports quietly opt out of the setting would be a bug, not a policy.
**Download as JSON is exempt**: it's the programmatic format, where a script wants the entry as Grawlix knows it and can strip for itself.
In CSV the format touches *only* the entry cells (plus unchecked `digits` or `symbols`, which drop a row when any entry in it has one — [`wordlists.md`](wordlists.md) § *Output format*) — `length` is the norm length (already accent- and space-free), `group_key` and the catalog group columns are derived metadata rather than entry text, and the `comment`/`source` columns stay put unconditionally, since dropping a declared column would change the schema out from under a spreadsheet.

**No sticky export settings.**
Defaults are baked into each menu item; "with source attribution" lands only if users surface the need — the column appears in the merged-view display but not in CSV/JSON exports today.
Surface complexity costs more than the minor friction of users post-processing.

### Copy to clipboard

**Share** opens a small anchored popover (`openCopyPopover`, in `app/export.js`) with three targets.
The two link targets each pair a read-only field with a **Copy** button; the **Results** target is a split button — **Copy** for the plain results list, plus a menu of the three file downloads (§ *Entries-table export*):

- **Markdown link** — `[Tool description](URL)`, a markdown link to the URL that reproduces the view.
  String param values are backtick-quoted inside the label so a wildcard like `*EARNING` doesn't trigger italic-on-rest-of-line in markdown renderers that parse formatting inside link text (numeric params can't carry markdown specials and go bare for legibility).
  Empty-stack/empty-search uses `[Grawlix](URL)` so it never degrades to a bare angle-bracketed URL.
  The label describes the whole row, mirroring what the URL carries: the tool name (`Replace` for a Search row whose replace field is open — the catalog record's `replaceName`), the first filled text or number param, then every other non-default setting lowercased in parentheses — a match mode bare (`(whole entry)`), a checkbox by its label (`(spans words)`), any other choice or number as `label: value` (`(occurrences: one)`, `(shift: 3)`).
  A find/replace row then adds `→` and the backticked replacement, or `→ empty` in delete mode, with the replace-scoped flags after it (`(allow unlisted)`); those stay out of the label while the field is closed, since a collapsed row is a plain filter.
  A grouped row skips the first param, as the codec does.
  So a full row reads `Replace `c?t` (whole word) → `dog` (allow unlisted)`.
  Stages join with `›`, a breadcrumb rather than a second arrow, so `Anagrams `lindsey` › Replace `s` → `x`` can't be misread as a three-step rewrite.
- **Plain link** — the bare URL, for pasting where a markdown link would show as literal `[…](…)` (a plain note, an email, a text field).
- **Results** — the entry list *alone*, no link or description line, under a plain **Results** label.
  One row per line, chains rendered inline with their glyphs (`RELEARNING → ELEARNING → LEARNING → EARNING`); semordnilap mirror pairs use `↔` per `unify`; grouped pipelines render one line per group as `chain1, chain2, …` with no `group_key:` prefix (the key isn't shown on the group rows the user is looking at either; CSV/JSON carry it when an exporter needs it).
  Sort follows the current table sort, no dedup (glyph chains are visibly distinct, so two journeys to the same tail are two distinct lines).
  The copy also carries an HTML table (`buildCopyTableHTML`), so a paste into a spreadsheet lands in columns while a text editor or Discord gets the plain lines.
  Same rows, same order, length before entry: the two formats shouldn't disagree about column order, and length-first is the Discord convention.
  Glyphs are left out of the table, where they'd be a column of arrows.
  An entry with a digit or a leading formula character is marked as text (`mso-number-format`), or `9/11` would become a date.
  The cost is that rich-text apps (Google Docs, Word, Gmail) take the table too; pasting without formatting gets the lines.

**Splitting the link out dissolves the format question.**
The markdown-ness only ever lived in that link line; once the link is its own field, the results are always the plain list, so there's no markdown-vs-plain mode to choose, toggle, or persist.
The user copies whichever link style suits the destination; wanting both a link and the results is two copies.
Three visible fields carry no state and read at a glance — worth a slightly taller panel over a mode toggle.

**Instant preview, fetch-on-copy.**
The full result set lives in the worker and can be the whole merged corpus, so the popover never fetches or formats all of it just to open.
It shows a bounded first-window preview (`exportPreviewRows` — a small windowed fetch on the flat and transform tiers, either of which can run the whole merged corpus; grouped/tuple results are few enough to fetch whole) capped to a few rows, the last reading `+N more` when the result runs longer — that overflow count comes from the result's resident total (`exportRowCount`), no round-trip.
The Results **Copy** button is what pulls the full set (`exportRows`) and writes it — the same fetch-then-write the copy has always done — after which a toast confirms with the count; the two link fields copy synchronously.
A sequence token drops a preview fill superseded by a reopen.
Every copy confirms with a toast rather than mutating its button.

**One panel for both.**
Copy earns an anchored panel because it has a real fork the plain downloads don't — link vs results, and which link style — and because seeing how far the result runs (the `+N more` tail) before you commit is the point when results are large.
The file downloads ride along in the Results split menu rather than getting their own control or dialog: they're one caret from the Copy the user is already reaching for, and folding them here keeps the stats bar down to the single Share trigger.
It's a lightweight anchored popover (dismiss on outside-click/Esc), not a modal.
The outside-click dismiss listens on the capture phase: `toggleSplitMenu` stops a toggle click from bubbling, so a bubble-phase dismiss would miss a click on some *other* split menu's trigger and leave this popover stranded open.

### Download as wordlist

Strict `ENTRY;SCORE` per line, no header, no comments, `\n` line endings, trailing newline.
Intended for filling tools that expect raw wordlist format.

**Chain rows → tail entry only.**
The journey is meaningful in Grawlix but irrelevant to the filling tool consuming the file.

**Score = min across chain content atoms.**
Matches the existing rationale that the worst-scoring atom caps a chain's quality ([`pipeline.md`](pipeline.md) § *Sort axes per tier*).
A theme using both ends of the chain has to live with the weak link.

**Dedup by tail entry, score = max-of-mins.**
Two chains both producing EARNING (mins 30 and 50) collapse to one `EARNING;50` line.
Each chain is an alternate path; the user has the option of using the strongest, so the entry's effective quality is the better path's min.
Per output entry: max over chains producing it of (min over atoms in chain of atom score).

**Grouped pipelines flatten.**
Every surviving member-chain tail, group identity discarded.
Wordlist format can't represent clusters; CSV/JSON carry the structure when needed.

**Sort = alphabetical asc.**
Decoupled from the user's table sort — it falls out of `serializeEntries`, which sorts by norm.
Wordlist files in the wild ship alphabetical-ish (XWI, Broda, JK, STWL all follow this), and a canonical sort is diffable across snapshots.

**Semicolon-in-entry handling: drop + toast notice.**
Wordlist format has no escape mechanism.
Toast: `Downloaded 124 entries (2 entries skipped due to semicolons)`.
The parenthetical also counts entries left out by unchecked **digits** or **symbols** and entries stripped to nothing, and is omitted when every count is zero.
Replacing the `;` with anything else would silently corrupt entries.
The check runs on the *formatted* text, so stripping punctuation removes the `;` first and the entry exports instead of vanishing.

**Comments follow the output format.**
The `comments` axis governs the third field, same as every other generated wordlist file — checked (the default) writes `ENTRY;SCORE;COMMENT`, unchecked writes `ENTRY;SCORE`.
There is no separate rule for this export: a user whose filling software chokes on comments (Crossfire does) unchecks the box once and every file Grawlix writes obeys.

**Only the chain reduction is bespoke; the rest is `serializeEntries`.**
The export reduces chains to one entry per tail (max-of-mins, above) and hands those entries to the shared serializer for formatting, sorting, and identical-line dedupe.
The reduction stays because a chain minimum is a *derived* number, not a property of the entry — emitting `EARNING;50` and `EARNING;40` for two paths tells a filling tool nothing it can act on, unlike a strip-collision, which represents two genuinely distinct entries.
The export hand-rolls none of its own line building, sort, or dedupe policy; a private copy of those is how the output format once went missing here.

### Download as CSV

Spreadsheet-oriented structured format (`.csv`).
Header row, RFC 4180 `"` quoting (handles entries with `,`, `;`, `"`, newlines — no dropping needed), UTF-8, `\r\n` line endings (Excel-friendly).

**Column order matches the site's display: `entry, length, score, comment, source`** — interleaved per entry on multi-content-atom chain rows (`entry_1, length_1, score_1, comment_1, source_1, entry_2, …`).
On flat one-content-atom rows, plain column names.

**Sort = preserve table sort, no dedup.**
CSV is the "analyze elsewhere" format; the user's current sort signals intent, and multiple chains producing the same tail are distinct rows.

**Computed columns kept** (`min_score`, `max_score` before the entry columns; `count` on grouped rows; catalog group columns).
Asymmetric with JSON — the spreadsheet audience would hand-type `=MIN(...)` formulas otherwise.

**Comments + source mimic the display table** — present on flat pipelines, omitted on grouped, which show no Length, Comment, or Source column ([`pipeline.md`](pipeline.md) § *Group-row display*).

### Download as JSON

Scripter-oriented structured format (`.json`).
Pretty-printed (2-space indent), UTF-8.
Mirrors the executor's `group → chains → entries` model directly.

**Uniform shape regardless of pipeline.**
Always `{url, tools, score_range?, sort, groups}`.
Flat pipelines are one mega-group (no `group_key`, no catalog cols, comments/source on entries).
Grouped pipelines have one group per cluster (with `group_key` and catalog cols, comments/source omitted on entries per the same rule as CSV).
Consumer parses one schema.

**Drops generically-computed fields** — `length`, `count`, `min_score`, `max_score`.
Scripter can compute trivially (`Math.min(...chain.entries.map(e => e.score))`); the JSON should be lean.
Catalog group cols *kept* — they're tool-declared, and JSON doesn't know whether a given catalog col is trivially derivable from `group_key` (Letter clusters' `letters` is `group_key.length`) or non-trivial.

**Metadata fields:** `url` (the link that reproduces the view; mostly redundant with `tools`+`sort` but kept as the human-clickable handle); `tools` (parsed pipeline as `[{name, params?, grouped?}]` in order, with the same skip rule as `Router.buildQuery` — permanent search bar drops out when inert, other rows kept); `score_range` (a list of {min, max} numbers, one per comma-separated range, `max` omitted when open-ended, whole field omitted when no range set — the one piece not in URL since the filter is per-user); `sort` ({by, dir} matching internal axis keys).

Wordlist metadata (names + enabled state) was considered for forensic-reproducibility ("which data produced this view") and deferred — noise for the common case; timestamps and Grawlix-version fields were rejected outright (privacy-leakage on shared files, premature).

### Filename scheme

Across all three Download formats: `grawlix-<tool>-<param>-<tool>-<param>.<ext>`.
Same tool keys as the URL query string, sanitized for filesystem safety (lowercase, wildcards `?` `*` `#` `@` `[…]` stripped — invalid on Windows, noisy anyway; non-alphanumerics collapsed to `-`; capped at 100 chars).
Empty pipeline → `grawlix-all.<ext>`.
The downside is that `grawlix-search-ice.txt` can't distinguish `?ICE` from `*ICE` from plain `ICE`; accepted, since the file content is the source of truth and the filename is just for telling snapshots apart in the Downloads folder.

## Help

The header `?` button opens the **Help** dialog (`HelpDialog`) directly — there is no menu.
It is one scrollable dialog that gathers everything help-shaped:

- An **FAQ** of collapsible (`<details>`) questions grouped into sections, content authored inline in the module (it can't be sourced from `docs/`: dev serves the raw module graph and `docs/` sits outside `site/`).
- A couple of small **diagrams** embedded in the relevant answers — the source wordlists merging into All Wordlists (with the live merged count), and the browser ⇄ file ⇄ construction-software sync bridge — plus the tool bar, all rendered at open time from the live catalog.
- A **screenshot walkthrough** for wiring the two synced files into Ingrid, the far half of disk sync that Grawlix can't do for the user: the Grawlix-side syncs, then Ingrid's Word Lists pane, Personal List, and its diacritics/punctuation options.
  Its two PNGs under `site/img/` are the only screenshots in the app.
  Ingrid is covered because it reloads a changed file on its own, which is what makes the round trip feel live; Crossfire and Crossword Compiler read the same files behind a manual refresh and get a closing sentence, not their own walkthrough.
  Stripping accents and punctuation is advised **in Ingrid** rather than via Grawlix's Output format, so the files on disk stay rich — and because the two-way My Edits file is written as-is regardless ([`wordlists.md`](wordlists.md) § *Output format*), leaving no other place to do it.
- An **Acknowledgements** question (folded into the first section) crediting the third-party wordlist authors (rendered from the publisher catalog, minus my own list) and Wordlisted, whose search catalog charted much of the tool catalog.
  The fuller, maintainer-facing license inventory (third-party deps, wordlist terms, verbatim MIT texts for the bundled icons) lives in [`THIRD-PARTY-NOTICES`](../THIRD-PARTY-NOTICES) at the repo root, kept there deliberately and not shipped with the deployed site.

Help is **deep-linkable at the `#/help` hash**, and every individual answer at `#/help/<slug>`: the `?` button sets the bare hash, a boot/hashchange sync (in `actions`) opens or closes the dialog to match, a slug expands that one `<details>` and scrolls it into view, and closing strips the hash (`history.replaceState`).
The answers are an **accordion** — one shared `<details name>` group, so expanding one collapses the rest — and the hash follows the reader: expanding an answer rewrites it to that answer's slug, collapsing the last one leaves bare `#/help` (both `replaceState`, so browsing answers doesn't fill the back stack).
That makes the address bar a ready-made link to whatever the reader is looking at, which only works if one answer is open at a time.
A hash rather than a `/help` path because GitHub Pages serves no path routes without the SPA 404 trick (§ *URL state*).
Every answer is slugged, not just the ones something links to, because the shareable unit of Help is an answer — pasting "here's how that works" into a chat is the common case, and a scheme that covers only some answers invites a second, ad-hoc one later.
An unrecognized slug opens Help with nothing expanded rather than erroring, so a stale link still lands somewhere useful.
Re-entering a slug while the dialog is already open (a link between answers) expands and scrolls without re-rendering.
The dialog never opens on its own — there is no first-boot popup.

Two places link inward.
The **sync dialog** carries a footer link to `#/help/ingrid` and closes itself on the way, so the two dialogs never stack — sync is a decision surface (which file?) and the walkthrough is reading material, and the sparse decision dialog is the wrong place to inline eight steps and three screenshots.
Inside Help, the *How do I set it up?* answer links on to the Ingrid walkthrough, since the two halves of the job are naturally read in sequence.

The Help dialog is the only help surface, deliberately so: one scrollable dialog gathering everything help-shaped rather than a multi-page reference/onboarding system, and its FAQ coverage is treated as sufficient.

## URL state

The URL captures the user's active pipeline — each tool stack row in pipeline order, then the permanent Search bar's pattern (`search=`), match mode (`mode=full|start|end|word|span`), and the entries-table sort (`sort=`) — plus the open **entry panel** (`entry=`, § *Entry panel*) and the **length filter** (`length=`, [`pipeline.md`](pipeline.md) § *Length filter*).
Pasting a Grawlix link into a chat reproduces what the sender was looking at; refreshing the page lands you back where you were.
The scope and the score filter are the deliberate exceptions — see *Out of scope for the URL* below.

A small `Router` IIFE owns parse, serialize, and `history` writes — `replaceState` for pipeline/sort edits and for stripping the panel param in place, `pushState` for opening the panel (so Back closes it), and a `popstate` reconcile the panel listens to.

### Query-string URLs

Grawlix is one screen, so the query string carries the whole pipeline — `grawlix.wtf` bare, `grawlix.wtf/?anagram=CAT` with state.
By default an unrecognized query isn't remapped through an alias table — it just yields an empty pipeline, which can't lose data; whether a specific dropped key earns an alias instead is a per-change call (§ *Stable links*).

### Tool stack encoding

Each pipeline row serializes in pipeline order.
A tool's parameters spread across one or more adjacent query keys:

- **First param → the tool-name key.**
  `slug=value`, where the slug is the tool's catalog key (`anagram`, `regex`, …).
  This key always anchors the row, so it's emitted even when empty (`anagram=`) — an added-but-unfilled row survives reload.
  A param-less tool is a bare key (`palindrome`).
  All values pass through `encodeURIComponent` — Grawlix's pattern syntax (`?`, `#`, `@`, `*`, `[`, `]`, `&`) overlaps with URL reserved characters.
  A checkbox has no text to ride the slug, so a tool whose first param is a checkbox keeps the slug bare and writes the checkbox as its own key (`supervocalics&y`).
- **Successive params → their own adjacent keys.**
  A text param is `paramname=value`; a boolean (checkbox) param is a bare `paramname` when true.
  Both are omitted at their default (empty / false), so the common case stays short — Search with the match mode off is `search=cat`, with whole-entry on `search=cat&mode=full`.
  A param flagged `alwaysEncode` opts out and is written even at its default: a control with two equal readings and no "off" state — Remove string's `mode=all|one` — would otherwise make a shared link's behaviour depend on knowing which value absence stood for.
  A param flagged `encodeEmpty` is written even when empty: the `replace` of Search, Regex, and Phone search, whose bare `replace=` is delete mode (§ *The find/replace widget*) and must not collapse into "no replacement".
  This readable per-key form is preferred over folding params into one delimited value.
  (The retired `whole-word` bare key still decodes, as an alias for `mode=full`.)
- **Repeatable params → repeated keys.**
  A param flagged `repeat` holds a parallel array; Rebus's `string`/`symbol` are the first users, one string→symbol pair per array index.
  The groups serialize in index order — the first group's first value rides the tool-name key, every other value is its own adjacent key — so two Rebus pairs are `rebus=tool&symbol=Ⓣ&string=star&symbol=★`.
  Decoding *appends* each repeat key onto its array instead of clobbering, so the parallel arrays rebuild; an unfilled pair round-trips as `rebus=&symbol=`.
  This is what the per-key scheme buys over a delimited value — no value-internal delimiter to escape.
  Encode/decode live in [`app/url-codec.js`](../site/src/app/url-codec.js), a UI-free seam so they unit-test under node.
- **Row flags → bare positional keywords.**
  `all` (all-mode) and `not` (invert) are flags on the preceding row rather than params of it, so each is a bare reserved keyword the decoder binds to the row before it: `?letter_bank&all`, `?search=c%3Ft&not`.
  `not` rides at the tail of its row's params (`search=c%3Ft&mode=word&not`); the decoder binds a bare flag to the current row wherever it falls, so an older link with `not` mid-row still decodes.
  Like any row flag it must be distinct from every tool slug and param name.
  Both are dropped when the row can't take them — `all` when the tool has no all-mode, `not` when the row isn't a filter — so a hand-written link never encodes a mode nothing honors.
- **Direction → the reverse slug.**
  A reversible tool reversed serializes under its reverse slug in place of the base one — `head_on`, `back_on` — so `?head_on=can` reads on screen as the reversed Head off it is; decode maps the reverse slug back to (tool, reversed).
  Retired pre-rename slugs — the count keys `behead`/`curtail` and the affix keys `add_prefix`/`remove_suffix`/… — live on as decode-only aliases onto the renamed tool plus its direction; the count keys digit-migrate (`?behead=3` → `???`) while the affix values stay literal.
  `consonantcy` and `vowelcy` likewise decode to `same_consonants` and `same_vowels`.
- **Decoding is a three-way classify.**
  Each key is a tool name or reverse slug (starts a new row, its value is the first param), a reserved view-config key (`sort`, `sort-dir`, `entry`, `length`), or a successive param of the most recent row.
  For this to be unambiguous, **param names must be distinct from every tool name, reverse slug, and reserved key** — the one namespace rule the scheme rests on.
  (`entry` *is* several tools' first-param key, but a first param always rides its tool-slug key, so `entry=` is never emitted as a standalone key by a tool — only the panel emits it, and reserving it is safe.)
- **Order is significant.**
  Parameter order is pipeline order — `?search=cat&anagram=lindsey` runs Search before Anagram; the reverse runs them the other way.
  This breaks the convention that query strings are unordered, but the URL is mostly machine-generated and read back by Grawlix.
- **Repeated tools are fine.**
  Two regex rows become two `regex=` entries; their relative order is preserved.
- **The permanent Search bar is the pipeline's final row.**
  It serializes like any row, with one exception: its keys are elided when it's at default state (empty query, match mode off) *and* the preceding row isn't a Search tool.
  That keeps an untouched app at a bare URL (`grawlix.wtf`) while still letting an added Search tool round-trip — `[Search "foo", bar ""]` is `search=foo&search=`, distinct from a lone populated bar `search=foo`.
  On decode, the last row is the bar if it's a Search; otherwise the bar is at default.
  Multiple Search rows therefore round-trip, the bar always being the last of them.
- **Unknown keys are dropped** with a toast: *"That link references a tool that's no longer available."*
  A key that matches no tool, no reserved key, and no tool's param name is treated as a removed tool; the rest of the stack still renders.

### Sort encoding

`sort=` carries the entries-table sort as an ordered, comma-separated list of `key:dir` levels, highest priority first — `sort=count:desc,letters` sorts by Count descending, then breaks ties by Letters ascending.
Each level's axis depends on the chain's sort tier ([`pipeline.md`](pipeline.md) § *Sort axes per tier*): filter-only chains have `entry`/`length`/`score`, chains with a transform `entry`/`length`/`min-length`/`max-length`/`min-score`/`max-score`, grouped pipelines `count` plus the group columns and anchor/Entries axes.

`:dir` is elided when ascending (the default), so a lone ascending sort is just `sort=length`, and the whole key drops when the sort is the tier default (`entry` asc, one level).
`score desc` is `sort=score:desc`; `count:desc` then `letters` is `sort=count:desc,letters`.
Each level minimizes independently, so the common cases stay quiet.

Unknown axis tokens are dropped without a toast (no churn risk — the axes are a closed set, unlike the tool catalog); a level whose axis is valid in some tier but not the current one is remapped per [`pipeline.md`](pipeline.md) § *Sort axes per tier* (`reconcileSort`), and if every token is unknown the sort falls to the tier default.

**Old links keep working.**
Legacy links carry the sort in two keys — `sort=<axis>` plus a separate `sort-dir=<asc|desc>`.
A link still carrying `sort-dir=` is read as the legacy form: that direction applies to the single bare `sort=` token, or — with no `sort=` at all, since an old `entry desc` link was just `sort-dir=desc` — to the tier-default axis.
`sort-dir` is never emitted but stays a reserved decode key so those shared links don't rot (§ Stable links).

Sort persists across scope switches inside a session: it's a view-config preference of the user, not of the scoped wordlist.

### Entry panel encoding

The open entry panel rides a single `entry=<display>` key, the visible entry text (`display ?? norm`), URL-encoded — `grawlix.wtf/?entry=BAGEL`, or `?entry=BAGEL&search=cat` with a pipeline.
It's emitted **first** so a shared link reads cleanly, and it's a reserved decode key (above).
The display alone is enough: the norm is `toNorm(display)`, and the panel re-resolves the `(norm, display)` target through the worker.
Scope stays out — the panel is cross-wordlist, so a deep link opens correctly whatever scope the visitor has.

The panel writes history rather than just mirroring it: opening **pushes** a new entry (`?entry=…`), so the browser Back gesture/button closes it ([`entry-panel.md`](entry-panel.md) § *Opening and closing*); a UI close pops the pushed entry with `history.back()`.
A Prev/Next walk (§ *Keyboard navigation*) **replaces** rather than pushes, so the whole walk stays one pushed entry and Back closes the panel instead of rewinding member-by-member.
To know whether a given entry is ours to pop, `open` tags the pushed entry in `history.state` (`{ entryPanel: true }`); `openFromRoute` reads that tag, so a panel re-entered via Back/Forward closes by popping just like a fresh open — keeping the Forward button consistent instead of orphaning it.
The lone exception is a **cold deep link**: its entry is untagged with nothing of ours behind it, so closing strips the param in place (a `replaceState`) rather than navigating away from the app.
`Router.navigate`'s `replaceState` preserves `history.state` so a pipeline/sort edit can't wipe the tag.
`EntryPanel` reconciles to the URL on `popstate`, idempotently (our own back() and the help-hash both fire it, both must no-op).

The panel **slides** in however it opens — a click, an in-session Back/Forward, or a boot deep link.
`openFromRoute` takes an `animate` flag; a false value suppresses the slide by toggling a `no-anim` class around a forced reflow.
A route open is also **view-first** — it never auto-focuses a field (which would pop the mobile keyboard on a restore); that guard rides the same flag through both the synchronous and the worker-seeded focus paths.

A deep link or reload opens the panel **as soon as the app shell renders — ahead of `firstPaint`/`workerReady`** (`Router.openPendingEntry`, called right after `renderAll`): the panel synthesizes a bare target and seeds its fields from the worker (no clicked row to read).
It waits on none of the corpus build, which on a four-wordlist setup is a second-plus of worker CPU while a shared link's whole payload is the panel — so the entry text, the eight Search link-outs, and the Wikipedia/Wiktionary/thesaurus cards (plain fetches, no wordlist involved) land in tens of milliseconds instead of after the merge.
What shows at once and what waits on the corpus, with the shimmer placeholders and why the fields stay locked, is [`entry-panel.md`](entry-panel.md) § *Loading and clearing*; each worker-fed block holds its un-ready reply and re-asks on `whenWorkerCommitted()` (`ready` in [`worker-protocol.md`](worker-protocol.md)).
The splash deliberately stays up **behind** the panel (z-200 under its z-600) for that stretch: the table underneath is still empty, and a visible "0 entries" behind a panel about a real entry reads as a wrong answer rather than a pending one.
The splash keeps its logo centered in the full viewport and lets the panel sit over it.

**What's still loading has to say so.**
An empty field is not self-evidently a pending one — a blank Score reads as "this entry is unscored," which is a claim Grawlix hasn't earned yet — so the un-ready state is drawn, not left blank.
Beyond the placeholders [`entry-panel.md`](entry-panel.md) § *Loading and clearing* lists, the score combo's toggle disables alongside its field (left live, it offers a tier pick the arriving seed would silently overwrite), and "Appears in" keeps its heading over the shimmer bars rather than collapsing, since the gap would be both an unexplained hole and a shove when the real table lands.
Related entries is left to collapse: it is legitimately empty for many entries, so a placeholder there would promise content that may never come.
The retry that clears each placeholder also clears it when the retry *fails*, or a wedged worker would shimmer forever.
A value equal to its own norm is treated as a **bare** entry (display null) so the worker's bare fallback resolves the winner — otherwise a deep-linked lowercase entry wouldn't seed.
**A route open also resolves case-insensitively**, via the seed fetch's `bareFallback` (§ *`fetchEditSeeds`* in [`worker-protocol.md`](worker-protocol.md)): a spelling absent from the merge falls through to the norm's rows, so `?entry=BAGEL` seeds off lists that spell it `bagel` and the panel re-titles itself to the entry as it actually exists.
An exact spelling still wins where one exists, so `?entry=Boney M.` round-trips to itself rather than collapsing onto `Boney M`.
Links are written by hand and by other apps, and crossword tooling writes uppercase — without this every such link opened on a blank score while its provenance table sat right below showing the entry plainly present.
**Create (＋) isn't routable** — a not-yet-existing entry has nothing to name — so it pushes a paramless history entry (Back-closable, but reload won't reopen it).

**A route open reveals its row in the table behind the panel.**
With no clicked row, the table would otherwise sit wherever it loaded — at the top on a deep link — and the entry the link names would be nowhere in sight when the panel closes.
So `openFromRoute` hands the target to the scroller (`revealRouteEntry`), which **centers** the row and, in the flat tier, adopts it as cursor + selection — the same landing a find-in-page hit gets, so Esc→Enter reopens it and arrow keys continue from there.
It scrolls **only when the row isn't already in view**, which keeps a Back/Forward reconcile from jumping away from the offset the browser just restored.
Finding the row is a worker question (`locate`, § *`locate`* in [`worker-protocol.md`](worker-protocol.md)) because main holds only its own window of a result that can run to hundreds of thousands of rows; the scan is exact-`(norm, display)`-then-same-norm, `findResultEntry`'s rule.
An entry the current filter or pipeline excludes answers `-1` and the table stays put — the panel still opens on it, since it resolves against the corpus rather than the result.
The reveal is **latched, not run inline**: boot opens the panel as soon as the shell renders, long *before* the first pipeline result exists to locate a row in (it precedes both the corpus build and the run — `renderMergedDetail` signals `firstPaint` ahead of awaiting that run), so the scroller consumes the latch at the tail of `updateEntries`.
The browser's own history scroll restoration is no substitute for any of this: it fires only when a close pops to a prior entry (so a reload, never a pasted link), it lands on whatever offset the page had when the panel was opened rather than on the row, and it happens at close — too late to be what the visitor sees while reading the panel.

### Stable links: decide breakage case-by-case

URL keys are public, so renaming or removing a tool key breaks links already shared in the wild.
But a broken link costs a re-share, never data — so neither freezing every key forever nor breaking them freely is forced.
Breakage is a per-change judgment call, made by the user, not a blanket rule:

- **Flag every break.**
  When a change would rename or drop a tool slug or URL key, surface it before proceeding rather than deciding unilaterally.
- **The user picks the outcome** — keep the old form working or let it rot — case by case, weighing how likely that link is to be out there against the cost of carrying the alias.
- **To keep an old form working**, register its key in an alias table that maps to the new key (or to a sensible fallback) and `replaceState` to the canonical form on load.

Three aliases exist: the retired `whole-word` bare key (decodes as `mode=full`), the retired tool slugs in `LEGACY_SLUGS` (`behead`/`curtail`, the affix keys, and `consonantcy`/`vowelcy`, § *Tool stack encoding*), both in [`app/url-codec.js`](../site/src/app/url-codec.js), and the legacy `sort-dir` key (§ *Sort encoding*).

### Router policies

- **Query string carries the pipeline; no path routes.**
  State lives in the query string (`?anagram=CAT`) rather than a path segment (`/anagram/CAT`): GitHub Pages serves `index.html` for `/` and ignores the query, whereas a real path would 404 without the SPA 404-redirect trick.
  With one screen there's nothing to route *to* — the query string is purely the pipeline's serialization.
- **`replaceState` only.**
  Stack edits never push a history entry; the back button leaves Grawlix instead of navigating within.
  The visible UI is the user's history — clearing the search or popping a tool row is the explicit undo.
  A back button would be redundant or actively confusing ("did I lose my whole stack?").
- **URL for shareable state, localStorage for personal state.**
  Search pattern, match mode, sort, tool stack, and the length filter live entirely in the URL during a session — no localStorage shadow.
  They describe *what the sender is looking at*, which composes meaningfully on the recipient's setup.
  The scope and the score filter are the exceptions: both are stored in localStorage, because neither is portable across users and both are standing preferences.
  Rationale in *Out of scope for the URL* below.
- **Updates synchronously on every change.**
  Every caller — typing, structural toggles, sort changes — replaces the URL immediately.
  `replaceState` is cheap and browsers rewrite the URL bar without animation, so there's nothing to throttle.
  Debouncing would also leave the URL briefly behind the visible state, so copying or refreshing mid-keystroke could yield a stale link.

### Out of scope for the URL

These are local-only:

- **Score filter** (one global range).
  Stored in localStorage, not the URL.
  Two reasons — written down so the question doesn't get re-litigated:
  1. **Scores aren't portable across users.**
     What counts as `60` depends on which wordlists you have loaded and how you've rescored them.
     There is no universal scale — even the "common" tier labels (great / good / fair / …) are themselves per-user via My Edits' scoring.
     A shared `score=60` filter would apply the sender's number to the recipient's scale and produce nonsense.
     The other URL params don't have this problem: a search pattern, a match mode, a sort axis, and a tool stack all mean the same thing on any setup.
  2. **It's a standing preference, not a query.**
     The dominant use is "filter the low-scoring junk out so I'm not wading through it" — that's a setting the user wants in place every visit, not something they re-enter each load.
     URL-bound state resets to empty on a fresh visit (no link to apply); localStorage carries it forward.
  3. **Length is the counterexample, and it travels.**
     The length filter (`length=`) sits in the same stats bar and takes the same range syntax, yet it *is* in the URL — because neither reason above applies to it.
     A length means the same thing on every setup (a 7 is seven grid squares, no matter whose wordlists are loaded), and it's a query about the slot you're filling right now, not a standing preference you want re-applied every visit.
     The split is the two reasons, not the surface the control sits on.
- **Scope** (`state.selected`).
  Stored in localStorage (sticky landing), never shared.
  A shared link carries only the pipeline; the recipient sees the same tools applied to *their* current scope (usually All Wordlists).
  The sender's scope doesn't travel — the recipient may not have that source, and graceful-degrade-to-All Wordlists is fine for the narrow case of sharing a scoped view.
  Encoding scope by publisher id was considered and rejected as not worth re-opening the stable-links surface.
- **Dialogs** (settings, etc.) — transient UI state.
  Open them how you opened them; close them when you're done.
- Scroll position, edit-in-progress state, transient popovers.

## Code structure

The app is authored as ES modules under [`site/src/`](../site/src/) — one entry, `main.js`, and a graph of about 200 small modules below it.
Lab pages (§ *Lab pages*) add an entry of their own each.
`site/index.html` is just a shell: a synchronous `<head>` FOUC script (sets the dark/light class before first paint — it must stay a plain non-module inline script, since module scripts are deferred and would reintroduce the flash), `<link>`s to `css/`, and a single `<script type="module" src="src/main.js">`.

### Layering: imports flow strictly downward

Modules are organized by **dependency layer**, and imports only ever flow *down* — a lower layer never imports an upper one:

```
core  <  engine  <  data  <  model  <  ui  <  app
```

- **`core/`** — leaf utilities with no app dependencies: constants, platform detection, the hand-rolled signals primitive, small string helpers.
- **`engine/`** — the pure, DOM-free, worker-ready core: normalization, ranges, search/regex compilation, the phrase segmenter, the tool catalog (each of the ~23 tools in its own `engine/tools/<slug>.js`, see below), the pipeline executor, and the pure stats/histogram cores.
  Nothing here touches `document`, `window`, `localStorage`, or `navigator`.
  `engine/worker.js` is the pipeline worker's entry; its parts live in `engine/worker/`.
- **`data/`** — `state` plus *everything derived from it*: storage (IDB + localStorage), schema migrations, rescoring, merge, the state-reading stats/histogram wrappers, disk sync, persistence, publishers.
  The governing rule is that `data/` is state-and-derivations; `model/` is the thin band above it.
- **`model/`** — the thin domain band: tier-label logic (`scoring.js`) and the state-coupled score-display helpers (`score-display.js`).
  Small on purpose (rescoring lives *below* it in `data/`, not above — see § *Cycle-breaking* below).
- **`ui/`** — components, dialogs, scrollers, and rendering.
  Owns all DOM.
  The reusable pieces are catalogued in [`components.md`](components.md).
- **`app/`** — orchestration: the URL router, startup (`init.js`), the keyboard and header events (`events.js`), the wordlist action dispatcher (`actions.js`), and the actions themselves (`fetch-import.js`, `my-edits.js`, `downloads.js`, `export.js`).

Three modules sit outside the layer stack.
`boot.js` imports everything and exports the ordered `boot()` (below).
`main.js` is the entry: it calls `boot()` with the two URLs that depend on where the entry is served from, the pipeline worker's and the site root.
`test-api.js` is the **only** every-layer importer: it assembles `window.__grawlixTest` from bindings across core/engine/data/model/ui/app, so `main.js` imports it *last*, after every layer it reaches into is initialized.

### Dev serves modules; deploy bundles them

The dev artifact and the shipped artifact are deliberately different, and that split is what keeps local development trivially simple.
**Dev serves the raw module graph statically** — any static server hands the tree to the browser, which walks the `import` graph itself.
There is no build step, no watch process, no bundler in the local loop: edit a file, refresh.
**Deploy bundles.**
`npm run build` runs esbuild from `main.js`, following every `import` into one tree-shaken, minified file; the HTML shell is copied as is, and esbuild touches `dist/` only.
The reason to bundle is cold-load performance — the unbundled graph waterfalls through about 200 small HTTP requests, while the bundle is one cacheable request.
The reason to bundle *only at deploy* is that dev doesn't pay the cold-load cost and benefits from editing the exact files the browser runs.
Bundling is behavior-preserving (concatenation, renaming, dead-code removal — never a semantic change), and the seam is continuously verified: [`playwright.config.js`](../playwright.config.js) parameterizes the served directory via `GRAWLIX_SITE_DIR`, and **CI runs the full suite against the bundled `dist/`** (`GRAWLIX_SITE_DIR=dist`) — the divergence is tested, not trusted.

The build was rejected from being a *dev-server* bundler (Vite et al.): in dev those transform files on request, so the workflow becomes "run the bundler" rather than "serve static files," colliding with the static-serve requirement.
Native modules in dev cost nothing because Grawlix is always behind an HTTP server anyway (ES modules are blocked over `file://`, fine over `http://`).

Which test runs need the bundled `dist/` is in [`testing.md`](testing.md) § *CI*.

### Importing defines; `boot()` does

The single load-bearing rule that makes the module graph work: **importing or evaluating a module only *defines* things.**
Every DOM build, every event listener, every `effect()` registration, every `window` touch runs from one ordered `boot()` in `boot.js`.
(Pure, idempotent top-level computation — e.g. `registerTools(TOOLS)`, which backfills default `key`s on the tool params — is fine and stays put; the bar is *no DOM, no effect registration, no cross-layer reach at import*, not "no top-level statements.")

This matters because every top-level statement of a module runs *at import*, in dependency-graph order — so an import-time side effect becomes a fragile ordering constraint or a temporal-dead-zone error.
With imports side-effect-free, import order stops being a correctness concern, and the worker can import the tool catalog without a `document` to throw on.

The flip side: **the mount/boot order in `boot()` is an explicit, load-bearing contract.**
Each step assumes the prior ones ran — `configureX` injections before the components that call them, dialogs before `init()` opens them, app-shell components before `init()`'s first `renderAll`.
A wrong order mostly fails silently: nearly every `configureX` seam defaults to a no-op (table below), so a call that runs before its injection does nothing — a sync conflict prompt raised before `configureSyncDialogs` simply never appears.
The order is derived from the layer graph and commented at the one place it's wired (`boot()`).

### Cycle-breaking and the injection seams

Real module boundaries turn several couplings into illegal `import` loops.
The seams that break them:

- **Rescoring is `data/`, below merge — not `model/` above it.**
  The tempting split ("merge is data, rescoring is domain logic above it") inverts the real dependency: `buildCorpus` (`engine/corpus.js`) *consumes* rescored entries to bucket contributors, so merge depends on rescore.
  Putting rescore in `model/` (data < model) would make `data/merge` import upward.
  Resolution: rescoring is a per-wordlist transform over `rawEntries` — it *is* derived-from-state data — and lives in `data/rescoring.js`, below `data/merge.js`.
  `editsLegend` / `getWordlistDefaultRules` live there too: they read `state.scoring` and `getPublisher` (both `data/`), so "reads `state.scoring`" — not "is about scoring" — decides the layer.
  `model/` shrinks to tier labels and the state-coupled display helpers; nothing in `data/` imports `model/`.
- **The data⇄ui seam.**
  Disk sync needs to repaint the sync indicators (ui) and raise permission/conflict dialogs (ui), but `data/` must not import `ui/`.
  Two inversions: a targeted status repaint routes through a **dedicated `syncStatus$` signal** in `data/state.js` that the ui subscribes to in `boot()` (`effect(() => { syncStatus$.get(); renderSyncIndicators(); })`) — deliberately *not* `cacheVersion$`, which drives the full-table repaint and would be a sledgehammer for a status-dot change.
  And dialogs are raised through an **injected callback** (`configureSyncDialogs({ alert, resolveConflict })`), wired at boot.
  So `data/disk-sync.js` imports no ui.
- **The `configureX` injection pattern, generally.**
  Wherever a lower module would otherwise need to call upward (a ui view reaching an `app/` action, or any module reaching a not-yet-carved dependency), the lower module exposes `configureFoo({...})` and `boot()` wires the real functions in.
  This is how ui views invoke `app/` actions without importing `app/`, and it's the same shape as the segmenter's I/O injection below.
- **The invalidation graph.**
  Cache invalidation is composed downward: each owning module exports its own narrow invalidator (`engine/histogram` → `invalidateHistogramLayout`, `data/rescoring` → `invalidateRescoredCache`, `data/merge` → `invalidateSourceCounts`), and `data/invalidate.js` imports them downward to compose `invalidateWordlistCaches`.
  (The pipeline's own prefix cache lives worker-side and invalidates by corpus-object identity, so it needs no main-thread invalidator here.
  The caches themselves and their contracts are § *Caches*.)

Every `configureX` seam, with what injects it and what it does before then.
The worker-side seams are wired at the top of `engine/worker.js` or on its `configTools` message, since the worker never runs `boot()`.

| Seam | Module | Injected | Default before injection |
|---|---|---|---|
| `configurePipelineWorker` | `ui/pipeline-worker.js` | `workerURL`, from the entry module, and `hooks` for what the worker reports unasked (My Edits changed elsewhere, saved or not, a failed run or build, the worker lost) | `null`: spawning the worker throws; hooks no-op |
| `configureStorage` | `data/storage.js` | `onSettingsSaved`, told whether every setting is stored | no-op |
| `configureSite` | `core/site.js` | `root`, the site root, from the entry module | `null`: `siteURL` throws |
| `configureSyncDialog` | `ui/dialogs/sync.js` | `WordlistActions` | no-op |
| `configureAddWordlist` | `ui/dialogs/add-wordlist.js` | `addNewWordlist`, `fetchWordlist`, `ingestFile` | no-op |
| `configureImportGuide` | `ui/dialogs/import-guide.js` | `ingestFile` | no-op |
| `configureRendering` | `ui/rendering.js` | `refreshDerivedDisplays`, `deleteFromEdits`, `attachExternalEditHandlers`, the score-range, length-range, and Share HTML builders | no-op; builders return `''` |
| `configureAppView` | `ui/app-view.js` | `navigate` (`Router.navigate`) | no-op |
| `configureEntriesTable` | `ui/entries-table.js` | `navigate` (`Router.navigate`) | no-op |
| `configureToolStack` | `ui/tool-stack.js` | `navigate`, `showRowError` (`ErrorPopover`), `attachHelpPopups` | no-op |
| `configureRescoreEditor` | `ui/rescore-editor.js` | `bakeMenuOpts`, `bake` | no-op |
| `configureManagePanel` | `ui/manage-panel.js` | `deleteWordlist` | resolves false |
| `configureDiscoveryBanner` | `ui/discovery-banner.js` | `runImport` | no-op |
| `configureSettings` | `ui/dialogs/settings.js` | `checkForUpdates`, `regenerateFillOutputs`, `getAutoUpdate` | no-op (`getAutoUpdate` → true) |
| `configureSyncDialogs` | `data/disk-sync.js` | `alert` (`showAlert`), `resolveConflict` (`showEditsConflict`) | no-op; a conflict resolves to `'device'` unasked |
| `configureMirrorSerializer` | `data/disk-sync.js` | `fetchWorkerSerialize` | `null`: a mirror write serializes on main, and All Wordlists retries |
| `configureEditsMerger` | `data/disk-sync.js` | `mergeDisk` (`fetchWorkerMergeDisk`) | `mergeDisk` resolves `null` |
| `configureAssetIO` | `engine/data-asset.js` | the worker's own `idbGet`/`idbPut`, and `shippedUrl`, which finds a file in `site/data/` | `null`: loading an asset throws |
| `configureSpaceOutBigrams` | `engine/segmenter.js` | `SPACE_OUT_BIGRAMS` | `null`: unigram-only ranking |
| `configureCommonWords` | `engine/morphology.js` | `COMMON_WORDS`, `LEMMA_BASES` | empty sets |
| `configureSpellings` | `engine/morphology.js` | `SPELLINGS` | empty map |
| `configureExecutorYield` | `engine/executor.js` | a `setTimeout(0)` yield every 30 ms | `scheduler.yield()`, which starves the cancel message |
| `configureUmiaq` | `engine/tools/umiaq.js` | `maxResults` from `configTools` | the mobile cap |
| `configureWeave` | `engine/tools/weave.js` | `maxResults` from `configTools` | the mobile cap |

The `configure*ForTest` functions of `test-api.js` are test hooks, not seams.

**Circular imports within `ui/` and within `engine/worker/` are permitted.**
The strict rule is *cross-layer* acyclicity (ui ↛ app, data ↛ ui, engine stays pure), not acyclicity inside a layer.
The ui core — scope-selector, rescore-editor, rendering, tool-stack, app-view, entries-table — is genuinely mutually recursive, and because imports are define-only they resolve as live bindings even in a cycle.
Carving those together with circular imports is a deliberate choice over force-inverting every cycle into a callback seam; the cheap one-directional seams (e.g. the severity builders living in the leaf `ui/sync-indicators.js`, with `renderSyncIndicators` up in `ui/scope-selector.js`) are used where they're natural, and circular imports where they aren't.

### The pure engine and the worker boundary

The `engine/` layer being DOM-free is what lets the pipeline executor run in the worker: the worker `import`s `engine/` directly and runs the identical module text the main thread would, so a tool can't drift between threads.
The concrete main↔worker interface — data ownership, the message protocol, and the cancellation policy — is specified in [`worker-protocol.md`](worker-protocol.md).
`engine/data-asset.js` loads the four large data files: the unigram corpus, the CMU dictionary, its supplement, and the WordNet extract.
Rather than let the engine reach into `data/storage` (an engine→data upward edge), it takes its I/O **injected**: `engine/worker.js` calls `configureAssetIO` once at startup with `core/idb.js`'s functions, made to shrug off errors since the assets are only cached.
Each module declares its own asset, with how to make the cached record from a response and the value in use from a record.
The worker also resolves the URLs of the files Grawlix ships, against its own `import.meta.url`, since it sits at `src/engine/worker.js` in both builds, while the main bundle inlines the engine at `src/`, where the same relative path lands outside the site.
A tool's `prepare` then calls the segmenter's own loader (an engine-internal call), never `data/`.
The corpus *mutators* — `setUnigramCorpus` / `invalidateUnigramCorpus` — are exported setters because ES modules forbid reassigning another module's `let` from outside.
`invalidateUnigramCorpus` is the corpus's `invalidate` hook in the data-asset registry (`engine/assets.js`), which the worker calls to reap an asset its stack no longer needs or to drop one its remote-freshness check finds changed; `setUnigramCorpus` is the Test API's stub (the worker's `__testSetUnigramCorpus` message).

### Per-tool files

Each tool is its own `engine/tools/<slug>.js` that `export default`s its definition and imports only down-layer modules plus `engine/tools/shared.js` (cross-tool helpers).
`engine/tools.js` is a thin **assembler**: it imports all the per-tool definitions, builds the ordered `TOOLS` catalog and its metadata (`TOOL_CATEGORIES`, `DEFAULT_FAVORITES`), registers it through `registerTools` (the param/column key-backfill; lab pages and test fixtures register their extra tools the same way), and exposes `makeToolRow` / `normalizeParams` / the pure `groupColumnCSS()`.
Per-tool files never import the assembler, so there's no cycle.
(The catalog *content* — every tool's icon, name, description, status — is owned by [`tools.md`](tools.md), not the code.)

### Stored data is unchanged

The module split is a pure code reorganization: no `meta`/IDB shape change, so no `SCHEMA_VERSION` bump and no migration.
Every `localStorage` key keeps its exact `grawlix_` string; URL keys and tool slugs are untouched.
Existing users notice nothing.

### Build settings that the worker forced

- **esbuild multi-entry for `engine/worker.js`.**
  The worker can't share the main bundle's scope, so `build.js` emits it as a second entry point, its outfile mirroring the source path so the `new URL('./engine/worker.js', import.meta.url)` that `main.js` hands to `boot()` resolves the same against `site/` and `dist/`.
- **The corpus loader fetches its own data.**
  The unigram-corpus seam landed as injected-I/O rather than ship-the-map: the worker opens the same per-origin IndexedDB store directly and decodes the corpus itself (`configureAssetIO`, above), instead of the main thread building the frequency map and shipping it.
- **Source maps ship.** esbuild emits them cheaply (`sourcemap: true`), so a production stack trace points back into source rather than minified bundle code.

### Lab pages

A lab page is an unlisted copy of the app at `/lab/<name>/` that adds its own tools, for sharing an experiment with a few people.
Each lab is a directory `site/lab/<name>/`:

- `tools.js` registers the lab's tools with `registerTools` and adds a Lab category to the index.
- `main.js` imports `tools.js`, then calls `boot()` with the lab's own worker and the site root.
- `worker.js` imports `tools.js`, then `src/engine/worker.js`, so the worker's catalog holds the tools too.
- The tool modules.
- `data/`, for data too big for Git: generated by `scripts/lab/<name>.js` and gitignored.

The lab's `index.html` is generated from `site/index.html` by [`scripts/lab.js`](../scripts/lab.js), never checked in: every relative URL climbs `../../`, the script tag points at the lab's `main.js`, the manifest is dropped so the page can't install as an app of its own, and a `noindex` tag keeps it out of search.
`npm run build` bundles each lab's two entries and writes its shell into `dist/`.
In `site/`, `npm run lab` writes the shells (gitignored); `/preview` and `npm run test:browser` run it on start.
`npm run lab:data` runs each lab's data generator whose data is missing or stale, judged by a stamp in `data/` that hashes the generator and the local modules it imports; `/preview` runs it on start, so a fresh checkout or a changed generator regenerates without being asked.
CI runs it before the build on top of a cache of the data keyed on the generators, and a generator that fails (an upstream source is down) only leaves its lab without data: the deploy goes ahead.

Nothing under `src/` imports from `site/lab/`, so the main page's bundle carries no lab code.
A lab is unlisted, not private: its source is in the public repo, and anyone with the link can load it.
Nothing lists the labs: `/lab/` has no page, GitHub Pages serves no directory listings, and `/preview` has none either.

A lab shares the main page's origin, so its wordlists, My Edits, settings and cached assets are the same ones, and moving between the two is seamless.
URL state lives in the query string and the router keeps `location.pathname`, so a lab's links stay on the lab.
A lab link opened on the main page drops the unknown tool with a toast, like any unknown slug.
The new-tools reveal shows a lab's tools to a returning visitor once; marking them seen only adds to `seenTools`, which the main page ignores for slugs it lacks.
A lab's worker sits at the same depth as `src/engine/worker.js`, which the worker's own data URLs rely on.

**A lab keeps to its own files.**
Its tools are documented in `docs/lab/<name>.md` and tested in `lab-<name>` test files, and the rest of the docs describe the main app as though no lab existed.
Retiring a lab is deleting its directory, its generator, its doc and its tests; the next deploy takes the URL down, and nothing in storage refers to it.
A directory counts as a lab only while it holds a `main.js`, so the ignored files a deleted lab leaves in a checkout don't break the build.

## Caches

Wordlists can be hundreds of thousands of entries.
The merged and scoped corpora — the one bulk thing big enough to freeze a thread — live in the worker ([`pipeline.md`](pipeline.md) § *Cooperative runtime*; ownership and freshness rules in [`worker-protocol.md`](worker-protocol.md)), so the caches that protect *building* and *querying* a corpus live there too.
Main keeps only small caches: per-wordlist rescore caches that feed My Edits' edit path and the few single-source derived fallbacks, the worker's shipped per-config summaries, and the scroller's render-window caches.
Each exists to protect a specific invariant against a specific freeze.

**Worker-side: the owned corpus and its build caches.**
The worker holds `ownedBuilt` (every configured source's rich rescored wordlist), `ownedMerged` (the enabled-only deduped merge — feeds the config summaries regardless of active scope), and `ownedCorpus` (the active-scope corpus the pipeline executes against).
Each entry's index into `ownedCorpus.entries` is stamped onto the entry itself as an `_i` slot — the flat result encodes survivor positions from it — **once per corpus rebuild**, never per run (a per-keystroke 1M-entry restamp is exactly the lag this design removes), kept strictly paired with `ownedCorpus`.
Why it lives on the entry rather than in a side `Map` is in [`pipeline.md`](pipeline.md) § *The worker owns the corpus*.
`ownedCorpusFresh` gates whether a run/fetch may serve from `ownedCorpus`: a `syncConfig` clears it synchronously, so a run dispatched in the rebuild gap defers (the deferred-run queue, [`worker-protocol.md`](worker-protocol.md)) rather than enriching from stale data.
Within a corpus build the worker caches compiled rescore intervals and per-norm lookups.
The pipeline **seeds straight off `ownedCorpus.entries`** — an undecorated row stays the bare entry ([`pipeline.md`](pipeline.md) § *Pipeline execution*), so a filter-only run materializes no per-entry seed chain at all.
The worker's result caches (finished results, prefix tiles, partial runs) and their corpus-identity invalidation are in [`pipeline.md`](pipeline.md) § *Streaming results*; the worker state itself is in [`worker-protocol.md`](worker-protocol.md).

**Main-side caches.**
Small, and none is a corpus:

| Cache | Where | Derived from | Cleared by |
|---|---|---|---|
| `wordlist._rescored` | per-wordlist (`engine/rescore.js`) | own `rawEntries` + `rescoreRules` | `invalidateRescoredCache(wordlist)` |
| `wordlist._rescoredByNorm` | per-wordlist | `_rescored` (`norm` → every variant) | `invalidateRescoredCache(wordlist)` |
| shipped all-sources badge axis (`_shippedAxis`) | module (`data/derived.js`) | the worker's `selfReady`/`editAck` axis, version-guarded | replaced by a newer-version `setShippedAllSourcesAxis` |
| shipped scoped histogram layout (`_shippedScopedLayout`) | module (`data/derived.js`) | the worker's per-run scoped layout, scope-keyed | replaced by the next run's layout; scope-key guard rejects a stale scope's |
| shipped config counts (`_shippedSourceCounts` / `_shippedMergedCount`) | module (`data/merge.js`) | the worker's `selfReady`/`editAck` summaries, version-guarded | replaced by a newer-version `setShippedConfigCounts` |
| `_layoutCache` | module (`engine/histogram.js`), keyed `scoped:<key>` / `all` | a scope's score distribution | `invalidateHistogramLayout()` (called from `invalidateRescoredCache`) |
| scroller `_cache` (`WindowCache`) | per-`EntriesScroller` instance | the worker's shipped rows, by index | runId change (a new result re-orders everything); bounded + evicted |

The per-wordlist `_rescored*` caches are a **My-Edits-only** thing on main: `getRescoredEntries` caches `_rescored` when My Edits is downloaded or baked, and that is the only resident source.
Every other source's rescore is the worker's job — the histogram axis, the merge, the edit plan, and the provenance table all come from it — so main builds no non-Edits `_rescored*`.
The few main reads that need a non-Edits source's bytes (a bake, a not-fresh download/mirror fallback) re-read its IDB text transiently and discard.
These caches are not the corpus — the worker builds its own from the same IDB text and the same `engine/` code, so the two never need to agree by synchronization.
The shipped-value holders are the inverse: small results the worker computes once per config (the badge axis, the per-config counts) and the histogram layout it computes per run, cached on main only so a display can read them without a round-trip; each is **version-** or **scope-keyed** so an async-arriving value can't overwrite a newer one or be read against the wrong scope.

Two composite invalidation helpers remain:

- **`invalidateWordlistCaches(wordlist)`** — a wordlist's `rawEntries` changed: clear its `_rescored*` and (via `invalidateSourceCounts`) the histogram-layout cache.
- **`invalidateSourceCounts()`** — narrower (order/enabled/name changes that don't touch `rawEntries`): just `invalidateHistogramLayout`.
  It touches no merged cache, because main holds none; the worker rebuilds its corpus (and drops its prefix tiles by corpus identity) on the `resyncWorkerConfig` the same change fires.

**The scroller windows the result; it holds no corpus.**
Rendering is asynchronous ([`pipeline.md`](pipeline.md) § *Cooperative runtime*): the scroller keeps one `WindowCache` (decoded rows by index, seeded from the result's inline first window, bounded and evicted) and one `_view` (the total and summaries the worker shipped).
A miss renders a shimmer skeleton and fetches the window (`fetchRows`); a new run clears the cache and re-seeds it from the new inline window.
The cache is scoped to the live scroller instance and a per-request sequence number drops superseded fetches — it holds no authority, just a bounded view of what the worker owns.

**Read live, don't snapshot.**
A rendered row holds a `wordlist` reference (resolved from the shipped `sourceId`), not copied-out display fields like `name`, so a rename propagates through the cosmetic effect without invalidating any data cache.

**Canonical keys throughout.**
`_rescoredByNorm` and the worker's `norms` are keyed by `wlEntry.norm`, the canonical letter form computed once at parse, so construction allocates no extra strings and lookups never re-normalize; an exact (norm, display) row is found by `findRow`, a binary search over the norm-sorted entries.

**Hot path: switching wordlists.**
A scope switch posts `setScope`; the worker rebuilds `ownedCorpus` from its resident `ownedBuilt` **synchronously** (no IDB read, no corpus crossing the boundary), and the scope's run then renders the new windows.
The freeze a main-resident corpus left here — re-shipping or re-resolving a corpus on the main thread — is gone because the corpus never leaves the worker.

**Hot path: editing rescore rules.**
A rule commit clears the source's `_rescored*` and fires `resyncWorkerConfig`, so the worker rebuilds its corpus with the new mapping off-thread behind the busy indicator; `compileRescoreRules` compiles each rule's query into a predicate once (in both realms), so the per-row `rescoreEntry` walk never re-parses a query — for Broda-sized wordlists (~500K entries) that's millions of parses saved per build — and category tests read the list's `FactsCache` (§ *Rescore rules* in [`wordlists.md`](wordlists.md)).
Rule edits stage in Manage wordlists and reach the worker once, on Save, however many lists' rules changed ([`wordlists.md`](wordlists.md) § *Rescore and scoring*).

**Hot path: editing My Edits.**
A score/comment edit, a new-entry add, or a delete routes through `applyEditsChange(edits, mutate)`: it applies the mutation to My Edits' resident `rawEntries`, drops My Edits' own derived caches (`invalidateRescoredCache`), and refreshes the count/legend displays — main holds no merged corpus to patch (the worker's prefix cache is invalidated worker-side by the splice's corpus-identity purge, not from here).
The corpus update is the **worker's**: the caller fires an `editEntry` command alongside, and the worker splices the affected norms into `ownedMerged` (and the scoped `ownedCorpus` when scoped to My Edits) in O(affected norms), saves My Edits itself, and ships back the refreshed per-config summaries on the ack ([`worker-protocol.md`](worker-protocol.md)).
When the edit leaves each norm's variant set intact (a score/comment change), the splice reconciles fields onto the existing row objects in place and keeps the worker's prefix tiles, so the re-run reuses the cached tool output instead of re-running the stack.
A **respelling** — spacing, case, or punctuation, same norm — patches in place too when the displayed result is a Search-only flat list and the worker proves (by re-testing the respelled row against the search, and reading the old verdict off the retained join) that no row joins or leaves the result: the worker swaps the new rows into the norm's existing slots, so positions hold, and main reprojects exactly as for a score edit.
The patch is what keeps the reader's place: a re-run re-streams the search, and a first streamed snapshot shorter than the scroll position shrinks the page and clamps the scroll.
Any other stack, a flipped verdict, or a live run keeps the replacing splice and the re-run.
And when that same key-stable edit lands while a tuple search (Umiaq) is still *streaming*, main skips the re-run entirely (`refreshAfterEdit`): the worker's `replaced: false` ack confirms the in-flight run already reflects the splice — live getters carry the new score and tuple completion re-sorts from scratch — so the stream rides through the edit rather than restarting the expensive search.
A reshaping edit, or one that lands after the run has settled, re-runs as usual (the settled re-run is the cheap cache-backed path above; only the tuple tier rides, because flat/transform completion adopts the streamed result rather than re-sorting).
Keeping My Edits' `rawEntries` resident on main is what lets the edited row paint optimistically before the ack lands; everything else about the edit is a command to the one owner, so there is no second winner-resolver on main to keep bit-for-bit in sync with the worker's merge.

**Hot path: typing in search.**
A keystroke re-runs the pipeline on the worker, which seeds the whole user stack from its longest prefix tile and re-runs only the search row ([`pipeline.md`](pipeline.md) § *Streaming results*), shipping a survivor count plus an inline first window ([`pipeline.md`](pipeline.md) § *Cooperative runtime*).
Main does no per-keystroke filtering or sorting over hundreds of thousands of entries — the scroller renders the window the worker sends and fetches more as it scrolls.
The two costs that would dominate a main-thread filter (normalizing each entry, re-sorting the survivors) are the worker's, and the worker pre-sorts the flat survivors so main never re-sorts.

### Adding a cache

Mobile browsers kill a tab that uses too much memory, and a full merged list runs to hundreds of thousands of entries, so 100 bytes an entry is tens of megabytes.
Before keeping anything whose size grows with the wordlist or with what the user types:

1. **Decide whether it's a cache.**
   Data the app needs for as long as the list is loaded, such as the corpus itself, is permanent and belongs outside the cache system.
   Anything that can be dropped and recomputed is a cache, and the rest of these rules apply.
2. **Count it.**
   A large cache goes in the worker's shared 64 MB pool, through `ctx.cache` for a tool, where it is evicted under pressure.
   One outside the pool needs a small fixed limit, stated beside it, and must be cleared along with the data it was read from.
   A module-level `Map` or a property stamped on every entry has neither.
3. **Pack it.**
   Per entry, use typed arrays, one long string with offsets, or indices into the corpus, not objects, arrays or a `Map` of strings.
   Text whose characters are all below U+0100 takes one byte a character in place of two.
   `engine/byte-keys.js` numbers distinct byte strings, and `engine/sound-index.js`, `engine/word-sounds.js`, `engine/twins-swap.js`, `engine/packed-rows.js` and `engine/packed-join.js` are examples.
4. **Measure it.**
   Compare the heap with and without it on a full merged list, and check that against the `bytes` it reports.
   An underpriced entry pushes the pool past its budget, and one priced over the budget is refused and rebuilt on every query.
5. **Check what its closures hold.**
   Functions created in one scope share everything any of them captures, so a small callback kept in a cache can keep a builder's temporary tables alive.
   Create a long-lived callback at module level, where it captures only its arguments.
6. **Consider IndexedDB** for a large value that is slow to build and rarely read.
   It can be saved, dropped from memory and read back.
   A tool's artifact does this by passing `ctx.cache.put` a `record` ([`worker-protocol.md`](worker-protocol.md) § *Saved artifacts*).
   Its key must cover everything it was built from: the list, the code version and any data files.

### Reactivity

Structural state and the view layer are reactive (signals + effects); the perf-critical caches stay imperative.
The split mirrors what production signal frameworks (Solid, Svelte 5, Preact signals) do internally.

A pure-reactive design — one big `merged$ = computed(() => buildMerged(sources$))` — would re-derive the whole merged wordlist on every change, and on main that derivation doesn't even live here: the corpus is the worker's ([`pipeline.md`](pipeline.md) § *Cooperative runtime*).
So reactivity on main is about *propagating a config change to the worker and repainting the view*, not rebuilding data.
A config-affecting mutation bumps a signal, an effect re-syncs the worker and refreshes the lightweight derived displays, and the result re-renders through the windowed scroller as the worker's fresh rows arrive.
The hybrid model keeps reactivity for the 90% of state where it doesn't fight performance and leaves the imperative caches (above) alone.

**The signals primitive** is hand-rolled at ~50 lines in `core/signals.js` (no runtime framework dependency — the only build-time tool is esbuild, which bundles but ships nothing into the page):

- The API is the standard `signal`/`get`/`set`/`effect` shape, plus two additions for the in-place-mutation case: `peek` reads without subscribing (so incidental reads inside an effect don't accidentally subscribe), and `bump` notifies even when the reference is unchanged (for array/map mutations like reordering `sources`).
  `runBatched` coalesces a multi-field write into one effect run per subscriber.
- No automatic dependency cleanup on re-runs — effects accumulate subscriptions.
  Acceptable for grawlix's small, stable graph.
- No `computed` primitive.
  The imperative caches play that role.

**What's reactive:**

- `sources$` — the wordlist array.
  The cosmetic effect subscribes; reorder/add/remove call `sources$.bump()` after splicing.
- Per-wordlist cosmetic fields: `name$`, `icon$`, `url$`, `publisherId$`.
  Each wordlist exposes both the signal (`wl.name$`) and a peek getter / set setter on the plain field (`wl.name`).
  `wrapWordlist(wl)` installs them at every wordlist-creation site (the names live in `REACTIVE_WORDLIST_FIELDS`).
- `cacheVersion$` — the bridge between layers.
  Bumped by helpers that change config-affecting state (a genuine source mutation: enable/disable, reorder, rescore-rule edit, import, delete); the render effect subscribes, and every bump re-syncs the worker config.
- `pipelineVersion$` — bumped by tool-stack/search changes (a keystroke, a tool add/remove/reorder, a tool-param edit); the pipeline effect subscribes.
  These re-run the pipeline but don't touch the sources, so they stay off `cacheVersion$` — whose cache branch would needlessly `resyncWorkerConfig` (rebuilding the worker's corpus) for a change that didn't alter it.
- `configSummary$` — bumped when the worker's shipped per-config summaries land asynchronously (the badge axis, the X-of-Y counts, the merged total; via `setShippedAllSourcesAxis`/`setShippedConfigCounts`).
  The config-summary effect subscribes and repaints just the count/legend/badge displays, separately from `cacheVersion$` so an arriving summary can't re-trigger the re-sync that produced it (an infinite loop).
- `syncStatus$` — the data→ui inversion seam: disk-sync repaints route through this signal (main.js's `effect(() => { syncStatus$.get(); renderSyncIndicators(); })`) rather than `data/` calling `ui/` directly, which would point an import upward.
- `errorMarks$` — the same inversion for the ⚠ tool-row marks' async channel: the pipeline worker bumps it when it writes or clears a row's runtime `_error`, so the marks repaint without `pipeline-worker.js` importing the tool stack.
  Kept off `pipelineVersion$` so an `_error` write doesn't spuriously re-run the pipeline.

Sort and score-range aren't on the global `state` object — they live inside `AppView`'s closure.
The screen owns its own UI state; the handlers it exposes update the closure variables and reproject the displayed result (a sort-axis or score-range change re-derives the view over the worker's retained join, no re-join — [`pipeline.md`](pipeline.md) § *Streaming results*), no effect needed.
The search query is the exception among the screen's own inputs: it rides in the Search bar's stack row, and a keystroke bumps `pipelineVersion$`.
(Scope is global too: `state.selected` drives the worker's `setScope` and the scope-keyed derived holders.)

Per-wordlist field categories beyond the cosmetic four:

- **Config-affecting** (`enabled`, `rescoreRules`, `rawEntries`) — plain properties.
  Mutate via the helper (`setWordlistEnabled`, etc.) so it invalidates the right caches and bumps `cacheVersion$` (which re-syncs the worker).
  Never assign directly — there's no signal to fire, no re-sync, and the worker's corpus silently goes stale.
- **Transient** (`_loading`, `_updateAvailable`, `lastUpdated`, `fetchedSize`, `_rescored`, `_rescoredByNorm`, `originalFilename`) — plain properties.
  Set directly.
  Anything that displays them updates as a side effect of the surrounding flow (e.g. `applyWordlistText` ends with the render effect dispatching panel updates because it batched a `repaintAfterCacheChange`).

**The five effects** (all wired in `setupRenderEffect`, plus the sync-status effect in `main.js`):

- **Render effect** reads `cacheVersion$`.
  First run does the initial paint at the restored scope.
  Subsequent bumps refresh derived state in place: `refreshSourceCounts` drops the histogram layout and re-reads the shipped counts, **`resyncWorkerConfig` re-syncs the worker** (every `cacheVersion$` bump is a config change, so the owned corpus can't go stale-but-fresh), the selector and discovery banner repaint, `refreshDerivedDisplays` updates the scoring legend and stats bar, then the scroller re-runs via `refreshMergedScroller`.
- **Pipeline effect** reads `pipelineVersion$`, re-runs the pipeline, and refreshes the scroller (whose `onFilterChange` repaints the stats bar).
  It deliberately omits `refreshSourceCounts` *and* the re-sync: a tool-stack/search change leaves the sources untouched, so re-syncing the worker's corpus would be pure waste.
  That separation is the whole reason the two signals exist; folding them into one would re-sync the corpus on every keystroke.
- **Cosmetic effect** reads `sources$` and every wordlist's `name$`/`icon$`/`url$`/`publisherId$`.
  Any cosmetic change re-renders the selector and the visible scroller rows, whose Sources column draws each list's icon.
  No cache or corpus touched — rendered rows resolve their source by `sourceId` and read the name live.
- **Config-summary effect** reads `configSummary$`.
  The worker's per-config summaries arrive *after* the `cacheVersion$` bump that re-synced (the cache branch already painted with the previous shipped values), so this repaints the count displays, scoring legend, and stats bar once the fresh values land.
- **Error-marks effect** reads `pipelineVersion$` and `errorMarks$` and repaints the tool rows' ⚠ marks, which show only runtime errors (parse errors are the pattern assist's, § *Pattern assist*).
  `errorMarks$` carries the worker setting or clearing a row's error; `pipelineVersion$` carries an edit, which drops the edited row's stale error at once.
  Reacting to the inputs rather than to a run resolving is what keeps a mark from lagging a superseded run — a keystroke supersedes the in-flight run, and a superseded run never settles, so a settle-gated mark would strand a stale ⚠.
  Freshly built rows (panel mount, tool add/remove/reorder) self-init their marks at build time; the effect covers the state changes that *don't* rebuild the DOM.

**The edit path repaints directly, not through `cacheVersion$`.**
`applyEditsChange` doesn't bump `cacheVersion$`: a per-entry My Edits change drives the worker `editEntry` command (an O(affected-norms) splice, not a config rebuild), and the ack's refreshed summaries repaint via `configSummary$`.
Routing the edit through the render effect would `resyncWorkerConfig` — a full off-thread corpus rebuild from IDB — for a change the command already applied surgically.
So the edit path invalidates My Edits' own caches and refreshes the derived displays directly, and lets the command + ack carry the corpus and the summaries.

### Several tabs at once

Every tab holds the settings in memory and `persistMeta()` writes all of them, so a tab with old ones would undo another tab's changes.
`app/tab-sync.js` adopts what other tabs save, on the browser's `storage` event, and again when a tab is shown, since a sleeping tab can miss events.
It updates each wordlist object in place, because the open panel and dialogs hold it, and it never saves: two tabs answering each other's saves would loop.
A tab reloads when another one has reset or migrated the data.
Manage wordlists keeps its unsaved changes and applies them to the adopted lists on Save.

My Edits' entries take a different path, since the worker saves them: [`worker-protocol.md`](worker-protocol.md) § *The My Edits store*.

### Mutation helpers

Every state mutation goes through a helper that bundles the right invalidation, persistence, and (where needed) `cacheVersion$` bump.
Call sites read like statements of intent:

```js
setWordlistName(wl, newName);
setWordlistEnabled(wl, !wl.enabled);
setWordlistRescoreRules(wl, rules);
reorderSources(fromIdx, toIdx);
```

Helper bodies come in two shapes:

- **Cosmetic** (name, icon, url, publisher) — set the signal, persist.
  The cosmetic effect re-renders.
- **Config-affecting** (enabled, rescore rules, source order) — set the field, persist, call `repaintAfterCacheChange()` which bumps `cacheVersion$`.
  The render effect's cache branch re-warms the derived caches, re-syncs the worker config, and repaints.

The alternative — sprinkling `invalidateX()` and `repaintY()` calls at every mutation site — concentrates the discipline of "what does changing X require?" at every caller.
The helper-plus-effects shape concentrates that discipline in one place per field, and "forget to repaint" stops being a category of bug because the effect handles dispatch as long as the right signal got bumped.

`batchUpdate(fn)` coalesces a multi-field save (Manage wordlists' Save can change every list's fields, rules and order at once, and `applyWordlistText` batches its prelude similarly) into one effect run per subscriber.
Signal writes inside a batch queue their subscribers in `_batchedEffects`; any `repaintAfterCacheChange` calls inside set a deferred bump flag, and `persistMeta()` calls set a deferred persist flag.
At the end of the batch persistence runs once, the cache bump fires once, and the queued effects each run once.

## Open questions

### Routes for Settings?

Grawlix has no path routes (§ *URL state*); state lives in the query string.
**Help** is the one routed dialog — deep-linkable at the `#/help` hash, per-answer at `#/help/<slug>` (§ *Help*) — chosen because a help page is something people share and bookmark.
Settings and the transient confirms/alerts/downloads stay unrouted; whether Settings should also route is the open question here.

Arguments in favor of routes for setup: setup screens are *places* users spend real time, URL-addressable means deep-linkable and reload-safe, narrow viewports turn modals into full-screen routes anyway.
Currently sticking with dialogs because they match the existing codebase idiom.
Worth revisiting if the dialog-as-workspace feel becomes a friction point — particularly at narrow viewport widths, where a full-screen modal is essentially a route in disguise.
Notes for that revisit: bookmark/share-setup-state is unlikely (so deep-linking isn't a strong driver, just reload-safety); the back button does default browser behavior; the header stays a fixture with no dynamic content (no breadcrumbs).
*"Routes for everything" — including confirms — was considered and dropped as too heavy-handed.*

## Non-features

Things explicitly *not* built, so the design doesn't drift back to them:

- **No persistence of in-progress mining state** beyond what the URL encodes.
  No "save my exploration" feature, no session restore.
- **No scratchpad / working set.**
  My Edits is the only persistence concept.
- **No batch of independent searches.**
  Serial single queries are fine.
  Umiaq's `;` tuple search is one query whose patterns bind together ([`umiaq.md`](umiaq.md) § *Systems and tuples*), not a batch.
- **No *negated* transforms or groups.**
  The `not` flag is filters-only ([`pipeline.md`](pipeline.md) § *Inverting a filter*); reversing a transform's *direction* is a separate shipped feature ([`pipeline.md`](pipeline.md) § *Inverting a transform's direction*).
  A transform's negation is coherent — "keep the inputs it produced nothing for", so `¬ Space out` is *entries that can't be spaced out* — but it flips the row's kind mid-pipeline and stops the chain growing, which the atom model would have to absorb for a payoff nobody has asked for.
  A group's is "in no surviving cluster" (words with no anagram), which reads well but needs a new engine path to diff the buckets against their input and then un-groups the result.
  A record's lanes are positional parts of one solution, so Umiaq has no verdict to negate at all — that one is likely permanent.
  Revisit the first two only if a real workflow surfaces; the `row.inverted()` gate already keeps a stray flag inert, so neither can arrive by accident.
- **No quick-fix links on tool rows.**
  A `def.quickFix(params)` hook once offered a one-click repair for params that are *valid* but quietly under-report — the counterpart to the `⚠` channel, which covers params a tool can't run.
  Umiaq was the only taker: *Allow empty variables* appended `|V|>=0` where its non-empty floor was hiding matches, and [`umiaq.md`](umiaq.md#every-variable--and-a-c)'s `|*|>=0` says the same in one clause.
  The trigger fired on nearly every query, since a bare `AB;BA` declares no floors, so the link read as chrome.
  A hazard that pervasive belongs in the syntax and the docs.
- **No recent-searches strip.**
  Search history is not preserved or surfaced.
- **No two-stack comparison UI.**
  Editing in place on the existing input (e.g., toggle Anagram between LINDSEY and LINDSEYS) handles it via live re-execution.
