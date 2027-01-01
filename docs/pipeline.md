# Pipeline

The pipeline turns the tool stack into the rows the entries table shows.
The user builds a stack of tools from the index ([`design.md`](design.md) § *Tool index & stack*); the worker runs it over the selected corpus, streaming chain rows (one entry and the atoms each transform appended to it) or group rows (entries a group tool clustered under one key) back to main as they're found.
This doc covers how a run executes, how it yields and is superseded, how results stream, how rows sort, and how matches are highlighted.
The message contract between main and the worker is [`worker-protocol.md`](worker-protocol.md); the tool catalog is [`tools.md`](tools.md).

## Pipeline execution

`executePipeline(mergedWordlist, stack, signal)` works in one shape end-to-end: a list of **groups**, each `{ key?, chains: Chain[] }`.
The seed is a single group with `key === undefined` holding one chain per merged entry (a cached array — [`design.md`](design.md) § *Caches*); a group tool partitions that single group's chains across K keys.
Flat pipelines are the degenerate case — the whole run is one giant group that gets unwrapped at exit.
The executor walks the stack rows in order, running each non-group tool over every group's chains; the only branch is at exit, where a never-grouped run returns its single group's `chains` as the `rows` array and a grouped run returns the group list itself.
This is what keeps the same `runToolStage`, `unify`, and chain-bookkeeping code paths working for both modes — there is no separate "flat" executor.

The corpus it receives is the full merged (or scoped) view: the score range is a **post-pipeline filter** applied to the chain rows the pipeline emits, not a pre-pipeline trim.
The pipeline runs against every entry, then `applyViewFilterToRows` drops any chain whose journey touched an out-of-range atom; for grouped pipelines the drop is per chain inside each group, and a group stays while the survivors are still two different words, by the bucketizer's rule (§ group-row model) — and, when a grouped filter is active, while at least one of those survivors is one of its matches.
That second clause closes a gap the group-as-row model opens: a cluster survives if *any* member matches (§ group-row model), but the score range then trims members, so without the gate a cluster could outlive the very match that justified it — a `zzz` search leaving a cluster whose only `zzz` sat below the bracket, displayed as its *other* members with nothing highlighted.
The gate (a per-member `matched` flag the grouped filter sets, read here) drops it instead.
Crucially it runs *here*, after the histogram is bucketed over the unfiltered output, so that below-bracket `zzz` still shows as a faded, clickable bar — widen the range and the cluster returns; the alternative (deciding survival up in the executor) would erase it from the histogram too.
Two things drive the choice.
First, the stats bar's histogram is *honest* about what dragging the range narrower will trim — it sources from the unfiltered pipeline output and fades the cut bars in place, instead of showing only what's already past the bracket.
Second, an "all atoms in range" rule reads as "this row is fully valid under the current range," conservative and predictable; a "bottom-line only" rule would surface rows that relied on out-of-range source words.
The cost is that heavy tools (anagram on a 500K wordlist) lose the ability to use the range as a pre-trim for performance — accepted, since tightening the range to manage tool perf was an indirect path users probably weren't reaching for.
Since the worker owns the result and windows it (§ *Cooperative runtime*), the filter is applied **worker-side**, and a range change **reprojects** — the worker re-derives the filtered view over the retained (unfiltered) join and re-windows, never re-running the join (§ Streaming results) — with the histogram still bucketed over the unfiltered scores, so out-of-range bars stay clickable.

A tool's `run(entry, prepared, wordlist)` is a **per-row pure function** — it sees one entry's text and returns a per-row decision; the system owns the outer loop, cooperative yielding, abort, atom construction, and chain bookkeeping.
Filter and transform tools carry a `run`; a group tool carries a `group` instead and is dispatched separately by `executePipeline`.

- **Filter** (`kind: 'filter'`) keeps or drops the row.
  `run` returns `null`/`false` (drop), `true` (keep), or a `Range[]` (keep, highlighting the match); a highlighting filter's kept rows gain a same-word atom carrying those ranges.
  A filter that declares `marksMany` returns a list of `{ ranges, needs? }` instead, and shows the entry once for each (§ *Repeated rows*).
- **Transform** (`kind: 'transform'`) emits 0+ new entries; each output branches the row into a new chain row with an atom appended.
  `run` returns `TransformOutput[]` of `{ entry, coined?, inputHighlights?, outputHighlights? }`, where `entry` is a string (looked up in the merged wordlist's `norms` index) or `[string, score]` for a tool-synthesized entry not in any wordlist, and `coined` marks a synthesized entry whose score is carried but not shown.

An optional `async prepare(params, ctx, input)` runs **once per stage**, after every upstream stage has finished, or before the producer's scan for a stage in a streaming pipeline (§ *Streaming results*); its return value is handed to `run` in place of the params.
It's where a tool compiles a regex or pre-sorts letters once instead of per row — Search compiles its match pattern, Anagram pre-sorts its target letters — or builds an index for a heavier tool.
Tools without a `prepare` get the normalized params object.

`ctx` is the tool's view of the run.
`ctx.wordlist` is the merged-wordlist cache (`{ entries, sourceCounts, norms }`; `norms`, a `Set<norm>`, is the membership index that ships today, with sorted-letter and length indexes to land as tools demand them).
`ctx.grouped` tells a `prepare` whether the row is in all-mode, so a function-`kind` tool can branch on it (Caesar's `prepare` returns a rotate-every-entry transform when all-mode carries a shift).
`ctx.forEach` / `ctx.due` / `ctx.yield` / `ctx.throwIfAborted` are the cooperative-yield surface (§ *Cooperative runtime*).

**Passes and the progress ring.**
A *pass* is one `ctx.forEach` sweep over a sized collection, named by a descriptor `{ key, weight, artifact?, built? }`, that fills a slice of the determinate progress ring (see [`worker-protocol.md`](worker-protocol.md) § `progress`).
A run fills one ring, not one per pass: before the first stage runs, `plannedPasses` collects every pass the run will make, and each `ctx.forEach(items, fn, pass)` maps its own 0..1 into that pass's share of the total weight.
A tool declares the passes its `prepare` makes in `passes` (on the definition, or on `group` for the grouped `prepare`), as an array or a function of the params, like `assets`.
The shipped passes are the spacing table's build (`SPACING_PASS`, [`segmenter.md`](segmenter.md) § *The spacing table*), shared by every tool that builds it; Phone search's sound index; Stress shift's index, built in two passes (reading every entry, then aligning letters in the buckets that could shift); Spoonerisms' index, also in two passes (reading every entry, then trading within the buckets that share sounds); and the executor's own `bucketize`, two passes every group row adds: one computing each entry's keys, one deciding which buckets become groups.
A group tool sets their weights in `group.weights` (`{ keys, groups }`, 2 each by default), since that cost depends on the tool's `key` and `keepGroup`.
The plan skips a row a resumed prefix covers and a pass whose artifact is already in `ctx.cache` (`built`, defaulting to "`artifact`, or else `key`, is cached"; the spacing table's checks `complete`, since a superseded run leaves a partial table), so a warm run's ring fills only the slices still to sweep.
Weights aim at every slice filling at the same speed: each is roughly the pass's seconds in Chrome on a 750K-entry merge, so spacing is 35, Twins' letter model 2 and rhyme index 18, Stress shift's index 14 for reading and 2 for aligning, Phone search's index 12, Spoonerisms' index 20 for reading and 7 for pairing, and Rhymes' bucketing 4 + 3.
A `ctx.forEach` with no pass yields but reports nothing.
`ctx.cache` (`get(toolKey)` / `take(toolKey)` / `put(toolKey, value, bytes, { patch, elapsed })`) is the seam onto the worker's prepare-artifact cache: a `prepare` retains whatever it computes from the corpus alone, so a run with different params reuses it (see [`worker-protocol.md`](worker-protocol.md) § `artifactCache`).
Outside the worker it is a no-op, so a tool calls it unconditionally.
`prepare` is `async`, and carries those helpers, because indexing the wordlist is real O(N) work that has to be chunked and yielded or it freezes the tab.
`run` stays narrow by contrast — synchronous, per-row, no `ctx` — so the executor keeps sole ownership of the loop, its yielding, and abort; a tool's `run` can't stall or re-drive the run.
A filter may also declare `lead(prepared)`, naming one norm whose rows the executor runs before the rest, so they stream first: Twins leads with the typed entry, which appears at once while the slow scan of everything else continues.
A lead counts only on the stack's first stage: anywhere else the order it set would depend on which stage streams (§ *Streaming results*) and leak into the prefix tiles that other stacks reuse, so a Twins below another tool scans in plain order.
The scan order changes nothing else, since every sort ends in a total tiebreak.
One tool keeps state across calls: Twins memoizes each kept row's score in a module-level slot per query and merged corpus, because its column and highlights re-prepare through `replay` and the result caches re-sort rows by the column without calling `run`, and rescoring a row costs an alignment.

The stage's working set arrives as the **third `prepare` argument**, `input` — a lazy, read-only view of the previous stage's output as entry strings, resolved on access so a tool that ignores it pays nothing and the executor's chain rows never leak into the tool surface.
It lets a `prepare` index the surviving working set, not only the wordlist.
It's a separate argument rather than a `ctx` field on purpose: a `prepare` that reads the input declares it in its signature, and `streamPlan` reads that arity (≥ 3) to keep an input-dependent `prepare` from preparing before its input exists (§ *Streaming results*), where its value would diverge from a buffered run.
Such a stage starts a flat or transform pipeline instead of joining one, and stops a tuple producer's stream.
Caesar's `prepare` reads only `ctx.grouped` (a stable row property), so it streams after a tuple producer; a future input-reading `prepare` would not.

Param strings are normalized at the executor boundary (`normalizeParams`), so tools see canonical input on both sides without per-call ceremony; `isInert` and a column's `width` get the same normalized params.
A param flagged `norm` in the tool's schema holds only letters and goes through `toNorm`, so `Marisa Tomei` typed into Anagrams is compared as `marisatomei`, the form entries are matched in.
A param with no flag is lowercased and keeps its spaces and symbols, which mean something in a Search pattern or a phrase to rhyme.
A param flagged `raw` in the tool's schema passes through untouched: Regex's pattern, whose `\D` classes and group names lowercasing would corrupt; Umiaq's query, which is case-sensitive because its capitals are variables; Search's and Regex's replacements; and Rebus's symbol.

**Runtime input routing.**
`matchOn` on a tool definition selects what `runToolStage` feeds the tool's `run` (and, via `bucketize`, its `group.key`): the default gives `wlEntry.norm` (letter tools); `'display'` gives `displayOf(wlEntry)` (Initialisms, which needs word boundaries); `'both'` hands over the whole `wlEntry` so the tool can test norm and display itself (Search, Regex — see [`wordlists.md`](wordlists.md) § *Dual-arm search*).
The flag also sets the default coordinate space (`norm` or `display`) tagged onto any ranges the tool emits, so the renderer can project at paint time without each tool having to think about coordinates — and a `'both'` tool tags each range itself, since its hits straddle both spaces.

## The chain-row model

A **chain row** is `{ atoms: Atom[] }`; an **atom** is `{ wlEntry, highlights, glyph }`.
Each atom is one view of a word as it moves through the pipeline — the originator entry, a new word per transform, and a same-word repeat carrying each additional highlight — and the entries table stacks them vertically, sharing column widths, so a row reads top-to-bottom as one entry's journey (`RELEARNING → ELEARNING → LEARNING → EARNING`).
One shape covers a one-atom result, a two-atom pair, and any longer chain — there's no separate row type per output shape.
(Worker-internally, an *undecorated* row — the pipeline's common case, a plain merged entry no tool has highlighted or transformed — is the bare `wlEntry` itself, not a `{ atoms: [oneAtom] }` wrapper; the executor promotes it to a chain only when a tool decorates it.
That keeps a filter-only run from materializing a chain object + atoms array + atom per corpus entry — see [`design.md`](design.md) § *Caches*.
The shipped/encoded row is always `{ atoms }`, so this is invisible past the worker boundary.)
`highlights` is the atom's flat list of `{ kind, start, end }` ranges — or `null` when the atom is not a highlight slot (see § Highlights pipeline).

A regular atom's `wlEntry` references the merged wordlist (same identity as the source entry, so EntryPanel edits route correctly).
A **synthetic** atom — built from a tool's `[string]` output for an entry in no wordlist — has `wlEntry.wordlist === null` and a `score` that reads live off the input entry, or a fixed one when the tool supplies `[string, score]` (Optional letters computes the min across the pair it marks); `EntryPanel` suppresses open on it, since editing a synthetic's score wouldn't write back anywhere.

**A synthetic's score comes from the real entries that justify it.**
One parent gives that parent's score, live (Space out, Rebus); two give the lower (Optional letters) — the weakest-link rule downloads apply to a whole chain.
Those three *re-render* a scored entry — respaced, a symbol standing in, a letter circled — so the score is still about the thing on screen and its badge shows.
A **coined** synthetic is a different string the source's score says nothing about: Search/Regex replace with **Allow unlisted** emits `coined: true` on every off-list output, the executor stamps it on the synthetic `wlEntry`, and the entries table draws a faint em dash in place of that atom's score badge (`buildScoreCellHTML`) — a dash rather than a blank, because Score is the one column a real entry never leaves empty, so a blank there reads as a rendering glitch.
Without **Allow unlisted**, a replace output survives only when its norm is a *different* real entry (`s` → empty turns `CATS` into `CAT`, kept because `CAT` is listed).
A coined atom is *judged* as the atom directly above it and *written* at the trash score.
Judged: the `wlEntry` still carries its parent's score, live, so the score range passes it exactly when it passes the parent, whose badge is showing, and it never moves the chain's min or max — nothing invisible acts on its own.
It can't carry the trash score instead, because the score range judges every atom and the default range is trash + 1 (`defaultScoreRange`): ticking Allow unlisted would then show a new user nothing.
Written: the wordlist download is the one place a coined atom is forced to be a number, and `buildWordlistText` writes `getTrashScore()` there — default 0, the mark most wordlists use for an unvetted or junk entry — instead of the chain minimum a real tail gets.
So a list downloaded under a `1+` range can hold `;0` lines: the range kept those rows for the entries they came from.
There is no same-letters exception: an output is either a real entry with its own score or coined and unscored, so `\s` → `-` is coined like any other rewrite.
The histogram and stats bin each chain's *last* entry and keep coined ones in — drop them and Entries undercounts the rows while the score bracket trims rows no bar shows.
`coined` is a tool declaration rather than something derived from the norm, because Rebus changes the norm too and keeps its badge.

**A row can hide the side it came from.**
`input`/`output` are tri-valued — `'highlight'`, `'plain'`, `'hidden'` — rather than the pair of booleans they started as, because the interesting states are per-side and mutually exclusive: "hidden but highlighted" is meaningless, and expressing it as two booleans made it *representable*, so both the emit path and `currentAtomCount` had to defend against it separately and agree.
One field per side makes it unrepresentable instead.
`'hidden'` on the input drops the originator entirely, so the row is the tool's output alone — Optional letters uses it, because its output is the same word wearing a mark and showing the unmarked source beside it says nothing.
(Note the deliberate name collision with a `run` result's `inputHighlights`/`outputHighlights` *range arrays*: those are per-result data, these are static per-tool declarations.
Renaming the declarations is what separated the two.)
`'hidden'` on the output is legal and unused: it would mean "run the transform but show only the input", i.e. keep the entries it produced something for.

**A side can depend on the row's params.**
A declaration is either one of the three strings or a `params => side` function, resolved by the stack row (`inputSide()`/`outputSide()`), which is what every reader goes through.
Search and Regex declare their replace `output` this way: `'highlight'` when the replacement can color something, `'plain'` when it never can — a deletion (empty replacement), or literal text beside capture groups, where the echoes claim the coloring.
The reason is the fold rule below: a slot that is always empty is still a slot, so a chained tool's mark on the same word can't fold into it, and two chained deletions would show every intermediate word twice (`CARTS` / `→ CART` / `CART` / `→ CAT`).
Declared plain, the output atom takes the next tool's mark and the row reads `CARTS` / `→ CART` / `→ CAT`.
`replacementMarksOutput` answers from the same per-token test `runReplace` colors with, so the declaration can't promise a slot the run never fills or drop marks it does produce.

**Atom count is static.**
Every row in a given pipeline has the same atom count, derivable from the catalog records and the stack rows' params alone — `currentAtomCount(stack)` simulates the executor's emit-then-unify over the active tools (not inert) without inspecting any row.
The originator is one atom; each transform appends a new-word output atom; each highlighting tool (a search, or a transform marking its input via `input: 'highlight'`) appends a same-word atom that `unify` folds into the tail unless the tail is itself a highlight slot — so the originator and the first search collapse to one atom, while three searches on one word leave three.
`atomCount` is the resulting count; the renderer and the virtual scroller read it, so the scroller knows every row's height (`atomCount` × row height) without measuring.
An empty Search row is *inert* — it reports `isInert(params)` and `executePipeline` skips it, so an empty search bar adds no atom.

**Transforms emit per directed pair.**
A transform writes the dumb thing — one row per `(input, output)` it produces.
Semordnilap emits a row whenever the reverse is also an entry, in *both* directions; the unification pass cleans that up afterward (§ Symmetric unification).
The relation `glyph` (`→`, `↔`) is a static field on the tool, not a character the tool body picks.
A transform that shows its input but declares no glyph gets `→`: a glyph-less output that equals its input would fold into it (`collapseRepeatAtoms`), leaving the row an atom short of `currentAtomCount`.

### Repeated rows

A filter can find several things to highlight in one entry, too tangled to read in one row.
Declaring `marksMany: true` (with `input: 'highlight'`) gives each its own row: `run` returns a list of `{ ranges, needs? }`, one per row, or `false` to drop the entry.
Each is a **marking**, and `row.marking` numbers an entry's rows from 0.
Spoonerisms' DIY uses it, with a row for each pair of words that can swap.

- **Two such filters multiply.**
  Three markings and then two make six rows, the last filter varying fastest.
  `materializeFlatRow` takes the number apart in that order to repaint a row, so it must match how `runToolStage` builds it, or rows wear each other's highlights.
- **A later stage can't split an entry's rows.**
  A filter reads only the entry, so it keeps all of them or none.
  Marking 0 therefore stands for the entry wherever repeats mean nothing: a group, a tuple tool's pool, a transform that hides its input, and every export (`distinctEntryRows`).
- **Inverted, the filter shows each entry once**, with nothing to highlight.
- **An entry's rows are always neighbors, in order.**
  Every sort axis reads the entry, and the marking is the last tiebreak.
- **The score range also judges the words a row needs.**
  A marking can lean on words the row doesn't show: DIY's ACE PRIDE FLAG needs FLIED and PRAG.
  The tool names them in `needs`, a list of lists of norms, without looking at any score, and `needsPredicate` hides the row unless each list has a word in range.
  A list holds words that would serve equally well, such as the homophones RIGHT and WRITE.
  A filter without markings can name words too, through `needs(input, prepared)`, asked once for each row it keeps: Initialisms' all-mode names the initialism.
  Only the flat tier checks them: under a transform or a group the range judges what's on screen.
- **A tool can spell out what a marking makes.**
  Its `phrases(wlEntry, item, lookup)` gets one item from its own `run` and returns `{ phrases: [{ text, ranges }], total }`, listing only the best few.
  `lookup` turns a list of norms into the merged rows in the score range, best first, so the tool still never judges a score.
  The worker calls it for each flat row it ships, and the table shows it under the selected one ([`design.md`](design.md) § *Entries table*).
- **Any of an entry's rows can be hidden, the first included.**
  Counting and exporting the entries in view therefore go by neighboring rows (`countRepeats`, `before`), never by marking 0.
- **The flat tier stores one number per row**, the corpus index with the marking above its low 32 bits ([`engine/flat-row.js`](../site/src/engine/flat-row.js)), so a row costs 8 bytes in the sorted view.

The stats bar counts rows, as **Results**, whenever the stack has such a filter.
How repeated rows select and edit is in [`design.md`](design.md) § *Keyboard navigation & multi-select*.

## The group-row model

A **group row** clusters the merged wordlist rather than transforming it entry by entry, then runs the rest of the pipeline as a *per-group* sub-pipeline.
Groupable tools today: Anagrams (letter multiset), Letter bank (distinct-letter set — POST, STOP, SPOT, TOPS cluster under `opst`), Same consonants (consonant skeleton), Same vowels (vowel skeleton), Caesar shift (shift-invariant key — STEEDS and TUFFET cluster), Cryptogram (letter-pattern key — LEVEL and ROTOR cluster), Dead center (the centered core), Rhymes (the rhyming part), Assonance and Consonance (the vowel or consonant sounds in order), Stress shift (a clique of readings alike but for stress), and Spoonerisms (a pair whose sounds trade).

**All-mode is a flag on the stack row, not a separate tool.**
A flat tool declares groupability by adding a `group: { key, columns }` sub-object — `key(entry)` returns the equivalence's canonical string — or an array of them, when one entry reads several ways (Rhymes' pronunciations, Dead center's cores) — and `columns` declares the per-group attributes that surface in the row.
A `✱` toggle anchored to the right of the row's input flips `row.grouped` in place.
A tool that wants the `✱` without grouping declares `allMode: true` instead, and keeps its own kind: Initialisms' `✱` is a filter for phrases whose initials are an entry, which its `prepare` and `passes` tell apart by `ctx.grouped` and a second argument.
`✱` means *run over all inputs* — usually, but not always, *group*.
For a static-`kind` tool with a `group`, `row.kind()` promotes the grouped row to `'group'` and its `params` are ignored (its input is the whole upstream row set); a tool with a function `kind` decides instead, reading `row.grouped` — Caesar's `✱` is a `'group'` with no shift but a rotate-every-entry `'transform'` with one, so its Shift param stays live in all-mode to switch between them (and its `prepare` branches on `ctx.grouped`).
The one-at-a-time rule still keys off the `✱` flag, not the resolved kind, so a Caesar transform-in-all-mode counts against it like any group.
URL representation: `?letter_bank=SPOT` is the flat tool; `?letter_bank&all` is the grouped row.
`all` is a reserved positional keyword — the decoder treats it as a flag on the preceding row when that row's tool has a `✱` (`hasAllToggle`).

**The toggle shows the row's state.**
It gates on the one-at-a-time rule and explains a refusal with a tooltip (*Only one ✱ tool at a time*).
When the row is in all-mode the `✱` toggle turns accent-colored, and the input clears, takes a `var(--surface)` disabled-style background, shows an accent-colored `all` placeholder, and `pointer-events` go to none — the field still reads as a text box but is clearly inert until toggled off.
The user's typed value is preserved in `row.params` across the toggle and restored on exit.

`bucketize(chains, def, ctx)` takes the inbound chain list and returns the K groups.
Not a partition: a multi-key tool files one chain under each of its keys.
A group is `{ key, chains, anchor? }`: `key` is the equivalence key (`def.group.key(entry)` against the chain's *tail* entry — what the upstream pipeline transformed it into), `chains` carries the bucket's members **with their atoms intact**, and `anchor` (optional) is the wlEntry the cluster pivots around when the tool declares one.
This is what lets a flat transform upstream of the group survive: Head off → Same vowels clusters the shortened forms but each chain still reads `AAMILNE → AMILNE`, the upstream Head off atom carried forward so the chain matches the height `currentAtomCount` reserves for it.
Clusters of fewer than two members are dropped by the bucketizer, not the executor — a downstream tool may legitimately thin a cluster to one survivor, so the executor never imposes the rule.
For that floor, members count as different only when they are different *words*: a bucket whose members are all one word is no cluster and drops.
The spellings of one entry are one word (`going ape` / `goingape` / `GOINGAPE!`), and so are the inflections of one family (`exposure meter` / `exposure meters`, `took a hint` / `take a hint`), by the family key the Entry sort uses (§ *Sort axes per tier*).
Inflections often share a tool's key: without the rule, over a third of Letter bank's groups on the JK list, and a third of those in Same vowels, are one word.
`isOneWord` links members that share a norm, a respelled norm or a family, since a run-together spelling can miss its spaced form's family.
Spellings of one word share a family too (§ *Sort axes per tier*), so FIBER / FIBRE makes no group, and neither does CHECK / CHEQUE.
Only the keep/drop gate folds words together: a surviving cluster still shows every spelling and inflection as its own chain, and its `Count` counts them all.
Identity for the gate is the whole chain, not just the tail, because a transform upstream of the group can land two genuinely different words on the same tail (`wheat`/`cheat` → `heat`), which must stay separate members.
**Redundant groups drop last.**
Filing a chain under each of its keys buckets one cluster once per key its members happen to share — nine copies of `in the mix` / `in the sticks`, one for every way to say `in the` — so a group repeating another's member set, or sitting wholly inside a larger one, is dropped.
Only against a group that *renders* the same, though: an anchored tool shows its key, and Dead center's `Center: ABC` and `Center: B` over one pair of entries are two answers rather than one row twice.
Clusters that merely overlap both survive, which is what keeps a two-pronunciation word in each family it rhymes into.
A tool can be a highlighting filter in flat mode yet a group producer in all-mode (Dead center marks its center span when filtering, clusters longer words under their center entry when grouped).
The flat-mode `input: 'highlight'` setting is inert when the tool is the group producer — `chainProducesMultiAtom` and `currentAtomCount` ignore it for a group-kind row.
A group producer opts into per-member highlights separately, via `group.memberHighlights(member, key) → ranges`: bucketize stamps each member a highlight atom (the center span, derived purely from `member` and `key` — no re-match) and pre-collapses it to a single highlighted atom.
Pre-collapse, rather than appending a slot for the post-pass `unify`, is deliberate — a group's members are an equivalence set, and unify's cross-row mirror-fold would merge reverse members (`rat`/`tar` in one cluster), so the pure-group path must skip unify.
`group.memberReadings(member, key) → ranges[]` generalizes it to one member per reading: bucketize emits the chain once per returned highlight list, so Stress shift can show PROJECT twice in one cluster, stressed each way.
Those readings each count toward the two-member floor, whatever their word, so a single entry said two ways is a cluster; `keepGroup(members, prepared, key)` gets the key for checks like that one.
Packing refuses an entry listed twice, so a packed member always has a single reading and `materializeGroupRow` takes the first.
`currentAtomCount` counts the member-highlight slot only when `memberHighlights` or `memberReadings` is declared.

**Optional `group.anchor(key, wordlist)` hook + `group.anchorLabel`.**
Returns the wlEntry that anchors the cluster (or `null` to drop it); the label names what that anchor is for the user.
Dead center declares `anchor: (key, wordlist) => bestRowForNorm(wordlist, key)` and `anchorLabel: 'Center'`, so an `ABE ⇄ papa bears / alphabetize` cluster only survives when `ABE` itself is in the wordlist — the value is the bidirectional pair, not the one-way coincidence.
The anchor's score also gates the score-range filter (`applyViewFilterToRows` drops a group whose anchor falls outside the bracket, alongside its chain-atom check), so dragging the range narrower trims clusters whose anchor leaves the band even when the members wouldn't have been cut on their own.
Because the anchor is score-derived, every derive of a group result (terminal, cache hit, reproject) re-picks it (`reanchorGroups`): a score edit reprojects the retained join, and a stale anchor demoted out of the range would drop the group instead of handing the slot to the key's other spelling.
The histogram source (`bottomLineAtoms` of the unfiltered pipeline output) still reflects chain atoms only — the anchor score isn't bar-counted, so an anchor-driven cut isn't visualized by the histogram.

The anchor is **first-class on the row**: when `anchorLabel` is set, the group row renders a dedicated slot between Count and the chains, drawn as a real atom (mono entry text + colored score badge — the same `.atom-entry`/`.atom-score` spans chain atoms use).
Click anywhere on it and EntryPanel opens on the anchor's wlEntry, so editing it is exactly like editing any other atom and routes into My Edits.
The slot also drives **three derived sort axes** keyed off the anchor: `entry` (alphabetical by `anchor.norm`, label tracks `anchorLabel` — "Center" rather than "Entry"), plus added `length` (anchor letter count) and `score` (anchor score).
For unanchored group tools (Anagrams, Letter bank, Same consonants, Same vowels) nothing changes — the slot is omitted and the standard group axes apply.

**Group columns appear as row attributes and sort axes.**
Each entry in `group.columns` carries `{ label, value(g), sort?, firstSort?, tiebreaker?, tiebreakers? }`.
The label becomes a column header alongside Count; `value(g)` (called with the group object — `key` and `chains` available) renders once per row, aligned to the first atom-row of the row's chains.
Each column also registers a sort axis under its own label (`Letters`, etc.) unless `sort: false`.
`firstSort: 'desc'` starts that axis descending on the first click; without it the axis starts ascending.
When that column is the primary sort, its `tiebreakers` (an explicit `[{ project, dir }, ...]` matching the static axis shape) drives the cascade; if omitted, the fallback is count desc, min score desc, max score desc, then chain seeds alphabetical — equal-on-the-column groups surface bigger clusters first, then order by the quality of their worst member, then their best member.
The `tiebreaker: false` flag separately opts a column out of contributing to *other* axes' cascades.

**Each chained tool runs on every group's chain list, independently.**
Head off chained after Letter bank (grouped) runs Head off on each cluster's members — each surviving chain gains a new output atom, each non-surviving chain drops.
A **transform** branches a group's chains like any flat transform (`runToolStage`).
A **filter** behaves differently once grouped: the cluster *is* the row, so a filter is a predicate on the whole group — it survives intact when *any* member matches and drops only when none do (`runGroupFilterStage`), never trimming to just the matching members.
A partial cluster would misrepresent the equivalence it stands for: the value of a Letter-bank or Cryptogram cluster is the whole set sharing its key, so searching to *locate* a cluster reveals all of it, not only the search term.
A highlighting filter (Search, Regex) marks the matchers and hands every other member an empty highlight slot, so the cluster keeps the uniform atom height `currentAtomCount` reserves.
Groups whose chain list empties drop (the never-bucketized flat group is the one exception — an empty result is still a flat result, not a vanished one).
This is the one spot flat and grouped diverge — a filter trims per *chain* when flat (chain = row) but keeps-or-drops the whole *group* when grouped (group = row); `runToolStage` and `unify` otherwise run identically over each group's chain list, since the flat seed is itself a group of K chains.
(The score range, applied post-pipeline by `applyViewFilterToRows`, is the exception that still trims members per chain — it's a score-validity lens, not a locate filter, so an out-of-range member is genuinely excluded from the cluster; and if the range hides *every* member that matched the grouped filter, the cluster drops rather than lingering on an invisible match — see § Pipeline execution.)

**Group-only tools.**
A tool whose static `kind` is `'group'` (Stress shift) has no flat mode, so it shows no `✱` affordance (`hasAllToggle`) and takes no typed input; its params, if any, configure the grouping.
`makeToolRow` marks its rows `grouped` unconditionally, which keeps every one-at-a-time gate that reads `row.grouped` working unchanged: the index and tool bar grey it out while another `✱` row is active, adding it is refused, and the URL decoder drops it past the first group row.
Its URL carries no `all`, since the slug alone means grouped (`?stress_shift=homophones`).

**Grouping by params.**
A tool that declares `groupedWhen(params)` groups or not by its params, with no `✱`.
Spoonerisms does: Strict and Loose group pairs, while DIY is a filter.
The row's `grouped` reads the declaration live, so the gates above follow the slider; moving it to a grouping stop while another `✱` row is active is refused.

**At most one group tool per pipeline.**
A second has nothing well-defined to cluster — the first already replaced the entries with group rows — so the `✱` toggle on every other groupable row greys out once one is active, the toggle handler refuses to flip a second on, and the URL decoder ignores group tools past the first.

## Length filter

A second stats-bar filter beside the score box, sharing its `parseRanges` syntax (`7`, `5+`, `5-7`, or a comma list like `13, 15`) and its post-pipeline, worker-side, reproject-on-change plumbing — it rides the same `viewSpec`, so changing it re-derives the view over the retained join rather than re-running.
Length is `norm.length`, the grid-square count the entries table's Length column and the `length` sort axis already show (`the IRS` is 6), so the filter agrees with what's on screen.
Unlike the score range it rides the URL (`length=`), since a length means the same on anyone's wordlists.

**It judges the bottom line, where the score range judges every atom.**
This asymmetry is the design, not an oversight.
Score's "every atom in range" rule reads as *this row is fully valid under the current range*, and a chain that relied on an out-of-range source word genuinely isn't.
A `↔` row stands for both directions, and which entry is on the bottom is only alphabetical, so it passes when either end fits: Spoonerisms' `Bar Mitts ↔ marbits` shows under 8 and under 7.
Length can't work that way, because a large class of tools **change length** on purpose: Head off, Back off, Remove string, Kangaroos, Joeys, Hidden anagram, Dead center, Interrupting letter, Changed letter, Weave, Rebus, Optional letters.
Under an every-atom rule, `Head off "s"` with a length of 4 asks the 5-letter seed `swing` to also be 4 letters and returns nothing — the filter would read as broken on precisely the tools worth filtering.
Judging the last atom instead asks the question the user is actually asking: *does the thing this row produced fit my slot?*
Length-preserving tools (Anagrams, Caesar, Cryptogram, Space out) behave identically under either rule, so the divergence costs nothing where the rules agree.
Chain rows render one line per atom with its own length, so a Head-off row showing `swing 5` above `wing 4` under a length-4 filter is self-explaining rather than surprising.

**Cluster rows trim; tuple rows opt out.**
A `'set'` cluster (Anagrams, Rhymes, Same consonants in all-mode) is a set of **alternatives** — any member could go in the slot — so filtering its members by length is exactly what the filter means, and it trims per member and drops the cluster once its survivors are all one word, mirroring score.
It does *not* gate on the cluster's anchor the way score does: the anchor is the seed the cluster was found from, not a candidate answer, so gating it would drop every cluster whenever the seed's own length missed — the same trap the bottom-line rule avoids for chains.
A `'record'` tuple (Umiaq `AB;BA`, Weave, Double date) is the opposite case: its lanes are **simultaneous**, one solution needing all of them at once, so "is this row 7 letters" has no answer.
Every candidate rule answers a different question, and trimming lanes would render a row below its arity — the one thing the tuple filter path refuses to do.
So the filter is **disabled** there rather than guessed at: the control greys out (`chainSortTier(stack) === 'tuple'`, read off the stack so it greys the moment the tool is added, not a run later) with a tooltip saying why.

Disabled means **inert everywhere**, enforced at a single chokepoint — `activeLengthRange()` returns `''` when the tier is tuple, so the worker never receives a range the greyed control is still displaying, and rows, counts and histogram are all untouched.
The value itself survives: it stays in the field and in the URL, so adding a Umiaq row and taking it back off restores the filter instead of destroying what the user typed.

**It narrows the histogram, where the score range doesn't.**
The score bracket is drawn *over* the bars, so bucketing score-filtered scores would erase the very bars the user drags the bracket across — hence the histogram's unfiltered-by-score source.
Length has no such overlay, so nothing is hidden by applying it, and the narrowed reading is the more useful one: *of the 7-letter entries, here is the score spread*, which is what you want when picking a cutoff for a specific slot.
The consequence is that the flat histogram isn't invariant across a view change, so a length change has to force the recompute that sort and score-range don't.

## Inverting a filter

**Invert is a flag on the stack row, like all-mode — not a tool, and not a param.**
`row.invert` negates a filter's verdict: `grep -v` for the pipeline.
The engine owns it end to end; no tool's `run` knows it exists.
In `runToolStage` the filter branch keeps the rows `run` rejected instead of the ones it accepted, and carries them through **bare** — a non-match has no ranges, so an inverted row opens no highlight slot however the tool declares `input`.
`currentAtomCount` and `chainProducesMultiAtom` agree via the same `row.inverted()` accessor, which is what keeps the static atom count matched to the emitted shape (a mismatch overlaps rows in the scroller with no error).

**Only filters invert**, and `row.inverted()` — not `row.invert` — is the gate every reader goes through.
(Reversing a transform's *direction* is a separate, shipped feature — the converse relation under a different flag; see § *Inverting a transform's direction*.)
A transform's *negation* — "keep the inputs it produced nothing for" — flips the row's kind, and a record's lanes are positional, so those two remain open ([`design.md`](design.md) § *Non-features* has the reasoning).
Because Search, Regex, and Caesar derive `kind` from their params, a row can *leave* filter kind under the flag — typing a replacement makes Search a transform.
`inverted()` folds the kind test in, so a stray flag from a hand-written `?search=a&replace=b&not` is inert everywhere rather than honored by one reader and ignored by another.
`decodeRows` normalizes it away after the whole query is parsed (not at the `not` key, which is read before the later `replace=` lands), and the UI clears it whenever a row leaves filter kind — so a `not` in a shared URL always describes what actually ran.

**Grouped filters negate the stage, not the member.**
`runGroupFilterStage`'s plain contract is *keep the cluster if **any** member matches*; inverted, it drops any cluster the tool touched — De Morgan on the stage.
Negating per-member instead reads `any(!match)`, which is true of nearly every cluster and would filter nothing while the row looked active.
**Anagrams** in all-mode followed by an inverted Search for `s*` leaves the anagram families with no member starting with `s`.
The all-mode row itself can't invert: its kind resolves to `'group'`, so its button is disabled, and inverting the filter chained after it is the cluster-level "not".
Every survivor is then a non-matcher, so the members carry `matched: true` to opt out of the score-range orphan gate (there is no match left for the range to hide).

Nothing else moves: an inverted filter is still `kind: 'filter'`, so `streamPlan` picks the same flat tier and the worker protocol is untouched.
`invert` rides the wire in `serializeStack`, which puts it in the prefix-cache key for free (`resultCacheKey` is `JSON.stringify(serialized)`) — omit it there and toggling would silently reuse a stale tile.

**The button is on the tool's card, and the row shows the state.**
**Invert results** sits on the card that opens from a row's name ([`design.md`](design.md) § *Tool index & stack*).
It's used rarely, so it's worth a click to reach in exchange for a label that says what it does; an icon at the row's right edge was both cryptic and easy to miss.
Every filter-*capable* tool's card has it, the permanent Search bar's included (`c?t` inverted there hides every three-letter c-t word), and it's disabled when params currently make the row a transform (`invertState` in `ui/tool-stack.js`).

An inverted row has to say so with the card closed, or its results look wrong: a row-level `.inverted` class draws a red slash over the tool's own icon and desaturates the glyph, and the row's accessible name gains "inverted".
(The slash is the icon's `::after` and the grayscale sits on an inner `.tool-row-icon-glyph` span, so the desaturating filter doesn't grey the slash — put both on one element and the red goes grey.)
`syncInvertState` updates both in place per keystroke rather than re-rendering, so the search bar keeps focus.

## Inverting a transform's direction

**A word-argument tool denotes a binary relation, and `reverse` runs its converse.**
Add-a-prefix and remove-a-prefix are the same relation read two ways, so they collapse to one tool with a `row.reverse` flag — the companion to filter-invert's `row.invert`, but flipping *direction* (a→b becomes b→a) rather than *sense* (keep→drop).
A tool opts in with `reversible: true`, and `row.reversed()` gates on it so a stray flag on a non-reversible tool stays inert, exactly as `inverted()` gates on kind.
The flag threads through the same readers `inverted()` does — `currentAtomCount`, `chainProducesMultiAtom`, the emit path, `flat-highlight.js` — plus `ctx.reversed`, which a tool's `prepare` branches on.
It rides `serializeStack` (so the worker runs the right direction and the prefix-cache key can't reuse a stale tile); the URL names the direction with the tool's reverse slug (below).

**Reversing swaps which side highlights.**
The converse of a front-cut that marks the removed span in its *input* is a front-grow that marks the added span in its *output*, so `inputHi()`/`outputHi()` on the row return the swapped `def` sides when reversed — the atom-count math reads those, never `def.input` directly, or it reserves a slot on the wrong atom and rows overlap.
A reversed transform is still a transform and a reversed filter still a filter, so `streamPlan` and the worker protocol are untouched.

**Invertible means an endo-relation on the wordlist — the engine doesn't enforce it.**
Each tool checks `norms` before it emits, so both ends of the relation are real entries; that is what makes the converse walkable.
Rebus and Search/Regex-with-Allow-unlisted synthesize outputs that needn't be in the list (`executor.js` falls back to a synthetic wlEntry on a `norms` miss), so they have no clean converse and aren't reversible.
A second bar: the input has to be a direction-independent *parameter* (the affix pattern), not one of the relation's operands — a subsequence tool like Kangaroos, whose input is the small word one direction and the big word the other, would silently change what it means on a flip, so it stays one-directional.

**Head off and Back off take a full Search pattern, which covers both letter counts and affixes.**
A count is just N `?`s, so "remove N letters" and "remove the string *can*" are one operation over a `buildSearchPattern` argument — `can`, `???`, `c??`, `*`, `[bpt]`, `@`.
Cut matches the pattern against the front (or back) segment, removes it, and keeps the remainder if it is an entry; a `*` makes cut multivalued (several prefix lengths match).
The reverse — growing the word — builds a reverse index over the corpus once in `prepare`, each word keyed by the entry it would grow *from*, so `run` is an O(1) lookup, with `*` the heavy path (every split, not one fixed length).
So counts and affixes, cut or grown, fit in **two** tools (Head off ⇄ Head on, Back off ⇄ Back on), which keeps the index short.
Back off keeps the plural→singular skip for a wildcard cut but not when any side of the pattern is literal, like `s` (the user asked for that character).
There is no default pattern — an empty Head off is inert, like Search.

**The ⇄ button is on the tool's card**, beside where a filter has Invert results; no tool has both, since every reversible tool is a transform.
It names the direction it would switch to (**Switch to Head on**), and the card stays up so a second click switches back.
A switched tool's card explains the direction it's in: `reverseDesc` and `reverseDetails` replace the text, and each example runs the other way, with the added letters marked (`switchedInfo`, [`engine/tool-examples.js`](../site/src/engine/tool-examples.js)).
The row's name swaps to the reversed pair (Head off ⇄ Head on, Back off ⇄ Back on, Remove string ⇄ Add string) while its icon (🍈, 🍑, ✂️) stays put — the icon marks the tool, the name its direction.
**URL: two tool names, not a flag.**
A reversed row encodes under its reverse slug — `?head_on=can`, `?back_on=s`, `?add=x` — so the link reads as the direction on screen, and decode maps that slug back to (tool, reverse); a forward row keeps the base slug (`?head_off=can`).
The retired pre-rename slugs live on as decode aliases — the count keys `behead`/`curtail`, plus `add_prefix`/`remove_prefix` → `head_off` and `add_suffix`/`remove_suffix` → `back_off`, each with its direction — so links shared before the rename still resolve; the count keys digit-migrate (`?behead=3` → `???`) while the affix values ride through literal (bare integers are literal patterns).

## Cooperative runtime — supersession and yielding

`runPipeline(stack, sort)` ([`ui/tool-stack.js`](../site/src/ui/tool-stack.js)) hands the stack to the worker client (`runOnWorker`, [`ui/pipeline-worker.js`](../site/src/ui/pipeline-worker.js)), which posts a `run` message, and drives the slow-run indicator around it.
Refresh sites (keystroke in a tool input or the search bar, view entry, adding a tool) call it fire-and-forget.
The promise resolves to the materialized result, to `{ aborted: true }` when a newer run superseded it, or to `{ errored: true, rows: [] }` on a tool error; a caller that sees `aborted` drops the result silently.

**Supersession.**
Each run carries a monotonic `runId`, and the worker records the latest one it has received (`latestRunId`).
A run whose `runId` is no longer the latest unwinds at its next yield point, so a fast typist's stale runs stop early and only the latest reaches the scroller.
A superseded run posts nothing; the client settles its promise `{ aborted: true }` when it dispatches the newer run.
The full rules are in [`worker-protocol.md`](worker-protocol.md) § *Cancellation / supersession*.

**One yield gate per run.**
`makeYielder` builds a cooperative-yield gate at the start of each run, shared by every O(N) pass it covers — the per-row loop, the `unify` pass, and a tool's `prepare` (through `ctx`).
`due()` is a cheap synchronous check; once it reports the run has held the thread past the yield interval, the caller `await`s `yield()`, which abort-throws if the run was superseded, so a stale run unwinds without per-call bail-out code.
The worker sets the interval to ~30ms and the yield to a `setTimeout(0)` macrotask (`configureExecutorYield`), the one yield that lets a queued `run` or `cancel` message land mid-run.
The interval is a cancellation-latency dial, not a responsiveness one: the worker has no UI to keep at 60fps.
The executor's own defaults (~6ms, `scheduler.yield()`) apply only where it runs outside the worker, in the unit tests; inside it `scheduler.yield()` starves the `message` task (see [`worker-protocol.md`](worker-protocol.md) § *Cancellation / supersession*).

`due()` can't afford to read `performance.now()` every iteration, so it samples the clock once per `stride` calls and retunes `stride` after each sample to keep the sampling interval near 1ms — a hot loop of cheap iterations samples rarely, an expensive one every iteration, with nothing for a caller to tune.
Time-based rather than iteration-count: a heavy predicate and a trivial one take wildly different time per row, and pinning yields to wall-clock keeps the yield rate sane across both — a fixed iteration count would yield every ~1ms on a cheap 500K filter, burning hundreds of ms of pure overhead.
`run` sees none of this — it's synchronous and per-row — but a `prepare` doing heavy work drives the same gate itself, via `ctx.forEach` or `ctx.due()`/`ctx.yield()`.

**Slow-run indicator.**
One global signal: the entries panel gains `.pipeline-running` when `runPipeline` starts and loses it once no run is in flight.
The visible effects — fading the result list (`#vs-host`) to 0.55 opacity, revealing a spinner over the panel, and reserving 96px of vertical room for it — each carry a 100ms CSS `animation-delay`, so a run that adds and removes the class inside that window cancels the animations before they start and nothing flashes on fast keystrokes.
The threshold is the *whole run total*, not per-step — a long pipeline of individually-fast tools that sum past 100ms still trips it.
One signal for the whole run rather than a per-tool spinner badge: the user cares that *results* are stale, not which row is slow.
The dim lands on `#vs-host` rather than the panel itself so the spinner overlay stays at full opacity while the rows behind it fade.

**Tool errors.**
An **execution error** — a thrown `def.prepare` / `def.run` / group key — is caught at the per-stage boundary in `executePipeline` and wrapped in a `ToolStageError` carrying the offending stack row.
The worker posts it as an `error` message naming that row's index; the client writes the message to main's copy of the row as `_error` and resolves the run `{ errored: true, rows: [] }`, so the caller clears the stale results rather than continuing to show them.
`ToolStack.refreshRowMarks()` shows `_error` on the row's `⚠` icon — always rendered, hidden by default, anchored at the input's right edge (the input is pinned to its grid column so a caret-less tool doesn't strand the icon off to the right).
Clicking the icon opens the message in `ErrorPopover` (positioned on click, dismissed on outside-click or Escape); it is also the icon's tooltip and accessible name, and is announced once when it appears.
`runOnWorker` clears every row's `_error` before it dispatches, so the icon clears on the next run.

A **parse error** — an invalid query the tool can't run, like a stray `.` in Umiaq or an unterminated group in Regex — never reaches the icon.
The tool reports `isInert` and doesn't run, and the box's pattern assist underlines the bad span and explains it in its panel ([`design.md`](design.md) § *Pattern assist*), so a second, differently worded message on the icon would only repeat it.
Umiaq, Regex and Phone search have parse errors, and all three boxes carry the assist.

**First-paint covers the corpus build, not the tool pipeline.**
The splash exists to cover the one thing main can't render around: the worker reading IndexedDB, parsing, rescoring, and merging the corpus.
It should *not* cover the URL's tool pipeline — those tools have the slow-run spinner, and holding the splash through them kept it up for the entire run of a slow boot-URL tool (Space out, a heavy regex).
So `renderMergedDetail` mounts the panel, *starts* the run, and fires `_signalFirstPaint()` immediately — before awaiting the result.
The splash-drop is gated on `Promise.all([firstPaint, workerReady])`, so moving firstPaint ahead of the await makes `workerReady` (corpus built) the real gate: the splash lifts the moment the corpus is ready and hands off to the slow-run spinner, which is already revealed underneath.
(`mountPanel` runs and `runPipeline` adds `.pipeline-running` while the splash is still up, so the spinner's reveal animation finishes behind it during the build — when the splash lifts the spinner is already there, no empty-with-no-spinner frame.
Gating on corpus-ready rather than a fixed timer is what guarantees this: a timer could fire before the corpus and its spinner exist.)
It drops onto an empty table with a spinner, not the unfiltered base list: a base-then-results swap would flash misleading content and force a base-tier sort reconcile that overwrites the link's sort. firstPaint stays **unconditional** — firing before the await means a slow or broken URL tool can only error inside the spinner-covered run, never strand the user on a forever-spinning splash.
The one cost is a brief empty-table-with-spinner window between corpus-ready and first results on every boot; the 0.3s splash fade overlaps it on fast boots, and it's the honest "working" state on slow ones.

**Test bridge.**
`__grawlixTest.pipelineIdle()` resolves when no run is in flight; `getVisibleEntries` awaits it before reading the DOM so test assertions after a keystroke don't race a not-yet-finished refresh.

**The pipeline runs in a web worker.**
Cooperative yielding alone would keep the main thread *responsive* between chunks without removing the compute: a per-keystroke search or filter over a merged corpus of hundreds of thousands of entries is genuine work, felt as latency between keystrokes even when nothing freezes.
Running it off-thread removes that latency.
The whole executor (`executePipeline` and every tool's `run`/`prepare`/`group`) lives behind the worker boundary, importing the DOM-free `engine/`; the main thread runs no pipeline code.

**The worker owns the corpus; main is a thin, asynchronous view.**
The worker is the *sole* owner of the wordlist data — it reads each source's text from IndexedDB, parses, rescores, and merges it, builds every scoped view, runs the pipeline, and computes the stats/histograms.
Main holds **no** merged or scoped corpus: only `state` (the small per-wordlist config — metadata, rescore rules, scoring tiers, enabled/order), the DOM, and the per-config summaries the worker ships.
It syncs the config the worker needs (`syncConfig`) and **requests the rows it needs to render**.
Because there is exactly one owner, there's no two-copy synchronization problem — the silent-divergence danger a "both sides keep a full copy" model carries simply doesn't exist; a mutation is a *command* to the one owner (`editEntry`/`applyFetched`), not a reconciliation between two authorities.
This avoids the three freezes a main-resident corpus causes: cold boot doesn't read/parse/merge every wordlist on main (the splash covers the worker doing it), a scope switch doesn't re-ship a corpus across the boundary (the worker rebuilds the scope from its resident sources synchronously), and a fetch/import doesn't freeze the tab rebuilding on main (the worker absorbs the change off-thread — splicing just the changed norms in place for a typical update, see [`worker-protocol.md`](worker-protocol.md) § *`applyFetched`*).
It also empties main's heap of the bulk data, relieving the stale-tab GC jank — a *main-thread* problem, since GC pauses freeze the UI — at the cost of roughly **1×** peak corpus memory living in the worker, where GC doesn't jank the UI.
(Total cross-thread footprint is about what a main-resident corpus costs; main's is what matters.)
Worker memory still counts on iOS, where the worker and page share one jetsam budget: that is why each entry's index into the corpus is stamped on the entry itself as `_i`, once per corpus rebuild, instead of kept in a side `Map`, which cost ~40 MB of pure overhead at ~750K rows.
The standing risk this design takes on is that rendering is **asynchronous** — the scroller can't read a local array, it fetches windows — so getting the prefetch-and-placeholder behavior smooth is the central engineering task, addressed by the windowing below.

The corpus never crosses the boundary as bulk data, and neither does a result — **every tier is windowed, in one uniform shape**: the worker owns the full sorted result and ships only a count plus an inline first window of rich rows, serving later windows on demand, so even a one-letter query matching the whole corpus returns ~60 rows and a number, not a million.
There is no special binary transport for any tier.
After a worker crash the client respawns it, the fresh worker rebuilds its corpus from IDB, and the client re-dispatches the in-flight run — there is no main-thread engine fallback, because main holds no corpus to run against.
The interface contract — data ownership, every message, the cancellation/supersession rules — lives in [`worker-protocol.md`](worker-protocol.md).

**All three result tiers are windowed off the worker.**
The scroller renders only its visible window of rows, fetched from the worker (`fetchRows`) into a bounded local cache seeded from an inline first window the result ships, with shimmer skeletons on the rare miss; export and the entry panel read the owned corpus the same way.
The grouped tier windows the same way, but at **two levels**, because a grouped result is a list of group rows and each group holds a list of chains — and either dimension can be the size that freezes main.
Decoding *every* group up front is what would freeze it: a letter-bank-`*` result over a 300K-entry corpus is ~53k groups (most of them small — only a handful exceed a few dozen chains), so capping the chains *per group* does nothing — the structured-clone and decode of the whole group-row list is the cost.
So the worker windows the group-ROW list (it ships the first window of group rows plus the total group count; main fetches more group rows on scroll, sizing the scroller from the count) *and*, within each group, the chains (each shipped group carries its first chains; the "+N more" popover fetches a group's later chains on demand).
The worker owns, sorts, and filters the grouped corpus and retains the full sorted+filtered list to serve those fetches — for the common single-key group **index-packed** (a member kept as a corpus index, rebuilt into a display object only for the fetched window, so the ~53k-group result is tens of bytes per member rather than the eager atom object graph; the "+N more" reveal then defers a group's member *retention*, not just its shipping), see § *Streaming results* — and ships the result-level stats/histogram/width-hints computed over all groups, since main never holds the full list.
Within-group chain order is the designed seed order (alphabetical-by-seed under Entry, seed-score-descending otherwise) on every render, filtered or not — the worker sorts groups and chains into final order before windowing.
The **transform tier windows like the flat tier** (a one-level chain list).
Transform results are usually small — they self-filter hard (anagram/head-off emit only on merged-corpus hits) — but windowing doesn't depend on that: a less-selective transform can't freeze main, and all three tiers stay uniform (the worker sorts every tier; main sorts none).

Because the worker owns the sort and the filter, a **sort-axis or score-range change is a view reprojection, not a re-run** — the worker re-derives the view over its retained join and re-windows, uniformly across all three tiers, rather than re-sorting a local array on main (main sorts none).
See § *Streaming results*, "Sort and score-range are view refinements".

**A re-fetch costs the diff, not the wordlist.**
The worker applies a corpus mutation **in place**, splicing only the affected norms: a My Edits edit, add, or delete (`editEntry`) re-merges its one or two norms, and a re-fetch or re-import (`applyFetched`) diffs the new text against the resident copy and splices the changed norms as one batch, so a publisher's periodic update leaves the current search, scroll, and on-screen rows undisturbed.
The diff, the 256-add/delete cap past which it rebuilds the merge wholesale, and the refresh-on-consent fork are specified in [`worker-protocol.md`](worker-protocol.md) § *`applyFetched`*; how updates are detected and reported is [`wordlists.md`](wordlists.md) § *Fetching & updates*.

## Streaming results

A streaming run paints its results into the table as the worker finds them, instead of blanking until the whole run finishes — a slow flat search over a 750K corpus and a long Umiaq run both accumulate visibly.
Whether a run streams is a property of the tool stack, not a per-run flag: each tool *kind* carries fixed input/output modes — a filter or transform is streamed on both sides, a group tool is buffered on both (a bucket isn't final until the whole input is seen), and the tuple producer ([`umiaq.md`](umiaq.md) § *How the tool runs*) is **buffered-in, streamed-out** (once the candidate pool is fixed, every tuple the join finds is final).

Filters and transforms stream as a **pipeline**, like a shell pipe: the first stage to run, the *producer*, scans its input, and each batch it emits at a yield runs through every later stage before it goes out.
Results paint while the scan runs, whichever stage is slow: Twins then Search streams as Twins alone does.
`streamPlan(stack, from)` names the producer and its `downstream` stages.
The producer is the first active stage at or after `from`, where a resumed run starts, since a stage in the cached prefix never runs; and it is no earlier than the last stage whose `prepare` reads its input, which has to see that input whole (§ *Pipeline execution*).
Every stage prepares before the producer's scan.
Each downstream stage keeps the rows it passed, and the executor adopts them as its output, so a stage runs once and the prefix tiles between stages match a buffered run's.
A group tool anywhere in the stack stops streaming, and the tuple search is a producer of its own (below).
So three tiers stream: a filter-only flat stack (the trailing search bar included), a tuple search (Umiaq, Weave, Double date), and any stack of filters and transforms with at least one transform.
A transform's catch is that the `unify` mirror-fold (§ Symmetric unification) is a whole-set barrier, so the worker folds **online** instead: as each mirror arrives it promotes the already-painted row's glyph to `↔` in place rather than appending a second row and collapsing later, so the painted count only ever grows.
The fold keeps the survivor `unify` keeps, the lexicographically smaller norm-join direction, whichever direction arrives first: usually the smaller one does, since the corpus emits in norm order, but a lead (§ *Pipeline execution*) can send the other first, and then the kept row is swapped and the view rebuilt.
So the stream is exact-final and completion **adopts** it (no re-derive, no end-of-stream word-order flip), byte-identical to a buffered run.
When a filter follows the tuple search, the tuple producer is still the producer; the filter runs per-batch inside its emit path (`streamPlan` returns it as a `downstream` stage), so each streamed batch is already the filtered set.
Because the tuple search is buffered-in, it scans the whole corpus before its first tuple — a visible gap of around a second — so the streaming state (empty table, live dots) is shown from **dispatch** rather than from that first batch; otherwise the prior result would sit on screen, dimmed but readable, looking current for the gap.
A streamed-out filter has no such gap (its first survivors stream within a yield), so only the tuple tier triggers the eager clear.

The producing stage emits batches at the executor's cooperative-yield boundaries (§ *Cooperative runtime*), and the worker posts each as a **versioned snapshot** (`partial`) ahead of the terminal `result`.
Every tier's snapshot has the **same shape** — a sorted window of rows plus cumulative stats/histogram summaries — so one streaming-render path on main serves them all.
The snapshot is **sorted throughout** — each is the active sort applied to the results-so-far, so the table reshuffles toward the final order as better matches arrive rather than painting arrival order.
This is what lets a mid-stream scroll always land on a coherently-ordered window (and is why the scroller drops a fetched window whose snapshot `version` the order has moved past — without it a mid-stream scroll could paint a torn, mixed-snapshot view).
Arrival order would be the simpler model; it loses because a window fetched mid-stream would reshuffle out from under the user on the next snapshot.

**The streamed window tracks the viewport, and rows reconcile in place.**
The window a snapshot carries isn't fixed to the top of the list — the scroller reports its visible range to the worker (a `viewport` message), so each snapshot ships the rows the user is actually looking at.
A reader scrolled deep into a long run watches *their* rows fill in, not just the head.
Between snapshots the scroller holds its scrolled-away windows (stale-while-revalidate) rather than blanking to skeletons each batch — the cache clears only on a fresh run.
And the scroller **reconciles** rather than rebuilds: a row whose rendered HTML is unchanged keeps its exact DOM node across snapshots.
That's load-bearing for interaction under a stream — a wholesale clear-and-rebuild swaps a row's node out between a click's mousedown and mouseup, so the click fires on the bare sizer (their common ancestor) and silently resolves to nothing; keeping the node lets the click land, and lets hover and text selection survive too.
Only genuinely-changed rows repaint, which also drops the flicker a per-batch rebuild produced.

Completion is **seamless**: the worker merges each batch into a running sorted result with a **total** comparator — the flat tier tiebreaks to the unique corpus index, the tuple and transform tiers to the unique joined atom-norm key (the transform additionally folding each mirror online to its canonical survivor) — so the incremental merge equals a from-scratch sort, and the terminal `result` **adopts** the exact order the stream painted with no end-of-stream reshuffle or recompute.
The rule behind this — the streamed snapshots are the result, and the terminal `result` only does bookkeeping — is stated in full, with its why, in [`worker-protocol.md`](worker-protocol.md) § *Streaming is authoritative*.
The streamed stats bar updates live — every tier consumes the cumulative stats the worker ships per snapshot, since main holds no resident scores to recompute from.

On the main side the settled result **is** the frozen final snapshot: there is one render path for streaming and settled (a 12-entry run is just a one-snapshot stream), and no completion recompute of rows.
At completion main **keeps** the stream's window cache for every tier — each stream is already final order, so the cache holds the right rows — rather than re-seeding it from the top window, so a viewport scrolled away from the top doesn't blank to skeletons at the hand-off.
One consequence the collapse accepts: because no tier keeps resident scores, the one-frame transient where a scope switch's new histogram layout lands before the run's counts re-stamp renders an all-zero histogram for that frame (the worker's next snapshot or result fills it) rather than recomputing locally.
The wire contract for all three snapshot messages is in [`worker-protocol.md`](worker-protocol.md).

**Sort and score-range are view refinements, not new joins.**
The expensive part of a run is the *join* — the flat scan, the tuple search, the transform fold.
The worker retains it **unfiltered and order-agnostic** (the *join* set) alongside the sorted+filtered projection the table shows (the *view*).
A sort click or a score-range change is a pure **view** change: the worker re-derives sort → filter → window over the retained join and ships a `reprojected` snapshot, **never re-running the join** — settled, or mid-stream (the running emitter reads the mutated sort/filter for its later batches too, so the stream keeps climbing under the new view).
This is why changing the filter while a slow Umiaq streams doesn't restart it, and why the histogram — bucketed over the unfiltered join — stays put under a sort/filter change (only a *join* change moves it).
A set-preserving rescore rides the same path: the corpus is spliced in place, so the join stays valid and the edit reprojects with the new scores rather than re-joining; only a structural edit (a genuinely new or removed row) re-runs.
That the terminal only *adopts* the streamed result is what makes this sound — the retained result already is the truth, so there is a stable join to re-project.
The wire contract is `reproject` in [`worker-protocol.md`](worker-protocol.md).

**Finished joins survive across runs, not just within one.**
Reprojection reuses a join only while it's the *displayed* result — navigate to another tool and back, or re-type the same query, and without a cache the pipeline re-joins from zero.
The **finished result cache** extends the retention: the worker keeps an N-entry cache of finished joins that outlives the three display slots, keyed `(scope, stack-signature)`, so re-entering an identical pipeline against an unchanged corpus serves instantly.
It is the same join/view machinery — a hit rehydrates a display slot from the retained join and reprojects it to the run's requested sort/filter — so a served result is byte-identical to a fresh finish and rides the same non-streamed terminal path (carrying the terminal-only `capped`/exists/rebind echoes; it is *not* a reproject snapshot).
A hit **recomputes** every score-derived summary rather than reusing a stored one, because an in-place score edit can mutate the retained join's scores under it.

The cache is **tool-kind-blind** — flat, grouped, and transform joins are all eligible.
Gating by tier (cache the buffered tiers, skip flat) would misplace the properties it stands in for (boundedness, cost, position-coupling), which are per-*tool*, not per-*tier*: a flat run is excluded on cost by the time floor without naming a tier, and its position-coupled indices go stale on exactly the structural change the invalidation model already catches.
Admission gates on a **recompute-time floor** (`RESULT_CACHE_MIN_MS`) — but applied to the result's **derive-from-tile cost**, the work *past the longest prefix tile* (the trailing stages plus the display projection, `lastPipelineTailMs`), not the whole run.
A result a prefix tile already makes cheap to reproduce — an expensive producer followed by a cheap terminal, the common Umiaq shape — clears the floor on total run time but *not* on this marginal cost, so it is **not** stored a second time: the tile is the single source of truth and the finished result is derived on demand (seed the tile, run the cheap suffix, project).
This makes one rule govern tiles and finished results alike — cache a checkpoint only when reaching it from the nearest cheaper cached checkpoint took real time — the same principle the prefix cache's marginal-cost tiling already follows.
The per-entry byte ceiling **equals the pool budget**: any entry that fits is admissible (a minute-long join is worth keeping, not jetsam to refuse for its size), and only an entry too large for the pool at all is refused.
Under contention a byte-budgeted **GreedyDual-Size** policy (`H = clock + elapsed/bytes`) picks the victim — cost-aware LRU, where an expensive entry earns longevity but a never-revisited one ages out.
Eviction is never a correctness concern (a bad choice only forces a recompute), so the policy is a tunable comparator, not load-bearing.

Validity needs **no generation counter and no content signature**.
Each entry is bound to the corpus *object* it was built against, and serves only while that object is the resident, structurally-intact corpus — a synchronous identity test (`entry.corpus === ownedMerged`/`ownedCorpus`), scope-precise so a change to one scope never marks another's entry stale.
The scope-freshness gate alone is insufficient — an in-scope rebuild passes it while swapping the corpus object — so identity, not the gate, catches the swap.
A rebuild (config change, enable, reorder, rescore-rule edit, fetch) mints a new corpus object, which the identity test misses and a proactive purge drops; an in-place splice keeps the object but may swap row objects, so its `replaced` flag drives a keep-or-purge (a score/comment edit reconciles in place and keeps the entry — its next hit recomputes the moved scores; an add/delete restamps indices and purges).
This reuses the object identity the worker already computes, which is the decisive reason the cache is **in-memory, not IndexedDB**: an IDB layer would have to design and keep correct a durable content-signature over everything a result is a pure function of (sources, rules, order, scoring, asset versions), and encode/decode a wire format on every access — where in-memory reprojects for free off the live join.
IDB's unique wins (survive a reload, serve a single-list result cross-scope) are secondary to the dominant pain (revisit within a session after tab-hopping), so they are parked as a possible later durability layer beneath this one, not built.
Two ideas stay deliberately deferred: the **coroutine** form of resuming an abandoned run — continue a suspended scan *without* redo, which pins an unmeasurable working set and would rewrite the "a superseded run posts nothing" invariant — and the pressure-adaptive floor.
(The pragmatic form of that first idea — re-run and catch up, which keeps the invariant and a bounded, measurable partial join — ships as the partial-run cache below.)
The cache is derived and disposable, so it is exempt from the migrate-don't-wipe policy and is lost whole on worker respawn.

**Editing or reusing a tool row reuses its untouched prefix.**
The finished cache helps you *revisit* a query; a sibling **prefix-state cache** helps you *refine a pipeline* — build one expensive stack (a slow `[Umiaq]`, several stacked filters), then add, remove, reorder, revert a row, or type into the search bar, with every change snappy.
The pipeline executor is buffered stage by stage, so the inter-stage `state` after every user-stack row exists mid-run; a run snapshots those states as **tiles** keyed by their prefix and seeds from the longest tile matching the current stack, rerunning only the suffix.
**Every boundary is a uniform tile — no stage gets a privileged cache.**
The state just before the search bar is simply the *longest* tile, admitted and evicted by the same rules as the rest, and that uniformity is exactly what makes the common moves reuse: typing in the search bar seeds the whole user stack (its last tile), adding a row on top seeds the previous stack (now a shorter prefix), editing a middle row seeds the prefix above it, reverting seeds the still-cached original.
(This is why there is no separate pre-search slot: a privileged slot for the just-before-search state is dropped whenever the user stack changes, so "one slow tool, add one on top" — the most basic refine — would find nothing cached; the uniform tile is retained across that change and reused.)
Tiles self-populate through ordinary incremental building and mid-run for a cold arrival at a long stack; the recompute-time floor keeps the cache inert for cheap stacks (fast to rerun anyway) and holds only prefixes worth reusing — so it doubles as the knob for keystroke latency on an expensive stack.

The load-bearing decision is to store the **executor `state`** (pre-terminal: `{ groups, grouped, laneKind, capped }`), *not* the finished display join.
A finished join is post-`unify`/`collapse`/`cacheGroupStats` — a different shape per tier — so seeding a suffix from it would demand reconstructing the executor state and *proving* that reconstruction byte-identical to a cold run, the plan's flagged risk.
Storing the raw state instead makes the equivalence **structural**: the seed is the state a cold run produces at that boundary, packed and unpacked without interpreting it, so running the suffix and finishing reproduces the cold result by construction (the seed is cloned before the suffix mutates it — copy-on-replace, since a downstream stage replaces `g.chains` rather than editing it in place).
Both caches are **`RoleCache`** views over one shared **`GdsCache`** pool (byte budget, GreedyDual-Size eviction, the corpus-object identity test and `replaced`-hook purge above): each role owns its recompute-time floor and per-entry ceiling, but they **share one budget and one eviction order** — a finished result can evict a prefix tile — rather than each hoarding a private allowance; the prefix cache prices `elapsed` as the **marginal** cost of a tile from the prior cut (greedy 1D tiling — cut once accumulated stage time clears the floor, coalescing a run of cheap stages, refusing a cheap trailing one), so a cheap follow-on stage mints no tile and GDS ages a redundant tail out before the prefix it would seed from.
Seeding past a streaming producer runs **buffered** (the producer is already in the seed, so there is no per-batch emitter) — correct and fast, forgoing partials for the cheap refined suffix.

**Cached rows are packed.**
A marked row is up to a dozen small objects, 100 bytes and up to 800, so a tile of a few hundred thousand held several times the 64 MB budget.
The caches store rows as `PackedRows` ([`engine/packed-rows.js`](../site/src/engine/packed-rows.js)): an atom is its entry's corpus index and the number of its style, one of a table of distinct highlight-and-glyph pairs, 8 bytes in all.
Groups, markings, `matched`, `needs` and tool columns come back too, along with the object identity later stages rely on: a row two groups share is one object, and so is a `needs` list many rows share.
A seed or a hit unpacks to fresh row objects, 20 to 60 ms for the largest tiles.
Because an index means nothing once rows move, packing leans on the corpus-identity test and the `replaced` purge above.
An entry in no wordlist can't be an index, so the object itself is kept, and a transform that coins most of its outputs packs less well.

**Abandoning a slow streaming run and returning to it resumes where the eye left off.**
The finished cache serves a run that *completed*; a third sibling — the **partial-run cache**, a third `RoleCache` view over the same shared `GdsCache` pool — serves one that didn't.
When a streaming run is superseded (you judged a query from its first screenful and moved on, or set a slow scroll aside to detour through another tool), the run aborts as always — the "a superseded run posts nothing" invariant is untouched — but on its way out it **stashes its incomplete join** under the same `(scope, stack-signature)` key.
Re-entering that exact query paints the stashed partial **instantly** and re-runs from the top, but the re-run's emitter stays **silent** — validating each row it reproduces against the stash and shipping nothing — until it catches back up past the abort point, so the count freezes under the spinner and then climbs rather than rewinding to zero.
The re-run is deterministic against the unchanged corpus (the same determinism the finished cache's reproject relies on), so it reproduces the exact partial and continues past it; a row that *disagrees* can't occur once the corpus-identity check passed, so it's treated as corruption — drop the stash, run cold.
**One join serves throughout** for the **flat and tuple** tiers, whose joins are append-only in scan order (flat by corpus index, tuple by group key): the stashed partial is a position-wise prefix of the re-run, so the emitter *validates* against a cursor rather than rebuilding, and the painted rows stay fully scrollable (no skeletons) while the count is frozen.
The **transform** tier can't cursor-validate — its join is the post-fold survivor *set*, not scan order, and a fold mutates an already-painted glyph to ↔ — so it **rebuilds-and-swaps**: re-fold a transient survivor map behind the frozen paint, verify the set matches the stash at the survivor-count crossover (a mismatch — e.g. a kept score edit that flipped a mirror fold — drops the stash and runs cold), then swap the display to the live map and continue.
The survivor *sequence* is deterministic (the corpus emits in norm order), so the swap reshuffles nothing, and a mirror straddling the abort point promotes its glyph live past the crossover rather than flickering on the frozen partial.
It saves **perceived** latency, not compute — the re-run pays the full scan; the catch-up is redundant work hidden behind the frozen paint — so it is narrower than the finished cache, which saves the whole recompute.
Admission is the **same recompute-time floor** the finished cache uses, which doubles as the gate: a per-keystroke transient aborts in milliseconds, below the floor, so `admit()` refuses the flood and no separate heuristic is needed.
A run must also have streamed something: one superseded before its first batch (a tuple search still scanning the corpus before its first tuple) has no partial to keep.
A resume consumes its stash — the resumed run re-stashes on its own abort or is admitted to the finished cache on completion — so no cache entry aliases a live, growing join.
The one guard the finished cache doesn't need: because the stash fires *at the abort* — exactly where a reshaping My Edits edit that supersedes the run lands — a run whose corpus generation changed under it **refuses to stash**, since its join would span two corpus states that the object-identity test (same in-place-spliced object) can't tell apart.

## Symmetric unification

Semordnilap emits both `STRESSED → DESSERTS` and `DESSERTS → STRESSED`.
The post-executor `unify` pass collapses such mirror pairs — rows that are exact reverses of each other, mirrored entries and mirrored scores — into a single row and promotes its relation glyph to `↔`, the natural glyph for "two one-way rows pointing at each other."
(`unify` also does the within-row collapse of redundant same-word atoms — see § Highlights pipeline.)
A downstream transform breaks the symmetry: `semordnilap → head_off` diverges the two directions (`STRESSED → DESSERTS → ESSERTS` is not the reverse of `DESSERTS → STRESSED → TRESSED`), so those rows fail the mirror test and stay separate with directed `→` glyphs.
The tool author writes the dumb bidirectional emit; whether a pair dedupes is decided afterward, from whether the rows actually mirror once the full pipeline has run.

Of the two directions, the survivor is chosen explicitly — whichever entry chain sorts lexicographically smaller — so the result is deterministic regardless of the order the executor emitted the pair in.
A chain is keyed per spelling, each atom by its norm then its display (`chainKey` / `mirrorKey`), because rows are per spelling: over `ate`, `eta` and `ETA`, Semordnilap's `ate → eta` and `ate → ETA` each fold with their own mirror and stay two rows.
The survivor keeps its own direction's highlights; the dropped direction's are not carried over.
(Carrying them — lighting both atoms from both directions' search hits — was considered and dropped: the carried highlight could land on an already-lit atom, which by the unification rule spawns an extra atom, letting a unified row outgrow the static atom count.)

Because search is a pipeline tool running *before* unification, this composes: searching `ss` on semordnilap output highlights `stre[ss]ed` on the surviving row's tail.
A one-sided query — matching only one direction's tail — kills the other direction, leaving an un-mirrored lone row that stays a directed `→`.
That degradation is the accepted cost of folding search into the pipeline rather than running it after unification; running it after would keep the `↔` but make search a special non-tool case.

`unify` runs only when the stack actually produces multi-atom rows — when some active stage is a transform or a highlighting filter.
A filter-only chain leaves every row a lone atom, where both the mirror collapse and the within-row collapse are no-ops, so the executor skips the pass and returns its rows untouched.
In a grouped pipeline `unify` runs *per group* — mirror collapse only makes sense within a single cluster, since cross-group mirrors aren't a thing the user is comparing.

## Chain-row display

Atoms render top-to-bottom on every viewport — there is no side-by-side layout at any width.
The entries table is one CSS Grid per row with `grid-auto-rows`; each atom occupies one grid line (`count`, then `entry` / `len` / `score`), and lines past the first wrap onto their own grid row while staying column-aligned with the line above via shared `--entry-w` / `--len-w` / `--score-w` variables.
The relation glyph prefixes every word-introducing atom's entry; a same-word repeat atom carries none.
Row stride is atom count × row height; the virtual scroller reads the static atom count for its stride math, and the row's own height is content-driven by the grid.

Comment and Source columns appear on every chain shape — a one-atom row and a stacked multi-atom row alike — when the viewport has room, dropping staggered as it narrows (source first at <960px, then comment at <760px).
They render per-atom: each atom line carries its own comment and source, so a chain row reads top-to-bottom as where every word in the journey comes from.
A synthetic atom — built from a tool's `[string]` output, sourced from no wordlist — gets blank cells, and a coined one a dash in its score cell.
Column visibility is pure CSS media-query gating; the renderer emits len / score / comment / source on every atom line, including same-word repeats — a Kangaroos + Search row shows the metadata on both highlight lines rather than leaving the second line's cells empty.
Each atom line is its own edit target.
In the transform and group tiers a click resolves to the atom under it (`_resolveAtomTarget`): the score badge opens `ScorePicker` on that atom's word, anything else opens EntryPanel on it, so `SWING` over `→ WING` edits either word.
Headers stay constant: the Entry / Length / Score labels describe what each *line* contains, not the row, so one header set serves every chain shape.

## Group-row display

A group row lays out the cluster's surviving chains **side-by-side**, with each chain rendered the way a flat chain row would — atoms stacked top-to-bottom (entry / score per atom-row), the relation glyph prefixing each word-introducing atom.
The row's chrome (row number, Count, the anchor slot when present, group columns) lives on the row's first atom-row only; chains extend down from there.
Row stride is `atomCount × ROW_HEIGHT` where `atomCount` is shared with flat chains via `currentAtomCount(stack)` — the cluster seed plus what every chained tool adds.

The shape mirrors flat chains intentionally: a group row reads as "many of those flat chains, clustered."
There is no Length, Comment, or Source column on group chains — a cluster is about set membership and the per-chain atoms are already wider than a single flat atom — but everything else carries over: same `.atom-entry`/`.atom-score` spans, same `<mark>` highlight markup, same EntryPanel routing.

**Overflow truncates rather than scrolls.**
A row wider than its `.group-chains` slot clips at the slot's right edge, ending in a `+N more` chip — `N` the count of chains past the edge — with a fade gradient ramping the last visible chain out beneath the chip.
When only the last chain is cut off, with none past it, the chip reads `+1 more` for that chain.
Clicking the chip opens a popover with all of the row's chains, the same chain shape, wrap-stacked.
A group member is editable wherever it shows — a visible chain's atom or a hidden chain's atom in the popover — through the EntryPanel.
The popover dismisses on Escape, an outside click, or a re-click of its chip; it renders in chunks (200 chains at a time, more loaded as the user scrolls to the bottom via an `IntersectionObserver` sentinel) so a multi-thousand-chain cluster opens without a freeze.

## Sort axes per tier

Axes split by the pipeline's shape — a filter-only chain, a chain with a transform, or a pipeline with a group tool — not by an output kind.
`isFilterOnlyChain(stack)` and `isGroupChain(stack)` are the signals, plus `currentAtomCount(stack)` — a filter-only chain can still stack several atoms (three searches on one word), but they're all the same word and score, so the score-spread axes would be noise; only a transform gives a row genuinely distinct atoms to sort across.
A transform that hides a side (§ *A row can hide the side it came from*) leaves a lone atom, where a spread is one number repeated, so it stays in the single-atom tier: the spread axes are earned by the **atom count**, not by the mere presence of a transform, which is what keeps the rule true for a hidden output as well as a hidden input.

- **Filter-only chains** (empty stack, searches, plain filters): Entry, Length, Score, Comment.
  Default Entry asc.
- **Chains with a transform:** Entry, Length, Min length, Max length, Min score, Max score, Comment.
  Default Entry asc — same default in every tier, so adding a transform never silently swaps the axis on the user, and the table holds still when one comes or goes.
  Min score is a click into the Score header's menu away for grid-filling "what's worth fishing out" passes.
  Length stays a first-atom axis (below); Min/Max length are its across-the-row twins, the shortest and longest atom of the chain, paralleling Min/Max score.

Comment owns its own column (single-axis, like Entry and Length), sorting on the first atom's comment text (`localeCompare`).

**A flat tool can add one column.**
A filter declares `column: { key, label, value(input, prepared), order(input, prepared), width(params) }`, as Bookends' Split, Twins' Similarity and Initialisms' Initialism do.
A column whose cells are entries declares `entry(input, prepared)` in place of `value` and `order`, as Initialism does: the cell gains the entry's score badge, and the header offers the entry's length and score as sorts too (`toolColumnAxes`, keyed `<key>-length` and `<key>-score`).
`allOnly: true` shows the column only in all-mode: with a word typed, every Initialism cell would repeat it.
`activeFlatColumn(stack)` picks the first active, non-inverted, highlighting filter that declares one, and only in a filter-only stack (no transform, group, or tuple row); main's header and the worker's rows and sort both gate on it.
The column sits after Score with its own sort (`order`, ties to score desc then collation), its cells carry `value`, and `width` sizes the track from the params, since main never sees every row.
A sort asks for each row's `order` many times, so `memoColumn` holds the answers for the length of one sort or stream.
Under its sort the run bracket marks runs of equal `order` (`design.md` § *Run bracket*).
A column with `meter: N` draws its value as an N-step meter instead of text: a number is the level, and a string draws as a full meter in a lighter purple (`--meter-special`), its text read out as the label; exports carry the value.
A column with a `defaultSort` direction is also the default sort while it's active, the one exception to the same default in every tier, for a tool whose rows are best read in that order: Twins' Similarity, sorted descending.
`defaultSortFor(stack)` names the default axis and direction, and only a sort the user hasn't picked follows it: `AppView.sortPicked` turns true on a header click or a URL `sort=`, and until then `reconcileSort` applies the stack's default, so removing the tool returns to Entry.
The URL leaves out `sort=` when the sort equals that default, direction included, so a picked Entry sort under such a tool is written out and survives a reload.
Removing the tool drops the axis through `reconcileSort` like any other axis the tier lacks.
CSV and JSON exports carry the column under its key.
**A transform can add one column too.**
A transform declares `column: { key, label, width(params), meter?, defaultSort? }` and gives each output its value as `out.column`, which the executor puts on the output atom; the atom carries it through the caches and the wire (`c`), and main lifts it to the row's `columnValue`.
`activeChainColumn(stack)` picks the first active transform that declares one, in any stack with no group or tuple row; its sort axis orders rows by the value, ties to the first then the last entry.
`activeToolColumn(stack)`, whichever of the two is active, drives the header, the layout, the default sort and the exports.
The Sources column shows each entry's contributing wordlists as a row of icons rather than a single name, so it carries no sort axis — there's no one value to order by.
Because the worker keys every source by `dbKey` and nothing sorts by name, it never carries the human label at all.
- **Grouped pipelines** (a group tool in the stack): Entry, Count, Min score, Max score, Min length, Max length.
  Default Entry asc.
  **With an anchor** (Dead center): Entry's label and projection track the anchor (alphabetical by `anchor.norm`, labeled "Center"), and two extra axes register — `length` ("Center length", `anchor.norm.length`) and `score` ("Center score", `anchor.score`); those measure the anchor, distinct from the cluster-wide Min/Max length across the member entries.

**Column headers are the sort control** — there is no separate Sort-by control; the headers carry the whole story.
Each header column owns an ordered set of axes (canonical first), filtered at render time to the axes the current tier actually has.
A **single-axis column** sorts on a direct click: it flips direction when its axis is already active, else jumps to that axis in its starting direction (`nextSortForColumn` over a `data-sort-axes` attribute `buildEntryHeadersHTML` stamps onto each cell, dispatched by a delegated listener on `.sticky-stack`).
A **multi-axis column** instead opens `SortMenu` on click — an anchored listbox naming each of its axes (the active one marked with its direction arrow), with `aria-haspopup` advertising the popup; picking an axis switches to it in its starting direction, or flips direction when it's already active.
The bindings: Entry/Length/Score map to `entry`/`length`/`score`; once a transform promotes the tier the Length column also owns `min-length`/`max-length` and the Score column `max-score`, so their menus offer Length plus Min/Max length, and Min/Max score.
In a grouped pipeline Count owns `count`, each group column owns its own key, the anchor header (Dead center) owns `entry`/`length`/`score`, and the **Entries column owns `min-score`/`max-score`/`min-length`/`max-length`** — group rows carry no score or length column, so the cluster's aggregate scores and lengths live there (it also owns `entry` when no anchor has claimed that axis).
**Every axis a tier has is reachable from some column.**
Naming the menu rows by axis (not the column label) is what makes *which* sub-axis is active legible — the header arrow only marks *that* the column is the active sort.
An axis starts in the direction that puts the rows people want on top (`firstSortDir`, `engine/sort.js`).
Score, Min/Max score, Max length, Count, and an anchor's score start descending.
A group tool's column starts descending when it declares `firstSort: 'desc'`, as Letters, Vowels, and Consonants do.
A flat or transform tool's column starts in its `defaultSort` direction, so clicking back to Twins' Similarity puts the closest first again.
Everything else starts ascending: Entry, Comment, Length, Min length, Split.
The starting direction belongs to the click alone.
In a URL a level with no `:dir` is ascending on every axis, so a link's order can be read without knowing any axis's starting direction.
The shared `applySortList` rebuilds the headers on every sort change so the header arrow and the menu's active mark never disagree.
Headers are keyboard-focusable; Enter/Space sorts, or opens the menu, with focus restored across the rebuild.
The single-vs-multi split is the deliberate gesture difference: a column with one way to sort acts immediately, a column with a choice asks which — surfacing the alternatives (Max score, the grouped Min/Max) on first click rather than behind a separate affordance, at the cost of one extra click to flip a multi-axis column's direction.

**A modifier-click — Shift, Ctrl, Alt, or Cmd, any of them — extends the sort instead of replacing it.**
The clicked axis joins as the next-lower priority rather than becoming the sole sort, so you can sort by Count then break ties by Letters.
The sort is an ordered list `[{key, dir}]` (`AppView.sortList`, the sort in effect, which `sortKey`/`sortDir` read `[0]` of); a plain click replaces it with a single entry, a modifier-click runs it through `extendSortList`, and either becomes the user's pick (below).
Modifier-clicking an axis already in the list flips just that level's direction; clicking a *sibling* axis of a column already in the list (Min ⇄ Max score) swaps in place, because a column shows one arrow and so owns at most one active axis.
Once two or more levels are active each active header shows a small rank badge (①②…) beside its arrow — a lone sort shows just the arrow, so the simple case stays unadorned.
The levels compose into one comparator through `composeSortAxis`: each pick runs at its own fixed direction in priority order, then the primary axis's built-in tiebreakers settle the rest, leaving `compareItems` and the per-tier axis tables untouched.
The plain click that collapses back to a single sort is the fast common path; multi-sort is an undiscoverable, desktop-only power gesture (no touch equivalent — phones do without), made legible only by the badges once it's in use.
The worker honors the list for **every tier** — the flat tier over its index-shaped `FLAT_SORT_AXES` copy, the grouped and transform tiers over the shared chain-axis tables in `engine/sort.js` (the same `SORT_AXES` main reads to label its headers, so the worker's order and the header's axis can't drift).
No tier sorts on main.

*Entry* and *Length* project off the **first atom** — the merged-wordlist entry the row grew from — so the table holds its order when a tool is added: a filter or 1-output transform leaves every first atom in place, and the rows can't reshuffle.
That first-atom *Length* is why the multi-atom tiers keep it even beside *Min/Max length*: it's the stable axis, the spread is the across-the-row read.
*Min/Max score* and *Min/Max length* project across every atom; for filter-only chains *Score* and *Length* read the row's single word directly.

*Entry* sorts by **word family**, not raw alphabetical: inflectional relatives (`cat`/`cats`, `eat`/`ate`/`eaten`, `have`/`had a go at`) share a *family key* ([`engine/morphology.js`](../site/src/engine/morphology.js)) and sort adjacent, alphabetical within the family.
The key is a per-row field (`entry.family`) that `assignFamilies` stamps after the merge, anchored against the list's own vocabulary so out-of-dictionary crossword fill still reduces to a base that's actually present; the axis falls back to `norm` for synthetic rows that carry no key.
The key **groups but never collates**: being a morphological reduction it can name a spelling no row has (`AM band` reduces to `be band`, and the list holds no `be band`, `is band` or `were band`), which would file the whole family under a letter the user cannot account for.
So a family sorts at its **anchor** — the alphabetically first member *visible in the current view* — with the family key riding as the second half of one composite primary so two families sharing an anchor stay contiguous under a second sort pick.
Base forms get no preference: given `be nice` and `am nice` the family collates at `am nice`, because base forms are an internal artifact the user never sees.
Per-view, not per-corpus, is deliberate: anchoring at a member the active filter has hidden is the same defect in smaller form.
The consequence is that a family's position depends on which of its members are on screen, so a cluster can shift as a result streams in — accepted, because a position the user can't see the reason for is worse than one that moves.
It supplants plain alphabetical outright — there is no A–Z Entry option — and reads as a smarter alphabetical, since relatives that already sat near each other in alphabetical order now cluster exactly.
The grouping is inflection only (plurals, verb conjugations, articles); derivation (`red`/`redness`/`redden`) is deliberately out of scope.
Only the Entry axis reads the family key; every other axis sorts plainly, and the table brackets family runs only under Entry ([`design.md`](design.md) § *Run bracket*).
Each axis carries `{label, primary, tiebreakers}`.
Flipping the user direction reverses the primary **and** any tiebreaker that omits its own `dir` — Entry's alphabetical-within-family order is such a tiebreaker (it continues the primary's ordering, not a ranking of ties), so descending reads as a full mirror, members included, rather than reversed clusters with their interiors left ascending.
A tiebreaker that *declares* a direction keeps it regardless of the toggle, so short low-scoring junk doesn't float to the top of a tied bucket (longer > shorter, higher > lower, alphabetical asc as the final stable fallback).

**Collation reads letters, not spelling.**
Every alphabetical comparison the sort makes compares norms first and falls back to the display only between two spellings of one norm (`collationKey`, [`engine/sort.js`](../site/src/engine/sort.js)): the family key, the anchor, the order within a family, and the final tiebreak on every other axis, in the flat, chain, and group tiers alike.
The family key joins its reduced tokens without spaces, so `accounts payable` and `accountpayable` share one family, and spacing out a run-together entry leaves it where it sat.
Download and Copy already write entries in norm order, so the table and its exports agree.
A multi-word base need not lead its inflections (`lathers up` precedes `lather up`, as `ate` precedes `eat`), which follows from base forms being invisible to the user.
A leading article groups but doesn't collate: the family key ignores it, so `The Godfather` clusters with a visible `godfather` under G, but the anchor keeps it, so a lone `The Godfather` files under T with the other `the` entries.
Collating without the article would also take the letter A for one, filing `A shapes` under S between `O shapes` and `S shapes`, and would split `the best` (under B) from its run-together twin `thebest` (under T, with no space to find the article by).
One gap remains, and closing it needs the segmenter at corpus build: a mid-phrase inflection (`bagged it` / `baggedit`) reduces only where its words are visible.

The reducer behind the key is a small suffix-rule set (`-s`/`-es`/`-ies`/`-ed`/`-ing`, with consonant-undoubling) plus an *irregulars* map for the forms no rule reaches.
That map is **Open English WordNet's `noun.exc` + `verb.exc`** (the maintained, CC BY 4.0 WordNet fork — [`engine/irregulars-data.js`](../site/src/engine/irregulars-data.js), regenerated by [`scripts/gen-irregulars.js`](../scripts/gen-irregulars.js): fetch the WNDB zip, reduce to the ~1,600 surface→base pairs a rule can't derive) plus a four-entry override for the forms its exception lists omit — the suppletions it models as separate lemmas (`people`→`person`, `women`→`woman`) and a couple of irregular plurals it lacks (`dice`, `bacteria`).
Measured against the full merged corpus (~750k entries) it adds ~2,000 correct groupings rules-plus-curated alone missed — the long irregular tail (`octopus`/`octopi`, `focus`/`foci`, `brother`/`brethren`, `seraph`/`seraphim`, the Latin/Greek plurals) and, because `toNorm` strips hyphens to a single token, the lexicalized **non-trailing plurals** (`passerby`/`passersby`, `man-at-arms`/`men-at-arms`, `aide-de-camp`/`aides-de-camp`) that pluralize a head noun mid-word instead of at the end.
(Open English WordNet over the frozen Princeton 3.1: the cleaner CC BY 4.0 license, and it resolves ambiguous plurals like `leaves`→`leaf` and `bases`→`basis` natively where Princeton's multi-base entries needed hand-correction; the ~690 ultra-obscure plurals it drops cost only ~260 groupings corpus-wide.)

Where several candidate stems are all present in the list, the reducer prefers one that is a **common English word** over a merely longer one, falling back to longest only when none are common.
The `-ed`/`-ing` rules each emit a silent-e stem (`called`→`calle`, `calling`→`calle`) so genuine silent-e verbs recover their base (`hoped`→`hope`, `liking`→`like`); but in a ~750k crossword corpus that stem routinely coincides with an unrelated real entry one letter longer than the true base — the French `calle` sits right beside `call` — and on a pure length tiebreak it captures `called`/`calling` and splits them off `call`/`calls`.
On the merged corpus ~330 verb families split this genuine way (a naive suffix-collision count runs to ~940, but most of that is junk fragments or *correct* homograph splits — `bared`→`bare`, `pined`→`pine`, whose `-ed`/`-ing` really do belong to a separate `-e` verb and must stay apart).
The common-word signal is the **top 30,000 words** of the wordfreq `large_en` corpus — a build-time-derived slice (words only, frequencies dropped) of the *same* corpus space-out fetches in full at runtime for segmentation — generated into [`engine/common-words-data.js`](../site/src/engine/common-words-data.js) by [`scripts/gen-common-words.js`](../scripts/gen-common-words.js) (~80 KB gzipped) and **injected into the worker** (`configureCommonWords`) where families are computed, rather than statically imported by `morphology.js`, so the list rides the worker bundle alone and never the main bundle (which pulls `morphology` transitively via the every-layer `test-api` but reduces no tokens).
So `call` (common) wins over `calle` (which isn't in the list) while `calle` keeps its own family, rejoining ~82% of the genuine splits.
A *bigger* list does worse, not better: a full 100k-word dictionary repairs fewer, because it readmits obscure `-e` words (`faire`, `pointe`, `thorne`) as legitimate anchors — the frequency threshold is doing the work, so ~30k is the sweet spot, not a floor.
Genuine silent-e verbs stay intact: `hope` and `hop` are both common, so length still breaks the tie to `hope`; out-of-dictionary fill stays intact too, since with no common candidate the longest-match fallback keeps the vocabulary anchoring.
The one residual miss is an obscure `-e` verb whose shorter homograph is the common word (`rimed`→`rim`, not `rime`) — rare enough to accept.
The tiebreak is a **static word list, never the entries' scores**: families stay a pure structural derivation, so a rescore never reshapes a family and the edit-splice stays norm-local (scoring `calle` up could otherwise silently re-key `called` two rows away).

A plural takes its singular's key, which can mean a second reduction: `warnings` strips to `warning`, and `warning` keys to `warn`.
Only a word that is its base plus `s` reduces twice.
A word ending in `-ss` never sheds an `s`, so two can't come off (`brasses`→`brass`).
Reducing every form twice repairs almost no more pairs and strays into other families (`diving`→`dive`→`diva`).
Of the singular and `-s` plural pairs on the full merge scored 20+, 792 still split, down from 3,039 without the rule: names (`Beatle` / `Beatles`), and plurals that match another word (`army bases` keys to `basis`).

**Spellings of one word share a family.**
`colour` keys as `color`, `grey` as `gray` and `cheque` as `check`, so British and American spellings sort together, list each other in Related entries, and count as one word to the group tools.
The pairs are generated into [`engine/spellings-data.js`](../site/src/engine/spellings-data.js) by [`scripts/gen-spellings.js`](../scripts/gen-spellings.js): two words that share an Open English WordNet synset and differ only by known respellings (`-our`/`-or`, `-re`/`-er`, `ae`/`e`).
Needing a shared synset is what lets the respellings be loose; applied to any word they would make `four` `for` and `shoe` `she`.
The key is the American spelling, unless another is ten times as common in wordfreq, so `esthetic` keys as `aesthetic`.
The table is injected into the worker like the common words (`configureSpellings`).

A word is respelled before it is reduced, so both spellings reduce the same way, and again after, for a base only its inflections led to.
A listed pair covers its forms (`manoeuvring`, `colourfulness`), and the parts of a hyphenated word are respelled one by one.
Four rules reach words WordNet lacks:
- a listed spelling inside a longer word is respelled there (`microfibre`, `occupationlicence`), unless a longer word covers that part (`vegetable` over `getable`)
- a doubled `l` goes single when the list has that spelling and the base has one `l` (`snorkeller`, but not `filler`)
- `-ise` becomes `-ize` when the list has that spelling (`anonymise`)
- `-logue` becomes `-log`, and in words of nine letters or more an inner `ae` or `oe` becomes `e`, when the list has that spelling (`monologue`, `pharmacopoeia`)

The generator adds the few everyday pairs these miss (`til`/`till`, `doughnut`/`donut`) by hand; rare ones keep separate families.
A word in the irregulars map isn't respelled, so `analyses` stays with `analysis`.
A run-together phrase whose other spelling is only listed spaced keeps its own family too (`sparetyre` / `spare tires`), but the one-word rule still links the two.

Three more checks keep a stem from being a stranger.
**Case:** a word the list only ever capitalizes is a name, so for a word the list writes lowercase it ranks below every lowercase candidate; otherwise a surname one letter longer than the true base captures the paradigm (`Goade` took `goaded`/`goading` from `goad`, `Cooke` took `cooking`, `Waite` took `waiting`).
It's demoted, not excluded: a lowercase name plural (`beethovens`) still joins `Beethoven`, since nothing else can claim it.
The vocabulary records this as a second set of the ~5% of words the list only capitalizes; a word absent from the list, such as one typed mid-rename, takes its case from the typing.
**Dictionary:** a *common* word reduces only to a lowercase candidate that is itself common or a dictionary lemma.
In a ~750k corpus nearly every stem has a junk fragment or name beside it, and a common word's true base is usually itself, so without this it keys to the fragment (`nothing`→`Noth`, `bus`→`BU`, `speed`→`spee`, `bring`→`bre`, `always`→`alway`).
The lemma half keeps real bases outside the 30k (`depressing`→`depress`, `inverted`→`invert`).
The guard applies to common words only, so it never bars obscure fill from anchoring, and it never acts as a tiebreak, so it doesn't readmit the obscure `-e` anchors a bigger common list would.
The lemmas are **Open English WordNet's headwords**, generated as `LEMMA_BASES` beside the common list and filtered at build time to the ~700 a common word can reduce to: the rule consults no others, so WordNet's other ~68k would cost ~4 MB of worker heap for nothing.
**Hand list:** a few non-inflections whose false base is a real lemma (`upstairs`/`upstair`, `pudding`/`pud`, `species`/`specie`) sit in `NOT_INFLECTED`.
Measured on the default merge, the three repair ~380 words (~3,450 entries) and misfile ~57 (~80 entries), mostly rare words the list only capitalizes (`burke`, `dyke`) and recent coinages WordNet lacks (`phishing`, `fracking`).
Like the tiebreak, none of it reads a score.

Three boundaries are deliberate, each chosen off that same corpus benchmark.
**Nouns and verbs only** — WordNet's `adj.exc`/`adv.exc` degree forms are left out: they collide agent nouns with comparatives (`dryer`→*dry* would split *blow dryer* from *blow dryers*), collapse suppletive degrees (`good`/`better`/`best` into one family, dragging unrelated `The Best Day`-style titles along), and would group inconsistently anyway — `drier`/*dry* but not `taller`/*tall*, since regular `-er` has no rule and adding one over-fires (`corner`→*corn*, `boxer`→*box*).
**The generated data is trimmed** to the rule-unreachable pairs; the regular doubled forms WordNet also lists (`abetted`→*abet*) are dropped because the suffix rules already reach them whenever the base is present, which in a large list it nearly always is.
**Hyphens stay inside a token**, an exception to the shared word-break rule (`splitWords`, `engine/norm.js`): tokenizing on hyphens would generalize past WordNet's known compounds, but on the corpus it breaks more than it fixes — it orphans the far more common solid↔hyphen plural pairs (`ack-ack`↔`ackacks`, `also-ran`↔`also-rans`) — so the win from `runners-up`-style phrases isn't worth the loss.

A multi-output transform (anagram) branches one input into rows that share their *whole* first atom — indistinguishable by any first-atom projection.
Each first-atom tiebreaker chain replays the tool-less order (Entry's is alphabetical-within-family, riding the sort direction as above; Length's is score desc then entry asc), then ends with `rowChainTail` — the later atoms joined low-separator — so branches fall into alphabetical order by their own output.
Under Entry that tail rides the direction too (it omits its `dir`, same convention as the family display), so a descending sort mirrors a single input's branches as well, not just the clusters around them; under Length the tail stays a fixed-asc fallback.

In a grouped pipeline the axes project off the whole group: Entry off the chains' seed atoms in display order, Count off the surviving chain count, Min/Max score and Min/Max length across every atom in every chain.
The chains *within* a group are themselves ordered to match the **primary** axis — alphabetical-by-seed under Entry, seed-score-descending otherwise — and Entry holds them ascending regardless of the row direction, since the toggle reverses the rows, not the chains inside a cluster.

The URL drops `sort=` when the sort is just the stack's default (`entry` asc, one level, outside the exception above).
A stack edit that flips the tier — adding or removing a transform or a group tool — never snaps the chosen axes to a tier default; it remaps them, level by level.
`entry` exists in every tier and carries across untouched.
`length` and `score` each ⇄ their across-the-row Min twin (`length` ⇄ `min-length`, `score` ⇄ `min-score`), and the Max form collapses back onto that same single axis when the row goes single-atom — the first-atom `length` axis itself also persists in the multi-atom tiers, coexisting with the spread, so a single→multi Length sort holds directly.
`count` is group-only with no real counterpart, so it maps to `length` — a magnitude sort surviving the group's dissolution rather than dropping to the default.

**The sort is two lists: the user's pick and the sort in effect.**
A header click or a URL sets the pick (`AppView.pickSortList`); every stack edit derives the sort in effect from it (`reconcileSort`), and the table, the worker, and the URL all read the sort in effect.
Deriving from the pick rather than from the previous sort in effect is what makes every axis survive a round-trip: clearing a Bookends word removes the Split axis and the table falls back to Entry, but retyping it brings the Split sort back, as does toggling a group tool's `✱` back on for a Count sort.
`reconcileSort` applies the remap per level: a level with no counterpart in the current tier drops out of the sort in effect (staying in the pick), and if a remap collides two levels onto one axis the later one folds away, leaving the order otherwise intact.
The tier default applies only when nothing survives, never as a snap-back when crossing a boundary.
The URL writes the sort in effect, so a shared link never names a sort its page can't show; a reload while an axis is absent therefore forgets that level.
Each level's direction is preserved across a remap.
The whole sort story is provisional — expect iteration now that the UI is live.

## Highlights pipeline

Search hits and tool-emitted highlights share one renderer and one channel: an atom's `highlights` is a flat list of `{ kind, start, end }` records in entry coordinates — or `null` when the atom is not a **highlight slot** at all (the originator, a plain transform output).
A slot atom whose tool matched without producing any ranges holds `[]`, not `null`: `[]` still means "a slot, just empty."
Each highlighting tool annotates its *own* atom — a search its same-word atom, a transform its input-mark atom (Head off's struck-through `removed` letters, Regex-replace's matched capture groups) or its output atom — so highlights from different tools never share an atom and never need merging.
Tools emit those atoms unconditionally; `unify`'s `collapseRepeatAtoms` then folds adjacent same-word atoms together, **unless both are highlight slots** — that's the rule that collapses the originator into the first search yet leaves three searches as three distinct atoms.
Keying the fold on slot-ness (`highlights !== null`) rather than on a non-empty array is what keeps a row's atom count equal to `currentAtomCount`'s static prediction even when a tool highlights only conditionally — a wildcard-only search matches every entry but produces no ranges, and its `[]`-holding atom must still count.
Search is a tool, so its hits are baked into the chain like any tool's — `buildSearchPattern` exposes a `searchRanges(text)` function returning `search:N` records (one per matched literal run of the query — see *Literal-run highlighting* — the `N` cycling through the shared highlight palette); transforms like Head off emit `removed` ranges.
`renderHighlightedText(text, ranges)` walks an atom's merged-and-sorted ranges once, emitting `<mark class="search-match search-match-N">` for `search:N` kinds and `<span class="hl-<kind>">` for tool kinds.

**Literal-run highlighting.**
Both Search and Regex color the *literal runs* of a pattern — maximal stretches of verbatim literal characters — and leave wildcards dark.
The premise: highlighting *locates and groups*, it never *reveals* (the entry text is fully visible regardless), so a wildcard position carries no information worth a colored band and a dark notch for it only costs contiguity.
So a run breaks on every wildcard: Search's `* ? # @ |` and `[…]` classes, Regex's `.`, classes (`[…]`, `\d`…), quantified atoms, groups, alternation, and anchors.
`c?t` (Search) and `c.t` (Regex) both light `c` and `t`, leaving the middle dark — the two tools stay consistent because they apply the same rule.
`buildSearchPattern` wraps each literal run of the compiled query in a capture group; `analyzeRegexPattern` does the same for a regex body, except it first checks for the user's own capture groups and honors those instead when the pattern has any.
Either way a match's `indices` expose the runs to `groupSpansToRanges`.
A user's group N colors by its number (`kindForGroup`), so a group that sat out a match doesn't shift the colors after it.
A match reports no offsets for what a backreference `\N` matched, so `trackBackrefs` wraps each backreference in a group of its own, renumbers the pattern's backreferences around the inserted groups, and colors each inserted group as group N: the repeated text lights up in its group's color.

The Regex tool reuses the `search:N` channel on both sides rather than minting its own kinds.
As a replace transform it builds the output itself (`runReplace`, not `String.replace`, so it can record output offsets), and which side carries which color follows the same group/no-group split the filter side uses.
**With capture groups**, it colors each capture group on the input atom and its `$N`/`$&` echoes on the output atom with the *same* color — rearranged letters visibly move between the two — and literal replacement text stays dark.
**With no capture groups**, there is no cross-side flow to trace, so each side falls back to literal-run highlighting: the pattern's literal runs on the input atom, the replacement string's literal runs on the output atom, both cycling `search:N`.
The input runs come from a separate run-wrapped highlight regex (`hlRe`) built alongside the functional one — the functional regex can't be run-wrapped because synthetic groups would renumber the user's `$N`.
A pattern with backreferences gets an `hlRe` too, the `trackBackrefs` rewrite, for the same reason.
A `$&`/`$N` echo on the output stays dark in this regime: with nothing to pair it to, the literal text is what carries meaning.

Search-replace highlights differently from its filter mode: its replace does a literal whole-span substitution, so there are no literal runs to segment within a match.
It marks the whole matched span on the input atom and the whole replacement span on the output atom — one `search:N` color per match, paired across the two so the swap reads at a glance.

The kind registry is open-ended — adding a new tool highlight kind is one (kind name, CSS rule) pair.
Two tool-emitted kinds ship today: `removed` (line-through + 0.5 opacity) and Bookends' `ambiguous` (the letters an entry's several splits disagree on); future kinds (`kept`, `inserted`, `shifted`) land as tools start producing them.
Match and capture-group coloring did not need a new kind — the Regex tool reuses the `search:N` channel (see *Highlights pipeline*).

The `EntriesScroller` routes through `renderHighlightedText` for both pipeline hits and the at-rest list.

**Range positions carry their coordinate space.**
Each range carries an implicit `coord` tag — `norm` for letter-pattern tools (Head off, Back off, Anagrams, …), `display` for Search's hits.
Initialisms is display-aware but tags its own ranges `norm`, because it marks the initials of parts the segmenter cut out of the norm.
The executor in `runToolStage` tags ranges as it appends them to atoms, so tools don't have to think about coordinates.
At paint time `projectRangesToDisplay` projects `norm`-tagged ranges onto the display string via a per-wlEntry map (norm index → display index), so a Head off range `[0, count]` lights up the right display characters even when the display has spaces or accents between the letters.
Display-tagged ranges (Search hits) pass through unchanged.

On plain entries (`display === null`) the projection is the identity and the array is never built — near-zero cost on letter-only wordlists.
On rich entries the map is built lazily and cached on `wlEntry._normMap`.
It is a string of char codes read with `charCodeAt`, not a `Uint16Array`: a broad regex or highlight caches one on every rich row, and the typed array's object overhead cost about 80 MB across a full merge where the string costs about 10 MB.

**A highlight re-derived at render time gets a `ctx`.**
Both re-derivation paths — `compileFlatHighlighters` for the flat tier and `materializeGroupRow`'s `memberHighlights` for grouped members — run off the worker's *retained* result, outside the run that produced it, with no executor `ctx` in scope.
Initialisms needs one: its marks come from the spacing table.
So both take a `renderCtx(scope)` carrying the vocab and a **read-only peek** at the artifact cache, uncounted so a repaint never skews the cache's hit telemetry.
A filter whose `prepare` is async or reads `ctx` (Initialisms is both) declares a sync `replay(params, ctx)` that rebuilds the same prepared value, since the render path cannot await — without it the compiler would ship a Promise as `prepared` and every mark would silently vanish.
A `replay` that needs an artifact too slow to rebuild there declares `held(prepared)`, and the worker keeps that artifact with the result ([`worker-protocol.md`](worker-protocol.md)).
