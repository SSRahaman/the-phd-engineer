# the-phd-engineer-project-dashboard — API endpoints

> **Living document — keep in lock-step with the dashboard.** Whenever a route or
> MCP tool is added, changed, or removed in `the-phd-engineer-project-dashboard`,
> update this file in the same change. This is the contract the `the-phd-engineer`
> skill (and its MCP server) use to drive the dashboard, local **or** hosted.

## Connection

The skill/MCP reads the dashboard location + token from the **first source that has them**:

1. **The project's own `tpe-api-key.json`** — `{ api_key, url }`, written into the project
   folder when the project is created (git-ignored). Looked up in `$PHD_PROJECT_DIR` or the
   cwd, so working *inside* a project just picks up its key with nothing to paste.
2. **Env** — `PHD_DASHBOARD_URL` + `PHD_API_TOKEN`.
3. **`~/.the-phd-engineer/config.json`** — `{ "dashboardUrl", "apiToken" }` (written by the
   `npm install` install prompt).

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
| GET | `/api/guide` | — | the in-app Guide book: `{ sections }` (or `?format=md` → one markdown doc). How to set up + connect Claude + the working loop + the command/tool reference. Read-only. |
| GET | `/api/flow/icons` | — | `{ primitives, gcp, counts }` — the icon catalog for scene icon nodes: architecture primitives (`{kind:"icon", builtin:"server"}`) + **225 Google Cloud products in Google's real artwork** (`{kind:"icon", gcp:"gcp:cloud_run"}`). `?q=` filters by product name/code; `?format=list` returns a compact `code — name` text listing. The codes ship with the package, so they are **identical on every install** |
| GET | `/api/health` | — | `{ ok, app, setupComplete, db:{backend}, objects:{backend}, hasApiToken }` — probe reachability + which backends are live |


### .claude workspace (read-only)
Read-only scan of a `.claude` folder — Sessions / Memory / Skills. Path-guarded, bounded, never writes.
| Method | Path | Body | Returns |
|--------|------|------|--------|
| GET | `/api/claude?scope=global` \| `?scope=project&id=` | — | `{ root, exists, sessions[], memory[], skills[] }` — global `~/.claude` or a project`s `<rootPath>/.claude` |
| GET | `/api/claude/file?scope=&id=&rel=` | — | a file under that root (path-guarded): a `.jsonl` session → `{ turns }`; else `{ content, truncated }` |

### Ports — local dev servers
Every LISTENING localhost port, each classified `protected` (system/infra) or user-hosted. **SAFETY: only a port the user hosts may be killed** — killable ⇔ owned by the current user AND cwd under `$HOME` AND not a known DB/cache/OS process; anything else is `protected` and the kill endpoint REFUSES it (server-side, so it doesn't depend on the UI).
| Method | Path | Body | Returns |
|--------|------|------|--------|
| GET | `/api/ports` | — | `{ ports: OpenPort[] }` — `OpenPort = { port, pid, command, user, cwd, purpose, protected, reason }` |
| POST | `/api/ports/kill` | `{ port }` | `{ ok, killed }` — SIGTERM→SIGKILL a user-hosted port; **400** for a protected/system or unknown port |

### Projects — the codebases you manage
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects` | — | `Project[]` |
| POST | `/api/projects` | `{ name, rootPath, framework?, frappeApp? }` | `Project & { keyFile }` (201) — **name is UNIQUE** (409); **rootPath is REQUIRED** and must be a usable folder (400 otherwise); `framework` = the stack (`frappe`\|`nextjs`\|`react`\|`react-native`\|`nodejs`\|`python`\|`django`\|`rust`\|`zig`\|`javascript`\|`vanilla`\|`other`); **for `frappe`, `rootPath` is the BENCH and `frappeApp` names the app under `apps/` that IS the project** (git lives at `<rootPath>/apps/<frappeApp>`); **auto-creates the project's board**; **writes a git-ignored `tpe-api-key.json` (`{api_key,url}`) into the folder** and revokes any key a prior file held. `keyFile = { ok, url? , warning? }` |
| GET | `/api/projects/{id}` | — | `Project` (full: metadata + indexed tech/tree/features) |
| GET | `/api/projects/{id}/context` | — | **One-call situational awareness** (call it FIRST to resume cold): `{ project(+philosophies), group(shared-service siblings, or null), summary, sop, recentLog(session-stamped), memory, tasks, issues, roadmap, boards(columns+cards+moveCount), git(local status), recommendedSkills(companion skills for the detected stack), humanFeedback(UAT feedback/rework awaiting you), activity }`. `group` = `{ id, ref, name, description, role(this project's), siblings:[{id,name,ref,role,framework}] }` — the connected projects that share services, so you read the cross-project picture. `frappeApps` (Frappe projects only, else null) = `{ projectApp, owned:[names], core:[names], note }` — **core apps are READ-ONLY (explore, never edit); only `owned` apps are yours to change.** |
| PATCH | `/api/projects/{id}` | subset of `{ name, rootPath, description, repoUrl, forgeCredentialId, githubUrl, gitlabUrl, homepage, setupGuide, aiPhilosophy, uiPhilosophy, brandColor, framework, frappeApp, groupId, groupRole }` | `Project` — `repoUrl` = push/PR target (user-set); `forgeCredentialId` = assigned Git account; philosophies markdown; `brandColor` hex; `framework` = stack; `frappeApp` = which app under the bench's `apps/` is the project (drives git for Frappe); `groupId`/`groupRole` = the project group it's connected to + its role (`""` clears) |
| DELETE | `/api/projects/{id}` | — | `{ ok:true }` |
| POST | `/api/projects/{id}/index` | — | `{ ok, sizeBytes, fileCount, tech, features, project }` — **runs the indexer** (walks rootPath → size, tech stack, dir tree, feature↔dir map). **For a Frappe project it walks the app dir `<bench>/apps/<frappeApp>`, not the whole bench** (the bench is framework code + env + node_modules). Automation; never hand-edit the map. |
| GET | `/api/projects/{id}/frappe` | — | `{ path, isBench, isApp, appName?, apps:[{name,version,branch,core}], sites[] }` — native local-Frappe scan of the project folder (bench? apps + sites?). Read-only, on-disk. **`core`** = a default/official Frappe app → the AI treats it as READ-ONLY (explore, never edit); only your own apps are editable. |
| POST | `/api/projects/{id}/keyfile` | — | `{ ok, url? , warning? }` — writes (or **regenerates**) the project's git-ignored **`tpe-api-key.json`** into its folder, revoking any key a prior file held. For an EXISTING project (create writes it automatically). Needs a `rootPath`. |

`Project = { id, name, slug, rootPath, description, githubUrl, gitlabUrl, homepage, setupGuide, sizeBytes, fileCount, indexedAt, techStack:[{name,url,kind}], dirTree, features:[{name,tag,dirs}], createdAt, updatedAt }`

### Cross-project work
| Method | Path | Body | Returns |
|--------|------|------|--------|
| GET | `/api/all-work` | — | `{ projects[], items[] }` — every project`s OPEN items (task/bug/improvement), each stamped with its project. Powers the /work view. |

### Project groups — connected projects that share services
A **group** is a product/system of related projects (e.g. a Frappe backend + a React-Native app + a Node.js cloud service). Membership is on the projects (`groupId`+`groupRole` via PATCH /api/projects). It's a **reference for the AI**: `/context` returns the project's `group` with its siblings so cross-project context is understood; connecting projects moves no code. Deleting a group **detaches** its members (never deletes the projects).
| Method | Path | Body | Returns |
|--------|------|------|--------|
| GET | `/api/groups` | — | `ProjectGroup[]` — each with `members:[{id,name,ref,role,framework}]` |
| POST | `/api/groups` | `{ name, description? }` | `ProjectGroup` (201) — `description` = markdown (how they share services); gets a `#grp` ref |
| GET | `/api/groups/{id}` | — | `ProjectGroup & { members[] }` |
| PATCH | `/api/groups/{id}` | subset of `{ name, description }` | `ProjectGroup` |
| DELETE | `/api/groups/{id}` | — | `{ ok:true }` — members detached (`group_id`/`group_role` nulled), projects kept |

### App-wise connected projects — a Frappe bench only
A **group** connects whole projects; this connects **one app of a bench** to another project. A bench is a container of independent apps, so a single group membership can't say different things about `yoddha` and `chaizup_toc`. Frappe projects only — a single-codebase project uses groups.

One row is a **directed statement** ("app X of this bench works with project Y") and it is **read from both ends**, so the far end sees it without a second row that could drift. `connected_app` is stored `''` and never `NULL` — SQL doesn't compare NULLs, so a NULL would slip past the UNIQUE and let the same connection be created without limit.

| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/connections?app=` | — | `{ frappe:boolean, connections: AppConnectionView[] }` — each with `inbound`, `otherName/otherRef/otherFramework/otherRootPath`. `?app=` narrows the **outbound** half to one app; inbound is never filtered (the far end chose which of *its* apps) |
| POST | `/api/projects/{id}/connections` | `{ app, connectedId, connectedApp?, role?, note? }` | `AppConnection` (201). **400** if the project isn't Frappe, if `app` isn't really an app of this bench, or if `connectedApp` isn't an app of the far bench. **409** on a duplicate |
| PATCH | `/api/connections/{id}` | subset of `{ role, note }` | `AppConnection` — `note` is sanitized HTML |
| DELETE | `/api/connections/{id}` | — | `{ ok:true, binned:true }` — goes to the **Bin**, restorable to the same app |

### The briefing — the mission, handed over with the work
Everything the AI must not be working without: the **SOP**, the **connected projects with real folder paths**, and **§1/§3** of the standing prompt — composed **live**, so it is current as of the request.

| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/briefing?app=&format=md` | — | `Briefing` = `{ project{path,benchPath}, app, sop[], before, after, connected[], connectedText, markdown }`. `?format=md` returns the paste-ready markdown |

It is also **attached to the moment work is picked up**, so there is no order of operations in which the AI ends up holding a ticket without the rules that govern it:
- `PATCH /api/cards/{id}` with `toColumnId` → response carries `briefing` (AI callers only; the browser already has it on screen). Pass `app` to scope it.
- `GET /api/cards/{id}` → the card **+ `briefing`**.
- `GET /api/items/{id}` and `PATCH /api/items/{id}` → the task/issue **+ `briefing`**, scoped to the item's own app. `GET` takes the item's **id** or its **#ref** — it used to accept only the ref, so a real id answered 404.
- `GET /api/projects/{id}/context` → **`connected[]`**, the same resolved list with paths.
- `GET /api/projects/{id}/template` → **`connected`**, the markdown block appended to every prompt copy (never stored in §1/§3, so an edited section can't hold a stale path).

### Project tasks & issues
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/items?kind=&app=` | — | `ProjectItem[]` (kind = task\|issue\|improvement). **`app` scopes it**: omitted means the bench's OWN items only, never every app's — the board is the one view that shows them all |
| POST | `/api/projects/{id}/items` | `{ kind:task\|issue\|improvement, title, body?, dirRef?, app? }` | `ProjectItem` (201) — `body` is **rich-text HTML, server-sanitized**; `dirRef` = module/dir it concerns; status `open`; gets a **#ref** (`task34`/`bug34`/`imp34`) |
| PATCH | `/api/items/{id}` | `{ status }` **or** `{ app }` **or** `{ toColumnId }` | `ProjectItem` — status (open\|closed\|resolved), **re-file it** under a Frappe bench app (`""` = the bench itself; format-checked), or **move it to a board lane** (`""` = back to To do; the lane must be on this project's board). A lane move leaves `status` alone and returns the same `briefing` a card move does |
| DELETE | `/api/items/{id}` | — | `{ ok:true }` |

`ProjectItem = { id, ref, projectId, kind, status, title, body, dirRef, appRef, columnId, createdAt, updatedAt }` — `ref` is `#task34`/`#bug34`.
`columnId` is the board LANE the work sits in (`null` = To do). It carries **no foreign key** on purpose — a card CASCADEs with its lane, an item must survive one — so a lane that has been deleted resolves back to the backlog in `lib/boardLanes`. The lane is independent of `status`: the lane says where the work IS, the status says whether it is still open.
`appRef` is the **Frappe bench app** the item's work is in (`null` = the bench itself). It is set when raised (`app`), CHANGEABLE afterwards (`PATCH { app }`) because an item inherits whatever scope was showing, and it scopes the `briefing` returned with the item. `GET …/items` with no `?app=` returns only the bench's own items — the board is the exception, it shows every app's, each carrying its `appRef`.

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
Read-and-act over a project's **local** repo. Shells out to `git` (execFile, no shell). `git status` is included in `/context`. Push/pull use the **user's ambient git auth** — the dashboard stores no credential; a call needing auth fails fast (`GIT_TERMINAL_PROMPT=0`). **Repo location:** normally the project's `rootPath`; **for a Frappe project it's the app repo `<bench>/apps/<frappeApp>`** (a bench root is not a git repo — each app is). Every git route (status/log/prs/pull/push/checkout/pr) resolves this the same way via `codeRoot`.
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/git` | — | `GitStatus` — fast, local (no network) |
| GET | `/api/projects/{id}/git/log?limit=` | — | `{ commits:[{hash,short,subject,author,date}] }` — history for **version travel** |
| GET | `/api/projects/{id}/git/prs` | — | `{ forge:{host,owner,repo,configured,hint,currentBranch,webUrl}, prs:[Pr] }` — open PRs/MRs |
| POST | `/api/projects/{id}/git` | `{ action: "fetch" }` | `{ status }` — fetches the remote so `behind` is real (the **"changes to pull"** signal) |
| POST | `/api/projects/{id}/git` | `{ action: "pull" }` | `{ ok, output, status }` — **fast-forward only** |
| POST | `/api/projects/{id}/git` | `{ action: "push" }` | `{ ok, output, status }` — pushes the current branch |
| POST | `/api/projects/{id}/git` | `{ action: "push-token" }` | `{ ok, output, status }` — push to `repoUrl` with the project's **assigned credential** (no ambient auth needed) |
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
Deletes are **soft** — a removed note keeps its row (`deletedAt`) so it can be revived; nothing the next session needs is lost.
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/projects/{id}/memory` | — | `MemoryEntry[]` (live notes) |
| GET | `/api/projects/{id}/memory?trash=1` | — | `MemoryEntry[]` (removed, revivable) |
| POST | `/api/projects/{id}/memory` | `{ content, author? }` | `MemoryEntry` (201) |
| DELETE | `/api/memory/{id}` | — | `{ ok:true }` (soft — sets `deletedAt`) |
| POST | `/api/memory/{id}/revive` | — | `{ ok:true }` (clears `deletedAt`) |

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
| GET | `/api/boards?projectId=` | — | `Board[]`, each with `counts` (per-lane totals **including** the mirrored tasks/bugs) plus `cards` / `items` tallies |
| POST | `/api/boards` | `{ title, projectId? }` | `Board` (201) — seeded with **To do / Working on it / Testing / UAT / Done** (UAT lane `kind:"uat"`). **Legacy:** boards are now auto-created 1:1 with projects (see below); the UI no longer offers manual create |
| GET | `/api/boards/{id}` | — | `Board & { columns: Column[], cards: Card[], items[], counts[] }` — each card carries `moveCount` (shift tally) and `appRef` (its Frappe bench app); `items` mirrors the project's OPEN tasks/bugs/improvements **across every app**, each with its own `appRef` and the `columnId` of its lane |
| DELETE | `/api/boards/{id}` | — | `{ ok:true }` — **legacy:** the UI no longer deletes boards standalone (a board dies with its project) |

> **One definition of "what is on this board".** `items` (the project's OPEN tasks/bugs/improvements, every app's, **each in the lane it sits in**) and `counts` (per-lane totals that already include them) are composed by `src/lib/boardWork.ts` and returned by **every** board reader — `GET /api/boards/{id}`, `GET /api/boards`, `GET /api/projects/{id}/context` and the board page. Add a reader, call that; never re-derive it, or the AI and the screen will disagree about what is on the board.

> **One board per project, auto-created (user directive).** Every project gets exactly one board on creation, and it's removed with the project. There is no hand-creating or hand-deleting a board from the UI — `phd_get_board` / `phd_list_boards` find the existing one.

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
| POST | `/api/cards` | `{ columnId, title, body?, tags?, app? }` | `Card` (201) — `app` = the Frappe bench app the work belongs to (omit / `""` = the bench itself; format-checked) |
| PATCH | `/api/cards/{id}` | edit: `{ title?, body?, tags?, priority?, app? }` **or** move: `{ toColumnId, toPosition, note?, app? }` | `Card` or `{ ok:true }` — on an **edit** `app` SETS the card's app (`""` clears it); on a **move** it only scopes the returned `briefing`, which already defaults to the card's own app |
| DELETE | `/api/cards/{id}` | — | `{ ok:true }` |
| GET | `/api/cards/{id}/history` | — | `{ moves: CardMove[] }` — the card's whole lifecycle (created · edited · shifts · UAT feedback), newest first, each timestamped |
| POST | `/api/cards/{id}/feedback` | `{ note(rich HTML), rework?, toColumnId? }` | `{ ok, feedback }` (201) — **human carve-out** (see below) |

`Card = { id, ref, columnId, appRef, title, body, tags[], priority, position, createdAt, updatedAt, moveCount? }`.
`tags` are feature tags — the same vocabulary the mind-map nodes use, so work links to files.
`appRef` is the **Frappe bench app** the card's work belongs to (`null` = the bench itself). A bench holds many apps behind ONE board, so this is what tells a reader — and Claude — which `apps/<app>` the card is about. It is set at creation (`app`) and can be changed later like any other field (the change lands in the card's history as *Edited app*). It also **defaults the `briefing`** returned by `GET /api/cards/{id}` and by a move, so claiming a card hands back that app's SOP, path and connections.

`CardMove = { id, cardId, kind:"move"|"feedback"|"create"|"edit", fromCol, toCol, note, by:"ai"|"you", createdAt }` — **create** (card added, `toCol` = its column), **edit** (`note` = what changed, e.g. "Edited title, description"; a no-op edit records nothing), a cross-column **move** (`note` = purpose/remarks), or **feedback** (a UAT note). Every row carries `createdAt`, rendered "12-Jan-2026 12:00 am". `moveCount` counts only `move` rows.

> **Board write policy.** Both a **person and Claude** write to the board: cards can be added, edited, moved and deleted from the UI *and* via the API/MCP — every such event lands in the card's timestamped history. The **UAT lane** is where a person reviews: they leave rich-text `note` feedback, `rework` (moves the card back to `toColumnId` with the reason), or accept. `POST …/feedback` is guarded like every write; `by` is `"you"` for the same-origin browser, `"ai"` for a keyed caller. A rework fires an activity event (the live-notification ring twinkles).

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

> The protected default folder **`mind-map`** holds a project's own uploaded map icons
> (Insert dock → "My icons"); an icon node then references the asset id:
> `{kind:"icon", asset:"<assetId>"}`.

### Cloud product icons — Google's real artwork
Google's official product icons ship **inside the package** (generated by
`scripts/import-gcp-icons.mjs`), so the codes and names are **identical on every
install** — a mind-map drawn on one machine renders the same on another, and Claude can
pick an icon by name without the app running. The full indexed catalogue is also a skill
reference: `references/gcp-icons.md`.

**Identity vs artwork:** the **code** (`gcp:cloud_run`) and **name** are permanent —
icons can never be renamed and new codes can't be invented. Only the *picture* is
replaceable (for when Google rebrands): upload once and **every existing use updates
automatically**, because nothing references a filename.

| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/gcp-icons/{code}` | — | the icon SVG — the owner's replacement if one exists, else the shipped artwork (sandboxed CSP + nosniff) |
| GET | `/api/gcp-icons/overrides` | — | `{ codes }` — which products currently have replacement artwork |
| POST | `/api/gcp-icons/overrides?code=` | **raw SVG bytes** | `{ code, replaced:true }` (201) — the code must already exist in the catalog; SVG sanitized; ≤2 MB |
| DELETE | `/api/gcp-icons/overrides?code=` | — | `{ code, restored:true }` — back to the shipped artwork |
| GET | `/api/flow/icon/{code}` | — | an architecture **primitive** (server, database, queue…) as a standalone SVG, so an icon embedded in a note renders like the one on the map |

### Resources — the team's cloud product knowledge
Per-product notes: **what it is** in plain language, **when to use it**, and **when NOT
to**. Claude should read these *before* proposing a deployment or drawing an
architecture — they say how the products are actually used here, which vendor docs
can't. Docs are stored on the ObjectStore at `gcp-docs/{code}.md` (keyed by the stable
icon code, so they travel with backups). **Every save regenerates the skill reference
`references/cloud-resources.md`**, so the knowledge reaches Claude on that machine with
no extra step. Users may add products the built-in catalogue lacks (a new Google
service, or another vendor).

| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/resources` | — | `{ items, counts, skill:{dir,present} }` — every product + whether it has notes. `?q=` search, `?documented=1` filter |
| POST | `/api/resources` | `{ name, vendor? }` | `CustomProduct` (201) — add a product the catalogue lacks (vendor = code prefix, default `gcp`) |
| PUT | `/api/resources` | — | `{ written, path, documented }` — force a rewrite of the skill reference (normally automatic) |
| GET | `/api/resources/{code}` | — | `{ code, name, markdown, hasDoc, builtin }`; **`?format=md` → the raw markdown** (what Claude reads). An undocumented product returns a starter template, not a blank |
| PUT | `/api/resources/{code}` | `{ markdown }` | `{ code, name, saved:true }` — empty markdown clears the notes |
| DELETE | `/api/resources/{code}` | — | `{ code, removed:true }` — user-added products only; built-ins can be cleared, never deleted |

`ResourceEntry = { code, name, origin:"gcp"|"custom", set?, hasDoc, updatedAt? }`.
Keep the headings **What it is (in plain language) · When to use it · When NOT to use it ·
What we use it for here** — the skill digest is generated from them.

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

### Git accounts — the forge token vault (Settings)
Many **named** GitHub/GitLab credentials. Each is **validated** on add (the provider `/user` endpoint), then **AES-256-GCM encrypted at rest** (`lib/secret.ts`, key from `PHD_SECRET` or a chmod-600 `forge.key`). The raw token is never returned — only a masked `tokenTail`. Projects pick a default via `PATCH /api/projects/{id} { forgeCredentialId }`; push/PR then use it (falling back to an env token).
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/settings/forge` | — | `{ credentials: ForgeCredential[], env:{github,gitlab} }` (masked) |
| POST | `/api/settings/forge` | `{ label, host, tokenType, token }` | `ForgeCredential` (201) — validated then encrypted; **400** if the provider rejects it |
| DELETE | `/api/settings/forge/{id}` | — | `{ ok:true }` (assigned projects fall back to unassigned) |

`ForgeCredential = { id, label, host(github|gitlab), tokenType(fine-grained|classic|pat), username, tokenTail, createdAt, lastUsedAt }`. **The token itself never leaves the server.**

`POST /api/projects/{id}/git { action:"push-token" }` pushes the current branch to the project's `repoUrl` using its assigned credential's token (injected into a one-shot push URL, scrubbed from any error). `GET …/git/prs` also returns `forge.assigned` + `forge.availableCredentials` for the picker.

### Storage & backups (Pass 12 — the setup wizard)
The workspace is ONE portable folder (SQLite file + every object). Moving it is copy-verify-switch-delete; the live stores are rebuilt in place, so **no restart** is needed.
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/settings/storage` | — | `{ dataDir, dbBackend, objectBackend, sizeBytes, free, volumes[], setupComplete }` — `volumes` are mounted drives (external SSDs flagged) |
| POST | `/api/settings/storage` | `{ action:"use-local" }` | one-click local setup (file-based DB + local uploads), marks setup complete |
| POST | `/api/settings/storage` | `{ action:"relocate", dir }` | move the workspace (e.g. onto an SSD). Refuses a non-empty target; source is kept until the copy verifies |
| POST | `/api/settings/storage` | `{ action:"test-db", backend, host, port? }` | probe a DB server. MySQL/MariaDB return `proof:"handshake"` **with the server version**; others report reachability (`proof:"reachable"`) |
| GET | `/api/settings/backup` | — | `{ backups[], backupDir }` (newest first) |
| POST | `/api/settings/backup` | `{ action:"create", note? }` | `{ backup }` (201) — snapshot of the whole workspace + `manifest.json` |
| POST | `/api/settings/backup` | `{ action:"restore", name }` | restore over the live workspace — **takes a safety snapshot first** (returns `safetyBackup`) |
| POST | `/api/settings/backup` | `{ action:"restore-external", path }` | restore from a backup folder ANYWHERE (external SSD / another machine); accepts a `phd-backup-*` folder or a data dir with `phd.db`. Safety snapshot first |
| POST | `/api/settings/backup` | `{ action:"delete", name }` | `{ ok }` |
| POST | `/api/settings/storage` | `{ action:"reset", confirm:"RESET", backupFirst? }` | **erase everything & re-run setup** — backs up first (aborts if that fails); requires the exact `confirm:"RESET"` |

> Backups live in `phd-backups/` **beside** the data dir, so they travel with it onto an SSD. In the default local mode the DB (SQLite file) + all objects sit in ONE folder, so a snapshot is a **complete, lossless** copy (manifest `complete:true`); with a server DB the snapshot flags `complete:false` (files only — back the DB up separately). They contain the whole workspace (including the encrypted token vault) — gitignored, never commit them. Non-SQLite DB adapters (MongoDB / Cloud SQL) and MinIO/GCS objects are still pending: the wizard verifies a connection today and the app keeps running file-based until those adapters ship.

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
| `phd_guide` | read | GET /api/guide?format=md — the Guide book (setup, connect, SOP, tool reference) |
| `phd_flow_icons` | read | GET /api/flow/icons — the icon catalog (primitives + 225 real Google Cloud products). Optional `q`. **Call before drawing an architecture diagram** so you use real codes |
| `phd_resources` | read | GET /api/resources — every cloud product + whether it has use-case notes (`q`, `documented`) |
| `phd_resource_doc` | read | GET /api/resources/{code}?format=md — one product's **when to use / when NOT to use** notes. **Read before recommending or deploying that product** |
| `phd_add_resource` | write | POST /api/resources — add a product the built-in catalogue lacks |
| `phd_set_resource_doc` | write | PUT /api/resources/{code} — write a product's use-case notes (refreshes the skill reference) |
| `phd_list_projects` | read | GET /api/projects |
| `phd_list_flows` | read | GET /api/flows |
| `phd_get_flow` | read | GET /api/flows/{id} |
| `phd_create_flow` | write | POST /api/flows |
| `phd_update_flow` | write | PUT /api/flows/{id} |
| `phd_list_boards` | read | GET /api/boards (each board carries `counts`) |
| `phd_get_board` | read | GET /api/boards/{id} (columns carry `kind`; cards carry `moveCount` + `appRef`) |
| `phd_card_history` | read | GET /api/cards/{id}/history (created · edited · shifts · UAT feedback — read before reworking) |
| `phd_create_board` | write | POST /api/boards (legacy — boards auto-create per project) |
| `phd_add_card` | write | POST /api/cards (pass `app` on a Frappe bench) |
| `phd_move_card` | write | PATCH /api/cards/{id} (pass `note` = why it moved; the `briefing` back defaults to the card's app) |
| `phd_get_project` | read | GET /api/projects/{id} |
| `phd_project_context` | read | GET /api/projects/{id}/context (**call first** — resume everything in one shot) |
| `phd_list_items` | read | GET /api/projects/{id}/items (pass `app` on a bench — without it you get only the bench's own items, never every app's) |
| `phd_list_memory` | read | GET /api/projects/{id}/memory (`removed=true` → revivable) |
| `phd_create_project` | write | POST /api/projects |
| `phd_index_project` | write | POST /api/projects/{id}/index |
| `phd_raise_item` | write | POST /api/projects/{id}/items (body=rich text, dirRef, `app` on a bench, → #ref) |
| `phd_set_item_status` | write | PATCH /api/items/{id} |
| `phd_set_item_app` | write | PATCH /api/items/{id} `{ app }` — re-file it under a bench app (`""` = the bench itself) |
| `phd_move_item` | write | PATCH /api/items/{id} `{ toColumnId }` — move a task/bug through the lanes like a card |
| `phd_add_memory` | write | POST /api/projects/{id}/memory (markdown/rich — non-negotiable, log as you learn) |
| `phd_delete_memory` · `phd_revive_memory` | write | soft-remove / restore a memory note (DELETE /api/memory/{id} · POST …/revive) |
| `phd_add_roadmap` | write | POST /api/projects/{id}/roadmap |
| `phd_resolve_ref` | read | GET /api/ref/{ref} (#proj/#task/#bug) |
| `phd_list_log` · `phd_log` | read · write | GET/POST /api/projects/{id}/log (`phd_log` stamps your Claude `sessionId` — always pass it; env `CLAUDE_SESSION_ID` is a fallback) |
| `phd_list_sop` · `phd_add_sop` | read · write | GET/POST /api/projects/{id}/sop |
| `phd_git_status` · `phd_git_log` · `phd_git_prs` | read | GET /git · /git/log · /git/prs |
| `phd_git_fetch` · `phd_git_pull` · `phd_git_push` | write | POST /git `{action}` — check-remote / ff-only pull / push (ambient auth) |
| `phd_git_checkout` | write | POST /git `{action:checkout, ref}` — version travel |
| `phd_git_create_pr` · `phd_git_merge_pr` · `phd_git_push_token` | write | POST /git — PRs + push via the project's **assigned credential** (Settings), else env |
| `phd_update_project` | write | PATCH /api/projects/{id} (meta + philosophies + brand) |
| `phd_list_assets` · `phd_list_folders` | read | GET assets / folders |
| `phd_add_folder` · `phd_set_icon` | write | POST folders / icons |
| `phd_tag_asset` · `phd_set_palette` | write | PATCH asset tags / POST palette |
| `phd_list_cheatsheets` · `phd_set_cheatsheet` | read · write | library cheatsheets (version-specific) |
| `phd_set_structure` | write | POST /api/projects/{id}/structure (creative folder-zone map) |
| `phd_read_file` · `phd_list_docs` · `phd_add_doc` | read · read · write | dir-wise .md + authored dev/user docs |
| `phd_list_drive` · `phd_drive_folder` · `phd_add_drive_doc` | read · write · write | Drive: list · new folder · markdown doc |
| `phd_list_ports` · `phd_kill_port` | read · write | GET /api/ports · POST /api/ports/kill — free a stray dev-server port; **only user-hosted ports, never system/DB** (server-enforced) |

**74 tools.** Writes (`PHD_MCP_WRITE=1`) cover: flows · boards/cards · projects ·
items · memory (add · **soft-delete · revive**) · roadmap · log · SOP · assets/folders/icons ·
palette · cheatsheets · structure · docs · Drive · git · Frappe serve/ops · **ports (kill user-hosted only)** · **resources**.

_Status: REST + MCP built ✓ and in lock-step with this doc._
