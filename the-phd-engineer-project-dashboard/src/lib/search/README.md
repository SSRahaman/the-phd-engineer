# `src/lib/search/` — one search across the workspace

**What this folder is.** The rules of the workspace search: how text is made comparable, how a
query is read, which items match, in which order, and which part of an item is shown. The design
is `docs/designs/search.md`; this README is the map.

| File | What it holds |
|---|---|
| `text.ts` | `fold()` (case and accents removed, per character), `foldWithMap()` (the way back from a match to the original characters), `plain()` (stored content as safe plain text), `parseQuery()` (a bounded query) |
| `words.ts` | `words()`: a body as the page shows it, without the signs of Markdown. Titles keep theirs, because a board and a list show them as typed. `<url>` is a word in both, and stays |
| `rank.ts` | The kinds with the words for them, `prepare()` (fold once, when the text is read), `score()` and `rank()`: the five ranking rules and their weights |
| `snippet.ts` | `snippet()` (the text around the first match) and `highlight()` (a title with its matches): text plus ranges, never markup |
| `sources.ts` | One function per kind: stored rows in, searchable items out (title, body, ref, the path it opens at). `fitBodies()` bounds one kind's memory |
| `corpus.ts` | The held text (server only): one bounded read per kind, kept two minutes, dropped when the live feed says that kind changed. `SEARCH_CAPS`, `sourcesDroppedBy()`, `searchCorpus()` |
| `answer.ts` | `readParams()` (the route's parameters, refused by NAME, never echoed) and `answer()` (rank, page, excerpts, counts) |
| `forModel.ts` | `searchForModel()`: the answer as Claude reads it from the `phd_search` tool. One line per hit with its ref or id and a link on this server, then which tool reads each kind |

`text.ts`, `words.ts`, `rank.ts`, `snippet.ts`, `sources.ts`, `answer.ts` and `forModel.ts` are pure: no store, no network,
no clock. `test/searchRank.test.ts` holds every ranking rule, and each was broken once on
purpose to see a test fail (57 of 57). `test/searchSources.test.ts` (pure) and
`test/searchApi.test.ts` (the real route over the in-memory store) hold the rest, the same way
(51 of 51). `test/searchMcp.test.ts` holds the tool, through the real MCP endpoint (29 of 29).

**How a search runs.** `GET /api/search` (`src/app/api/search/route.ts`): `guard(read)` →
`readParams` (a 400 before anything is read) → `searchCorpus({ only: kinds })` → `answer()`.
Claude's tool and the palette go through the same three calls.

**Rules to keep.**

- **Folding is per character.** A string folds to the folds of its characters. That is what lets
  a highlight land on the right original characters. Do not swap in a whole-string
  `toLowerCase()`: it treats a final Greek sigma differently and marks drift by one.
- **An excerpt is `{ text, ranges }`.** Whoever shows it renders text and wraps the ranges
  itself. Never build HTML from an excerpt on the server.
- **`plain()` is the only way stored content enters search.** It removes tags, control
  characters and direction overrides, and it reads at most six times its limit. A body goes through
  `words()`, which takes the signs of Markdown out first and then calls `plain()`. Markdown and titles
  reach `plain()` with `<` written as `&lt;`, so that it takes no word for a tag.
- **The query is bounded once, in `parseQuery()`**: 200 characters, 8 words, 64 characters a
  word. The cost of a search is then (items) x (words), both capped.
- **The order is total.** Score, then newest, then title, kind, id. A new tie-break goes at the
  end, or paging reshuffles.

- **A link leads to the thing itself** where it has an address of its own: a card, a page of documentation, a
  conversation, a skill. The others lead to the list they are in.
- **A link is built from ids, never from content.** `sources.ts` encodes every id it puts in a
  path. A repository address or a URL inside a note is searchable text and nothing more.
- **A new kind**: add it to `rank.ts` (the kinds), write its function in `sources.ts`, give it a
  cap and a source in `corpus.ts`, and say in `sourcesDroppedBy()` which live event drops it.
  If it is a table, add its read to `SEARCH_READS` in `store/rowStore.ts` with ONE order column
  and no filter.
- **The held text is never keyed by the query or by who asked.** Today every kind is readable
  by anyone with `read`. The day one is not, filter per caller AFTER the held text and before
  ranking (design §6).
- **A change drops; it never patches.** The held text for a kind is thrown away and read again.
  A read in flight when the change arrives is not kept, and text from before a change is never
  the fallback for a slow read. Both have a test; both were a real bug once in the draft.
- **Only what is published and not deleted.** Memory entries with a deletion time, a skill's
  waiting version, a skill that was never published: none of them enters the held text.
- **Nothing a failing source says is logged or sent.** Its name and the error's class, once.

- **`forModel.ts` names every reader it promises.** Its "To read one" lines are checked by a test
  against the real tool table: the tool exists, it only reads, and it has that argument. Rename a
  tool or an argument and that test says so.

**The palette** (Ctrl K) is not in this folder: it is part of the shell, in
`src/components/shell/` (`paletteModel.ts` decides, `CommandPalette.tsx` draws). It asks
`GET /api/search` and reads the answer with `readAnswer()`. It imports three things from here:
`isSearchKind`, `KIND_LABEL` and `fold`, from `rank.ts` and `text.ts`. Every page of the app loads those two
files, so what only the server needs stays out of them.
