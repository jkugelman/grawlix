# Tools

One place to see every tool — shipped and planned — with what the tool index shows (icon, name, short description, first example) and current implementation status.
Edit categories and rearrange freely; this file is the working list.
Eventually folds back into [`design.md`](design.md#tool-index--stack), so it sits at the top level of `docs/` rather than under `planned/` despite being a mix.

Source material: shipped catalog lives in `TOOLS` in [`site/src/engine/tools.js`](../site/src/engine/tools.js) (assembled from the per-tool files in [`site/src/engine/tools/`](../site/src/engine/tools/)); planned items come from [`planned/tools.md`](planned/tools.md) (catalog + capability families) and [`wordlisted.md`](wordlisted.md) (Wordlisted's search modes, the reference inspiration).

**Status** — `✓` = shipped.
Blank = planned.
`TBD` in any field = not yet specified; fill in when the design firms up.
**Phonetics** loads the CMU Pronouncing Dictionary at runtime — the worker fetches and caches it on first use (no bundling); Rhymes, Assonance, Consonance, Phone search, Stress shift, and Spoonerisms ship, the rest are planned.
**Thesaurus** is gated on bundling a semantic dataset — WordNet (preferred) ahead of Roget's Thesaurus (XML): WordNet is permissively licensed, ships structured synonym/antonym/hypernym relations, and the same dataset can back a prospective morphology layer — see [`planned/tools.md`](planned/tools.md#capability-families) for the family rationale.
Tool lists in those two categories are provisional.

Rows are in display order: the index lists categories as `TOOL_CATEGORIES` orders them and each category's tools as `TOOLS` does.
Each shipped tool's full examples are in its own file, in the markup [`engine/tool-examples.js`](../site/src/engine/tool-examples.js) describes, and [`tool-examples.test.js`](../tests/unit/tool-examples.test.js) runs the tool on every one to check that it finds the result with those highlights.

| Status | Category | Tool | Description | Example |
|---|---|---|---|---|
| ✓ | Patterns | 🔍 Search | Search (and replace) with wildcards | un*ed → runs ragged |
| ✓ | Patterns | 🔮 Regex | Search (and replace) with regular expressions | un.+ed → run ragged |
| ✓ | Patterns | 🛶 Umiaq | Advanced search with variables and constraints | AB;BA → age out · outage |
| ✓ | Phonetics | 📱 Phone search | Search (and replace) by sound | knee → honey |
| ✓ | Phonetics | 🎵 Rhymes | Rhyming words and phrases | rhyme → climb |
| ✓ | Phonetics | 🥄 Spoonerisms | Entries that trade their opening sounds | light rain · right lane |
| ✓ | Phonetics | 👄 Assonance | Same vowel sounds in order | outhouse → brown cow |
| ✓ | Phonetics | 👅 Consonance | Same consonant sounds in order | carrot cake → karate kick |
| ✓ | Phonetics | 😅 Stress shift | Same sounds, stress on another syllable | into it · intuit |
|   | Phonetics | 🔊 Phonetic substitution | Swap one phoneme for another across the wordlist | TBD |
| ✓ | Same letters | 🔀 Anagrams | Same letters, rearranged | elvis → lives |
| ✓ | Same letters | 🏦 Letter bank | Only the given letters, each at least once | hardest → Death Star |
| ✓ | Same letters | 🔡 Restricted alphabet | Uses only the given letters | spot → stoop |
| ✓ | Same letters | 🧱 Scrabble | Can be spelled with the given tiles | Scrabble → clabber |
|   | Same letters | 🤏 Almost anagram | Anagrams within *n* letter edits | TBD |
|   | Same letters | 🐝 Spelling bee | Made from a restricted alphabet, must include the center letter | TBD |
|   | Same letters | ❗ Required letters | Contains every given letter (in any order) | TBD |
| ✓ | Hidden words | 🫥 Hidden anagram | Anagrams hidden inside longer words | inside → windiest |
| ✓ | Hidden words | 🦘 Kangaroos | Words containing the input spread out | kanga → milk and sugar |
| ✓ | Hidden words | 🍼 Joeys | Words contained in the input spread out | major key → joey |
| ✓ | Hidden words | 📖 Bookends | Word split across both ends | book → Babadook |
| ✓ | Hidden words | 🎯 Dead center | Input sits at the exact center of a longer word | dead → Maude Adams |
| ✓ | Hidden words | 🐮 Interrupting letter | Words containing the input with one extra letter inside it | pig → Olympic gold |
| ✓ | Hidden words | 🦎 Changed letter | Words containing the input with one letter changed | texas → not exactly |
| ✓ | Hidden words | 🧬 Weave | Two entries interwoven, each keeping its letter order | wallet + socks → wall sockets |
|   | Hidden words | 🪺 Nested | One word inside another | mari(juan)a |
| ✓ | Phrases | 🔠 Initialisms | Starting letters spell a word | hot → Helen of Troy |
| ✓ | Phrases | 🌌 Space out | Guess at where spaces go in multi-word entries | spaceout → space out |
| ✓ | Phrases | 🥂 Double date | Two-word phrases where each word pairs with a partner | ball + chain → fast food |
| ✓ | Lookalikes | 👯 Twins | Curiously similar entries | jacuzzi → j'accuse |
| ✓ | Lookalikes | 🅱️ Same consonants | Same consonants in order; vowels may differ | pro sports → poor spirits |
| ✓ | Lookalikes | 🅰️ Same vowels | Same vowels in order; consonants may differ | outhouse → out of use |
| ✓ | Transforms | 🚌 Rebus | Squeeze a letter string into one rebus cell | I'm busy → I'm Ⓑy |
| ✓ | Transforms | 🍈 Head off | Remove letters from the front | stop that → top that |
| ✓ | Transforms | 🍑 Back off | Remove letters from the back | death stare → Death Star |
| ✓ | Transforms | ✂️ Remove string | Remove a string from anywhere in an entry | Xbox One → Boone |
| ✓ | Transforms | 🎈 Optional letters | Letters that can be dropped to leave another entry | hard ⓟass |
| ✓ | Transforms | 🥗 Caesar shift | Shift each letter by *n* | steeds → tuffet |
| ✓ | Transforms | 🔐 Cryptogram | Same letter-pattern shape | level → rotor |
|   | Transforms | 🪚 Side splitting | Remove both sides | if at all → fatal |
|   | Transforms | 🃏 Replace anything | Insert *with* in place of any deleted substring | TBD |
|   | Transforms | 🔀 Letter changes | Differs from input by exactly *n* single-letter substitutions | TBD |
|   | Transforms | 🔁 Letter swap | Swap two letters throughout | TBD |
| ✓ | Curiosities | 🪞 Palindromes | Read the same forwards and back | racecar |
| ✓ | Curiosities | ⬅️ Semordnilap | Reverse to get a different word | stressed ↔ desserts |
| ✓ | Curiosities | 🔂 Repeaters | Left and right halves are the same | hotshots |
| ✓ | Curiosities | 🦒 Neckouts | Left and right halves are anagrams | stuck one's neck out |
| ✓ | Curiosities | 1️⃣ Isograms | No repeated letters | cyberpunk |
| ✓ | Curiosities | 🌈 Supervocalics | Each of A E I O U exactly once | air quote |
| ✓ | Curiosities | 👩‍🎤 Monovocalics | Only one distinct vowel | and that's a wrap |
| ✓ | Curiosities | 📈 Alphabetical | Letters in alphabetical order | chintz |
| ✓ | Curiosities | 📉 Reverse alphabetical | Letters in reverse alphabetical order | spoofed |
|   | Thesaurus | 🤝 Synonyms | Words with similar meaning to a target | TBD |
|   | Thesaurus | ⚔️ Antonyms | Words opposite in meaning | TBD |
|   | Thesaurus | 🗂️ Category | Words in the same semantic category | TBD |
|   | Thesaurus | 🧠 Synonym kangaroo | Kangaroo whose joey is a synonym | TBD |

**Adding or renaming a tool.**
Give a new tool a `released` date, `YYYY-MM-DD`, the day it goes live; the index badges it as new for a month from then.
A new tool is revealed to every existing visitor on their next boot; never add its slug to `RETURNING_BASELINE`, which would hide it from visitors who predate the reveal ([`design.md`](design.md) § *The new-tools reveal*).
Renaming a slug reveals the tool again to everyone and breaks shared links that use it ([`design.md`](design.md) § *Stable links*).
