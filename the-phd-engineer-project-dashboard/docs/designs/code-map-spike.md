# Spike: can `phd` parse code with tree-sitter compiled to WebAssembly?

Date: 2026-12-14. Scripts live in `/tmp/claude-0/s/201941433490/scratchpad/codemap/spike`, and their outputs are in `spike/out/`.

## Verdict

**Yes.** The `phd` agent can run tree-sitter through `web-tree-sitter` 0.27.3 and prebuilt grammar `.wasm` files. It needs no native compilation, no npm dependency at run time (the files can be vendored or fetched), and plain ESM is enough. I tested on **Node 18.20.8** (the official binary, checked against `SHASUMS256`) and on **Node 22.23.5**.

- All 19 target grammars load and run tags queries. That covers TS, TSX, JS, Python, Rust, Go, Java, C#, C, C++, Swift, Kotlin, Dart, PHP, Ruby, Vue, Svelte, CSS and HTML.
- On the user's code (the dashboard `src` plus the agent `lib`: 383 files, 2.3 MB, 37.8k lines) it found **3,994 definitions and 61,718 references in 1.0–1.5 s**. Peak RSS was **123–139 MB**.
- References were checked against the **TypeScript 6.0.2 checker** as ground truth, with the resolution rules this spike arrived at:
  - **96.0% precision and 94.0% recall** when linking a reference to its definition.
  - An aider-style name-only resolver over the same tags gets 68.3% precision. A regex-only extractor gets 55.6% (64.8% with the kind rule).
- The personalised-PageRank map's top 20 files were compared with a top 20 computed by the same PageRank over the TypeScript checker's own reference graph. Over four seed files they share **16.5 of 20 files on average**. The aider-faithful graph shares 10 and the regex fallback 14.25.

The extractor itself is not the hard part. What matters is **resolution**: imports, scopes and member-vs-bare names. And grammar packaging must avoid the stale prebuilt-wasm packages: the most widely used one does not load at all.

## Commands (all run in `spike/`, which is the only place anything was installed)

```bash
cd /tmp/claude-0/s/201941433490/scratchpad/codemap/spike
npm install                 # web-tree-sitter@0.27.3 + candidate wasm packs (package.json); spike dir only
./fetch-official.sh         # npm pack the official per-language grammar tarballs -> official/x/* (no install scripts run)
node inventory.mjs          # step 1: every source x language, static wasm inspection + isolated load/parse probe -> out/inventory.md
node smoke.mjs official     # step 2: every language's query on a snippet (defs/refs printed)
node langcheck.mjs ../repos --source=official --per-lang=60   # step 2 on real files sampled from the cloned repos -> out/langcheck-official.txt
./run-bench.sh              # step 3: timing matrix (sources x Node 18/22 x liftoff) on the snapshot -> out/bench-matrix.txt
./run-quality.sh            # step 3/4: tags, TypeScript-checker scoring, maps for the api.ts seed, overlap@20 for 4 seeds
node repomap.mjs --seed=lib/api.ts --edges=import --lines --budget=1500     # the map, with line numbers
node bench.mjs --mode=ts --roots=x=/abs/repo --discard --quiet             # scale runs (out/scale.txt)
```

The user's sources were read once and copied to `spike/corpus/` at `2026-12-14T20:39:44Z` (git HEAD `6d9bd87`), because other agents were editing them at the same time. Every number below comes from that snapshot, so the runs can be compared with each other. Nothing in `/home/user/the-phd-engineer` was written.

Files:
- `grammars.mjs`: extension → language → wasm path per source, and the query files.
- `extract-ts.mjs`: the tree-sitter extractor.
- `extract-regex.mjs`: the fallback.
- `bench.mjs`: speed, memory and by-name resolution stats.
- `truth.mjs`: scoring against the TypeScript checker.
- `truthrank.mjs`: ranking from the checker's graph, and overlap@20.
- `repomap.mjs`: graph, PageRank and rendering.
- `queries/*.scm`: phd-authored extras.
- `wasminfo.mjs` + `probe-one.mjs`: wasm inspection and an isolated loader.
- `fetch-official.sh`.
- `untar.mjs`: an npm tarball reader with no dependencies that checks the sha512.

## 1. Runtime and grammar sources

**Runtime: `web-tree-sitter` 0.27.3** (MIT, the tree-sitter org, published 2026-12-14).
- `LANGUAGE_VERSION` 15 and `MIN_COMPATIBLE_VERSION` 13, so it accepts grammar ABI 13–15.
- `web-tree-sitter.js` (155 KB) + `web-tree-sitter.wasm` (213 KB) = **360 KB raw / 113 KB gzip**. Nothing else is needed (there are ESM and CJS builds).
- `Parser.init()` takes about 7 ms. `Language.load(path)` reads the file through `fs` on Node.
- The API that matters:
  - `new Query(lang, src)` (not `lang.query`).
  - `query.patternCount()` (a method).
  - `parser.parse(text, null, { progressCallback, includedRanges })`. The old timeout setters are gone; return `true` from `progressCallback` to cancel.
  - `tree.delete()` and `query.delete()` must be called, because WASM memory is not garbage-collected.

**Grammar sources compared.** Each cell is the ABI and the on-disk size. A cell fails when the file does not load in web-tree-sitter 0.27.3. Each probe ran in its own process (`out/inventory.md`).

| language | official npm grammar pkgs | tree-sitter-wasm 2.0.5 | @cursorless 0.14.0 | @vscode 0.3.1 | @2h2d 0.2.3 | @repomix 0.1.17 | tree-sitter-wasms 0.1.13 |
|---|---|---|---|---|---|---|---|
| typescript | abi14 1.35MB | abi15 1.36MB | abi14 2.11MB | abi14 1.35MB | abi14 1.35MB | abi14 1.35MB | FAIL legacy-dylink |
| tsx | abi14 1.38MB | abi15 1.39MB | abi14 2.17MB | abi14 1.38MB | abi14 1.38MB | abi14 1.38MB | FAIL |
| javascript | abi15 0.39MB | abi15 0.39MB | abi14 0.36MB | abi15 0.39MB | abi15 0.39MB | abi15 0.40MB | FAIL |
| python | abi15 0.44MB | abi15 0.44MB | abi14 0.45MB | abi15 0.44MB | abi15 0.44MB | abi15 0.44MB | FAIL |
| rust | abi14 1.05MB | abi15 1.06MB | abi13 0.79MB | abi15 1.06MB | abi15 1.06MB | abi15 1.06MB | FAIL |
| go | abi15 0.21MB | abi15 0.21MB | abi14 0.23MB | abi15 0.21MB | abi15 0.21MB | abi15 0.21MB | FAIL |
| java | abi14 0.40MB | abi15 0.40MB | abi14 0.40MB | abi14 0.40MB | abi14 0.40MB | abi14 0.40MB | FAIL |
| c_sharp | abi15 6.92MB | abi15 6.92MB | abi13 2.85MB | abi15 4.87MB | abi15 6.92MB | abi14 5.67MB | FAIL |
| cpp | abi14 3.28MB | abi15 3.29MB | abi14 3.05MB | abi14 5.14MB | abi14 3.28MB | abi14 3.31MB | FAIL |
| c | abi15 0.60MB | abi15 0.60MB | abi14 0.57MB | - | abi15 0.60MB | abi15 0.62MB | FAIL |
| swift | - (no wasm in 0.7.1) | abi15 3.16MB | abi14 3.57MB | - | - | abi14 3.27MB | FAIL |
| kotlin | abi14 3.28MB (@tree-sitter-grammars 1.1.0) | abi15 3.90MB (fwcd) | abi14 3.90MB | - | - | - | FAIL |
| dart | FAIL legacy-dylink (1.0.0, 2023) | abi15 1.14MB | abi14 0.93MB | - | - | abi15 0.95MB | FAIL |
| php | abi15 1.01MB | abi15 1.01MB | abi14 0.77MB | abi15 1.01MB | - | abi15 1.02MB | FAIL |
| ruby | abi14 2.01MB | abi15 2.02MB | abi14 2.00MB | abi14 2.01MB | abi14 2.01MB | abi14 2.03MB | FAIL |
| vue | - (no wasm in 0.2.1) | abi15 0.03MB | - | - | - | abi15 0.03MB | FAIL |
| svelte | abi14 0.04MB (@tree-sitter-grammars 1.0.2) | abi15 0.04MB | - | - | - | - | - |
| css | abi15 0.12MB | abi15 0.12MB | abi13 0.05MB | abi15 0.12MB | abi15 0.12MB | abi15 0.14MB | FAIL |
| html | abi14 0.02MB | abi15 0.02MB | abi14 0.02MB | - | abi14 0.02MB | - | FAIL |

| package | version / published | licence | maintainers | of our 19 | queries shipped | unpacked | notes |
|---|---|---|---|---|---|---|---|
| official `tree-sitter-<lang>` npm packages | see `out/grammar-pins.txt` (2024-11 … 2026-11) | MIT (dart ISC) | tree-sitter org / grammar authors | 16 usable | **`queries/tags.scm`** for ts, js, py, go, rust, java, c#, c, cpp, php, ruby, swift | 0.3–7 MB each | every one has an install script (`node-gyp-build`, or `node-gyp rebuild` for dart and vue), so fetch the tarball and extract files instead of using `npm install` |
| `tree-sitter-wasm` | 2.0.5 / 2026-12-10 (first release 2026-05-25) | MIT code; grammar licences upstream | 1 (crysthamus), 2 GitHub stars | 19 (105 total) | 36 `tags.scm` + others | 134 MB | uniform ABI 15 build: tree-sitter CLI with wasi-sdk clang 23.1, cosign/sigstore per file, npm provenance |
| `@vscode/tree-sitter-wasm` | 0.3.1 / 2026-04-07 | MIT | Microsoft | 12 | none | 22 MB | no C, Swift, Kotlin, Dart, Vue, Svelte or HTML |
| `@repomix/tree-sitter-wasms` | 0.1.17 / 2026-04-22 | Unlicense | 1 | 16 | none | 24 MB | wasi-sdk clang 21.1.4 |
| `@cursorless/tree-sitter-wasms` | 0.14.0 / 2026-11-15 | Unlicense | 2 | 17 | none | 47 MB | rust, c# and css are **ABI 13** (codegraph reports ABI-13 builds corrupting the shared heap) |
| `@2h2d/tree-sitter-wasms` | 0.2.3 / 2026-12-04 | MIT | 1 | 12 | none | 25 MB | `engines.node >=22.19.0`, which conflicts with phd's `>=18` |
| `tree-sitter-wasms` (Gregoor) | 0.1.13 / 2025-10-07 | Unlicense | 1 | **0** | none | 52 MB | **every file fails**: old emscripten `dylink` section, rejected by `getDylinkMetadata` |

Every grammar that loaded is compatible with 0.27.3 (ABI 14 or 15 and a `dylink.0` section). The ABI number alone does not predict failure: the legacy dylink section is what breaks loading.

## 2. Tags queries per language

The extractor reads both capture conventions: tree-sitter's `@name` + `@definition.X` / `@reference.X`, and aider's `@name.definition.X`. A definition records name, kind, line, end line, the signature line (the source line holding the name) and a `local` flag (true when declared inside a function body). A reference records name, kind, line, column and `member` (true when reached through `x.name`).

If a query does not compile for a grammar version, it is split into top-level patterns. Each pattern is compiled on its own, and the bad ones are dropped and reported. The final configuration drops 0 patterns for every language and for both the official and the tree-sitter-wasm sources.

Where each language's query comes from:
- **TS / TSX:** the official JS `tags.scm` + the official TS `tags.scm` (the TS file only adds patterns, as `tree-sitter.json` does), plus phd extras:
  - type aliases, enums and top-level constants;
  - `type_identifier` references;
  - JSX components, only names starting with an upper-case letter;
  - every identifier as `reference.identifier`;
  - import sources, import aliases and local bindings.
- **JS:** the official JS file + the same extras.
- **Python, Rust, Go, Java, C#, C, C++, PHP, Ruby, Swift:** the official `tags.scm` + a one-line identifier-reference extra. The official C#, C, C++, PHP and Swift queries produce no references for plain calls.
- **Dart:** `tags.scm` from tree-sitter-wasm (the grammar repo ships none on npm).
- **Kotlin, CSS, HTML:** phd-written minimal queries. Kotlin has one variant per grammar (tree-sitter-grammars 1.1.0 and fwcd 0.3).
- **Vue / Svelte:** the `<script>` body is re-parsed with the TS or JS grammar through `includedRanges`, so line numbers match the `.vue` or `.svelte` file.

Real files sampled from the cloned repositories, up to 60 per language (`out/langcheck-official.txt`, Node 22). "ERROR files" counts files whose tree contains at least one ERROR node; tags are still extracted from them. The regex columns score the fallback's definitions against tree-sitter's, matched on name and line.

| lang | files (repos) | files/s | ERROR files | defs | refs (precise) | regex def recall / precision |
|---|---|---|---|---|---|---|
| typescript | 60 (6) | 208 | 0 | 915 | 23,136 (8,398) | 79% / 99% |
| tsx | 60 (2) | 207 | 6 | 458 | 23,428 (9,231) | 65% / 93% |
| javascript | 60 (7) | 200 | 0 | 900 | 23,093 (8,068) | 63% / 98% |
| python | 60 (9) | 245 | 0 | 1,066 | 24,427 (5,030) | 100% / 100% |
| go | 60 (4) | 264 | 0 | 580 | 27,635 (8,269) | 99% / 75% |
| rust | 60 (5) | 154 | 2 | 1,057 | 43,624 (14,303) | 98% / 93% |
| java | 60 (9) | 1,429 | 3 | 593 | 4,337 (1,687) | 89% / 89% |
| c_sharp | 39 (8) | 975 | 5 | 374 | 1,856 (241) | 82% / 87% |
| php | 48 (9) | 1,297 | 4 | 475 | 2,133 (192) | 76% / 96% |
| ruby | 60 (5) | 2,857 | 2 | 264 | 819 (819) | 96% / 97% |
| c | 60 (3) | 61 | **32** | 1,684 | 78,148 (5,439) | 62% / 68% |
| cpp | 60 (4) | 706 | 7 | 630 | 8,532 (1,136) | 39% / 83% |
| swift | 25 (6) | 424 | **8** | 553 | 1,959 (588) | 53% / 83% |
| kotlin | 45 (6) | 1,406 | **18** | 492 | 1,803 (901) | 74% / 75% |
| dart | 25 (4) | 431 | 2 | 470 | 2,520 (2,335) | 67% / 97% |
| vue | 4 (2) | 1,000 | 0 | 34 | 116 (51) | 50% / 100% |
| svelte | 58 (2) | 264 | 1 | 500 | 4,886 (1,400) | 33% / 99% |
| css | 38 (5) | 230 | 0 | 4,648 | 2,070 | 92% / 100% |
| html | 17 (10) | 567 | 1 | 196 (ids) | 0 | 100% / 99% |

All 19 grammars loaded together in one process (Node 22, no `--liftoff-only`) reach a peak RSS of 344 MB for this run (Node 18 with 30 files per language: 385 MB). Loading all 19 grammars takes about 120 ms and 118 MB RSS.

The tree-sitter-wasm source gives the same picture (`out/langcheck-tsw.txt`; fwcd Kotlin: 19 ERROR files).

The C sample is mostly macro-heavy code plus vendored `parser.c` and headers, and `.h` files were mapped to C. That explains its ERROR rate and slow speed.

## 3. Measurements on the user's code (snapshot)

The corpus is the dashboard `src` (345 files: 221 `.ts`, 123 `.tsx`, 1 `.css`) plus the agent `lib` (38 `.mjs`): 383 files, 2.32 MB, 37,777 lines.

The machine has 4 vCPUs shared with other agents. Load average was 5–13 during these runs, so treat the timings as ±30%. Each run is a fresh process (`out/bench-matrix.txt`). For reference, a bare `node` peaks at 36 MB RSS.

| variant | wall | files/s (extract) | peak RSS | defs | refs |
|---|---|---|---|---|---|
| tree-sitter, official grammars, Node 22 — quiet run, before the scope/alias captures | 1.01 s | 395 | 126 MB | 3,994 | 61,718 |
| tree-sitter, official grammars, Node 22 — final queries (3 runs) | 1.32–1.47 s | 269–298 | 123–136 MB | 3,994 | 61,718 |
| same, `node --liftoff-only` | 1.69 s | 233 | 116 MB | same | same |
| same, Node 18.20.8 | 1.40 s | 289 | 136 MB | same | same |
| tree-sitter-wasm / @vscode / @repomix grammars (same grammar versions) | 1.30–1.37 s | 290–306 | 129–139 MB | same | same |
| **regex fallback**, Node 22 (3 runs) | 0.28–0.33 s | 1,345–1,463 | 96–99 MB | 3,449 | 76,756 |
| regex fallback, Node 18 | 0.36 s | 1,219 | 96 MB | same | same |

Where the time goes, from a quiet run: parsing about 390 ms, queries about 285 ms, grammar loading plus query compilation about 280 ms (compiling the TS/TSX query costs about 75–100 ms). The `(identifier) @reference.identifier` patterns account for about 30% of the time: 1.77 s with them, 1.29 s without (`NO_IDENT=1`).

Scale runs on cloned repositories (`--discard`, which keeps only counts; `out/scale.txt`, load average about 5):

| repo | files / size | tree-sitter | regex |
|---|---|---|---|
| codegraph (TS/Rust/C) | 2,065 / 32 MB | 18.0 s, 460–495 MB peak, 35.8k defs, 1.11M refs | 2.9 s, 173 MB |
| gortex (Go) | 8,744 | 36.4 s (245 files/s), 339 MB | 5.4 s, 180 MB |
| ripwire (Py/TS/Rust/Rb/Kt…) | 3,802 | 26.0 s, 557 MB | 2.9 s, 200 MB |

Throughput is about 2.3–2.5 MB of source per second per core for TS with the full query; regex manages about 11 MB/s. WASM linear memory grows to fit the largest file and never shrinks.

**References that resolve to a unique definition by name.** Function-local definitions are not targets. This is the plain metric `bench.mjs` prints (`byRoot.*.resolution`):

| root | refs | name has ≥1 def | unique def | unique, cross-file | ambiguous, then settled by same file or import |
|---|---|---|---|---|---|
| dashboard, tree-sitter | 51,718 (16,228 precise) | 18,047 | **12,742 (70.6%)** | 9,885 | +2,550 → 84.7% resolved |
| agent lib, tree-sitter | 10,000 | 1,675 | 1,602 (95.6%) | 1,195 | +71 → 99.9% |
| dashboard, regex | 66,394 | 21,630 | 16,312 (75.4%) | 13,358 | +2,117 → 85.2% |
| agent lib, regex | 10,362 | 1,632 | 1,550 (95.0%) | 1,123 | +67 → 99.1% |

"Unique by name" is not the same as "correct". To measure correctness, `truth.mjs` asks the TypeScript 6.0.2 checker for each extracted reference in the 344 dashboard TS/TSX files: `getSymbolAtLocation`, following aliases. It then scores the resolver's predicted definition, matched on file, line and name (`out/truth-*.json`). Recall is measured over references whose true target is one of the extracted definitions.

| resolver on the same tags | predictions | precision | recall | main error |
|---|---|---|---|---|
| aider-style: name only, unique else same-file/import tie-break | 14,389 | 68.3% | 95.0% | 3,780 local variables or parameters shadowing a global name |
| + kind rule (`x.name` only matches class members; a bare name never does) | 12,668 | 76.8% | 94.0% | locals |
| **+ local-binding filter** (a name bound by a parameter, declarator or destructuring inside a function in this file is local). 26,654 refs dropped, only 5 true links lost | 10,129 | **96.0%** | **94.0%** | 246 links whose real target is outside the project, mostly member calls on library objects (`req.headers.get` → an internal `get`) |
| precise refs only (call, type, `new`, JSX), kind rule | 6,505 | 94.5% | 93.4% | same |
| regex fallback, name only | 16,609 | 55.6% | 97.4% | locals (5,570), wrong def (868) |
| regex fallback + kind rule | 13,973 | 64.8% | 95.4% | locals |

## 4. PageRank map, seed `src/lib/api.ts`

`repomap.mjs` builds the graph as follows:
- Edges go from referencer to definer.
- Weights follow aider: `sqrt(#refs)`, ×10 for specific names (8 or more characters, camelCase or snake_case), ×0.1 for names starting with `_`, ×0.1 when more than 5 files define the name.
- The changes this spike adds:
  - A local use binds to its own file.
  - An imported definer is pinned with weight 1, with no common-name penalty.
  - A name that is unique but not imported gets 0.5.
  - An ambiguous name gets 0.25/n.
  - Kinds must agree, and member edges get ×0.5.
  - Local bindings are dropped.
  - `import {A as B}` aliases are followed.

PageRank: power iteration with α 0.85, personalised on the seed, with dangling mass returned to the seed. It converged in 104 iterations. Building the graph and ranking took 170 ms, of which most was reading the 4 MB tags JSON.

Rank is then spread onto (file, symbol) pairs. The map is drawn like aider's `to_tree`: files in alphabetical order, the definition lines plus their enclosing class or interface lines, and `⋮` for gaps. The seed itself is left out, as aider leaves out files already in the chat. A binary search finds the most tags that fit 1,500 tokens, estimated at 3.5 characters per token; there is no tokenizer dependency.

Saved outputs:
- `spike/out/map-api.txt` (recommended)
- `map-api-lines.txt` (the same with line numbers)
- `map-api-aider-naive.txt`
- `map-api-regex.txt`
- `map-api-bidir.txt` (reverse edges ×0.5)

**Top 20 files** (recommended graph). `[seed uses it]` marks a direct forward edge.

```
 1. 2.30e-1  lib/mode.ts
 2. 1.96e-1  lib/api.ts  (seed)
 3. 1.73e-1  lib/auth/policy.ts  [seed uses it]
 4. 1.39e-1  lib/auth/principal.ts  [seed uses it]
 5. 7.24e-2  lib/config.ts
 6. 6.36e-2  lib/secret.ts
 7. 2.81e-2  lib/auth/authenticate.ts  [seed uses it]
 8. 1.98e-2  lib/runtime.ts  [seed uses it]
 9. 1.23e-2  lib/auth/credentialCache.ts
10. 1.17e-2  lib/store/docs.ts  [seed uses it]
11. 1.02e-2  lib/auth/crypto.ts
12. 1.02e-2  lib/auth/tokens.ts
13. 6.20e-3  lib/auth/http.ts
14. 6.09e-3  lib/store/types.ts  [seed uses it]
15. 4.83e-3  lib/auth/sessions.ts
16. 3.74e-3  lib/store/index.ts
17. 3.06e-3  lib/auth/users.ts
18. 2.45e-3  lib/store/rows.ts  [seed uses it]
19. 1.52e-3  lib/live.ts
20. 1.47e-3  lib/store/collections.ts
```

**Top symbols:**

```
RuntimeMode type lib/mode.ts:13 · Principal interface lib/auth/principal.ts:24 · deriveKey function lib/secret.ts:59 ·
runtimeMode function lib/mode.ts:15 · PRINCIPAL_HEADER constant lib/auth/principal.ts:40 · MAX_JSON_BODY constant lib/auth/policy.ts:97 ·
cachedKey constant lib/secret.ts:29 · BodyError class lib/api.ts:114 · dataPath function lib/config.ts:115 · authRequired function lib/runtime.ts:31 ·
… (25 listed in out/map-api.txt)
```

**Used by:** 116 files reference the seed's symbols. All are route handlers using `json`, `fail`, `person`, `caller`, `readJson`, `withBody`, `BodyError` and `guard`. The report lists the top 10. PageRank alone never shows these, because edges point toward definitions.

**The map** (82 tags, about 1,491 tokens, 5,216 characters):

```
lib/auth/authenticate.ts:
⋮
│export function bearerOf(header: string | null): string | null {
⋮
│export async function principalForToken(raw: string): Promise<Principal | null> {
⋮

lib/auth/credentialCache.ts:
⋮
│export interface CachedCredential {
⋮
│const NEGATIVE_TTL_MS = 10_000;
│const MAX_ENTRIES = 5000;
⋮
│export function getCredential(key: string, now = Date.now()): CachedCredential | null {
⋮
│export function putCredential(key: string, principal: Principal | null, docId: string | null, now =
⋮
│export function evictCredential(key: string): void {
⋮

lib/auth/crypto.ts:
⋮
│export function randomHex(bytes: number): string {
⋮
│export function publicId(prefix: string, n = 12): string {
⋮
│function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number, keylen: numbe
⋮
│export const MAX_PASSWORD = 256;
⋮
│export async function hashPassword(password: string): Promise<string> {
⋮
│const CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXZ2";
⋮

lib/auth/http.ts:
⋮
│export function readCookie(req: { headers: Headers }, name: string): string | null {
⋮
│export function cookieHeader(req: Request, name: string, value: string, maxAgeSec: number, path = "
⋮

lib/auth/policy.ts:
⋮
│const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
⋮
│const PUBLIC_EXACT = new Set(["/login", "/setup", "/api/health", "/manifest.webmanifest", "/robots.
⋮
│const PUBLIC_ICONS = /^\/(icon|apple-icon)[\w-]*(\.(svg|png|ico))?$/;
│const PUBLIC_PREFIXES = ["/api/auth/", "/api/oauth/", "/.well-known/", "/api/cron/"];
⋮
│export function isPublicPath(pathname: string): boolean {
⋮
│const READ_POSTS = new Set(["/api/mcp", "/api/agent/resolve"]);
⋮
│const ADMIN_PREFIXES = ["/api/settings", "/api/cloud"];
⋮
│export const MAX_PUBLIC_BODY = 64_000;
│export const MAX_JSON_BODY = 8_000_000;
│export const MAX_UPLOAD_BODY = 32_000_000;
⋮
│const UPLOAD_PATHS = [/^\/api\/uploads$/, /^\/api\/drive\/upload$/, /^\/api\/projects\/[^/]+\/asset
⋮
│export function maxBodyFor(pathname: string, method?: string): number {
⋮
│export function sizeLabel(bytes: number): string {
⋮

lib/auth/principal.ts:
⋮
│export type Scope = "read" | "write" | "admin";
⋮
│export interface Principal {
⋮
│export const PRINCIPAL_HEADER = "x-phd-principal";
│const TTL_MS = 60_000;
⋮
│export function expandScopes(scopes: readonly string[]): Scope[] {
⋮
│export function hasScope(p: Principal | null, need: Scope): boolean {
⋮
│export function localPrincipal(): Principal {
⋮
│function mac(payload: string): Buffer {
⋮
│export function readPrincipal(req: { headers: Headers }, now = Date.now()): Principal | null {
⋮
… (continues with lib/auth/sessions.ts, tokens.ts, users.ts, lib/config.ts, lib/mode.ts, lib/runtime.ts,
   lib/secret.ts, lib/store/docs.ts, lib/store/index.ts — full text in out/map-api.txt)
```

With `--lines`, each row starts with its line number (`38│export function bearerOf(...)`), so Claude can call `Read offset=38` directly. That version fits 79 tags in about 1,473 tokens.

**Map quality against the checker's ranking** (overlap@20; `out/truthrank-*.txt`). The reference ranking is the same personalised PageRank run over the TypeScript checker's own file→file reference graph (1,434 edges).

| seed | recommended | aider-naive | regex fallback (import-aware) |
|---|---|---|---|
| lib/api.ts | **19/20** | 12/20 | 18/20 |
| app/api/mcp/tools.ts | **13/20** | 8/20 | 13/20 |
| components/NotesTab.tsx | **17/20** | 4/20 | 10/20 |
| lib/store/index.ts | **17/20** | 16/20 | 16/20 |
| mean | **16.5** | 10.0 | 14.25 |

## What failed or needed a workaround

1. **`tree-sitter-wasms@0.1.13`** (Gregoor) is the package codegraph, Cline-era tools and many tutorials depend on. **0 of 19 grammars load** in web-tree-sitter 0.27.3, because of the legacy `dylink` section. The official `tree-sitter-dart@1.0.0` wasm fails the same way.
2. Some official npm tarballs have **no wasm**: `tree-sitter-swift@0.7.1`, `tree-sitter-vue@0.2.1` and fwcd `tree-sitter-kotlin@0.3.8`. Kotlin's wasm comes from `@tree-sitter-grammars/tree-sitter-kotlin@1.1.0`. Swift, Dart and Vue were taken from `tree-sitter-wasm@2.0.5`.
3. Gaps in the official `tags.scm` files:
   - None is shipped for CSS, HTML, Kotlin, Vue, Svelte or Dart.
   - C#, C, C++, PHP and Swift produce no references for plain calls.
   - The TS file only adds patterns and needs the JS file in front of it.
   - Swift's file captures the whole class as a method's node. The workaround is to take the signature from the name's line and ignore the node's end when it starts more than 3 lines before the name.
4. **Queries break across grammar versions** (`field_definition` versus `public_field_definition`, `required_parameter`, `formal_parameters (identifier)`), and one bad pattern fails the whole query. The workaround is the per-pattern compile fallback, which reports what it dropped.
5. **ERROR nodes** appeared in Kotlin (18/45 files), C (32/60), Swift (8/25) and TSX (6/60). Tags still come out, but these languages are less reliable. A one-line Kotlin class with an expression-bodied `fun` fails because of automatic semicolons.
6. **Name resolution is the weak spot**, not parsing.
   - Naive resolution is 68% precise. Local shadowing causes most errors, and kind and scope rules raise precision to 96%.
   - Aliased imports (`import { GET as health }`) broke `tools.ts` until the aliases were captured. That seed still scores only 13/20, because namespace imports, barrels and `export *` are not resolved.
   - Member calls on library objects (`headers.get`) cannot be told apart without types. They cause about 2.4% wrong links.
7. **CSS selectors swamp the symbol table**: `globals.css` alone gives 894 "definitions". CSS and HTML are left out of the code graph.
8. **Memory:** at scale, the tree-sitter mode peaks at 340–560 MB against 170–200 MB for regex. WASM memory never shrinks.
9. **Not reproduced:** codegraph's V8 "Zone" out-of-memory error, which it works around with `--liftoff-only`. It did not occur on Node 22.23.5 even with the 7 MB C# grammar and all 19 grammars in one process. `--liftoff-only` costs about 20% speed, so make it an opt-in re-exec only.
10. Timings are noisy because other agents shared the VM; load average was 5–13.

## Recommendation

**Use two tiers, with one output format.**

- **Tier 0, always available:** a zero-dependency regex extractor (`extract-regex.mjs` extends the existing `depgraph.mjs` regexes). It is about 5× faster and covers every language. Definition recall is 63–100% by language, and the map's top 20 matches the checker's for 14.25 of 20 files. It is the fallback for any file whose grammar is missing, fails to load, errors out or runs past its time budget.
- **Tier 1, the default when the grammar is present:** web-tree-sitter 0.27.3 runs in a **child process** (`phd index` worker). Grammars load lazily and sequentially. Each file gets a 3 s `progressCallback` budget and a size cap (512 KB–1 MB). `tree.delete()` is always called. The worker is recycled every N files or above an RSS threshold. After any wasm exception, the worker is restarted and that file goes to regex.

**Which wasm to vendor.** Vendor `web-tree-sitter.js` + `web-tree-sitter.wasm` 0.27.3 (MIT; 360 KB raw, 113 KB gzip) and the **official per-language grammar wasm + `queries/tags.scm`**: MIT, from the grammar authors, and the query is versioned with its grammar.
- Get them from the npm tarball, pinned by its `dist.integrity` sha512 (`out/grammar-pins.txt`). Extract only `*.wasm`, `queries/*.scm` and `LICENSE`. Never run the packages' `node-gyp` install script.
- For Swift, Dart and Vue, copy the files from `tree-sitter-wasm@2.0.5`, after checking its per-file sigstore bundle, or leave those languages on regex.
- Do not use `tree-sitter-wasms` (it does not load), `@cursorless` (ABI-13 builds) or `@2h2d` (requires Node ≥ 22.19).
- `@vscode/tree-sitter-wasm` is a reasonable second source for its 12 languages (Microsoft-maintained), but it ships no queries.

**Vendor or fetch?**
- Vendor the **core 7** grammars (TS, TSX, JS, Python, Go, Rust, Java): **5.2 MB on disk, about 0.6 MB compressed in git**.
- Fetch the rest lazily from registry.npmjs.org into `~/.phd/grammars/<wts-version>/` on first use, checked against the pinned sha512. That covers C# (6.9 MB), C++ (3.3 MB), Kotlin (3.3 MB), Swift (3.2 MB), Ruby (2.0 MB), Dart (1.1 MB), PHP (1.0 MB), C (0.6 MB) and Vue, Svelte, CSS and HTML (0.2 MB together). All 19 total 26.8 MB raw or about 2.3 MB gzip.
- Gunzip with `zlib` and read the tar with `spike/untar.mjs`. It is 39 lines with no dependencies, checks the sha512, and was tested: it rejects a wrong hash and extracts files byte-identical to `tar -x`.
- Vendor phd's own `queries/*.scm` (8 KB). Keep the MIT notices in a THIRD_PARTY file.

**Language support tiers:**
- **First-class** (tree-sitter tags + refs, 0–3 ERROR files per 60, validated): TypeScript, TSX, JavaScript/MJS, Python, Go, Rust, Java.
- **Second-class** (tags good; refs come from identifier extras; higher ERROR rate): C#, PHP, Ruby, C, C++, Dart, Swift, Kotlin.
- **Vue / Svelte:** the `<script>` block only (template component use is not captured).
- **CSS / HTML:** kept out of the symbol graph. Regex (or the CSS grammar) can feed a separate "styles" list.

**Resolution rules to build in** (these matter more than the parser):
- Resolve imports, including the `@/` path alias and `import {A as B}`. Still to do: `import * as ns`, barrels and `export * from`.
- Bind a local use to its own file.
- Match kinds: `x.name` matches only members, and a bare name matches only non-members.
- Drop references to names bound locally.
- Weight ambiguous names down instead of linking all of them.
- Keep aider's ×10 / ×0.1 name heuristics, but do not apply the "defined in more than 5 files" penalty when an import pins the target.

**Map output:** the aider-style block with line numbers (`N│line`), a "used by" list for the seed, and a 1,500-token budget. That holds about 80 definitions across about 18 files. Cache tags per file (by mtime, as `depgraph.mjs` already does) so that only the PageRank runs per prompt (about 0.2 s here).
