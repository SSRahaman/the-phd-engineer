# lib/ — the device agent

One module, one job. `bin/cli.mjs` only dispatches into here.

| module | job |
|---|---|
| `paths.mjs` | where the agent's and Claude Code's files live (`~/.config/phd`, `~/.claude`) |
| `log.mjs` | terminal output, `redact()` (a token can never be printed), `Fail` (error + exact fix) |
| `args.mjs` | argv parser — an unknown flag is an error |
| `config.mjs` | `config.json` (0600): url, token, deviceId, deviceName; `PHD_URL` / `PHD_TOKEN`; legacy sources in the home folder (never a file in the working tree) |
| `state.mjs`, `lock.mjs` | `state.json` (sync offsets, stamps — a cache, never the truth) and lock files with a stale timeout |
| `api.mjs` | the HTTPS client: bearer header, a timeout on every request, deadline-aware for hooks |
| `login.mjs`, `device.mjs` | device-code sign-in (opens only the dashboard's own `/activate` page, never via `cmd.exe`); registering this machine |
| `safeFiles.mjs` | `fileState()` / `readOwnFile()`: a file found by a fixed name is used only if it is a regular file really inside its folder — never through a symbolic link |
| `project.mjs` | `.phd.json`: find / write the link, detect the repo root and framework |
| `sop.mjs` | `.phd/SOP.md` and the managed import block in `CLAUDE.md` |
| `remoteUrl.mjs`, `git.mjs` | credential-free remote URLs; read-only git state (never fetches unless asked) |
| `index/` | the code index, Rust and Frappe scans ([index/README.md](index/README.md)) |
| `push.mjs` | compute + `PUT`: index, facets, git snapshot |
| `sessions.mjs`, `claudeFiles.mjs` | transcript upload (whole lines, byte offsets, resume on 409, a long line alone); the `.claude` files report |
| `pull.mjs` | `phd pull`: a session synced from another machine → this machine's `~/.claude/projects`, never over local work |
| `hooks.mjs` | `phd hook <Event>` and its detached worker |
| `settings.mjs`, `install.mjs` | hooks in `settings.json` (merge / remove); skill copy; MCP registration |
| `mcp.mjs` | `phd mcp`: stdio proxy to `POST /api/mcp` + three local tools |
| `commands/` | what each `phd <command>` prints and in what order it calls the above |

Rules that hold everywhere: no dependencies; every network call has a timeout; a token is never
printed, logged or passed as an argument; nothing reads or writes inside a project except
`.phd.json`, `.phd/SOP.md` and the marked block in `CLAUDE.md`, and none of those is read or
written through a symbolic link (`safeFiles.mjs`). (`phd pull` writes one transcript
into `~/.claude/projects/` — Claude Code's folder, not the project's.)
