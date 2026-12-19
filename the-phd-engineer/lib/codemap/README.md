# lib/codemap/ — the code map's builder on this machine

Group CM2 of `the-phd-engineer-project-dashboard/docs/designs/code-map.md`: the file list, the
extractor, import resolution, the local store and the refresh (§2–§5, §8, §9). The pure engine
(`engine/`, CM1) turns records into the snapshot; everything that touches the disk, git or a
process lives here. `phd map`, the hooks, the local MCP and the upload (CM3) call the API below
and add nothing to it.

**This version extracts with regular expressions only (tier 0, `t: "rx"`).** The tree-sitter path
(tier 1) is written up to the grammar check, but no grammar is vendored: the owner has not approved
the download. `grammarStatus()` says so, every record says `rx`, and `state.json` records
`extractor: { tier1: false, reason, used: "rx" }`. See `grammars/README.md` for the steps.

## Files

| File | Job |
|---|---|
| `build.mjs` | The refresh (§8.2 steps 1–7, then the `upload` callback), the inline pass, `extractInline`, `loadLocal`, `refreshAll`. The only module CM3 needs. |
| `scope.mjs` | `scopesFor(root)`: one `repo` scope, or one `app.<name>` scope per app of a Frappe bench, with the core apps whose definitions they borrow (§9.2); `partOf` (§9.3 parts are a tag, not a scope). |
| `files.mjs` | The file list (§8.3): `git ls-files -co --exclude-standard` in git, a bounded walk outside it; `.phdignore`, the ignored folders of `lib/index/walk.mjs`, never-read files, links, special files, unmapped extensions, the 30,000-file cap kept in the order sources → tests → vendored. `readBytes` opens with `O_NOFOLLOW \| O_NONBLOCK` and checks `fstat` before reading. |
| `git.mjs` | git through `SAFE_CONFIG` and `repoGuard` (the house rules of `lib/git.mjs`): work tree, HEAD, branch, the porcelain status (never run when the guard is not ok), `ls-files`, recent files. |
| `ignore.mjs` | A gitignore matcher for `.phdignore` and, outside git, the root `.gitignore`. |
| `langs.mjs` | §4.1: extension → language, the families, style and single-file-component languages, DocType JSON, the context files the resolver reads, the cap's keep classes, and the stack table's rows mapped or named as not mapped. |
| `extract/` | The extractor. See [extract/README.md](extract/README.md). |
| `resolve.mjs` | Imports to files (`imp`) and packages (`ext`): relative paths, `tsconfig` / `jsconfig` paths with `extends`, barrels followed three hops to the defining file, Python modules and `src/` roots, Go packages, Rust `use` (through `lib/index/rust.mjs`), Java/Kotlin packages, Dart, PHP; framework dotted paths pinned to their file. |
| `docs.mjs` | Markdown headings and the doc of a file (§2.4): a sibling `<name>.md`, the folder's README, the nearest README above. |
| `worker.mjs`, `pool.mjs` | One file's extraction (`extractFile`) and the child-process pool: a 10 s deadline per file, recycling after 2,000 files or 600 MB RSS, a crash fails only its file. |
| `store.mjs` | The local store (§8.1) under the cache folder: `state.json`, `records/<xx>.json` buckets, content-addressed `obj/<key>.json`, `overlay/`, `docs.json`, the lock and the `again` flag. Folders `0700`, files `0600`, every write atomic. |
| `grammars/` | Where vendored grammars will live; today only its README. |

## The API CM3 calls

```js
import { scopesFor } from "./scope.mjs";
import { refresh, refreshAll, storeFor, markAgain, extractInline, loadLocal } from "./build.mjs";

// phd map / the background job: every scope, core apps first (definitions only, never uploaded)
const { scopes, core, note } = await scopesFor(projectRoot, { app, allApps, frappeApp });
const results = await refreshAll({ scopes, core }, {
  projectId,                 // "local" when unlinked (§9.1)
  reason: "manual",          // "start" | "commit" | "stop" | "git-hook" | "first"; "full" re-checks every file
  upload: async ({ store, scope, state, manifestKey }) => {
    // step 8: runs only after state.json names the new baseline; a throw is recorded as
    // `uploadError` and never undoes the local map. Return { upload } to keep it in state.json.
    return { upload: await uploadMap(store, scope, manifestKey) };
  },
});
// each result: { status: "fresh" | "built" | "busy" | "failed", store, manifestKey, manifest?, state?,
//               extracted?, kept?, deleted?, uploadError?, error? }

// one scope, as the background job that already holds the lock
const r = await refresh(scope, { reason: "commit", locked: true, upload });
if (r.status === "busy") markAgain(storeFor(scope));

// SessionStart's inline form: step 1, then at most 50 changed files as overlays
const i = await refresh(scope, { maxMs: 300, timeoutMs: 300 });
// → { status: "inline", inline: <files>, rest: <files left>, background: <start one?> }, or "fresh"

// PostToolUse after an edit: one file as an overlay (never records/ or state.json)
extractInline({ store: storeFor(scope), root: scope.root, rel: "src/app.ts" });

// what hooks and the local MCP answer from: the snapshot with every overlay whose stamp matches
const local = loadLocal({ store: storeFor(scope), root: scope.root }); // { snapshot, state } | null
runTool("phd_find_symbol", local.snapshot, args);                       // engine/query.mjs
```

`refresh` never throws: a failure returns `{ status: "failed", error }`, records `lastError` in
`state.json` and keeps the last good snapshot. Without `locked`, it takes the scope lock itself and
answers `busy` when another run holds it; writing `again` is the caller's choice.

## Invariants kept here

1. Nothing is written into the project; every byte goes to the store.
2. A refresh writes records → objects → manifest → `state.json` last; a crash anywhere before the
   last write leaves the previous baseline whole (`codemap-incremental.test.mjs`).
3. A file is read only when it is a regular file reached without a link, under the size cap; a
   never-read file (`engine/secrets.mjs`) is not even listed.
4. Every record goes through the engine's `cleanRecord` before it is stored; names, paths, literals
   and prose that look like credentials never reach an object (`codemap-privacy.test.mjs`).
5. git runs with `SAFE_CONFIG`; `status` runs only when `repoGuard` can neutralise the repository's
   config, and the file-list signature is used otherwise.

## Measured (tier 0, regex only, this machine)

A clean copy of each folder at this branch's HEAD, committed to a fresh repository, a new store
each time; two runs, the same counts, times within 2 %. "Resolved" counts reference occurrences
whose name found a definition through the §5.2 ladder; the rung counts are (file, name) rows.

| | dashboard `src/` | agent `lib/` |
|---|---|---|
| files | 425 (411 styles, 23 docs) | 84 (5 docs) |
| definitions | 4,820 | 1,471 |
| reference occurrences | 43,041 | 18,354 |
| resolved | 18,675 (43 %) | 5,552 (30 %) |
| by rung: local / import / unique / dir / name | 5,310 / 4,285 / 4,139 / 469 / 2,050 | 2,139 / 1,512 / 346 / 549 / 163 |
| file edges | 5,681 | 389 |
| cold build | 1.9 s | 0.80 s |
| warm, nothing changed (`fresh`) | 80–89 ms | 72 ms |
| warm, one file edited | 0.65 s | 0.31 s |
| warm, `reason: "full"` (every file checked, none re-read) | 0.60 s | 0.29 s |

The warm rebuild is dominated by step 6 (resolution and the engine's assembly over all records),
not by extraction. Most unresolved occurrences are calls into packages and the standard library,
which have no definition in the scope by design; `node:` built-ins are dropped from `ext`.

## Choices made while building

Where the design left room, the Verifier notes came first, then the more specific section.

1. **Local bindings are approximate.** The regex tier drops a reference whose name is a parameter,
   declarator, destructured name or arrow parameter of an enclosing scope (TS/TSX/JS, Python, Go,
   Rust, Java); scopes come from brace or indent depth, not a parse tree. Other languages keep them.
2. **A name used both bare and as a member** is recorded once, bare (`r[name][2]` = 0): the bare
   rung links to more definitions and the member weight would under-count it.
3. **The folder README counts for files in its own folder** (§2.4 says "nearest README above";
   read as "the nearest one, starting with the file's own folder").
4. **C# and Swift imports stay out of `imp`.** `using` names a namespace and Swift imports a module;
   neither maps to one file without a project model. They go to `ext` only when they name a package.
5. **Go `ext` is the import path's last segment** (the package name the code calls), so
   `github.com/x/y/z` → `z`.
6. **Frappe core definitions keep app-relative paths** and carry the core app's name as their part
   label (`pt`); a definition in the scope itself wins over a core one of the same name.
7. **Files over 1.5 MB (`MAX_PARSE_SIZE`), and minified ones, are path-only**: a record with no
   definitions or references (`err` stays 0; §2.1 gives no code for it). A file over 64 MB is never
   read or hashed and gets a pseudo-blob made from its size and mtime.
8. **An overlay's record says `t: "inline"`** (the contract's tier for regex output awaiting
   tier 1), so `phd map status` can tell a hook's record from a refresh's.
9. **Django routes are normalised** to `ANY /path` (the path without its regex anchors), so they meet
   the §4.2 route-name rule; methods are not guessed.
10. **Frappe `@frappe.whitelist()` counts only on top-level functions**, named `<module>.<func>`;
    `patches.txt` lines become references to `<module>.execute`.
11. **Extra files beside the design's list:** `extract/mask.mjs` (comments and strings blanked once
    per file), `extract/rules.mjs` (the per-language patterns) and `extract/imports.mjs`.
12. **`ScopeInput.coreApps`** names the borrowed core apps; `core` stays the boolean `scopesFor`
    sets on a core scope (the two clashed under one name).
13. **The generated-file flag (`FILE_FLAG.GENERATED`) is never set.** Generated and vendored paths
    only go last under the file cap; no header such as `DO NOT EDIT` is read yet.
14. **HTML `<script src>` and `<link href>` are not turned into sibling edges**; HTML gives styles
    and custom-element references only.
15. **Turning doc lines off** (`--doc-lines off`) belongs to the CLI (CM3); the builder always
    computes them and the upload decides what is sent.
16. **The inline pass is capped at 50 files** (§8.2's `maxMs` form): the rest is reported as `rest`
    and `background: true`, for CM3 to start the locked run.

## Not done here (and why)

- Tier 1 (tree-sitter) parsing, its queries and the `tree.delete` check: no grammar may be fetched
  until the owner approves it. The script (`scripts/vendor-grammars.mjs`) and the checks exist and
  have never been run; their tests skip with the reason.
- `phd map`, hooks, the local MCP, the upload and settings: CM3.
