# the-phd-engineer-project-dashboard — API endpoints

> **Living document — keep in lock-step with the dashboard.** Whenever a route or
> MCP tool is added, changed, or removed in `the-phd-engineer-project-dashboard`,
> update this file in the same change. This is the contract the `the-phd-engineer`
> skill (and its MCP server) use to drive the dashboard, local **or** hosted.

## Connection

The skill reads the dashboard location + token from its install config (set when
you `npm install` the package and answer the "dashboard URL" prompt):

- **Base URL** — e.g. `http://127.0.0.1:4319` (local) or your hosted origin.
- **Auth** — send `Authorization: Bearer <apiKey>` on every **mutating** request
  (POST/PUT/PATCH/DELETE). The key is minted on the dashboard's **API keys** page
  (stored hashed, shown once). Reads (GET) are open. The dashboard's own browser UI
  is trusted via same-origin, so external callers (CLI/MCP) are what the key is for.

All request/response bodies are JSON. IDs are opaque strings (nanoid).

---

## REST API

### Health
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/health` | — | `{ ok, app, setupComplete, db:{backend}, objects:{backend}, hasApiToken }` — probe reachability + which backends are live |

### Projects — the codebases you manage
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects` | — | `Project[]` |
| POST | `/api/projects` | `{ name, rootPath? }` | `Project` (201) — **name is UNIQUE** (409 on collision); **auto-creates the project's board** |
| GET | `/api/projects/{id}` | — | `Project` (full: metadata + indexed tech/tree/features) |
| GET | `/api/projects/{id}/context` | — | **One-call situational awareness** (call it FIRST to resume cold): `{ project(+philosophies), summary, sop, recentLog(session-stamped), memory, tasks, issues, roadmap, boards(columns+cards+moveCount), git(local status), humanFeedback(UAT feedback/rework awaiting you), activity }` |
| PATCH | `/api/projects/{id}` | subset of `{ name, rootPath, description, githubUrl, gitlabUrl, homepage, setupGuide, aiPhilosophy, uiPhilosophy, brandColor }` | `Project` — `aiPhilosophy`/`uiPhilosophy` are markdown; `brandColor` hex |
| DELETE | `/api/projects/{id}` | — | `{ ok:true }` |
| POST | `/api/projects/{id}/index` | — | `{ ok, sizeBytes, fileCount, tech, features, project }` — **runs the indexer** (walks rootPath → size, tech stack, dir tree, feature↔dir map). Automation; never hand-edit the map. |

`Project = { id, name, slug, rootPath, description, githubUrl, gitlabUrl, homepage, setupGuide, sizeBytes, fileCount, indexedAt, techStack:[{name,url,kind}], dirTree, features:[{name,tag,dirs}], createdAt, updatedAt }`

### Project tasks & issues
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/items?kind=` | — | `ProjectItem[]` (kind = task\|issue) |
| POST | `/api/projects/{id}/items` | `{ kind, title, body?, dirRef? }` | `ProjectItem` (201) — `body` is **rich-text HTML, server-sanitized**; `dirRef` = module/dir it concerns; status `open`; gets a **#ref** (`task34`/`bug34`) |
| PATCH | `/api/items/{id}` | `{ status }` | `ProjectItem` (open\|closed\|resolved) |
| DELETE | `/api/items/{id}` | — | `{ ok:true }` |

`ProjectItem = { id, ref, projectId, kind, status, title, body, dirRef, createdAt, updatedAt }` — `ref` is `#task34`/`#bug34`.

### Project AI/human working log
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/log` | — | `LogEntry[]` (newest first) |
| POST | `/api/projects/{id}/log` | `{ action, actor?, sessionId? }` | `LogEntry` (201) — `action` is markdown/rich text (any language); the AI logs **every small change** and stamps its Claude **`sessionId`** |

`LogEntry = { id, projectId, actor, action, sessionId, createdAt }`.

### Project SOP (read before touching the code)
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/sop` | — | `SopStep[]` (ordered → #1, #2, …) |
| POST | `/api/projects/{id}/sop` | `{ text, dirRef?, skillRef? }` | `SopStep` (201) — `text` is **markdown** (rendered) |
| DELETE | `/api/sop/{id}` | — | `{ ok:true }` |

### Git (Pass 11)
Read-and-act over a project's **local** repo (its `rootPath`). Shells out to `git` (execFile, no shell). `git status` is included in `/context`. Push/pull use the **user's ambient git auth** — the dashboard stores no credential; a call needing auth fails fast (`GIT_TERMINAL_PROMPT=0`).
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/git` | — | `GitStatus` — fast, local (no network) |
| GET | `/api/projects/{id}/git/log?limit=` | — | `{ commits:[{hash,short,subject,author,date}] }` — history for **version travel** |
| GET | `/api/projects/{id}/git/prs` | — | `{ forge:{host,owner,repo,configured,hint,currentBranch,webUrl}, prs:[Pr] }` — open PRs/MRs |
| POST | `/api/projects/{id}/git` | `{ action: "fetch" }` | `{ status }` — fetches the remote so `behind` is real (the **"changes to pull"** signal) |
| POST | `/api/projects/{id}/git` | `{ action: "pull" }` | `{ ok, output, status }` — **fast-forward only** |
| POST | `/api/projects/{id}/git` | `{ action: "push" }` | `{ ok, output, status }` — pushes the current branch |
| POST | `/api/projects/{id}/git` | `{ action: "checkout", ref }` | `{ ok, output, status }` — **time-travel** to a commit/tag/branch (unsafe refs rejected; dirty-tree fails) |
| POST | `/api/projects/{id}/git` | `{ action: "pr-create", title, base, prBody? }` | `{ ok, pr }` (201) — PR from the current branch → `base` |
| POST | `/api/projects/{id}/git` | `{ action: "pr-merge", number, method? }` | `{ ok }` — merge (squash\|merge\|rebase) |

`GitStatus = { isRepo, root, branch, detached, remoteUrl, host(github|gitlab|…), webUrl, upstream, ahead, behind, dirty, changed:[{code,path}], lastCommit:{hash,short,subject,author,date}, fetched, fetchError, error }`. `behind` > 0 = commits to pull; `ahead` > 0 = commits to push.

> **Authenticated forge (Pass 11b).** PR create/merge/list call the GitHub/GitLab REST API with a token read **only from the dashboard's environment** (`GITHUB_TOKEN`/`GH_TOKEN`, `GITLAB_TOKEN`) — never stored, never in a request. Without it, `forge.configured` is `false` with a `hint`. `Pr = { number, title, state, author, url, head, base, draft }`. **Still deferred:** `clone` (a "new project from repo" flow).

### Refs & live activity
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/ref/{ref}` | — | `{ type, entity }` — resolve `#proj7`/`#task34`/`#bug34` (with or without `#`) |
| GET | `/api/activity?since={id}` | — | `{ events, lastId }` — live-change feed the UI polls (toasts + twinkle). `since=0` returns just `lastId` |

### Project cloud memory
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/memory` | — | `MemoryEntry[]` |
| POST | `/api/projects/{id}/memory` | `{ content, author? }` | `MemoryEntry` (201) |
| DELETE | `/api/memory/{id}` | — | `{ ok:true }` |

### Project roadmap / planning
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/roadmap` | — | `RoadmapItem[]` |
| POST | `/api/projects/{id}/roadmap` | `{ title, detail?, status? }` | `RoadmapItem` (201) |
| PATCH | `/api/roadmap/{id}` | `{ status }` | `{ ok:true }` (planned\|in_progress\|done) |
| DELETE | `/api/roadmap/{id}` | — | `{ ok:true }` |

### Flows — mind-maps / architecture diagrams / flowcharts
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/flows?projectId=` | — | `FlowSummary[]` (scene omitted, `elements` count added) |
| POST | `/api/flows` | `{ title, kind?, scene, projectId? }` | `Flow` (201) — **scene is validated + whitelist-copied** |
| GET | `/api/flows/{id}` | — | `Flow` (full `scene` JSON) |
| PUT | `/api/flows/{id}` | `{ title?, kind?, scene? }` | `Flow` — replaces scene (re-validated) |
| DELETE | `/api/flows/{id}` | — | `{ ok:true }` |

`kind ∈ {mindmap, architecture, flow}` (default `mindmap`).
`Flow = { id, projectId, title, kind, scene, createdAt, updatedAt }`.
**Scene format** = the mind-map document — nodes carry `path` (repo-relative file)
and `tag` (feature tag); arrows `from`/`to` are dependencies (auto-routed). See the
`SCENE_SPEC` string exported from the dashboard's `src/lib/flow/scene.ts`.

### Boards — kanban
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/boards?projectId=` | — | `Board[]` |
| POST | `/api/boards` | `{ title, projectId? }` | `Board` (201) — seeded with **To do / Working on it / Testing / UAT / Done** (the UAT lane has `kind:"uat"`) |
| GET | `/api/boards/{id}` | — | `Board & { columns: Column[], cards: Card[] }` — each card carries `moveCount` (shift tally) |
| DELETE | `/api/boards/{id}` | — | `{ ok:true }` |

`Column = { id, boardId, title, position, color, kind }` — `kind:"uat"` marks the lane a human may act on; `null` = ordinary lane.

### Columns
| Method | Path | Body | Returns |
|--------|------|------|---------|
| POST | `/api/columns` | `{ boardId, title, color?, kind? }` | `Column` (201) |
| PATCH | `/api/columns/{id}` | `{ title }` | `{ ok:true }` (rename) |
| DELETE | `/api/columns/{id}` | — | `{ ok:true }` |

### Cards
| Method | Path | Body | Returns |
|--------|------|------|---------|
| POST | `/api/cards` | `{ columnId, title, body?, tags? }` | `Card` (201) |
| PATCH | `/api/cards/{id}` | edit: `{ title?, body?, tags? }` **or** move: `{ toColumnId, toPosition, note? }` | `Card` or `{ ok:true }` |
| DELETE | `/api/cards/{id}` | — | `{ ok:true }` |
| GET | `/api/cards/{id}/history` | — | `{ moves: CardMove[] }` — the card's lifecycle trail (shifts + UAT feedback), newest first |
| POST | `/api/cards/{id}/feedback` | `{ note(rich HTML), rework?, toColumnId? }` | `{ ok, feedback }` (201) — **human carve-out** (see below) |

`Card = { id, columnId, title, body, tags[], position, createdAt, updatedAt, moveCount? }`.
`tags` are feature tags — the same vocabulary the mind-map nodes use, so work links to files.

`CardMove = { id, cardId, kind:"move"|"feedback", fromCol, toCol, note, by:"ai"|"you", createdAt }` — a cross-column **move** carries its purpose/remarks in `note`; a **feedback** entry is a UAT note. `moveCount` = number of `move` rows.

> **Board write policy.** The board is **AI-only**: Claude adds cards and moves them (recording `note` = why) via the API/MCP. The **one** human write is on the **UAT lane** — a person leaves rich-text `note` feedback and may `rework` (which moves the card to `toColumnId` and logs the reason). `POST …/feedback` is guarded like every write; `by` is `"you"` for the same-origin browser, `"ai"` for a keyed caller. A rework fires an activity event (the live-notification ring twinkles).

### Project assets, folders, logo & icons (object-storage backed)
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/folders` | — | `AssetFolder[]` (default: assets · icons · live-codebase) |
| POST | `/api/projects/{id}/folders` | `{ path }` | `AssetFolder` (201) |
| DELETE | `/api/folders/{id}` | — | `{ ok:true }` |
| GET | `/api/projects/{id}/assets?folder=` | — | `Asset[]` |
| POST | `/api/projects/{id}/assets?folder=&name=` | **raw file bytes** | `Asset` (201) — **id-stable** (re-upload of same folder/name keeps the id, bumps `updatedAt`); **SVG sanitized**; ≤10 MB; key path-guarded |
| GET | `/api/assets/{id}` | — | the file bytes (SVG served **sandboxed** CSP + nosniff) |
| PATCH | `/api/assets/{id}` | `{ tags? }` (searchable) **or** `{ folder }` (move — bytes move too) | `Asset` |
| DELETE | `/api/assets/{id}` | — | `{ ok:true }` (row + object) |
| POST | `/api/projects/{id}/logo` | `{ assetId }` | `{ ok:true }` (null clears) |
| GET | `/api/projects/{id}/icons` | — | `IconConfig[]` |
| POST | `/api/projects/{id}/icons` | `{ scope, key, assetId }` | `IconConfig` (201) — scope = module\|section\|option; upsert on (scope,key) |
| DELETE | `/api/icons/{id}` | — | `{ ok:true }` |
| POST | `/api/projects/{id}/palette` | `{ palette:[{name,color}] }` | `{ ok, palette }` — invalid hex dropped |

`Asset = { id, projectId, folder, name, key, contentType, size, tags[], createdAt, updatedAt }`.
Project also carries `palette:[{name,color}]` (UI colours).

### Drive — workspace file manager (Pass 9)
A folder/file tree over the ObjectStore (under `drive/`, path-guarded). Markdown files render in a viewer/editor (the MD store).
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/drive?parent=` | — | `{ nodes, path }` — a folder's children (omit `parent` for root) + breadcrumb |
| GET | `/api/drive/search?q=` | — | `{ nodes }` — whole-drive name search (case-insensitive substring; `%`/`_` matched literally). `q` empty → `[]`. Type filtering + sort are applied client-side. |
| POST | `/api/drive/folder` | `{ parentId?, name, color? }` | `DriveNode` (201) |
| POST | `/api/drive/upload?parent=&name=` | **raw bytes** | `DriveNode` (201) — id-stable, SVG sanitized, ≤50 MB |
| POST | `/api/drive/doc` | `{ parentId?, name, content }` | `DriveNode` (201) — create/overwrite a **markdown** doc |
| GET | `/api/drive/{id}` | — | `{ node, content? }` (content for markdown/text) |
| GET | `/api/drive/{id}/raw?download=1` | — | the file bytes (SVG sandboxed) |
| PATCH | `/api/drive/{id}` | `{ name?, color?, parentId? }` | `DriveNode` (rename / recolour / move) |
| DELETE | `/api/drive/{id}` | — | `{ ok, removed }` — **recursive** (subtree rows + objects) |

`DriveNode = { id, parentId, kind, name, objectKey, contentType, size, color, addedBy, createdAt, updatedAt }` — `addedBy` = "ai"|"you"; `createdAt` = added time, `updatedAt` = modified time.

> **Identity: address folders/files by `id`, never by `name`.** Every node has a stable unique `id`; `name` is a user-facing label that can change or repeat. The AI descends by passing a folder's `id` as `parent`, and writes into it by passing that `id` as `parentId`. MCP surfaces this in `phd_list_drive` / `phd_search_drive`.

### Rich-text inline images
Any rich-text field (task/issue body, card UAT feedback, memory, log, docs) accepts **pasted / dropped / picked images**. The editor uploads them here and embeds an `<img src>`; the sanitizer keeps `<img>` with an http(s)/relative `src` only.
| Method | Path | Body | Returns |
|--------|------|------|---------|
| POST | `/api/uploads?name=` | **raw image bytes** | `{ url }` (201) — images only (png/jpg/gif/webp/svg), ≤10 MB, SVG scrubbed; stored at `rich/{id}.{ext}` |
| GET | `/api/uploads/{key}` | — | the image bytes (SVG sandboxed); `key` = `{id}.{ext}`, path-guarded |

> **Image refs survive fetch.** When the AI reads a rich-text body (`phd_list_items`, `phd_card_history`, `phd_project_context`, memory/log/docs), any embedded image appears inline as `<img src="/api/uploads/{key}" alt="…">`. Those are **live references** — resolve the `src` against the dashboard base URL to fetch the actual image. Keep them intact when you edit a body.

### Documentation (Pass 8)
`phd_get_project → docs = { files:[all .md paths], undocumentedDirs:[dirs with code but no README] }`.
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/file?path=` | — | `{ path, content }` — reads a project's **own** `.md`/`.txt` from disk (path-guarded to rootPath) |
| GET | `/api/projects/{id}/docs?kind=` | — | `Doc[]` (kind = dev\|user) |
| POST | `/api/projects/{id}/docs` | `{ kind, title, content(md) }` | `Doc` (201) |
| PATCH | `/api/docs/{id}` | `{ title?, content? }` | `Doc` |
| DELETE | `/api/docs/{id}` | — | `{ ok:true }` |

### Creative structure map (Pass 7)
The AI's grouped, annotated view of the codebase (also on `phd_get_project` → `structure`).
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/structure` | — | `StructureDoc \| null` |
| POST | `/api/projects/{id}/structure` | `{ summary, groups:[{name,color,summary,nodes:[{path,label,purpose}]}], by? }` | `StructureDoc` (201) — validated + capped |
| DELETE | `/api/projects/{id}/structure` | — | `{ ok:true }` (clear) |

### Library cheatsheets (Pass 6)
The detected libraries **with versions** are on the project: `phd_get_project` →
`libraries: [{ name, version, kind, url, source, dev }]` (from package.json /
Cargo.toml / requirements.txt / go.mod). Each has a **bundled** cheatsheet; a
project can store a **version-specific custom** one:
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/cheatsheets` | — | `Cheatsheet[]` (custom only) |
| POST | `/api/projects/{id}/cheatsheets` | `{ library, content(md), version? }` | `Cheatsheet` (201) — upsert on (project, library) |
| DELETE | `/api/cheatsheets/{id}` | — | `{ ok:true }` |

### Abbreviations — the rich editor's `$`-menu expansions
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/abbreviations` | — | `Abbr[]` (open read) |
| POST | `/api/abbreviations` | `{ key, value }` | `Abbr` (201) — **upsert on key** (unique) |
| DELETE | `/api/abbreviations/{id}` | — | `{ ok:true }` |

`Abbr = { id, key, value, createdAt }`. Built-in dynamic shortcuts `$now`/`$today`
are computed client-side, not stored.

### API keys — the token the CLI / skill presents
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/keys` | — | `ApiKey[]` (metadata only — never the key or hash) |
| POST | `/api/keys` | `{ name }` | `{ key, id, name, prefix, createdAt, lastUsedAt }` (201) — **`key` (raw) is shown ONCE** |
| DELETE | `/api/keys/{id}` | — | `{ ok:true }` (revoke) |

`ApiKey = { id, name, prefix, createdAt, lastUsedAt }`. Stored SHA-256-hashed; the raw
key is unrecoverable after creation. Create one on the dashboard's **API keys** page,
then paste it into `npx the-phd-engineer setup`.

---

## MCP tools

The skill ships an MCP server (`the-phd-engineer/mcp/dashboard.mjs`) that wraps these
endpoints as Claude tools, so an agent can read/build mind-maps and boards directly.
It reads the dashboard URL + key from `~/.the-phd-engineer/config.json` (or
`PHD_DASHBOARD_URL`/`PHD_API_TOKEN`). Writes are gated by `PHD_MCP_WRITE=1`.

Register:  `claude mcp add the-phd-engineer -- node <skill>/mcp/dashboard.mjs`

| Tool | Kind | Wraps |
|------|------|-------|
| `phd_health` | read | GET /api/health |
| `phd_list_projects` | read | GET /api/projects |
| `phd_list_flows` | read | GET /api/flows |
| `phd_get_flow` | read | GET /api/flows/{id} |
| `phd_create_flow` | write | POST /api/flows |
| `phd_update_flow` | write | PUT /api/flows/{id} |
| `phd_list_boards` | read | GET /api/boards |
| `phd_get_board` | read | GET /api/boards/{id} (columns carry `kind`; cards carry `moveCount`) |
| `phd_card_history` | read | GET /api/cards/{id}/history (shifts + UAT feedback — read before reworking) |
| `phd_create_board` | write | POST /api/boards |
| `phd_add_card` | write | POST /api/cards |
| `phd_move_card` | write | PATCH /api/cards/{id} (pass `note` = why it moved) |
| `phd_get_project` | read | GET /api/projects/{id} |
| `phd_project_context` | read | GET /api/projects/{id}/context (**call first** — resume everything in one shot) |
| `phd_list_items` | read | GET /api/projects/{id}/items |
| `phd_list_memory` | read | GET /api/projects/{id}/memory |
| `phd_create_project` | write | POST /api/projects |
| `phd_index_project` | write | POST /api/projects/{id}/index |
| `phd_raise_item` | write | POST /api/projects/{id}/items (body=rich text, dirRef, → #ref) |
| `phd_set_item_status` | write | PATCH /api/items/{id} |
| `phd_add_memory` | write | POST /api/projects/{id}/memory (markdown) |
| `phd_add_roadmap` | write | POST /api/projects/{id}/roadmap |
| `phd_resolve_ref` | read | GET /api/ref/{ref} (#proj/#task/#bug) |
| `phd_list_log` · `phd_log` | read · write | GET/POST /api/projects/{id}/log (`phd_log` stamps your Claude `sessionId` — always pass it; env `CLAUDE_SESSION_ID` is a fallback) |
| `phd_list_sop` · `phd_add_sop` | read · write | GET/POST /api/projects/{id}/sop |
| `phd_git_status` · `phd_git_log` · `phd_git_prs` | read | GET /git · /git/log · /git/prs |
| `phd_git_fetch` · `phd_git_pull` · `phd_git_push` | write | POST /git `{action}` — check-remote / ff-only pull / push (ambient auth) |
| `phd_git_checkout` | write | POST /git `{action:checkout, ref}` — version travel |
| `phd_git_create_pr` · `phd_git_merge_pr` | write | POST /git `{action:pr-create\|pr-merge}` — forge token from env |
| `phd_update_project` | write | PATCH /api/projects/{id} (meta + philosophies + brand) |
| `phd_list_assets` · `phd_list_folders` | read | GET assets / folders |
| `phd_add_folder` · `phd_set_icon` | write | POST folders / icons |
| `phd_tag_asset` · `phd_set_palette` | write | PATCH asset tags / POST palette |
| `phd_list_cheatsheets` · `phd_set_cheatsheet` | read · write | library cheatsheets (version-specific) |
| `phd_set_structure` | write | POST /api/projects/{id}/structure (creative folder-zone map) |
| `phd_read_file` · `phd_list_docs` · `phd_add_doc` | read · read · write | dir-wise .md + authored dev/user docs |
| `phd_list_drive` · `phd_drive_folder` · `phd_add_drive_doc` | read · write · write | Drive: list · new folder · markdown doc |

_Status: REST built ✓. MCP server + npm install config: in progress this pass._
