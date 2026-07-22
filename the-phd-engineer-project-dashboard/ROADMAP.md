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

## ⏳ Pending — sequenced

### Pass 3 — Rich-text tasks & issues
- User **raises** a task or issue in **rich text** — port kflow's `RichEditor`
  (Tiptap) + the **abbreviation / `$`-menu** setup from `kflow-next copy`.
- Create form: **searchable, auto-populated project dropdown** (autocomplete over
  the projects list).
- (The kanban stays AI-only; raised items feed the AI, which organises the board.)

### Pass 4 — Codebase indexer (the automation)
- Walk a project's `rootPath` → directory tree + sizes + detected tech stack →
  feeds the dir bubble, the feature↔dir map, and the dependency mind-map.
- Designed to scale toward large (300 GB) codebases (bounded, incremental).
- This is the automation that keeps feature↔dir refs current — never manual.

### Pass 5 — Files: MD viewer/store + Drive
- **Markdown viewer + store** — render & keep `.md` docs.
- **Drive** — port kflow's MinIO-backed file manager (folders, sharing, uploads,
  path-guarded keys) onto the `ObjectStore` seam.

### Pass 6 — Git integration
- Authenticated **GitHub + GitLab** connection: clone, push, pull, PR, merge,
  version travel (back/forward). Per the product owner: "easy to push and pull".

### Pass 7 — Setup wizard + more backends
- First-run UI wizard: choose DB (Postgres / MySQL / MariaDB / MongoDB) + object
  store (MinIO / Google Cloud Storage), local **or** remote (Cloud SQL + Cloud
  Storage); SSD relocation; **easy backup + restore**. Native Claude + GCP.

### Pass 8 — Teacher mode + hosted multi-user auth
- Teacher mode (teach an engineer or a non-programmer).
- Real sessions replacing same-origin trust for hosted deployments.
