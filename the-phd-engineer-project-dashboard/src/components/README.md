# `src/components/` — client components

Interactive leaves only (`"use client"`). Pages are Server Components that fetch
data; these are the parts that need the browser.

| Component | What it does | Notes |
|-----------|--------------|-------|
| `FlowCanvas.tsx` | Renders a validated mind-map scene as a dependency-free SVG canvas: nodes with label + file `path` + feature `tag`, auto-routed elbow arrows, pan/zoom/select. | **Viewer** — Claude builds the scene via API/MCP. The world is one `<g transform>` so pan/zoom re-renders only the transform. Functional subset of kflow's router. |
| `BoardView.tsx` | Kanban render (client) — lanes To do → Working on it → Testing → UAT → Done. Cards open a **drawer**: body, tags, a **move-count** badge, and the **history timeline** (each shift's From→To + purpose/remarks, plus UAT feedback, `by` Claude/You, timestamped). | **`>>> RULE`: AI-populated** via API/MCP (`phd_add_card`/`phd_move_card`) — **one carve-out**: on the **UAT** lane (`kind:"uat"`) a human may leave rich-text feedback + **Request rework** (moves the card back, logs the reason). No other human writes; no drag. |
| `KeysManager.tsx` | Create / list / revoke API keys; shows a new raw key once. | The key is what the CLI/skill pastes. |
| `ProjectView.tsx` | The project "brain" page — tabs: Overview (repo/tech/size/setup), Dir bubble, Features, Tasks, Issues, Memory, Roadmap. | Reads the indexer's output; **`>>> RULE`: never hand-edits the feature↔dir map** — "Re-index" re-runs the automation. Rich-text task/issue bodies + a searchable project dropdown are a later pass. |
| `DirBubble.tsx` | Dependency-free circle-pack (spiral placement) of the directory tree; click a folder to drill in. | Fed by `Project.dirTree`. `humanBytes` lives in `lib/fmt.ts` (server+client safe). |
| `GitTab.tsx` | The project **Git** view — scans on open + fetches the remote, **alerting (amber banner) when there are commits to pull**. Branch/upstream, remote link, ahead/behind, dirty files, latest commit; gated **Pull (ff-only)** / **Push** (confirm). Plus **version travel** (commit history → "Travel here" → detached HEAD with a "Return to <branch>" banner) and **Pull requests** (list / open / merge, or a "set GITHUB_TOKEN" hint when unconfigured). | Over `/api/projects/{id}/git*`. Pull/push use ambient git auth; PR ops use a forge token **from the env, never stored**. Clone is a later sub-pass. |
| `StackTab.tsx` | The project **Stack** — every detected library **with its version**, grouped + searchable, each with a **cheatsheet** (bundled `lib/cheatsheets.ts` default or a version-specific custom one). | Fed by `Project.libraries` (indexer `detectLibraries`). |
| `StructureTab.tsx` | The **creative structure map** — the AI's logical **zones** (coloured) of folders with per-folder purposes (distinct from the mechanical dir bubble). Seed-a-starter fallback before the AI runs. | Fed by `Project.structure`; AI writes it via `phd_set_structure`. |
| `DocsTab.tsx` | The **Documentation** surface — Developer (codebase `.md` rendered from disk + a missing-README nudge + authored dev docs) and User documentation (authored guides). | Fed by `Project.docs`; reads files via the path-guarded `/file` route; authored docs via `project_docs`. |
| `DriveManager.tsx` | The **Drive** (`/drive`) file manager — **grid + list views** (persisted), breadcrumb, drag-and-drop upload, new folder/markdown, **inline rename**, added/modified **times**, **added-by** (Claude vs you), **whole-drive search** + **multi-select type-filter chips** (folder/image/svg/pdf/md/js-ts/css/json/sheets, ANY-match) + **sort** (name/added/modified/size, asc/desc), recursive-delete, and a preview pane (images render, **markdown viewer+editor**, else download). Animated (kflow-style list rows + card lift + fade-in). | Over the `drive_nodes` tree + ObjectStore; keys `drive/{id}`. Search is global (`/api/drive/search`); filter + sort are client-side; folders always sort first. Nodes are addressed by **`id`** — `name` is display-only. |
| `RichEditor.tsx` | Tiptap rich-text editor (StarterKit + Link + Placeholder + TaskList + **Image**) with a toolbar and the **`$`-abbreviation menu** (ported from kflow). **Paste / drop / pick an image** → uploaded to `/api/uploads`, embedded as `<img src>`. Emits HTML via `onChange`; the server sanitizes on store (keeps `<img>` with http(s)/relative src). Dynamic `$now`/`$today` at insert; the rest from the DB (shared cache; `invalidateAbbrCache()` after edits). | First menu item is "None" so a stray `$` never expands. Image refs survive AI fetch. |
| `ProjectPicker.tsx` | Searchable, auto-populated project dropdown (autocomplete). `value` + `onChange` in. | Fetches `/api/projects` once. |
| `RaiseItem.tsx` | Raise a task/issue in rich text against a project. `presetProjectId` fixes the project (in-project); unset shows `ProjectPicker` (global `/raise`). | Combines `ProjectPicker` + `RichEditor`. |
| `AbbrManager.tsx` | The abbreviation-setup UI (list / add / delete). Invalidates the editor's abbr cache on change. | `/abbreviations`. |
| `Toaster.tsx` | Custom animated **toasts** — `toast(msg,type)` from anywhere; replaces native `alert`. Mounted once in the layout. | House rule: no native alert/prompt. |
| `Tooltip.tsx` | Animated **tooltip** + `HelpTip` (`?`). | Reduced-motion aware. |
| `Dropdown.tsx` | The app's **custom select** — a controlled listbox (trigger styled like `.input`, animated popover, keyboard-accessible, outside-click close, theme-aware). | **House rule: never ship the native `<select>`** — its chrome breaks the UI philosophy. Use this everywhere. `size`/`align`/`width` props. |
| `ActivityBell.tsx` | Polls `/api/activity`; toasts new events + **twinkles** a ring (live change notification). | Baseline `since=0` avoids replaying history. |
| `AppContextMenu.tsx` | Custom **right-click** menu whose options adapt to the current module (path). Shift+right-click → native. | Navigation-first; some actions dispatch window events (`phd-reindex`, `phd-new-flow`). |
| `ProjectPicker.tsx` | Searchable, auto-populated project dropdown. | Used by `RaiseItem`. |
| `AssetsTab.tsx` | Project assets — folders (default + custom), **drag-and-drop upload**, **searchable + taggable** files, **drag-to-folder move**, set-logo, **icon configs** (module/section/option), and the project **colour palette** editor. | Bytes via the ObjectStore; SVG sanitized + served sandboxed. Uploads are **id-stable** (re-upload keeps id). Icon-assign uses the custom `Dropdown`. |
| `NewFlow.tsx` · `NewProject.tsx` | Small create controls that POST to the REST API. `NewProject` surfaces the unique-name 409. | `NewBoard` exists but is unused — **boards are AI/auto-created**, no manual add. |
| `ThemeToggle.tsx` | Light-default theme toggle; stamps `[data-theme]`, persists to localStorage. | — |

## House rules

- **No Unicode emoji in UI chrome** — use `lucide-react` icons.
- **Inputs are borderless** and lift on focus (`.input`) — never a border/ring.
- **Never the native `<select>`** — use `Dropdown` so every control matches the UI philosophy.
- Respect `prefers-reduced-motion`.
