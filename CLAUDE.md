# the-phd-engineer — project memory

Two packages:
- `the-phd-engineer-project-dashboard/` — the dashboard (Next.js, Firestore, Cloud Storage, an MCP
  server at `/api/mcp`).
- `the-phd-engineer/` — the `phd` command-line agent (zero dependencies) and the PhD Engineer skill.

## Start here

1. **Where the build stands and how to resume it:**
   [`the-phd-engineer-project-dashboard/docs/build/README.md`](the-phd-engineer-project-dashboard/docs/build/README.md).
   Read it before anything else, and update it in the same push as any change of state.
2. What is built and what is not: `the-phd-engineer-project-dashboard/ROADMAP.md`.
3. The designs for everything unbuilt: `the-phd-engineer-project-dashboard/docs/designs/`.
4. The working method: `the-phd-engineer/SKILL.md`. The interface rules:
   `the-phd-engineer-project-dashboard/docs/ui-spec.md`.

## Standing instructions from the owner

- Every update is tested, then pushed and merged to `main`. No pull requests.
- Work the PhD Engineer way: read first, follow the house precedents, comments that give reasons,
  docs and tests with every change, small commits that say why.
- The interface is held to a best-in-class standard and supports Claude natively.
- Install nothing beyond what the dashboard's `package.json` lists without asking the owner.
- This repository is public: no secrets, tokens or personal details in any file or commit.

## Checks before a push

- Dashboard: `npm test`, `npx tsc --noEmit`, `npx eslint`; `npx next build` when a route, page or
  client component changed. Local run without a cloud project: `PHD_DB_BACKEND=memory npm run dev`.
- Agent: `npm test`.

<!-- phd:begin — managed by phd (The PhD Engineer). This block is rewritten; edit the SOP in the dashboard. -->
@.phd/SOP.md
<!-- phd:end -->
