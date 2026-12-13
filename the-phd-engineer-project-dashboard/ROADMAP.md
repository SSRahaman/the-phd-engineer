# Roadmap — the-phd-engineer-project-dashboard

The full backlog. Built items are verified (`npm run build` green). Pending items
are the vision captured from the product owner — sequenced so each pass ships a
**verified vertical slice**, never a pile of unbuilt code.

## ✅ Built — Foundation (pass 1)

- **Pluggable storage seam** — `DataStore`/`ObjectStore` interfaces; SQLite
  (`node:sqlite`, no native build) + local-FS adapters; SSD-relocatable data dir.
- **REST API** — projects, flows, boards, columns, cards, API keys, health.
- **Mind-map canvas** — file-path/architecture graph (nodes carry `path` + `tag`,
  auto-routed arrows), pan/zoom/select. Scene validated + whitelist-copied.
- **Kanban** — **read-only, AI-populated** (via API/MCP); humans never edit it.
- **API keys** — mint (hash-only, shown once) / list / revoke; the token the CLI
  pastes.
- **Skill package** — `the-phd-engineer` npm package: MCP server (drives the
  dashboard over REST), interactive `setup` (asks for URL + key, validates
  reachability — both mandatory).
- **Layman setup** — double-click `setup.command` / `start.command`, `START-HERE.md`
  (no terminal / no npm knowledge needed), hosting + SSD instructions.
- **Docs** — component/folder `.md` throughout, living endpoints doc in the skill.

## ✅ Built — Pass 2: Rich Projects section (`/projects/[id]`)
Verified (`npm run build` green + indexer smoke-tested on this codebase).
- **Overview** — tech stack (linked to each tech's repo), project **size** + file
  count, GitHub/GitLab/homepage, editable how-to-setup. Project **name is unique**;
  creating a project **auto-creates its board**.
- **Dir bubble** — dependency-free circle-pack of the directory tree, drill-in.
- **Features ↔ dir** — **auto-produced by the indexer** (`lib/indexer.ts`), never
  hand-edited; a repo's `.phd-features.json` wins. "Dependency mind-map" button
  turns the map into a flow.
- **Tasks & issues** — raise, open/closed/resolved, counts.
- **Cloud memory** — durable per-project notes.
- **Roadmap** — planned / in-progress / done lanes.
- MCP tools added: `phd_get_project`, `phd_index_project`, `phd_raise_item`,
  `phd_set_item_status`, `phd_add_memory`, `phd_add_roadmap`, `phd_create_project`, …
- _Deferred within Projects:_ authenticated GitHub/GitLab push/pull → Pass 6;
  rich-text task/issue bodies + searchable project dropdown → Pass 3; deeper
  dependency graph + 300 GB-scale indexing → Pass 4. (User's "example bubble image"
  reference asset: capture when provided.)

## ✅ Built — Pass 3: Rich-text tasks & issues
Verified (build green + sanitizer XSS-tested).
- **`RichEditor`** (Tiptap StarterKit + Link + Placeholder) with a toolbar and the
  **`$`-abbreviation menu** (ported from kflow: `$word` → menu, "None" first,
  keyboard nav, dynamic `$now`/`$today`). Emits HTML.
- **Abbreviation setup** — `/abbreviations` (`AbbrManager`) + DB table + REST
  (upsert on key); shared client cache invalidated on edit.
- **`RaiseItem`** — raise a task/issue in rich text; global `/raise` shows the
  **searchable, auto-populated `ProjectPicker`**, in-project it's preset.
- Rich-text bodies are **server-sanitized** (`lib/sanitize.ts`, allowlist) — script/
  event-handler/img-onerror all stripped (verified). Rendered via `.phd-rich`.
- Kanban stays AI-only; raised items are what the human hands Claude.

## ⏳ Pending — sequenced

## ✅ Built — Pass 4: Codebase indexer at scale + dependency graph
Verified (build green + indexed this repo + smoke-tested).
- **Real dependency graph** — `lib/depgraph.ts` parses imports (JS/TS/Py/Go),
  resolves internal targets, and **aggregates to a compact feature-level graph**
  (e.g. `app→lib ×60`) — the compression that makes a 300 GB repo graspable cheaply.
- **Non-blocking background job** (`lib/indexJob.ts`) with phase + progress polling;
  **incremental mtime cache** in the ObjectStore (fast re-index).
- **Auto-generated dependency mind-map** flow, regenerated each index.

## ✅ Built — mid-batch additions (2026-07-23)
- **Custom toasts** (no native `alert`) + **animated tooltips** (`Toaster`/`Tooltip`).
- **Live change notifications** — `lib/activity.ts` feed + `ActivityBell` (twinkle
  ring + toast when the AI changes something while the UI is open).
- **Per-module right-click** context menu (`AppContextMenu`).
- **Human-friendly refs** — `#proj7` / `#task34` / `#bug34`, resolvable via
  `/api/ref/{ref}` + `phd_resolve_ref`.
- **AI working log** (project-wise, timestamped `11-Jan-2026 12:00 PM`, rich-text/
  markdown, any language) — `log` tab + `phd_log`.
- **Per-project SOP** — numbered steps with dir + skill refs, "read before touching
  the code" — `sop` tab + `phd_add_sop`.
- **Rich-text memory** rendered from **markdown** (`lib/markdown.ts`).
- **Task/issue module picker** — raise against a project's module/dir (`dirRef`).
- **Boards are add-only-by-AI** — manual "add board" removed (auto-created per project).
- Skill rule added: *inject each section's purpose as you write it*.

## ✅ Built — Pass 5: Project assets, icons, philosophies & object-storage folders
Verified (build green + SVG-sanitize/serve + folders/logo/icons/philosophy smoke-tested).
- Per-project **AI/project philosophy** + **UI philosophy** + **brand colour** (hex,
  tints the page) + **logo**; philosophies render as markdown.
- **Asset folders** (default assets · icons · live-codebase, auto-seeded) +
  **user-created folders**, on the `ObjectStore` seam. **Upload** (raw bytes, ≤10 MB)
  path-guarded via `safeKey`; **SVG sanitized** on store + served **sandboxed**.
- **Icon configs** — module/section/option (back/post/like…) → an uploaded icon.
- **Assets are id-stable** (re-uploading a logo keeps its id, bumps `updatedAt`),
  **taggable + searchable**, **drag-and-drop upload**, and **drag-to-folder move**
  (bytes move too). Per-project **colour palette** (named hex colours).
- MCP: `phd_update_project` (incl. philosophies/brand), `phd_list_assets/folders`,
  `phd_add_folder`, `phd_set_icon`, `phd_tag_asset`, `phd_set_palette` (32 tools).
- _Polish deferred:_ icon-assign uses a native `<select>` (swap for the house
  dropdown); dynamic `$prj/$mod` entity suggestion.

## ✅ Built — Pass 6: Framework / library cheatsheets with versions
Verified (indexed this repo → 24 libs with versions; custom cheatsheet saved).
- Indexer `detectLibraries` reads package.json / Cargo.toml / requirements.txt /
  go.mod → every dependency **with its version, kind, and dev flag**.
- **Stack** tab: libraries grouped (frameworks / libraries / tools), searchable,
  linked to their registry, each with a **cheatsheet** — a bundled default
  (`lib/cheatsheets.ts`) or a **version-specific custom** one.
- MCP: `phd_set_cheatsheet` (AI writes version-specific cheatsheets),
  `phd_list_cheatsheets`; `phd_get_project` now returns `libraries` (34 MCP tools).

## ✅ Built — Pass 7: Creative folder-structure visualization
Verified (structure set + read back; build green).
- The AI groups a project's folders into **logical zones** (UI layer, data layer,
  API…) — each a colour, each folder a **purpose** — via `phd_set_structure`,
  reflecting understanding (distinct from the mechanical dir bubble).
- **Structure** tab renders it: coloured zones + folder cards with purposes + a
  summary; a **seed-a-starter** fallback (from the feature map) before the AI runs.
- `StructureDoc` on the project (`phd_get_project → structure`); 35 MCP tools.

## ✅ Built — Pass 8: Documentation surface
Verified (indexed this repo → 12 .md + 50 undocumented dirs; file-read path-guarded; doc authored).
- Indexer collects the project's **own `.md` files** + flags **dirs with code but
  no README** (`docs = {files, undocumentedDirs}` on the project).
- **Docs** tab: **Developer** (codebase `.md` rendered from disk via a path-guarded
  reader + a "missing README" nudge + authored dev docs) and **User documentation**
  (authored guides). All markdown.
- REST: file reader, `project_docs` CRUD; MCP `phd_read_file`/`phd_list_docs`/
  `phd_add_doc` (38 tools). Dashboard's own `src/` + `src/types/` READMEs added.

## ✅ Built — Pass 9: MD viewer/store + Drive
Verified (folder/upload/markdown/serve/recursive-delete all smoke-tested).
- **Drive** (`/drive`) — a workspace file manager over the ObjectStore: folder/file
  tree, breadcrumb nav, drag-and-drop upload (≤50 MB, id-stable, SVG sanitized),
  new folder, rename/move, **recursive delete** (rows + objects). Object keys are
  `drive/{nodeId}` (path-guarded).
- **MD viewer/store** — markdown files open in a rendered viewer with an inline
  editor; "New markdown" + the `/drive/doc` upsert are the MD store.
- MCP: `phd_list_drive`, `phd_drive_folder`, `phd_add_drive_doc` (41 tools).
- **Drive search/filter/sort** (later add) — `GET /api/drive/search?q=` whole-drive
  name search (LIKE `%`/`_` escaped); UI: search box, multi-select type chips
  (folder/image/svg/pdf/md/js-ts/css/json/sheets), sort (name/added/modified/size).
  Nodes are addressed by **`id`**, name is display-only. MCP `phd_search_drive`.

## ✅ Built — Pass 10: board lifecycle
Verified end-to-end (lanes, moves+notes, feedback, rework, XSS, guards).
- **Lanes**: To do → Working on it → Testing → UAT → Done; UAT is `kind:"uat"`.
- **Move history**: `card_moves` table logs each shift (from/to titles, `note` = why,
  `by`) + UAT feedback; cards carry `moveCount`. `GET /api/cards/{id}/history`.
- **UAT human carve-out** (deliberate exception to the AI-only board): `POST
  /api/cards/{id}/feedback` — rich-text feedback + optional **rework** (moves the
  card back, logs the reason, twinkles the ring). The board stays read-only
  everywhere else.
- **UI**: card drawer with the history timeline + a UAT feedback/rework panel.
- MCP: `phd_card_history` (read), `phd_move_card` gains `note` (43 tools).

## ✅ Built — Pass 11: Git integration (local slice)
Verified end-to-end on the dashboard's own repo (live `git fetch` to GitHub).
- `lib/git.ts` — server-only git via execFile (no shell); `GIT_TERMINAL_PROMPT=0`
  + timeouts so private calls fail fast. `gitStatus`, `gitStatus({fetch})`,
  `gitPull` (ff-only), `gitPush`. **No token stored** — push/pull use the user's
  ambient git auth.
- `GET/POST /api/projects/{id}/git` (fetch/pull/push); local `git` also in `/context`.
- **GitTab**: on open, scans local then fetches the remote and **alerts (amber
  banner) when there are commits to pull** — the headline request. Branch/remote
  link/ahead-behind/dirty files/last commit; gated Pull/Push (confirm).
- MCP: `phd_git_status` (read) + `phd_git_fetch`/`phd_git_pull`/`phd_git_push`.

## ✅ Built — Pass 11b: version travel + authenticated PRs
- **Version travel** (local, no auth): `gitLog` history + `gitCheckout` (travel to a
  commit/tag/branch → detached HEAD, with a "Return to <branch>" path). `isSafeRef`
  rejects option-injection refs. Verified (history, unsafe-ref reject, safe checkout).
- **Authenticated forge** (`lib/forge.ts`): list / create / merge PRs & MRs via the
  GitHub/GitLab REST API. **Token from the env only** (`GITHUB_TOKEN`/`GITLAB_TOKEN`) —
  never stored; degrades to a hint when absent (that path verified). GitTab gained a
  History (travel) section + a Pull-requests section.
- MCP: `phd_git_log`/`phd_git_prs` (read) + `phd_git_checkout`/`phd_git_create_pr`/
  `phd_git_merge_pr` (write). 53 tools.
- **Still deferred:** `clone` (a "new project from a repo URL" flow).

## ✅ Built — Pass 11c: Git-account vault + per-project tokens
- **Settings → Git accounts** (`ForgeVault`): a vault of MANY named GitHub/GitLab
  credentials — host + **fine-grained / classic** (GitHub) or PAT (GitLab).
  Validated on add (provider `/user`), **AES-256-GCM encrypted at rest**
  (`lib/secret.ts`), token never returned (masked tail only).
- **Per-project**: a manual `repoUrl` (push/PR target) + an assigned default
  credential (`forgeCredentialId`). The Git tab has a **Git-account picker** +
  **Push to repo** (token-authenticated, one-shot push URL, token scrubbed from
  errors). PR ops use the assigned credential, else an env token.
- MCP: `phd_git_push_token`; `phd_update_project` gains `repoUrl`. 54 tools.
- Verified: token validation rejects bad tokens (not stored), AES round-trip +
  tamper-detection, Settings + add-form + token-type picker in the browser.
  (Live push/PR needs the user's real token — structurally verified.)

## ✅ Built — Pass 12: setup wizard, SSD relocation, backup & restore
Verified end-to-end (real relocation round-trip, real restore, live MariaDB handshake).
- **One-click local setup** — "On this computer": a file-based database + a folder
  for uploads, no install or signup. (`{action:"use-local"}`)
- **Move the workspace** — detects mounted drives (external SSDs flagged with free
  space) and relocates with **copy → verify → switch → delete**; refuses a
  non-empty target; the live stores are rebuilt in place so **no restart**.
- **Backups** — snapshot the whole workspace (+`manifest.json`, WAL checkpointed
  for a consistent copy), list, **restore (safety snapshot taken first)**, delete.
  Kept beside the data dir so they travel onto the SSD. Gitignored.
- **Database connection test** — MySQL/MariaDB get a real protocol **handshake**
  (reports the server version); others report reachability, labelled honestly.
- Cloud panel names MongoDB / Google Cloud SQL + GCS and states plainly that the
  adapters land next; the app keeps running file-based until then.

## ✅ Built — Stack-aware companion skills
Verified (this repo's stack → the right skills; token match rejects false hits).
- `lib/stackSkills.ts`: maps detected tech/libraries → installed Claude skills —
  Frappe (family), TypeScript, Node.js, React, Next.js, MariaDB, PostgreSQL,
  Chroma (vector; no Pinecone skill installed), and the gcp-*-devops family.
- **Native support** = the dashboard recognises the stack and routes to the
  expert skill: a "Recommended expertise" panel on the Stack tab + a
  `recommendedSkills` array in `phd_project_context` (the AI sees it in one call).
- `the-phd-engineer` SKILL.md gained a "Companion skills" section: this skill is
  the craft/process; the companion skill is the framework idiom; project skill wins.

### Still pending — the non-SQLite adapters
- MongoDB / PostgreSQL / MySQL / MariaDB `DataStore` adapters + MinIO/GCS
  `ObjectStore` (the seam and the wizard are ready; each is one adapter file).

### Pass 12 — Setup wizard + more backends
- First-run UI wizard: DB (Postgres/MySQL/MariaDB/MongoDB) + object store (MinIO/GCS),
  local or remote (Cloud SQL + Cloud Storage); SSD relocation; backup/restore.

### Pass 13 — Teacher mode + hosted multi-user auth
- Teacher mode; real sessions replacing same-origin trust for hosted deployments.
