# docs/build — where the build stands, and how to resume it

This folder is the project's build memory. A new session that has nothing but this repository can
pick the work up from here. Keep it true: update it in the same push as any change of state.

**Last updated: 2026-12-15, 19:30 UTC.** Written just before the account's usage limit stopped the
session. Nothing described as "on main" below is anywhere else, and nothing else exists.

## The owner's instructions (their words, 15 Dec 2026)

1. "read the project and complete the project … make it perfect with max effort"
2. "any update always push and merge to main"
3. "do deep research and use the phd engineer skills mindset"
4. "ui should be world class, best in class, and natively support claude; user can store big skills
   in google cloud buckets and claude can call as per required; one click update updated skills"

Answers the owner has given:
- Installing the packages the dashboard's `package.json` lists, to build and test: **yes**.
  Nothing beyond that list is approved (see "Needs the owner's yes").
- A test browser to look at the screens: **yes**, but the build machine blocked browser downloads,
  so no screen has been looked at. Pages are checked by tests, types, lint and `next build` only.

## What is on `main`

| Commit | What |
|---|---|
| `c94b6b3` | The state the build started from. |
| `ab81280` | Skills library, group S0: the design (`docs/designs/skills-library.md`), the shared contract (`src/lib/skills/contract.ts`), its test vectors (`test/fixtures/skill-contract.json`), 31 tests (`test/skillsContract.test.ts`), the folder README, one ROADMAP line. |
| this commit | This folder and the root `CLAUDE.md`. Documentation only. |

Checks at `c94b6b3` (before any change): dashboard `npm test` 436 tests — 410 pass, 0 fail, 26 skipped
(they need emulators); agent `npm test` 170 pass; `npx tsc --noEmit` clean; `npx eslint` 0 errors,
14 warnings; `npx next build` succeeded.
Checks at `ab81280`: dashboard `npm test` 467 tests — 441 pass, 0 fail, 26 skipped; `tsc` clean;
`eslint` 0 errors, 14 warnings. (`next build` and the agent tests were not re-run: no route, page or
agent file changed.)

## What was in progress, and what was lost

Twelve builders were started at about 18:35 UTC, each in its own git worktree on its own branch,
each from one of the briefs in [`briefs/`](briefs/). The account's five-hour usage limit stopped
all twelve within about ten minutes. **None of them had written or committed anything**: every
worktree was checked afterwards and was identical to `ab81280`. So no code was lost — only their
reading. No branch other than `main` exists on GitHub.

**Lesson for the next session:** twelve builders at once, at the highest effort setting, used the
whole five-hour allowance in minutes and produced nothing. Run two or three at a time, at the
normal effort setting, smallest pieces first, and merge and push after each one finishes.

## What is left (nothing below is built)

Roadmap "In progress" (each has a reviewed design in `docs/designs/`, with a build split and
"Critic notes" or "Verifier notes" at its end that override its body):

| Work | Design | Brief ready | State |
|---|---|---|---|
| Skills library: store seam, backend, routes, MCP tools (S1–S3) | `skills-library.md` | `briefs/skills-backend.md` | not started |
| Skills library: `phd skills` on a computer (S4) | `skills-library.md` §7 | `briefs/skills-agent.md` | not started |
| Skills library: screens (S5), deploy and words (S6) | `skills-library.md` §8, §10 | no | after S2 |
| Stack guides: agent foundation (K0, AG1, S1) | `stacks.md` §9 | `briefs/stacks-foundation.md` | not started (R0 is already built) |
| Stack guides: the 31 guides (SG1–SG6) | `stacks.md` §6.4 | `briefs/sg-writers.md` | not started |
| Stack guides: dashboard (D1–D3) | `stacks.md` §9 | `briefs/stacks-dashboard.md` | not started |
| Stack guides: `phd skills which/check/…` (AG2), routers (SZ), docs (DX) | `stacks.md` §9 | no | after K0, AG1 and the guides |
| Code map: engine and extractor (CM1, CM2 with the regex extractor) | `code-map.md` §19 | `briefs/codemap.md` | not started |
| Code map: command, hooks, cloud copy, MCP, screens (CM3–CM6) | `code-map.md` §19 | no | after CM1, CM2 |
| Cloud docs (G1–G4; contract and paths are built) | `cloud-docs.md` §14 | no | not started |
| Deploys, CI/CD, git authentication | `deploy-ci-git.md` §9 | no | not started |
| Daily backup to Google Drive | `drive-backup.md` §9 | no | not started |
| Local data (SQLite and files) | `local-data.md` §5 | no | not started |
| Mac mini, one command | `macmini.md` §12 | no | not started |

Roadmap "Not done":
- Search across everything, plus a command palette — brief ready: `briefs/search.md`.
- A token that can see only one project — no brief yet.
- Publishing the agent to npm — can be prepared; the publish itself needs the owner's npm account.

The owner's interface ask ("world class", "natively support claude") beyond the above — planned,
no brief yet: an audit of every screen against `docs/ui-spec.md`; MCP upgrades (a `title` and
annotations on every tool, the newest protocol version, skills as resources, prompts); a Connect
page with steps per Claude client.

Last pass, after everything: ROADMAP, GUIDE, README, ARCHITECTURE (an ADR for the skills library),
the MCP tool counts in the docs.

## How the build was being run

- One integrator; builders work in parallel on disjoint files. Each builder gets its own worktree
  and branch (`git worktree add -b <name> <dir> main`), reads [`briefs/COMMON.md`](briefs/COMMON.md)
  and its own brief, commits locally and never pushes. The dashboard's `node_modules` is shared
  into a worktree by hard links (`cp -al`). Paths such as `/home/claude/wt/<name>` in the briefs
  are from the first build machine; use the new machine's paths.
- The integrator reviews each branch, merges it into `main`, runs the checks below, pushes with
  `git -c push.negotiate=true push origin main`, and reads the commit back from GitHub.
- Planned merge order for the first wave: skills-backend → stacks → the six guide branches (the
  web-frameworks one after stacks, because it deletes `programming/nextjs`) → stacks-dash → search →
  skills-agent → codemap. After the guides merge, run `npm run sync-stacks` in the dashboard and
  commit the generated files.
- Files several branches add to, merged by hand: `src/app/api/mcp/tools.ts` and `test/mcp.test.ts`
  (tool counts), `src/lib/agentBriefing.ts`, the agent's `package.json`, `bin/cli.mjs`.
- Checks before every push — dashboard: `npm test`, `npx tsc --noEmit`, `npx eslint`, and
  `npx next build` when a route, page or client component changed; agent: `npm test`.
- No pull requests: the owner asked for pushes merged straight to `main`.

## Decisions already made (do not redo them)

- Skills library: content-addressed blobs in the bucket; two pointers per skill (pending,
  published); **only a signed-in person publishes** — a token can only propose; files over 8 MB go
  straight to the bucket by a signed upload when the backend can sign. All of it is in the design.
- One `phd skills` command serves both the bundled guides and the cloud library:
  `phd skills install <name>` looks in the bundled skills first, then the library; `--library` and
  `--bundled` force one. `remove` only touches a folder marked `.phd-skill.json`; `uninstall` only
  one marked `.phd-bundled`.
- The agent's `SKILL.md` description is about 1,360 characters; the Agent Skills format allows
  1,024. It is to be shortened (in `briefs/stacks-foundation.md`), with a test.
- Code map: the regex extractor for every language first. Tree-sitter grammars are a download and
  wait for the owner's yes.

## Needs the owner's yes (not asked yet unless it says so)

- Any package or download beyond the dashboard's `package.json`: the tree-sitter grammars for the
  code map, a database driver or cloud SDK the local-data, deploy or backup designs may want, and
  the Firebase emulators (26 tests skip without them).
- Publishing the agent to npm.
- The two book PDFs at the repository root and the copies under `the-phd-engineer/books/`: this
  repository is public, and the books are under their publishers' copyright. Whether they stay is
  the owner's decision; nothing has been removed.

## Not verifiable from a build machine (say so in any report)

A real Google Cloud deploy; the Cloud Shell buttons; Google and GitHub sign-in; the hooks in a live
Claude Code session; Windows and macOS; and, without a browser, how any screen looks.

## Research leads (from 15 Dec 2026; check each at its official source before relying on it)

- Agent Skills: `name` and `description` front-matter rules; description at most 1,024 characters.
- MCP: newer protocol revisions than the three this server lists; tool `title` and annotations;
  a skills extension for servers was the least certain finding.
- Cloud Storage: V4 signed PUT with an exact `x-goog-content-length-range`; signing without a key
  file needs the service account to be allowed to sign as itself; compose takes 32 sources a call;
  only CRC32C and MD5 are kept, so SHA-256 is checked in the app.
- Zip import: read the central directory only; refuse encryption, ZIP64, links, `..` and absolute
  paths, duplicates; bound the inflated size.
