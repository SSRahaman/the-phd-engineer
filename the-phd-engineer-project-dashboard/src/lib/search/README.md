# `src/lib/search/` — one search across the workspace

**What this folder is.** The rules of the workspace search: how text is made comparable, how a
query is read, which items match, in which order, and which part of an item is shown. The design
is `docs/designs/search.md`; this README is the map.

| File | What it holds |
|---|---|
| `text.ts` | `fold()` (case and accents removed, per character), `foldWithMap()` (the way back from a match to the original characters), `plain()` (stored content as safe plain text), `parseQuery()` (a bounded query) |
| `rank.ts` | The kinds, `prepare()` (fold once, when the text is read), `score()` and `rank()`: the five ranking rules and their weights |
| `snippet.ts` | `snippet()` (the text around the first match) and `highlight()` (a title with its matches): text plus ranges, never markup |

All three are pure: no store, no network, no clock. `test/searchRank.test.ts` holds every rule,
and each was broken once on purpose to see a test fail (57 of 57).

**Rules to keep.**

- **Folding is per character.** A string folds to the folds of its characters. That is what lets
  a highlight land on the right original characters. Do not swap in a whole-string
  `toLowerCase()`: it treats a final Greek sigma differently and marks drift by one.
- **An excerpt is `{ text, ranges }`.** Whoever shows it renders text and wraps the ranges
  itself. Never build HTML from an excerpt on the server.
- **`plain()` is the only way stored content enters search.** It removes tags, control
  characters and direction overrides, and it reads at most six times its limit.
- **The query is bounded once, in `parseQuery()`**: 200 characters, 8 words, 64 characters a
  word. The cost of a search is then (items) x (words), both capped.
- **The order is total.** Score, then newest, then title, kind, id. A new tie-break goes at the
  end, or paging reshuffles.

**Not here yet** (design §9): reading the workspace's text from the store, the route, Claude's
tool, the palette.
