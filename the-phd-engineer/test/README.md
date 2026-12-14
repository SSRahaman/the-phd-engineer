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
| `hooks.test.mjs` | every hook event through the real CLI; server down; not linked; other dashboard; debug output without the token |
| `setup.test.mjs` | `settings.json` merge / idempotence / `--remove` round trip; MCP registration with the token on stdin |
| `mcp.test.mjs` | the stdio proxy: initialize, merged `tools/list`, forwarded `tools/call` with the bearer, local tools, offline |
| `cli.test.mjs` | login → link → index → git → sync → status → doctor → logout; a Frappe bench |
| `agent-security.test.mjs` | a repo file never picks the dashboard (`tpe-api-key.json`, `.phd.json` without confirmation); `phd login` opens only `/activate`, never via `cmd.exe`, and prints server text without escapes; links out of the project or the home folder (`CLAUDE.md -> ~/.ssh/…`, `.phd`, `.phd.json`, `settings.json`, manifests) are never read or written through; no credential in a library version |
| `agent-security2.test.mjs` | round two: a dotfiles `settings.json` link is followed (and kept) by `phd setup` / `--remove`, one out of the home folder is refused while setup carries on; the person's own linked `CLAUDE.md` and memory are reported; `CLAUDE.md -> AGENTS.md` is read but never written and `phd doctor` stops asking once the import is there; a folder or FIFO is not called a link; `phd login` builds `/activate?code=` itself; control and bidi characters stripped; `PHD_URL` never receives the stored token; a planted `.git/config` runs nothing; a 403 from sync is remembered as blocked; `phd pull` takes only your own session and says when one is another person's |

Fixtures are written to the OS temp dir at test time (see `helpers/fixtures.mjs` for why), and
every test runs in a sandboxed HOME — never against your real `~/.claude` or `~/.config/phd`.
`index.js` is the entry point Node 22+ needs for a directory argument.
