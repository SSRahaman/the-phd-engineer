# test/

`npm test` (= `node --test test/`). Zero dependencies: `node:test`, `node:assert`, and a fake
dashboard on `node:http`.

| file | covers |
|---|---|
| `toml.test.mjs` | the TOML reader |
| `rust-index.test.mjs` | Rust workspace: member globs, inheritance, features, binaries, `use` edges, `target/` ignored |
| `js-py-index.test.mjs` | JS/TS + Python index; `.phd-features.json`; a Frappe bench scan |
| `git.test.mjs` | git state on temp repos: clean, dirty, ahead/behind a local bare remote, detached, unborn; credential stripping |
| `sync.test.mjs` | transcript upload: whole-line chunks, byte offsets, 409 resume, grown file, two runs at once, busy, diverged, a long line sent alone, a refused line (`blocked`); the `.claude` files report |
| `pull.test.mjs` | `phd pull`: no local copy, identical, local is a prefix, local is ahead, diverged (`--force` + `.bak`), `--list`, not linked, 404 (the fake dashboard's sessions belong to `TEST_USER_ID`, the signed-in person) |
| `skills-library.test.mjs` | `lib/skillPaths.mjs` against the dashboard's own vectors (names, paths, order, canonical manifest and digest); then `phd skills` end to end: install, update (304, only what differs, dropped files), the person's edits and own folders, symbolic links at every level, a dishonest dashboard (a path out of the folder, a list that does not match its digest, wrong bytes — all or nothing), lite / full, remove, `--project`, another dashboard's marker, list / status |
| `hooks.test.mjs` | every hook event through the real CLI; server down; not linked; other dashboard; debug output without the token |
| `setup.test.mjs` | `settings.json` merge / idempotence / `--remove` round trip; MCP registration with the token on stdin |
| `mcp.test.mjs` | the stdio proxy: initialize, merged `tools/list`, forwarded `tools/call` with the bearer, local tools, offline |
| `cli.test.mjs` | login → link → index → git → sync → status → doctor → logout; a Frappe bench |
| `agent-security.test.mjs` | a repo file never picks the dashboard (`tpe-api-key.json`, `.phd.json` without confirmation); `phd login` opens only `/activate`, never via `cmd.exe`, and prints server text without escapes; links out of the project or the home folder (`CLAUDE.md -> ~/.ssh/…`, `.phd`, `.phd.json`, `settings.json`, manifests) are never read or written through; no credential in a library version |
| `agent-security2.test.mjs` | round two: a dotfiles `settings.json` link is followed (and kept) by `phd setup` / `--remove`, one out of the home folder is refused while setup carries on; the person's own linked `CLAUDE.md` and memory are reported; `CLAUDE.md -> AGENTS.md` is read but never written and `phd doctor` stops asking once the import is there; a folder or FIFO is not called a link; `phd login` builds `/activate?code=` itself; control and bidi characters stripped; `PHD_URL` never receives the stored token; a planted `.git/config` runs nothing; a 403 from sync is remembered as blocked; `phd pull` takes only your own session and says when one is another person's |
| `agent-security3.test.mjs` | round three: a committed link to a git-ignored `.env`, into `.git/config`, to an untracked `.md` or to a file of another kind is never uploaded (manifests too); `phd link` with a tracked linked `.phd.json` that already names the project; the git config guard fails closed (git fails, or a config over 32 MB), works on git without `--show-scope`, refuses a fetch through the repository's own HTTP proxy / TLS setting, and a commit subject or config key prints no escape; `phd pull` finds your session behind 30 newer ones; `setup --remove` names a dangling settings link; a FIFO `settings.json` hangs neither `phd doctor` nor a hook; the blocked-session hint; `printable()` extras; `readRegular()` |
| `agent-security4.test.mjs` | round four: a fetch starts no gc, so a repository's `gc.recentObjectsHook` never runs (its fetch is refused, and a gc hook in your own config does not run from phd's fetch); a repository's own `http.cookieFile` + `saveCookies` refuses the fetch (a local dumb-HTTP server that sets a cookie), your own cookie file does not; `extensions.worktreeConfig = false` with a linked worktree is read normally, `config.worktree` is still checked when it is true; a `\x1f` in a commit subject or author shifts no field; a link into a git-ignored nested repository, a linked `.claude` folder or a linked skill folder uploads nothing untracked, a tracked linked `.claude` still works; nothing is written through `.phd -> docs` or `.claude -> notes`; `printable()` drops the other invisible characters; `phd pull --list` counts sessions with no owner apart; `phd help` shows `--list [--all]`; `phd git` prints no bidi control from a branch name |

Fixtures are written to the OS temp dir at test time (see `helpers/fixtures.mjs` for why), and
every test runs in a sandboxed HOME — never against your real `~/.claude` or `~/.config/phd`.
`index.js` is the entry point Node 22+ needs for a directory argument.
