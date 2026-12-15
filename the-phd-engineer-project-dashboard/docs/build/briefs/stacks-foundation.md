# Brief: native stack guides — the agent foundation (groups K0, AG1, S1 of the stacks design)

Worktree: `/home/claude/wt/stacks` (branch `stacks`). Package: `the-phd-engineer/` (zero dependencies).

## The goal
Roadmap line: "Native stack guides for Frappe, Next.js, React Native, … and the Claude API. The stack
registry is built; the guides are not written." Six other engineers are writing the 31 guides right
now (folders `stacks/<name>/` and `frappe/<name>/`). You build what makes those guides safe to keep
in the package, findable, and matched to a project.

## Read first
1. `docs/build/briefs/COMMON.md` (rules; binding).
2. `../the-phd-engineer-project-dashboard/docs/designs/stacks.md` — all of it, including Appendix A
   and the "Critic notes" at the end (they override the body). Your groups are K0, AG1 and S1 in §9.
   R0 is already built (`stacks/registry.json`, `stacks/README.md`, `lib/stacksRegistry.mjs`,
   `lib/skillFormat.mjs`, `test/stacks-registry.test.mjs`, `test/skills-catalogue.test.mjs`) — read
   it; change it only if a test proves it wrong, and say so.
3. The deploy design's §6.2 that K0 refers to:
   `../the-phd-engineer-project-dashboard/docs/designs/deploy-ci-git.md` (search for "6.2").
4. Precedents: `scripts/sync-skills.mjs`, `lib/install.mjs`, `lib/commands/setup.mjs`,
   `lib/index/{walk,tech,build}.mjs`, `lib/project.mjs`, `lib/safeFiles.mjs` (`readOwnFile`),
   `test/setup.test.mjs`, `SKILL.md`, `references/`.

## Scope (file lists are in §9; build in this order, one commit each at least)
- **K0 — skill ownership**: `skills.manifest.json`, `lib/skillsManifest.mjs`, the new behaviour of
  `scripts/sync-skills.mjs` (it can never again delete or overwrite an `.authored` skill),
  `lib/install.mjs` (`installNamed`, `uninstallNamed`, transferred skills removed from the installed
  copy), `lib/commands/setup.mjs`, `package.json` (`files` gains `skills.manifest.json`, `stacks/`,
  `frappe/`; the `skills-check` script line), `test/sync-skills.test.mjs`, `test/setup.test.mjs`.
  The design's precondition "cloud-docs G3 merged first" does not apply: that work has not started
  and will rebase on yours. NEVER run `sync-skills.mjs` against the real `~/.claude/skills`; tests
  use a temp HOME.
- **AG1 — detection from manifests**: `lib/stacks.mjs`, `lib/index/manifests.mjs`, the index edits
  of §5.4, `lib/project.mjs` (`detectFramework` only), tests and the helper.
- **S1 — the skill's own text**: `references/stacks.md`, `references/stack-skill-template.md`, and
  the `SKILL.md` edits of §5.10 by anchor.
  One addition the design did not know about: the `description` in `SKILL.md` front matter is
  about 1,360 characters, and the Agent Skills format allows at most 1,024 (a longer one is refused
  on upload to claude.ai and by the API). Rewrite it to at most 1,024 characters, third person, with
  what the skill does and when to use it, keeping its trigger words. This overrides the design's
  "front matter is not changed" for that one field; add a test that fails above 1,024 (see how
  `test/skills-catalogue.test.mjs` checks the others).

## Not in scope
AG2 (`phd skills …`, `skillsCheck.mjs`, the CI workflow) — do NOT create `lib/commands/skills.mjs`
or edit `bin/cli.mjs` / `lib/hooks.mjs`: another engineer is building a `phd skills` command for the
cloud library in exactly those files, and AG2 lands on top of both later. SZ (generated routers), D1–D3
(dashboard), DX (docs). The guide folders `stacks/<name>/**`, `frappe/**` and `programming/nextjs/`
belong to the six writers — do not create, edit or delete anything in them (your tests use fixtures
in a temp folder). `lib/codemap/**` belongs to another engineer.
Leave README rows for `lib/README.md`, `lib/commands/README.md`, `test/README.md`, `README.md` in
your report as text (the docs pass applies them), except `lib/index/README.md` and
`test/helpers/README.md`, which are yours.

## Shared files (smallest additive edit; list them)
`package.json`, `SKILL.md`, `lib/install.mjs`, `lib/commands/setup.mjs`, `lib/project.mjs`,
`lib/index/{walk,tech,build}.mjs`, `test/setup.test.mjs`, `test/js-py-index.test.mjs`.
