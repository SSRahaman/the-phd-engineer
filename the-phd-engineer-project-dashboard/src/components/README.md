# `src/components/` — client components

Interactive leaves only (`"use client"`). Pages are Server Components that fetch
data; these are the parts that need the browser.

| Component | What it does | Notes |
|-----------|--------------|-------|
| `FlowCanvas.tsx` | Renders a validated mind-map scene as a dependency-free SVG canvas: nodes with label + file `path` + feature `tag`, auto-routed elbow arrows, pan/zoom/select. | **Viewer** — Claude builds the scene via API/MCP. The world is one `<g transform>` so pan/zoom re-renders only the transform. Functional subset of kflow's router. |
| `BoardView.tsx` | Read-only kanban render. | **`>>> RULE`: read-only** — the board is AI-populated via API/MCP (`phd_add_card`/`phd_move_card`); humans never add/drag. Do not re-add inputs or drag. |
| `KeysManager.tsx` | Create / list / revoke API keys; shows a new raw key once. | The key is what the CLI/skill pastes. |
| `ProjectView.tsx` | The project "brain" page — tabs: Overview (repo/tech/size/setup), Dir bubble, Features, Tasks, Issues, Memory, Roadmap. | Reads the indexer's output; **`>>> RULE`: never hand-edits the feature↔dir map** — "Re-index" re-runs the automation. Rich-text task/issue bodies + a searchable project dropdown are a later pass. |
| `DirBubble.tsx` | Dependency-free circle-pack (spiral placement) of the directory tree; click a folder to drill in. Exports `humanBytes`. | Fed by `Project.dirTree`. |
| `NewFlow.tsx` · `NewBoard.tsx` · `NewProject.tsx` | Small create controls that POST to the REST API. `NewProject` surfaces the unique-name 409. | — |
| `ThemeToggle.tsx` | Light-default theme toggle; stamps `[data-theme]`, persists to localStorage. | — |

## House rules

- **No Unicode emoji in UI chrome** — use `lucide-react` icons.
- **Inputs are borderless** and lift on focus (`.input`) — never a border/ring.
- Respect `prefers-reduced-motion`.
