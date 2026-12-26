---
name: preview
description: Show a version of Grawlix in the user's browser, on the Mac and on a phone. Use when the user wants to see, try or look over changes - "/preview", "show me", "let me see it", "preview next". No argument shows what this session has changed, uncommitted edits included; `next` shows everything waiting to go live; a branch name shows that one piece of work, such as a cloud thread's. Also `compare`, `status` and `stop`.
---

# Preview

Shows a version of Grawlix in the browser.
The user cares about seeing the changes, not about servers, so keep ports, folders and worktrees out of what you tell them.

```
.claude/skills/preview/preview.js [ <version> ]
```

| Command | Shows |
| --- | --- |
| *(none)* | what this session has changed, uncommitted edits included |
| `next` | everything waiting to go live, the latest from GitHub |
| `<branch>` | one piece of work: the live folder if the branch is checked out on this machine, otherwise the latest pushed commit |
| `<path>` | the checkout in that folder |
| `compare [<version>]` | a second version at a second address, to put next to the first |
| `status` | nothing new; reports what is being shown |
| `stop [compare]` | nothing; stops both previews, or just the second |

With no argument, run it from the checkout you have been editing, or pass that checkout's path.

**Relay the script's three lines**: what is being shown, the Mac link and the phone link.
If it warns or fails, say so.
Don't check the page yourself afterward unless asked; the user is about to look at it.

## Iterating

- After an edit to what is being shown, tell the user to refresh.
  There is nothing to rerun.
- `next` and pushed branches are snapshots.
  Run the command again to get newer commits.
- **While the user is making quick visual tweaks, hold the full test suite until they're happy with the result.**
  Syntax-check each edit, then run the tests once at the end, before the work is merged.

## Good to know

- There is one address, and it switches to whatever was asked for last.
  The browser stores wordlists and settings per address, so they carry over.
  The `compare` address has its own, which start out as a new user's.
- Previews run the source files, not the minified bundle that goes live.
  CI tests the bundle.
- If another program is using the address, the script leaves it running and says so.
  Ask the user before stopping it.
- In a cloud session there is nothing to open.
  Push the branch and tell the user to run `/preview <branch>` on the Mac.
