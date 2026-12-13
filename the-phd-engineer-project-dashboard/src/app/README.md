# `src/app/` — App Router (pages + API)

Server Components fetch from `lib/store` and render; interactive pieces are the
client components in `src/components`.

| Route | Page | Reads |
|-------|------|-------|
| `/` | Dashboard home — tiles + storage status | projects, flows, boards |
| `/flow` | Mind-map list + New | `listFlows` |
| `/flow/[id]` | Full-screen `FlowCanvas` | `getFlow` |
| `/boards` | Board list + New | `listBoards` |
| `/boards/[id]` | Read-only kanban (`BoardView`) | `getBoard` |
| `/projects` | Project list + create (name unique) | `listProjects` |
| `/projects/[id]` | Rich project "brain" (`ProjectView`) — overview, dir bubble, features, tasks, issues, memory, roadmap | `getProject` + items/memory/roadmap |
| `/drive` | Workspace file manager (`DriveManager`) — folders, uploads, markdown docs | — (client) |
| `/raise` | Raise a task/issue in rich text against any project (`RaiseItem` + searchable `ProjectPicker`) | — (client) |
| `/abbreviations` | `$`-menu abbreviation setup (`AbbrManager`) | — (client) |
| `/keys` | API-keys manager (`KeysManager`) | — (client fetches) |
| `/guide` | The **Guide book** (`GuideView`) — onboarding: setup, connect Claude, the SOP loop, every command + tool. Also at `/api/guide` for Claude. |
| `/settings` | Settings — the **Git-account vault** (`ForgeVault`): connect GitHub/GitLab tokens once, assign per project | — (client fetches) |
| `/api/*` | REST API | see [api/README.md](api/README.md) |

- `layout.tsx` — sidebar nav + `ThemeToggle`; `globals.css` — the design system
  (light-default tokens; no-emoji + borderless-input house rules).
- Pages are `force-dynamic` (data is per-request).

Planned routes (see `ROADMAP.md`): `/docs` (MD viewer), `/drive`.
