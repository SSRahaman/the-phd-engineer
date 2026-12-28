# Dashboard endpoints the device agent uses

A short, exact reference for what `phd` (this package) calls on the dashboard. It is **not** the
dashboard's whole API — the authority for that is `docs/cloud-contract.md` in the dashboard repo,
and for the MCP tools it is `tools/list` on `POST /api/mcp`. If this file and the server disagree,
the server is right and this file is a bug.

Every request carries `Authorization: Bearer <token>` (the `phd_dev_…` token from `phd login`)
except the three OAuth endpoints. Errors are `{ "error": "<message>" }`; `401` adds
`code: "unauthorized"` (→ `phd login`), `403` adds `code: "forbidden"`.
**The server never reads a device's disk** — every path below is a label, never opened.

## Sign-in (OAuth 2.0 device grant, RFC 8628) — `lib/login.mjs`

| call | body → answer |
|---|---|
| `POST /api/oauth/device/code` | `{ client_name, scope: "read write" }` → `{ device_code, user_code: "ABCD-EFGH", verification_uri, verification_uri_complete, expires_in: 900, interval: 5 }`. The agent ignores both addresses: it shows and opens `<the dashboard it asked>/activate?code=<user_code>`, built locally, and only when `user_code` is letters, digits and dashes (else `<dashboard>/activate` and the code printed for typing). |
| `POST /api/oauth/token` | form: `grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=…` → `200 { access_token: "phd_dev_…", token_type: "Bearer", expires_in, scope }` · `400 { error }` with `authorization_pending` (keep polling) · `slow_down` (+5 s) · `expired_token` · `access_denied` · `invalid_grant` · `429 slow_down` + `Retry-After` |
| `POST /api/oauth/revoke` | form: `token=…` → `200 {}` always (`phd logout`) |
| `GET /api/auth/me` | → `{ kind, name, scopes, tokenId, deviceId, user: { id, name, email, role } \| null }` or `401` (`phd status`, `phd doctor`, checking a token before it is stored; `phd pull` reads `user.id` to tell the person's own sessions from others') |

## The device — `lib/device.mjs`

`POST /api/devices` `{ id, name, hostname, platform, agentVersion }` → the device. `id` is minted
once by the agent (`dev_` + 24 hex) and must match `^[A-Za-z0-9._-]{6,80}$` — the same pattern on
every endpoint that takes a `deviceId`, the git snapshot included. `403` = the id belongs to
another account → the agent mints a new one.

## Which project is this folder — `lib/commands/link.mjs`, `lib/hooks.mjs`

| call | body → answer |
|---|---|
| `POST /api/agent/resolve` | `{ cwd, deviceId, remoteUrl? }` → `{ project: { id, ref, name, framework, frappeApp } \| null, via: "link" \| "remote" \| "path" \| null }`. `remoteUrl` is sent with credentials stripped. |
| `POST /api/agent/link` | `{ deviceId, projectId, path }` → `{ ok, device }` (`path: null` unlinks. `phd link --unlink` in an app that was linked to the project of its bench sends the folder of the bench: it gets its place back). `404` unknown device / project. |
| `GET /api/projects` | → `Project[]` (to choose from in `phd link`; `phd link --all` finds the project of each folder in it: by its Git address, the folder it was made for, or its name) |
| `POST /api/projects` | `{ name, framework?, rootPath?, benchPath?, frappeApp?, repoUrl? }` → `201` project · `409` name taken (`phd link --create`, `--all`) |

`phd link --all` (`lib/commands/linkAll.mjs`) also uses these:

| call | body → answer |
|---|---|
| `GET /api/groups` | → `{ id, name, members: [{ id, name, ref, role, … }] }[]` |
| `POST /api/groups` | `{ name }` → `201` the group. Each call makes a new one, also for a name that exists. After a run that was cut off here, `planGroup` takes the empty group with the name of the product |
| `PATCH /api/projects/{id}` | `{ groupId, groupRole?, was: { groupId: "" } }` connects a project, `{ frappeApp, was: { frappeApp: "" } }` chooses the project app of a bench. `was` is what the field held when it was read: `409` with `code: "changed"` when somebody set it meanwhile, and theirs stays |

## What the hooks call — `lib/hooks.mjs`

| call | used by | body → answer |
|---|---|---|
| `GET /api/agent/briefing?project=&app=&session=&event=` | SessionStart (`event` = `start` \| `resume` \| `compact`), `phd link` | → `{ project, sopHash, text (≤ 9500), digest (≤ 900), feedback, sopMarkdown }`. `text` is printed as `additionalContext`; `sopMarkdown` is written verbatim to `.phd/SOP.md` when `sopHash` changed. `project.gitAccount` and `project.gitRepository` name the account chosen for the project, or for the app asked for, and its repository; an older dashboard leaves them out. |
| `GET /api/agent/accounts?project=` | `phd git account`, `phd status`, `phd doctor`, and the worker of a SessionStart (each project once a day) | → `{ frappeApp, project: { repository, account }, apps: { "<app>": { repository, account } } }`. `frappeApp` is the project app of a bench; an older dashboard leaves it out. `account` is a login name or null, `repository` like `github.com/demo-work/backend`. `404` from a dashboard that does not know the question: no account is known then. |
| `POST /api/agent/prompt` | UserPromptSubmit | `{ projectId, sessionId, prompt, deviceId }` → `{ ok, digest }`. The server logs the prompt (actor "you"); `digest` is printed as `additionalContext`. |

A prompt also carries `app`: the app of a bench whose folder this is, for its steps and its memory. `null` says that the project app counts, in the bench folder and where the project is that one app. In a clone outside a bench it is left out, because the clone can be of any app.

## Claude Code sessions — `lib/sessions.mjs`, `lib/pull.mjs`, `lib/claudeFiles.mjs`

`POST /api/claude/sync` `{ deviceId, sessionId, cwd, projectId?, gitBranch?, model?, offset, chunk, event? }`

- `offset` — **byte** offset of `chunk` in the transcript; `chunk` — whole lines ending in `\n`;
  `sessionId` matches `^[A-Za-z0-9._-]{8,120}$`.
- Size: a chunk of **several lines** is ≤ 4 MiB (4,194,304 bytes of UTF-8; the agent sends
  ≤ 4,000,000). A chunk that is exactly **one line** (one trailing `\n`, none before) may be up to
  24 MiB (25,165,824 bytes) — a line longer than a chunk is therefore always sent alone. The whole
  JSON body is capped at 32,000,000 bytes.
- `200 { ok, byteCount, turnCount, projectId, added }`
- `409 { expectedOffset, busy? }` — continue from `expectedOffset`; `busy: true` (or the same offset
  back) means another upload of that piece is in flight: stop, the next run picks it up.
- An empty `chunk` with `event: "end"` at the current offset marks the session ended (SessionEnd).
- Who calls it: the PostToolUse hook during a turn (at most once every 20 s per session, never with
  `event`), PreCompact, Stop, SessionEnd, and `phd sync` by hand. All of them send from the offset
  the last one reached; none of them sends a line that is not complete yet.
- `404` unknown device · `400` not whole lines · `400` "chunk too large (… a longer single line
  must be sent alone)" · `400` "line too large (…)" · `413` body over 32,000,000 bytes · `403 { error }`
  the session is refused (another person's, or this sign-in may not write). A `400`/`413` is
  remembered as `blocked` at that offset; a `403` as `blocked` for the whole session, with the
  server's sentence, until this machine signs in again — `phd sync` by hand offers either once more.

`PUT /api/claude/files` `{ deviceId, files: [{ kind: "memory" | "skill", project, name, rel, description?, content? }] }`
→ `{ ok, saved }`. Each call **replaces** the device's previous report (≤ 400 files; `content` only
for memory files, ≤ 200 KB each). `project` is a project id, or `null` for user-level files.

`DELETE /api/claude/sessions/{id}` — drop the synced copy. A person does that on its page: a computer’s sign-in may not.

Reading them back — `phd pull` (`lib/pull.mjs`), read scope:

| call | answer |
|---|---|
| `GET /api/claude/sessions?project=<projectId>&limit=30` | `{ sessions: [{ id, projectId, userId, deviceId, deviceName, cwd, gitBranch, title, name, lastActivityAt, byteCount, lineCount, turnCount, status, devices: [] }] }`, most recently active first. With no id, `phd pull` takes the first whose `userId` is the signed-in person's (the first of all only when no session carries `userId`, an older dashboard). When none of the 30 is the person's, it asks again with `limit=500` (the dashboard's cap); so do `--list --all` and a shortened id. |
| `GET /api/claude/sessions/{id}?turns=1` | `{ session: { id, userId, deviceName, … }, … }` — who owns a session pulled by its full id, so `phd pull` can say it is another person's |
| `GET /api/claude/sessions/{id}/raw` | the transcript bytes **exactly as uploaded** (`content-type: application/x-ndjson`, sent as an attachment) · `404 { error }` unknown session. The agent compares them byte for byte with a local copy before writing anything. |

## What the device computes and pushes — `lib/push.mjs`

`phd index` in a bench sends `facets/frappe` first. The answers to the facets and to `git/snapshot` name the project app of now (`frappeApp`, or `null`), and that app is indexed. A dashboard before #card1659 leaves it out: then what `phd link` heard counts.

| call | body |
|---|---|
| `PUT /api/projects/{id}/index` | `{ index: ProjectIndex, deviceId, deviceName, root, bench? }` — tree, tech stack, libraries, features, docs, dependency graph (`lib/index/`). `bench`: the command ran in the bench, so the app in `root` is what the person asked for. Without it, `409` for the code of one app when the project is the whole bench or another app (#card1657) |
| `PUT /api/projects/{id}/git/snapshot` | `{ deviceId, deviceName, at, repos: [GitRepoState] }` — one repo, or one per app on a Frappe bench (`app` names it). Each: `{ app, root, isRepo, branch, detached, upstream, remoteUrl, host, webUrl, ahead, behind, fetchedAt, dirty, changed: [{ code, path }] (≤ 200), changedCount, lastCommit, log (≤ 40), account }`. `account` is the login name Git uses for this repository, or null: none is set, an SSH key decides, or a key stands in the address. Commit `subject` / `author` have control, bidi and invisible characters removed; `hash` / `short` are hex and `date` is an ISO date (or empty) — a commit message cannot shift one field into another. When the repository's own config could not be checked, `changed` is empty (status was not run). `kept: true` in the answer: this was one app of a linked bench, and the report of the whole bench stays |
| `PUT /api/projects/{id}/facets/rust` | `{ deviceId, deviceName, data: { workspaceRoot, toolchain, edition, msrv, crates: [{ name, version, path, kinds, edition, features, uses, binaries }], dependencies: [{ name, version }], profiles } }` |
| `PUT /api/projects/{id}/facets/frappe` | `{ deviceId, deviceName, data: { bench, apps: [{ name, version, branch, core, remoteUrl, modules }], sites } }` |

## MCP — `lib/mcp.mjs`

`POST /api/mcp` — JSON-RPC 2.0, one message or a batch, stateless; answers `application/json`;
a notification gets `202` with an empty body; `401` carries
`WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource"`.

Claude Code reaches it either directly (`claude mcp add --transport http phd <url>/api/mcp …`) or
through `phd mcp`, a stdio proxy that forwards every message with this machine's token and adds
four tools that need the local disk: `phd_index_project`, `phd_git_sync`, `phd_sync_session`, `phd_save_skill`.
The tools themselves (cards, log, memory, SOP, docs, sessions…) are the dashboard's — ask
`tools/list`, or `phd_guide`, rather than trusting a list written here.

## Reading a project (any client)

`GET /api/projects/{id}/context?app=` — the cold-open bundle (`phd_project_context` returns the same).
