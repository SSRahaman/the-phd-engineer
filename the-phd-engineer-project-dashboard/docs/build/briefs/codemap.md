# Brief: code reference map — the engine and the extractor (groups CM1 and CM2, no grammar downloads)

Worktree: `/home/claude/wt/codemap` (branch `codemap`). Package: `the-phd-engineer/` (zero dependencies).

## The goal
Roadmap line: "A code reference map, so Claude looks a symbol up and reads only the lines it needs."
You build the part that runs on a computer with no network: the pure engine (contract, canonical
form, cleaning, ranking, lexical search, queries, rendering, secrets filter) and the extraction that
turns a repository into file records and a graph.

## Read first
1. `docs/build/briefs/COMMON.md` (rules; binding).
2. `../the-phd-engineer-project-dashboard/docs/designs/code-map.md` — all of it, and the
   "Verifier notes" at the end, which override the body. Then `code-map-spike.md` (measurements).
   Your groups are CM1 and CM2 in §19.2; the frozen contract list is §19.3.
3. Precedents you read and never edit: `lib/index/{walk,frappe,rustImports,tech,build}.mjs`,
   `lib/git.mjs`, `lib/safeFiles.mjs`, `lib/lock.mjs`, `lib/paths.mjs`, `lib/log.mjs`
   (`printable`), `lib/README.md`, `lib/index/README.md`, `test/README.md`, an existing test for style.

## Scope
**CM1 — engine and contract**, exactly the file list in §19.2: `lib/codemap/engine/*`,
`scripts/sync-codemap-engine.mjs`, the five engine tests and the two fixtures. Commit the contract
(§19.3 items 1–5) FIRST, alone. Every exact text in §7 and §11.3 is copied character for character.

**CM2 — extraction and the local store, with the regular-expression extractor only.**
Build: `lib/codemap/{scope,files,ignore,langs,resolve,docs,build,store,git,pool,worker}.mjs`,
`lib/codemap/README.md`, `lib/codemap/extract/{regex,frameworks,styles,doctype,sig}.mjs` +
`extract/README.md`, the CM2 tests that do not need grammars, `test/helpers/codemapRepos.mjs`.

>>> RESTRICTION (the owner has not approved any download): do NOT vendor `web-tree-sitter`, any
`.wasm` grammar, any `.scm` query file copied from another project, or `scripts/vendor-grammars.mjs`
runs. Do not fetch them "just to test". Instead:
- `extract/treesitter.mjs` exists as the seam the design describes: it looks for
  `lib/codemap/grammars/pins.json`; with no grammars present it reports "not available" and the
  builder uses `extract/regex.mjs` for every language (the design's own fallback, §3). Test exactly
  that: with the folder absent, a build succeeds on regex alone and records which extractor was used.
- Write `scripts/vendor-grammars.mjs` and `lib/codemap/grammars/README.md` so that a person can run
  the vendoring later (pinned versions and SHA-256 checks as the design says), but NEVER run it, and
  write no pins you have not verified — leave `pins.json` out and say in the README how it is made.
- `THIRD_PARTY.md`: write the "ideas and algorithms" credits the design names; the grammar licence
  rows say "added when the grammars are vendored".
- `codemap-grammars.test.mjs` skips with a clear message when no grammars are present.
Make the regex extractor as good as the design's fallback allows for every language in §4 (the
design lists what the regex path must find per language and framework, including Frappe doctypes
and hooks) — it is what every user gets until grammars are approved, so its precision matters:
measure it on this repository itself (`../the-phd-engineer-project-dashboard/src` and `lib/`) and
put the numbers (files, symbols, references resolved, time cold and warm) in `lib/codemap/README.md`.

## Not in scope (later groups)
CM3 (the `phd map` command, hooks, local MCP, upload), CM4–CM6. So: do NOT edit `bin/cli.mjs`,
`lib/hooks.mjs`, `lib/mcp.mjs`, `lib/settings.mjs`, `lib/project.mjs`, `lib/commands/**`,
`hooks/**`, `SKILL.md`, or anything in the dashboard package. Do NOT edit `package.json` either
(another engineer is in it): put the lines it needs (`files` += `THIRD_PARTY.md`; the two scripts)
in your report. Export a clean programmatic API from `lib/codemap/build.mjs` and
`lib/codemap/engine/index.mjs` so CM3 can call it; show its use in the README.
Privacy and security rules of §15 apply to everything you build (ignore rules, secrets never in
records, bounded reads, no following of symbolic links, hostile file names printed through
`printable`). Test them (`codemap-privacy.test.mjs`).

## Shared files
None expected. If you must touch one, smallest additive edit, and list it.
