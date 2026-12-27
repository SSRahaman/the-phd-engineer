# lib/codemap/engine/ — the code map's pure engine

The part of the code map that both the device and the dashboard run: the shared contract, canonical
JSON, the object cleaner, ranking, lexical search, the answers of the six MCP tools and the texts of
the map hooks. Design: `the-phd-engineer-project-dashboard/docs/designs/code-map.md` (group CM1).

**Pure.** No file system, no network, no process, no clock. Objects and arguments go in; objects
and text come out. The only import outside this folder is `node:crypto` (SHA-256). That is what
makes invariant 4 hold: the same snapshot answers the same query with the same text, byte for byte,
on the device and on the server.

## The copy rule

The engine is written only here. **The dashboard has no copy yet:** its side of the code map is not
built. When it is, `node scripts/sync-codemap-engine.mjs` (run in `the-phd-engineer/`) writes a copy to
`the-phd-engineer-project-dashboard/src/lib/codemap/engine/`. Each copied file starts with one
generated line (`// GENERATED from …`; this README gets it as an HTML comment), then the original
byte for byte. From then on a change here ships with the re-synced copy, and a test in the dashboard
(`codemapEngineCopy.test.ts`, still to be written) compares the two. `--check` writes nothing and
exits 1 when the copy is behind.
The script refuses (exit 2, nothing written) when there is no dashboard package beside this one, a
link on the way to the target, or a target file it did not generate.

The dashboard will import the `.mjs` files from TypeScript (`allowJs`) and take its types from
`index.d.ts` (import the types from `…/engine/index`, without an extension: TypeScript looks for
`index.d.mts` behind an `.mjs` path, not `index.d.ts`).

## Files

| File | Job |
|---|---|
| `contract.mjs`, `contract.d.ts` | The frozen contract (§19.3): `SCOPE_RE`, kinds, `how` values, row layouts, `LIMITS` (§10.5), budgets (§7.1), the §5.2 prior, seeds, lexical weights, `ENGINE_VERSION`. The `.d.ts` holds the object shapes (§10.2), `FileRecord` (§2.1) and the JSON answers (§14.4). |
| `canonical.mjs` | Canonical JSON (keys by UTF-16 code unit, integers only) and SHA-256 keys; shard count and placement; `chunkRows` (closes a chunk at 50,000 rows or 4 MB, whichever first). |
| `clean.mjs` | `cleanObject(data) → {ok, value} \| {ok: false, error}`: every object rebuilt field by field. An honest object is a fixed point; a changed one gets a new hash and the server refuses it. Also `cleanRecord`, `trimRecord` (the 256 KB record rule) and `int()`, which keeps `-1` where a field allows it. |
| `tools.mjs` | The six MCP tools with the design's exact descriptions, `toolListEntry` (the `tools/list` row with `_meta`), `checkArgs` (both servers refuse the same calls in the same words). |
| `names.mjs` | `CODE_NAME_RE`, `FW_NAME_RE`, per-kind token limits, paths, branches, `toShort`, name paths, `promptCandidates`. Imports nothing: the web hook inlines the block between the `@inline` markers (≤ 150 lines, tested). |
| `secrets.mjs` | Never-read files, `looksSecret`, `scrubProse`, `scrubLiterals`. Token shapes for names; the entropy rule only for prose and literals. |
| `rank.mjs` | The §5.2 ladder (`linkFile`), the prior (`specPrior`), PageRank with dangling mass to the seed, seeds, the rank split, edge caps. |
| `lexical.mjs` | BM25 over definitions (§6.4): field weights, exact-name and kind boosts, path penalties, three per file. Never fused with PageRank. |
| `snapshot.mjs` | `loadSnapshot` (bad rows skipped, indexes kept), on-demand records, refs and headings; `withOverlay` (hook-written records, applied only while their stamp matches); `assembleSnapshot` (records in, every §10.2 object out). |
| `query.mjs` | Every answer: `runTool` for the six tools, `runView` for the hosted views, and `answerSession`, `answerPrompt`, `answerSubagent`, `answerImpact` for the hooks. |
| `render.mjs` | The exact texts and the budgeted fill (§7). |
| `index.mjs`, `index.d.ts` | The public API and its types. |

## How CM2 and CM3 use it

```js
import { assembleSnapshot, loadSnapshot, withOverlay, runTool, answerSession, answerPrompt, answerImpact, cleanRecord } from "./engine/index.mjs";

// CM2 build step 6: records (extracted, with their local `r`) → objects → the store
const { manifestKey, objects } = assembleSnapshot({ scope: "repo", commit, branch, dirtyPaths, builtAt, agent, records, docs, recent });

// CM3: answer a tool locally
const snap = withOverlay(loadSnapshot({ manifest: manifestKey, get: (key) => store.read(key) }), overlays);
const { ok, text, json, error } = runTool("phd_find_symbol", snap, args, { project, source: "local" });

// CM3 hooks
answerSession(snap, { chars, dirty, touched }, { project, source: "local", note });
answerPrompt(snap, { prompt, shown, dirty, touched }, { project, source: "local" });
answerImpact(snap, { name, path, line });
```

The context (`project`, `source`, `device`, `now`, `note`, `dirty`) is the caller's: the engine
asks no clock and reads no state. `note` is a §7.7 text built with `staleNote` or `checkoutNote`.

## Choices made while building

Where the design was open or contradicted itself, the Verifier notes won, then the more specific
section. Each choice below is tested.

1. **Style names** (`s` rows). §15.3 says `CODE_NAME_RE` "for every name", but §2.1's own example is
   `--color-brand`, which it refuses. Style names use `STYLE_NAME_RE`: the code charset after an
   optional `--`, `.` or `#`. Their token check runs without that prefix, because `-` is part of the
   token shapes' left boundary and `--<token>` would otherwise pass.
2. **Graph file `flags`** (§10.2 names the column, not its bits): 1 generated, 2 style-only (never a
   ranking node), 4 Frappe core app (never a ranking node).
3. **`manifest.dirty`** is the exact count of uncommitted paths (an integer, not a boolean);
   `dirtyPaths` lists at most 500. `files.n` / `refs.n` are shard counts and must equal the number
   of keys.
4. **The ladder lives in the engine** (`linkFile`), not only in the builder: overlays must recompute
   a file's outgoing edges in memory, and two copies of §5.2 would drift. `assembleSnapshot` is in
   the engine for the same reason (CM2's builder calls it for step 6). Framework strings and SCIP
   links arrive pinned (`how` + `targets`). Weights per target: import / string / scip / unique give
   each target file the full `w_res`; dir and name split it per definition.
5. **Weights** are stored ×1000 and never as 0: an edge that exists weighs at least 1.
6. **Exactness kept, even where it reads oddly:** `Uses ({n}): ` keeps its trailing space;
   `definition(s)` and `{n} files` are literal; `{+dirty}` in §7.4 prints the literal `+dirty`
   (a brace with no variable inside is optional literal text, as elsewhere in the design).
7. **Prompt candidates:** the design's path regex lists `ts` before `tsx` (and `js` before `jsx`
   and `json`), so a bare `PeopleTab.tsx` matched as `PeopleTab.ts`. The regex text is unchanged;
   a bare match is finished to the end of its word. A sentence's full stop and parentheses that only
   wrap a path are dropped (`(group)` folders keep theirs). Path text is blanked before the
   identifier scan, so `src/lib/api.ts` does not also yield the name `api.ts`.
8. **STOPWORDS** holds only words of 8+ letters (about 400): the list is consulted only by the length ≥ 8
   rule, so shorter words could never change an answer, and the inlined block has to stay small.
   MISSING rows skip stop words even when backticked.
9. **READ rows'** `— used by {name}` is the definition in an EDIT file that references the READ
   definition (from the refs shard, in EDIT-row order). When that is not known, the suffix is left
   out rather than guessed.
10. **SessionStart headings.** "Working set" shows only when dirty or touched files are in the map.
    The second heading is `Most connected:` when anything seeds the rank (recent commits included),
    `Most central:` only when nothing does. A heading with no row under it is not printed. Rows
    within a file are in line order; files in the order of their best row.
11. **Parsed share** in the SessionStart header counts tree-sitter, JSON and SCIP files as parsed
    (only regex is "by pattern"), rounded down so 99.6% never shows as 100.
12. **Subagent truncation** uses the SessionStart tail (`… {k} more files ranked —
    phd_code_map(focus: "…")`); the design gives the primer no tail of its own but requires every
    cut to be said.
13. **Tool caps** other than `phd_code_map`: lines are dropped from the end and the last line says
    `… {n} more lines cut at {cap} characters — pass a smaller max or a path` (no text in the
    design).
14. **find_refs counts.** `same folder` includes uses inside the defining file (`local`), `import`
    includes `scip`, `name only` is `unique` + `name`. A top-level reference prints without
    `in {enclosing}`.
15. **Impact note count** joins the edges (exact) and the refs shard (lines): the shard keeps at
    most 200 occurrences per name, so counting from it alone under-reported.
16. **Tests that reach it:** test files with an edge into the file, or into a file that has an edge
    into it (two hops).
17. **The header** without a commit (a folder outside git) prints `@ no-git`; an upload with no
    device name prints `uploaded {age} ago`. Ages are `12s`, `5 min`, `3 h`, `2 d`.
18. **SymbolAnswer** gains an optional `otherKinds` for the §11.3 kind-miss text (the frozen shape
    had nowhere to carry it).
19. **Paths** also refuse a backslash (a separator on Windows) and hidden characters.
20. **The cleaner on signatures** never rewrites part of one: a signature with a credential shape,
    or a quoted literal that looks secret, becomes `…` whole. Partial rewriting is the extractor's
    job (`scrubLiterals`), so the server's pass stays a fixed point.
21. **Exact name boost** in lexical search compares case-insensitively (a query is typed by hand).
22. **Engine copy README** gets its generated line as an HTML comment (`<!-- GENERATED … -->`), so
    the Markdown still renders.
23. **Framework strings are pinned** (added with CM2's builder). A local `r` entry may carry a fourth
    element `"string"` and a fifth, the files its definition must be in: `[count, lines, member,
    "string", toPaths?]`. `assembleSnapshot` and `withOverlay` hand it to the ladder as `how:
    "string"` with those targets, so a Frappe dotted path, a DocType name or an IPC channel takes
    the §5.2 `string` rung (1.0). Without it the rung could not be reached from records at all.
    `r` never leaves the machine, so canonical output is unchanged.
24. **`toShort` finds the name without compiling a regex per call** (fixed with CM2's builder). A
    `u` regex with `\p{L}` cost about 0.4 ms to compile, once per definition: 2.8 s of a 3.4 s
    rebuild on this repository, and minutes at the 400,000-definition cap. The whole-word test is
    the same; 6,542 signatures compare equal before and after.

## Not here (later groups)

Reading files, git, the store, extraction and grammars (CM2); the `phd map` command, hooks, the local
MCP, uploads and the local text scan (CM3; `textMatchLines` renders its result); the dashboard copy,
routes and summaries (CM4).
