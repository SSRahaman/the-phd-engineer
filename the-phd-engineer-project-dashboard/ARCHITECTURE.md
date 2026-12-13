# Architecture — the-phd-engineer-project-dashboard

An engineer's "big-brain" dashboard: a **feature-tagged index of a codebase (what
lives where, and what depends on what)** plus planning boards, so Claude grasps a
large project for few tokens. Paired with the `the-phd-engineer` Claude skill over REST + MCP.

## Shape

```
Claude / CLI ──(MCP: mcp/dashboard.mjs)──▶ REST API ──▶ lib/store (DataStore) ──▶ SQLite (default)
                                             ▲                                     └─ Postgres/MySQL/MariaDB/Mongo (later)
Browser UI ──(same-origin fetch)────────────┘          lib/store (ObjectStore) ──▶ local FS (default) / MinIO / GCS (later)
```

- **One-way data flow.** Server Component → `lib/store` → backend. Mutations:
  Client → Route Handler (`app/api/*`) → `lib/store`. `lib/*` is server-only.
- **The skill drives the dashboard over its REST API** (not a shared DB), so a
  *hosted* dashboard works identically to a local one.

## Decisions (ADRs)

**ADR-001 — the storage seam is domain-shaped, not raw SQL.**
Context: must support MongoDB alongside SQL engines. Decision: `DataStore` exposes
domain methods (`listProjects`, `createCard`, …), each adapter implements them
natively. Consequence: adding a backend is one adapter file; no caller changes. A
raw-SQL interface was rejected — MongoDB could never satisfy it.

**ADR-002 — SQLite (`node:sqlite`) is the portable default.**
Context: npm-installable, layman-runnable, SSD-relocatable, easy backup. Decision:
default DB = Node's built-in SQLite (no native build, unlike better-sqlite3); the db
is one file under `dataDir`; backup = copy the file. Consequence: zero external
services to run locally; server/cloud backends are opt-in via config/wizard.

**ADR-003 — skill ↔ dashboard over REST + MCP; API-key auth; same-origin UI trust.**
Context: the skill must reach a local OR hosted dashboard. Decision: the dashboard
exposes REST; the skill ships an MCP server that calls it with a Bearer API key
(hash-stored, shown once). The dashboard's own browser UI is trusted via
same-origin. Consequence: the LOCAL-first posture is simple and safe on one
machine; **hosted/multi-user must add real sessions** (ADR revisit in Pass 8).

**ADR-004 — the kanban is AI-only / read-only to humans.**
Context: product owner directive — the board auto-populates. Decision: `BoardView`
renders only; all writes come from Claude via the API/MCP. Humans "raise" tasks &
issues via a (planned) rich-text form; the AI organises the board. Consequence: no
drag/edit UI on the board; `@dnd-kit` is currently unused.

**ADR-005 — a mind-map is one validated JSON scene.** *(Superseded by ADR-006 — the
mind-map is gone, and its scene validator with it. Kept as the record of why it existed.)*
Context: the AI drew freely, but a scene reached an SVG renderer + storage.
Decision: every scene was whitelist-copied on write (known kinds, finite numbers,
safe colours, arrows that resolve), so the AI could not smuggle markup into SVG.

**ADR-006 — Mind-map and Structure tab removed.**
Context: the dashboard had grown a drawing surface — a canvas for mind-maps and
architecture diagrams (`/flow`, a per-project Mind-maps tab, `/api/flows`, a
dependency map redrawn after every index) and a "creative" Structure tab of
AI-authored folder zones. Decision: both are removed for good. This is a product
decision: the dashboard is the tracking source of truth for a project — its index,
its work, its memory and docs — not a drawing tool. Gone with them: the pages and
tabs, `/api/flows` and `/api/projects/{id}/structure`, the store's flow and structure
methods, `Project.structure` / `depFlowId`, and six MCP tools (`phd_list_flows`,
`phd_get_flow`, `phd_create_flow`, `phd_update_flow`, `phd_flow_icons`,
`phd_set_structure`). Kept: the Dir bubble, the Features tab, `Project.depGraph`
(the indexer still computes it), and the icon catalogue that notes, docs and the
cloud-resource notes embed — it now lives in `src/lib/icons/`, its primitive route
at `/api/icon-catalog/primitive/{code}`. Consequence: **nothing is dropped.** A
database from before the removal keeps its `flows` table and the two `projects`
columns, unread; a new one is never given them. The bin and a backend migration
both replay raw rows captured under the old shape, so they skip the retired table
and any column the live table lacks (`src/lib/store/rawRows.ts`) — and a binned
mind-map, which has nowhere to return to, refuses to restore and says why. The old
icon address `/api/flow/icon/{code}` redirects, because saved notes still carry it.

## Where things live

| Path | Role |
|------|------|
| `src/lib/store/` | storage seam + adapters — [README](src/lib/store/README.md) |
| `src/lib/icons/` | the icon catalogue (cloud products + primitives) — [README](src/lib/icons/README.md) |
| `src/lib/{config,api,apiKeys}.ts` | config/secrets, route helpers, keys — [README](src/lib/README.md) |
| `src/app/api/` | REST API — [README](src/app/api/README.md) |
| `src/app/` · `src/components/` | pages · client components — [README](src/app/README.md) · [README](src/components/README.md) |
| `../the-phd-engineer/mcp/dashboard.mjs` | the skill's MCP server (drives this API) |
| `../the-phd-engineer/…endpoints.md` | the living API contract |

See `ROADMAP.md` for what's built vs pending, and `START-HERE.md` for layman setup.
