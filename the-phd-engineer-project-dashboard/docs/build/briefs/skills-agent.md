# Brief: skills library — the `phd skills` commands on a computer (group S4)

Worktree: `/home/claude/wt/skills-agent` (branch `skills-agent`). Package: `the-phd-engineer/` (the
zero-dependency CLI). You may READ the dashboard package for the contract; you never edit it.

## The goal, in the owner's words
"user can store big skills in google cloud buckets and claude can call as per required, one click update updated skills"
Your part: a computer can push a skill folder to the library, install skills from it, and pick up a
newly published version by itself at the next session start (or with one command).

## Read first, in this order
1. `docs/build/briefs/COMMON.md` (rules; binding).
2. `../the-phd-engineer-project-dashboard/docs/designs/skills-library.md` — the design; your part is §7,
   and §3.1 (upload session), §5.1 (read routes), §6 and the sync route are the wire you speak.
3. `../the-phd-engineer-project-dashboard/src/lib/skills/contract.ts` — the frozen contract: limits,
   wire shapes, and the pure rules you must copy by hand into `lib/skillPaths.mjs`
   (`checkSkillName`, `checkSkillPath`, `ingestSkip`, `wrapperFolder`, `isTextPath`,
   `compareCodePoints`, `checkManifestFiles`, `canonicalManifest`, `liteSkips`, `versionLabel`,
   `diffFiles`). Prove the copy with the shared vectors
   `../the-phd-engineer-project-dashboard/test/fixtures/skill-contract.json` (skip that test with a
   clear message when the file is absent — the package can be installed without the dashboard).
4. Precedents in this package: `bin/cli.mjs` (dispatch, help, hook mode first), `lib/api.mjs`
   (`createApi`, `ApiError`, `explain`, timeouts, the token never in argv), `lib/install.mjs`
   (`installSkill`, the `.phd-bundled` marker, never overwriting a user's own folder),
   `lib/hooks.mjs` (4-second budget, always exit 0, the detached worker), `lib/settings.mjs`,
   `lib/state.mjs`, `lib/safeFiles.mjs`, `lib/skillFormat.mjs` (front matter), `lib/commands/*.mjs`,
   the READMEs in `lib/`, `lib/commands/`, `test/`, and how the existing tests fake the dashboard.

## What to build (design §7)
`lib/skillPaths.mjs` (the hand copy), `lib/skillsLibrary.mjs` (scan, hash, push, install, update,
remove, fetch, status), `lib/commands/skills.mjs` (the `phd skills …` dispatcher), the dispatch and
help lines in `bin/cli.mjs`, the session-start sync in `lib/hooks.mjs`, `test/skills-library.test.mjs`.

Commands: `phd skills [list]`, `install <name>… | --all [--project] [--lite|--full] [--force]`,
`update [<name>…] [--check]`, `remove <name>… [--project]`, `fetch <name> <path>`,
`push <folder> [--name n] [--note "…"]`, `push --bundled [--family <f>]`, `status`, `auto on|off`.
Keep the dispatcher a plain table of subcommands, where adding one is a one-line change and an
unknown subcommand fails with the list of known ones.

**One command, two sources — leave the seam.** The stacks design (`docs/designs/stacks.md` §2.2 and
§5.5, read those two sections) gives `phd skills` more subcommands for the skills BUNDLED in this
package: bare `phd skills` (list bundled), `which`, `check`, `stacks`, `install <name…>|--detected`
(copy a bundled stack skill), `uninstall`. Another engineer builds those AFTER you, in this same
file. So:
- `install <name>` goes through one small resolver, `installSource(name, flags)`, that today always
  answers `"library"`. `--library` is accepted now (it forces the library); the later engineer adds
  `"bundled"` as the first answer and a `--bundled` flag. Write that in a `>>> WHY` comment.
- Your listing is `phd skills list` (and bare `phd skills` until the bundled listing lands — keep the
  bare form a one-line alias so it can be re-pointed).
- `remove` only ever touches a folder that carries `.phd-skill.json`. The later `uninstall` handles
  `.phd-bundled`. Neither may delete the other's folders.
- Do not use the names `which`, `check`, `stacks`, `uninstall`.

Rules you must enforce and test:
- The ownership marker `.phd-skill.json` (name in the contract). A folder without it is the user's
  own: never write into it, never delete it. A folder with the `.phd-bundled` marker belongs to
  `phd setup`: leave it unless `--force`. A file the marker lists whose bytes changed locally is the
  user's edit: skip that skill and name the paths, unless `--force`.
- The device does not trust the server with its disk: re-check every path with your own
  `checkSkillPath`, resolve it inside the skill folder, refuse to write through a symbolic link
  (any segment), write through a temp file and a rename, verify each file's SHA-256 before the
  rename, and delete only files the OLD marker lists.
- Push: scan the folder (skip what `ingestSkip` names and say which; strip a wrapper folder),
  hash by streaming (a 500 MB file must not be read into memory), compute the canonical digest,
  start an upload session, send only `missing` blobs — through the app in `partBytes` parts, or
  straight to `url` when one is given — then commit; on 409 `incomplete` send what is listed and
  commit again. Say plainly at the end whether the version is published or waiting for a person at
  the dashboard (a push from a computer always waits).
- NEVER send the dashboard token to another host. A signed upload or download URL is fetched with
  only the headers the server listed; follow a redirect on a file download without the token.
  Only `https:` URLs (or the dashboard's own origin) are accepted from the server.
- Update: `GET …/manifest` with `If-None-Match`; download only files whose SHA-256 differs; lite
  installs skip what `liteSkips` names (the marker records lite); print one line per skill.
- Session start: one `POST /api/skills/sync` inside the hook's budget with a short timeout; any
  failure is silent (the hook still exits 0 with its normal output). When something is behind or
  marked for every device, hand the update to the detached worker. `phd skills auto off` stops that
  on this machine. The hook's printed context may gain at most one short line about updated skills.
- Nothing here may print or log the token; errors go through `explain`.

Tests: a fake dashboard (an `http` server on port 0 inside the test) that implements the routes you
call, including a second fake host for signed URLs that FAILS the test if it ever receives an
`Authorization` header. Cover: push new / unchanged / changed (only changed blobs sent) / multi-part
/ resumed after `incomplete`; install full and lite; update with added, changed and removed files;
user-owned folder untouched; local edit detected; symlink refused; a server that answers `../x` or
an absolute path is refused; `fetch`; `status`; the hook sync path and its silence on failure.

## Shared files (smallest additive edit; list them in your report)
`bin/cli.mjs` (one dispatch entry, help lines), `lib/hooks.mjs`, `lib/README.md`,
`lib/commands/README.md`, `test/README.md`, `README.md` (command list).

## Not yours
The dashboard package (read only). `SKILL.md`, `references/**`, the bundled skill families
(`programming/`, `design/`, `databases/`, `devops/`, `stacks/`, `frappe/`), `lib/codemap/**`,
`lib/install.mjs`, `lib/commands/setup.mjs`, `lib/index/**`, `lib/project.mjs`, `lib/stacks*.mjs`,
`scripts/**`, `package.json`, `test/setup.test.mjs` — other engineers are in those right now. Read
them; do not edit them. (`push --bundled` reads the family folders; it never writes them.) Do not bump the package
version.
