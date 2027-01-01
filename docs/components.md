# UI components

The shared UI vocabulary: what already exists, so you build with it instead of rebuilding it.
Read this before writing a new component, builder, or CSS class.

This is the catalogue, not the rulebook.
The architectural rules — builder vs. lifecycle component, dialog contracts, where a builder belongs — live in [`CLAUDE.md`](../CLAUDE.md) § *Component architecture*; the layering is in [`design.md`](design.md#code-structure).

## Before you build one

Three habits catch nearly everything this page exists to prevent:

**Grep the name you're about to give it** — not what it will look like.
[`site/css/app.css`](../site/css/app.css) labels its clusters in plain English (`/* Segmented control */`, `/* Split button */`, `/* Toggle switch */`), so the concept name is usually the hit.
Searching by appearance instead ("what paints an active button with the accent color?") lands on a neighbour and reads as a negative result.

**Read the whole module you're extending.**
Generic builders are collocated in [`components.js`](../site/src/ui/components.js) on purpose, so when you're adding a case to something there, what you're about to write is often already a few lines up.

**A near-miss is not a negative result.**
Turning up a related-but-different component means you're in the right neighbourhood — keep looking rather than concluding nothing exists.

## `ui/components.js`

Generic, layer-agnostic builders.
Anything reusable across surfaces belongs here; a builder that knows about wordlists, rules, or tools lives with its consumer instead.
This table is exhaustive — [`tests/unit/components-doc.test.js`](../tests/unit/components-doc.test.js) fails if an export is missing from it or a row names something that no longer exists.

| Export | What it gives you |
| --- | --- |
| `buildSegCtrlHTML(id, options, activeValue)` | A segmented control — a joined row of mutually exclusive buttons. Reach for this for any small either/or or three-way pick (All \| One, dark/light/auto). |
| `setSegCtrlActive(container, target)` | Moves the active button, by value or by element. Always use this instead of toggling `.active` yourself; it keeps `aria-pressed` in step. |
| `buildOutputFormatControlsHTML(fmt)` | The Spaces / Digits / Diacritics / Punctuation / Symbols / Comments checkbox grid used wherever a wordlist is written out, each box with a tooltip saying what unchecking it does, and below it the As is / lower / UPPER case seg control. |
| `readOutputFormatControls(container)` | Reads those controls back into a `fmt` object. |
| `wireOutputFormatControls(container, onChange)` | Fires `onChange` whenever those controls change. |
| `buildBadgeHTML(severity, { title })` | The small colored status dot, `.badge[data-severity]`, with an optional tooltip and matching `aria-label`. |
| `buildClearableInputHTML(inputHTML, hasValue, { className, before })` | Wraps an `<input>` you've already built with an ✕ clear button. `className` adds a class to the wrapper and `before` puts markup ahead of the input (the pattern-assist mirror). The wrapper pads the input to clear the ✕. |
| `syncClearButton(input)` | Shows or hides one clear button. Call after setting `input.value` from code, which fires no `input` event. |
| `mountClearableInputs()` | Installs the delegated input/click listeners that drive every clear button. Called once from `boot()`. |
| `buildTextInputHTML(param, value, toolKey, wiring)` | A clearable monospace text input for a tool param, with placeholder and help wiring. A param with `assist` gets the syntax-colored mirror and, for every dialect but `regex-replace`, the helper panel; a param with `help` gets a `PopupHelp` ([`design.md`](design.md) § *Pattern assist*). |
| `buildParamHTML(param, value, toolKey, wiring)` | Renders one tool-row param, dispatching on `param.type`: `checkbox`, `match`, `segmented`, `number`, `range`, or text. **Add new control types here** rather than in a tool. |
| `syncRangeText(input)` | Sets a range param's spoken value (`aria-valuetext`) to the label under its thumb. Call after its value changes. |
| `positionPopover(el, anchor, opts)` | Places a fixed-position element beside an anchor, flipping above/below when the other side has more room and clamping to the visible viewport. For help and hint popups; a dropdown uses `positionMenu`. It leaves the height free on the chosen side in `--popover-room`, for a popover whose `max-height` should fill it. |
| `positionMenu(el, anchor, opts)` | Places a dropdown below its trigger, always: the ▾ on the trigger points that way. It sets `--popover-room` too, and a dropdown's `max-height` should use it, so one low in the window scrolls instead of running off it. `opts.margin` is the gap kept from the window's edges (8px); 0 lets it sit flush. Menus opened through `openMenu` get this for free. |
| `fitPopover(el, anchor, opts)` | Like `positionPopover`, but only on a side where the element fits whole; returns `'above'`/`'below'`, or `null` (element untouched) when neither fits. |
| `keyboardHeight()` | How much of the bottom of the window an on-screen keyboard covers, in pixels; 0 while the page is pinch-zoomed. |
| `closeOnClickOutside(inside, isOpen, close)` | Makes the first click outside a floating box, one that isn't in the `inside` selector, only close it: whatever it lands on never hears of it. |
| `followKeyboard(el, fn)` | Keeps an on-screen keyboard's height in `--keyboard` on `el`, for its CSS to sit above, and calls `fn` as the page or keyboard moves. `el` rises as one of its fields is focused, before the keyboard does, so iOS has no reason to scroll the page. `keyboard-up` is on `<html>` meanwhile. Returns a function that stops it. |
| `onViewportMove(el, fn)` | Calls `fn` when the window or visual viewport scrolls or resizes, so a floating element can follow its anchor. Scrolls inside `el` don't count. Returns a function that stops it. **Every popover that repositions itself uses this**, so all of them handle the iOS keyboard, which resizes only the visual viewport. |
| `visibleRect()` | The on-screen part of the layout viewport (`visualViewport`, so an on-screen keyboard is excluded), in `position: fixed` coordinates. Both placement helpers convert it to client-rect coordinates by measuring where `el` lands at `0,0`, since iOS WebKit's client rects can be offset from fixed coordinates. |
| `afterTransition(el, done, opts)` | Runs `done` when the element's transition ends, or after `opts.timeout` (default 1000ms) if it never fires — a backgrounded tab or a coalesced style change runs no transition at all. **Every teardown hung on a `transitionend` goes through this**; unbounded, a missed event strands an already-transparent node that still takes pointer events or focus. Pass `opts.property` when more than one property transitions. |
| `HoverCard` | Class. A popover that opens after a delay for whichever `selector` element is under the mouse, and hands over at once to the next one. The caller supplies `fill(anchor)`, which writes the content and may return `false` to stay closed, and `place(anchor)`. `show()` / `hide()` / `refresh()`, and `anchor` while it's open. `ToolTip` and `EntryPeek` are built on it. |
| `buildClassRunsHTML(text, classes)` | Escaped text with each run of characters that share a class string (`classes[k]`, `''` for none) in one span: the syntax coloring behind the query editor and the pattern boxes. |
| `PopupHelp` | Class. A help popover bound to an anchor's focus, dismissed on blur or Escape and suppressed on narrow viewports. `opts.describe` also makes its text the anchor's accessible description. `show()` / `hide()` / `destroy()`. |
| `buildSplitBtn(mainLabel, mainOnclick, menuItems, opts)` | A primary action button with an attached ▾ menu of secondary actions. |
| `buildMoreMenuHTML(menuItems, opts)` | A menu with no primary action — trigger is a ⋮, a named icon, or a text label with a caret. Each item is `[label, onclick, opts]`; `opts.icon` prepends an icon, and an empty `onclick` plus `opts.className` leaves the item to a delegated listener. |
| `buildMenuCaretHTML()` | The ▾ on anything that opens a menu or panel. |
| `toggleSplitMenu(event)` | The open/close handler both of the above wire up. |
| `openMenu(menu, trigger, opts)`, `toggleMenu(…)`, `closeMenus()`, `isMenuOpen(menu)`, `placeOpenMenu()` | **Every dropdown menu floats through these.** The menu is a `popover="manual"` element in the top layer, so no scrolling or overflow-clipped ancestor (a dialog, a list, a tool row) can cut it off; it always opens below `opts.anchor` (default: the trigger) and repositioned on scroll/resize. One menu is open at a time. `opts.stayOpen` keeps it open through clicks inside it, for a panel with controls of its own (the tool index). Opening focuses the current item, else the first; the arrows, Home and End move, Tab closes, and closing gives focus back to the trigger. That needs `role="menuitem"` (or `menuitemradio`, `option`) on the items. A text box in the menu with class `menu-search` takes part in the arrow keys too. A field that names something in the menu takes class `menu-naming`, and handles all its own keys. A second button on an item's row takes class `menu-aside` and follows the item: Right moves to it, Left back. A menu that changes height while open calls `placeOpenMenu()`. A menu with `role="dialog"` places its own focus. A menu built outside the two builders above (e.g. the tool stack's match-mode menu) calls these directly instead of rolling its own open/dismiss logic. |
| `buildChoiceArrowHTML(title)`, `toggleChoiceMenu(trigger, { choices, current, anchor, onPick })` | **A dropdown of mutually exclusive choices**, ✓ on the current one: Search's match mode and Manage's merge mode. The caret button opens one shared menu under `anchor`; a pick closes it and calls `onPick(value)`. The menu moves into the trigger's `<dialog>` when there is one, since a modal dialog makes everything outside it inert. |
| `mountMenus()` | Installs the document-level menu keys and dismissal: any click outside the trigger, focus leaving the menu, or Escape (which closes only the menu, never a dialog under it). Called once from `boot()`. |
| `buildUrlInputHTML(id, placeholder)` | A URL field with a leading globe icon. Pass a null `id` where two copies can coexist (the wordlist form). |
| `buildEditHintHTML(extraClass, onclick)` | The ✏️ that fades in on hover to mean "click to edit". |
| `buildTrashIconHTML()` | The trash `<svg>`. |
| `buildDragHandleHTML({ hidden })` | The ≡ drag grip. `hidden` renders an `aria-hidden` placeholder that holds the grip's space, for a row that can't move (the Search bar, My Edits' pinned card). |
| `makeReorderable(container, opts)` | Pointer-based drag-to-reorder: ghost, drop line, and edge auto-scroll, working on touch as well as mouse. Pair with `buildDragHandleHTML`. |

## Shared helpers elsewhere

Small, stable, cross-cutting — reuse rather than reimplement:

- **Dialogs** — [`ui/dialogs/dialog.js`](../site/src/ui/dialogs/dialog.js): `createDialog(id, opts)` builds the element and delegates dismiss clicks; `showDialog(el, onClose?)` opens it and handles focus.
  A dialog holding unsaved edits passes `opts.isDirty`: the ✕, a backdrop click, and Escape then ask "Discard changes?" while it returns true, and Cancel (an explicit discard) still closes at once.
  Never block the backdrop outright or hand-roll a discard prompt.
  Never hand-wire backdrop close, `tabIndex`, or post-`showModal()` focus.
  The full contract, including promise-returning dialogs, is in [`CLAUDE.md`](../CLAUDE.md) § *Component architecture*.
- **Keyboard focus** — [`ui/focus.js`](../site/src/ui/focus.js): `keepFocus(root, render, fallback)` wraps any render that replaces controls, and puts focus back on the same control, else its neighbor, else `fallback()`.
  `moveFocus(el)` moves focus and shows a ring only if the control it came from showed one, so mouse users never see one.
  `isTextField(el)` says whether an element takes typing.
  `listTarget(key, items, current)` is the arrows, Home and End for a list, and `markInvalid(input, invalid)` sets `.invalid` and `aria-invalid` together.
- **Screen reader announcements** — [`ui/announce.js`](../site/src/ui/announce.js): `announce(kind, text)`, where `kind` is `results` or `error`.
  Never add a live region along with its text: it goes unread.
- **Icons** — [`ui/icons.js`](../site/src/ui/icons.js): `buildIconHTML(descriptor, name, seed)` renders a wordlist/publisher icon from its stored descriptor; `getWordlistIcon(wordlist)` is the usual call site.
  `buildEmojiIconHTML(emoji)` fits an emoji to a 16px box, the size of the SVG icons beside it; `buildToolLabelHTML` draws tool icons through it.
  Never store the generated markup.
- **Score badges** — [`model/score-display.js`](../site/src/model/score-display.js): `buildScoreBadgeHTML(score)` and `buildScoreCellHTML(wlEntry, showRaw)` — the cell builder draws `raw → rescored` when `showRaw` is set (the entry panel's provenance), and a faint em dash (`.score-none`) in place of the badge for a coined entry, the table's one "no value" placeholder.
- **Toasts** — [`ui/toasts.js`](../site/src/ui/toasts.js): `showToast`, `showActionToast`, `showUndoToast`, `showProgressToast`.
  `showProgressToast(msg)` says that slow work is under way: it appears after 300 ms and stays until you call the function it returns, so quick work never flashes it.
  Toasts are announced, stay up while hovered or focused, and give focus back when they go; Alt-U focuses the newest one's action, except from a text field on Apple platforms.
  `showNotice(id, msg, actionLabel, onAction)` looks the same but stays until `clearNotice(id)`, for a problem that lasts, such as edits that aren't being saved.
- **Ratings** — [`ui/rating.js`](../site/src/ui/rating.js): `buildThemeCellsHTML` for the thumbs, tags and clue on a result, `paintRate` for their state, `buildFaceHTML` for a rating's icon and number alone, `clickRate` and `rateRows` to rate, and `buildDownFilterHTML` for the filter that hides what's rated down.
  `offerUndo` is the Undo toast that replaces the one before it, for actions people repeat quickly.
- **Tool tips** — [`ui/tool-tip.js`](../site/src/ui/tool-tip.js): `ToolTip`, the hover card explaining a tool, on stack-row names and favorites, with Add on a favorite, the Favorite star, and Invert results or the ⇄ switch.
  `buildToolInfoHTML(slug, { action, descId })` ([`ui/tool-index.js`](../site/src/ui/tool-index.js)) fills both it and the index's card: description, examples, and buttons, styled by `.tool-info`.
- **Control tips** — [`ui/control-tip.js`](../site/src/ui/control-tip.js): `buildTipAttrs(text, key)` gives a control a tooltip of a few words, with its shortcut drawn as a key.
  It shows on hover and keyboard focus, and stays away while the control's menu is open or when it would only repeat the control's label.
  The control still needs its own accessible name.
- **Entry peek** — [`ui/entry-peek.js`](../site/src/ui/entry-peek.js): `EntryPeek` shows the whole of a cut-off `.atom-entry` in `.entries-table-rows` on hover, in place and with its highlights.
  It finds the cells itself, so a new row shape needs only that class.
- **Text** — [`core/util.js`](../site/src/core/util.js): `esc` (escape for interpolation into HTML — use it on every interpolated value), `pluralize`, `plural`, `timeAgo`, `formatBytes`, `buildHelpHTML`.

## Shared CSS vocabulary

Classes emitted by the builders above.
If you're styling one of these, the rule already exists — extend it rather than declaring a parallel one.

| Class | Comes from |
| --- | --- |
| `.seg-ctrl`, `.seg-btn` | `buildSegCtrlHTML` |
| `.split-btn`, `.split-btn-main`, `.split-btn-arrow`, `.split-btn-menu`, `.split-btn-menu-header` | `buildSplitBtn`, `buildMoreMenuHTML` |
| `.more-menu-btn`, `.more-menu-caret` | `buildMoreMenuHTML` |
| `.bar-btn` | Nothing: put it on a `<button>` that sits on a toolbar. Borderless, fills on hover and while `aria-expanded="true"`. The wordlist selector, the Tools button, the favorites, and the theme button use it. |
| `.rate` | `buildThemeCellsHTML` ([`ui/rating.js`](../site/src/ui/rating.js)) |
| `.choice-arrow`, `.choice-menu` | `buildChoiceArrowHTML`, `toggleChoiceMenu` |
| `.badge` | `buildBadgeHTML` |
| `.clearable-input`, `.clear-btn` | `buildClearableInputHTML` |
| `.range-filter`, `.length-range-off` | `buildScoreRangeInputHTML`, `buildLengthRangeInputHTML` (`boot.js`) — the stats bar's two range boxes. `.range-filter` carries the shared width/mono/invalid styling **and** is what the stats-bar overflow guard measures, so a third range box must have it or it will overlap the Share control instead of collapsing the histogram. Each box also carries an unstyled per-box hook (`.score-range-label`, `.length-range-label`) that JS and the specs select on. |
| `.of-flags`, `.of-flag`, `.of-case`, `.of-case-label` | `buildOutputFormatControlsHTML` |
| `.tool-row-param` | `buildParamHTML` |
| `.url-input-wrap`, `.url-input` | `buildUrlInputHTML` |
| `.edit-hint` | `buildEditHintHTML` |
| `.icon-trash` | `buildTrashIconHTML` |
| `.drag-handle` | `buildDragHandleHTML` |
| `.drag-ghost-layer`, `.drag-ghost`, `.drop-line` | `makeReorderable` |
| `.popup-help` | `PopupHelp` |
| `.score-badge` | `buildScoreBadgeHTML` |
| `.score-none` | `buildScoreCellHTML` |
| `.wordlist-icon` | `buildIconHTML` |
| `.toast` | `showToast` |
| `.notice` | `showNotice` |

And the element-level chrome, which means a plain `<button>` or `<input>` needs no styling of its own:

| Selector | What it already covers |
| --- | --- |
| `button` | Padding, radius, border, hover, `:disabled`. Variants: `button.primary` (accent fill), `button.danger` (red fill). |
| `input`, `select`, `textarea` | Shared field chrome and focus ring. Checkboxes, radios, and ranges are deliberately excluded. |
| `.sr-only` | Visually hidden, still read by screen readers. |
| `.menu-header`, `.menu-list` | Popup-menu scaffolding, shared by the score picker and the sort menu. |
| `.dialog-actions` | Right-aligned button row at the foot of a dialog. |
| `.shake` | One-shot shake, for rejecting invalid input. |
| `.no-rules` | The muted italic "nothing here yet" line. |
| `.skeleton-bar` | Shimmering placeholder bar for content still in flight; give it a width at the call site. Honors `prefers-reduced-motion`. Used by the group-chain rows, the update summary, and the entry panel's "Appears in". |

`app.css` is divided into banner-delimited sections (see [`style.md`](style.md#banner-comments)); skimming those headings is the fastest way to find where a family of rules lives.
