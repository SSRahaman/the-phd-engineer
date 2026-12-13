# `src/lib/` — server-only core

Server-only modules (config, storage, auth, API helpers). None may be imported into
a Client Component — that would leak secrets into the browser bundle. Data flows one
way: Server Component → `lib/store` → backend; mutations: Client → Route Handler →
`lib/store`.

| File / dir | Role | Doc |
|------|------|-----|
| `config.ts` | Loads `phd.config.json`; `publicConfig()` is the only shape allowed to reach the browser (backend names + has-secret flags, never a secret). `dataPath()` resolves the SSD-relocatable data dir. | this file |
| `store/` | The persistence seam — `DataStore`/`ObjectStore` + adapters. | [store/README.md](store/README.md) |
| `icons/` | The icon catalog — Google Cloud products + architecture primitives, picked by a permanent code. | [icons/README.md](icons/README.md) |
| `apiKeys.ts` | Mint (raw shown once) + verify API keys. Stores SHA-256 hash only; constant-time compare for the bootstrap token. | this file |
| `projectKeyFile.ts` | `writeProjectKeyFile(rootPath, name)` — mints a key and writes a git-ignored **`tpe-api-key.json`** (`{api_key,url}`) into a project's folder, revoking any key a prior file held. **`>>> RESTRICTION`: `.gitignore` is updated FIRST; if it can't be, the key is NOT written** (a committed key is worse than none). Called on project create. | this file |
| `api.ts` | Route-handler helpers: `json`/`fail`/`readJson` + the async `guard()` (same-origin UI trusted; external callers need a key). | this file |
| `indexer.ts` | **The codebase automation** — `indexProject(rootPath)` walks a project's tree → size, tech stack, dir tree (bubble data), and the **feature↔dir map**. Bounded (skips build/vendor dirs, caps files/depth). Its output is what `saveProjectIndex` persists. **`>>> RULE`: the feature↔dir map is produced here, never hand-edited by the AI** — re-index to refresh it; a repo's own `.phd-features.json` wins. | this file |
| `sanitize.ts` | `sanitizeHtml()` — allowlist scrubber for rich-text bodies (incl. a safe checklist subset: disabled checkboxes only). `sanitizeSvg()` — strips script/foreignObject/on*/`javascript:` from uploaded SVGs (served sandboxed too). | this file |
| `depgraph.ts` | Parses imports (JS/TS/Py/Go), resolves internal targets, and **aggregates to a compact feature-level dependency graph** — the Pass-4 compression that makes a huge repo graspable. Uses an mtime cache for fast re-index. | this file |
| `indexJob.ts` | Non-blocking index **job** runner (phase + progress), the ObjectStore-backed incremental cache; saves the dependency graph with the index. In-memory registry (one long-running server). | this file |
| `activity.ts` | In-memory **live-change feed** (`recordActivity` / `activitySince`) — the browser polls `/api/activity` to toast + twinkle. Ephemeral; the durable record is `project_log`. | this file |
| `markdown.ts` | Tiny dependency-free **Markdown → HTML** (memory + log rendering), piped through `sanitizeHtml`. | this file |
| `fmt.ts` | `fmtTs()` — the house timestamp format `11-Jan-2026 12:00 PM`; `humanBytes()` — byte sizes. Both **client-safe** (so server components can call them too). | this file |
| `git.ts` | **server-only** git over a project's `rootPath`: `gitStatus` (branch/remote/ahead-behind/dirty/last-commit), `gitStatus({fetch})` (compare vs remote), `gitPull` (ff-only), `gitPush`, `gitLog` (history), `gitCheckout` (**version travel**; `isSafeRef` rejects option-injection refs). execFile + arg array (no shell); `GIT_TERMINAL_PROMPT=0` + timeouts so private calls fail fast, never hang. No token stored — push/pull use the user's ambient git auth. | this file |
| `forge.ts` | **server-only** authenticated GitHub/GitLab: `listPRs` / `createPR` / `mergePR` via the REST API. Pure REST — the **token is passed in** (never read here), so it stays a thin, testable boundary. | this file |
| `forgeAuth.ts` | **server-only** token resolution: `validateForgeToken` (calls `/user` to prove a token + get the username), `tokenForProject` (a project's **assigned credential** decrypted, else env), `envToken`. Keeps the DB/decrypt dependency out of `forge.ts`. | this file |
| `storage.ts` | **server-only** setup/portability: `storageStatus` (data dir, size, free space), `listVolumes` (mounted drives — external SSDs flagged), `relocateData` (copy → verify → switch config → delete source; stores are reset so no restart), `probeDatabase` (MySQL/MariaDB **handshake** returns the real server version; others = reachability). | this file |
| `backup.ts` | **server-only** snapshots: `createBackup` (whole data dir + `manifest.json`, WAL checkpointed first for a consistent copy), `listBackups`, `restoreBackup` / `restoreExternal` (from any folder — external SSD / another machine; **safety snapshot first**), `deleteBackup`. A snapshot's manifest flags `complete` (true only when DB+objects are both file-based → a truly lossless folder copy). Backups sit beside the data dir so they travel with it. | this file |
| `claudeScan.ts` | Read-only scanner for a `.claude` workspace — sessions (`projects/*/*.jsonl`), memory, installed skills. Reads each session's REAL `cwd` out of the transcript, because the encoded dir name turns both `/` and ` ` into `-` and is therefore ambiguous. | **`>>> RESTRICTION`: NEVER writes**, every read path-guarded to the scanned root, traversal capped. A session's user-given NAME is deliberately NOT stored here — see `claude_session_names` in the schema. |
| `boardLanes.ts` | Pure lane logic for a board — which lane a mirrored task/bug sits in, and per-lane totals. No store, no `server-only`, so the three ways work can vanish (never moved · lane deleted · no backlog lane) are unit-tested. | `test/boardLanes.test.ts` |
| `boardWork.ts` | The ONE definition of "what is on this board": a board's cards + the project's open tasks/bugs (`items`, every app's, each in its lane) + `counts` that already include them. Every reader calls it. | Add a reader → call this; never re-derive it, or the AI and the screen disagree. |
| `guide.ts` | The in-app **Guide book** content (client-safe markdown sections): setup dev/non-dev, connect Claude (CLI/Desktop/Chrome), the working loop that keeps context, and the command + MCP-tool reference. Served to Claude via `/api/guide` + `phd_guide`. | this file |
| `reset.ts` | **server-only** `resetApplication({backupFirst})` — the 'start fresh' op (kflow-inspired): back up first (abort if it fails), wipe the data dir, config back to portable defaults + `setupComplete=false` → the wizard re-runs. | this file |
| `secret.ts` | **server-only** AES-256-GCM `encryptSecret`/`decryptSecret` for RECOVERABLE secrets (forge tokens). Key from `PHD_SECRET` or a generated `forge.key` (chmod 600) — so the DB alone never yields a token. `tokenTail` is the only maskable form. | this file |
| `stackSkills.ts` | **Stack → companion-skill registry** (client-safe data): maps a project's detected tech/libraries to the installed Claude skills for it (frappe, typescript, nodejs, react, nextjs, mariadb, postgresql, chromadb, gcp-*). `recommendSkills(names)` token-matches (not substring — so "erpnext" ≠ next). Surfaced on the Stack tab + in `phd_project_context`. | this file |
| `cheatsheets.ts` | Bundled, version-agnostic **library cheatsheets** (`getBundledCheatsheet`) — pure data, imported client-side by `StackTab`. A project overrides any with a version-specific custom one (`project_cheatsheets`). | this file |
| `indexer.ts` → `detectLibraries` | Reads package.json / Cargo.toml / requirements.txt / go.mod → every dependency **with its version** (Pass 6). | (in indexer) |

## Secrets rules (`>>> RESTRICTION`)

- Secrets (DB password, object-store keys, API token) live only in `phd.config.json`
  (written chmod 600) — never logged, never returned by an API, never in
  `publicConfig()`.
- API keys: only the hash is persisted; the raw key is shown once at creation and is
  unrecoverable after.
