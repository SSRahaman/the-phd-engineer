# test/helpers/

| file | what |
|---|---|
| `fake-dashboard.mjs` | the server contract on `node:http` — answers AND refusals (401, 404 unknown device, 409 offset, whole-lines, 4 MiB per chunk / 24 MiB for one line alone, 32 MB body) — recording everything it receives Also the skills library a device reads: `GET /api/skills`, `…/{name}/manifest` (ETag / 304), `…/{name}/file`, `POST /api/skills/sync` — with knobs to serve wrong bytes (`skillTamper`) or a changed file list (`manifestPatch`) `POST /api/skills/sync` is worked out from `skills` like the real dashboard unless `syncAnswer` is set; `slowPaths` makes one route answer late. The upload session too (`POST /api/skills/uploads`, `PUT …/blobs/{sha256}[?part=N]`, `commit`, `DELETE`), written from the dashboard's `uploads.ts`: exact part sizes, the SHA-256 check, `409 incomplete`; `pending` holds what a token's push leaves waiting, `publish(name[, seq])`, `reject(name)` and `goBack(name, seq)` are the owner's clicks, and `/__bucket/…` stands in for a signed bucket address (no sign-in — `bucketPuts` records whether a bearer was sent). Knobs: `partBytes`, `directUpload`, `signedUrl`, `bucketFails`, `dropOnce`, `extraMissing`, `pushPublishes`, `pushFlags` Documentation sync too (`GET` / `PUT` / `POST …/docs/sync`: the 8 MB body limit, 409 on another base, the hash check, and with `knowsFolders` the 403 for a computer that has not linked the project) with `hangUp`, which drops the connection before a request is done or after it, when only the answer is lost. Groups (`GET` / `POST /api/groups`) and `PATCH /api/projects/{id}` with `was` (409 `changed`); `onWrite(entry, "before" \| "after")` sees every write and ends the connection there when it answers `"cut"` |
| `fixtures.mjs` | temp dirs, a sandboxed environment (HOME / config / Claude dir), temp git repos, `runCli()`, and `talkToCli()`, which answers the questions of a command |
| `terminal.mjs` | loaded before the CLI by `talkToCli()`: the program takes its input and output for a terminal |
| `disk.mjs` | loaded before the CLI (`NODE_OPTIONS=--import`): counts how often `phd` stops to ask the disk about a folder, or lets each question about it take long, as on a disk in the network |
| `transcripts.mjs` | Claude Code transcript files in Claude Code's own layout |
| `codemapRepos.mjs` | the §9.1 code-map fixture repositories, one small project per language and framework (`REPOS`), and `lineOf()` to find a line by its text |
| `stackTrees.mjs` | project trees for the stack-detection tests (`tree()`), one text builder per kind of manifest, and the trees the design's precedence examples name (`TREES`) |

These files only export; they contain no tests.

`fake.accounts` holds the Git accounts an owner chose: `GET /api/agent/accounts`, and `gitAccount` with `gitRepository` in the brief.
Null, the default, is a dashboard before that release: 404, and nothing in the brief.
