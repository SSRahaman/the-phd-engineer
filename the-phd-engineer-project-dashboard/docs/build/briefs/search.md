# Brief: search across everything, and the command palette

Worktree: `/home/claude/wt/search` (branch `search`). Package: `the-phd-engineer-project-dashboard/`.
Local dev port if you need a server: 4402 (`PHD_DB_BACKEND=memory npx next dev -p 4402`; stop it by
its PID when done). No browser is available on this machine: verify with tests, the type checker,
the build and the server-rendered HTML — and say in your report that nobody has looked at the screen.

## The goal
Roadmap, "Not done": "Search across everything (each list has its own search)." And the owner's
words for the interface: "ui should world class with best in class and nativly support claude".
One search that finds anything in the workspace from anywhere — for a person (a command palette on
Ctrl/⌘ K, and "/" where the spec allows) and for Claude over the connector (one MCP read tool).

## Read first
1. `docs/build/briefs/COMMON.md` (rules; binding).
2. `docs/ui-spec.md` — all of it (tokens, classes, components, shell, phone and tablet, page
   patterns, copy, accessibility). It is the law for every pixel you add.
3. `ARCHITECTURE.md` (the ADRs on the store, auth scopes and the live feed), `src/lib/README.md`,
   `src/lib/store/README.md`, `src/components/README.md`, `src/components/ui/README.md`,
   `src/app/api/README.md`, `src/app/api/mcp/README.md`.
4. Precedents: every existing per-list search (`src/app/api/drive/search/route.ts` and how projects,
   boards and cards, notes, memory, roadmap, SOPs, cheat sheets, abbreviations, sessions and the
   bin filter today), `src/lib/api.ts` (`guard`, `json`, `fail`), `src/lib/auth/policy.ts` (scopes),
   `src/lib/ref.ts` or wherever `#refs` are resolved (`/api/ref/[ref]`), `src/components/AppShell.tsx`,
   `src/components/shell/*`, `src/components/ui/{Dialog,Kbd,EmptyState,Spinner,Badge,hooks}*`,
   `src/components/ProjectPicker.tsx`, `src/app/api/mcp/tools.ts`, `test/mcp.test.ts`.

## What to build
1. **A design note first**: `docs/designs/search.md` (short, in the style of the other designs:
   what is searched, ranking, limits, auth, costs, what is deliberately out). Commit it first.
2. **`src/lib/search/`** — pure, tested ranking and snippet logic (`rank.ts`: tokenise, prefix and
   whole-word boosts, title over body, recency tie-break, `#ref` exact match first, diacritics
   folded; `snippet.ts`: a bounded, escaped excerpt with match ranges) and `sources.ts`: one small
   adapter per kind (project, board, card, note, doc/drive file, memory, roadmap item, SOP, cheat
   sheet, abbreviation, session, device) that reads through the EXISTING store functions with
   bounded reads. The store is Firestore in production: no full-text index exists, so say in the
   design how many reads a search costs and bound it (per-kind caps, a total deadline, an in-memory
   per-instance cache with a short life keyed by the caller's access, invalidated by the live feed).
   Never return something the caller could not open: reuse each kind's own read permission check,
   and test that a deleted (bin) item and another scope's item do not leak.
3. **`GET /api/search?q=&kinds=&project=&limit=&cursor=`** — `guard(req, "read")`; validates input;
   answers grouped, ranked hits `{kind, id, ref, title, snippet, ranges, projectId, projectName, url, updatedAt}`
   with a stable `url` into the app; rate-friendly (deadline, partial results flagged `partial: true`
   with the kinds that timed out). Tests for the route and the refusal paths.
4. **MCP read tool `phd_search`** (append at the END of the read table in `tools.ts`): arguments
   `query`, optional `kinds`, `projectId`, `limit`; Markdown result with one line per hit
   (`#ref kind — title — where`), bounded by the existing result cap; one line in `MCP_INSTRUCTIONS`
   telling Claude to search before asking the person where something is. Update `test/mcp.test.ts`.
5. **The command palette** — `src/components/shell/CommandPalette.tsx` (+ `.md`), opened by Ctrl/⌘ K
   from anywhere and by a search button in the shell (the spec's shell section says where; on a
   phone it is a full-height sheet). One input; results grouped by kind with the house Badge; arrow
   keys, Home/End, Enter opens, Ctrl/⌘ Enter opens in a new tab, Esc closes; `role="combobox"` +
   `listbox` done properly (active descendant, announced counts in a polite live region); recent
   items and "Go to …" navigation entries (from `shell/nav.ts`) when the query is empty; actions
   ("New project", "New note", theme switch) only if the app already has that action — call the
   existing handler, add no new write path; debounced fetch with abort; loading, empty and error
   states from the house components; no layout shift; respects reduced motion; works at 390, 820,
   1180 and 1440 px, light and dark; the shortcut never fires while typing in an editor that already
   uses it (check Tiptap's bindings). Pure helpers (`paletteModel.ts`: keyboard reducer, grouping)
   are unit-tested.
6. Docs: READMEs of the folders you touch; `docs/ui-spec.md` gains the palette under components and
   the shell section (additive); ROADMAP is NOT yours (the integrator moves the line).

## Shared files (smallest additive edit; list them)
`src/components/AppShell.tsx` (mount point and the button), `src/components/shell/*` (one entry),
`src/app/api/mcp/tools.ts` (one tool appended at the end of the read table; two other engineers add
rows elsewhere in the file right now), `test/mcp.test.ts` (tool count — make it easy to bump),
`src/app/globals.css` (only if a needed class does not exist; follow the spec's naming),
`docs/ui-spec.md`, folder READMEs.

## Not yours
`src/lib/skills/**`, `src/app/api/skills/**`, `src/lib/store/**`, `src/lib/auth/**`, `server/**`,
`src/lib/agentBriefing.ts` (the skills-library engineer). `src/lib/stacks/**`, `src/app/api/stacks/**`,
`src/components/{Dropdown,StackTab,NewProject}.tsx`, `src/components/project/**` (the stacks engineer).
Everything in `../the-phd-engineer/`. No new package: the palette is built from the house components.
