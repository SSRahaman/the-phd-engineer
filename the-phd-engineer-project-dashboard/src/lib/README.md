# `src/lib/` — server-only core

Server-only modules (config, storage, auth, API helpers). None may be imported into
a Client Component — that would leak secrets into the browser bundle. Data flows one
way: Server Component → `lib/store` → backend; mutations: Client → Route Handler →
`lib/store`.

| File / dir | Role | Doc |
|------|------|-----|
| `config.ts` | Loads `phd.config.json`; `publicConfig()` is the only shape allowed to reach the browser (backend names + has-secret flags, never a secret). `dataPath()` resolves the SSD-relocatable data dir. | this file |
| `store/` | The persistence seam — `DataStore`/`ObjectStore` + adapters. | [store/README.md](store/README.md) |
| `flow/` | The mind-map scene model + validator. | [flow/README.md](flow/README.md) |
| `apiKeys.ts` | Mint (raw shown once) + verify API keys. Stores SHA-256 hash only; constant-time compare for the bootstrap token. | this file |
| `api.ts` | Route-handler helpers: `json`/`fail`/`readJson` + the async `guard()` (same-origin UI trusted; external callers need a key). | this file |
| `indexer.ts` | **The codebase automation** — `indexProject(rootPath)` walks a project's tree → size, tech stack, dir tree (bubble data), and the **feature↔dir map**. Bounded (skips build/vendor dirs, caps files/depth). Its output is what `saveProjectIndex` persists. **`>>> RULE`: the feature↔dir map is produced here, never hand-edited by the AI** — re-index to refresh it; a repo's own `.phd-features.json` wins. | this file |
| `sanitize.ts` | `sanitizeHtml()` — allowlist scrubber for rich-text bodies (incl. a safe checklist subset: disabled checkboxes only). `sanitizeSvg()` — strips script/foreignObject/on*/`javascript:` from uploaded SVGs (served sandboxed too). | this file |
| `depgraph.ts` | Parses imports (JS/TS/Py/Go), resolves internal targets, and **aggregates to a compact feature-level dependency graph** — the Pass-4 compression that makes a huge repo graspable. Uses an mtime cache for fast re-index. | this file |
| `indexJob.ts` | Non-blocking index **job** runner (phase + progress), the ObjectStore-backed incremental cache, and auto-generation of the dependency mind-map. In-memory registry (one long-running server). | this file |
| `activity.ts` | In-memory **live-change feed** (`recordActivity` / `activitySince`) — the browser polls `/api/activity` to toast + twinkle. Ephemeral; the durable record is `project_log`. | this file |
| `markdown.ts` | Tiny dependency-free **Markdown → HTML** (memory + log rendering), piped through `sanitizeHtml`. | this file |
| `fmt.ts` | `fmtTs()` — the house timestamp format `11-Jan-2026 12:00 PM`; `humanBytes()` — byte sizes. Both **client-safe** (so server components can call them too). | this file |
| `git.ts` | **server-only** git over a project's `rootPath`: `gitStatus` (branch/remote/ahead-behind/dirty/last-commit), `gitStatus({fetch})` (compare vs remote), `gitPull` (ff-only), `gitPush`, `gitLog` (history), `gitCheckout` (**version travel**; `isSafeRef` rejects option-injection refs). execFile + arg array (no shell); `GIT_TERMINAL_PROMPT=0` + timeouts so private calls fail fast, never hang. No token stored — push/pull use the user's ambient git auth. | this file |
| `forge.ts` | **server-only** authenticated GitHub/GitLab: `listPRs` / `createPR` / `mergePR` via the REST API. **Token read ONLY from the env** (`GITHUB_TOKEN`/`GH_TOKEN`, `GITLAB_TOKEN`) — never stored, never from a request; degrades to a `hint` when absent (`forgeInfo().configured`). | this file |
| `cheatsheets.ts` | Bundled, version-agnostic **library cheatsheets** (`getBundledCheatsheet`) — pure data, imported client-side by `StackTab`. A project overrides any with a version-specific custom one (`project_cheatsheets`). | this file |
| `indexer.ts` → `detectLibraries` | Reads package.json / Cargo.toml / requirements.txt / go.mod → every dependency **with its version** (Pass 6). | (in indexer) |

## Secrets rules (`>>> RESTRICTION`)

- Secrets (DB password, object-store keys, API token) live only in `phd.config.json`
  (written chmod 600) — never logged, never returned by an API, never in
  `publicConfig()`.
- API keys: only the hash is persisted; the raw key is shown once at creation and is
  unrecoverable after.
