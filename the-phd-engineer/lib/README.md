# lib/ — the device agent

One module, one job. `bin/cli.mjs` only dispatches into here.

| module | job |
|---|---|
| `paths.mjs` | where the agent's and Claude Code's files live (`~/.config/phd`, `~/.claude`) |
| `log.mjs` | terminal output, `redact()` (a token can never be printed), `printable()` (strips terminal control, bidi, line-separator and invisible characters — zero-width space and non-joiner, soft hyphen, word joiner, BOM, tag characters — from anything a server or a file sent; keeps the joiner and variation selectors emoji need), `Fail` (error + exact fix) |
| `args.mjs` | argv parser — an unknown flag is an error |
| `config.mjs` | `config.json` (0600): url, token, deviceId, deviceName; `PHD_URL` / `PHD_TOKEN`; legacy sources in the home folder (never a file in the working tree). A stored token goes only to the dashboard it was issued for: `PHD_URL` naming another one gets no token unless `PHD_TOKEN` is set too |
| `state.mjs`, `lock.mjs` | `state.json` (sync offsets, stamps — a cache, never the truth) and lock files with a stale timeout |
| `api.mjs` | the HTTPS client: bearer header, a timeout on every request, deadline-aware for hooks; the server's error sentences are shown only through `printable()` |
| `login.mjs`, `device.mjs` | device-code sign-in: the link shown and opened is built here, `<dashboard>/activate?code=<code>`, from the dashboard the person chose and a code of plain letters, digits and dashes — the server's `verification_uri` is never used — and never opened via `cmd.exe`; registering this machine |
| `safeFiles.mjs` | `fileState()` / `readOwnFile()`: a project file found by a fixed name is read only if it is a regular file really inside the project — directly, or through a link (at the file, or a linked folder on the way) to a file of the same kind there that the checkout's own repository tracks and that is not under `.git` (`CLAUDE.md -> AGENTS.md`, never `CLAUDE.md -> .env` or a file in a git-ignored nested repository) — and written only when no link is on the way. `readRegular()` opens the checked path itself, never through a link at its end or into a FIFO. `ownFile()` / `readOwn()`: the person's own files (`~/.claude/settings.json`, `~/.claude/CLAUDE.md`, memory) may be links into their home folder (dotfiles), never out of it |
| `project.mjs` | `.phd.json`: find / write the link, detect the repo root and framework |
| `sop.mjs` | `.phd/SOP.md` and the managed import block in `CLAUDE.md`; a `CLAUDE.md` that is a link, or inside a linked folder, is read (is the import there?) but never written; nor is `.phd/SOP.md` under a linked `.phd` — `importState()` tells `phd doctor` whether to ask for the line by hand |
| `remoteUrl.mjs`, `git.mjs` | credential-free remote URLs; read-only git state (never fetches unless asked). Every git run is hardened (`SAFE_CONFIG`, `repoGuard()`): no fsmonitor, hooks, filters, signature programs or upload-pack named by the repository's own `.git/config`; no automatic gc or maintenance; no terminal prompt; a fetch is refused when that config names an ssh command, proxy command, credential helper or gc hook, or sets an HTTP proxy / TLS trust setting or an HTTP cookie file. The guard reads only `--local` config, and `--worktree` when git itself would (extensions.worktreeConfig true in the repository's own file), on any git since 2.20, and fails closed: config it cannot read means no `status` and no fetch. The log is read NUL-separated (`parseLog()`): subjects and authors pass through `printable()`, hashes must be hex and dates ISO |
| `index/` | the code index, Rust and Frappe scans ([index/README.md](index/README.md)) |
| `push.mjs` | compute + `PUT`: index, facets, git snapshot |
| `sessions.mjs`, `claudeFiles.mjs` | transcript upload (whole lines, byte offsets, resume on 409, a long line alone; 400/413 and 403 remembered as `blocked` with the server's reason, so a hook does not resend them every turn — a 403 until this machine signs in again, a 400/413 until `phd sync` by hand); the `.claude` files report |
| `pull.mjs` | `phd pull`: a session synced from another machine → this machine's `~/.claude/projects`, never over local work; with no id, only the signed-in person's own newest session (`defaultSession()`, owner from `GET /api/auth/me`) |
| `skillPaths.mjs` | the skills library's rules for a name, a file path and a manifest — this package's OWN copy of the dashboard's `src/lib/skills/contract.ts`, kept the same by one shared file of test vectors (`test/fixtures/skill-contract.json` in the dashboard). `checkManifest()` refuses a file list whole: a path that leaves the folder, two paths that differ only in case, a name used as file and folder, no `SKILL.md`; `manifestDigest()` recomputes the digest here |
| `skillsLibrary.mjs` | `phd skills`: install / update / remove a library skill in `~/.claude/skills` or a repo's `.claude/skills`. The marker `.phd-skill.json` records every file written with its SHA-256 — a folder without it is the person's own and is never touched, a listed file with other bytes is their edit (skipped unless `--force`). Downloads are hashed as they arrive into a staging folder; the skill folder changes only when everything verified; nothing is written or deleted through a symbolic link; every read asks for `published=1`. `everyInstall()` + `reportInstalls()` tell the dashboard what is here (`POST /api/skills/sync`) `autoUpdate` is the unattended run a session start triggers: no `--force`, nothing removed, nothing the person removed by hand installed again. A new install appears with one folder rename; an update cut short finishes on the next run (files already holding the new bytes are not edits). |
| `hooks.mjs` | `phd hook <Event>` and its detached worker. SessionStart also asks `POST /api/skills/sync` beside the brief (never ahead of it) and starts the worker when a library skill is behind. |
| `settings.mjs`, `install.mjs` | hooks in `settings.json` (merge / remove; a dotfiles link is written through to its file inside the home folder and kept, anything else that is not a plain file is refused); skill copy; the bundled design skills copied to `~/.claude/skills/<name>` (only where the user has none of their own; ours carry a `.phd-bundled` marker); MCP registration |
| `mcp.mjs` | `phd mcp`: stdio proxy to `POST /api/mcp` + three local tools |
| `commands/` | what each `phd <command>` prints and in what order it calls the above |

Rules that hold everywhere: no dependencies; every network call has a timeout; a token is never
printed, logged or passed as an argument, and a stored token is sent only to the dashboard it
was issued for; nothing writes inside a project except `.phd.json`, `.phd/SOP.md` and the marked
block in `CLAUDE.md`, never through a symbolic link or a linked folder, and a project file is read
through a link only when the real file is a regular file inside the project of the same kind that
the checkout's own repository tracks (`safeFiles.mjs`); text a server or a commit sent is printed only through `printable()`; git never
runs a program the repository's own config names, and does nothing that config could steer when the
config cannot be checked.
(`phd pull` writes one transcript into `~/.claude/projects/` — Claude Code's folder, not the
project's.)
