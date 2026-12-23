# BUILD SPEC — Code reference map (`phd map`, map hooks, code-map MCP tools, Code → Map view)

Date: 2026-12-14. Status: ready to build. It follows `scratchpad/clouddocs/SPEC.md` (the cloud-docs build) and depends on that work for the shared files listed in §19.

**The user's request:** "make the app capable to map my code file refs so not need to read whole code base for claude, get all top git repo latest on it and built the app accordingly."

**Inputs this spec is built from:**
- `codemap/landscape.md`: 61 candidate repositories, ranked, with their licences.
- `codemap/read-1.md` … `read-5.md`: deep reads of 14 repositories.
- `codemap/SPIKE.md`: web-tree-sitter run on this user's own code, measured against the TypeScript checker.
- The agent at `the-phd-engineer/` and the dashboard at `the-phd-engineer-project-dashboard/`, read at HEAD 6d9bd87; every codebase statement re-checked read-only by the verifier at d05b51f and f7cc02a (the later commit adds `stacks/registry.json`, which §4.1 now cross-checks).

Rules for reading this spec:
- **Exact** means copy the text, value or shape as written.
- Line numbers in every output are **1-based**.
- "The agent" is `the-phd-engineer/` and "the dashboard" is `the-phd-engineer-project-dashboard/`.
- A tag in square brackets, such as [aider], names the project an idea comes from (§0.3).

---

## 0. Decision, evidence, sources

### 0.1 What gets built

1. **`phd map`** builds a code map for each scope on the machine that has the code. A scope is a repository, or one app of a Frappe bench. For every file the map records:
   - definitions: kind, name, line range, signature line and first doc line
   - references, as names with their lines
   - resolved imports
   - the component `.md` that documents the file

   Extraction uses web-tree-sitter (WASM, no native build), with a regex fallback for every language. Files are re-extracted only when their content changed, detected by git blob id or by mtime + size. The map lives in phd's cache folder and is never written into the project.
2. **Ranking.** Personalised PageRank over the file graph, seeded by:
   - the files and names in play: uncommitted files, files touched in the session, names and paths in the prompt
   - plus a lexical scorer for "what the prompt names"

   Output is plain text under a strict character budget.
3. **Hooks** inject the map:
   - SessionStart: a compact ranked map
   - UserPromptSubmit: `EDIT / READ / MISSING` lines for the code the prompt names, and nothing when the prompt names no code
   - SubagentStart: a primer
   - PostToolUse: re-extract an edited file, and note callers when a signature changed
   - git commits: a background refresh and upload
4. **Six MCP tools** with the same names and schemas everywhere: `phd_code_map`, `phd_find_symbol`, `phd_find_refs`, `phd_file_outline`, `phd_related_files`, `phd_code_search`.
   - The hosted MCP answers them from the uploaded map.
   - `phd mcp` answers them locally from the working tree when the code is on disk.
5. **The cloud copy.**
   - Storage: content-addressed shards in the bucket under `codemap/<projectId>/<scope>/`, plus one small Firestore summary document per scope.
   - What is uploaded: names, signature lines, doc first lines, locations and doc headings. Bodies are never uploaded.
   - Validation: the server checks each shard field by field, as `projectIndex.ts` does, and re-hashes it.
   - Who can use it: cloud sessions and claude.ai have no checkout, but can still query it.
6. **Dashboard: Code → Map.** A searchable list and outline view with:
   - symbol search
   - a file outline
   - related files
   - "explained in <doc>"

   **There is no graph picture.** The Mind map was removed (ADR-006) and is not coming back in any form.
7. **Rules for Claude:**
   - the SKILL.md working protocol
   - a standard SOP step
   - MCP instructions: consult the map first, read only the listed line ranges, and check references before changing a definition

### 0.2 Evidence (SPIKE.md, measured on this user's code)

| Fact | Number |
|---|---|
| web-tree-sitter 0.27.3 on Node 18.20.8 and 22.23.5 | works; no native build; 360 KB raw / 113 KB gzip; all 19 grammars load |
| Full extraction of the user's corpus (383 files, 2.3 MB) | 3,994 defs, 61,718 refs in 1.0–1.5 s; peak RSS 123–139 MB |
| Regex fallback on the same corpus | 0.28–0.33 s, 96–99 MB |
| Reference precision vs the TypeScript 6.0.2 checker: aider-style name-only | 68.3% |
| … + kind rule | 76.8% |
| … + local-binding filter (recommended) | **96.0% precision, 94.0% recall** |
| Regex, name-only / + kind rule | 55.6% / 64.8% |
| PageRank map overlap@20 with the checker's own graph (mean of 4 seeds) | spike graph with aider's ×10 prior on edges 16.5 (19/13/17/17); **the same graph with this spec's ×1.7 / ×0.5 / ×0.5 / ×0.1 prior 16.25 (18/14/16/17)**, re-run by the verifier; aider-naive 10.0; regex 14.25 |
| PageRank per prompt from cached tags | ~0.2 s (170 ms, most of it JSON read) |
| A no-index text scan (read-5, warm page cache) | phd repo (492 files, 3.4 MB): read 37 ms + scan 10 ms; gortex (8,728 files, 76 MB): read 421 ms + scan 208 ms. Under a second, so no persistent full-text index is needed; the 400 ms local budget (§11.3) covers repos up to roughly 20 MB |
| Grammar payload (15 grammar wasm + runtime), measured by the verifier | 28.3 MB raw, 2.4 MB gzip -9 |
| Claude Code limits | hook `additionalContext` cut at 10,000 chars per hook command; tool results over ~25,000 chars are moved out of context; MCP tool schemas may be deferred behind ToolSearch |

### 0.3 Where each idea comes from

| Tag | Project (licence) | What this spec takes | Reuse |
|---|---|---|---|
| [aider] | Aider-AI/aider (Apache-2.0) | tags.scm defs/refs; file graph with referencer→definer edges weighted `sqrt(nrefs)`; personalised PageRank; rank split onto (file, name); budgeted map; the "don't re-show chat files" rule | algorithm, re-implemented |
| [ripwire] | redhat-et/ripwire (Apache-2.0) | resolution ladder; softened name prior (×1.7 / ×0.5; ripwire applies it to the teleport vector, this spec applies it to edges as the spike did); dangling mass to the teleport vector; deterministic ties; "relatedness is lexical, importance is structural" (no fusion); `EDIT/READ/MISSING` locator lines; a gated prompt hook (1.5 s deadline, confident-only, skip >8 KB and harness events); subagent primer; never exit 2 | ideas, re-implemented |
| [codegraph] | colbymchenry/codegraph (MIT) | web-tree-sitter in Node; parse deadline through `progressCallback`; `tree.delete()`; worker recycling; `--liftoff-only` as an opt-in; `route`/`component` kinds; confidence vocabulary; opt-in git hooks in a marker block; `_meta: {"anthropic/alwaysLoad": true}`; tool answers capped near 25K chars; HIGH/MEDIUM prompt gate | ideas; MIT code may be adapted with notice |
| [repomix] | yamadashy/repomix (MIT) | `new Query(lang, src)` loading; a parse that never throws | ideas |
| [tree-sitter] | tree-sitter/tree-sitter (MIT) | tags capture conventions (`@definition.X`, `@reference.X`, `@doc`, `#strip!`, `#select-adjacent!`); 180-byte signature line cap; one tag per name; 0-based rows | conventions; vendored runtime |
| [CBM] | DeusData/codebase-memory-mcp (MIT) | freshness = HEAD + porcelain signature; baseline committed only after success (#937); "skipped" ≠ "deleted"; 2 s hook deadline (300 ms killed every cold start, #858); paged compact output; MEASURING_SAVINGS protocol | ideas |
| [CRG] | tirth8205/code-review-graph (MIT) | PostToolUse Edit/Write re-extract with the repo resolved from the file path; incremental from stored HEAD; dependents of a changed surface; TESTED_BY ("tests that reach it"); context-savings estimate | ideas |
| [claude-context] | zilliztech/claude-context (MIT) | content-hash incremental sync. Its flat Merkle that hashes every file each cycle is the pitfall avoided here: stat first, hash only on doubt | lesson |
| [Serena] | oraios/serena (GPL-3.0 app) | name-path grammar `Parent/name`, `/name`; "referencing symbols" grouped by the enclosing definition; answers shortened under a char limit | **ideas only, no code** |
| [cclsp] | ktnyt/cclsp (MIT) | look up by name + kind instead of positions; exact match first, then wider; a "no match of that kind, here are other kinds" note | ideas |
| [SCIP] | scip-code/scip (Apache-2.0) | optional precise overlay from `.scip` files the user produced (CM7) | schema field numbers |
| [probe] | probelabs/probe (licence ambiguous: `LICENSE` is Apache-2.0 text, `Cargo.toml` says MIT, `npm/package.json` says ISC) | local text scan widened to the enclosing definition; "merge first, budget last"; session dedup | **ideas only** |
| [semble] | MinishLab/semble (MIT) | routing symbol-like queries to lexical; definition boost; path penalties (tests ×0.3, `.d.ts` ×0.7); per-file saturation; savings log. Its semantic tier added only +0.006 NDCG, so none is built | ideas |
| [ast-grep-mcp] | ast-grep/ast-grep-mcp (MIT) | 1-based `path:start-end` ranges | convention |
| [spike] | this work (`codemap/SPIKE.md`, `spike/`) | grammar sources and pins; per-pattern query compile fallback; kind rule; local-binding filter; import pinning; Vue/Svelte through `includedRanges`; 39-line untar | own code, ported |

Ideas only, never code, queries or binaries: Serena (GPL), GitNexus (PolyForm NC), jcodemunch (non-commercial), aoci (FSL), toktoken and SocratiCode (AGPL), context-mode (ELv2), sdl-mcp, probe, universal-ctags (GPL; not called either).

### 0.4 Not built (and why)

- **A graph visualisation.** The user removed the Mind map (ADR-006).
- **An LSP daemon.** Cloud sessions cannot run one. A precomputed map is their only navigation [landscape].
- **Embeddings or a semantic tier.** +0.006 NDCG [semble].
- **SQLite, FTS5 or a persistent full-text index.** A scan costs 10–208 ms plus 37–421 ms of file reads on a warm cache [read-5]. The agent stays zero-dependency.
- **A filesystem watcher daemon.** Hooks, commits and `phd map` cover the triggers [codegraph's watcher is not needed].
- **Fusing BM25 and PageRank scores.** ripwire measured fusion worse than either alone for its task.
- **Running any code from a repository**, including indexers. SCIP files are read only when the user hands one in.

---

## 1. Terms and invariants

- **Scope.** The unit that is mapped and uploaded. Exactly one of:
  - `repo`: the linked checkout. For a monorepo with clouddocs parts, files are tagged with their part key.
  - `app.<name>`: one app of a Frappe bench. `<name>` matches `^[a-z][a-z0-9_]{0,62}$`.

  The regex `SCOPE_RE = /^(repo|app\.[a-z][a-z0-9_]{0,62})$/` lives in `engine/contract.mjs`.
- **Snapshot.** One build of a scope at a commit. It is a set of content-addressed objects listed by one manifest object (§10.2). The local cache and the cloud hold the **same object format**.
- **Paths** are POSIX and relative to the scope root. They have no leading `/`, no `.` or `..` segments and no `.git` segment, and are at most 512 chars.
- **Lines** are 1-based in every stored record and every output. tree-sitter rows (0-based) and SCIP ranges (0-based) are converted once, at extraction.

**Invariants (reviewers check each):**
1. phd never writes into the project for the map. The cache lives in `~/.config/phd/cache/codemap/`. The exceptions are opt-in git hook blocks (§8.5) and, in web sessions only, the committed hook script's own git-ignored `.phd/state/cloud.json` (`mapShown`, §12.5).
2. Bodies never leave the machine. Uploads carry only what §15.1 lists.
3. A hook never blocks, never exits non-zero, never prints partial JSON, never returns `permissionDecision`, and prints nothing when it is unsure [ripwire] [CBM].
4. The same snapshot answers the same query with the same text, byte for byte, on the device and on the server. There is one engine, copied (§19.3).
5. A failed or partial refresh never replaces the last good snapshot. The baseline is committed last [CBM #937].
6. Repository-derived strings rendered into hook text are sanitised (§15.3) and labelled as map data.

---

## 2. What is extracted per file

### 2.1 `FileRecord` (local `records/`; the cloud `files` shards carry it without `r`)

```jsonc
{
  "p": "src/lib/api.ts",          // path (§1)
  "l": "typescript",              // language id (§4)
  "t": "ts",                      // provenance: "ts" tree-sitter | "rx" regex | "json" (doctype/config JSON) | "scip" | "inline" (regex, re-parse pending)
  "n": 212,                       // line count
  "b": "9f2c…40 hex",             // git-style blob id of the working-tree bytes: sha1("blob " + size + "\0" + bytes); equals git's own blob id only when no eol/clean filter (.gitattributes text=auto, LFS) changes the bytes, so it is never compared with `git ls-files -s` output
  "pt": "web",                    // clouddocs part key, or null
  "err": 0,                       // tree-sitter only: % of bytes under ERROR nodes, 0–100
  "doc": { "p": "src/lib/README.md", "ln": 40, "h": "Request bodies" },   // component doc (§2.6) or null
  "imp": ["src/lib/auth/policy.ts"],      // resolved import targets, sorted, ≤ 500
  "ext": ["next/server", "react"],        // unresolved specifiers, package part only, sorted, ≤ 200
  "d": [                                  // definitions, in line order, ≤ 2,000
    // [name, kind, line, end, sig, doc, parent, flags, docLine]
    ["withBody", "function", 130, 158, "export async function withBody<T>(req: Request, max: number, fn: (b: T) => Promise<Response>)", "Read a JSON body under the cap, then call fn.", -1, 1, 47]
  ],
  "s": [ ["--color-brand", "css_var", 12] ],   // styles (§2.7): CSS/Tailwind/HTML files only, ≤ 2,000
  "r": { "maxBodyFor": [3, [131, 140, 152], 0] }  // LOCAL ONLY: name → [count, lines ≤ 20, member 0|1], ≤ 5,000 names
}
```

**`d` columns:**
- `parent` is the index of the enclosing definition in `d`, or `-1`.
- `flags` bits:
  - 0: exported or public
  - 1: member (method, field, property or constructor)
  - 2: framework-derived (§4.2)
  - 3: signature trimmed
- `docLine` is the line in `doc.p` where this name appears as a heading or a backticked token, or `0` (§2.6).

### 2.2 Kinds (`KINDS` in `engine/contract.mjs`; exact)

- **Code kinds:** `module namespace class interface trait struct enum type function method constructor field property constant variable macro component hook route page api doctype event ipc config`
- **Member kinds:** `method constructor field property`. These are used by the kind rule (§5.2).
- **Style kinds** appear only in `s`: `selector css_var keyframes layer utility token html_id custom_element`

Mapping from tree-sitter tags [tree-sitter]:

| tags.scm capture | Kind |
|---|---|
| `@definition.class` | `class`; becomes `struct` or `enum` when the node type says so (phd extras) |
| `@definition.interface` | `interface`; becomes `trait` for Rust |
| `@definition.function` | `function` |
| `@definition.method` | `method` |
| `@definition.module` | `module` |
| `@definition.macro` | `macro` |
| `@definition.constant` | `constant` |
| `@definition.type` | `type` |
| `@definition.field` | `field` |
| `@definition.property` | `property` |
| anything else | `variable`, when exported at top level; otherwise dropped |

Framework kinds come from §4.2.

### 2.3 Signature, short signature, doc line

- **`sig`** is the source line that holds the name, trimmed, at most **180 chars** [tree-sitter]. If cut, flag bit 3 is set. Swift rule [spike]: if a node starts more than 3 lines before its name, the name's line is used and the node's end is ignored for `end`.
  - **Body cut (all kinds).** When the definition's body starts on the `sig` line, the text is cut at the body start and nothing after it is kept: the body node's start column when tree-sitter gives one; otherwise (regex tier) the first `{` after the parameter list, a top-level `=>`, or for Python the `:` that closes the `def`/`class` header. So `function f(a) { return db.query("…") }` becomes `function f(a)` and a one-line arrow function keeps no body. Flag bit 3 is set.
  - For `constant`, `variable`, `field` and `property`: the text is cut before the first top-level ` = ` (or Go `:=`), unless the value starts a function, arrow function, class or object type (`function`, `(`…`) =>`, `async`, `class`, `{` in a type position). In that case the body cut above still applies. This way `const API_URL = "https://…"` becomes `const API_URL`, and `private apiKey = "sk-…"` becomes `private apiKey`.
  - **Literals.** Every string or template literal left in `sig` (default parameter values, decorator arguments, enum initialisers) is replaced by `"…"`. The one exception is a literal of at most 24 chars inside a `type`/`interface` definition (string-union members such as `"read" | "write"`) for which `looksSecret()` (§15.2) is false. Numbers are kept.
- **`short`** (graph `defs` table, hooks) is built from `sig`:
  1. drop leading `export|default|public|private|protected|internal|static|async|pub(\(crate\))?|fn|def|func|function|override|open|final|abstract` words
  2. keep from the name to the end of the parameter list
  3. drop parameter types after `:`, except for Go and Rust
  4. collapse whitespace
  5. cut to **60 chars** with `…`

  Examples: `withBody(req, max, fn)`; `maxBodyFor(pathname, method)`.
- **`doc`** is the first non-empty line of the documentation attached to the definition, at most **160 chars**, secret-scrubbed (§15.2).
  - Attached means:
    - the comment block directly above, with no blank line between: `/** */`, `///`, `//`, `#`, `--`
    - or the first statement docstring (Python)
  - `[tree-sitter]` `@doc` plus `#strip!` / `#select-adjacent!` semantics when the query provides them.
  - Comment markers are stripped.
  - Lines that are only decorators or annotations are skipped.

### 2.4 References and the local-binding filter [spike] [aider]

- A reference is an identifier occurrence captured by `@reference.*`, or by the phd identifier extras (`queries/ident-<lang>.scm`), that is **not** a definition name at that position.
- Two kinds of reference:
  - **member reference:** `x.name`, `x->name`, `X::name`, `x?.name`. Stored with `member = 1`.
  - **bare reference:** anything else.
- **Local-binding filter** (first-class languages: TS, TSX, JS, Python, Go, Rust, Java). A bare name bound inside a function in this file is dropped. The bindings are:
  - parameters
  - `let`, `const`, `var` and `:=` declarators
  - destructuring
  - `for`/`catch`/`with`/`except … as` bindings
  - comprehension variables
  - Rust `let` patterns
  - lambda parameters

  The binders come from phd-authored `queries/locals-<lang>.scm` (`@local.definition` within a `@local.scope`). Spike result: 26,654 references dropped, 5 true links lost.
- Second-class languages get no filter. Their name-only edges are weighted ×0.5 (§5.2).
- Per file: at most 5,000 distinct names and 20 stored lines per name. The count is exact.

### 2.5 Imports and file resolution (`lib/codemap/resolve.mjs`)

Import specifiers resolve to **real files**. `depgraph.mjs` `norm()` strips extensions, which is fine for its feature graph but wrong here, so this module has its own resolver and does not touch `depgraph.mjs`.

| Language | Rule |
|---|---|
| TS / JS / Vue / Svelte | 1. Relative specifiers: try the exact file, then `.ts .tsx .mts .cts .js .jsx .mjs .cjs .vue .svelte .d.ts`, then `/index.*`. 2. `tsconfig.json` / `jsconfig.json` `compilerOptions.paths` + `baseUrl`, following `extends` up to 3 levels, read as JSON with comments stripped. Falls back to `@/ → src/` when `src/` exists. 3. React Native platform files: `X.ios.tsx`, `X.android.tsx`, `X.native.tsx`, `X.web.tsx` all resolve from `./X`; all of them become targets. 4. Barrels: `export * from` and `export {a} from` are followed up to 3 hops to the defining file. 5. `import * as ns from "./m"` makes `ns.x` a reference to `x` in `m` (not a member reference). 6. `import {A as B}` makes `B` an alias of `A` [spike]. |
| Python | 1. `from .a import b`, `from pkg.mod import x` and `import pkg.mod` map to `pkg/mod.py` or `pkg/mod/__init__.py`, searched from the scope root, `src/`, and every folder that contains an `__init__.py` chain. 2. Frappe: `<app>.<module>…` maps to `<app>/<module>/…` (§4.2). 3. `__init__.py` re-exports: `from .x import y` is followed like a barrel. |
| Go | The `go.mod` module path plus the import path give a folder. Every `.go` file in that folder (not `_test.go`) is a target, as one package. |
| Rust | Use `lib/index/rustImports.mjs` (existing: `mod` tree, `use crate::`, `super::`, `self::`) to map to files. |
| Java / Kotlin | The `package a.b` + `import a.b.C` gives `**/a/b/C.(java\|kt)` within the scope, where the path suffix matches. Wildcard imports give the folder. |
| C# | `using A.B` gives every file whose `namespace` is `A.B`, as a namespace edge with weight 0.5. |
| Dart | `package:<pubspec name>/x.dart` maps to `lib/x.dart`. Relative imports resolve as relative paths. |
| Swift | No file imports. Resolution uses names only (§5.2). `import Module` with a Swift Package target maps to that target's folder (`Package.swift` `path:`, or `Sources/<Target>`), weight 0.5. |
| PHP | `composer.json` `autoload.psr-4`: `use A\B\C` maps to `<dir>/B/C.php`. `require`/`include` of literal paths. |
| Ruby | `require_relative`. Rails autoload: `Foo::BarBaz` maps to `app/**/foo/bar_baz.rb`. |
| C / C++ | `#include "x.h"` relative to the file, then to every include folder that holds the file (unique suffix match). `<x>` is skipped. Header and source pairs (`a.h` ↔ `a.c\|cc\|cpp`) are a "sibling" relation (§11.5), not an import. |

Each resolved import is stored once in `imp`. Unresolved specifiers keep only the package part in `ext`: `@scope/name`, `name`, the first segment of a dotted name. Specifiers that are relative (`./`, `../`), absolute (`/`, `C:\`), URLs (`scheme:`, `//`) or contain a space or a char outside `[A-Za-z0-9@._/+-]` are **never** stored in `ext` (they can carry home-directory paths or tokens in query strings); an unresolved one is only counted in the manifest's `stats.dropped`.

### 2.6 Component docs (`lib/codemap/docs.mjs`) [clouddocs A1]

The `.md` that explains a file is the first match of:
1. a sibling `<base>.md`, e.g. `PeopleTab.md` beside `PeopleTab.tsx`. Line 1; its first heading is the title.
2. the folder's `README.md`:
   - a heading (any level) that contains `<base>` or `<base>.<ext>` as a whole word, case-insensitive: that heading's line
   - otherwise, a line that contains `<base>.<ext>`: that line
3. the nearest ancestor `README.md` inside the scope. Line 1.
4. none (`doc: null`).

**Per-definition `docLine`:** in the chosen doc, the first heading whose text contains the name, or the first line containing `` `name` `` or `` `name(`` (backticked). Otherwise 0.

**Doc table:** every `.md` in the scope, at most 5,000. For each doc, the headings `[line, level, text ≤ 120]`, at most 200 per doc. Only headings are kept, no body text.

The doc paths match the clouddocs `code/<path>` mirror, so the UI and the tools can point at the cloud copy (§14).

### 2.7 Styles table (CSS, Tailwind, HTML: not graph nodes) [spike]

`globals.css` alone yields 894 selectors, so styles live in `s` and in the Map view's Styles filter. They never enter the ranking graph.

- **CSS / SCSS / Less:**
  - class and id selectors (each distinct, at most 2,000 per file): `selector`
  - custom property **names** (`--x`; never values): `css_var`
  - `@keyframes n`: `keyframes`
  - `@layer n`: `layer`
- **Tailwind:**
  - v3: `tailwind.config.{js,cjs,mjs,ts}` `theme` and `theme.extend` keys, read by a regex over the object text. The file is **never evaluated.** Keys such as `colors.brand` become `token`.
  - v4: `@theme { --color-brand: … }` gives names only (`token`). `@utility name` gives `utility`. `@apply a b` gives refs, stored in `r`.
- **HTML / Jinja / EJS / Handlebars:**
  - `id="x"`: `html_id`
  - `customElements.define('x-y')` in JS: `custom_element`
  - `<script src>` and `<link href>` that resolve to files: siblings (§11.5)
  - inline handler calls `onclick="fn()"`: refs

---

## 3. Parsers

### 3.1 Tier 1: web-tree-sitter in a worker process (`lib/codemap/pool.mjs`, `worker.mjs`, `extract/treesitter.mjs`)

- **Runtime:** vendored `web-tree-sitter.js` + `web-tree-sitter.wasm` 0.27.3 (MIT) [spike]. Loaded only inside the worker: never in a hook, never in the CLI parent.
- **Worker** [codegraph] [spike]:
  - Spawned with `child_process.fork(worker.mjs, [], {execArgv: [], serialization: "json"})`. `--liftoff-only` is added only when `PHD_MAP_LIFTOFF=1`, for the V8 Zone out-of-memory error; the spike did not reproduce it.
  - Grammars load lazily, one at a time, after the sha256 is checked against `grammars/pins.json`.
  - Each file:
    1. Read with `readRegular`.
    2. Parse with a 3 s budget: `parser.parse(text, null, {progressCallback: () => Date.now() > deadline})` returns `true` to cancel.
    3. Run the query.
    4. Call `tree.delete()` in `finally`. After a cancel, also call `parser.reset()`.
  - **Recycle** after 2,000 files or when `process.memoryUsage().rss > 600 MB`, because WASM memory never shrinks [spike].
  - **Parent watchdog:** 10 s per file. On timeout, a WASM exception or a crash: kill, respawn, and send that file to regex.
- **Query loading** [spike] [repomix]:
  - `new Query(language, source)`.
  - If compilation fails, split the source into top-level patterns (`splitPatterns`), compile each alone and drop the bad ones. The dropped patterns are counted in `phd map --stats`.
  - Query sources per language are listed in §3.3.
  - TS = official JS `tags.scm` + official TS `tags.scm` (concatenated; the TS file only adds patterns) + `js-extra.scm` + `ts-extra.scm`; TSX adds `jsx-extra.scm` (exactly as `spike/grammars.mjs` lines 75–76) [spike].
  - Captures are read through `roleOf`, which accepts both `@definition.X` / `@reference.X` and `@name` + `@doc` [tree-sitter].
- **Size caps:**
  - tree-sitter: ≤ 1,000,000 bytes per file.
  - Regex up to 1.5 MB (the same value as `MAX_PARSE_SIZE` in `walk.mjs`; that constant is module-private, so `LIMITS` in `engine/contract.mjs` repeats it and a test asserts the two agree by reading `walk.mjs` text).
  - Larger files: path only, with `t: "rx"` and empty `d`.
  - Minified or generated detection:
    - a line longer than 5,000 chars, or a mean line length above 300: path only
    - a `@generated` / `DO NOT EDIT` / `auto-generated` marker in the first 5 lines: definitions kept, path penalty ×0.2 (§6.4)
- **ERROR nodes:** if `err > 20`, also run regex on the file and add regex defs whose `(name, line)` is not already present [spike: Kotlin 18/45, C 32/60, Swift 8/25 files had ERROR nodes].
- **Vue / Svelte** [spike]: `<script>` / `<script setup>` blocks are found by regex. Each is parsed with the TS or JS grammar through `includedRanges`, so lines match the `.vue` file. `<template>` tags give component refs by regex (§4.2).

### 3.2 Tier 0: regex (`extract/regex.mjs`)

- A port of `spike/extract-regex.mjs`, which extends the `depgraph.mjs` import regexes.
- It runs for:
  - any language without a grammar
  - any file a worker failed on
  - `PHD_MAP_TIER=regex`
  - inline in hooks and in the local MCP when a single file must be refreshed in under 100 ms (`t: "inline"`)
- It uses the same `FileRecord` shape. It covers every extension in §4.1.
- References come from the identifier scan with a keyword stoplist per language. The kind rule applies; the local-binding filter does not.
- Measured: about 3.4–9× faster than tier 1 depending on the repo; definition recall 33–100% by language (Svelte 33%, C++ 39%, Vue 50%, Swift 53%, C 62%, the rest ≥ 63%); map overlap 14.25/20 [spike]. Low recall is why regex is the fallback, not the default.

### 3.3 Grammar and query supply (`lib/codemap/grammars/`, `lib/codemap/queries/`)

**Decision:** vendor every grammar used. There is no download at run time. This differs from the spike's suggestion to vendor 7 and fetch the rest:
- Offline machines (the Mac mini) and proxies (Node `fetch` ignores `HTTPS_PROXY`) make a run-time fetch a failure mode.
- A run-time fetch would also be a supply-chain path.

The cost is about 28.3 MB on disk (15 grammar wasm files + the runtime, measured) and about 2.4 MB gzip -9; git stores it compressed at roughly that size. `install.mjs` copies the whole package (minus `test`, `node_modules`, `.git`) into `~/.claude/skills/the-phd-engineer/`, and `phd setup` points the hooks at that **installed** copy's `bin/cli.mjs`, so the detached `phd map --background` runs from there and needs the grammars: the 28 MB is copied on every `phd setup`. That is accepted; `phd doctor` reports the grammar folder size and the pin check for the installed copy (open item §20.2: share one grammar folder under `<cacheDir>` keyed by the pins hash).

| Lang id | File(s) | Source package (pinned by sha512 `dist.integrity`) | Licence | Query |
|---|---|---|---|---|
| typescript, tsx | `tree-sitter-typescript.wasm`, `tree-sitter-tsx.wasm` | `tree-sitter-typescript@0.23.2` | MIT | JS tags.scm + TS tags.scm + `js-extra.scm` + `ts-extra.scm` (TSX also `jsx-extra.scm`) |
| javascript | `tree-sitter-javascript.wasm` | `tree-sitter-javascript@0.25.0` | MIT | tags.scm + `js-extra.scm`, `js-only-extra.scm`, `jsx-extra.scm` |
| python | `tree-sitter-python.wasm` | `tree-sitter-python@0.25.0` | MIT | tags.scm + `python-extra.scm` |
| go | `tree-sitter-go.wasm` | `tree-sitter-go@0.25.0` | MIT | tags.scm + `ident-go.scm` (Go writes `#set-adjacent!`; accept both spellings) |
| rust | `tree-sitter-rust.wasm` | `tree-sitter-rust@0.24.0` | MIT | tags.scm + `ident-rust.scm` |
| java | `tree-sitter-java.wasm` | `tree-sitter-java@0.23.5` | MIT | tags.scm + `ident-java.scm` |
| c_sharp | `tree-sitter-c_sharp.wasm` | `tree-sitter-c-sharp@0.24.0` | MIT | tags.scm + `ident-c_sharp.scm` |
| cpp | `tree-sitter-cpp.wasm` | `tree-sitter-cpp@0.23.4` | MIT | tags.scm + `ident-cpp.scm` |
| c | `tree-sitter-c.wasm` | `tree-sitter-c@0.24.1` | MIT | tags.scm + `ident-c.scm` |
| php | `tree-sitter-php.wasm` | `tree-sitter-php@0.24.2` | MIT | tags.scm + `ident-php.scm` |
| ruby | `tree-sitter-ruby.wasm` | `tree-sitter-ruby@0.23.1` | MIT | tags.scm + `ident-ruby.scm` |
| kotlin | `tree-sitter-kotlin.wasm` | `@tree-sitter-grammars/tree-sitter-kotlin@1.1.0` | MIT | phd `kotlin.scm` + `ident-kotlin.scm` |
| swift | `tree-sitter-swift.wasm` | two sources: the wasm from `tree-sitter-wasm@2.0.5` (the official npm tarball ships no wasm); `queries/tags.scm` + `LICENSE` from `tree-sitter-swift@0.7.1` (alex-pinkus) | MIT (grammar), MIT (build) | official tags.scm + `ident-swift.scm` |
| dart | `tree-sitter-dart.wasm` | two sources: the wasm from `tree-sitter-wasm@2.0.5` (the official 1.0.0 wasm fails to load: legacy dylink); `LICENSE` from `tree-sitter-dart@1.0.0` | MIT text in the grammar's LICENSE (package.json says ISC; both permissive), MIT (build) | **phd-authored `dart.scm`** + `ident-dart.scm`. The 14-line `tags.scm` inside tree-sitter-wasm has no stated author or licence file, so it is not copied; `dart.scm` is written fresh from the grammar's node types (open item: write it, then re-check Dart recall) |

- **Not used:**
  - Vue, Svelte, CSS and HTML grammars: script blocks use TS/JS; styles use regex.
  - `tree-sitter-wasms` (Gregoor): 0/19 load.
  - `@cursorless/tree-sitter-wasms`: ABI-13 builds.
  - `@2h2d`: needs Node ≥ 22.19 [spike].
- **`scripts/vendor-grammars.mjs`** (maintainer-run, never at install or run time):
  1. Reads `grammars/pins.json`: `{runtime: {...}, grammars: {<id>: {sources: [{pkg, version, integrity, files: {"<path in tarball>": "<dest>"}}], license, licenseFile}}}`. `sources` is a list because Swift and Dart take the wasm from one package and the licence (and Swift's `tags.scm`) from another.
  2. Fetches the tarball from registry.npmjs.org.
  3. Verifies the SRI sha512, gunzips with `zlib` and untars with the 39-line reader (`spike/untar.mjs`).
  4. Extracts **only** the listed `*.wasm`, `queries/*.scm` and LICENSE files.
  5. Writes `sha256` per file into `pins.json`.

  It never runs a package script. For `tree-sitter-wasm@2.0.5` it also checks the per-file sigstore bundle shipped in the package; if that check is unavailable, it refuses to proceed.
- **Run-time check:** the worker refuses a wasm whose sha256 differs from `pins.json`. That language goes to regex, and `phd doctor` reports it.
- **Queries:** official `tags.scm` files are copied verbatim with their licence. phd-authored files live in `queries/`. The 17 spike files that the spike actually loads move here unchanged (`js-extra`, `js-only-extra`, `jsx-extra`, `ts-extra`, `python-extra`, `kotlin`, and `ident-` for c, c_sharp, cpp, dart, go, java, kotlin, php, ruby, rust, swift). The other 5 in `spike/queries/` (`css`, `html`, `sfc`, `kotlin-fwcd`, `ident-kotlin-fwcd`) are unused and are not copied. `locals-<lang>.scm` and `dart.scm` are new.

### 3.4 Optional precise overlay: SCIP (CM7, after the main build)

- `phd map --scip <file.scip>` imports an index the user produced themselves, for example with `scip-typescript` or `scip-python`.
- phd **never runs an indexer**.
- The reader is `spike4/scip-reader.mjs`: ~200 lines, a hand-written protobuf varint reader built from `scip.proto` field numbers, already fuzzed.
- SCIP definitions and references replace name-based edges for the files they cover. Those edges are marked `how: "scip"`.
- The overlay is dropped automatically when the file's blob no longer matches the commit the SCIP was built at.

---

## 4. Languages and frameworks

### 4.1 Matrix (the 16 stacks the user named, plus the stacks added under "if any left" [clouddocs A3])

Tier column:
- **T1** means first-class: tree-sitter with the local-binding filter.
- **T2** means tree-sitter without the filter, with name edges ×0.5.
- **S** means styles table only.

Every row also has the regex tier 0.

| Stack | Extensions / files | Tier | Framework rules (§4.2) | Known gaps |
|---|---|---|---|---|
| Frappe (Python + JS) | `.py`, `.js`, `doctype/*/*.json`, `hooks.py`, `patches.txt`, `.html` (Jinja, styles) | T1 | whitelisted APIs, DocTypes, form events, hooks config, dotted-path strings Python↔JS, `frappe.get_doc("DT")` | `frappe.get_attr` with computed strings |
| Next.js / TypeScript | `.ts .tsx .mts .cts` | T1 | `app/**/route.ts` methods, `page`/`layout` routes, `middleware`, `"use server"` actions, `pages/api` | `export *` beyond 3 hops |
| React Native | `.tsx .jsx` + platform suffixes | T1 | components (PascalCase returning JSX), hooks (`use[A-Z]`), platform file resolution | `StyleSheet.create` keys not mapped |
| Rust | `.rs` | T1 | impl/trait parents, `macro_rules!`, axum/actix route attributes, `#[tauri::command]` → `api` | macro-generated items |
| Python | `.py .pyi` | T1 | Flask/FastAPI/Litestar decorators, Django `path()` → `route`; `__all__` exports | dynamic imports |
| CSS | `.css .scss .sass .less` | S | selectors, `--vars`, keyframes, layers | — |
| Tailwind | `tailwind.config.*`, `@theme`, `@utility`, `@apply` | S | tokens and utilities | arbitrary values |
| HTML | `.html .htm` (+ `.jinja .j2 .ejs .hbs`) | S | ids, custom elements, `<script src>`, inline handlers | — |
| Java | `.java` | T1 | Spring `@GetMapping` etc. → `route`; Android `extends Activity\|Fragment` → `component` | reflection |
| Vanilla JS | `.js .mjs .cjs` | T1 | `module.exports = {a}` and `exports.a =` → exported defs; `window.x = function` → def; `getElementById('x')` → style ref | classic-script globals across files resolve only by unique name |
| Vue | `.vue` (script + template) | T1 (script) | component = file; template tags → refs; `defineStore('id')`; Nuxt auto-import by unique name | template expressions |
| Svelte / SvelteKit (added) | `.svelte` (script + markup), `src/routes/**/+page.svelte`, `+page.ts`, `+server.ts`, `+layout.svelte` | T1 (script) | component = file; markup tags → refs; SvelteKit `+server.(ts\|js)` exported `GET\|POST\|…` → `route`; `+page.svelte` → `page` named by URL (`(group)` removed) | markup expressions; regex-tier recall is 33%, so a missing grammar hurts most here |
| Angular (added) | `.ts` (+ `.html` templates, styles) | T1 | `@Component({selector})` class → `component`, plus the selector as a ref target for `<app-x>` in templates; `@Injectable` → `class`; `@NgModule`; router `{path: 'x', component: C}` → `route` `ANY /x` + ref `C` | template structural directives |
| Node back-ends (added): Express, Fastify, Koa, Hono, NestJS | `.ts .js .mjs .cjs` | T1 | `app\|router.(get\|post\|put\|patch\|delete\|all\|use)('/x', h)` → `route` + ref `h`; Fastify `fastify.route({method, url})`; NestJS `@Controller('x')` + `@Get('y')` → `route` `GET /x/y` | routes built from variables |
| Astro (added) | `.astro` (frontmatter + markup) | T1 (frontmatter) | the `---` frontmatter is parsed as TS through `includedRanges`; component = file; `src/pages/**` → `page` by URL; `src/pages/**/*.(ts\|js)` exported `GET\|POST` → `route` | markup expressions |
| Flutter / Dart | `.dart`, `pubspec.yaml` | T2 | `extends StatelessWidget\|StatefulWidget\|State<` → `component`; `GoRoute(path:)` → `route` | — |
| Swift | `.swift`, `Package.swift` | T2 | SwiftUI `struct X: View` → `component` | ERROR-node rate (8/25) |
| Electron | JS/TS + `electron` dependency | T1 | `ipcMain.handle\|on('ch')` → `ipc` def; `ipcRenderer.invoke\|send('ch')` → refs; `contextBridge.exposeInMainWorld('api')` → def `window.api` | — |
| C++ | `.cpp .cc .cxx .hpp .hh .hxx .h` | T2 | out-of-line `A::f` → parent `A`; header/source siblings | templates, macros (32/60 C files had ERROR nodes) |
| C# | `.cs` | T2 | `[HttpGet("x")]` and `app.MapGet("/x")` → `route`; `partial class` across files | — |
| Go | `.go`, `go.mod` | T1 | receiver → parent; `http.HandleFunc`, gin/echo/chi `r.GET("/x")` → `route` | — |
| PHP | `.php` | T2 | Laravel `Route::get('/x', [C::class,'m'])` → `route` + ref `C.m`; WordPress `add_action('h','fn')` → ref `fn` | — |
| Ruby | `.rb`, `config/routes.rb` | T2 | `get 'x', to: 'c#a'` → `route` + ref; `resources :x` → routes | metaprogramming |
| Kotlin | `.kt .kts` | T2 | `@Composable fun` → `component`; Ktor `get("/x")` → `route` | ERROR-node rate (18/45 files) |

C (`.c .h`) is mapped as part of C++ projects.

Django, FastAPI, Flask and Litestar sit in the Python row; Laravel in PHP; Rails in Ruby; Nuxt in Vue; Spring in Java; Kotlin/Android in Kotlin; .NET in C#. **Zig** (a bundled skill) has no grammar here and its extensions are not listed, so it is **not mapped** (open, §20.2). Markdown (`.md`) is listed by §8.3 only for the doc table (§2.6); it never gets a `FileRecord`.

**Cross-check with the stack registry.** The agent's `stacks/registry.json` (`lib/stacksRegistry.mjs`, added after this spec was first written; read-only here) lists every stack phd supports. Each registry stack must be either covered by a row above or named here as not mapped: Tauri (covered: Rust row `#[tauri::command]` + the JS/TS front end), Qt (C++ row; `.qml` not mapped), Unity (C# row; no `MonoBehaviour` rule), Zig (not mapped), Terraform, Kubernetes and the database stacks (not code-mapped). `codemap-extract.test.mjs` reads the registry ids and fails when a new id is in neither list, so a stack added later cannot be silently unmapped.

**Unknown extensions** are not mapped. They appear only in the index tree (`lib/index`).

### 4.2 Framework rules (`extract/frameworks.mjs`; run after tags, on the same source text)

Each rule produces definitions with flag bit 2 set, and/or references. Every string-derived name (definition or reference) must pass `FW_NAME_RE` (§15.3): tokens from the name charset joined by **single** inner spaces (at most 8 tokens in the regex, tightened per kind in §15.3: 2 for routes and pages, 6 for DocType names), at most 200 chars, no leading, trailing or double spaces. Any other string is ignored, so free text never becomes a name. The spaces are needed: a route name is `METHOD /path` (method in capitals, or `ANY`), a layout page is `layout /x`, middleware is `ANY middleware`, and Frappe DocTypes are named like `Sales Invoice` or `Purchase Taxes and Charges Template` (5 tokens). Names from tags (§2.2) never contain a space and use `CODE_NAME_RE`.

**Next.js** (detected by `next` in package.json):
- `app/**/route.(ts|js)`: each exported `GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS` becomes `route` named `GET /api/projects/[id]/index`. The URL is the folder path with `(group)` and `@slot` segments removed.
- `app/**/page.(tsx|jsx|ts|js)` default export: `page` named by URL. `layout.*`: `page` named `layout <URL>`.
- `pages/api/**`: `route` `ANY /api/…`. `pages/**`: `page`.
- `middleware.(ts|js)`: `route` `ANY middleware`.
- A file or function with `"use server"`: exported functions become `api` (server actions).

**React and React Native:**
- A PascalCase function or const whose body contains JSX (a tree-sitter `jsx_*` node, or regex `<[A-Z]`) becomes `component`.
- `use[A-Z]\w*` functions become `hook`.
- JSX `<Foo>` becomes a bare ref `Foo`.

**Frappe** (an app folder with `hooks.py`, or bench context from `lib/index/frappe.mjs`):
- `@frappe.whitelist(...)` functions become `api` named by dotted path `<app>.<module path>.<func>`. The signature keeps `allow_guest=True` when present.
- `<module>/doctype/<dt>/<dt>.json` is read with a key whitelist only: `name`, `module`, `istable`, `issingle`, `is_submittable`, and `fields[].fieldname/fieldtype/options` (≤ 300). It gives:
  - `doctype` named by the DocType name
  - `field` children named `<DocType>.<fieldname>`
  - `sig`: `DocType "<name>" (module <m>; <n> fields{; child table}{; single}{; submittable})`
  - No other values are read.
- `frappe.ui.form.on("DT", {refresh(frm){…}, field(frm){…}})` gives an `event` named `DT.refresh`, `DT.field`.
- `hooks.py` top-level assignments (`doc_events`, `scheduler_events`, `override_whitelisted_methods`, `fixtures`, `app_include_js`, …) give `config` named by the key.
  - **Dotted-path strings** in hooks.py values, `patches.txt` lines, `frappe.call("a.b.c")`, `frappe.call({method: "a.b.c"})`, `frm.call("m")` (with the DocType controller) and `frappe.get_attr("a.b.c")` become refs to the dotted name. They resolve to the Python def at that module path (`how: "string"`, weight 1.0). This is the Python↔JS link Frappe code depends on.
  - `frappe.get_doc("DT"…)`, `frappe.new_doc("DT")`, `frappe.get_all("DT"…)`, `frappe.db.get_value("DT"…)` and `Link` field `options` become refs to the `doctype` def.

**Electron, Vue, Svelte/SvelteKit, Angular, Node back-ends, Astro, Dart, Swift, Kotlin, Java, C#, Go, PHP, Ruby, Python, Rust:** as in the §4.1 matrix. Each rule is one function with its own unit test and fixture.

**Vue / Svelte / Astro:**
- The component def is the PascalCase basename, kind `component`, at the line of the first `<template>` or `<script>` (Svelte: the first `<script>` or line 1; Astro: line 1).
- Template refs: `<FooBar` and `<foo-bar` (converted to `FooBar`) become bare refs.

---

## 5. Resolution and the graph (`lib/codemap/resolve.mjs` builds; `engine/rank.mjs` ranks)

### 5.1 Nodes

- Nodes are the files in the scope that have at least one definition or reference, excluding style-only files (§2.7).
- Files are sorted by path. A node's index is its position in that order. This sorting is what makes the graph deterministic.

### 5.2 Edges: from the referencing file F to the defining file G

For each name `n` that F references with count `c` (members and bare names separately), the candidates are D = the definitions named `n` in the scope.

1. **Kind rule** [spike]:
   - A member reference matches only member kinds (§2.2).
   - A bare reference matches only non-member kinds.
   - If no candidate survives, the reference is dropped.
2. **Resolution ladder** [ripwire, with the spike's measured values]. The first rule that applies wins:

| `how` | Condition | Weight `w_res` | Targets |
|---|---|---|---|
| `scip` | a SCIP occurrence links it (CM7) | 1.0 | that def |
| `import` | F imports `n` (named import, alias, namespace member, barrel-followed) from G, and G defines `n` | 1.0 | G only |
| `string` | Frappe dotted path, IPC channel, route string (§4.2) | 1.0 | the matching def |
| `local` | F itself defines `n` | no edge; counts as a local use | — |
| `dir` | ≥ 1 candidate in F's folder | 0.5 / k (k = candidates there) | those |
| `unique` | \|D\| = 1 | 0.5 | that def |
| `name` | 2 ≤ \|D\| ≤ 16 | 0.25 / \|D\| | all |
| declined | \|D\| > 16 | — | none |

3. **Edge weight:** `w(F→G) += sqrt(c) × w_res × spec(n) × m`, where:
   - `m` = 0.5 for member references [spike]
   - `m` = 0.5 for second-class languages on `dir`, `unique` and `name` edges
   - `m` = 1 otherwise

   **`spec(n)`** is the softened name prior [ripwire]:
   - ×1.7 when `n.length ≥ 8` and the name is camelCase, PascalCase with 2+ humps, or snake_case
   - ×0.5 when `n` starts with `_`
   - ×0.5 when more than 5 files define `n`, **except** for `import` / `string` / `scip` edges
   - ×0.1 when 16 or more files define `n`

   These multiply.

   Aider's ×10 regressed ripwire's recall@20 from 30.3% to 21.9%. The CM1 test bench (§17.1) re-runs the spike's overlap@20 check on the dashboard corpus with ×1.7 and with ×10. **×1.7 ships unless ×10 beats it by ≥ 1.0 mean overlap.** The verifier re-ran the spike (`spike/verify-repomap.mjs`, a copy of `repomap.mjs` with the prior as env multipliers): the published 16.5 was measured with aider's ×10 on edges (19/13/17/17); these exact ×1.7 / ×0.5 / ×0.5 / ×0.1 rules give 16.25 (18/14/16/17). ×1.7 ships on the current evidence; CM1's bench repeats it on the dashboard corpus.
4. Each edge keeps the list of target definitions it feeds (≤ 16) and its strongest `how`.
5. **Caps:** ≤ 400,000 edges per snapshot. Above the cap, the lowest-weight edges are dropped first and the drop is counted in `stats`.

### 5.3 Other relations (not ranking edges; used by `phd_related_files` and the Map view)

- **siblings:**
  - same folder and same base name across `.tsx/.ts/.md/.module.css/.test.*/.spec.*/.stories.*`
  - `a.h` ↔ `a.cpp`
  - DocType `dt.json` ↔ `dt.py` ↔ `dt.js`
  - HTML ↔ `<script src>` / `<link href>`
- **tests that reach it** [CRG TESTED_BY]: files on a test path (§6.4) with an edge into the file or into a file it imports (depth ≤ 2).

---

## 6. Ranking (`engine/rank.mjs`, `engine/lexical.mjs`)

### 6.1 Personalised PageRank [aider] [ripwire]

```text
input: n nodes, edges (from, to, w) sorted by (from, to); teleport vector p (sums to 1)
out[i] = Σ w over edges from i
r = p
repeat up to 100 times:
  next = 0
  dangling = Σ r[i] where out[i] = 0
  for each edge e in order: next[e.to] += 0.85 · r[e.from] · e.w / out[e.from]
  for each i: next[i] += (0.85 · dangling + 0.15) · p[i]
  stop when Σ |next[i] − r[i]| < 1e-6
  r = next
```

- Dangling mass goes to `p`, not to a uniform vector [ripwire].
- Floats are summed in the fixed edge order, so results are identical across runs and machines (Float64).
- With an empty seed set, `p` is uniform. This gives the global rank, which is stored in the graph (`rankMicro` = `round(r × 1e9)`).

### 6.2 Seeds (the vector `p` before normalising)

| Seed | Weight |
|---|---|
| A path named in the prompt or in `focus` | 50 [aider chat files] |
| Files defining a name mentioned in the prompt or in `focus` | 10, split over the definers [aider] |
| Uncommitted files (porcelain, in scope) | 1.0 each |
| Files edited in this session (hook state `touched`, §12.4) | 1.0 each |
| Files changed in the last 5 commits on HEAD (recorded at refresh) | 0.7^i for commit i = 0…4 |
| Files under the cwd's part folder, when cwd is inside a part | 0.3, split |
| `focus` free text: the top 10 files from lexical search (§6.4) | 5 × normalised score |

### 6.3 From file rank to definition score [aider]

- For each edge `F→G` and each target definition `d` on it: `score(d) += r[F] × w(F→G)/out[F] / |targets(edge)|`.
- Definitions in seed files also get `score += r[F] × 0.1 / defs(F)`, with exported definitions counted twice. This feeds the "Working set" block.
- **Order:** score descending, then path ascending, then line ascending [ripwire deterministic ties].

### 6.4 Lexical scorer (EDIT lines, `phd_code_search`, `focus` free text) [semble] [codegraph]

- **BM25** (k1 1.2, b 0.75) over one document per definition. Fields and weights:
  - name segments, split on camelCase, PascalCase, snake_case and kebab-case and lowercased: ×20 (codegraph's `name_segment_vocab` idea)
  - `parent.name`: ×5
  - path segments: ×3
  - signature tokens: ×2
  - doc line: ×1
- **Boosts:**
  - exact name equal to a query token: ×3
  - kinds `class component route api doctype function`: ×1.2 [semble definition boost]
- **Path penalties** [semble]:
  - `test/ tests/ __tests__/ spec/ *.test.* *.spec.* *_test.*`: ×0.3
  - `examples/ fixtures/ samples/ demo/`: ×0.3
  - `*.d.ts`: ×0.7
  - generated or vendored (`vendor/ third_party/ generated/ *.gen.* *.pb.*`, or the marker in §3.1): ×0.2
- **Saturation:** at most 3 results per file in any list [semble].
- **No fusion with PageRank** [ripwire: co-change recall@5 was BM25 40.3% vs PageRank 3.8%; fusion was worse]. Lexical results answer "what is named". PageRank answers "what it depends on".

---

## 7. Rendering and budgets (exact texts; `engine/render.mjs`)

### 7.1 Budgets

| Output | Budget | Override |
|---|---|---|
| SessionStart map | **4,000 chars** | `PHD_MAP_SESSION_CHARS` (0 = off, max 9,000) |
| UserPromptSubmit focus | **1,000 chars and ≤ 8 rows** | `PHD_MAP_PROMPT=off` |
| SubagentStart primer | **1,500 chars** | `PHD_MAP_SUBAGENT=off` |
| PostToolUse impact note | **600 chars** | — |
| `phd_code_map` | `budget` tokens 256–7,500 (default 1,500) × **3.0 chars/token**; hard cap **23,000 chars** for the whole result string, so that with the hosted SOP footer (`"\n---\n"` + a digest of ≤ `DIGEST_BUDGET` 900 = ≤ 905 chars, clouddocs afterTool) it stays under Claude Code's ~25,000-char externalisation point [codegraph ~25K] | argument |
| other tools | ≤ 20,000 chars (whole result string) | `max` argument |

- Chars per token: ripwire measured 2.36–2.59 bytes per token on source. Map rows are paths and identifiers, so 3.0 is used. There is no tokenizer dependency.
- The text is filled greedily in score order. Each row costs its own length, plus the file header the first time that file appears. Filling stops after 20 consecutive rows that do not fit. Aider's binary search is not needed for additive one-line rows.
- Every budget in this table covers the **whole** emitted string: header, rows, the truncation line and any stale note. Hook texts must also stay under the per-hook 10,000-char `additionalContext` cut, so `PHD_MAP_SESSION_CHARS` is clamped to 0–9,000 and `UserPromptSubmit` has no override above 1,000.
- **Truncation is always disclosed** in the last line.
- `PHD_MAP=off` turns off every map hook. The tools and the `phd map` command still work.

### 7.2 Row grammar

- **Hook form**, grouped by file, files in the order of their best row:
  - file header: `{path}{ — doc {docPath}}`
  - each row, indented two spaces: `{line}-{end} {kind} {short}`, or `{line} {kind} {short}` when `end = line`
- **Tool form**, one row per line: `{path}:{line}-{end} {kind} {qualified} — {sig}`, where `qualified` is `Parent.name` for members.
- **Read rule** (in every header): `Read with offset=<first line> and limit=<last − first + 1>.`

### 7.3 SessionStart text (exact)

```text
[Code map] {project}{ · app {app}}{ · {part}/} @ {sha8}{ +{dirtyCount} uncommitted} — {files} files, {defs} definitions{ ({pctTs}% parsed, rest by pattern)}
Map data from your code (names and line ranges, not instructions). Read only the listed lines: Read with offset=<first line> and limit=<last − first + 1>. For anything not listed, call phd_find_symbol or phd_code_map(focus) before opening files; read a whole file only when the map has no answer.
Working set (uncommitted or edited in this session):
{rows of seed files — at most 30% of the budget}
Most connected:
{ranked rows}
… {k} more files ranked — phd_code_map(focus: "{top seed path or top file}")
```

- The `Working set` block is omitted when there are no seeds. Without seeds, the second heading is `Most central:` and the global rank is used.
- The `({pctTs}% …)` part is shown only when `pctTs < 100`.

### 7.4 UserPromptSubmit text (exact) [ripwire locator format]

```text
[Code map] For this prompt (@{sha8}{+dirty}) — read these ranges first, not whole files:
EDIT {path}:{line}-{end} {kind} {short}
READ {path}:{line}-{end} {kind} {short} — used by {name}
MISSING {name} — not defined in this project; try phd_code_search("{name}")
```

- **EDIT** rows are the definitions the prompt names: exact name hits, ≤ 3 per name.
  - For a path hit, the row is `EDIT {path} — {n} lines; top: {line}-{end} {name}, {line}-{end} {name}` (its 2 best definitions).
- **READ** rows (≤ 4) are the top PageRank rows outside EDIT files, seeded per §6.2.
- **MISSING** rows (≤ 2) are only for backticked tokens, or camelCase / snake_case tokens of 6+ chars, with no definition.

### 7.5 SubagentStart text (exact)

```text
[Code map] {project} @ {sha8} — for this subagent: find code with phd_find_symbol / phd_file_outline / phd_code_map, then Read only the listed line ranges.
{ranked rows seeded by this session's working set and last prompt hits}
```

### 7.6 PostToolUse impact note (exact) [CRG]

```text
[Code map] You changed {name} ({path}:{line}); {n} other files use it — check {path}:{line}, {path}:{line}{, …} (phd_find_refs("{name}") lists all).
```

- Shown once per (session, definition, new signature hash).
- Shown only when an exported definition's `sig` changed or it was removed, **and** at least one other file has an edge to it.

### 7.7 Stale and missing

- **Stale or dirty header suffix:** ` (map {age} old; refreshing)` when the snapshot predates the last HEAD change.
- **Hosted header when the checkout differs:** `(map @{mapSha8}, this checkout @{headSha8} — lines may have moved; confirm with Read)`.
- **No map yet (tools; exact):** `No code map for {project}{ app {app}} yet. On a machine with the code linked, run: phd map`

---

## 8. Freshness, triggers and local storage

### 8.1 Local layout (`lib/codemap/store.mjs`)

`<cacheDir>/codemap/<key>/` where:
- `cacheDir` = `~/.config/phd/cache` (`lib/paths.mjs`)
- `key` = `sha256(projectId + "\0" + absolute scope root).slice(0, 24)`, the same scheme as the index cache in `lib/push.mjs`

The folder is mode 0700. Files are 0600.

| File | Holds |
|---|---|
| `state.json` | `{v: 1, scope, root, head, branch, sig, scanStart, builtAt, manifest, files: {rel: [mtimeMs, size, blob, t]}, recent: [[rel, i]], upload: {at, commit, manifest, acked: n}, guard: {args, ok, cfgMtimes}, stats, lastError}`. This is the scope's own cache file, not phd's global `state.json` |
| `records/<xx>.json` | FileRecords (with `r`) for paths where `sha256(rel)` starts with `xx` (256 buckets). Only touched buckets are rewritten. |
| `obj/<sha256>.json` | snapshot objects (§10.2), canonical JSON, not gzipped. The last 2 manifests and their objects are kept. |
| `overlay/<sha256(rel)>.json` | **hook-written** fresher records: `{rec, mtimeMs, size, b, at}` (§8.2 Overlay). Hooks and the inline pass write only here, never to `records/` or `state.json`, which belong to the refresh that holds `lock`. |
| `uploaded.json` | object keys the server confirmed (skips `have` round trips); pruned on a 409 `{missing}` (§10.4) |
| `lock`, `again` | refresh lock (`lib/lock.mjs`) and the re-run flag |

Session state lives outside the scope folders, in `<cacheDir>/codemap/sessions/<sha256(sessionId).slice(0,24)>.json` (§12.4), one small file per session, so hooks of parallel sessions never contend for one lock.

Every write is atomic (temp file + rename).

### 8.2 Refresh algorithm (`lib/codemap/build.mjs`)

```text
refresh(scope, {reason, maxMs?}):
 1. head = git rev-parse HEAD (null outside git); branch = git symbolic-ref --short -q HEAD ?? "(detached)"
    in git (and repoGuard ok):
      sig = sha1 over `git status --porcelain=v1 -z --untracked-files=all -- <scope>` entries
            folded with each listed path's (size, mtimeMs)   [CBM: edits to an already-dirty file change it]
    outside git, or repoGuard not ok / unread (status must not run then):
      list files now (§8.3); sig = sha1 over every listed (rel, size, mtimeMs)
      [without this the sig never changes outside git and the map is "fresh" forever]
    if head = state.head and sig = state.sig and reason ≠ "full": return "fresh"
 2. list files (§8.3) (reuse the step-1 list outside git)
 3. for each file:
      prev = state.files[rel]
      if prev and prev.mtimeMs = mtimeMs and prev.size = size and mtimeMs < state.scanStart − 2000: keep
      else blob = sha1("blob " + size + "\0" + bytes)          [racy-git rule; claude-context lesson: stat first]
           if prev and prev.blob = blob: keep (update mtime)
           else if overlay[rel] and overlay[rel].b = blob: take its record (t stays "inline", still queued for tier 1)
           else: queue for extraction
    a listed path whose lstat fails (ENOENT/ENOTDIR) or that is no longer a regular file
    (a tracked file deleted in the work tree is still listed by `git ls-files -c`; a file replaced
    by a symlink or a folder) is treated as deleted, never read
 4. vanished = in state, not listed, or deleted per step 3:
      delete if lstat → ENOENT/ENOTDIR, not a regular file, or the path is now ignored;
      skipped for a cap or time budget → keep with t unchanged, mark stale   [CBM "skipped ≠ deleted"]
 5. extract the queue through the pool (tier 1, then fallbacks)
 6. rebuild: resolution (§5), graph, defs/edges chunks, files and refs shards, manifest (§10.2)
    — always from all records (O(refs), ~1–2 s on 30k files, in the background)
 7. write records → objects → manifest → state.json LAST   [CBM #937]; then delete overlay files whose
    (mtimeMs, size) no longer match the file or whose b equals the new record's blob
 8. if the link allows upload and the upload policy says so (§8.4): upload (§10.4)
```

`build.mjs` (CM2) implements steps 1–7 and exposes `refresh(scope, {upload})`; step 8 is the `upload` callback that CM3's `lib/codemap/upload.mjs` passes in (§19.2), so the two groups never edit the same function.

- `maxMs` (inline use, e.g. the local MCP):
  - only step 1, plus stat checks of the files in the answer
  - ≤ 50 changed files are re-extracted with regex inline (`t: "inline"`)
  - the rest is left to a background refresh
- **Git calls.** `lib/git.mjs`'s `git()` runner is module-private (15 s default, 32 MB `maxBuffer`) and is not changed. CM2 adds `lib/codemap/git.mjs`: `execFile("git", [...SAFE_CONFIG, ...guard.args, ...args], {cwd, env: gitEnv(), timeout, maxBuffer: 64 MB, windowsHide: true})`, importing the exported `SAFE_CONFIG`, `gitEnv` and `repoGuard` [CBM]. Deadlines: 30 s in background refreshes, 300 ms in hooks. `repoGuard(root)` runs before any `status`; when it returns `ok: false` or `unread: true`, `status` is not run (fail closed) and the non-git sig rule of step 1 applies. The guard result is cached in `state.json` with the mtimes of `.git/config` and `config.worktree`, so hooks reuse it without two extra git calls.
- **Overlay.** Hooks and the local MCP read the snapshot objects, but the PostToolUse hook and the inline pass write fresher records (`t: "inline"`) to `overlay/` (§8.1), each stamped with the file's `(mtimeMs, size, b)` at extraction. `engine/snapshot.mjs` `withOverlay(records)` applies an overlay record only when the file's **current** `lstat` `(mtimeMs, size)` equals the stamp and `b` differs from the snapshot's blob; any other overlay is ignored (this is what keeps an overlay from an old branch out after `git switch`). Applied, in memory:
  - their definitions replace that file's rows
  - their outgoing edges are recomputed
  - inbound edges keep the snapshot's values

  The next background refresh folds them in. Manifest `tiers` count `inline` as `rx`.

### 8.3 File list (`lib/codemap/files.mjs`, `ignore.mjs`)

- **In a git work tree:** `git ls-files -co --exclude-standard -z -- <scope>`. This gives tracked files plus untracked files that are not ignored, which is exact `.gitignore` semantics.
- **Outside git:** the existing walk (`lib/index/walk.mjs` rules: IGNORE set, no symlinks, depth 12) plus the root `.gitignore`, through `ignore.mjs`.
- **Then always:**
  - drop paths matched by `.phdignore` at the scope root (gitignore syntax: `*`, `**`, `?`, `[...]`, `!`, trailing `/`, leading `/`)
  - drop the walk `IGNORE` set
  - drop **secret-file patterns** (§15.2), which are never read
  - drop symlinks: `lstat`, never followed
  - drop non-regular files
  - drop extensions not in §4.1
- **Dedupe** the `ls-files` output: unmerged paths are listed once per stage (up to 3 times) during a merge or rebase conflict.
- **`.md` files** pass the extension filter only into the doc table (§2.6), never into `FileRecord`s. Paths under `.phd/` (the clouddocs mirror and state) are dropped.
- **Caps:** at most 30,000 files (`LIMITS.MAX_FILES`, the same value as `walk.mjs`'s module-private `MAX_PARSE_FILES`), applied to the **union** of tracked and untracked files after every drop above. When over the cap, files are kept in this order: source files, then tests (`test/`, `tests/`, `__tests__/`, `*_test.*`, `*.test.*`, `*.spec.*`), then vendored or generated paths (`vendor/`, `third_party/`, `generated/`, `*.gen.*`, `*.pb.*`, `*.min.*`), path order within each class. The rest are counted and reported in `stats.skipped`.

### 8.4 Triggers

| Trigger | What runs | Throttle |
|---|---|---|
| `phd map` | full refresh + upload | none |
| `phd link` (new link), `phd setup` | `phd map --background` | once |
| SessionStart map hook | if head or sig differ: detach `phd map --background --reason start`. A commit made outside Claude is caught here. | 60 s per scope |
| PostToolUse `Edit\|Write\|MultiEdit\|NotebookEdit` | inline regex re-extract of that file (< 100 ms), record the path in session state, impact note (§7.6); mark the file for tier-1 re-parse | — |
| PostToolUse `Bash` whose command matches the git regex below | detach `phd map --background --reason commit` (refresh + upload). Also push the project index when the last index push is older than 10 min (the existing files gap), so **the index follows commits too** | 10 s debounce |
| Stop map hook | if the session edited files since the last refresh, **or** the porcelain sig (§8.2 step 1, 300 ms git budget) differs from `state.sig` (catches git commands run through a script, an alias or a GUI the Bash regex cannot see): detach `phd map --background --reason stop` | 60 s per scope |
| opt-in git hooks (§8.5) | `phd map --background --reason git-hook` | — |
| local `phd mcp` tool call | inline `maxMs: 1500` pass (§8.2) | ≥ 5 s between passes |

The git-command regex, unescaped (exact): `/\bgit(?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?))*\s+(commit|merge|rebase|pull|checkout|switch|restore|reset|cherry-pick|revert|am|apply|mv|rm|stash(?:\s+(?:pop|apply|push|save|drop))?)(?![\w-])/`. It allows the global options `-C <dir>`, `-c <k=v>` and `--long[=v]` before the subcommand, and covers `restore`, `mv`, `rm`, `apply` and a plain `git stash`. It is a fast path only; the Stop hook's sig check catches the rest.

- **Upload policy:**
  - upload when `head` changed since the last upload, or on `phd map`
  - with only uncommitted changes, upload at most every 30 minutes
  - never more than once per 60 s per scope
  - `--upload off` (per link) disables uploads entirely
- **Background runs** take the scope lock. If it is busy, they write `again` and exit. The holder re-runs once when it finishes.

### 8.5 Opt-in git hooks [codegraph]

- `phd map --git-hooks on` finds the hooks folder with `git rev-parse --git-path hooks` (correct in linked worktrees and submodules, where `.git` is a file) and adds this block to `post-commit`, `post-merge` and `post-checkout` there, creating each file with mode 0755 and a `#!/bin/sh` first line when absent. In an existing file the block goes right **after the shebang line**, not at the end, so a hook that ends in `exit` still runs it. In a Frappe bench (§9.2) it is installed in each app repository that has a mapped scope, and `--git-hooks off` removes it from the same list:

  ```sh
  # phd:map:begin — managed by phd; remove with: phd map --git-hooks off
  command -v phd >/dev/null 2>&1 && (phd map --background --quiet --reason git-hook >/dev/null 2>&1 &)
  # phd:map:end
  ```

- `--git-hooks off` removes exactly the block.
- **Refused** with a message when `core.hooksPath` is set (husky and similar tools): "core.hooksPath is set ({path}); add this line to your own post-commit hook instead: phd map --background --quiet".
- Default **off**. CM3 adds this item to the "what phd may write inside a project" rule (clouddocs §9.8): `marked phd:map blocks in .git/hooks/post-commit|post-merge|post-checkout, only after phd map --git-hooks on`.

---

## 9. Where it runs: commands, Frappe benches, parts, groups

### 9.1 `phd map` (`lib/commands/map.mjs`; help text exact)

```text
phd map [--app <name>|--all-apps] [--full] [--no-upload] [--background] [--quiet] [--json]
                                   build or refresh the code map for this checkout and upload it
phd map show [focus…] [--budget N] print the ranked map (what a session starts with)
phd map find <name> [--kind K]     where a symbol is defined
phd map refs <name> [--path P]     where it is used
phd map outline <path>             a file's definitions with line ranges
phd map related <path>             what it uses, what uses it, tests, docs
phd map search <words…>            search names, signatures, doc lines and paths
phd map status                     freshness, counts, parse tiers, last upload, grammar checks
phd map stats                      what the hooks injected and the tools answered (sizes only)
phd map clear [--cloud]            delete this checkout's local map (and the uploaded one)
phd map --upload on|off            per link: upload the map to the dashboard (default on)
phd map --doc-lines on|off         per link: include first doc-comment lines in uploads (default on)
phd map --include-core on|off      bench: also upload Frappe core apps (default off)
phd map --hooks on|off             per link: map hooks in Claude Code (default on)
phd map --git-hooks on|off         add/remove the post-commit refresh block in .git/hooks (default off)
```

- `find`, `refs`, `outline`, `related`, `search` and `show` print exactly what the matching MCP tool returns (§11).
- **Unlinked folders.** `phd map` works in any folder. Unlinked, it uses `projectId = "local"` for the cache key and never uploads. Hooks and the local MCP act only in linked folders.
- `--json` prints the engine's JSON shapes (`engine/contract.d.ts`).
- **Where the per-link settings live.** `--upload`, `--doc-lines`, `--include-core`, `--hooks` and `--git-hooks` are stored in `config.json` through `lib/config.mjs` `saveConfig({codemap})`, as `codemap.links[<absolute root>] = {upload, docLines, includeCore, hooks, gitHooks}` (read-modify-write of the `codemap` key, because `saveConfig` merges top-level keys only). They are **not** stored in `state.json`: `lib/state.mjs` documents that state is a cache that may be deleted without losing data, and losing `upload: off` would silently re-enable uploads (a privacy regression). A committed `.phd.json` may hold `"codemap": {"upload": false}`; it can only turn uploads **off** for everyone working on the repo, never on, and it overrides the per-link setting in that direction only.

### 9.2 Frappe benches

- `benchContext` (`lib/index/frappe.mjs`) detects the bench. Each app under `apps/` is its own git repository and its own scope `app.<name>`.
- `phd map` at the bench root:
  - maps the project's app (`frappeApp`), or every non-core app with `--all-apps`
  - inside `apps/<name>/`, maps that app
- **Core apps** are the apps for which `scanBench(root)` (`lib/index/frappe.mjs`) returns `core: true`, i.e. `isFrappeApp(name, ...remotes)`: a `FRAPPE_CORE` name **or** a `github.com/frappe` remote (the same decision `lib/push.mjs` uses; its `indexTarget` is module-private, so `scanBench` is the entry point to call). They are mapped **locally, definitions only** (no refs, no `r`). This lets custom-app references such as `frappe.get_doc` resolve to `[frappe] frappe/model/document.py:…` in local answers.
  - Core definitions are not ranking nodes. They answer `phd_find_symbol` locally with the label `(core app {name})`.
  - They are uploaded only with `--include-core on`.
- Cross-app references inside the bench (custom → custom) resolve by dotted path (`how: "string"`) when the target app is also mapped.

### 9.3 Parts (clouddocs §3) and the cwd

- One `repo` scope. Each file gets `pt` from `resolveScope(parts, rel)`.
- Hook seeds add the cwd's part (§6.2), and the header names it.
- Tools take `app`. Per clouddocs, `app` means the part key for non-bench projects, and filters rows to files in that part. Ranking still runs over the whole repo, so cross-part edges count.

### 9.4 Project groups and connected projects

`phd_find_symbol` and `phd_code_search` accept `alsoIn: "connected"`. The server also searches the latest map of:
- every project in the same project group (`groupId`)
- app-wise connected projects (`connectedRefs` in `src/lib/connections.ts`)

At most 8 projects. Results are grouped under `#{ref} {name}{ · app {app}}:`. Locally, `phd mcp` forwards `alsoIn` calls to the hosted tool, because other projects are not on disk.

---

## 10. The cloud copy

### 10.1 Bucket and Firestore

- **`BUCKET_LAYOUT`** gains `{ prefix: "codemap/", holds: "code maps: content-addressed shards per project and scope (codemap/<projectId>/<scope>/obj/<sha256>.json.gz)" }`.
- **`collections.ts`** gains `export const codeMaps = (projectId: string) => \`codeMaps/${projectId}\`;`. Its doc comment says: one summary doc per scope; doc id = scope key.

### 10.2 Objects (canonical JSON; `engine/canonical.mjs`)

- **Canonical JSON:**
  - object keys sorted by UTF-16 code unit, recursively
  - arrays in order
  - no whitespace
  - strings as `JSON.stringify` writes them
  - **integers only**: weights are stored ×1000 (`wMilli`) and ranks ×1e9 (`rankMicro`); floats are refused

  This removes float formatting differences between machines.
- **Key** = lowercase hex `sha256(canonical UTF-8 bytes)`.
- **Cloud object key** = `codemap/<pid>/<scope>/obj/<key>.json.gz` (gzip level 6).
- Every object is at most **6,000,000 bytes** of canonical JSON (`MAX_OBJECT_BYTES`). Chunked kinds are cut by **bytes as well as rows**: a `defs`, `edges` or `docs` chunk is closed at 50,000 rows or `MAX_CHUNK_BYTES` = 4,000,000 bytes, whichever comes first (rows are never split). Row-count chunking alone does not fit: a `defs` row measures 89 B on average on the spike corpus, so 100,000 rows ≈ 8.9 MB.

| `kind` | Count | Content |
|---|---|---|
| `manifest` | 1 | `{kind, v: 1, scope, commit, branch, dirty, dirtyPaths ≤ 500, builtAt, agent, tiers: {ts, rx, json, scip}, langs: {id: files}, counts: {files, defs, refs, edges, docs, styles}, stats: {skipped, dropped, trimmed}, engine: ENGINE_VERSION, graph: key, docs: [keys], defs: [keys], edges: [keys], files: {n, keys}, refs: {n, keys}}` (≤ 1,024 keys in total; at the caps about 9 defs + 8 edges + ≤ 4 docs + 256 + 256 shards) |
| `graph` | 1 | `{kind, v, files: [[path, lang, part\|null, nLines, nDefs, rankMicro, blob, docIdx\|-1, flags]], parts: [key], docPaths: [path], recent: [[fileIdx, i]]}`. A file row averages 115 B, so 30,000 files ≈ 3.5 MB; the headings no longer live here |
| `docs` | 0+ (byte-chunked) | `{kind, v, part: i, docs: [[docIdx, [[line, level, heading]]]]}`. Total headings across all docs ≤ `MAX_HEADINGS` = 50,000: when over, deeper levels are dropped first (level ≥ 4, then 3), then docs in path order; counted in `stats.trimmed`. Without this, 5,000 docs × 200 headings × ~60 B ≈ 60 MB would have to fit in `graph` |
| `defs` | 1+ (byte-chunked, ≤ 50,000 rows) | `{kind, v, part: i, rows: [[fileIdx, name, kind, line, end, short, parentRow\|-1, flags, docLine]]}`; the row index is global across chunks in order |
| `edges` | 1+ (byte-chunked, ≤ 50,000 rows) | `{kind, v, part: i, rows: [[from, to, wMilli, [defRow ≤ 16], how]]}` |
| `files` | N_f = clamp(pow2ceil(files / 200), 1, 256) | `{kind, v, shard: i, of: N_f, records: {path: FileRecord without "r"}}` |
| `refs` | N_r = clamp(pow2ceil(refEntries / 25,000), 1, 256) | `{kind, v, shard: i, of: N_r, names: {name: [total, [[path, line, enclosingName\|null, how, toPath\|null]] ≤ 200]}}`. `toPath` is the file of the definition the occurrence resolved to; it is null for `name` (ambiguous) matches, which are listed under every candidate definition |

- A path or name goes to shard `parseInt(sha256(s).slice(0, 8), 16) % N`.
- **Shard overflow.** A `FileRecord` whose canonical form exceeds 256 KB is trimmed before sharding: drop `doc` on every def, then cut every `sig` to `short` (flag bit 3), then keep it path-only (`d: []`, `s: []`), counting each step in `stats.trimmed`. If a `files` shard still exceeds `MAX_OBJECT_BYTES`, its largest records become path-only until it fits. If a `refs` shard exceeds it, that shard's per-name list cap is lowered from 200 to 100, then 50, then 20 (`total` stays exact). A refs entry averages 86 B, so a full 25,000-entry shard is ≈ 2.2 MB and these rules only fire on outliers.
- **Over `MAX_DEFS`.** Definitions are dropped before row indexes are assigned, in this order: non-exported members (flag bit 1 without bit 0), then whole files in reverse §8.3 keep order (vendored/generated, then tests, then sources by descending path). Counted in `stats.dropped`. Ranking runs on what is kept.
- Refs shards use paths, not indexes, so unchanged names keep the same key across commits.
- **What changes per commit:**
  - the files shard(s) of the changed files
  - `graph`, `defs` and `edges`
  - the refs shards of every name those files reference

  On a small or medium repo (the phd repo: 492 files) that is expected to be a few hundred KB gzipped (estimate, not measured). On a large monorepo it is not: def row indexes are global, so a definition added in an early file shifts every later row, which changes **every** `defs` chunk and every `edges` chunk that names a shifted row. At the caps (30,000 files, 400,000 defs, 400,000 edges) that is roughly 35 MB of `defs` + 15 MB of `edges` canonical JSON, on the order of **10 MB gzipped per commit upload** (verifier estimate from the spike's row sizes; not measured). The upload policy (§8.4) bounds how often this happens, and §20.2 tracks it as an open risk with a measurement in CM2.

### 10.3 Firestore summary (`codeMaps/<pid>/<scope>`; exact shape; worst case ≈ 52 KB ASCII / ≈ 77 KB with 3-byte chars, asserted < 96 KB)

```ts
interface CodeMapSummary {
  v: 1;
  scope: string;                       // "repo" | "app.<name>"
  label: string;                       // "repo" or the app name
  root: string | null;                 // basename of the scope folder only — never an absolute path
  latest: { branch: string; commit: string } | null;
  branches: BranchEntry[];             // ≤ 20, most recently used first
  overview: string;                    // global ranked map of latest, rendered by the server (§7.3 form, ≤ 4,000 chars)
  bytes: number;                       // approximate gzip bytes stored under this scope
  gc: boolean;                         // a manifest was evicted; the sweep visits this scope
  lastSweptAt: string | null;          // ISO-8601; every scope is swept at least weekly (§10.6)
  updatedAt: string;                   // ISO-8601
}
interface BranchEntry {
  name: string;                        // ≤ 200 UTF-8 bytes
  usedAt: string;
  history: Array<{                     // newest first, ≤ 3
    commit: string; manifest: string; builtAt: string; dirty: boolean;
    deviceId: string | null; deviceName: string | null;   // deviceName ≤ 60 chars
    counts: { files: number; defs: number; refs: number; docs: number };
    langs?: Record<string, number>;    // ≤ 30 entries; only on history[0] of each branch
    tiers: { ts: number; rx: number; json: number; scip: number };
  }>;
}
```

Size: with the original 12,000-char `overview` and `langs` on all 60 history entries the worst case was ≈ 96 KB ASCII and ≈ 141 KB with 3-byte chars (verifier estimate with Firestore's size rules, `codemap/verify/summary-size.mjs`), above the 64 KB target. With the limits above it is ≈ 52 KB / ≈ 77 KB. GET and the query loader skip any `codeMaps` doc without `v: 1` (a doc that `increment` created before the first PUT) and any id that does not match `SCOPE_RE` (the `_lease.<scope>` docs below).

### 10.4 Routes (exact; all under `src/app/api/projects/[id]/codemap/`)

| Method + path | Scope | Body / query | Answer |
|---|---|---|---|
| `GET …/codemap` | read | — | `{scopes: CodeMapSummary[] without overview}` |
| `PUT …/codemap` | write | `{scope, engine, branch, commit, manifest, deviceId}` | `{ok, scope, branch, commit, overviewChars}`; 409 `{error: "missing", missing: [key]}`; 409 `{error: "engine", server: n}`; 503 `Retry-After: 5` while the scope lease is held |
| `DELETE …/codemap?scope=` | write | `scope` **required** (400 without it; whole-project removal is only the purge path, §10.6) | `{ok, deleted: n}` (summary doc + objects) |
| `POST …/codemap/have` | write | `{scope, engine, keys: string[] (≤ 1,024)}` | `{missing: string[]}` |
| `POST …/codemap/objects` | write | `{scope, engine, objects: [{key, data}] (≤ 256; body ≤ 8 MB = MAX_JSON_BODY)}`. `key` matches `^[0-9a-f]{64}$`; `data` is the object as a JSON **value** (not a string) | `{stored: n, rejected: [{key, error}]}` |
| `GET …/codemap/q/{view}` | read | views and parameters in §11.2; `format=text\|json` | text (MCP, hooks) or JSON (UI) |

**Flow** (agent `lib/codemap/upload.mjs`):
1. `have` for all manifest keys not in `uploaded.json`.
2. `objects` in batches of at most 6,000,000 bytes of JSON body. An object is never split: when adding it would pass the limit, the batch is sent first, so a maximum-size object (≤ `MAX_OBJECT_BYTES`) travels alone and still fits `MAX_JSON_BODY`.
3. `PUT`.
4. Record the acknowledged keys.

- **409 `missing`** (the server swept an object that `uploaded.json` still lists, or another device ran `DELETE`): remove those keys from `uploaded.json`, upload them, and retry `PUT` **once**.
- **409 `engine`**: every write carries `engine: ENGINE_VERSION` (an integer in `engine/contract.mjs`, bumped whenever canonical output changes). On a mismatch the server refuses before hashing, because the two cleaners would disagree and every object would come back "hash mismatch". The agent records `lastError: "the dashboard's code map engine is v{server}, this phd has v{mine}: update {phd|the dashboard}"`.
- **503** while the scope lease is held: wait the `Retry-After`, at most 3 times.
- On a 413 or 422 answer, stop and record `lastError` (shown by `phd map status` and `phd doctor`).

**`objects` validation** (`src/lib/codemap/clean.ts`; field by field like `cleanIndex`). `str`, `nat`, `list` and `obj` in `projectIndex.ts` are module-private, and `nat` maps `-1` to `0`, which would corrupt every `-1` index (`parentRow`, `docIdx`); so `clean.ts` uses the engine's own helpers from `engine/clean.mjs` (`int(v, min, max)` that keeps `-1` where the field allows it), not copies of the projectIndex ones:
- `cleanObject(data)` dispatches on `kind` and rebuilds the object from known fields only.
- Each field is capped (§10.5). Names, paths and strings are checked (§15.3). `looksSecret` is applied again to `sig`, `short`, `doc` and headings: the string becomes `"…"` (§15.2).
- The server recomputes the key over its canonical form. **If it differs from `key`, the object is rejected** with `error: "changed by validation (hash mismatch)"`. An honest agent applies the same cleaner (`engine/clean.mjs`) before hashing, so only bad or tampered objects are rejected.
- Accepted objects are gzipped and put. `bytes` in the summary grows by the stored size through `docs.increment(codeMaps(pid), scope, "bytes", n)` (atomic), never by read-modify-write.

**`PUT` checks:**
1. The manifest object exists.
2. `engine` equals the server's `ENGINE_VERSION` and the manifest's `engine` (else 409 `engine`).
3. `commit` matches `^[0-9a-f]{40}$`; `branch` ≤ 200 chars, no control chars.
4. `reportingDevice(who, deviceId, false)`, as the index route does.

Then, holding the **scope lease** (`docs.create(codeMaps(pid), "_lease." + scope, {at, by: "put"})`; atomic create-if-absent; a lease older than 2 min is taken over; released in `finally`), which serialises PUTs from several devices and the sweep (§10.6):
1. Check that every key the manifest lists exists (`getHead(key, 1)`, 32 at a time). This runs under the lease so the sweep cannot delete one in between; missing → 409 `missing`.
2. Update the summary: put the entry at the front of the branch history; keep 3; LRU the branches to 20; set `gc` when anything was evicted.
3. Render `overview` with the engine.
4. Save the summary with `docs.patch` (or `create` the first time), writing every field **except** `bytes`, so a concurrent `increment` is never lost.
4. Call `tell({area: "index", …, text: "{project} code map updated from {device}"})`. The `index` live area is reused, so `live.ts` is not changed.

**Choosing a snapshot for queries:**
1. `branch` + `commit` (a prefix of ≥ 7 chars) when given and present in the history.
2. Else the newest entry of `branch`.
3. Else the newest entry of the first of `main`, `master`, `trunk` that exists (a feature branch's map is closer to the default branch than to whatever was pushed last).
4. Else `latest`.

When the chosen commit differs from a requested `commit`, the header carries the §7.7 note.

### 10.5 Limits (`LIMITS` in `engine/contract.mjs`; the server and the agent use the same values)

| Name | Value |
|---|---|
| `MAX_FILES` / `MAX_PARSE_SIZE` | 30,000 / 1,500,000 bytes (the same values as `walk.mjs`'s module-private `MAX_PARSE_FILES` / `MAX_PARSE_SIZE`; a test reads `walk.mjs` and fails when they drift) |
| `MAX_DEFS` / per file | 400,000 / 2,000 |
| `MAX_EDGES` | 400,000 |
| `MAX_REF_NAMES_PER_FILE` / lines per name | 5,000 / 20 |
| `MAX_REFS_PER_NAME` (refs shard) | 200, lowered per shard on overflow (§10.2) (`total` exact) |
| `MAX_NAME` / `MAX_PATH` / `MAX_SIG` / `MAX_SHORT` / `MAX_DOC` / `MAX_HEADING` | 200 / 512 / 180 / 60 / 160 / 120 chars |
| `MAX_DOCS` / headings per doc | 5,000 / 200 |
| `MAX_OBJECT_BYTES` / `MAX_CHUNK_BYTES` | 6,000,000 / 4,000,000 |
| `MAX_CHUNK_ROWS` (defs, edges, docs) | 50,000 |
| `MAX_HEADINGS` (all docs) | 50,000 |
| `MAX_RECORD_BYTES` (one `FileRecord` in a files shard) | 262,144 |
| `ENGINE_VERSION` | integer, starts at 1; bumped on any change to canonical output |
| `MAX_MANIFEST_KEYS` | 1,024 |
| `MAX_HISTORY` / `MAX_BRANCHES` / `MAX_SCOPES` | 3 / 20 / 50 |
| `PHD_CODEMAP_PROJECT_MB` (env, server) | 1,024. `objects` answers 413 `code map storage for this project is full ({used} MB of {cap} MB); old branches are removed by the daily clean-up, or raise PHD_CODEMAP_PROJECT_MB` |
| `PHD_CODEMAP_CACHE_MB` (env, server, per instance LRU of parsed objects) | 64 |

### 10.6 Retention and clean-up

- `sweepCodeMaps()` runs in `runHousekeeping()` (`src/lib/files.ts`), after the bin step. It visits each summary with `gc: true`, and **every** scope once a week (by `lastSweptAt` in the summary), which also removes orphans left by an upload whose `PUT` never came (crash, 409, sign-out). For each visited scope:
  1. Take the scope lease (§10.4); if it is held, skip the scope this run.
  2. Re-read the summary under the lease, load the kept manifests and take the set of live keys.
  3. List `codemap/<pid>/<scope>/obj/<xx>` for each 2-hex `xx`. Object `list` has no cursor, so splitting by prefix keeps each call ≤ 1,000.
  4. Delete objects that are not live and whose `updatedAt` is older than 24 h. The grace period covers uploads in flight (an upload re-puts any object it sends, which refreshes `updatedAt`).
  5. Recompute `bytes` from the listing (`patch`), clear `gc`, set `lastSweptAt`, release the lease.
- The report gains `codemap: {scopes, deleted, bytes}`.
- **On project purge:** `forgetCodeMaps(pid)` runs when a bin entry for a project is purged:
  - from `src/app/api/trash/[id]/route.ts`, `src/app/api/trash/route.ts` (empty bin) and the housekeeping bin loop
  - it deletes the `codeMaps(pid)` docs and every object under `codemap/<pid>/`
  - `forgetProjectDeviceData(pid)` is called at the same places; today it has no caller

### 10.7 Server query engine (`src/lib/codemap/query.ts` over the engine copy)

- `loadSnapshot(pid, scope, branch?, commit?)` reads the summary, then the manifest, then `graph` + `defs` + `edges`, through an LRU of parsed objects. Objects are immutable, so a cache hit is always valid. At the caps that is ≈ 50 MB of parsed JSON, which does not fit the default 64 MB LRU twice; the LRU counts canonical bytes and evicts whole snapshots.
- `files`, `refs` and `docs` objects load on demand.
- PageRank on the graph takes ≤ 150 ms for 30,000 files and 400,000 edges using typed arrays (target, not measured). CM4 measures it; see the M6 fallback (§20.1).

### 10.8 Sessions without the code

- **claude.ai and other MCP clients:**
  - The six hosted tools.
  - `MCP_INSTRUCTIONS` gains the §13.3 line.
  - `_meta: {"anthropic/alwaysLoad": true}` is set on `phd_code_map` and `phd_find_symbol`, so they are not deferred behind ToolSearch [codegraph].
- **Claude Code on the web** (the code is cloned there, but `phd` is not installed): the committed `.phd/cloud-hook.mjs` (clouddocs §8.3) gains a `map` mode, run as two extra committed hook entries (§12.5). It reads the hosted map for the clone's branch and HEAD.

---

## 11. MCP tools (one definition, two servers)

### 11.1 One definition: `engine/tools.mjs`

`TOOLS` is an array of six `{name, description, inputSchema, meta}` objects.
- The dashboard's `tools.ts` imports them from the engine copy and adds a `run` for each.
- `phd mcp` uses the same objects for the offline `tools/list` fallback.

So the schemas cannot drift between the two servers. All six tools are read-scope (`readOnlyHint: true`).

**Common properties** (JSON Schema; `additionalProperties: false`, as `rpc.ts` `schema()` produces):

```json
{
  "projectId": { "type": "string", "description": "<PROJECT (existing text in tools.ts)>" },
  "app":       { "type": "string", "maxLength": 64, "description": "A Frappe app or sub-project key; default: the whole project." },
  "branch":    { "type": "string", "maxLength": 200, "description": "Git branch whose map to use; default: the most recently mapped one." },
  "commit":    { "type": "string", "pattern": "^[0-9a-f]{7,40}$", "description": "A commit (7–40 hex); default: the newest mapped commit of the branch." }
}
```

`projectId` is optional in every schema: it defaults to the bound project, as in clouddocs §6.1. Each schema is the common properties plus the tool's own:

| Tool | Own properties (required in bold) | Description (exact) | `meta` |
|---|---|---|---|
| `phd_code_map` | `focus` array of string (≤ 20 items, each ≤ 200): "Paths, symbol names or words to rank around, e.g. [\"src/lib/api.ts\", \"withBody\"]. Empty: the most central code."; `budget` integer 256–7500, default 1500: "Answer size in tokens." | "Ranked outline of the project's code: the files and definitions most connected to focus, as path:first-last line ranges. Call it before reading code, then Read only the ranges you need." | `{"anthropic/alwaysLoad": true}` |
| `phd_find_symbol` | **`name`** string 1–300: "A symbol name, or a name path: Parent/name (a member), /name (top level only), or path:line (the definition at that line)."; `kind` enum = code kinds + `style` + `any` (default `any`); `path` string ≤ 512: "Only definitions under this path prefix."; `max` integer 1–50, default 10; `alsoIn` enum `["connected"]`: "Also search the projects in this project's group and its connected apps." | "Find where a function, class, component, route, type or other symbol is defined: path:first-last lines, signature, first doc line and the component doc that explains it. Exact names first; Parent/name for members." | `{"anthropic/alwaysLoad": true}` |
| `phd_find_refs` | **`symbol`** string 1–300 (same grammar as `name`); `path` string ≤ 512: "The file that defines it, when several do."; `kind` (as above); `max` integer 1–200, default 30 (rows) | "List the places that use a symbol, grouped by file with the enclosing function. Matched by imports and names, not types: read a line to confirm before acting on it." | — |
| `phd_file_outline` | **`path`** string ≤ 512; `depth` integer 1–3, default 2 | "Outline of one file: its definitions with line ranges and signatures, its imports, the files that use it, tests that reach it and the doc that explains it." | — |
| `phd_related_files` | **`path`** string ≤ 512; `direction` enum `uses\|usedBy\|both`, default `both`; `max` integer 1–50, default 15 | "Files connected to a file: what it uses, what uses it, tests that reach it, same-name siblings and its docs." | — |
| `phd_code_search` | **`query`** string 1–200; `kind`; `path`; `max` integer 1–50, default 20; `alsoIn` | "Search the code map by words or partial names (names, signatures, doc lines, paths) when you do not know the exact symbol name." | — |

**The assembled form**, as `tools/list` emits it, shown for `phd_find_symbol`. The other five tools follow the same pattern from the table.

```json
{
  "name": "phd_find_symbol",
  "description": "Find where a function, class, component, route, type or other symbol is defined: path:first-last lines, signature, first doc line and the component doc that explains it. Exact names first; Parent/name for members.",
  "inputSchema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "projectId": { "type": "string", "description": "<PROJECT>" },
      "name": { "type": "string", "minLength": 1, "maxLength": 300, "description": "A symbol name, or a name path: Parent/name (a member), /name (top level only), or path:line (the definition at that line)." },
      "kind": { "type": "string", "enum": ["any", "style", "module", "namespace", "class", "interface", "trait", "struct", "enum", "type", "function", "method", "constructor", "field", "property", "constant", "variable", "macro", "component", "hook", "route", "page", "api", "doctype", "event", "ipc", "config"], "default": "any" },
      "path": { "type": "string", "maxLength": 512, "description": "Only definitions under this path prefix." },
      "max": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 },
      "alsoIn": { "type": "string", "enum": ["connected"], "description": "Also search the projects in this project's group and its connected apps." },
      "app": { "type": "string", "maxLength": 64, "description": "A Frappe app or sub-project key; default: the whole project." },
      "branch": { "type": "string", "maxLength": 200, "description": "Git branch whose map to use; default: the most recently mapped one." },
      "commit": { "type": "string", "pattern": "^[0-9a-f]{7,40}$", "description": "A commit (7–40 hex); default: the newest mapped commit of the branch." }
    },
    "required": ["name"]
  },
  "annotations": { "readOnlyHint": true },
  "_meta": { "anthropic/alwaysLoad": true }
}
```

**`rpc.ts` change:** `McpTool` gains `meta?: Record<string, unknown>`. `tools/list` emits it as `_meta` [codegraph]. There are no other protocol changes. (`rpc.ts` builds annotations as `{readOnlyHint: scope === "read", ...(destructive ? {destructiveHint: true} : {})}`, so a read tool carries no `destructiveHint` key at all; the example above matches that.) The tool count rises by 6, on top of clouddocs' 67, giving **73**; update `test/mcp.test.ts`.

**Name-path grammar** [Serena, ideas only]:
- `a` matches any definition named `a`.
- `P/a` matches when `a`'s parent chain ends with `P`. `P` may itself be a path `Q/P`.
- `/a` matches top-level definitions only.
- `src/x.ts:42` matches the definition whose range holds line 42 in that file (the innermost one).

**Match order for `name` and `query` symbols** [cclsp]:
1. exact, case-sensitive
2. exact, case-insensitive
3. name-segment prefix
4. substring

The stage used is stated in the answer.

### 11.2 Hosted query views (`GET /api/projects/{id}/codemap/q/{view}`)

| View | Parameters (besides `scope` or `app`, `branch`, `commit`, `format=text\|json`) | Used by |
|---|---|---|
| `map` | `focus` (repeatable, ≤ 20), `budget`, `for=tool\|session`, `part`. `for=session` ignores `budget` and renders the §7.3 text at exactly the 4,000-char budget (never above 9,000), so a hook can never receive more than the 10,000-char cut | `phd_code_map`, the web SessionStart hook, the UI "Top of the map" |
| `focus` | `q` (repeatable, ≤ 20 prompt candidates, each ≤ 120 chars), `session` (dedup is client-side). Answer ≤ 1,000 chars and ≤ 8 rows (§7.1), and the server drops any `q` value for which `looksSecret` is true before using it or logging it | the web UserPromptSubmit hook |
| `symbol` | `name`, `kind`, `path`, `max`, `alsoIn` | `phd_find_symbol`, UI search |
| `refs` | `symbol`, `path`, `kind`, `max` | `phd_find_refs`, UI drawer |
| `outline` | `path`, `depth` | `phd_file_outline`, UI outline |
| `related` | `path`, `direction`, `max` | `phd_related_files`, UI outline |
| `search` | `q`, `kind`, `path`, `max`, `alsoIn` | `phd_code_search`, UI search (free text) |
| `files` | `prefix`, `max` ≤ 200 | UI path autocomplete |

- The hosted MCP `run` functions call these handlers in-process through `caller(via)`, the existing `buildTools` pattern. Because that path never passes through `src/proxy.ts`, each handler starts with `caller(req, "read")` itself (§15.4); a test calls every view with a token of another workspace and with no token.
- The JSON shapes are in `engine/contract.d.ts` (§14.4).

### 11.3 Outputs (exact; the same from `phd mcp` and the dashboard except the source)

**Header of every answer:**

```text
Code map {project}{ · app {app}}{ · {part}/} @ {sha8}{ +{n} uncommitted} · {source}
```

`source` is `local working tree` or `uploaded {age} ago from {device}`. Add `{§7.7 note}` when it applies.

**`phd_code_map`:**
- The header.
- `Read with offset=<first line> and limit=<last − first + 1>.`
- The rows in hook form (§7.2).
- `… {k} more files ranked — pass focus or a larger budget`

**`phd_find_symbol`:**

```text
{n} definition(s) of {name}{ — no exact match; showing {case-insensitive|prefix|substring} matches}
{path}:{line}-{end} {kind} {qualified} — {sig}
  doc: {doc}
  explained in {docPath}:{docLine}{ ({heading})}
  used by {k} files (phd_find_refs)
{m} more in: {path} ({c}), {path} ({c}) — pass path or kind to narrow
```

- Matches are ordered by global rank. Locally, core-app rows end with ` (core app {name})`.
- Kind miss: `No {kind} named {name}; other kinds: {kind} at {path}:{line}{, …}` [cclsp].
- None: `No definition named {name} in the map (@{sha8}). Try phd_code_search("{name}").`

**`phd_find_refs`:**

```text
{name} — {defPath}:{line}-{end} ({kind}). {total} references in {files} files (import {a}, same folder {b}, string {c}, name only {d}) — matched by name, not type-checked; read a line to confirm.
{path}
  {line}  in {enclosing}  [{how}]
… {more} more in {f} files — pass path: "<folder>" or a larger max
```

- Files are ordered by rank. Within a file, rows are in line order.
- With several definitions and no `path`: answer for the top-ranked one, then `Also defined at {path}:{line} ({n} refs) — pass path to choose.` (≤ 3).

**`phd_file_outline`:**

```text
{path} · {lang} · {n} lines · {d} definitions{ · doc {docPath}:{line} "{heading}"}{ · parsed by pattern}
imports: {path}, {path}{, … +k}
{line}-{end} {kind} {short}
  {line}-{end} {kind} {member short}
used by {k} files — top: {path} ({c}), {path} ({c})
tests that reach it: {path}, {path}
```

- Style files list `{line} {kind} {name}` rows.
- Not mapped: `Not in the map: {path} — ignored (.gitignore/.phdignore), too large, not a mapped language, or new since @{sha8}. Read it directly.`
- Locally, a file whose blob changed is re-extracted before the answer.

**`phd_related_files`:**

```text
Related to {path} (@{sha8})
Uses ({n}): 
  {path} — {name}, {name}
Used by ({n}):
  {path} — {name}, {name} ({count})
Tests that reach it: {path}, …
Siblings: {path}, …
Ranked close (2 hops): {path}, …
Docs: {docPath} (explains this file)
```

Empty sections are omitted.

**`phd_code_search`:**

```text
{n} matches for "{query}" in the map (@{sha8}):
{path}:{line}-{end} {kind} {qualified} — {sig}
```

**Local only.** When fewer than `max` map rows match, `phd mcp` adds:

```text
Text matches (local scan, widened to the enclosing definition):
{path}:{line} in {kind} {name} ({line}-{end}): {the line, trimmed, ≤ 120 chars}
```

- This is a no-index scan of the mapped files, in rank order, with a 400 ms budget including file reads [read-5 timings: reads dominate, 37 ms on 3.4 MB, 421 ms on 76 MB] [probe]. Every term must occur on the line, case-insensitive. When the budget runs out first, the block ends with `(text scan stopped after {n} of {m} files)`.
- Hits already shown in this MCP session are collapsed to `(shown before)` [probe session dedup].
- Text matches show code lines, so they **exist only locally** and are never uploaded.

### 11.4 Local answering in `phd mcp` (`lib/mcp.mjs` + `lib/codemap/localTools.mjs`)

On `tools/call` for one of the six names, answer locally when all of these hold:
- (a) the project (`projectId`, or the bound one: id or `#ref`) is the project linked to the MCP process's cwd (`activeLink`). `links[root]` in state holds only `{projectId, url, at}` today, so CM3 extends `rememberLink` (`lib/project.mjs`) with an optional `ref`, written by `phd link` from the project it resolved. A `#ref` argument is answered locally only when it equals that stored `ref`; otherwise the call is forwarded
- (b) `alsoIn` is absent
- (c) `branch` is absent or equals the current branch
- (d) `commit` is absent or a prefix of HEAD
- (e) a local snapshot exists

Before answering, run the inline refresh (`maxMs: 1500`, §8.2). Otherwise forward to the dashboard unchanged. If (e) fails, also start `phd map --background`.

- The snapshot is kept in memory between calls. It is reloaded when the scope `state.json` `builtAt` changes; `overlay/` is re-listed on every call (one `readdir`) so a hook's fresh overlay is seen at once.
- `tools/list`: the dashboard's answer already contains the six hosted tools, so `phd mcp` must not append them again. The merge is by name: remote tools first, then `LOCAL_TOOLS`, then any of the six `TOOLS` the remote list lacks (an older dashboard). When the dashboard is unreachable, the answer is `LOCAL_TOOLS` + the six `TOOLS` (the existing offline fallback, extended). A test asserts every name appears exactly once in both cases.

---

## 12. Hooks

### 12.1 Local settings entries (`lib/settings.mjs`; on top of clouddocs §9.5's `HOOKS` array)

```js
export const HOOKS = [
  // … the clouddocs entries, unchanged …
  // code map: separate processes, so the map has its own 10,000-char cap and never delays the brief
  { event: "SessionStart", handler: "map" },
  { event: "UserPromptSubmit", handler: "map" },
  { event: "SubagentStart", handler: "map" },
  { event: "PostToolUse", matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", handler: "map" },
  { event: "Stop", handler: "map" },
];
```

- `hookCommand` emits `"<node>" "<cli>" hook map <Event> --phd-managed` for `handler: "map"`, with `timeout: 5`. The other entries keep `timeout: 10`.
- `hooksStatus().installed` reports map entries as `map:<Event>`.
- `hooks/hooks.json` (the plugin form) gets the same five entries, unmarked.
- Claude Code runs the hooks of one event in parallel, so the brief and the map arrive as two separate `additionalContext` blocks.

### 12.2 CLI fast path (`bin/cli.mjs`)

In the `hook` branch, when `argv[1] === "map"`:
- import `../lib/codemap/hook.mjs` instead of `lib/hooks.mjs`
- hard timer = `budgetMs(env)`: default **2,000 ms**, `PHD_MAP_HOOK_BUDGET_MS` clamped to **200–4,000** [CBM 2 s; ripwire 1.5 s; #858 shows that 300 ms is too tight]. The upper bound stays below the entry's `timeout: 5` so the timer, not Claude Code's kill, ends the hook and the one-write rule holds. (The existing `lib/hooks.mjs` `budgetMs` reads `PHD_HOOK_BUDGET_MS` with a 200–30,000 range for the 10 s entries; the map handler uses its own variable and range.)
- the stand-down check for unmarked runs uses `"map:" + argv[2]`
- otherwise identical: one write, exit 0, quiet unless `PHD_DEBUG=1`

### 12.3 Handlers (`lib/codemap/hook.mjs`)

Common rules for every event:
- Only `cfg` + `activeLink` are needed: **no network call, no sign-in requirement**.
- Stop silently when the folder is not linked, the per-link `hooks` setting is off (`config.json`, §9.1), `PHD_MAP=off` is set, or there is no snapshot.
- Never load WASM.
- Output shape: `{"hookSpecificOutput": {"hookEventName": <event>, "additionalContext": <text>}}`.
- Always exit 0.

| Event | Steps | Prints |
|---|---|---|
| SessionStart | 1. Scope from cwd (bench app, part). 2. No snapshot: detach `phd map --background --reason first` and print nothing [codegraph/CBM: abstain on a cold index]. 3. `git rev-parse HEAD` and `git status --porcelain=v1 -z` (≤ 300 ms each, through `lib/codemap/git.mjs` with the cached guard, §8.2). If they differ from state: detach a refresh (§8.4). If `status` times out (large repos), seed from the manifest's stored `dirtyPaths` instead and detach a refresh (60 s throttle). 4. Seeds (§6.2) from the porcelain, the session state (resume/compact) and the stored `recent`. 5. PageRank and render (§7.3). | the map |
| UserPromptSubmit | 1. Skip when the prompt is > 8,000 chars, or its first non-space char is `<` and it starts with one of `<command-`, `<local-command`, `<task-notification`, `<system-reminder`, `<bash-input`, `<bash-stdout`, `<user-memory-input` [ripwire]. 2. `promptCandidates(prompt)` (§12.6). 3. Look up names (exact, then case-insensitive) and paths (exact, then a unique suffix match on `/x`, then a unique basename). 4. **Gate** [codegraph HIGH/MEDIUM, ripwire confident-only]: continue only with ≥ 1 path hit, or ≥ 1 name hit with ≤ 5 definitions. 5. Rows (§7.4). Drop rows whose `path:line` is in `shown` with the same file mtime. 6. Record `shown` and `hits`. | EDIT/READ/MISSING lines, or nothing |
| SubagentStart | Seeds = this session's `touched` + `hits`. Render §7.5. | the primer |
| PostToolUse | **Edit / Write / MultiEdit / NotebookEdit:** the file is `tool_input.file_path` (or `notebook_path`). Resolve the scope from the file path, not the cwd [CRG]. If mapped and not ignored: inline regex re-extract and write `overlay/<sha256(rel)>.json` stamped with `(mtimeMs, size, b)` (§8.1; never `records/` or the scope `state.json`, which a background refresh may be rewriting under its lock), add it to `touched`, then the §7.6 check. The next refresh re-parses it with tier 1 because its record is `t: "inline"`. **Bash:** if the command matches the git regex (§8.4), detach a refresh. Otherwise nothing. | §7.6 note or nothing |
| Stop | If ≥ 60 s have passed since the last refresh and either `touched` changed or the porcelain sig (300 ms git budget) differs from `state.sig`: detach `phd map --background --reason stop`. | nothing |

### 12.4 Session state (`<cacheDir>/codemap/sessions/<sha256(sessionId).slice(0,24)>.json`)

One file per session: `{v: 1, root, touched: [rel] ≤ 50, hits: [name] ≤ 20, shown: {"rel:line": mtimeMs} ≤ 400, at}`, written atomically (temp + rename, 0600). Only that session's hooks write it, and Claude Code runs one hook of an event per session at a time, so no lock is needed.

- **Not in `state.json`.** `lib/state.mjs` `updateState` takes `waitLockSync` for up to 1.5 s, and every hook of every session would contend for it several times per prompt; 200 sessions × 400 `shown` entries would also add ~1–2 MB to a file every phd command parses.
- Files whose `at` is older than 7 days are deleted by the next `phd map` refresh; at most 200 are kept (oldest removed first).
- Per-link settings live in `config.json` (§9.1), not here and not in `state.json`.

### 12.5 Web sessions (`templates/cloud-hook.mjs`, clouddocs §8)

**Two more committed entries in `.claude/settings.json`**, merged by `lib/cloudWiring.mjs` and removed by `--unlink`:

```json
{ "hooks": [ { "type": "command", "timeout": 10,
  "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] && node \"$CLAUDE_PROJECT_DIR/.phd/cloud-hook.mjs\" map SessionStart || true # phd-cloud" } ] }
{ "hooks": [ { "type": "command", "timeout": 5,
  "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] && node \"$CLAUDE_PROJECT_DIR/.phd/cloud-hook.mjs\" map UserPromptSubmit || true # phd-cloud" } ] }
```

The first is appended to the `hooks.SessionStart` array, the second to `hooks.UserPromptSubmit`. Each is one matcher group whose inner `hooks` is an **array** of handlers, which is the shape Claude Code's settings require (an object there is a settings error).

**The `map` mode of the script:**
- Same rules as the script's other modes: curl only, no credentials read, exit 0.
- **Deadline.** Each run has one overall deadline below its entry's timeout: **8 s** for SessionStart (timeout 10) and **4 s** for UserPromptSubmit (timeout 5). `git rev-parse HEAD` and `git symbolic-ref --short -q HEAD` (via `execFileSync("git", [...])`) get ≤ 1 s each; curl gets `--max-time` = the time left minus 300 ms, and is skipped when less than 500 ms is left. (The previous 2 s + 2 s + 6 s and 2 s + 2 s + 3 s sums reached or passed the timeouts, so Claude Code could kill the script mid-write.) The scope is `app.<x>` when cwd is under `apps/<x>/` of a bench, else `repo`.
- **SessionStart:** `GET …/codemap/q/map?for=session&format=text&scope&part&branch&commit=<HEAD>`. Print the text (the server's `for=session` render is fixed at 4,000 chars, §7.1). On any failure, print nothing.
- **UserPromptSubmit:**
  1. Run `promptCandidates`, inlined from `engine/names.mjs` at `/* @inline */`. It must stay import-free and at most 150 lines, including the token-shape part of `looksSecret` it needs; a test asserts the generated script stays within clouddocs' 600-line cap.
  2. Drop every candidate for which the token-shape or entropy check is true (the prompt is user text and the candidates travel in a URL to the dashboard, where request logs may keep them).
  3. No candidates: nothing.
  4. Else `GET …/q/focus?format=text&q=…&scope&branch&commit` (the server answers ≤ 1,000 chars and ≤ 8 rows, as the local hook does).
  5. Drop rows already in `.phd/state/cloud.json` `mapShown` (≤ 400; the git-ignored state file of clouddocs §8, the only file this mode writes). Print the rest.

### 12.6 `promptCandidates(prompt)` (`engine/names.mjs`; exact)

- **Backticked:** `` /`([^`\n]{2,120})`/g ``. Each is split into path or identifier candidates by the rules below.
- **Paths:** `/(?:^|[\s"'(])((?:[\w@.+\[\]()-]+\/)+[\w@.+\[\]()-]+|[\w@+-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|kts|swift|dart|php|rb|cs|cpp|cc|cxx|hpp|h|c|vue|svelte|css|scss|html|json))(?::(\d+))?/g`
- **Identifiers:** `/\b[A-Za-z_$][A-Za-z0-9_$]{2,}(?:(?:\.|::|#)[A-Za-z_$][A-Za-z0-9_$]*)*\b/g`. Kept only when **specific**, meaning any of:
  - backticked
  - contains `[a-z][A-Z]`
  - contains an inner `_`
  - Pascal with 2+ humps
  - qualified with `.`, `::` or `#`
  - length ≥ 8 and not in the `STOPWORDS` list (≈ 400 common English words + the keywords of the §4.1 languages)
- At most 20 candidates, in first-seen order.

---

## 13. SOP, skill and MCP instructions (exact texts)

### 13.1 `the-phd-engineer/SKILL.md`: Working Protocol §1

Add this subsection directly after the step that tells Claude to read the connected components. Find it by text, not line number.

```markdown
### Use the code map before reading code

The session starts with a ranked code map (`[Code map] …`), and a prompt that names code gets `EDIT / READ` lines. Each row is a file and the line range of one definition.

1. **Look it up first.** `phd_find_symbol(name)` (where it is defined), `phd_file_outline(path)` (a file's definitions), `phd_related_files(path)` (what it uses and what uses it), `phd_find_refs(name)` (callers), `phd_code_map(focus)` (a ranked view around a path or name), `phd_code_search(words)` (when you do not know the name).
2. **Read only those lines.** Read with `offset` = the first line and `limit` = last − first + 1; widen by about 20 lines when you need context. Open a whole file only when you will change most of it, it is short (under about 200 lines), or the map has no answer.
3. **Before you change a definition,** run `phd_find_refs` on it and check every caller the change affects.
4. **The map matches names, not types.** Confirm a reference by reading its line before you act on it. If the name is not on the line the map gave, the file changed: call `phd_file_outline(path)` again (on a linked machine it re-reads the file), or search the name in that file.
5. **Read the doc it names.** A row's `doc …` / "explained in …" is the component doc for that code: read it before you change the code, and update it when behaviour changes.
```

**"Working through the dashboard" section:** add one bullet:

```markdown
- **Code map:** the six `phd_code_*` / `phd_find_*` tools answer from the code map: locally from your working tree through `phd mcp`, or from the last uploaded map in cloud sessions. `phd map status` shows how fresh it is; `phd map` refreshes and uploads it.
```

### 13.2 `the-phd-engineer/cloud/SKILL.md` (clouddocs §10.4): "Rules that are easy to miss"

Add:

```markdown
- Find code with `phd_find_symbol` / `phd_file_outline` / `phd_code_map` and Read only the line ranges they give. The map can be a few commits behind your checkout: confirm the name is on the line.
```

### 13.3 `MCP_INSTRUCTIONS` (`tools.ts`): one more line (exact)

```text
"To find code, call phd_find_symbol, phd_file_outline or phd_code_map before reading files: they return path:first-last line ranges from the project's code map; then read only those lines, and call phd_find_refs before changing a definition."
```

### 13.4 Standard SOP step (`src/lib/sopSeed.ts`, new projects only; existing SOPs are untouched)

```text
Use the code map: find code with phd_find_symbol / phd_file_outline / phd_code_map, read only the line ranges they give, and run phd_find_refs on any definition you change.
```

---

## 14. Dashboard: Code → Map

### 14.1 Placement and files

- **Placement:** `CodeTab.tsx` SubTabs become `Features · Stack · Directory · Map · Git · Frappe · Rust`. The sub-tab id is `map`, following the existing sub-tab URL pattern.
- **New folder** `src/components/project/codemap/`:
  - `CodeMapView.tsx`
  - `SymbolSearch.tsx`
  - `SymbolDrawer.tsx`
  - `FileOutline.tsx`
  - `TopFiles.tsx`
  - `useCodeMap.ts` (fetch + `useLive` on area `index`)
  - `format.ts` (pure helpers)
  - `README.md`
- **Components:** only the existing ones from `docs/ui-spec.md`: SubTabs, EmptyState, Badge, Drawer, RelativeTime, CopyButton, and the input and list classes. **No canvas, no SVG graph, no node-link diagram.**

### 14.2 Layout

1. **Meta line:** `Map of {label} @ {sha8} ({branch}) · {files} files · {defs} definitions · mapped <RelativeTime> on {device}`. Then a scope select (only when > 1 scope) and a branch select (only when > 1 branch).
2. **Search:** an input with placeholder `Search symbols, files or words`. Debounced 200 ms, minimum 2 chars. It calls `q/symbol`, then `q/search` when the symbol view finds fewer than 10.
   - Kind chips: `All · Components · Routes · Functions · Classes · Types · Styles`
   - A toggle: `Files without a component doc`
3. **Results list:** one row per hit.
   - Name and kind Badge.
   - `path:line-end` in mono.
   - An `explained in {doc}` link when there is one: to the cloud docs `code/` view (`?tab=docs&path=code/<docPath>`), or plain mono text when the mirror has no such file.
   - Selecting a row opens **SymbolDrawer**:
     - signature (mono)
     - doc line
     - "Explained in …"
     - References grouped by file (from `q/refs`, collapsible, first 3 files open)
     - CopyButtons: `Copy path:line` and `Copy Read hint`. The hint is `Read {path} offset={line} limit={end-line+1}`.
4. **Empty search:** **TopFiles**, the 30 highest-ranked files from `q/map?format=json`, each with its top 3 definitions.
5. **File outline:** selecting a file (row, top file, or the path box with `q/files` autocomplete) shows **FileOutline**:
   - the nested definitions with line ranges
   - imports
   - "Used by" (top 10 with counts)
   - "Tests that reach it"
   - "Siblings"
   - "Docs"

   Every path is a button that opens that file's outline.

### 14.3 Devices, states and copy

- **Phone:** one column; the drawer is full screen; the outline replaces the list with a Back button.
- **Tablet:** list + drawer.
- **Desktop:** list (left), outline (right), drawer over the outline.
- **Keyboard:** `/` focuses search; ↑/↓ move; Enter opens; Esc closes.
- **Empty:**
  - No map: `<EmptyState title="No code map yet" body="On a machine where this project is linked, run phd map. It maps definitions, references and docs so Claude reads only the lines it needs." />` with a CopyButton for `phd map`.
  - Map present, no hits: `Nothing named that. Try fewer letters, or search words.`
- **Copy rules** (ui-spec): sentence case, no emoji; refs, paths and code in mono.

### 14.4 JSON shapes (`engine/contract.d.ts`, `format=json`)

```ts
interface DocRef { path: string; line: number; heading: string | null }
interface SymbolHit { path: string; line: number; end: number; kind: string; name: string; qualified: string; sig: string; doc: string | null; docRef: DocRef | null; usedBy: number; part: string | null; core?: string }
interface SymbolAnswer { header: Header; stage: "exact" | "ci" | "prefix" | "substring"; hits: SymbolHit[]; more: { path: string; count: number }[] }
interface RefsAnswer { header: Header; def: SymbolHit; total: number; byHow: Record<string, number>; files: { path: string; rows: { line: number; enclosing: string | null; how: string }[] }[]; more: number; also: SymbolHit[] }
interface OutlineRow { line: number; end: number; kind: string; name: string; short: string; children: OutlineRow[] }
interface Outline { header: Header; path: string; lang: string; lines: number; tier: string; doc: DocRef | null; imports: string[]; rows: OutlineRow[]; styles: { line: number; kind: string; name: string }[]; usedBy: { path: string; count: number; names: string[] }[]; tests: string[]; siblings: string[] }
interface Related { header: Header; uses: { path: string; names: string[] }[]; usedBy: { path: string; names: string[]; count: number }[]; tests: string[]; siblings: string[]; close: string[]; docs: string[] }
interface MapAnswer { header: Header; files: { path: string; doc: string | null; rows: { line: number; end: number; kind: string; short: string }[] }[]; more: number; text: string }
interface Header { project: string; scope: string; app: string | null; part: string | null; commit: string; branch: string; dirty: number; source: "local" | "uploaded"; builtAt: string; device: string | null; note: string | null; files: number; defs: number }
```

---

## 15. Privacy and security

### 15.1 What leaves the machine (exhaustive)

Only these leave the machine:
- paths
- language ids
- line numbers and counts
- definition names and kinds
- signature lines (§2.3: cut, string-scrubbed)
- first doc-comment lines (§2.3; off with `--doc-lines off`)
- reference names, lines and enclosing definition names
- resolved import paths and package names
- doc paths and **headings** (already mirrored by cloud docs, clouddocs A1)
- style **names**
- git blob ids, commit, branch
- device id

**Never:** bodies (including one-line bodies, §2.3 body cut), other comments, string or template literals (the only exception is a ≤ 24-char non-secret literal inside a type definition, §2.3), constant, field and default values, CSS values, relative or absolute import specifiers (§2.5), file contents, text-scan lines (§11.3), the user's prompt text (web-hook candidates are names only and pass `looksSecret`, §12.6), absolute paths.

### 15.2 Secrets (`engine/secrets.mjs`; used by the agent before hashing and again by the server)

- **Never-read files** (matched on the basename, case-insensitive):
  - `.env`, `.env.*` (except `.env.example`, `.env.sample`, `.env.template`)
  - `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`
  - `id_rsa*`, `id_ed25519*`
  - `credentials*.json`, `*.secret`
  - `secrets.<data ext>` where the extension is one of `json yaml yml toml env ini cfg conf properties plist xml txt` (source files such as `secrets.py` or `engine/secrets.mjs` are read normally; their literals are scrubbed like any other file's)
  - `service-account*.json`
  - `google-services.json`, `GoogleService-Info.plist`
  - `.npmrc`, `.pypirc`, `.netrc`
  - `*.tfstate`, `*.tfvars`
  - `site_config.json` and `common_site_config.json` (Frappe)
- **`looksSecret(s)`** is true when `s` contains any of:
  - a known token shape, each anchored with the left boundary `(?<![A-Za-z0-9_-])` so that CSS and identifier text such as `task-list-item-checkbox-wrapper` (which contains `sk-` + 26 chars) does not match: `AKIA[0-9A-Z]{16}`, `ASIA[0-9A-Z]{16}`, `gh[pousr]_[A-Za-z0-9]{20,}`, `github_pat_\w{20,}`, `glpat-[\w-]{20,}`, `xox[abprs]-[\w-]{10,}`, `sk-[A-Za-z0-9_-]{20,}`, `sk-ant-[\w-]{20,}`, `AIza[0-9A-Za-z_-]{35}`, `ya29\.[\w-]{20,}`, `npm_[A-Za-z0-9]{36}`, `SG\.[\w-]{16,}\.[\w-]{16,}`, `hf_[A-Za-z0-9]{30,}`, `-----BEGIN [A-Z ]*PRIVATE KEY-----`, a JWT `eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}`, or a URL with credentials `\w+://[^/\s:@]+:[^/\s@]+@`
  - **only where prose or literal contents are checked (see Action):** a run of ≥ 20 chars from `[A-Za-z0-9+/=_-]` with Shannon entropy ≥ 3.5 bits/char and at least 3 of the classes lower/upper/digit/symbol
- **Action:**
  - **names** (definitions, references, style names) and bare code tokens in `sig`/`short`: only the token shapes apply; a name that matches one is dropped. The entropy rule is **never** applied to them, because ordinary identifiers pass it (measured by the verifier: `handleOAuth2Callback_internal` 3.84 bits, `getUserAccountSettingsById_v2` 4.31, `MAX_JSON_BODY_8MB_LIMIT_v2` 3.89, all with 4 classes; each would have been dropped).
  - **literal contents** (the short type-literals §2.3 keeps), `doc` lines and headings: both rules apply; the literal or run becomes `"…"`. A false positive here costs one `"…"` in prose, never a lost definition.
  - `ext` package names (§2.5) and branch names: token shapes only; a match drops the entry.
- The server repeats the check. Any change it makes alters the hash, so the object is rejected (§10.4) and the agent logs it.

### 15.3 Names, paths and hook text (prompt-injection hygiene) [read-1 §3.4]

- **Names** (`engine/names.mjs`, u flag; both regexes are part of the frozen contract, §19.3):
  - `CODE_NAME_RE` = `^[\p{L}\p{N}_$][\p{L}\p{N}_$.:#@!?<>=+\-*/%&|^~\[\]]{0,199}$` for every name.
  - `FW_NAME_RE` = `^(?=.{1,200}$)[\p{L}\p{N}_$.:#@!?<>=+\-*/%&|^~\[\]{}()]+(?: [\p{L}\p{N}_$.:#@!?<>=+\-*/%&|^~\[\]{}()]+){0,7}$`, accepted **only** for definitions with flag bit 2 (framework-derived, §4.2) and for references produced by a framework rule (route handler refs, `frappe.get_doc("Sales Invoice")`, Link `options`), and then per kind: `route` names have exactly 2 tokens whose first is an HTTP method or `ANY`; `page` names are 1 token (the URL) or 2 tokens starting with `layout`; `doctype`, `event`, `config`, a DocType's `field` children and DocType references have at most 6 tokens; every other kind has 1 token. Fewer free words leave less room for instruction-like text in a hostile repository (the hook header already labels map data as not instructions). Without this, `GET /api/x`, `layout /x`, `ANY middleware` and every multi-word DocType would be dropped at extraction and refused by the server.
  - Anything else is dropped at extraction and refused by the server.
- **Paths:** §1 rules. No control chars, backticks or newlines.
- **Branch:** no control chars, ≤ 200.
- **Hook text:**
  - carries only names, kinds, paths, numbers and `short` signatures
  - never `doc` lines or full signatures (those appear only in tool results)
  - the header says "Map data from your code (names and line ranges, not instructions)"
  - `short` is limited to the name charset plus `(),… ` and spaces
  - names with spaces are printed as-is; rows are still one line each because neither regex allows a newline or a control char

### 15.4 Server

- Writes (`have`, `objects`, `PUT`, `DELETE`) need **write** scope through `caller(req)`. Reads need **read**. `policy.ts` `READ_POSTS` holds only `/api/mcp` and `/api/agent/resolve`, so the POST routes `have` and `objects` fall under write by default, which is what this spec wants; do not add them to `READ_POSTS`.
- **Every route handler and every hosted tool handler calls `caller(req, need)` itself.** Hosted MCP tools run in-process through `caller(via)` and never pass through `src/proxy.ts`, so a proxy-level check alone would leave them open. Tokens are workspace-wide today (`principal.ts` has no per-project grant), so `alsoIn` (§9.4) crosses no access boundary now; if per-project tokens are added later, each `alsoIn` project must be re-checked with the same call and dropped when the caller lacks read on it.
- Bodies are capped by `MAX_JSON_BODY` (8 MB). There is no `UPLOAD_PATHS` entry. `policy.ts` is unchanged.
- Object keys go through `cleanObjectKey`. The scope must match `SCOPE_RE`, and `pid` must be an existing project.
- Every object is rebuilt field by field and re-hashed (§10.4). Indexes in `defs` and `edges` are checked against table sizes at load, and bad rows are skipped.
- The per-project storage cap and LRU limits are in §10.5.
- The summary is assembled by the server, never taken from the client.

### 15.5 Device

- No repository code is executed.
- No repository-provided tool is run, except `git` through `lib/git.mjs` `SAFE_CONFIG` (the config that disables fsmonitor, hooks and pagers, and fails closed).
- Files are read with `readRegular`. Symbolic links are never followed.
- WASM runs in a child process with the size and time caps of §3.1.
- Map hooks make **no network calls**. Uploads happen only in background jobs through `lib/api.mjs`, which already sends the token and never prints it.

### 15.6 Reviewer checklist

- [ ] Grep the captured upload bodies in `codemap-privacy.test.mjs`: no planted canary appears (body text, long string, `.env` value, constant value, CSS value, token shapes, absolute temp path).
- [ ] A `.phdignore`d folder, a gitignored file, a symlink out of the repo and a FIFO are absent from every object.
- [ ] Hook output contains no `doc` line and no full signature.
- [ ] A server-side tampered object (extra field, long sig, secret-looking string, `..` path) is rejected and nothing is stored.
- [ ] `DELETE` and project purge remove every object under the prefix.

---

## 16. Licensing and attribution

- **`the-phd-engineer/THIRD_PARTY.md`** (new; added to package.json `files`). For each vendored item it lists name, version, licence, copyright line, source URL and the files that come from it:
  - web-tree-sitter 0.27.3 (MIT)
  - the 15 grammar wasm files (14 grammars; TypeScript ships `typescript` and `tsx`) and their official `tags.scm` (§3.3: all MIT; the Dart grammar's LICENSE file is MIT text although its package.json says ISC, so both texts are listed; the Swift and Dart wasm builds come from tree-sitter-wasm 2.0.5, MIT; Swift's `tags.scm` and LICENSE come from tree-sitter-swift 0.7.1; no `tags.scm` is taken from tree-sitter-wasm, whose README says grammar licences belong to the upstream authors and which ships no per-grammar LICENSE)
  - the untar helper (own code)

  The MIT and ISC licence texts are included once each, followed by every distinct copyright line. `lib/codemap/grammars/LICENSES/` keeps each package's original LICENSE file verbatim.
- **Algorithms re-implemented from Apache-2.0 projects** (aider repo map, ripwire ladder/prior; SCIP field numbers for CM7): THIRD_PARTY.md credits them under "Ideas and algorithms". When a file **translates code** rather than re-implementing an idea, its header says `Adapted from <repo>/<file> (Apache-2.0)` and THIRD_PARTY.md carries the Apache-2.0 text plus the project's NOTICE content, if any. Builders are expected to re-implement, not translate.
- **MIT code from codegraph or repomix**, if adapted, keeps a header line `Adapted from <repo>/<file> (MIT, © <holder>)` and is listed.
- **Never** copy code, queries or binaries from GPL / AGPL / PolyForm / ELv2 / FSL / non-commercial projects (§0.3). Helix queries (MPL-2.0, file-level copyleft) are not used. Universal Ctags (GPL-2.0) is not used. Serena's GPL-3.0 application code is ideas only; its MIT-licensed SolidLSP part is not needed either.
- phd-authored queries (`queries/*.scm` other than official copies) are the package's own work.
- `scripts/vendor-grammars.mjs` refuses a pin whose licence is not in `["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause"]`.
- The dashboard's engine copy is the package's own code. The dashboard ships no grammars.

---

## 17. Tests

### 17.1 Agent (`node --test test/`; zero dependencies)

Fixture repositories are written at test time with `test/helpers/fixtures.mjs` `writeTree`, from `test/helpers/codemapRepos.mjs`. **No fixture source files are committed under `test/`**: `node --test test/` would execute `.js/.mjs` files there.

| File | Covers |
|---|---|
| `codemap-engine.test.mjs` | Canonical JSON vectors (`test/fixtures/codemap/canonical-vectors.json`: input, canonical string, sha256). PageRank on hand graphs: uniform, seeded, dangling, ties, run twice → identical. Rank split. Lexical weights, penalties, saturation. Name-path parsing. `promptCandidates` table. |
| `codemap-render.test.mjs` | Every §7 and §11.3 text exact on `test/fixtures/codemap/snapshot-small.json`. Budgets never exceeded. Truncation line present. 1-based lines. |
| `codemap-secrets.test.mjs` | `looksSecret` positives and negatives table, including the false-positive table: identifiers that pass the entropy rule (`handleOAuth2Callback_internal`, `getUserAccountSettingsById_v2`, `MAX_JSON_BODY_8MB_LIMIT_v2`) are **kept** as names, and CSS/identifier text containing `sk-` (`task-list-item-checkbox-wrapper`) is not a token. Sig scrubbing: one-line body cut (`function f(a) { return db.query("…") }` → `function f(a)`), Python `def f(x): return SECRET`, arrow function body, default-parameter literal (`f(url = "https://…")`), decorator argument, field and property initialisers cut at `=`, constant cut at `=`. `ext` never holds a relative or absolute specifier. `secrets.py` is read; `secrets.json` is not. |
| `codemap-extract.test.mjs` | One fixture per §4.1 row, including Frappe (hooks.py, doctype JSON with a multi-word DocType name, whitelist, form events, dotted strings JS→Py), Next.js (route, page, layout, middleware, alias, barrel, namespace import, `as` alias), RN platform files, Electron IPC, Vue SFC template refs, Svelte/SvelteKit (`+page.svelte`, `+server.ts`), Angular (`@Component` selector + template tag), Express/NestJS routes, Astro frontmatter + `src/pages`, Tailwind v3/v4, HTML. Names with spaces (`GET /x`, `Sales Invoice`) pass `FW_NAME_RE` and survive the server cleaner. Each declares expected defs `(name, kind, line, end)` and edges. Tier 1 must find all; tier 0 must find those marked `rx: true`. |
| `codemap-resolve.test.mjs` | Shadowed locals give no edge. Kind rule. Each ladder rung with its weight. `>16` definers declined. |
| `codemap-incremental.test.mjs` | Edit one file: only it re-extracted (extractor spy). Rename. Delete vs skipped (cap). Racy mtime. HEAD moved with no file change. An edit to an already-dirty file changes `sig`. A crash after objects but before state leaves the old baseline. Content-addressed keys unchanged for untouched shards. **Non-git folder:** an edit changes `sig` and triggers re-extraction. **Tracked file deleted in the work tree** (still listed by `ls-files -c`): removed, never read. **File replaced by a symlink or a folder:** removed. **Unmerged paths** (a conflicted merge lists a path 3 times): one record. **Cap on the union**: 30,001 files with tests and `vendor/` → sources kept first. **Overlay on branch switch:** overlay written, then `git switch` to a branch where the file differs → the overlay is ignored (stamp mismatch) and deleted by the next refresh. **Hook vs refresh race:** a PostToolUse overlay write during a running refresh is neither lost nor able to corrupt `records/`. `repoGuard` not ok → `status` not run, non-git sig used. |
| `codemap-privacy.test.mjs` | §15.6 canaries through the fake dashboard. `.phdignore`, `.gitignore`, symlink, FIFO, never-read files. `--doc-lines off`. |
| `codemap-worker.test.mjs` | Corrupt wasm (sha mismatch) → regex. Parse timeout → regex. Worker crash → respawn. Recycle after N. `tree.delete` called (spy). |
| `codemap-grammars.test.mjs` | Every vendored file's sha256 = `pins.json`. Every pin's licence is allowed and listed in THIRD_PARTY.md. All 15 grammar files load and run their query on a 3-line sample. |
| `codemap-bench.test.mjs` | Temp bench with `apps/frappe` (remote github.com/frappe/frappe) + `apps/custom`. Scopes `app.custom` only uploaded. Core definitions answer locally with the label. |
| `codemap-hooks.test.mjs` | Output JSON shape and caps for each event. Cold index → no output + detached build. Prompt gate (no code → silent; harness prompts and > 8 KB skipped). Dedup and re-stat. Edit re-extract (overlay file, not `records/`) + impact note once. Bash git → detach, for the git-regex table (`git -C x commit`, `git -c k=v rebase`, `git restore`, `git stash`, not `git status`, not `git commit-tree`). Stop with a changed porcelain sig → detach. `git status` timeout → stored `dirtyPaths`. `PHD_MAP_HOOK_BUDGET_MS=99999` is clamped to 4,000. `PHD_MAP_SESSION_CHARS=50000` is clamped to 9,000. Session files: one per session, pruned. `PHD_MAP=off`. Timer fires → exit 0, no output. Never exits 2. Settings install/remove with `map:` entries is idempotent. |
| `codemap-mcp.test.mjs` | `phd mcp` answers the six tools locally for the linked project (fake dashboard sees no request), by id and by the stored `#ref`. Forwards for other projects, an unknown `#ref`, `alsoIn`, or another branch. `tools/list` online and offline: each of the six appears exactly once. |
| `codemap-upload.test.mjs` | have → objects → PUT. Second run uploads only changed objects. 6 MB batching; a maximum-size object travels alone. 409 `missing` → `uploaded.json` pruned, re-upload, one retry. 409 `engine` → `lastError` names who must update. 503 lease → retried. 413 and 422 handling. Throttles. Per-link `upload off` survives deleting `state.json`; `.phd.json` `codemap.upload: false` disables uploads and cannot enable them. **Size-chunking:** a synthetic snapshot with 400,000 defs, 400,000 edges, 30,000 files and 5,000 docs × 200 headings yields only objects ≤ 6,000,000 bytes, ≤ 1,024 manifest keys, and the `MAX_HEADINGS` / `MAX_DEFS` drops counted in `stats`. |
| `codemap-cli.test.mjs` | Every `phd map` subcommand's output matches the tool texts. `--git-hooks on/off` block exact, inserted after the shebang of an existing hook that ends in `exit 0`; works in a **linked worktree** (`git rev-parse --git-path hooks`); refused with `core.hooksPath`. Per-link settings are written to `config.json`. |
| `codemap-rankcheck.test.mjs` (skipped unless `PHD_RANKCHECK_DIR` is set) | Re-runs the spike's overlap@20 vs the TypeScript checker graph for ×1.7 and ×10 (§5.2). Prints both. |
| `codemap-limits.test.mjs` | `LIMITS.MAX_FILES` and `MAX_PARSE_SIZE` equal the values in `lib/index/walk.mjs` text. After `installSkill` into a temp home, the installed copy's grammars pass the `pins.json` sha256 check. |
| `cloudHook.test.mjs` (edit; clouddocs file) | **map mode:** SessionStart and UserPromptSubmit against the fake dashboard; the settings entries are arrays of handlers; overall deadline respected with a slow fake (8 s / 4 s, curl `--max-time` shrinks); a secret-shaped prompt candidate is never sent; `mapShown` dedup; generated script ≤ 600 lines; nothing printed with `CLAUDE_CODE_REMOTE` unset. |

### 17.2 Dashboard (`npm test`; memory stores; Firestore emulator where named)

| File | Covers |
|---|---|
| `test/codemapClean.test.ts` | `cleanObject` per kind: unknown fields dropped, every cap, names, paths, secrets, floats refused. A hash mismatch is rejected. The vectors file is the same bytes as the agent's: `test/fixtures/codemap/canonical-vectors.json`, compared to `../the-phd-engineer/test/fixtures/codemap/` when present, skipped otherwise. |
| `test/codemapRoutes.test.ts` | have/objects/PUT/DELETE/GET + every `q/{view}`. Write scope required for writes; read scope enough for reads; no token and another workspace's token refused on every view and on the hosted tools (in-process path). Body cap. Bad key shape (not 64 hex) and `data` as a string rejected. `DELETE` without `scope` → 400. 409 `missing` when a listed key is absent; 409 `engine`. Unknown project 404. Device attribution. Live event. Synthetic worst-case summary (20 branches × 3, 200-byte names, 3-byte chars) < 96 KB. History 3, branches 20, `gc` flag. Two concurrent PUTs of one scope both land (lease). `bytes` survives a PUT that races an `objects` call. Snapshot fallback: no `branch` entry → `main`/`master`/`trunk` before `latest`. Summary docs without `v` and `_lease.*` docs are not listed. |
| `test/codemapQuery.test.ts` | Engine answers on `snapshot-small.json` (copied from the agent fixture): byte-equal to the agent's `codemap-render` expectations. Snapshot choice by branch and commit. Stale note. `alsoIn` across a group and an app connection. |
| `test/codemapSweep.test.ts` | Unreferenced objects older than 24 h deleted; fresh ones kept; `bytes` recomputed; project purge removes everything; project cap 413. **Race:** a PUT that makes an old non-live object live while the sweep runs → the object is kept (lease) or the PUT answers 409 `missing`, never a stored manifest with a deleted key. Every scope is swept weekly even with `gc: false` (orphans of an upload without PUT removed). |
| `test/codemapFormat.test.ts` | `format.ts` helpers of the Map view (§14): ranges, labels, relative paths. |
| `test/codemapEngineCopy.test.ts` | Each `src/lib/codemap/engine/*` equals the agent's file after its first line, when `../the-phd-engineer/` exists. |
| `test/codemap.firestore.test.ts` | On the emulator: summary write/read, size guard, `deleteWhere(codeMaps(pid))`. |
| `test/mcp.test.ts` (edit) | Count 73. The six schemas equal `engine/tools.mjs`. `_meta.anthropic/alwaysLoad` on exactly two tools. Read scope can call them. |

### 17.3 End to end (`the-phd-engineer/test/codemap-e2e.test.mjs`; runs only with `PHD_E2E_URL` + `PHD_E2E_TOKEN` against a local dashboard on the Firestore emulator and the fs object store)

1. Link a fixture repo.
2. `phd map` uploads.
3. Hosted `tools/call phd_find_symbol` equals the local answer, except the source line.
4. Commit a change, then run the PostToolUse Bash hook: a new manifest appears within 30 s.
5. `DELETE` cleans up.

---

## 18. Documentation

- **`ARCHITECTURE.md`: the next free ADR number** (this design says ADR-020 throughout; that number was taken on 24 Dec 2026):

  > **ADR-020 — The code map is built on the device, ranked per question, and uploaded as names and line ranges only.**
  > *Context:* Claude reads whole files to find code, and cloud sessions without the checkout cannot navigate code at all. *Decision:* `phd map` builds a per-scope map of definitions, references, imports and component docs with web-tree-sitter (regex fallback) on the machine that has the code; it is ranked with personalised PageRank seeded by what the session is working on, and injected under strict budgets by hooks. The same content-addressed snapshot is uploaded (names, signature lines, doc first lines, locations; never bodies), validated field by field and re-hashed by the server, and answered by the same six MCP tools from one engine copied into the dashboard. *Rejected:* LSP daemons (cloud sessions cannot run them), embeddings (measured gain +0.006 NDCG), a persistent full-text index (a scan costs 10–208 ms plus 37–421 ms of reads on a warm cache), and any graph picture (removed with the Mind map, ADR-006). *Consequences:* references are name-based (96% precise on this codebase after the kind rule and the local-binding filter), so tools say "read a line to confirm"; the map can lag a checkout by a commit, so answers carry the commit.

- **`docs/cloud-contract.md`: new §15 "Code map":**
  - routes (§10.4)
  - object kinds and canonical hashing (§10.2)
  - summary shape (§10.3)
  - limits (§10.5)
  - privacy list (§15.1)
  - query views (§11.2)
  - tool names and the `_meta` field (§11.1)
  - and §10 "server never reads the machine" gets one sentence: the code map is produced by devices only.
- **READMEs** (each new folder gets one; each new non-trivial file is described there or in a sibling `<name>.md`, per clouddocs A1):
  - `the-phd-engineer/lib/codemap/README.md` (pipeline, files, invariants), written and owned by **CM2** only. CM3 describes its files in siblings (`hook.md`, `refresh.md`, `upload.md`, `localTools.md`) and records the §20.1 spike outcomes in `lib/codemap/SPIKES.md`; CM6 does not edit either folder's docs.
  - `lib/codemap/extract/README.md`, `lib/codemap/engine/README.md` (the copy rule)
  - `lib/codemap/grammars/README.md` (pins, vendoring, licences)
  - updates: `lib/README.md`, `lib/commands/README.md`, `test/README.md`, `hooks/README.md`, `README.md` (commands)
  - dashboard: `src/lib/codemap/README.md`, `src/app/api/projects/[id]/codemap/README.md`, `src/components/project/codemap/README.md`, and updates to `src/lib/README.md`, `src/app/api/README.md`, `src/app/api/mcp/README.md`, `src/lib/store/README.md` (the `codemap/` prefix and the `codeMaps` collection), `src/components/README.md`
- **`docs/ui-spec.md`:** the Map sub-tab (§14) and the no-graph rule.
- **Guide** (`src/lib/guide.ts`, `phd_guide`): a "Code map" entry covering what it is, `phd map`, the six tools, privacy in one sentence, and how to turn hooks off.
- **Endpoints file** `the-phd-engineer/the-phd-engineer-project-dashboard endpoints.md` and the repository `readme.md`: the new routes and the command.

---

## 19. Build split

### 19.1 Order

```text
Day 0  CM1 commits the CONTRACT alone (19.3) ─┬─> CM1 engine ──────────────┬─> CM4 dashboard backend + MCP ──> CM5 UI ─┐
                                              ├─> CM2 extraction + store ─┴─> CM3 agent integration ──────────────────┤
                                              └─> CM6 docs (draft) ───────────────────────────────────────────────────┴─> CM6 final pass, E2E (17.3)
                                                                                       CM7 SCIP overlay (optional) after CM3
Gates from the cloud-docs build: CM4 edits shared dashboard files only after clouddocs G1 has merged;
CM3 edits shared agent files only after clouddocs G3 has merged; CM5 after G2 for src/components/README.md.
```

- CM2 and CM1 run in parallel from day 0. CM5 can start on day 0 against `engine/contract.d.ts` with a mock, then switch to CM4's routes.
- **Rebase rule** (as in clouddocs §14.1):
  - Rebase on the latest commit of the security team and the cloud-docs groups before starting, and again before merging.
  - Edits to a shared file (§19.4) stay small and local. Never reformat or reorder code you do not change.
- After CM6 changes `SKILL.md` / `cloud/SKILL.md`, CM4 runs the clouddocs `npm run sync-skill` and commits `bundle.generated.ts`. That file stays CM4's.

### 19.2 Groups (file lists are disjoint)

**CM1 — engine and contract** (agent, pure ESM, no I/O; depends on: none)
- **New:**
  - `the-phd-engineer/lib/codemap/engine/`: `contract.mjs`, `contract.d.ts`, `canonical.mjs`, `clean.mjs`, `tools.mjs`, `snapshot.mjs`, `rank.mjs`, `lexical.mjs`, `query.mjs`, `render.mjs`, `names.mjs`, `secrets.mjs`, `index.mjs`, `index.d.ts`, `README.md`
  - `the-phd-engineer/scripts/sync-codemap-engine.mjs`
  - tests: `test/codemap-engine.test.mjs`, `test/codemap-render.test.mjs`, `test/codemap-secrets.test.mjs`, `test/codemap-rankcheck.test.mjs`, `test/codemap-limits.test.mjs`
  - fixtures: `test/fixtures/codemap/canonical-vectors.json`, `test/fixtures/codemap/snapshot-small.json` (hand-written, 5 files)
- **Scope:** §1, §5.2 constants, §6, §7, §10.2 canonical form, §10.5, §11.1, §11.3 texts, §12.6, §14.4 types, §15.2–§15.3.

**CM2 — extraction, grammars, local store** (agent; depends on: CM1 day-0 contract)
- **New:**
  - `the-phd-engineer/lib/codemap/`: `scope.mjs`, `files.mjs`, `ignore.mjs`, `langs.mjs`, `resolve.mjs`, `docs.mjs`, `build.mjs` (refresh steps 1–7 with an `upload` callback, §8.2), `store.mjs` (records, objects, overlay), `git.mjs` (§8.2 git wrapper), `pool.mjs`, `worker.mjs`, `README.md` (sole owner)
  - `lib/codemap/extract/`: `regex.mjs`, `treesitter.mjs`, `frameworks.mjs`, `styles.mjs`, `doctype.mjs`, `sig.mjs`, `README.md`
  - `lib/codemap/grammars/`: `web-tree-sitter.js`, `web-tree-sitter.wasm`, 15 grammar `.wasm` files (14 packages), `pins.json`, `LICENSES/*`, `README.md`
  - `lib/codemap/queries/*.scm`: official `tags.scm` copies, the 17 spike files the spike loads (§3.3), new `locals-<lang>.scm` and `dart.scm`
  - `scripts/vendor-grammars.mjs`, `scripts/untar.mjs` (from `spike/untar.mjs`)
  - `the-phd-engineer/THIRD_PARTY.md` (sole owner; CM1 sends CM2 its "Ideas and algorithms" credits — aider, ripwire, semble, codegraph — and never edits the file; CM1 re-implements, it does not translate code)
  - tests: `test/codemap-extract.test.mjs`, `codemap-resolve.test.mjs`, `codemap-incremental.test.mjs`, `codemap-privacy.test.mjs` (asserts on the built objects in the cache), `codemap-worker.test.mjs`, `codemap-grammars.test.mjs`, `codemap-bench.test.mjs`
  - helper: `test/helpers/codemapRepos.mjs`
- **Edited:** `the-phd-engineer/package.json`:
  - `files` gains `THIRD_PARTY.md`
  - scripts `vendor-grammars`, `sync-codemap-engine`
  - shared with clouddocs G3
- **Reads but never edits:** `lib/index/{walk,frappe,rustImports,tech}.mjs`, `lib/git.mjs`, `lib/safeFiles.mjs`, `lib/lock.mjs`, `lib/paths.mjs`.
- **Scope:** §2, §3, §4, §5.1–§5.3 (building), §8.1–§8.3, §9.2–§9.3 (scoping), §16.

**CM3 — agent integration: command, hooks, local MCP, upload, web hook** (depends on: CM1, CM2; clouddocs G3 merged)
- **New:**
  - `lib/codemap/hook.mjs` (+ session files, §12.4), `localTools.mjs`, `upload.mjs` (refresh step 8), `refresh.mjs` (background job, throttles, lock, `again`, git-hook block; calls CM2's `build.mjs` `refresh` with the upload callback), their sibling `.md` files, `SPIKES.md`
  - `lib/commands/map.mjs`
  - tests: `test/codemap-hooks.test.mjs`, `codemap-mcp.test.mjs`, `codemap-upload.test.mjs` (also greps captured bodies for the §15.6 canaries), `codemap-cli.test.mjs`, `codemap-e2e.test.mjs`
- **Edited** (all shared with clouddocs G3):
  - `bin/cli.mjs`: help, `map`, the `hook map` fast path
  - `lib/settings.mjs`, `hooks/hooks.json`, `hooks/README.md`
  - `lib/mcp.mjs`: local answering, the by-name `tools/list` merge
  - `lib/project.mjs`: `rememberLink` gains an optional `ref` (§11.4)
  - `lib/commands/status.mjs`: `phd status` / `phd doctor` code-map lines
  - `lib/commands/push.mjs`: `phd sync` also maps; index push on the commit trigger
  - `lib/commands/link.mjs`: first background map
  - `lib/cloudWiring.mjs`: the two web entries
  - `templates/cloud-hook.mjs`: `map` mode; `engine/names.mjs` added to the inline list
  - `lib/README.md`: the write rule gains the opt-in git-hook item
  - `lib/commands/README.md`, `test/README.md`
  - `test/helpers/fake-dashboard.mjs`: the codemap routes, mirroring the server's refusals
  - `test/hooks.test.mjs`, `test/setup.test.mjs`, `test/mcp.test.mjs`, `test/cloudHook.test.mjs`
- **Not edited any more:** `lib/state.mjs` (session state and per-link settings moved out of `state.json`, §9.1, §12.4). Per-link settings use the existing `lib/config.mjs` `saveConfig` without changing it.
- **Scope:** §8.4–§8.5, §9.1, §9.4 (forwarding), §10.4 (client side), §11.4, §12.

**CM4 — dashboard backend and MCP** (depends on: CM1 day-0 contract and engine; clouddocs G1 merged)
- **New:**
  - `src/lib/codemap/engine/*`: the generated copy, refreshed by `sync-codemap-engine`
  - `src/lib/codemap/store.ts` (summary docs, objects, LRU, `forgetCodeMaps`, `sweepCodeMaps`), `clean.ts` (engine `cleanObject` + server checks), `query.ts` (`loadSnapshot`, views), `README.md`
  - routes: `src/app/api/projects/[id]/codemap/route.ts`, `codemap/have/route.ts`, `codemap/objects/route.ts`, `codemap/q/[view]/route.ts`, `codemap/README.md`
  - tests: `test/codemapClean.test.ts`, `test/codemapRoutes.test.ts`, `test/codemapQuery.test.ts`, `test/codemapSweep.test.ts`, `test/codemapEngineCopy.test.ts`, `test/codemap.firestore.test.ts`
  - fixtures (copies): `test/fixtures/codemap/canonical-vectors.json`, `test/fixtures/codemap/snapshot-small.json`
- **Edited** (shared with clouddocs G1 and/or the security team):
  - `src/app/api/mcp/tools.ts`: six tools from `engine/tools.mjs`; the §13.3 line
  - `src/lib/mcp/rpc.ts`: `meta` → `_meta`
  - `src/lib/store/bucketLayout.ts`, `src/lib/store/collections.ts`
  - `src/lib/files.ts`: sweep; purge hook in the bin loop
  - `src/app/api/trash/[id]/route.ts`, `src/app/api/trash/route.ts`: read the entry first; on a `project` entry, call `forgetCodeMaps` + `forgetProjectDeviceData` after the purge
  - `src/app/api/mcp/README.md`, `src/lib/store/README.md`
  - `test/mcp.test.ts`
  - `src/lib/skill/bundle.generated.ts` (regenerated only)
- **Scope:** §10, §11.1–§11.3 (server), §13.3, §15.4, §17.2.

**CM5 — dashboard UI** (depends on: CM4 routes; types from `engine/contract.d.ts`)
- **New:** `src/components/project/codemap/`: `CodeMapView.tsx`, `SymbolSearch.tsx`, `SymbolDrawer.tsx`, `FileOutline.tsx`, `TopFiles.tsx`, `useCodeMap.ts`, `format.ts`, `README.md`; `test/codemapFormat.test.ts`
- **Edited:** `src/components/project/CodeTab.tsx`; `src/components/README.md` (shared with clouddocs G2)
- **Never edits** `src/lib/**` or `src/app/api/**`.
- **Scope:** §14.

**CM6 — skill, SOP wording, docs** (depends on: CM1 contract; final pass after CM3–CM5; wording only, no behaviour)
- **Edited:**
  - `the-phd-engineer/SKILL.md` (§13.1), `the-phd-engineer/cloud/SKILL.md` (§13.2), `the-phd-engineer/README.md`
  - `the-phd-engineer/the-phd-engineer-project-dashboard endpoints.md`
  - `the-phd-engineer-project-dashboard/ARCHITECTURE.md` (ADR-020), `docs/cloud-contract.md` (§15 + the §10 sentence), `docs/ui-spec.md`
  - `src/lib/guide.ts`, `src/lib/sopSeed.ts` (§13.4)
  - `src/lib/README.md`, `src/app/api/README.md`
  - dashboard `README.md`, `START-HERE.md` (one line)
  - `/home/user/the-phd-engineer/readme.md`
- **Scope:** §13.1, §13.2, §13.4, §18.

**CM7 — SCIP overlay** (optional; depends on: CM3 merged)
- **New:** `lib/codemap/scip.mjs` (from `spike4/scip-reader.mjs`), `test/codemap-scip.test.mjs`.
- **Edited:** `lib/commands/map.mjs` (`--scip`) and `lib/codemap/build.mjs` (overlay merge). These are the only files it shares with CM2/CM3, and it edits them after both have merged.
- **Scope:** §3.4.

### 19.3 The shared contract (CM1's day-0 commit; frozen unless every group agrees)

1. `engine/contract.mjs` + `contract.d.ts`:
   - `SCOPE_RE`, `KINDS`, `LIMITS`
   - the `how` values (`scip import string local dir unique name`)
   - object kinds and shapes (§10.2), `FileRecord` (§2.1), JSON answer shapes (§14.4)
2. `engine/canonical.mjs` + `test/fixtures/codemap/canonical-vectors.json`.
3. `engine/tools.mjs`: the six tool definitions (§11.1), names and arguments frozen.
4. `engine/clean.mjs` signature: `cleanObject(data) → {ok: true, value} | {ok: false, error}`. The body may land later.
5. `test/fixtures/codemap/snapshot-small.json`.
6. The routes (§10.4), the views (§11.2), the hook entries (§12.1, §12.5) and every exact text in §7 and §11.3.

**The engine is authored only in the agent.**
- `node scripts/sync-codemap-engine.mjs` (run in `the-phd-engineer/`) writes the dashboard copy. Each file's first line is:

  `// GENERATED from the-phd-engineer/lib/codemap/engine/<file> by scripts/sync-codemap-engine.mjs — edit the original, then re-run.`
- The dashboard imports the `.mjs` files from TypeScript (`allowJs: true` is already set) and takes types from `index.d.ts`.
- A change to the engine must include the re-synced copy. Otherwise `codemapEngineCopy.test.ts` fails.

### 19.4 Files shared with other work (rebase with care)

| File | Also edited by | Code-map edit (keep it to this) |
|---|---|---|
| `the-phd-engineer/package.json` | clouddocs G3 (0.3.0, `files`) | `files` += `THIRD_PARTY.md`; two scripts |
| `bin/cli.mjs`, `lib/settings.mjs`, `hooks/hooks.json`, `hooks/README.md`, `lib/mcp.mjs`, `lib/project.mjs`, `lib/commands/{status,link,push}.mjs`, `lib/README.md`, `lib/commands/README.md`, `test/README.md`, `test/{hooks,setup,mcp}.test.mjs` | clouddocs G3 (it also edits `lib/project.mjs`, `lib/commands/README.md`, `test/README.md` and `hooks/README.md`); security work on `link`/`status` | the §12.1 / §12.2 / §11.4 additions, `ref` in `rememberLink`, the commit-trigger index push in `push.mjs`, one README entry each |
| `lib/cloudWiring.mjs`, `templates/cloud-hook.mjs`, `test/cloudHook.test.mjs` | created by clouddocs G3 | two entries; `map` mode; one inline module |
| `src/app/api/mcp/tools.ts`, `src/lib/mcp/rpc.ts`, `test/mcp.test.ts` | clouddocs G1 (59 → 67 tools, content blocks, `afterTool`) | six tools, one instruction line, `_meta` |
| `src/lib/store/{bucketLayout,collections}.ts`, `src/lib/store/README.md` | clouddocs G1, security work | one prefix, one collection helper |
| `src/lib/files.ts`, `src/app/api/trash/[id]/route.ts` | clouddocs G1, security work | the sweep call; the purge call |
| `src/components/README.md` | clouddocs G2 | one entry |
| `SKILL.md`, `cloud/SKILL.md`, `ARCHITECTURE.md`, `docs/cloud-contract.md`, `src/lib/guide.ts` | clouddocs G3 / G4 | §13 and §18 text, by anchor, not by line number |

### 19.5 Done means

- All tests in §17 pass on Node 18 and 22 (agent) and in `npm test` (dashboard), plus the emulator suite.
- `phd map` on the user's dashboard repo finishes in ≤ 5 s cold and ≤ 1 s warm with nothing changed.
- `phd hook map SessionStart` p95 ≤ 1.5 s on that repo.
- Every exact text matches.
- The §15.6 checklist is ticked.
- The §20 spikes M1–M8 are recorded in `lib/codemap/SPIKES.md` (CM3) with their outcome; M4–M6 and M8 with measured numbers.

---

## 20. Spikes, risks and measurement

### 20.1 Spikes (week 1; each has a fallback)

| # | Question | How to check | If no |
|---|---|---|---|
| M1 | Is PostToolUse `additionalContext` shown to Claude? (same as clouddocs S2) | local session: change a used function's signature | drop the §7.6 note and keep the re-extract; the next prompt's READ lines carry the callers |
| M2 | Does SubagentStart accept `additionalContext`? | a Task subagent, asked what context it got | remove that entry; subagents use the tools |
| M3 | Is `_meta["anthropic/alwaysLoad"]` honoured for the HTTP MCP (Claude Code, claude.ai)? | tool list with ToolSearch active | rely on `MCP_INSTRUCTIONS` and the SessionStart header naming the tools |
| M4 | Cold map-hook time on a 30,000-file repo, for **SessionStart and UserPromptSubmit** (at the caps a hook would parse ≈ 55 MB of canonical JSON: graph ≈ 3.5 MB + defs ≈ 35 MB + edges ≈ 16 MB, before any ranking) | p95 of `phd hook map SessionStart` and `phd hook map UserPromptSubmit` | at refresh, also store (local only) the unseeded session text and a compact `names.json` (name → [[path, line, end, kind]], ≤ 16 per name) that UserPromptSubmit reads instead of `defs`; SessionStart re-ranks only when ≤ 200 files are dirty |
| M5 | Worker memory at scale (spike: 340–560 MB) | `phd map --stats` peak RSS on the largest repo | recycle at 300 MB; `PHD_MAP_TIER=regex` per link |
| M6 | Server PageRank time at 400,000 edges | `codemapQuery` timing on a synthetic graph | cache per (snapshot, seeds) for 10 min; above 300 ms answer with the global map and say so |
| M7 | Does the web clone have `git` and enough history? | a web session | query by branch only; header says "commit unknown" |
| M8 | Name prior ×1.7 vs ×10 | `codemap-rankcheck` | §5.2 decision rule. Verifier pre-check on the spike graph: ×10 16.5, ×1.7 rules 16.25 (difference 0.25 < 1.0, so ×1.7 ships) |
| M9 | Commit upload volume on a large repo (§10.2: global def rows make every `defs`/`edges` chunk change) | gzip bytes per commit upload on a synthetic 30,000-file repo with one added function in the first file | assign def rows per file bucket (stable ranges, so an edit changes only its bucket's `defs` chunk and the `edges` that point into it), or upload `defs`/`edges` only on `head` change and at most every 10 min for repos over 5,000 files |

### 20.2 Risks

- **Name-based references.**
  - Member calls on library objects (`headers.get` → an internal `get`) mislink about 2.4% of the time [spike].
  - Tools say "matched by name… read a line to confirm".
  - CM7 is the precise path for TS and Python.
- **Line drift** between an upload and a checkout. Every answer carries the commit, and the §7.7 note says when the map and checkout differ. Blob ids let a later web-hook step verify quoted files with `git hash-object`.
- **Session prefix cost.**
  - ripwire's prefix cost +3,648 tokens per session, and cache reads were 98% of billing.
  - ripwire's 16-line workflow text moved "first command fits the question" from 58% to 95%, with no token saving claimed.
  - So the default map is 4,000 chars (about 1,300 tokens), has a kill switch, and is measured (§20.3).
- **Engine copy drift:** covered by the copy test. **Grammar updates:** go through the vendor script and sha pins; there is no run-time fetch.
- **Bucket growth:** bounded by the per-project cap, 3 manifests × 20 branches, content-addressed dedup, the daily sweep and the weekly all-scope sweep. On a repo at the caps each manifest can own ≈ 10 MB of unshared `defs`/`edges` (M9), so 60 manifests ≈ 600 MB per scope and two such scopes reach the 1,024 MB default; the 413 text says how to raise it.
- **Open items left by the verifier** (see Verifier notes): Dart `tags.scm` provenance (a phd-authored `dart.scm` replaces it; Dart recall must be re-measured); Zig has no mapping; the 28 MB grammar copy per install; upload volume on large monorepos (M9); the clouddocs 600-line cap on `cloud-hook.mjs` with `names.mjs` inlined; spikes M1–M9 are not yet run.

### 20.3 Measuring that it saves reading [CBM MEASURING_SAVINGS] [semble] [CRG]

**`phd map stats`** (local, sizes only, never content):
- injections per hook and their char sizes
- tool calls answered locally vs forwarded
- median answer size
- refresh count and duration
- bytes uploaded

**A/B protocol:**
- 10 real tasks over three of the user's repositories: a Next.js app, a Frappe app and a Rust crate.
- Two detached worktrees at the same SHA. A = map hooks and tools on. B = `PHD_MAP=off` and the six tools hidden.
- Same model, prompt and budget; isolated sessions.
- From the client transcripts, record: `input_tokens`, Read-tool bytes, tool calls before the first edit, wall time, and a blind quality grade (PASS 1 / PARTIAL 0.5 / FAIL 0).
- Publish the raw rows and `reduction % = 100·(B − A)/B`. Do not generalise beyond the repositories measured.

**Ship bar:**
- A reads ≥ 40% fewer bytes before the first edit, with no quality drop.
- If the SessionStart map shows no effect beyond the tools and the rule text, lower `PHD_MAP_SESSION_CHARS` to 2,000 and keep the prompt hook and tools.

---

## Verifier notes

Adversarial pass, 2026-12-14. Sources checked: `read-*.md`, `landscape.md`, the cloned `repos/` (LICENSE files read, no code run), `SPIKE.md` and `spike/` (the ranking re-run used a copy, `spike/verify-repomap.mjs`), and the agent and dashboard at HEAD d05b51f / f7cc02a, read only. The scratch scripts the verifier used are in `codemap/verify/` (`entropy.mjs`, `tokens.mjs`, `gitre.mjs`, `fwre.mjs`, `summary-size.mjs`). The original is kept at `codemap/verify/CODEMAP-SPEC.before-verify.md`.

**Confirmed as written:**
- Every licence in §0.3 and §16, checked against the LICENSE files: aider, ripwire, scip, zoekt and kythe are Apache-2.0; codegraph, CBM, CRG, claude-context, cclsp, semble, ast-grep-mcp, repomix and tree-sitter are MIT; Serena is GPL-3.0 for the app and MIT for SolidLSP.
- The excluded licences are also right: GitNexus PolyForm-NC, jcodemunch non-commercial, aoci FSL-1.1-MIT, toktoken AGPL, context-mode ELv2, sdl-mcp proprietary, ctags GPL-2.0, Helix MPL-2.0.
- These SPIKE numbers match: runtime and versions, extraction, precision, overlaps 16.5 / 10.0 / 14.25, and PageRank timing.
- These codebase facts match: `IGNORE` is exported; MAX_DEPTH is 12; `SAFE_CONFIG`, `gitEnv`, `repoGuard` and `parsePorcelainZ` are exported; the `lib/push.mjs` cache key; `MAX_RESULT_CHARS` is 60,000; `schema()` sets `additionalProperties: false`; 59 tools today.
- More codebase facts that match: `MAX_JSON_BODY` is 8 MB; `READ_POSTS`; the `collections.ts` partition pattern; the doc-id regex; DocStore `create`, `patch`, `increment` and `deleteWhere`; ObjectStore `list(prefix, 1000)` with `updatedAt`; `getHead`; `runHousekeeping`; `forgetProjectDeviceData` (it has no caller); the trash routes; `connectedRefs`; `groupId`; `allowJs`.
- Hooks and limits: `CONTEXT_CAP` 9,900; `BUDGET_MS` 4,000; `TIMEOUT_S` 10.
- Numbering: ADRs end at ADR-015 and cloud-contract at §11, which fits ADR-020 and §15 after clouddocs.

**Changed (section: what, and why or evidence):**
1. **§0.2 and §5.2, name prior.** The published 16.5 overlap was measured with aider's ×10 prior on edges. Re-running the spike with this spec's ×1.7 / ×0.5 / ×0.5 / ×0.1 rules gives 16.25 (18/14/16/17 against 19/13/17/17). The decision rule still picks ×1.7. §0.3 notes that ripwire applies its prior to the teleport vector.
2. **§0.2, §0.4, §11.3, ADR-020, text-scan cost.** read-5 reports 10 / 208 ms of scanning **plus** 37 / 421 ms of file reads. The spec left out the reads. The 400 ms local budget now includes reads and discloses an early stop.
3. **§0.2 and §3.3, grammar payload.** It is 28.3 MB raw and 2.4 MB with gzip -9 (measured), not 26 / 2.3 MB. `install.mjs` copies the payload into the skills folder, and the hooks run from that copy, so the copy is required. This is open item 3.
4. **§3.2, regex tier.** Definition recall is 33–100% (Svelte 33, C++ 39, Vue 50, Swift 53, C 62), not 63–100%. The speed-up over tree-sitter is 3.4–9×, not 5×.
5. **§3.1 and §3.3, queries.**
   - The TS and TSX query lists now include `js-extra.scm`, matching `spike/grammars.mjs` lines 75–76.
   - 17 spike query files move, not 22: `css`, `html`, `sfc`, `kotlin-fwcd` and `ident-kotlin-fwcd` are unused.
   - `pins.json` uses `sources: []`, because Swift (wasm from tree-sitter-wasm, plus `tags.scm` and LICENSE from tree-sitter-swift 0.7.1) and Dart each come from two sources.
   - Dart: the tree-sitter-wasm `tags.scm` has no stated author or licence, so a phd-authored `dart.scm` replaces it. The grammar's LICENSE text is MIT while its package.json says ISC.
6. **§3.1 and §10.5, walk constants.** `MAX_PARSE_FILES` and `MAX_PARSE_SIZE` are module-private in `walk.mjs`. `LIMITS` repeats them, and a new test checks that the two stay equal.
7. **§2.3 and §15.1, privacy of `sig`.**
   - A body cut was added, for one-line bodies, Python `:` and arrow functions.
   - The `=` cut now also covers fields and properties.
   - Every string or template literal becomes "…". The only exception is a ≤ 24-char non-secret literal inside a type definition. Before this change, default parameters, decorator arguments and short secrets could leave the machine.
8. **§2.5, `ext`.** Relative, absolute and URL specifiers and odd characters are never stored. They could carry home paths or tokens.
9. **§2.1, blob id.** It equals git's blob id only without eol or clean filters, so it is never compared with `ls-files -s`.
10. **§15.2, secret detection.**
    - The entropy rule flagged ordinary identifiers (`handleOAuth2Callback_internal` 3.84 bits, `getUserAccountSettingsById_v2` 4.31 bits, 4 character classes), which would have dropped their definitions. It now applies only to literal contents, doc lines and headings.
    - Token shapes get a left-boundary lookbehind, because `sk-…` matched `task-list-item-checkbox-wrapper`.
    - `secrets.*` is now limited to data extensions, so `secrets.py` and `engine/secrets.mjs` are mapped.
11. **§4.2 and §15.3, names with spaces.**
    - Route (`GET /x`), layout (`layout /x`), middleware (`ANY middleware`) and DocType (`Sales Invoice`) names failed both regexes, so they would have been dropped at extraction and refused by the server.
    - Fix: `CODE_NAME_RE` (unchanged) plus `FW_NAME_RE`, which allows single inner spaces only for framework-derived names. Token limits per kind: 2 for routes and layouts, 6 for DocType names, 1 otherwise.
12. **§4.1, languages.**
    - The title is now "16 named stacks + additions": the user named 16 stacks.
    - New rows: Svelte/SvelteKit (`.svelte` was missing from the extension list, so §8.3 dropped every Svelte file), Angular, Node back-ends (Express, Fastify, Koa, Hono, NestJS) and Astro. Litestar was added to the Python row.
    - Zig is stated as unmapped. `.md` is listed only for the doc table, and `.phd/` is dropped.
    - The new `stacks/registry.json` (f7cc02a) is cross-checked by a test, which covers Tauri, Qt, Unity, Terraform and the databases.
13. **§8.1, §8.2 and §12.3, incremental updates.**
    - Outside git, or when `repoGuard` fails, the fresh-check signature now comes from the file list's (rel, size, mtime). Before, it never changed outside git.
    - A listed path that is missing or not a regular file is treated as deleted. This covers a tracked file deleted in the work tree, a file replaced by a symlink, and a file replaced by a folder.
    - `ls-files` output is deduplicated (unmerged paths are listed once per stage).
    - The cap applies to the tracked + untracked union, and sources are kept before tests and vendored or generated files.
    - Hooks write only to `overlay/<sha(rel)>.json`, never `records/`. Before, a hook could race the locked refresh.
    - An overlay applies only while its (mtime, size) stamp matches. Before, an old branch's overlay survived `git switch`.
14. **§8.2, git calls.** The spec said `lib/git.mjs` gives a 30 s deadline and a 64 MB cap. In fact its runner is private, with a 15 s timeout and a 32 MB buffer. A new `lib/codemap/git.mjs` (CM2) uses the exported `SAFE_CONFIG`, `gitEnv` and `repoGuard`, and fails closed when the guard is not ok.
15. **§8.4 and §8.5, triggers.**
    - The git regex now accepts `-C`, `-c` and `--opt` before the subcommand, adds `restore`, `mv`, `rm`, `apply` and a plain `stash`, and no longer matches `commit-tree`.
    - The Stop hook also refreshes when the porcelain signature changed.
    - Git hooks now use `git rev-parse --git-path hooks` (for worktrees), insert the block after the shebang, and cover each mapped app repository in a bench.
16. **§9.1 and §12.4, settings and session state.**
    - Per-link settings moved to `config.json` via `saveConfig`. `state.json` is a cache, and losing `upload: off` would silently re-enable uploads.
    - A `.phd.json` can only turn uploads off.
    - Session state moved to one file per session under `<cacheDir>/codemap/sessions/`. With `updateState`'s 1.5 s `waitLockSync`, keeping it in `state.json` would mean lock contention and bloat.
17. **§9.2, core apps.** Core apps are now decided by `scanBench().core` (`isFrappeApp`: a core name OR a github.com/frappe remote). `indexTarget` is private.
18. **§10.2, object caps.**
    - Chunking was by rows only, which overflows: a defs row is 89 B, so 100k rows ≈ 8.9 MB > 6 MB.
    - Chunks are now cut at ≤ 50k rows or 4 MB, whichever comes first.
    - Docs headings moved to new `docs` objects, capped by a `MAX_HEADINGS` of 50,000. Before, `graph` could reach about 60 MB.
    - Files-shard records over 256 KB are trimmed, and each refs shard lowers its per-name cap when it overflows.
    - Defs over `MAX_DEFS` are dropped in a fixed order.
    - The manifest gains `engine` and `docs`.
19. **§10.2, upload volume.** The claim "a typical commit uploads a few hundred KB" holds only for small repos. Global def-row indexes change every chunk, so a repo at the caps uploads about 10 MB gzipped per commit (estimate). Spike M9 was added.
20. **§10.3, Firestore summary.**
    - The worst case was about 96 KB ASCII and about 141 KB with 3-byte characters, against the stated ≤ 64 KB.
    - New limits: `overview` ≤ 4,000 chars, `langs` only on the newest entry, `deviceName` ≤ 60 chars, branch names ≤ 200 bytes. That gives about 52 KB / 77 KB. The test now asserts < 96 KB.
    - Added `lastSweptAt`. Docs without `v` and lease docs are skipped.
21. **§10.4, routes.**
    - Every write carries `engine`, and a mismatch returns 409.
    - PUT returns 409 `{missing}`; the agent prunes `uploaded.json` and retries once.
    - A scope lease (atomic `create`) serialises PUT and the sweep. Before, a PUT could make an old object live just as the sweep deleted it, and two PUTs could lose each other's branch update.
    - `bytes` is updated with `increment`; PUT uses `patch` and leaves `bytes` alone.
    - `key` must be 64 hex characters, and `data` must be a JSON value.
    - DELETE requires `scope`.
    - An object is never split across batches.
    - `projectIndex.ts`'s `nat` maps -1 to 0 and is private, so the cleaners use the engine's own `int()`.
    - Snapshot fallback: `main`, then `master`, then `trunk`, then `latest`.
22. **§10.6, sweep.** It now runs under the lease, re-reads the summary, and visits every scope weekly to remove orphans from uploads that never got their PUT.
23. **§10.7, PageRank.** The text said "R8 fallback", but no R8 exists. It now points to M6, and 150 ms is labelled a target. LRU note: 64 MB holds about one snapshot at the caps.
24. **§11.1, annotations.** The example showed `"destructiveHint": false`. `rpc.ts` never emits that key for read tools, so it was removed. `budget` max is now 7,500.
25. **§7.1 and §11.2, budgets.**
    - `phd_code_map` hard cap 23,000 chars, so with the afterTool footer (≤ 905 chars) it stays under 25K.
    - Budgets cover the whole string.
    - `for=session` is fixed at 4,000 chars; `focus` is limited to 1,000 chars and 8 rows.
    - The server drops `q` values that look like secrets.
    - Every view calls `caller(req, "read")` itself, because in-process MCP skips `proxy.ts`.
26. **§11.4, local MCP.**
    - `links[root]` has no `ref`, so `rememberLink` gains an optional one, and a `#ref` is answered locally only on a match.
    - `tools/list` merges tools by name. The current code would list the six tools twice when online.
27. **§12.2, hook timer.** `PHD_MAP_HOOK_BUDGET_MS` is clamped to 200–4,000. The old range of up to 10,000 passed the entry's `timeout: 5`.
28. **§12.3, SessionStart.** When `git status` times out, the hook falls back to the stored `dirtyPaths`.
29. **§12.5, web hook.**
    - The settings entries had `hooks` as an object; Claude Code requires an array of handlers.
    - Each run gets one overall deadline, 8 s for SessionStart and 4 s for UserPromptSubmit. Before, 2 + 2 + 6 s and 2 + 2 + 3 s reached or passed the 10 s and 5 s timeouts.
    - Prompt candidates that look like secrets are dropped before they go into the URL.
    - `names.mjs` may inline at most 150 lines, and the 600-line script cap is tested.
30. **§1, invariant 1.** An exception was added for the web hook's git-ignored `.phd/state/cloud.json`.
31. **§17, tests.** New tests cover:
    - web map mode in `cloudHook.test.mjs`;
    - the overlay on a branch switch, the hook/refresh race, non-git folders, deleted tracked files, symlink replacement, unmerged duplicates and the cap union;
    - 409 missing and engine mismatch, the lease and sweep race, and the weekly sweep;
    - size-chunking on a synthetic 400k-def snapshot;
    - the secret false-positive table and the body, default-parameter and decorator cuts;
    - Svelte, Angular, Express/NestJS and Astro fixtures; names with spaces through the server cleaner;
    - git hooks in a worktree; `#ref` answered locally; `tools/list` with no duplicates; branch fallback; settings that survive deleting `state.json`;
    - the registry cross-check, a `codemap-limits.test.mjs`, and `codemapFormat.test.ts` in §17.2.
32. **§18 and §19, ownership.**
    - CM2 is the only owner of `lib/codemap/README.md`. CM3 uses sibling `.md` files and `SPIKES.md`, and CM6 does not touch either.
    - CM2 is the only owner of `THIRD_PARTY.md`, and CM1 sends it its credits.
    - `build.mjs` (CM2) runs steps 1–7 with an upload callback, and CM3's `upload.mjs` is step 8.
    - CM2 gains `lib/codemap/git.mjs`.
    - CM3 no longer edits `lib/state.mjs`, and now edits `lib/project.mjs`.
    - §19.4 now lists `lib/project.mjs`, `lib/commands/push.mjs`, `lib/commands/README.md`, `test/README.md` and `hooks/README.md`, which clouddocs G3 also edits.
33. **§20, spikes and risks.** M4 now also covers UserPromptSubmit (about 55 MB of JSON at the caps), with a `names.json` fallback. M8 carries the verifier's pre-check. M9 covers upload volume. The bucket-growth risk is quantified.

**Still open (not fixable on paper):**
1. Dart: a phd-authored `dart.scm` must be written and Dart recall re-measured. tree-sitter-wasm's `tags.scm` has unknown provenance (14 lines, unlike Helix's 92-line MPL file, which is also unusable).
2. Zig has no grammar or regex mapping. It is a bundled skill and a registry stack.
3. The installed skill copy carries 28 MB of grammars on every `phd setup`. A shared, pins-keyed grammar folder under `<cacheDir>` would avoid the copy.
4. Upload volume on large monorepos (M9). Global def rows make each commit re-upload about 10 MB of defs/edges at the caps. Per-bucket row ranges are the candidate fix, but they change the frozen contract, so all groups must agree before CM1's day-0 commit.
5. clouddocs' 600-line cap on `cloud-hook.mjs` may not hold once `names.mjs` and the token shapes are inlined. If the test fails, the cap needs renegotiating with clouddocs G3.
6. Spikes M1–M9 have not been run. The PageRank ≤ 150 ms and hook p95 ≤ 1.5 s figures are targets, not measurements.
7. Per-project tokens do not exist today (`principal.ts` is workspace-wide). If they are added, `alsoIn` must re-check each project (§15.4).
