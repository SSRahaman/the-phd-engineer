# BUILD SPEC — Cloud docs, `.claude` folders per scope, and the skill + SOP in cloud sessions

Status: buildable. Base: **design A**, with grafts from design B and fixes found while checking both against the code.
Implementers do not need either design. Where this spec and the code disagree, read the code, then follow this spec's intent and note the change in the PR.

Words used throughout:

- **Dashboard** = `the-phd-engineer-project-dashboard/`. All dashboard paths below start there unless they start with `the-phd-engineer/`.
- **Agent** = `the-phd-engineer/`, the zero-dependency `phd` CLI, its hooks and the skill.
- **Docs root** = the folder holding `.phd.json`. Every docs path is relative to it.
- **Scope** = the docs root (key `""`, shown as "Whole project") or one confirmed **part** (a sub-project such as `frontend/`).
- **Cloud docs** = the project's file tree in the dashboard. Bytes live in Cloud Storage; metadata lives in Firestore rows.
- **Web session** = Claude Code on the web. It runs in a repo clone with `CLAUDE_CODE_REMOTE=true` and `HTTPS_PROXY` set. There is no `phd` CLI and no token on disk.
- **claude.ai** = the chat product. It uses the hosted MCP connector with OAuth.

---

## 0. Decision, scores, verified facts

### 0.1 Scores (out of 10)

| | Covers the request | Safety | Usability | Least code | Migration | UI | **Total** |
|---|---|---|---|---|---|---|---|
| Design A | 9 | 7 | 9 | 6 | 8 | 8 | **47** |
| Design B | 9 | 6.5 | 8 | 7 | 8 | 7 | **45.5** |

**Base: A.** It has the better file model, a clearer agent story and a stronger UI.

**Taken from B:**
- one `.phd/SOP.md` per scope
- `.mcp.json` and paths starting with `~` are refused in cloud docs
- part detection from manifests, confirmed by a person
- the scope picker generalises the existing Frappe bench "app" picker
- the "Docs" section added to the brief

**Fixed in both** (§0.3).

### 0.2 Facts checked in the code — build on these

| Fact | Where |
|---|---|
| Tests run on `node --test` with `--experimental-transform-types` and `test/resolve-ts.mjs`. They do **not** use vitest. | `package.json` `test` script |
| Row `insert` of an existing id fails with "UNIQUE constraint failed". `update` of a missing row fails. One `write([...])` call is atomic in MemoryRows. In Firestore it is atomic only up to 400 writes and 8 MB; larger writes commit in pieces. | `store/rows.ts`, `store/firestore/rows.ts` (`BATCH_WRITES`, `BATCH_BYTES`, `batch.create`) |
| `find` takes equality filters only. Array-membership filters are chunked by 30. | `store/rows.ts` |
| The bin: `trashOp(kind, entityId, label, projectId, origin, snapshot)`, `restoreTrash` (checks `PARENTS`/`UNIQUES`), `keysIn(snapshot)` collects every `object_key`, `unreferenced()`, and `purgeTrash` returns keys for the caller to delete. | `store/rowStore.ts` |
| `ObjectStore.list(prefix, limit)` pages internally and returns `{key, size, updatedAt}[]`. | `store/types.ts`, `store/gcsObjects.ts` |
| Bucket prefixes come from `BUCKET_LAYOUT`. | `store/bucketLayout.ts` |
| `fileHeaders()` sets `nosniff` and `FILE_CSP` (`default-src 'none'; style-src 'unsafe-inline'; sandbox`). Only raster images are served inline. | `lib/contentType.ts` |
| `renderMarkdown` keeps only `http(s)` links and site-relative `/…` links. | `lib/markdown.ts` |
| `noteToDocx({title, content|tabs, header, footer, pageNumbers})`. `zip()` exists but is private. | `lib/docx.ts` |
| Brief budgets: `TEXT_BUDGET` 9500, `DIGEST_BUDGET` 900. Digest lines start with `[PhD Engineer]`. `listSop(pid, app)` with an `app` returns **only** that app's rows. | `lib/agentBriefing.ts` |
| Hosted MCP is stateless. `tools/call` wraps `toolText` into one text block. `MAX_RESULT_CHARS` is 60,000. `resources` and `prompts` lists return empty. | `lib/mcp/rpc.ts` |
| There are **59** `phd_*` tools, including `phd_list_docs` and `phd_add_doc`. | `app/api/mcp/tools.ts` |
| `READ_POSTS` = `/api/mcp` and `/api/agent/resolve`. Other limits: `UPLOAD_PATHS`, `MAX_JSON_BODY` 8 MB, `MAX_UPLOAD_BODY` 32 MB. | `lib/auth/policy.ts` |
| Tokens are created with `POST /api/access/tokens {name, scope, expiresInDays}` and sent as `Authorization: Bearer`. | `app/api/access/tokens`, `lib/auth/authenticate.ts` |
| The agent's HTTP client sends **JSON bodies only**. | `the-phd-engineer/lib/api.mjs` |
| The agent never reads or writes through a link that leaves the checkout. Use `fileState()` and `whyNot()`. | `the-phd-engineer/lib/safeFiles.mjs` |
| In a web container, plain Node 22 `fetch` **fails** (ENOTFOUND). It only works through the proxy with `NODE_USE_ENV_PROXY=1`. **curl honours `HTTPS_PROXY`.** | tried in this container |
| Claude Code skill front matter can carry `allowed-tools`, `hooks`, `model` and `shell`. Inline `` !`cmd` `` runs. A SKILL.md over 128 KB is skipped. When two skills share a name, one is skipped. `disabledMcpjsonServers` is a real settings key. | Claude Code 2.1.346 binary strings |

### 0.3 Corrections to the designs (all are binding)

1. **Bytes are stored in the object store; rows hold metadata only.** Design A kept text in Firestore, which would make project bin snapshots enormous.
2. **Every change uses up a version number**: write, move, delete (as a tombstone) and restore. A's compare-and-swap (CAS) missed move/delete races: an edit made before a move was lost, and delete-then-restore reused version numbers.
3. **A first link never overwrites an existing local `.claude/CLAUDE.md`.** An untouched cloud scaffold adopts the local file instead (§9.3).
4. **Web hooks call `curl` through a committed Node script.** Node `fetch` fails behind the proxy, which breaks design A's `.phd/cloud.mjs`.
5. **Cloud skills are content-checked.** A skill fetched from the cloud could otherwise grant itself tools or run code. The check refuses skill front matter keys `hooks`, `allowed-tools` and `shell`, inline `` !`…` `` shell, `@` imports that leave the docs root, credential-looking text and binary files (§4.4).
6. **No `drive_nodes` reuse.** B's "Invariant P" on `drive_nodes` was fragile. Docs get their own two tables.
7. **`keysIn` must not return `project-docs/` keys.** Doc objects are content-addressed and shared. Only the sweep deletes them (§2.8).
8. **Inside `.claude` only three things are kept:** `CLAUDE.md`, `memory/` and `skills/`. B's mirroring of `commands/` and `agents/` is dropped; those stay in git like `settings.json`.
9. **Dev machines must not see the web MCP entry.** `claude mcp add -s local` is refused inside a session, so B's same-name `phd` override is dropped. The web entry is called `phd-cloud`, and dev machines turn it off in `.claude/settings.local.json` (§8.4).

---

## 1. One source of truth

| What | Master copy | Copy in the repository |
|---|---|---|
| Docs: component docs, ADRs, guides, `.docx`/`.pdf`/`.pptx`, screenshots, diagrams | **cloud docs** | none (offline read-only copies may be kept in git-ignored `.phd/docs/`) |
| `<scope>/.claude/CLAUDE.md`, `<scope>/.claude/memory/**`, `<scope>/.claude/skills/**` | **cloud docs** | a mirror, committed by default (`claudeInGit: true`) and kept in step by `phd` |
| SOP | dashboard SOP records (`project_sop`, unchanged) | `<scope>/.phd/SOP.md`, committed, written by `phd` |
| Code, config, tests, folder `README.md`, `CHANGELOG.md`, `LICENSE*`, `.claude/settings.json`, `.mcp.json`, `.phd.json`, `.github/**` | **repository** | — |

**Rule for the docs store:** it never holds `.git`, `.phd`, `.phd.json`, `.mcp.json`, `.env*`, `node_modules` or `.claude/settings*.json` (§2.3).

---

## 2. Data model and storage

### 2.1 New tables

Add both tables to `TABLES` in `src/lib/store/rows.ts`. Neither is a blob table.

**`doc_nodes`** has one row per file or folder.

| column | type | notes |
|---|---|---|
| `id` | string | `"dn_" + sha256hex(projectId + "\0" + path_key).slice(0, 32)`. Because the id comes from the path, an `insert` for an existing path fails with UNIQUE. That failure is the create-race guard. |
| `project_id` | string | |
| `parent_id` | string \| null | id of the parent folder row; null at top level |
| `kind` | `"file"` \| `"folder"` | |
| `name` | string | last segment |
| `path` | string | NFC display path, e.g. `frontend/docs/API.md` |
| `path_key` | string | `path.normalize("NFC").toLowerCase()`. Uniqueness ignores case. |
| `file_uid` | string \| null | files only: `"fu_" + 20 hex chars`, random, set at create time. It stays the same across moves. |
| `version` | int | files: ≥ 1. Folders: 0. |
| `sha256` | string \| null | hex of the bytes |
| `size` | int | bytes |
| `content_type` | string | from `typeForName(name)` |
| `object_key` | string \| null | `project-docs/<projectId>/<sha256>` |
| `is_text` | 0\|1 | 1 when UTF-8 without NUL and the type is `text/*`, markdown, JSON, YAML, TOML or CSV |
| `generated` | 0\|1 | `MEMORY.md` and the generated skill |
| `summary` | string \| null | text files: first `# ` heading, else the first 160 characters, single line |
| `created_at`, `updated_at` | ISO | |
| `updated_by` | string | person name, or `Claude (<device name>)` for a device/MCP caller |
| `device` | string \| null | device id when known |
| `legacy_id` | string \| null | old `project_docs.id` or `project_memory.id` |

**`doc_versions`** has one row per change to a file.

| column | notes |
|---|---|
| `id` | `` `${file_uid}.${String(v).padStart(6, "0")}` ``. Inserting the next id **is the CAS**. |
| `file_uid`, `project_id`, `v` | |
| `path` | the path at the time of this change |
| `sha256`, `size`, `content_type`, `object_key` | the content at this version. A move or delete tombstone points at the same object as before. |
| `op` | `"write"` \| `"move"` \| `"delete"` \| `"restore"` |
| `note` | ≤ 200 characters; for a move, `moved from <old path>` |
| `by`, `device`, `at` | |

**Bin and project wiring.** Wire `doc_nodes` in as follows. `doc_versions` is **not** project-owned in the bin sense: it stays put while a file is in the bin and is deleted on purge (§2.5).

- `PARENTS.doc_nodes = [["project_id", "projects"]]`. `parent_id` is deliberately **not** listed, because restore re-creates missing folders itself (§2.5).
- Add `doc_nodes` to `PROJECT_OWNED` so a project's bin snapshot carries its doc rows.
- Add `doc_nodes` to `RESTORE_ORDER` (in `rawRows.ts`) after `projects`.

**New `projects` columns.** Add them in `rowMap.toProject`, as `Project.parts` and `Project.docsPolicy` in `types.ts`, and to `updateProject`'s accepted fields. They are **not** in the generic project PATCH route's allow-list: only `/parts` and `/docs/policy` write them.

- `parts_json`: a JSON array of `Part` (§3).
- `docs_policy_json`: JSON of `DocsPolicy` (below).

```ts
// src/lib/docs/contract.ts (shared contract, §14.3)
export interface Part { key: string; path: string; framework: string; source: "confirmed" | "bench"; readOnly: boolean }
export interface DocsPolicy {
  mode: "cloud" | "repo";        // default "cloud"; "repo" turns the guard off (docs tools still work)
  keepInRepo: string[];          // globs, ≤ 50, each ≤ 200 chars; defaults in KEEP_DEFAULTS (§9.6)
  claudeInGit: boolean;          // default true: the .claude mirrors are committed
  moved: string[];               // paths/globs migrated out of git; the guard denies re-adding them (≤ 2,000)
}
```

**Bucket layout.** Add `"project-docs/"` to `BUCKET_LAYOUT` in `bucketLayout.ts`.

**Indexes.** Every query is one or two equality filters: `doc_nodes` by `project_id`, `file_uid` or `legacy_id`, and `doc_versions` by `file_uid`. Firestore's automatic single-field indexes cover these. Run `npm run indexes` and expect no diff.

**Space marker.** New DocStore collection `DOC_SPACES = "docSpaces"`, defined in `collections.ts`. Each project has one document `docSpaces/<pid>`:

```ts
{ v: 1, scopesKey: string, skillVersion: string, migratedAt: string | null }
```

### 2.2 Limits (all in `contract.ts`, `LIMITS`)

| Limit | Value | Error |
|---|---|---|
| Text through JSON (`PUT file`, MCP write) | 2 MB UTF-8 | 413 `too_large` |
| Binary through raw upload | 32 MB (counted by `policy.ts`'s byte limit) | 413 `too_large` |
| One `.claude` file | 256 KB; `SKILL.md` 128 KB | 413 `too_large` |
| All `.claude` files of one scope | 2 MB | 413 `claude_quota` |
| Files per project | 10,000 | 413 `quota` |
| Bytes per project (current versions only) | `config.docs.quotaMb` (env `PHD_DOCS_QUOTA_MB`, default 2048) | 413 `quota` |
| Versions kept per file | 20 (older version rows are pruned in the same write) | — |
| Folder move/delete | 2,000 nodes | 413 `too_many` |
| Path | ≤ 512 chars, ≤ 16 segments, segment 1–120 chars | 400 `bad_path` |
| `PATCH` edits | 1–50 per call; `oldText` 1–100,000 chars | 400 `bad_edit` |
| Search | `q` 2–200 chars; ≤ 100 hits; reads ≤ 2,000 files and ≤ 50 MB per call; 30 calls/min per principal via `countAttempt("docsearch:" + principalId, 60)` | 400 / 429 |
| Tree response | ≤ 5,000 nodes (`truncated: true` beyond) | — |

### 2.3 Path rules — `src/lib/docs/paths.ts`

```ts
cleanDocPath(input: unknown, opts?: { folder?: boolean }) → { path, pathKey, segments }   // throws DocError(400, code)
```

The function runs these steps in order. The first one that fails decides the error code.

1. The input must be a string. Apply `normalize("NFC")`. Never trim it: leading or trailing whitespace is `bad_path`.
2. A `\` anywhere gives `bad_path` ("use /"). These also give `bad_path`: a leading `/`, a leading `~`, a `//`, a trailing `/` on a file, any `.` or `..` segment, and an empty path.
3. Every segment is checked. These are `bad_path`:
   - control characters U+0000–U+001F or U+007F
   - any of `< > : " | ? *`
   - a trailing `.` or space
   - a Windows reserved name (`CON PRN AUX NUL COM1–9 LPT1–9`, any case, with or without an extension)
   - more than 120 characters
4. More than 512 characters or more than 16 segments gives `bad_path`.
5. These segments are refused anywhere, giving `reserved`: `.git`, `.phd`, `node_modules`. These names are refused anywhere, also giving `reserved`: `.phd.json`, `.mcp.json`, `.env` and `.env.*`.
6. **`.claude` rules.** A path whose segments contain `.claude` is accepted only if it is exactly one of the shapes below. Here `<scope>` is `""` or the path of a confirmed part that is not read-only; the check is case-insensitive on `path_key`.
   - `<scope>/.claude/CLAUDE.md`
   - `<scope>/.claude/memory/<name>.md` (flat, with no sub-folders)
   - `<scope>/.claude/skills/<skill>/<…>`, where `<skill>` matches `^[a-z0-9][a-z0-9-]{0,63}$`
   - and the folders `<scope>/.claude`, `<scope>/.claude/memory`, `<scope>/.claude/skills` and `<scope>/.claude/skills/<skill>`

   Anything else under `.claude` gives 400 `claude_path` with this message: "Only CLAUDE.md, memory/ and skills/ are kept in the cloud. settings.json, commands/ and agents/ stay in the repository."
7. `_conflicts/` at the top level is allowed and behaves like any other doc folder.

**Shared vectors.** The test vectors live in `test/fixtures/docs-paths.json` (G1 owns the file; G3's tests read it too). Each entry looks like this:

```json
{ "in": "docs/a.md", "ok": true, "path": "docs/a.md", "pathKey": "docs/a.md" }
{ "in": "docs\\a.md", "ok": false, "code": "bad_path" }
```

The file holds at least 60 vectors and covers every rule above, plus NFC/NFD pairs and the Turkish İ.

**Siblings.** Two siblings that differ only by case give 409 `exists`. A file cannot hold children: writing under a path whose parent is a file gives 409 `parent_is_file`. A folder cannot be overwritten by a file, and the reverse is also refused: 409 `exists`.

### 2.4 Writes, versions and CAS — `src/lib/docs/service.ts` + `src/lib/store/docRows.ts`

`docRows.ts` holds the row building and row reads. It keeps `rowStore.ts` edits small. Its only imports are the RowDriver types and `rowMap` helpers. `service.ts` holds the rules and does the object I/O. Every mutation is **one `rows.write([...])` batch**, and for a single file that batch stays under 400 writes.

**writeFile(pid, path, bytes, { baseVersion, note, by, device, contentType? })**

1. `cleanDocPath`. Then run `checkContent` (§4.4) if the path is under `.claude`, and normalise the managed block if the path is a scope `CLAUDE.md` (§4.2).
2. `sha = sha256(bytes)`. `put(object_key, bytes)` only if `getHead(object_key)` is missing. Upload **before** the row batch, so an object that ends up unreferenced is swept later and a row never points to a missing object.
3. Read the node by its id.
   - **New file** (no node): `baseVersion` must be absent or 0; otherwise 409 `version_conflict` with `current: null`. The batch inserts any missing ancestor folder rows (reads first, inserts only what is missing). It inserts the node with `version = 1` and `file_uid = new`, and inserts version row 1 (`op: "write"`).
   - **Existing file**: `baseVersion` is **required** and must equal `node.version`; otherwise 409 `version_conflict` with `current: {version, sha256, updatedBy, updatedAt}`. If it matches, the batch inserts version row `node.version + 1`, updates the node, and deletes version row `v - 20` if it exists.
   - If the sha equals `node.sha256` and the path is not `CLAUDE.md`: return 200 `{unchanged: true}`. No version is used.
4. Always add `bump("docs_rev:" + pid)` to the batch. If the path is under `.claude`, also add `bump("claude_rev:" + pid)`.
5. If the batch fails with UNIQUE, someone else won the race. For an existing file, return 409 `version_conflict` after re-reading. For a new file (the node insert or a folder insert collided), re-read; if the target now exists, return 409 `exists`; otherwise retry once.
6. Then `publish("docs", pid)`.

**Blind overwrite is refused.** Only the internal callers listed here may pass `baseVersion: "current"`, which reads the version just before writing: scaffold, memory routes, migration, and `PATCH` without a base.

**editFile(pid, path, edits, { baseVersion? })** applies `[{oldText, newText, replaceAll}]` in order to the current text.

- Each `oldText` must occur exactly once unless `replaceAll` is set. Otherwise the call fails with 422 `edit_no_match {index}` or 422 `edit_ambiguous {index, count}`.
- With `baseVersion`: a single CAS write.
- Without `baseVersion`: read, apply, write with `baseVersion = read version`. On a `version_conflict`, re-read and re-apply, up to **2 retries**. After that the call fails with 409 `version_conflict`.

**moveNode(pid, from, to, { baseVersion? })** (`baseVersion` applies to files only):

- **File**: one batch.
  - Insert the new node (new id, same `file_uid`, `version + 1`).
  - Insert version row `version + 1`: `op: "move"`, same object, note `moved from <from>`.
  - Delete the old node.
  - Insert any missing destination ancestor folders.
  - An edit that lands first takes `version + 1`. The move's version insert then fails UNIQUE, and the move re-reads and retries once.
- **Folder**: collect all nodes under `from` (at most 2,000). Insert the destination folder rows first, then move files in chunks of 120 (each chunk is one batch), then delete the source folder rows deepest first.
  - The operation can be re-run: a second call moves whatever is still under `from`.
  - The response reports `{moved, remaining}`. If `remaining > 0`, return 500 `partial` with the message "Moved N of M; run the move again to finish."
- **Refused moves**:
  - protected nodes (§4.1) give 409 `protected`
  - moving into a valid `.claude` shape works only for text that passes the content check; anything else gives 422
  - a destination that exists gives 409 `exists`
  - a destination inside the source gives 400 `bad_path`

### 2.5 Delete, bin, restore

**deleteNode(pid, path, { baseVersion? })**

Protected nodes give 409 `protected`.

- **File**: one batch.
  - Insert version row `version + 1` with `op: "delete"` and the same object.
  - Insert a trash row: `trashOp("doc-file", file_uid, path, pid, "Docs · " + parentPath, { doc_nodes: [node with version = version + 1] })`.
  - Delete the node and bump `docs_rev` (and `claude_rev` if the path is under `.claude`).
- **Folder** (at most 2,000 nodes):
  1. Write **one** trash row first: `trashOp("doc-folder", folderNodeId, path + "/", pid, …, { doc_nodes: [all nodes, each file with version + 1] })`.
  2. Then, in chunks of 120 files, insert the tombstone version rows and delete the nodes.
  3. Delete the folder rows last.
  4. If interrupted, return 500 `partial`. Running it again creates a second trash row for the remainder.

Add `"doc-file" | "doc-folder"` to `TrashEntry["kind"]`. The legacy `"doc"` kind stays, so old entries can still be restored or purged.

**Restore** (the existing `POST /api/trash/{id}`). Special-case these two kinds in `restoredItemOps`:

- Skip a snapshot node whose id already exists **with the same `file_uid` and version**. This covers an interrupted folder delete, where that node was never actually deleted.
- For each restored node, insert any missing ancestor folder rows.
- If a different node now holds the path, throw `RestoreBlocked`, which returns 409 with the message: "A file now exists at `<path>`. Move or delete it, then restore."
- Bump `docs_rev` and `claude_rev`.
- After any successful restore, the trash route calls `ensureSpace(pid)` so the protected scaffold files come back (§4.1).

The restored node keeps `version = tombstone version`, so the next write is tombstone + 1 and never collides.

**Purge** (`purgeTrash` and housekeeping). For a doc entry, delete the `doc_versions` rows of each `file_uid` in the snapshot (find by `file_uid`, chunked), **unless** a live node still has that `file_uid`. For a `"project"` entry, do the same for the project's doc nodes.

**`keysIn(snapshot)` must skip keys that start with `project-docs/`.** Bytes are content-addressed and shared, so purge never deletes them (§2.8).

### 2.6 Totals and caching

- `docsRev(pid)` reads the counter `docs_rev:<pid>`.
- `listNodes(pid)` is a cache per server instance: `Map<pid, {rev, nodes}>` with LRU eviction at 200 projects. It is reused while the rev is unchanged; otherwise it does `find("doc_nodes", {project_id})`.
- Totals are `{files, bytes, quotaFiles, quotaBytes}`, computed from the cached list over current versions only. A write checks the quota against the cached list after it re-reads the rev.
- `claude_rev:<pid>` changes only when a `.claude` file changes. Agents sync `.claude` only when it moves.

### 2.7 Search — `src/lib/docs/search.ts`

- **`mode=name`** (default): case-insensitive substring over `path` in the cached node list.
- **`mode=content`**: substring over text files under `under`, newest `updated_at` first.
  - Bytes come from a per-instance LRU keyed by sha256 (64 MB total).
  - A hit gives `{path, line, preview}`, where `preview` is the line clipped to 200 characters around the match.
  - The search stops at 100 hits, 2,000 files or 50 MB, and sets `truncated: true` when it stops early.

### 2.8 Sweep of unused bytes — `src/lib/docs/sweep.ts`

`sweepDocObjects(now)` is called from `runHousekeeping` in `src/lib/files.ts` after the bin purge. It does five things:

1. Read every `doc_nodes` and `doc_versions` row. Use the same full-table pattern as `unreferenced()`.
2. Read every trash snapshot that has `doc_nodes`. Together these give `referenced: Set<object_key>`.
3. `list("project-docs/", 200_000)`.
4. Delete each key that is **not** referenced **and** has `updatedAt` older than 24 h. The grace period protects an upload whose row batch has not landed yet.
5. Return `{scanned, deleted}` to the housekeeping report.

### 2.9 Legacy migration — `src/lib/docs/migrate.ts` (dashboard data)

This runs inside `ensureSpace(pid)` (§4.1) when `docSpaces/<pid>.migratedAt` is null. Each step below is one batch per row, and the step can be re-run.

| From | To |
|---|---|
| `project_docs` row `{kind, title, content, app_ref}` | `<scope>/docs/<kind>/<slug(title)>.md`, where `<scope>` is the part whose key = `app_ref`, else root. `kind` is `dev` or `user`. Content gets `# <title>\n\n` prepended if it does not already start with a heading. `legacy_id = id`. The same batch inserts the node and version 1 and **deletes the legacy row**. |
| `project_memory` live row | `<scope>/.claude/memory/<yyyy-mm-dd>-<slug>.md` (date from `created_at`) with front matter (§4.3). `legacy_id = id`. The same batch inserts the node and version 1 and deletes the legacy row. |
| `project_memory` soft-deleted row | One batch inserts version 1 and version 2 (`op: "delete"`), a trash row `doc-file` whose snapshot is the node with version 2, and deletes the legacy row. The node is **not** inserted, so the memory goes straight into the bin. |

Two more rules:

- **Slugs.** Lowercase ASCII-folded `[a-z0-9-]`, at most 48 characters, using the first 6 words. A collision gets `-2`, `-3`, and so on.
- **When it finishes,** set `migratedAt`. `/api/docs/[id]` (the old doc route) answers **410** `{error: "Docs are files now — use /api/projects/{id}/docs/file", code: "gone"}` for every method.

The Store methods for `project_docs` and `project_memory` stay in place, so migration can read them. No route calls them for live data after this change.

---

## 3. Sub-projects ("parts") — `src/lib/parts.ts`

A part generalises the Frappe bench "app". **SOP steps, cards, notes, roadmap and connections keep using `app_ref` = the part key.** None of those tables change.

- **`Part.key`** matches `/^[a-z][a-z0-9_]*$/i` and is at most 40 characters. Keys are unique per project. Derive a key from the last path segment: lowercase it, turn `-`, `.` and space into `_`, and prefix `p_` if it starts with a digit.
- **`Part.path`** is a docs path (§2.3). It is not `""`, and it contains no `.claude`, `.phd` or `node_modules`. Parts may nest; for example `apps/web` and `apps/web/packages/ui` can both be parts.
- **Bench apps.** `listParts(pid)` returns `confirmed` parts merged with bench apps from the `frappe` facet, as `{key: name, path: "apps/" + name, framework: "frappe", source: "bench", readOnly: app.core === true}`. A confirmed part with the same key wins. A read-only part gets **no** `.claude` scaffold and is skipped by sync.
- **Candidates** are stored in the device-data DocStore at `projectFacets(pid)/parts` as `{candidates: [{path, framework, manifest, key}], detectedAt, device}`. They are written by `PUT /parts {candidates}`. This is **not** a `FacetName`: do not route it through the facets PUT, which would set `project.framework`. `forgetProjectDeviceData` must delete this doc as well.
- **Resolver.** `resolveScope(parts, relCwd)` returns `{key, path} | null`. It picks the longest part whose `path_key` is a segment prefix of `relCwd` lowercased. Read-only parts can be resolved for SOP, but have no `.claude`.
- **When parts change** (confirm or remove): rewrite `projects.parts_json`, bump `claude_rev`, and call `ensureSpace(pid)`. That scaffolds new scopes and rewrites every scope's managed block, which lists the sub-projects. **Removing a part never deletes its files.** Its `.claude` files stay readable, and they can still be moved out or deleted. Writes to them are refused with `claude_path` (§2.3 rule 6) until the part is confirmed again. Sync stops mirroring them.
- **Example** (the product owner's): a repository with `frontend/` (Next.js) and `backend/` (Node.js) has the parts `frontend` and `backend`. That gives three `.claude` folders: `.claude/`, `frontend/.claude/` and `backend/.claude/`.

---

## 4. The `.claude` folders, memory, skills, SOP files

### 4.1 Scaffold — `src/lib/docs/scaffold.ts`

**`ensureSpace(pid)`** is lazy and idempotent. It is called at the start of:

- every docs route
- `/api/agent/briefing`
- `/api/agent/sop`
- MCP docs tools
- `/parts` PUT
- a trash restore

The call has a fast path and a full path:

- **Fast path.** If the instance cache entry `spaceOk(pid)` is younger than 60 s, return. Otherwise read `docSpaces/<pid>`. If `v === 1`, `scopesKey === hash(scopes)` and `skillVersion === bundle.version`, mark the cache and return.
- **Full path** runs in order:
  1. legacy migration (§2.9)
  2. for every scope (root plus each confirmed part that is not read-only), create whatever is missing from the table below
  3. rewrite the managed block of every existing scope `CLAUDE.md` when it differs
  4. write `docSpaces/<pid>`

**Scaffold contents:**

| Path | Content | Flags |
|---|---|---|
| `<scope>/.claude/CLAUDE.md` | managed block (§4.2) + `STARTER` (below) | protected |
| `<scope>/.claude/memory/MEMORY.md` | generated index (§4.3) | protected, generated |
| `<scope>/.claude/skills/` | folder | protected |
| root only: `.claude/skills/the-phd-engineer-cloud/SKILL.md` | `bundle.cloudSkill` (§10.4). Rewritten when `bundle.version` changes. | protected, generated |
| root: `docs/dev/`, `docs/user/`, `docs/adr/` | folders | — |
| part: `<part>/docs/` | folder | — |

**Protected** means delete and move are refused with 409 `protected` for these:

- the scope `.claude` folder, `CLAUDE.md`, `memory/`, `memory/MEMORY.md` and `skills/`
- the generated skill folder and its `SKILL.md`

**Generated** means writes are refused with 409 `generated` ("This file is generated by the dashboard"). `PROTECTED` and `GENERATED` are computed by `isProtected(path, scopes)` and `isGenerated(path, scopes)` in `contract.ts`.

`STARTER` (exact; it sits below the block):

```markdown

## Notes for Claude in this scope

<!-- Add instructions for this part of the project below. This file is kept in the dashboard
     (Docs) and mirrored into the repository by phd. Edit it in either place. -->
```

### 4.2 The managed block — exact text

`normalizeClaudeMd(text, ctx)` in `scaffold.ts` handles the block:

- It removes **every** block matching `/<!-- phd:cloud:begin\b[^\n]*-->\n[\s\S]*?<!-- phd:cloud:end -->\n?/g`, then puts one fresh block at the very top.
- Text outside the block is kept byte-for-byte.
- It runs on every write to `<scope>/.claude/CLAUDE.md`.
- The PUT/PATCH response then carries `normalized: true` and the final `content`, so callers can write the normalised file back to disk.

`ctx` holds the scope, its framework label, the project name and ref, the parts list, and `docsMode`.

Root scope:

```markdown
<!-- phd:cloud:begin — managed by The PhD Engineer dashboard; rewritten on every save. Edit below the end marker. -->
# {Project name} (#{ref}) — rules from The PhD Engineer

@../.phd/SOP.md
@memory/MEMORY.md

- **Documentation lives in the dashboard, not in git.** Write docs with `phd_docs_write` / `phd_docs_edit` (or `phd docs push`). Never add `.md`, `.docx`, `.pdf` or images under `docs/` to the repository: pushes over GitHub's 100 MB limit fail, and the dashboard keeps versions and search.
- **Keep every `.claude` folder.** One at the root and one per sub-project. Each holds `CLAUDE.md`, `memory/` and `skills/`. The master copy is in the dashboard; this repository holds a mirror kept in step by `phd`.
- Sub-projects: {list, e.g. `frontend/` (Next.js) · `backend/` (Node.js)} — or "none yet".
<!-- phd:cloud:end -->
```

Part scope (`{path}` = part path, `{up}` = `../` repeated depth times):

```markdown
<!-- phd:cloud:begin — managed by The PhD Engineer dashboard; rewritten on every save. Edit below the end marker. -->
# `{path}/` ({framework label}) — a sub-project of {Project name} (#{ref})

@../.phd/SOP.md
@memory/MEMORY.md

- The project-wide rules are in `{up}.claude/CLAUDE.md`. This file adds what is specific to `{path}/`.
- Docs for this sub-project live in the dashboard under `{path}/docs/` (`phd_docs_tree` with `under: "{path}"`). Never commit them.
- Keep this `.claude` folder (`CLAUDE.md`, `memory/`, `skills/`); its master copy is in the dashboard.
<!-- phd:cloud:end -->
```

When `docsMode === "repo"`, the first bullet of the root block becomes: "Documentation may be kept in git for this project (docs mode: repo); the dashboard's Docs are also available." The part block drops "Never commit them."

### 4.3 Memory as files — `src/lib/docs/memory.ts`

**The memory file.** `<scope>/.claude/memory/<yyyy-mm-dd>-<slug>.md` looks like this:

```markdown
---
name: <first line of the content, ≤ 80 chars>
description: <one line, ≤ 160 chars; defaults to name>
author: <author>
created: <ISO>
---
<content>
```

On write, missing front matter is added; it is never refused.

**`MEMORY.md`** is generated after every memory create, edit, delete or restore in the same scope (an extra write with `baseVersion: "current"`). The layout is:

- the header `# Memory — {scope label}`, then a blank line
- one line per file, newest first: `- [{name}]({file}) — {description}`
- at most 200 lines and 24 KB; past that, the last line reads `- … {n} more in the dashboard (Docs → {scope}/.claude/memory)`

**API.** The service exposes `listMemoryFiles(pid, scopeKey | null)`, `addMemory(pid, {content, author, app})`, `deleteMemory(pid, fileUid)` and `reviveMemory(pid, fileUid)`.

**Mapping to `MemoryEntry`.** `id = file_uid`, `appRef = scope key`, `content = body without front matter`, `author`, `createdAt`. Add the optional fields `path` and `name` to `MemoryEntry`.

**Old ids.** `deleteMemory` and `reviveMemory` also accept an old id: if the id does not start with `fu_`, look it up with `find doc_nodes {legacy_id}` (and for revive, in the bin by snapshot).

**Revive** finds the trash entry with `kind = "doc-file"` and `entity_id = file_uid`, then calls `restoreTrash`.

**Callers that switch** from `store.listMemory`/`listDeletedMemory` to these functions:

- `agentBriefing.ts`
- `app/api/projects/[id]/context/route.ts`
- `lib/promptTemplate.ts`
- the three memory routes (§5.3)
- `app/api/mcp/tools.ts` (the memory tools)

`liveWrap.ts` is **not** changed. The service functions call `publish("memory")` and `publish("docs")` themselves.

**Scope semantics.** With `app` set, the result is **root + that part's** memory. This deliberately differs from today's app-only filter.

### 4.4 Content rules for `.claude` — `src/lib/docs/content.ts`

`checkContent(path, bytes, scopes)` returns `{ok: true, warnings} | {ok: false, reasons: string[]}` and leads to 422 `claude_content`. It applies only to managed `.claude` paths.

1. **Text only.** The content must be valid UTF-8 with no NUL. Inside `skills/` only these extensions are allowed: `md txt json yaml yml toml csv tsv xml py js mjs cjs ts sh sql`. Anything else fails with "binary or unsupported file in a skill".
2. **Size limits** follow §2.2.
3. **`SKILL.md` front matter** (between the leading `---` lines; parse `key:` lines at column 0):
   - `name` is required, must match the folder name, and follows `^[a-z0-9][a-z0-9-]{0,63}$`.
   - `description` is required and at most 1,024 characters.
   - The keys `hooks`, `allowed-tools` and `shell` are refused with "skills from the cloud cannot grant tools, hooks or a shell".
   - The names `the-phd-engineer` and `the-phd-engineer-cloud` are reserved for user skills, which fail with "name reserved".
4. **Inline shell.** Any match of `` /(^|[^\\])!`[^`\n]+`/ `` outside fenced code blocks in any `.md` under `.claude` is refused with "inline shell (!`…`) is not allowed in cloud-kept files".
5. **`@` imports.** In `CLAUDE.md` and `memory/*.md`, these tokens are imports: `/(?:^|\s)@([^\s`]+)/` outside code spans and fences, excluding `x@y` email shapes. Each one is resolved against the file's folder, and must:
   - not start with `/` or `~`
   - not contain `\`
   - stay inside the docs root after resolving
   - not point into `.phd/`, except `.phd/SOP.md` of a scope

   Otherwise the content is refused with "import leaves the project".
6. **Credentials.** The content is refused if it matches any of these:
   - `-----BEGIN [A-Z ]*PRIVATE KEY-----`
   - `AKIA[0-9A-Z]{16}`
   - `gh[pousr]_[A-Za-z0-9]{36,}`
   - `github_pat_[A-Za-z0-9_]{50,}`
   - `xox[abprs]-[A-Za-z0-9-]{10,}`
   - `sk-ant-[A-Za-z0-9_-]{20,}`
   - `sk-[A-Za-z0-9]{32,}`
   - `AIza[0-9A-Za-z_-]{35}`
   - the dashboard's own token prefix (import the constant from `lib/auth/tokens.ts`; if none is exported, add `export const TOKEN_PREFIX` there in G1's rebase)

   The message is "looks like a credential (line N)". For docs **outside** `.claude` the same patterns only add `warnings: ["looks like a credential at line N"]`.

The vectors live in `test/fixtures/claude-content.json` (G1 owns it).

### 4.5 SOP files per scope

- The SOP stays a structured record (`project_sop`, `app_ref`).
- `GET …/docs/manifest` returns `sops: { "<scopeKey>": { hash, markdown } }`, where `""` is the root.
  - The root entry is `sopFile(project, listSop(pid, null))`.
  - A part entry is `sopFile` of **that part's steps only**. Its header reads `# SOP — {path}/ (adds to the project SOP)`. The root SOP is already loaded at start by the root `.claude/CLAUDE.md`.
- The agent writes `<scope path>/.phd/SOP.md` for every scope with `writeSop()` (symlink-safe). These files are **committed** (`.phd/.gitignore` does not list them), so a web clone has them.
- **Brief and digest with a scope.** When `app` or `cwd` resolves to a part, `agentBriefing` uses `listSop(pid, null)` followed by `listSop(pid, key)`. In the brief, the part steps go under `### Sub-project {path}/`. In the digest they are numbered after the root steps. `sopHash` covers the concatenation.

---

## 5. REST API

**Common rules:**

- Auth is enforced by `src/proxy.ts` (unchanged). Scope column: R = read, W = write.
- Errors are JSON `{error, code, ...extra}`. Use `fail()` if it takes extra fields, otherwise `json({error, code, ...}, status)`.
- `{id}` takes a project id or ref, resolved as the existing project routes do.
- Every route calls `ensureSpace` first.
- A response to a non-browser caller (no session cookie) gets `sop: {hash, digest}` added to its JSON when the request header `x-phd-client` is **absent** (raw API users, curl). `phd` sends `x-phd-client: phd/<version>` and gets nothing added (it has the hooks).

### 5.1 Docs — `src/app/api/projects/[id]/docs/…`

| Method + path | Scope | Request | 200 response | Errors |
|---|---|---|---|---|
| `GET /docs` *(replaces the old list)* | R | `?under=&depth=1..16&format=tree\|flat` (default `flat`, depth all) | `{rev, claudeRev, totals, scopes:[{key,path,label}], nodes:[{path, kind, name, version?, size?, contentType?, sha256?, isText?, generated?, protected?, summary?, updatedAt, updatedBy}], truncated}` | 400 path codes |
| `POST /docs` | W | — | — | **410** `gone`: "Docs are files now: PUT /api/projects/{id}/docs/file" |
| `GET /docs/file` | R | `?path=&version=&from=&to=` (1-based lines) | text: `{path, version, sha256, size, contentType, isText: true, content, lines?: {from, to, total}, versionOf?}`; binary: `{…, isText: false, rawUrl}` | 404 `not_found` (if a node with the same `file_uid` exists elsewhere: `{code: "moved", to}`); 404 `no_version` |
| `PUT /docs/file` | W | JSON `{path, content: string, baseVersion?: number, note?}` | `{node, created: boolean, unchanged?: true, normalized?: true, content?: string, warnings?: string[]}` | 400 path codes; 409 `version_conflict`/`exists`/`parent_is_file`/`generated`; 413 `too_large`/`quota`/`claude_quota`; 422 `claude_content` `{reasons}` |
| `PATCH /docs/file` | W | `{path, edits: [{oldText, newText, replaceAll?}], baseVersion?, note?}` | same as PUT | + 422 `edit_no_match`/`edit_ambiguous`; 415 `not_text` |
| `DELETE /docs/file` | W | `?path=&baseVersion=` (files: optional CAS; folders: none) | `{trashId, deleted: n}` | 404; 409 `protected`/`version_conflict`; 413 `too_many`; 500 `partial` |
| `GET /docs/raw` | R | `?path=&version=` | the bytes, with `fileHeaders(contentType, name)`, `ETag: "<sha256>"`, `Cache-Control: private, max-age=0, must-revalidate`; 304 on `If-None-Match` | 404 |
| `POST /docs/upload` | W | **raw body**; `?path=&baseVersion=&note=`; headers `content-type` (ignored for the stored type, which comes from `typeForName`) and optional `x-content-sha256` (must match, else 400 `sha_mismatch`). SVG is sanitised exactly as in `api/drive/upload`. | as PUT | as PUT |
| `POST /docs/folder` | W | `{path}` | `{node, created}` | 409 `exists` (if it is a file) |
| `POST /docs/move` | W | `{from, to, baseVersion?}` | `{moved: n, to}` | 404, 409 `exists`/`protected`/`version_conflict`, 413 `too_many`, 422, 500 `partial {moved, remaining}` |
| `GET /docs/search` | R | `?q=&mode=name\|content&under=` | `{hits:[{path, line?, preview}], truncated}` | 400, 429 |
| `GET /docs/history` | R | `?path=` | `{path, fileUid, versions:[{v, op, sha256, size, note, by, device, at}]}` (newest first) | 404 |
| `POST /docs/history` | W | `{path, version, baseVersion}` | as PUT; `op: "restore"`, note `restored version N` | 404 `no_version`, 409 |
| `GET /docs/manifest` | R | `?area=claude\|all&content=0\|1` | `{rev, claudeRev, policy, parts, scopes:[{key,path}], files:[{path, version, sha256, size, generated, protected, scaffold?: true (version 1 written by the scaffold and never changed), pastShas?: string[] (area=claude: up to the last 20 version shas), content?: string (area=claude & content=1: text; content is left out once the response's content reaches 8 MB, and the client then GETs those files one by one)}], sops: {"<key>": {hash, markdown}}}` | — |
| `GET /docs/export` | R | `?path=` (a text file, or a folder: up to 50 markdown files as tabs, ordered by path) | `.docx` via `noteToDocx({title, content})` / `{title, tabs}`; `Content-Disposition: attachment; filename="<name>.docx"` | 404, 413 `too_many`, 415 `not_text` |
| `GET /docs/policy` | R | — | `DocsPolicy` (defaults filled in) | — |
| `PUT /docs/policy` | W | `{mode?, keepInRepo?, claudeInGit?, movedAdd?: string[], movedRemove?: string[]}` | `DocsPolicy` | 400 `bad_policy` |

**`baseVersion` on the wire:**

- `0` or absent means "create". Absent on an existing file gives 409 `version_conflict` with `code_hint: "pass baseVersion"`.
- The string `"current"` is **not** accepted over HTTP.

**After every mutation** the route calls `publish("docs", pid)` and the service bumps the revs.

### 5.2 Parts — `src/app/api/projects/[id]/parts/route.ts`

| Method | Scope | Request | Response |
|---|---|---|---|
| GET | R | — | `{parts: Part[], candidates: [{path, framework, manifest, key}], detectedAt, device}`. Candidates already confirmed, or with the same path as a part, are dropped. |
| PUT | W | `{candidates: [...]}` (≤ 30, from the agent) **or** `{confirm: [{key, path, framework}], remove?: [key]}` | as GET. 400 `bad_part` (bad key/path, or a duplicate key/path). 409 `exists` (key taken by a bench app with another path). |

### 5.3 Memory routes (same URLs and shapes; now backed by files)

- `GET/POST /api/projects/[id]/memory`: GET `?app=&deleted=1`, POST `{content, app?}`. The response is `MemoryEntry` with `id = file_uid`.
- `DELETE /api/memory/[id]` moves the entry to the bin.
- `POST /api/memory/[id]/revive` restores it.
- Ids may be `fu_…` or old ids (§4.3).

### 5.4 Agent and skill routes

| Method + path | Scope | Request | Response |
|---|---|---|---|
| `GET /api/agent/briefing` *(edit)* | R | adds `&cwd=<path relative to docs root>`. `app` wins if both are given. | adds `scope: {key, path} \| null`, `docs: {enabled: true, mode, claudeRev, rev, parts, policy, conflicts: string[] (paths under _conflicts/, ≤ 20)}`, `sopHash` (scope-aware). `text` adds the Docs section (§10.6). |
| `POST /api/agent/prompt` *(edit)* | W | unchanged, plus optional `cwd` | adds `sopHash`, scope-aware |
| `GET /api/agent/sop` *(new)* | R | `?project=&app=&cwd=&for=prompt\|fetch&host=&since=<sopHash>` | `text/plain; charset=utf-8`: the digest (§10.5). Header `x-phd-sop-hash`. With `for=fetch&since=<same hash>`: the one-line reminder. Never records feedback as seen. |
| `GET /api/skill` *(new)* | R | `?file=SKILL.md\|cloud\|list\|references/<name>.md` | `text/markdown; charset=utf-8` with `nosniff`. `list` returns JSON `{version, files}`. |
| `GET /api/skill/package.zip` *(new)* | R | — | a zip containing `the-phd-engineer/SKILL.md` and `the-phd-engineer/references/*.md` (no `books/`), `Content-Disposition: attachment; filename="the-phd-engineer-<version>.zip"`. Uses `zip()` from `lib/docx.ts`, now **exported**. |
| `ALL /api/docs/[id]` *(edit)* | — | — | 410 `gone` |

**Body limits.** Add `/^\/api\/projects\/[^/]+\/docs\/upload$/` to `UPLOAD_PATHS` in **both** `src/lib/auth/policy.ts` and `server/bodyGuard.cjs`; that file's rule says the two must be equal. Also add `/api/projects/p1/docs/upload` (32 MB) and `/api/projects/p1/docs/file` (JSON limit) to the path list in `test/secLimits2.test.ts`. Nothing else changes. `READ_POSTS` is untouched.

There is **no** server-side hook route. Web hooks call the same routes as `phd` (§8.3). The docs guard runs on the client only (§9.6).

---

## 6. Hosted MCP

### 6.1 New and changed tools (`src/app/api/mcp/tools.ts`)

**Removed:** `phd_list_docs`, `phd_add_doc`. **Added:** 10 tools. The count goes from 59 to **67**; update the `mcp.test.ts` count. All tools take `projectId` (an id or `#projN`). It is shown in bold below but is optional in the schema: when the connection URL has `?project=`, it defaults to that project. With neither, the handler fails with `projectId is required (this connection is not bound to a project)`.

| Tool | Scope | Input schema (JSON Schema properties; required in bold) | Description (exact first sentence) |
|---|---|---|---|
| `phd_docs_tree` | R | **projectId**, `under` string, `depth` int 1–16 (default 3) | "List the project's cloud docs (documentation and the .claude folders) as a tree." |
| `phd_docs_read` | R | **projectId**, **path**, `version` int, `from` int, `to` int | "Read one cloud doc with line numbers; pass from/to for a long file." |
| `phd_docs_search` | R | **projectId**, **q**, `mode` enum name\|content, `under` | "Find cloud docs by name, or by text inside them." |
| `phd_docs_history` | R | **projectId**, **path** | "List the saved versions of a cloud doc." |
| `phd_docs_write` | W | **projectId**, **path**, **content**, `baseVersion` int ≥ 0, `note` | "Create or replace a TEXT cloud doc (Markdown and other text). New file: omit baseVersion. Existing file: pass the version you read. For a small change use phd_docs_edit." |
| `phd_docs_edit` | W | **projectId**, **path**, **edits** array of {**oldText**, **newText**, replaceAll bool} (1–50), `baseVersion` | "Change part of a text cloud doc by exact text replacement." |
| `phd_docs_move` | W | **projectId**, **from**, **to** | "Rename or move a cloud doc or folder." |
| `phd_docs_delete` | W | **projectId**, **path** | "Move a cloud doc or folder to the dashboard's bin (it can be restored there)." |
| `phd_skill` | R | `file` string (default `SKILL.md`; `cloud`, `list`, `references/<name>.md`) | "Read The PhD Engineer skill from the dashboard: the full working protocol and its references." |
| `phd_sop` | R | **projectId**, `app`, `host` | "Get the project's SOP digest. Call it after you fetch any URL, and whenever you are unsure the SOP is in context." |

Every write tool description ends with: " Docs live in the dashboard, not in git — never commit documentation files." `phd_list_memory`, `phd_add_memory`, `phd_delete_memory` and `phd_revive_memory` keep their names and schemas, and their `app` argument now means the part key. Add to `phd_add_memory`'s description: " Saved as a file in <scope>/.claude/memory/."

**Exact text outputs:**

- **tree.** The header line is `{path or "/"} — {files} files, {size} of {quota} used`. Then indented lines:
  - folders: `{indent}{name}/`
  - files: `{indent}{name}  v{version} · {size} · {updatedAt date} {updatedBy}{ · generated}`
  - after 400 lines: `… {n} more — pass under: "<folder>"`
- **read.** The header is `{path} · v{version} · sha {sha8} · lines {from}–{to} of {total}`. Then lines formatted as `${String(n).padStart(6)}→${line}`, at most 2,000 lines or 60,000 characters. When cut off, the last line is `… cut at line {n}; read on with from: {n+1}`. For a binary: a raster image ≤ 1 MB returns `[{type: "text", text: header}, {type: "image", data: base64, mimeType}]`; anything else returns `{path} is {contentType}, {size}. Open it in the dashboard: {origin}/projects/{ref}?tab=docs&path={enc}, or on a linked machine run: phd docs pull "{path}"`.
- **write / edit.**
  - Success: `Saved {path} as version {v} ({size}, sha {sha8}).`, plus ` The dashboard rewrote its managed block; read it again before your next edit.` when `normalized`, plus any warnings.
  - Conflict, returned as an error (`isError: true`): `Not saved: {path} changed since version {base} — it is version {v} now ({by}, {at} UTC). Read it again with phd_docs_read, then retry with baseVersion {v}.`
- **delete.** `Moved {path} to the bin ({n} item(s)). Restore it from the dashboard's Bin.`
- **move.** `Moved {from} to {to} ({n} item(s)).`
- **skill.** The first line is `The PhD Engineer skill v{version} (from {origin})`, followed by the file text.
- **sop.** The digest (§10.5).

### 6.2 `src/lib/mcp/rpc.ts`

1. **Content blocks.** A handler may return `{content: Block[]}` in place of a string. Blocks are passed through, and the 60,000-character cap is applied to text blocks only.
2. **`afterTool` hook.** The option `afterTool?: (name, args, result, ctx) => Promise<Block | null>` appends the returned block last.
3. **Per-request instructions.** `initialize` takes `instructions` per request from the route.
4. **Prompts.** `prompts/list` returns one prompt:

   ```json
   {
     "name": "the-phd-engineer",
     "description": "Work on a project with The PhD Engineer skill: loads the cloud skill and the project's brief.",
     "arguments": [{ "name": "project", "required": false }]
   }
   ```

   `prompts/get` returns `messages: [{role: "user", content: {type: "text", text: bundle.cloudSkill + "\n\n---\n\n" + briefing.text}}]`. The brief part is added when a project is given or bound.

5. `resources/list` stays empty.

### 6.3 `src/app/api/mcp/route.ts`

- **`?project=<id|ref>`.** If present, resolve it (404 JSON-RPC error if unknown). It binds the project. When the bound project changes, the instructions are `MCP_INSTRUCTIONS + "\n\n" + bound`, where `bound` is:

  ```text
  This connection is bound to project {name} (#{ref}). Before anything else call phd_briefing (it returns the SOP, open cards and memory) and follow the SOP for every change. After you fetch any URL, call phd_sop. Documentation lives in this dashboard (phd_docs_*), never in git. The full working protocol: phd_skill.
  SOP:
  {sopBlock(steps, 4000)}
  ```

- **Session id.** On `initialize`, set the response header `Mcp-Session-Id: ms_<22 chars base64url random>` and add `Mcp-Session-Id` to `Access-Control-Expose-Headers`. Read `mcp-session-id` from the request (already allowed by CORS). The server stays stateless and never refuses a missing or unknown id.
- **`MCP_INSTRUCTIONS`** gains two lines (exact):
  - `"Documentation lives in this dashboard, not in git: read and write it with phd_docs_tree / phd_docs_read / phd_docs_write / phd_docs_edit. Every project keeps a .claude folder (CLAUDE.md, memory/, skills/) at its root and in each sub-project; their master copy is here."`
  - `"After you fetch any URL (web fetch, web search, curl), call phd_sop for the project and follow it. phd_skill returns the full PhD Engineer skill."`

### 6.4 SOP footer — `src/lib/mcp/footer.ts`

`afterTool` adds a footer block when all four of these hold:

- (a) the call has a project (from args or binding)
- (b) the tool is not `phd_briefing`, `phd_project_context`, `phd_sop`, `phd_skill` or `phd_health`
- (c) the state says "due"
- (d) the result is not an error

**State.** The state document is `AGENT_STATE/m<sha256(sessionKey + "\0" + pid).slice(0, 40)>` with fields `{sopHash, shownAt, expiresAt}`. TTL is 24 h, so the existing TTL collection applies.

- `sessionKey` is `Mcp-Session-Id` if present; otherwise `principalId + ":" + (clientId ?? "-")`.
- **Due** means: no state, or `sopHash` differs, or `now − shownAt ≥ 45 min`.
- The state is read on every call. It is written **only** when the footer is shown, and also when `phd_briefing`, `phd_project_context` or `phd_sop` return the SOP (that marks it as shown).
- Read-scope callers write this state as a **documented exception**: it is ephemeral delivery state, not project data. Note it in `api/mcp/README.md`.

**Footer text.** `\n---\n` followed by the digest (§10.5) with `for=prompt`.

### 6.5 Local stdio proxy (`the-phd-engineer/lib/mcp.mjs`)

- Keep the `Mcp-Session-Id` from the dashboard's `initialize` response and send it on every later POST.
- Append `?project=<linked project id>` when the working folder is linked.
- `LOCAL_TOOLS` gains `phd_docs_push` and `phd_docs_pull` (§9.2), giving 3 + 2.

---

## 7. How the SOP reaches Claude everywhere

| Moment | Local Claude Code + `phd` | Claude Code on the web | claude.ai + connector | Other MCP clients (`phd mcp` stdio) |
|---|---|---|---|---|
| Files loaded at start | root `.claude/CLAUDE.md` imports `.phd/SOP.md`; each part's `CLAUDE.md` shim imports `.claude/CLAUDE.md`, which imports `<part>/.phd/SOP.md` | the same files, committed in the clone | — | — |
| Session start, resume, after compaction | SessionStart hook: full brief (unchanged path) plus the Docs section | SessionStart cloud hook: the same brief from `/api/agent/briefing` | `initialize` instructions with the bound SOP (≤ 4,000 chars) plus the "call `phd_briefing` first" rule | the same as claude.ai, through the proxy |
| Every prompt | UserPromptSubmit digest (unchanged) | UserPromptSubmit cloud hook: the same digest from `/api/agent/prompt` | the footer on the first dashboard tool call, then on hash change or every 45 min | the footer |
| **Every URL fetch** (WebFetch, WebSearch, `curl`/`wget`/URL in Bash, MCP fetch/navigate tools) | PostToolUse hook: the full fetch digest when it is due (first fetch, SOP hash changed, or ≥ 15 min), otherwise the one-line reminder. **Every fetch gets one of the two.** | PostToolUse cloud hook: the same | claude.ai's own fetch cannot be hooked. The instructions, the skill text and the `phd_sop` description tell Claude to call `phd_sop` after any fetch; the footer covers dashboard calls. | the same as claude.ai |
| Every dashboard tool result | — (the `phd` hooks cover it) | the footer, when due | the footer, when due | the footer, when due |
| The skill itself | user-level skill `the-phd-engineer` (from `phd setup`) | committed `.claude/skills/the-phd-engineer-cloud/SKILL.md` + `phd_skill` | uploaded skill zip, or the `the-phd-engineer` MCP prompt, + `phd_skill` | `phd_skill` |

---

## 8. Cloud sessions

### 8.1 What `phd link` commits for web sessions

`phd link` writes these by default. `--no-cloud` skips them. When run on a terminal (TTY), it asks first: "Make this repository work in Claude Code on the web? [Y/n]". Every write goes through `fileState()`: a symbolic link is never written through, and a file that cannot be written gets printed hand instructions instead.

| File | Content | Removed by |
|---|---|---|
| `.mcp.json` | merges the key `mcpServers["phd-cloud"] = {"type": "http", "url": "<dashboard>/api/mcp?project=<projectId>"}`. Other keys are untouched. **No token, no headers.** | `phd link --unlink` (the key only) |
| `.claude/settings.json` | merges the four hook entries in §8.2, each command ending in ` # phd-cloud` | `--unlink` (entries whose command contains `# phd-cloud`) |
| `.phd/cloud-hook.mjs` | generated from `the-phd-engineer/templates/cloud-hook.mjs` (§8.3) | `--unlink` |
| `.phd/.gitignore` | `docs/`, `state/` and `*.tmp`, one per line, after the header `# managed by phd` | `--unlink` |
| `.claude/settings.local.json` (**not committed**) | merges `"disabledMcpjsonServers": ["phd-cloud"]`, so a dev machine never loads the web entry | `--unlink` |
| root `.gitignore` | a block between `# phd:begin — managed by phd` and `# phd:end` holding `.claude/settings.local.json`, the `policy.moved` paths, and, when `claudeInGit` is false, the three `**/.claude/` patterns `CLAUDE.md`, `memory/`, `skills/` | `--unlink` |

`phd docs sync` regenerates `.phd/cloud-hook.mjs` when its first-line version stamp differs from the agent's version.

### 8.2 Hook entries in `.claude/settings.json` (exact)

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "timeout": 20,
      "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] && node \"$CLAUDE_PROJECT_DIR/.phd/cloud-hook.mjs\" SessionStart || true # phd-cloud" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "timeout": 8,
      "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] && node \"$CLAUDE_PROJECT_DIR/.phd/cloud-hook.mjs\" UserPromptSubmit || true # phd-cloud" }] }],
    "PreToolUse": [{ "matcher": "Write|Edit|MultiEdit|NotebookEdit", "hooks": [{ "type": "command", "timeout": 5,
      "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] && node \"$CLAUDE_PROJECT_DIR/.phd/cloud-hook.mjs\" PreToolUse || true # phd-cloud" }] }],
    "PostToolUse": [{ "matcher": "WebFetch|WebSearch|Bash|mcp__.*(fetch|navigate|browse).*|mcp__phd-cloud__phd_docs_(write|edit|move|delete)", "hooks": [{ "type": "command", "timeout": 8,
      "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] && node \"$CLAUDE_PROJECT_DIR/.phd/cloud-hook.mjs\" PostToolUse || true # phd-cloud" }] }]
  }
}
```

On a dev machine, `CLAUDE_CODE_REMOTE` is unset, so each entry does nothing and exits 0. The user-level `phd` hooks do the work there.

### 8.3 `.phd/cloud-hook.mjs` — the web hook script

- **Generation.** `phd link` builds the script from `templates/cloud-hook.mjs`. It substitutes the constants `DASHBOARD` (origin), `PROJECT` (id) and `VERSION`. It then **inlines** the pure modules `lib/docsGuard.mjs` and `lib/claudePaths.mjs`, with `export ` stripped, at the marker `/* @inline */`. The result is one file with no imports beyond `node:` built-ins, at most 600 lines.
- **First line:** `// phd cloud hook v{VERSION} — generated by phd link; do not edit. Runs only when CLAUDE_CODE_REMOTE=true.`
- **HTTP goes through `curl` only**, called as `execFileSync("curl", [...args])` with an argument array (no shell). Node `fetch` does not work through the web proxy.
  - The arguments are `-sS --max-time <t> -H "x-phd-client: phd-cloud/<VERSION>" -w "\n%{http_code}"` plus the method and body (`--data-binary @-`, with `input` set to the body).
  - The status code is parsed from the last line.
  - The proxy adds `Authorization: Bearer …` for the dashboard host from the environment's network secret. **The script never reads, prints or stores a credential.**
- **Common steps:**
  1. Exit 0 unless `CLAUDE_CODE_REMOTE === "true"`.
  2. Read stdin, at most 1 MB, and parse it as JSON. On failure, exit 0.
  3. `root = CLAUDE_PROJECT_DIR`. The docs root is the folder of `.phd.json`, found by walking up from `input.cwd` and stopping at `root`. If no `.phd.json` is found, exit 0.
  4. State lives in `<docs root>/.phd/state/cloud.json` (git-ignored): `{reachable, sopHash, digest, lastFullAt, policy, scopes, at}`.

**Events:**

| Event | What it does | Prints |
|---|---|---|
| SessionStart | 1. `GET /api/agent/briefing?project&cwd&session&event=<start\|resume\|compact>` (10 s). 2. `GET /api/projects/<id>/docs/manifest?area=claude&content=1` (8 s). 3. For each managed `.claude` file in the manifest whose scope folder exists in the checkout: local missing → write it; local sha = cloud sha → skip; local sha ∈ `pastShas` (a stale committed copy) → overwrite; otherwise → leave it and add it to the "differs" list. 4. Write `<scope>/.phd/SOP.md` from `sops`. 5. Save the state. Each write first re-checks the path against `claudePaths` (or the exact `<scope>/.phd/SOP.md` path), checks with `lstat` that no part of the path below the docs root is a symbolic link, and writes to a temp file with flag `"wx"` and then renames it. At most 200 files per run. | `{"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": brief.text + notes}}`. `notes` lists `Updated from the dashboard: …` and `Differs from the dashboard (the dashboard copy is the master): …`. If the dashboard is unreachable or returns 401/403, it prints the fallback (§10.7) followed by `.phd/SOP.md` (≤ 6,000 chars) and sets `reachable: false`. |
| UserPromptSubmit | `POST /api/agent/prompt {projectId, sessionId, prompt (≤ 8,000), cwd}` (6 s). Saves `digest` and `sopHash` to the state. | `additionalContext: digest`. On failure: `[PhD Engineer] (offline) ` + the first 600 chars of the cached digest. |
| PreToolUse | `decide(relPath, tool, exists, state.policy, state.scopes, "web", state.reachable)` from `docsGuard` (§9.6). No network. | On deny: `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "<message>"}}`. On allow: nothing. |
| PostToolUse, fetch tools | `fetchHost(input)` (§9.5). If it returns null, print nothing. If `now − lastFullAt < 15 min`, print the one-liner made locally. Otherwise call `GET /api/agent/sop?project&cwd&for=fetch&host&since=<sopHash>` (4 s); on failure, use the cached digest. | `{"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "<digest or one-liner>"}}` |
| PostToolUse, `mcp__phd-cloud__phd_docs_*` | When `tool_input.path`, `from` or `to` is a managed `.claude` path in an existing scope: `GET docs/file?path=` and write the file, or delete the local copy if the result is 404 for a delete or a move source. | nothing |

If curl is missing, the script behaves as "unreachable".

### 8.4 Credentials for web sessions

The token reaches the session only through the environment's network secret. It is never in the repository and never in chat. The Connect page (§11.4) walks the person through these steps:

1. In the dashboard, go to **Access → Tokens → New token**. Name it `cloud: <environment name>`, give it scope **write**, and set it to expire in 90 days. This uses the existing `POST /api/access/tokens`. The token is shown once.
2. In Claude Code on the web, open the environment's settings and add a **network secret** with these values: host = the dashboard host, header `Authorization`, prefix `Bearer`, value = the token. Saving a secret for a host also allows that host.
3. Start a session. The SessionStart hook prints the brief. If it fails, the fallback text says exactly what is missing.

The skill text tells Claude this: "never ask for the token in chat; if your tools include `request_credential`, call it with host = the dashboard host; otherwise ask the person to add the network secret". This follows the organisation rule: no credentials in chats.

**Dev machines.** `.claude/settings.local.json` holds `disabledMcpjsonServers: ["phd-cloud"]`, written by `phd link`. `phd setup` writes it again for every known link. `phd doctor` warns if it is missing while `.mcp.json` has `phd-cloud`.

### 8.5 claude.ai

The Connect page lists three steps:

1. **Connector.** Settings → Connectors → Add custom connector. URL: `<dashboard>/api/mcp?project=<id>`, with a Copy button. Sign-in uses the existing OAuth 2.1 flow with DCR and PKCE. The connection is then bound to the project (§6.3).
2. **Skill.** Download `the-phd-engineer-<version>.zip` (`/api/skill/package.zip`) and upload it under Settings → Capabilities → Skills. The page shows the current version and the note "upload again when the version changes".
3. **Prompt.** In a chat, attach the `the-phd-engineer` prompt from the connector's menu to load the cloud skill and the brief in one step.

### 8.6 The skill bundle and versions

- `scripts/sync-skill.mjs` (dashboard; also exposed as `npm run sync-skill`) reads these files and writes `src/lib/skill/bundle.generated.ts`, which exports `{version, skill, cloudSkill, references: Record<name, text>}`:
  - `../the-phd-engineer/SKILL.md`
  - `../the-phd-engineer/cloud/SKILL.md`
  - `../the-phd-engineer/references/*.md`
  - `../the-phd-engineer/package.json` (for the version)
- `src/lib/skill/index.ts` exposes `skillFile(name)` and `skillZip()`.
- `test/skillBundle.test.ts` re-runs the generator in memory and fails if the output differs. It is skipped when `../the-phd-engineer` is absent.
- The version moves to **0.3.0** in `the-phd-engineer/package.json`, `.claude-plugin/plugin.json`, the `version:` line in the SKILL.md front matter, and `cloud/SKILL.md`.

---

## 9. Agent (`the-phd-engineer/`)

### 9.1 Commands (`bin/cli.mjs` help + `lib/commands/docs.mjs`, `lib/commands/parts.mjs`)

All commands take `--json`. They work from any folder inside a linked checkout. Paths are cloud docs paths unless marked "local".

| Command | Does |
|---|---|
| `phd docs ls [path] [--depth N]` | Prints the tree, as in the MCP output. |
| `phd docs cat <path> [--version N]` | Writes the bytes to stdout. |
| `phd docs pull [<path>…\|--all]` | Saves read-only copies to `.phd/docs/<path>`, git-ignored, mode 0444. |
| `phd docs push <local file\|dir> [<cloud path>] [--base N] [--note "…"] [--recursive]` | Uploads. Text up to 2 MB goes as JSON `PUT file`; anything else uses the raw `upload`. Without `--base`, an existing file is re-read and its version is used **only if its sha equals the base sha recorded for this local path in state**; otherwise it stops with the conflict text. |
| `phd docs mv <from> <to>` | Moves a file or folder in the cloud docs. |
| `phd docs rm <path>` | Moves a file or folder to the bin. |
| `phd docs search <q> [--content]` | Searches by name, or by text with `--content`. |
| `phd docs migrate [--yes] [--relocate] [--include <glob>…] [--history]` | §9.4. |
| `phd docs keep <glob>… [--remove]` | Edits `policy.keepInRepo`. |
| `phd docs sync` | Runs the `.claude` sync (§9.3) and refreshes the cloud wiring files. |
| `phd docs status` | Shows policy, scopes, the last sync, conflicts, and local `.claude` changes not yet pushed. |
| `phd parts [--detect] [--confirm key=path[:framework]…] [--remove key…]` | Lists parts and candidates. `--detect` runs `detectParts` and PUTs the candidates. |
| `phd link` *(edit)* | After linking: (1) detect parts and confirm them (on a TTY, prompt `Found sub-projects: frontend/ (Next.js), backend/ (Node.js). Give each its own .claude folder? [Y/n/e]`; otherwise store candidates only); (2) write the cloud wiring (§8.1); (3) run the first `.claude` sync; (4) if tracked docs exist, print the `phd docs migrate` dry-run summary; (5) print the files to commit. |
| `phd link --unlink` *(edit)* | Also removes the wiring. It **never** deletes `.claude` files. |

**`detectParts(root)`** lives in `lib/parts.mjs`:

- It walks folders at depth 1–3. It skips `.git`, `node_modules`, `vendor`, `dist`, `build`, `target`, `.venv`, `venv`, `.next`, `out`, `coverage`, every folder whose name starts with `.`, and links (it uses `lstat` and never follows them).
- A folder becomes a candidate if it holds any of: `package.json`, `pyproject.toml`, `setup.py`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `composer.json`, `Gemfile`, `pubspec.yaml`, `*.csproj`, or `hooks.py` + `modules.txt` (a Frappe app).
- The framework comes from the existing `detectFramework(dir)`.
- A folder that is itself only a workspace root (a `package.json` with `workspaces`) is skipped, but its children are still checked.
- At most 30 candidates; the key comes from the rule in §3.

### 9.2 Local MCP tools (`lib/mcp.mjs` `LOCAL_TOOLS`)

| Tool | Input | Does |
|---|---|---|
| `phd_docs_push` | **file** (local path inside the linked root), `path` (cloud path; default = the same relative path), `baseVersion`, `note` | Reads the local file through `fileState()`. Links that leave the checkout and non-regular files are refused. Uploads as `phd docs push` does. Returns the write tool text (§6.1). |
| `phd_docs_pull` | **path** | Writes a read-only copy to `.phd/docs/<path>` and returns its local path, for tools that need a file on disk (a `.docx`, a `.pdf`). |

### 9.3 `.claude` sync — `lib/claudeSync.mjs` + `lib/claudePaths.mjs`

**`claudePaths.mjs`** is pure, with no imports. It exports:

- `isManagedClaudePath(rel, scopes)`: the shapes from §2.3 rule 6, case-insensitive
- `isGenerated(rel, scopes)` and `scopeOf(rel, scopes)`
- `pullDecision(localSha, cloudFile)`

**`syncClaude({api, root, projectId, device})`** runs:

1. Read the manifest (`area=claude&content=1`) and the base map in state, `links[root].claudeBase = {path: {sha, version}}`.
2. List local managed files for every scope whose folder exists and is not read-only. Use `fileState`: only `"file"` is read, and a scope whose `.claude` is a link is skipped with a warning.
3. For each path in the union, apply this table:

| Local | Cloud | Base | Action |
|---|---|---|---|
| missing | present | none | write the local file; base = cloud |
| missing | present | present | **re-create** the local file (deletes in a checkout never reach the cloud); print `restored <path> from the dashboard — delete it in the dashboard to remove it` |
| = cloud sha | present | any | base = cloud |
| ∈ cloud `pastShas`, and (= base sha or no base) | present | — | stale copy: overwrite the local file; base = cloud |
| ≠ base sha | version = base version | present | push: `PUT` with `baseVersion = base.version`. If the response is `normalized`, write `content` back. Base = result. |
| present | present, **untouched scaffold** (manifest `scaffold: true`) | none | **adopt the local file**: `PUT` with `baseVersion = 1`. The server adds the block; write the normalised content back. This is the first-link case. |
| present | missing | none | create: `PUT` with `baseVersion = 0`. On 409 `exists`, treat it as a conflict. |
| = base sha | missing | present | deleted in the cloud: delete the local file |
| ≠ base sha | missing | present | conflict (below), then delete the local file |
| ≠ base sha | version ≠ base version, and ≠ local | present | **conflict** |
| generated file, ≠ cloud | — | — | conflict copy if ≠ base, then write the cloud copy |

**Conflict handling:**

- Upload the local text to `_conflicts/<path>.<device-name-slug>-<yyyymmddHHMMss>` (create).
- Write the cloud copy locally and set base = cloud.
- Print the conflict path. The brief's `docs.conflicts` lists it until the person deletes it.

**Writes and limits:**

- Writes use `writeAtomic` (temp file with `"wx"`, then rename) after `fileState` says `"file"` or `"absent"`.
- At most 300 files per run.
- Push uses concurrency 4.

**When sync runs:**

- `phd link`
- the SessionStart worker, when the brief's `claudeRev` differs from `links[root].claudeRev`. It runs **inline** within the hook budget when the root `.claude/CLAUDE.md` is missing on disk.
- Stop, through the worker, throttled to 60 s per root
- SessionEnd, through the worker
- `phd docs sync`

**Part shims.** For each part (whether its `.claude/CLAUDE.md` loads natively is spike S1), sync keeps a marked block in `<part>/CLAUDE.md`:

```markdown
<!-- phd:part:begin — managed by phd; keeps this sub-project's .claude/CLAUDE.md loaded. -->
@.claude/CLAUDE.md
<!-- phd:part:end -->
```

- The file is created if absent.
- The shim is removed by `--unlink`, and when spike S1 proves that native loading works: the flag `PART_SHIM = false` in `claudePaths.mjs`.
- **Root CLAUDE.md:** once root `.claude/CLAUDE.md` exists with the `phd:cloud` block, `sop.mjs` `ensureImport` stops adding the old `<!-- phd:begin -->` SOP block and **removes** it from root `CLAUDE.md` with the existing `removeImport`. This avoids a duplicate import.

### 9.4 `phd docs migrate` (repository docs → cloud)

1. **Dry run** (the default). List candidates: tracked files (`git ls-files`) for which `docsGuard.isDoc(rel)` is true and that do **not** match the keep list. Print the count, total size, the largest files, and the destination `same path`. With `--history`, also print the size of doc blobs in history (`git rev-list --objects --all` + `git cat-file --batch-check`) and the warning: "History is not rewritten; these blobs still count toward the repository size. Use git filter-repo yourself if you need them gone."
2. **`--yes`**: upload with concurrency 4. Create with `baseVersion 0`. If the path exists in the cloud with the same sha, skip it; with a different sha, upload to `_conflicts/`. Each upload is verified by `GET docs/file` sha (text) or `raw` ETag.
3. For each verified file, run `git rm --cached -- <file>` (in batches of 100). **The file stays on disk.**
4. Add the paths to the root `.gitignore` block, `PUT /docs/policy {movedAdd}`, and record the result in `.phd/state/migrate.json`.
5. **`--relocate`**: move the local files into `.phd/docs/<path>` (read-only). Without it, they stay where they are, now ignored. No file is ever deleted.
6. Print: `Moved N files (X MB) to the dashboard. Commit the change: git commit -m "Move documentation to The PhD Engineer dashboard"`.

### 9.5 Local hooks (`lib/hooks.mjs`, `lib/settings.mjs`, `hooks/hooks.json`)

**Settings.** `settings.mjs` replaces `HOOK_EVENTS` with:

```js
export const HOOKS = [
  { event: "SessionStart" }, { event: "UserPromptSubmit" }, { event: "PreCompact" }, { event: "Stop" }, { event: "SessionEnd" },
  { event: "PreToolUse", matcher: "Write|Edit|MultiEdit|NotebookEdit" },
  { event: "PostToolUse", matcher: "WebFetch|WebSearch|Bash|mcp__.*(fetch|navigate|browse).*" },
];
```

- `mergeHooks`, `removeHooks` and `hooksStatus` handle the matcher. The `--phd-managed` mark is unchanged.
- `hooks/hooks.json` (the plugin form) gets the same two new entries.

**Handlers:**

- **PreToolUse** makes **no network call**. It reads `links[root].docs = {policy, scopes, at}` from state (refreshed on every SessionStart from the brief's `docs`) and calls `decide(rel, tool, exists, policy, scopes, "local", true)`. On deny it prints the JSON from §8.3. It must finish in < 300 ms.
- **PostToolUse** runs only when `fetchHost(input)` returns a value:
  - **WebFetch**: the host of `tool_input.url`.
  - **WebSearch**: `"web search"`.
  - **Bash**: requires `tool_input.command` to match `/\b(curl|wget|xh|http|httpie|Invoke-WebRequest|iwr)\b|https?:\/\//`; the host is the first `https?://([^/\s"'?#]+)`.
  - **`mcp__*` fetch/navigate tools**: the host of `tool_input.url`.
  - The host must match `/^[a-z0-9.-]{1,253}$/i`; otherwise it is `"a URL"`.
  - It then follows the §8.3 logic, using `/api/agent/sop` through `api.mjs` (budget 2.5 s) and state `sessions[sessionId].fetch = {lastFullAt, sopHash}`.
- **SessionStart** also sends `cwd` (relative to the docs root) and saves `brief.docs` to state. It detaches the sync when `claudeRev` changed and writes every scope's `.phd/SOP.md` from the manifest `sops` (through the worker).
- **Stop and SessionEnd** workers also run `syncClaude` (throttled).

### 9.6 The docs guard — `lib/docsGuard.mjs` (pure, no imports; inlined into the web script)

```js
export const DOC_EXT = ["md","mdx","markdown","rst","adoc","asciidoc","docx","doc","pdf","odt","rtf","pptx"];
export const IMAGE_EXT = ["png","jpg","jpeg","gif","webp","svg","avif"];
export const DOC_DIRS = ["docs","doc","documentation","adr","adrs","design-docs","research","wiki","screenshots"];
export const KEEP_DEFAULTS = ["**/README.md","**/CLAUDE.md","**/AGENTS.md","**/SKILL.md","CHANGELOG.md","**/CHANGELOG.md",
  "LICENSE*","CONTRIBUTING.md","SECURITY.md","CODE_OF_CONDUCT.md",".github/**","**/.changeset/*.md"];
export function isDoc(rel) // ext ∈ DOC_EXT, or (any segment ∈ DOC_DIRS and ext ∈ DOC_EXT ∪ IMAGE_EXT)
export function globMatch(glob, rel) // gitignore-like: no "/" → basename at any depth; "*" no slash; "**" any; "?" one char; case-insensitive
export function decide(rel, tool, exists, policy, scopes, where /* "local"|"web" */, reachable)
  // → { allow: true } | { allow: false, code, message }
```

`rel` here is the path relative to the docs root. **`decide` order** (the first rule that matches wins):

1. no policy, `mode === "repo"`, or env `PHD_DOCS_GUARD=off` (the caller passes `policy = null`) → allow
2. `rel` is outside the docs root (`..` prefix or absolute) → allow
3. a segment `.phd` → deny `phd_owned`
4. a `.claude` segment:
   - `isGenerated` → deny `generated`
   - else `isManagedClaudePath` → local: allow; web: deny `claude_cloud` if `reachable`, else allow
   - else → allow
5. matches `KEEP_DEFAULTS ∪ policy.keepInRepo` → allow
6. `!isDoc(rel)` → allow
7. matches `policy.moved` → deny `moved`
8. `exists` → allow
9. `tool === "Write"` → deny `new_doc`
10. otherwise → allow

`test/fixtures/docs-guard.json` (owned by G3) holds the constants plus at least 50 cases `{rel, tool, exists, policy, where, reachable, allow, code?}`. The dashboard does **not** run the guard. It only validates policy globs in `PUT /docs/policy`: each is ≤ 200 characters, uses the character set `[A-Za-z0-9._\-/*?@+ ]`, has no `..`, and does not start with `/`.

Messages are in §10.8.

### 9.7 `phd doctor` additions (`lib/commands/status.mjs`)

Each check prints one line, `ok`, `warn` or `fail`, plus the exact fix:

1. Tracked docs exist that are not in the keep list → `phd docs migrate`.
2. Tracked files of 50 MB or more → warn; 100 MB or more → fail ("GitHub refuses pushes with files over 100 MB").
3. `--history`: total size of doc blobs in history.
4. `_conflicts/` entries exist in the cloud.
5. Cloud wiring is consistent: `.mcp.json` `phd-cloud` URL = the linked dashboard plus project; the hooks are present; the `.phd/cloud-hook.mjs` version = the agent version; `settings.local.json` disables `phd-cloud`.
6. Skill version: user-level skill vs the agent vs `GET /api/skill?file=list`.
7. Unconfirmed part candidates → `phd parts`.
8. The guard hooks (PreToolUse/PostToolUse) are installed → `phd setup`.
9. Each scope's `.claude` is a real folder, not a link.

### 9.8 What `phd` may write inside a project (replace the rule in `lib/README.md`)

> **RULE:** inside a project, `phd` writes only:
> - `.phd.json`
> - `.phd/**` (the SOP files, `cloud-hook.mjs`, `.gitignore`, `state/`, `docs/`)
> - its marked blocks in `CLAUDE.md` files (`phd:begin` and `phd:part`) and in the root `.gitignore`
> - the managed `.claude/CLAUDE.md`, `.claude/memory/**` and `.claude/skills/**` mirrors of confirmed scopes
> - the `phd-cloud` key in `.mcp.json`
> - hook entries marked `# phd-cloud` in `.claude/settings.json`
> - `disabledMcpjsonServers` in `.claude/settings.local.json`
>
> Every write goes through `fileState()`. A link is never written through.

### 9.9 `lib/api.mjs` (edit; rebase on the security work)

- Every request sends `x-phd-client: phd/<agentVersion()>`.
- Add the option `rawBody: Buffer` with `contentType`: send the bytes as they are, without JSON encoding. It is used for `POST /docs/upload` and sets `x-content-sha256`.
- Add the option `text: true`: return the response text (for `/api/agent/sop`).

---

## 10. Exact texts

### 10.1 `the-phd-engineer/SKILL.md` front matter (G3)

The `name` stays the same. Add `version: 0.3.0` after `name:`. In `description`, replace the sentence fragment "and treat documentation (folder/component `.md`, injected guidance, user & dev `.docx`, skills, memory) as part of the deliverable when the work is done;" with:

```text
and treat documentation as part of the deliverable when the work is done —
  documentation lives in the dashboard's cloud docs (never committed: git
  refuses pushes over 100 MB), and every project keeps a `.claude` folder
  (CLAUDE.md, memory/, skills/) at its root and in each sub-project;
```

Append this sentence to the end of the description: `Also use it in Claude Code on the web and on claude.ai when the PhD Engineer dashboard is connected (its phd_* tools are available).`

The whole SKILL.md must stay under 128 KB, and `test/skill.test.mjs` asserts that.

### 10.2 SKILL.md §3 — replace lines from "## 3 — When work is done" up to (not including) "### Write it so a person actually wants to read it"

```markdown
## 3 — When work is done (documentation is part of the deliverable)

The change isn't done when the code runs — it's done when the system still explains itself. **Documentation lives in the dashboard's cloud docs, not in the repository**: git hosts refuse pushes over 100 MB, binary docs bloat history forever, and the dashboard keeps versions, search and a bin. Produce, in proportion to what actually changed:

1. **Component + folder docs (`.md`).** A short `README.md` overview stays next to the code in each folder (it is on the keep list). Every non-trivial component gets its in-depth `.md` in the cloud docs at `<scope>/docs/dev/<component>.md` — write it with `phd_docs_write`, change it with `phd_docs_edit`, read it with `phd_docs_read` (on a linked machine also `phd docs push`). Create if missing, update if behavior changed.
2. **Injected code guidance.** Leave `>>> WHY / RESTRICTION / RULE` comments at the load-bearing spots you created or touched (permission logic, whitelist boundaries, patches, race-safety) so the intent survives the next edit — and cross-reference the connected components' directories where the coupling lives.
3. **User & dev documentation (`.docx`).** In the cloud docs, never in git: the feature-wise user guide and the roles-&-permissions doc under `docs/user/`, developer documentation under `docs/dev/`. Upload a `.docx` with `phd_docs_push` / `phd docs push`, or write Markdown with `phd_docs_write` and export it as `.docx` from the dashboard. Screenshots and diagrams go next to the doc that shows them (`docs/user/images/…`).
4. **ADR for any hard-to-reverse decision.** If you chose something code can't express and can't cheaply undo (a schema shape, a boundary, a sync/async split), record a short **Architecture Decision Record** — *context → decision → consequences* — at `docs/adr/NNNN-<slug>.md` in the cloud docs.
5. **Skills + memory — the `.claude` folders, always kept.** Every project has a `.claude` folder at its root **and one in each sub-project, down to each micro project** — a Next.js `frontend/` and a Node.js `backend/` give three: `.claude/`, `frontend/.claude/`, `backend/.claude/`. Each holds exactly `CLAUDE.md` (instructions for that scope), `memory/` (one file per fact; `MEMORY.md` is the generated index) and `skills/` (project skills). Never delete or move a `.claude` folder, and never edit the managed block at the top of its `CLAUDE.md`. Their master copy is in the dashboard; the repository holds a mirror that `phd` keeps in step. Update or create the relevant **project skill** when the contract changed, and add **memory** (`phd_add_memory`, with `app` = the sub-project key) for anything non-derivable.

| What | Where it lives |
|---|---|
| Code, config, tests, folder `README.md`, `CHANGELOG.md`, `LICENSE` | the repository |
| Component docs, ADRs, user/dev guides, `.docx` / `.pdf` / `.pptx`, screenshots, diagrams | the dashboard's cloud docs (`phd_docs_*`) |
| `.claude/CLAUDE.md`, `.claude/memory/`, `.claude/skills/` (root and every sub-project) | master in the dashboard, mirror in the repository |
| `.claude/settings.json`, `.mcp.json`, `.phd.json` | the repository only |

If a hook refuses a write with "documentation lives in the dashboard", do what it says: save it with `phd_docs_write`. If the file really must be in git (a README the build reads), ask the person to keep it (`phd docs keep <path>`, or Docs → Settings in the dashboard).

**SOP guardrails.** Don't document what the code already makes obvious. Keep memory to non-derivable facts (and write absolute dates, not "today"). One skill/memory file per concept — update it, don't duplicate it.
```

### 10.3 SKILL.md — edits in "Working through the dashboard"

**(a)** In the bullet "**You are already connected — never ask for, paste or print a token.**", append:

```markdown
 In a **cloud session** (Claude Code on the web, or claude.ai) there is no `phd` and no token on disk: the dashboard is reached through the `phd-cloud` MCP server (web) or the connector (claude.ai), authorised by the environment's network secret or OAuth. If it does not answer, never ask for the token in chat — if your tools include `request_credential`, call it for the dashboard host; otherwise tell the person to add a network secret for that host in the environment settings (header `Authorization`, prefix `Bearer`, a dashboard token with write scope).
```

**(b)** In "How the SOP reaches you", change "pushed into your context" items to this list (items 1–3 keep their existing words, apart from the edits shown):

```markdown
1. **`.claude/CLAUDE.md` imports `.phd/SOP.md`** — in every scope (the root and each sub-project), written by `phd` from the dashboard and committed, so it is in context on every machine and in every cloud session. Never edit `.phd/SOP.md` or the managed blocks; change the SOP in the dashboard (`phd_add_sop` / `phd_update_sop`).
2. **At session start** … *(unchanged)*
3. **On every prompt** … *(unchanged)*
4. **After every URL you fetch** (web fetch, web search, `curl`/`wget`, a browser tool) a hook adds the SOP again — the full digest when it changed or has not been shown for 15 minutes, otherwise a one-line reminder. On claude.ai, where no hook can run, **call `phd_sop` yourself after every fetch.**
5. **On dashboard tool results** a short SOP footer appears now and then (first call, after a change, every 45 minutes).
```

**(c)** After "**Open cold with one call:** …", add this new subsection:

```markdown
### In a cloud session (Claude Code on the web, claude.ai)

- **Identify the project first.** Claude Code on the web: the repository's `.claude/skills/the-phd-engineer-cloud/` skill and the `phd-cloud` MCP server are already there — the SessionStart brief names the project. claude.ai: the connector may be bound to a project; otherwise `phd_list_projects`. Then `phd_briefing`.
- **The full skill is in the dashboard.** `phd_skill` returns this protocol; `phd_skill {file: "references/<name>.md"}` a reference.
- **Docs and `.claude` files go through the dashboard.** `phd_docs_tree`, `phd_docs_read`, `phd_docs_write`, `phd_docs_edit`. In Claude Code on the web a direct edit of a `.claude` file is refused by a hook; use `phd_docs_edit` and the checkout copy is refreshed for you.
- **No terminal agent.** `phd …` commands do not exist here; git and builds still run in the session's own shell.
```

### 10.4 `the-phd-engineer/cloud/SKILL.md` — the slim generated skill (exact; G3 writes it, the bundle carries it)

```markdown
---
name: the-phd-engineer-cloud
version: 0.3.0
description: >-
  This repository is managed by The PhD Engineer dashboard. Use this skill at the
  start of every task in a cloud session (Claude Code on the web, claude.ai) and
  whenever you write documentation, change a .claude file, add memory, or fetch a
  URL. It tells you how to load the project's SOP, brief and full working
  protocol from the dashboard (phd_* tools).
---

# The PhD Engineer — cloud session

Generated by the dashboard; do not edit (it is rewritten). The full protocol: call `phd_skill`.

## Start

1. Call `phd_briefing` (the SessionStart hook may already have shown it). Follow **every** SOP step for every change.
2. Find or add the card for the work (`phd_add_card`, `phd_move_card` to "Working on it") before the first edit. Log each step with `phd_log`.
3. Load the full protocol once per session: `phd_skill`.

## Rules that are easy to miss

- **Documentation lives in the dashboard, never in git.** Write with `phd_docs_write`, change with `phd_docs_edit`, read with `phd_docs_read`, browse with `phd_docs_tree`. Git refuses pushes over 100 MB and the dashboard keeps versions.
- **Keep every `.claude` folder** — one at the root and one in each sub-project (`CLAUDE.md`, `memory/`, `skills/`). Never delete or move them. In this session edit them with `phd_docs_edit` (a direct edit is refused); add memory with `phd_add_memory`.
- **After every URL you fetch, the SOP still applies.** A hook adds it; if you see no `[PhD Engineer]` line after a fetch, call `phd_sop`.
- **Never ask for a token in chat.** If the dashboard does not answer: call `request_credential` for its host if you have that tool, otherwise ask the person to add a network secret for the dashboard host in the environment settings.
- **Never move a card to Done** — a person does that.
```

### 10.5 Digest lines

- **Prompt digest:** unchanged (`agentBriefing.ts`). When a scope is set, the head becomes `[PhD Engineer] {name} (#{ref}) · {path}/ — standing SOP, follow every step:`.
- **Fetch digest (full)**, `fetchDigest()` in `src/lib/docs/digest.ts`, at most `DIGEST_BUDGET` characters:

  ```text
  [PhD Engineer] You fetched {host}. The SOP for {name} (#{ref}){ · {path}/} still applies — follow every step:
  {sopBlock(steps, room)}
  ```

  With no SOP steps: `[PhD Engineer] You fetched {host}. Track the work as a card and log it (phd_log); documentation goes to the dashboard (phd_docs_write).`
- **Fetch reminder (one line):** `[PhD Engineer] SOP for #{ref} unchanged (sop {hash8}) — it applies to what you fetched from {host}.`
- **MCP footer:** `\n---\n` + the prompt digest.

### 10.6 Brief — the new Docs section (`agentBriefing.ts`, after the SOP section, ≤ 600 chars)

```text
## Docs and .claude
Documentation lives in the dashboard, not in git: phd_docs_tree / phd_docs_read / phd_docs_write / phd_docs_edit. Keep every .claude folder (CLAUDE.md, memory/, skills/): {scope line}. {conflict line}
```

- `{scope line}` is one of:
  - `this session is in {path}/ ({framework}); the project root and {n} sub-project(s): {path list}`
  - `sub-projects: {path list}`
  - `no sub-projects yet`
  - plus, when there are unconfirmed candidates: `; {k} detected but unconfirmed (phd parts)`
- `{conflict line}`: `Resolve {n} sync conflict(s) under _conflicts/ (compare, keep one, delete the copy).` Omitted when there are none.

### 10.7 Web fallback (printed by `.phd/cloud-hook.mjs` when the dashboard does not answer)

```text
[PhD Engineer] Could not reach the dashboard at {host} ({reason}). The SOP below is this repository's copy and may be out of date.
To connect this environment: add a network secret for host {host} — header Authorization, prefix Bearer, value = a dashboard token with write scope (Dashboard → Access → Tokens). Claude: never ask for the token in chat; if you have the request_credential tool, call it for {host}; otherwise ask the person to add the secret in the environment settings and start a new session.
```

`{reason}` is one of: `no answer`, `401 — no or wrong token`, `403 — host not allowed or token lacks access`, or `HTTP {code}`.

### 10.8 Guard messages (`docsGuard.mjs`, exact)

| code | message |
|---|---|
| `new_doc` (local) | `[PhD Engineer] Not written: "{rel}" is documentation, and documentation lives in the dashboard, not in git (pushes over GitHub's 100 MB limit fail). Save it with phd_docs_write {path: "{rel}"} (a binary file: phd_docs_push). If it must be in the repository, ask the person to run: phd docs keep "{rel}"` |
| `new_doc` (web) | the same up to `phd_docs_write {path: "{rel}"}.`, then: ` If it must be in the repository, ask the person to add it to the keep list (dashboard → Docs → Settings).` |
| `moved` | `[PhD Engineer] Not written: "{rel}" was moved to the dashboard's docs. Read and change the cloud copy with phd_docs_read / phd_docs_edit.` |
| `phd_owned` | `[PhD Engineer] Not written: .phd/ is managed by phd from the dashboard. Change the SOP there (phd_update_sop).` |
| `generated` | `[PhD Engineer] Not written: "{rel}" is generated by the dashboard. Add memory with phd_add_memory; the index rebuilds itself.` |
| `claude_cloud` (web only) | `[PhD Engineer] In a cloud session .claude files are saved in the dashboard: use phd_docs_edit {path: "{rel}", edits: [...]} or phd_docs_write. This checkout's copy is refreshed right after.` |

---

## 11. UI

House rules apply (`src/components/README.md`): no emoji, `Dropdown` instead of `<select>`, no native dialogs (`ui/Dialog`), borderless inputs, `prefers-reduced-motion` honoured, and keyboard reachable. Reuse `ui/` (Badge, CopyButton, Dialog, Drawer, EmptyState, Field, Menu, Pager, RelativeTime, Spinner, Tabs, ToolButton, useFetched), `MarkdownEditor.tsx`, `useLive` and `renderMarkdown`.

### 11.1 Placement

- `ProjectPage.tsx` `TABS`: add **Docs** after `code`, giving overview, board, sop, prompt, sessions, code, **docs**, knowledge, files, activity. The URL is `?tab=docs&path=<enc>`.
- `KnowledgeTab.tsx`: remove the `docs` sub-tab, so memory, notes and roadmap remain. Delete `src/components/DocsTab.tsx`.
- `MemoryTab.tsx`: uses the same memory API (ids are now `fu_…`). Add the scope picker, plus "Open in Docs" on each entry, linking to `?tab=docs&path=<entry.path>`.
- `AppScope.tsx`:
  - `useBenchApps(pid)` now fetches `/api/projects/{id}/parts` and returns `parts.map(p => p.key)`. The exported name stays, so the nine consumers need no change.
  - `AppScopePicker`'s label "App" becomes **"Scope"**, and the option "The bench itself" becomes **"Whole project"**. Options show `key — path/`.
- `OverviewTab.tsx`: add `<PartsCard>`.
- `BinView.tsx`: labels "Doc" for `doc-file` and "Docs folder" for `doc-folder`.
- `sessions/ClaudeFiles.tsx`: under the project section, add the note "This project's `.claude` files (CLAUDE.md, memory, skills) are kept in Docs." with a link.

### 11.2 `src/components/docs/` (new)

| File | Role |
|---|---|
| `DocsView.tsx` | Layout, URL state, upload drop zone, toolbar (New file, New folder, Upload, Search, Settings) |
| `DocsTree.tsx` | Folder tree. Lazily expands from the cached flat list. Badges: `generated`, `protected` (lock icon from lucide), conflict (anything under `_conflicts/`). Scope roots show a "Scope" Badge. Row `Menu`: Open, Rename/Move…, Delete, History, Download, Export .docx (text only), Copy path. |
| `DocViewer.tsx` | **Markdown**: `renderMarkdown`, then a `docLinks` rewrite. **Raster images**: `<img src=raw>`. **PDF**: a download button, plus "Open" (`raw` in a new tab; the sandbox CSP applies). **Other binaries**: a download card. **Other text**: a monospace block. Header: path, `v{n}`, size, `RelativeTime`, updatedBy, and Edit/History buttons. |
| `DocEditPane.tsx` | `MarkdownEditor` for `.md`; a plain textarea for other text. Save sends `baseVersion`. On 409, a `Dialog` reads "Changed by {by} {time}" and offers **Reload** (drops your edit), **Save mine as a copy** (`<name>.copy-<ts>.md`) and **Overwrite** (sends the new current version as the base). A server-normalised block is shown read-only above the editor for scope `CLAUDE.md` files. |
| `DocHistory.tsx` | A `Drawer` listing versions (op, by, at, size, note). Selecting one shows its text. "Restore this version" calls `POST history`. |
| `DocsSearch.tsx` | An input (300 ms debounce) with a Names / Contents toggle (`Tabs`). Results show path, line and preview; selecting one opens the file at that line. |
| `DocsSettings.tsx` | A `Dialog`: docs mode (`Dropdown`: "Cloud — keep docs out of git" / "Repository — no guard"), keep list (chips with an add field), `claudeInGit` switch, moved list (read-only, count + expand), and a quota meter. Links to the Connect page's cloud section. |
| `useDocs.ts` | `useFetched("/api/projects/{id}/docs")` + `useLive("docs", pid)` refetch; the actions (write, edit, upload, move, delete, restore); maps error codes to toasts. |
| `docLinks.ts` | Pure: `resolveDocLink(fromPath, href)` → `{kind: "doc", path}` \| `{kind: "raw", path}` (an image) \| `{kind: "external", href}` (http/https) \| `{kind: "anchor", id}` \| `null` (anything that would escape the root, or another scheme). Used to rewrite rendered anchors and images (`/projects/{ref}?tab=docs&path=` and `/api/projects/{id}/docs/raw?path=`). |
| `README.md` | Component map and rules. |

### 11.3 Layout by device

| Width | Layout |
|---|---|
| **Desktop** ≥ 1024 px | Two panes: tree 300 px, sticky, scrolls on its own; viewer/editor fills the rest. The editor opens in place of the viewer (Esc returns). The search panel replaces the tree while it is open. Drag-and-drop upload over the whole view. |
| **Tablet** 640–1023 px | The viewer is full width. The tree opens in the left `Drawer` (ToolButton "Files" in the toolbar; it opens automatically when no file is selected). The toolbar collapses New/Upload into a `Menu`. |
| **Phone** < 640 px | Two screens. Screen 1: the tree as a full-width list, a search field on top, and a "+" `Menu` (New file, New folder, Upload). Screen 2: the viewer with a back button (browser back works, because `path` is in the URL). The editor is full screen with a bottom bar (Cancel, Save) above the keyboard (`position: sticky; bottom: 0`). Touch targets are at least 44 px. |

Loading uses `Spinner`; an empty project uses `EmptyState` with the text "No docs yet. Documentation for this project lives here, not in git." and buttons New file and Upload.

### 11.4 `PartsCard.tsx` and Connect

- **`src/components/project/PartsCard.tsx`** (in Overview) has three blocks:
  - "Sub-projects" lists the parts (key, path, framework, source badge "bench"/"confirmed", "read-only"). Each row offers Remove (a confirm `Dialog`; the copy says its files stay in Docs).
  - "Detected" lists the candidates with Confirm / Ignore. Ignore hides a candidate for this browser only (`localStorage`), and the candidate reappears after the next detection.
  - "Add" takes a path and a key; the key is pre-filled from the path.
- **`src/components/project/Connect.tsx`** gets a new section, **"Claude in the cloud"**, with two `Tabs`:
  - **Claude Code on the web**: the four steps (commit after `phd link`; create a token, with a link to `/access?tab=tokens`; add the network secret, showing host / header / prefix with copy buttons and **never** a token value; start a session).
  - **claude.ai**: the connector URL with CopyButton, the "Download skill v{version}" button (`/api/skill/package.zip`), and the prompt name.

  Both tabs show the line: "Never paste a token into a chat."

---

## 12. Security (what must hold; reviewers check each line)

1. **Auth** stays in `src/proxy.ts`, and scopes stay nested: read ⊂ write ⊂ admin. Reading docs needs R and every change needs W. MCP tools inherit the scope through the in-process `Via` call. No new public route.
2. **Bodies** are byte-counted: JSON up to 8 MB (text ≤ 2 MB is enforced in the service), docs upload up to 32 MB in `policy.ts` + `bodyGuard.cjs`. `x-content-sha256` is checked when present.
3. **Serving.** `GET docs/raw` always uses `fileHeaders()`: `nosniff`, the sandbox CSP, and only raster images inline. SVG is sanitised at upload (same code as Drive), and still served as an attachment. Markdown is rendered with `renderMarkdown` (http(s) and `/…` only). `docLinks` never yields another scheme or a path outside the root.
4. **Paths** are checked by `cleanDocPath` on every input, including `from`/`to`/`under`. Row ids are derived from the path with a hash, so a path can never inject an id. Object keys are `project-docs/<pid>/<sha256>`, never built from user text.
5. **`.claude` content** is checked by `checkContent` (§4.4). Cloud-kept skills cannot add tools, hooks, a shell, inline commands, imports from outside the project, or credentials. The two names `the-phd-engineer` and `the-phd-engineer-cloud` are reserved.
6. **The agent never follows links out of a checkout.**
   - Every read and write of `.claude` mirrors, SOP files, `.mcp.json`, `.claude/settings*.json`, `.gitignore` and `.phd/**` goes through `fileState()`.
   - `.phd/cloud-hook.mjs` checks every directory on the write path with `lstat`, and writes only paths that `claudePaths` accepts or `<scope>/.phd/SOP.md`.
   - `phd_docs_push` reads only regular files inside the linked root.
7. **A repository file never picks the dashboard for `phd`.** The agent keeps using its config URL and token. `.mcp.json` and `cloud-hook.mjs` name the dashboard only for **web sessions**, where the credential is a network secret **bound to a host by the environment**. A repository that names another host gets no secret. On dev machines the `phd-cloud` server is disabled and the cloud hooks exit at once.
8. **No credential in the repository or in chat.**
   - `phd link` writes no token anywhere in the project.
   - The cloud hook never reads or prints one.
   - The Connect page never displays an existing token.
   - The skill text forbids asking for one in chat and points to `request_credential` or the environment settings.
9. **Read-scope callers write only TTL delivery state** (`AGENT_STATE` footer markers). Briefing seen-state rules stay as they are (`briefedAs`).
10. **Rate limits**: search 30/min per principal. Folder operations are capped at 2,000 nodes.
11. **Bin semantics are kept.** Every delete is restorable until purge. Purge never deletes shared bytes; the sweep does, after 24 h with no reference.

---

## 13. Tests and end-to-end verification

### 13.1 Dashboard (`node --test`; `npm test`)

Each new file sits under `test/` with `*.test.ts`. Store-level tests run on both drivers through `storeSuite.ts`-style harnesses: memory always, Firestore when `FIRESTORE_EMULATOR_HOST` is set.

| File | Covers |
|---|---|
| `docsPaths.test.ts` | every vector in `fixtures/docs-paths.json`; `.claude` shapes with scopes; case collisions |
| `docsContent.test.ts` | every vector in `fixtures/claude-content.json`; front matter; inline shell inside and outside fences; imports; credentials (deny inside `.claude`, warn outside) |
| `docsService.test.ts` (both drivers) | create/update CAS; a blind overwrite is refused; `unchanged`; two parallel writes with the same base give exactly one 409; edit retries; a move racing an edit (edit first → move retries; move first → edit gets `moved`); folder move/delete; partial re-run; delete → restore → write uses tombstone+1; restore blocked by a new file; restore of an interrupted folder delete; prune at 20; quotas; `docs_rev`/`claude_rev` bumps |
| `docsBin.test.ts` (both drivers) | project delete snapshot includes `doc_nodes`; `keysIn` skips `project-docs/`; purge deletes versions only when no live node shares the `file_uid` |
| `docsSweep.test.ts` | memory rows + `fs` objects: referenced kept; unreferenced < 24 h kept; old unreferenced deleted; a key referenced only by a trash snapshot is kept |
| `docsScaffold.test.ts` | `ensureSpace` idempotent; three scopes for the frontend/backend example; block normalisation keeps user text byte-for-byte, removes duplicate blocks, applies the repo-mode wording; protected/generated refusals; skill version bump rewrites the generated skill |
| `docsMigrate.test.ts` | `project_docs` and `project_memory` (live + deleted) → files/bin; re-run safe; `legacy_id` lookups for delete/revive; `/api/docs/[id]` 410 |
| `docsMemory.test.ts` | memory routes keep their shapes; `MEMORY.md` caps (200 lines / 24 KB); app scope = root + part |
| `docsRoutes.test.ts` | every route in §5.1/§5.2 for status codes and shapes; raw headers (nosniff, CSP, ETag/304, attachment vs inline); upload sha mismatch; SVG sanitised; the `sop` field only without `x-phd-client`; scope checks (R cannot write) |
| `parts.test.ts` | key derivation; resolver (longest prefix, nesting, case); bench merge; candidates not routed through facets (`project.framework` unchanged) |
| `docsMcp.test.ts` (extend `mcp.test.ts` for the count 67) | each new tool's text output (§6.1); image block for a small PNG; the conflict text; `?project=` binding + instructions; `Mcp-Session-Id` issued and exposed; footer due/not due (first, hash change, 45 min, never on `phd_briefing`); `prompts/list` + `prompts/get` |
| `agentSop.test.ts` | `/api/agent/sop` digest, the `since` one-liner, the scope header line, `x-phd-sop-hash`; briefing `cwd` resolution and the Docs section ≤ 600 chars |
| `skillBundle.test.ts` | the bundle is in sync with `../the-phd-engineer`; `/api/skill` files; zip lists `the-phd-engineer/SKILL.md` + references, no books |
| `docLinks.test.ts` (G2) | `resolveDocLink` relative/absolute/anchor/image/external/escaping/other schemes |
| `secLimits2.test.ts` (edit) | the new paths' limits match in `policy.ts` and `bodyGuard.cjs` |

### 13.2 Agent (`cd the-phd-engineer && npm test`)

| File | Covers |
|---|---|
| `docsGuard.test.mjs` | every case in `test/fixtures/docs-guard.json` (G3 owns it); `globMatch` |
| `claudeSync.test.mjs` (fake dashboard helper) | every row of the §9.3 table; adopt-local on first link; conflict copy; links never written through (`.claude` → link outside = skipped with a warning); part shim block; the root `phd:begin` block removed once `.claude/CLAUDE.md` holds `phd:cloud` |
| `cloudHook.test.mjs` | build the script into a temp repo; `node --check`; with `CLAUDE_CODE_REMOTE` unset it prints nothing; with it set, run against the fake dashboard through `test/helpers/injectingProxy.mjs` (an HTTP proxy that adds `Authorization: Bearer test` and records requests; curl uses `HTTP_PROXY` for `http://`). Check: SessionStart output + refresh (missing/stale/differs) + SOP files; unreachable → fallback text; 401 → the 401 reason; PreToolUse denies (`claude_cloud`, `new_doc`, `generated`) and allows; fetch digest throttle; MCP docs tool refresh. Skipped if `curl` is absent. |
| `parts.test.mjs` | `detectParts` on a temp tree (Next.js `frontend/`, Node `backend/`, a workspace root, a link to elsewhere, `node_modules`) |
| `docs.test.mjs` | `phd docs` commands against the fake dashboard: push text/binary (raw body + sha header), conflict text, pull read-only copies, migrate dry-run/`--yes` (git temp repo: `git rm --cached`, `.gitignore` block, policy `movedAdd`, files still on disk) |
| `hooks.test.mjs`, `setup.test.mjs`, `mcp.test.mjs` (edit) | the 7 hook entries with matchers; PreToolUse < 300 ms with no network; PostToolUse fetch detection for each tool shape; local MCP tools 5 |
| `skill.test.mjs` (new) | SKILL.md < 128 KB; front matter `version` = package version; `cloud/SKILL.md` passes the dashboard's content rules (no `hooks`/`allowed-tools`/`shell`, no inline shell) |

### 13.3 End-to-end run (both emulators)

Start the backends:

```bash
# terminal 1 — Firestore emulator (firebase.json pins 127.0.0.1:8085)
cd the-phd-engineer-project-dashboard && npm run emulators
# terminal 2 — Cloud Storage emulator
docker run --rm -p 4443:4443 fsouza/fake-gcs-server -scheme http -port 4443 -public-host 127.0.0.1:4443
```

Run the test suites against them:

```bash
cd the-phd-engineer-project-dashboard
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 STORAGE_EMULATOR_HOST=http://127.0.0.1:4443
export PHD_DB_BACKEND=firestore PHD_OBJECTS_BACKEND=gcs PHD_GCS_BUCKET=phd-e2e PHD_GCP_PROJECT=demo-phd
npm test                                  # every suite, store + objects on the emulators
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs \
  --test test/docsE2E.test.ts             # the scripted flow below, in-process route handlers
```

Then run the app:

```bash
npm run build && PORT=4319 npm start      # same env; then the agent steps against http://127.0.0.1:4319
```

**`test/docsE2E.test.ts`** (G1; skipped unless both emulator variables are set) runs route handlers in-process with a session principal and a write token:

1. Create a project. Seed legacy `project_docs` (one dev, one with `app_ref`) and `project_memory` (one live, one deleted). Call `GET /docs`: migration has run, the files exist, the deleted memory is in the bin, and the scaffold has 1 scope.
2. `PUT /parts {confirm: [frontend, backend]}` gives 3 scopes. The root block lists both. `frontend/.claude/CLAUDE.md` has the part block.
3. Write `docs/dev/api.md` (v1). Edit it (v2). Two parallel PUTs with base 2: one gives 200 and one gives 409. Upload a 5 MB PDF (raw). `GET raw`: headers correct, ETag 304.
4. Move `docs/dev` to `docs/developer`. History shows the move version. Delete the folder (one bin entry). Restore it (versions continue). Delete `api.md`, purge it: its version rows are gone, and its object still exists.
5. Run `sweepDocObjects` with `now + 25 h`. The unreferenced PDF object is deleted only after its rows and bin entries are gone.
6. MCP:
   - `initialize` with `?project=`: instructions contain the SOP, and the `Mcp-Session-Id` header is set.
   - `phd_docs_write` to `.claude/skills/x/SKILL.md` with `allowed-tools` gives an error with the reason.
   - `phd_docs_read` returns numbered lines.
   - A second tool call has no footer; after an SOP change it has one.
   - `phd_sop {host}` returns the fetch digest.
7. `GET /api/skill/package.zip`: unzip it and check that `SKILL.md` matches the bundle.

**Manual agent end-to-end** against the running app (G3 runs it; G1 helps):

1. In a temp git repo shaped like `frontend/package.json` (next) and `backend/package.json` (express), with a `docs/guide.docx` committed and an existing `.claude/CLAUDE.md` holding custom text: run `phd login`, then `phd link`, confirm both parts, and confirm cloud wiring. Check all of these:
   - three `.claude` folders with blocks
   - the custom text was kept (adopted)
   - `.mcp.json`, `.claude/settings.json`, `.phd/cloud-hook.mjs` and `settings.local.json` were written
2. In a Claude Code session: try to Write `docs/new.md`; the guard should deny it with the exact message. Do a WebFetch; an SOP digest should appear (S2). Run `phd docs migrate --yes`: `docs/guide.docx` is now in the cloud, untracked, and still on disk.
3. Simulate the web: `CLAUDE_CODE_REMOTE=true HTTP_PROXY=<injectingProxy> node .phd/cloud-hook.mjs SessionStart < sample.json`. Edit `frontend/.claude/CLAUDE.md` in the dashboard, run SessionStart again, and check that the file is refreshed.
4. In a **real** Claude Code on the web session (spikes S1–S7): add the network secret, start a session on the pushed repo, and confirm each of these: the brief, `phd-cloud` tools, the fetch digest, the `.claude` edit refusal, and the refresh after `phd_docs_edit`.

---

## 14. Build split

### 14.1 Order

```text
Day 0   G1 commits the CONTRACT (14.3) alone ─┬─> G1 backend ──────────┬─> G2 UI (needs G1 routes) ─┐
                                              ├─> G3 agent + skill ────┤                             ├─> G1 regenerates the skill bundle
                                              └─> G4 docs ─────────────┘                             └─> E2E (13.3) by G1 + G3
```

- G3 and G4 start on day 0 against the contract. G2 starts once G1's routes for §5.1/§5.2 pass `docsRoutes.test.ts`. G2 can begin earlier against a mock, using the contract types.
- After G3 lands `SKILL.md` and `cloud/SKILL.md`, G1 runs `npm run sync-skill` and commits `bundle.generated.ts`. That is the only cross-group touch, and the file is G1's.
- **Rebase rule.** The security team has uncommitted edits in many of these files (14.4). Every group rebases on their latest commit before starting, and again before merging. Keep each edit to a listed shared file small and local. Never reformat or reorder code you do not change.

### 14.2 Groups (file lists are disjoint)

**G1 — dashboard backend, MCP, skill bundle** (depends on: none)

- New:
  - `src/lib/docs/contract.ts`, `paths.ts`, `content.ts`, `service.ts`, `scaffold.ts`, `memory.ts`, `migrate.ts`, `search.ts`, `sweep.ts`, `digest.ts`, `README.md`
  - `src/lib/store/docRows.ts`, `src/lib/parts.ts`, `src/lib/mcp/footer.ts`
  - `src/lib/skill/index.ts`, `src/lib/skill/bundle.generated.ts`, `scripts/sync-skill.mjs`
  - routes `src/app/api/projects/[id]/docs/{file,raw,upload,folder,move,search,history,manifest,export,policy}/route.ts`, `src/app/api/projects/[id]/parts/route.ts`, `src/app/api/agent/sop/route.ts`, `src/app/api/skill/route.ts`, `src/app/api/skill/package.zip/route.ts`
  - tests `test/docsPaths.test.ts`, `docsContent.test.ts`, `docsService.test.ts`, `docsBin.test.ts`, `docsSweep.test.ts`, `docsScaffold.test.ts`, `docsMigrate.test.ts`, `docsMemory.test.ts`, `docsRoutes.test.ts`, `parts.test.ts`, `docsMcp.test.ts`, `agentSop.test.ts`, `skillBundle.test.ts`, `docsE2E.test.ts`
  - fixtures `test/fixtures/docs-paths.json`, `test/fixtures/claude-content.json`
- Edited:
  - store: `src/lib/store/rows.ts`, `rowStore.ts`, `rawRows.ts`, `rowMap.ts`, `types.ts`, `bucketLayout.ts`, `collections.ts`
  - libs: `src/lib/files.ts`, `src/lib/agentBriefing.ts`, `src/lib/promptTemplate.ts`, `src/lib/config.ts`, `src/lib/docx.ts` (export `zip`), `src/lib/deviceData.ts` (forget `parts`), `src/lib/auth/tokens.ts` (export `TOKEN_PREFIX` only if missing), `src/lib/auth/policy.ts`, `server/bodyGuard.cjs`, `src/lib/mcp/rpc.ts`
  - MCP: `src/app/api/mcp/route.ts`, `src/app/api/mcp/tools.ts`
  - agent routes: `src/app/api/agent/briefing/route.ts`, `src/app/api/agent/prompt/route.ts`
  - project routes: `src/app/api/projects/[id]/docs/route.ts`, `src/app/api/docs/[id]/route.ts`, `src/app/api/projects/[id]/memory/route.ts`, `src/app/api/memory/[id]/route.ts`, `src/app/api/memory/[id]/revive/route.ts`, `src/app/api/projects/[id]/context/route.ts`, `src/app/api/trash/[id]/route.ts`
  - tests: `test/mcp.test.ts`, `test/storeSuite.ts`, `test/secLimits2.test.ts`
  - `package.json` (script `sync-skill`)
  - READMEs: `src/lib/README.md`, `src/lib/store/README.md`, `src/app/api/README.md`, `src/app/api/agent/README.md`, `src/app/api/mcp/README.md`
- Scope: §2–§6, §7 (server side), §8.6, §10.5–§10.6, §12 (server items), §13.1 except `docLinks`.

**G2 — dashboard UI** (depends on: G1)

- New: `src/components/docs/DocsView.tsx`, `DocsTree.tsx`, `DocViewer.tsx`, `DocEditPane.tsx`, `DocHistory.tsx`, `DocsSearch.tsx`, `DocsSettings.tsx`, `useDocs.ts`, `docLinks.ts`, `README.md`, `src/components/project/PartsCard.tsx`, `test/docLinks.test.ts`
- Edited: `src/components/project/ProjectPage.tsx`, `KnowledgeTab.tsx`, `OverviewTab.tsx`, `MemoryTab.tsx`, `Connect.tsx`, `src/components/AppScope.tsx`, `src/components/BinView.tsx`, `src/components/sessions/ClaudeFiles.tsx`, `src/components/README.md`
- Deleted: `src/components/DocsTab.tsx`
- Scope: §11. Imports types only from `src/lib/docs/contract.ts`. Never edits `src/lib/**` or `src/app/api/**`.

**G3 — agent, hooks, skill text** (depends on: G1 contract only)

- New: `the-phd-engineer/lib/docsGuard.mjs`, `lib/claudePaths.mjs`, `lib/claudeSync.mjs`, `lib/parts.mjs`, `lib/cloudWiring.mjs`, `lib/commands/docs.mjs`, `lib/commands/parts.mjs`, `templates/cloud-hook.mjs`, `cloud/SKILL.md`, `test/docsGuard.test.mjs`, `test/claudeSync.test.mjs`, `test/cloudHook.test.mjs`, `test/parts.test.mjs`, `test/docs.test.mjs`, `test/skill.test.mjs`, `test/helpers/injectingProxy.mjs`, `test/fixtures/docs-guard.json`
- Edited: `the-phd-engineer/SKILL.md`, `README.md`, `package.json` (0.3.0; `files` adds `templates/`, `cloud/`), `.claude-plugin/plugin.json`, `hooks/hooks.json`, `hooks/README.md`, `bin/cli.mjs`, `lib/api.mjs`, `lib/hooks.mjs`, `lib/settings.mjs`, `lib/sop.mjs`, `lib/project.mjs`, `lib/mcp.mjs`, `lib/state.mjs`, `lib/claudeFiles.mjs` (stop reporting the project `.claude/CLAUDE.md` and `.claude/skills`; they are in Docs), `lib/commands/link.mjs`, `lib/commands/setup.mjs`, `lib/commands/status.mjs`, `lib/README.md`, `lib/commands/README.md`, `test/README.md`, `test/hooks.test.mjs`, `test/setup.test.mjs`, `test/mcp.test.mjs`
- Scope: §8.1–§8.5, §9, §10.1–§10.4, §10.7–§10.8, §13.2.

**G4 — project documentation** (depends on: G1 contract; final pass after G1–G3)

- Edited:
  - `the-phd-engineer-project-dashboard/ARCHITECTURE.md`: ADR-016 cloud docs (content-addressed bytes, versions as CAS); ADR-017 `.claude` per scope with the dashboard as master and the repo mirror; ADR-018 parts generalise bench apps; ADR-019 cloud sessions (`phd-cloud` MCP + committed hook script + network secret)
  - `the-phd-engineer-project-dashboard/docs/cloud-contract.md`: new §12 docs API, §13 hooks and the web script contract, §14 SOP-everywhere matrix
  - `START-HERE.md`, `README.md`, `ROADMAP.md`, `deploy/README.md` (the `project-docs/` prefix, `PHD_DOCS_QUOTA_MB`)
  - `src/lib/guide.ts` (`phd_guide` notes: docs and `.claude` rules)
  - `/home/user/the-phd-engineer/readme.md`
  - `the-phd-engineer/the-phd-engineer-project-dashboard endpoints.md`
- Scope: wording only; no behaviour.

### 14.3 The shared contract (G1's day-0 commit; frozen unless every group agrees)

The contract has five parts:

1. **`src/lib/docs/contract.ts`** holds:
   - the types `Part`, `DocsPolicy`, `DocNode` (the API shape in §5.1), `DocVersion`, `DocError` codes (the union of every `code` in §5), `Manifest`, `WriteResult`
   - `LIMITS` (§2.2)
   - `MANAGED_CLAUDE` shape helpers: `isManagedClaudePath`, `isGenerated`, `isProtected`, `scopeOf`
   - `GENERATED_SKILL_PATH = ".claude/skills/the-phd-engineer-cloud/SKILL.md"`
   - `BLOCK_BEGIN_RE` and `BLOCK_END`
   - `RESERVED_SKILL_NAMES`
2. **Fixtures:** `test/fixtures/docs-paths.json` and `test/fixtures/claude-content.json`. G3 mirrors the `.claude` shape rules in `lib/claudePaths.mjs` and tests them against `docs-paths.json`, reading it from `../the-phd-engineer-project-dashboard/test/fixtures/` and skipping if that is absent.
3. **The HTTP API** in §5 and the MCP tool names and argument names in §6.1.
4. **The hook output JSON shapes** in §8.3, and the texts in §10.5, §10.7 and §10.8.
5. **The managed markers:** `phd:cloud:begin`/`end` (server), `phd:part:begin`/`end` and `phd:begin`/`end` (agent), `# phd-cloud`, and `--phd-managed`.

### 14.4 Files that also have security-team edits (rebase with care)

- **Dashboard:**
  - `src/app/api/mcp/route.ts`, `src/lib/api.ts` (only read, not edited here), `server/bodyGuard.cjs`, `src/lib/auth/tokens.ts`
  - `src/lib/store/{rows,rowStore,types,collections,memoryRows,firestore/rows}.ts`, `src/lib/store/README.md`
  - `src/lib/files.ts`, `src/app/api/agent/prompt/route.ts`, `src/app/api/agent/README.md`
  - `test/secLimits2.test.ts` (untracked: coordinate before adding paths)
- **Agent:** `lib/api.mjs`, `lib/claudeFiles.mjs`, `lib/commands/{link,setup,status}.mjs`.
- Recent commit `ba3a74c` changed `the-phd-engineer/SKILL.md` and `phd setup` (bundled design skills). G3 applies §10.1–§10.3 to the current text by the anchors named there, not by line numbers.

---

## 15. Spikes and risks (each has a fallback; run S1–S7 in week 1)

| # | Question | How to check | If no |
|---|---|---|---|
| S1 | Does Claude Code load `<part>/.claude/CLAUDE.md` on its own when working in `<part>/`? | a real session in a nested folder; ask what instructions are loaded | keep the `phd:part` shim (the default; `PART_SHIM = true`) |
| S2 | Is PostToolUse `additionalContext` shown to Claude (WebFetch)? | a local session + hook output | print a plain-text line in the PostToolUse output and rely on the UserPromptSubmit digest + `phd_sop` rule; document the limit |
| S3 | Does `.claude/settings.local.json` `disabledMcpjsonServers` stop `phd-cloud` on a dev machine? | `/mcp` lists it as disabled | `phd setup` also writes `disabledMcpjsonServers` in user settings; if neither works, drop `phd-cloud` from `.mcp.json` and ask web users to add it per environment in the Connect steps |
| S4 | Do web hooks run, and does the proxy inject the network secret for curl **and** for Claude Code's MCP HTTP client? | a real web session with the secret; check the dashboard audit for the token's `lastUsedAt` | if MCP does not get the header: `.mcp.json` gets `"headers": {"Authorization": "Bearer ${PHD_CLOUD_TOKEN}"}` reading an environment **secret variable**, never a value in the repo, and the Connect steps say so |
| S5 | Does claude.ai show the `initialize` instructions and the MCP prompt? | a connector session | rely on the uploaded skill + the tool descriptions (already carry the rules) |
| S6 | Do clients echo `Mcp-Session-Id`? | log on `/api/mcp` | the footer falls back to the principal + client key (already specified) |
| S7 | Are skills and CLAUDE.md files written by the web SessionStart hook picked up in the same session? | edit in the dashboard, start a web session | the hook's "Updated from the dashboard: … (read them)" note plus `claudeInGit: true` (default) cover it |

**Risks:**

- **`.claude` edits on the web go through MCP, not direct edits.** It is less natural, but it removes CAS from shell code. If S4 fails, edits on the web fall back to "allowed, mirrored later by `phd docs sync` on a linked machine once committed".
- **Committed `.claude` mirrors can drift** when the person edits in git without `phd`. Sync table rows 3 and 9 handle this. Conflicts are never silent: they show in `_conflicts/`, the brief and doctor.
- **The guard may block a legitimate in-repo doc.** It fails open where it should (`exists`, keep list, `mode: repo`, `PHD_DOCS_GUARD=off`), and every message names the way out.
- **The cloud token is account-wide**, as all tokens are today. A per-project token is a later item; see the open questions.
