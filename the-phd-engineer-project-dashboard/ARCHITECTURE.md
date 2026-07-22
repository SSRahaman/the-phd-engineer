# Architecture — the-phd-engineer-project-dashboard

An engineer's "big-brain" dashboard: a **mind-map of a codebase's connected file
paths (tagged by feature)** plus planning boards, so Claude grasps a large project
for few tokens. Paired with the `the-phd-engineer` Claude skill over REST + MCP.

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
domain methods (`listFlows`, `createCard`, …), each adapter implements them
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

**ADR-005 — a mind-map is one validated JSON scene.**
Context: the AI draws freely, but a scene reaches an SVG renderer + storage.
Decision: `validateScene` whitelist-copies every scene (known kinds, finite
numbers, `COLOR_RE` colours, `from`/`to` must resolve). Consequence: the AI can't
smuggle markup into SVG; the scene format spec is duplicated in the MCP server and
must stay in lock-step.

## Where things live

| Path | Role |
|------|------|
| `src/lib/store/` | storage seam + adapters — [README](src/lib/store/README.md) |
| `src/lib/flow/` | mind-map scene model — [README](src/lib/flow/README.md) |
| `src/lib/{config,api,apiKeys}.ts` | config/secrets, route helpers, keys — [README](src/lib/README.md) |
| `src/app/api/` | REST API — [README](src/app/api/README.md) |
| `src/app/` · `src/components/` | pages · client components — [README](src/app/README.md) · [README](src/components/README.md) |
| `../the-phd-engineer/mcp/dashboard.mjs` | the skill's MCP server (drives this API) |
| `../the-phd-engineer/…endpoints.md` | the living API contract |

See `ROADMAP.md` for what's built vs pending, and `START-HERE.md` for layman setup.
