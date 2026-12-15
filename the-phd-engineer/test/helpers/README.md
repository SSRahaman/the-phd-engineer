# test/helpers/

| file | what |
|---|---|
| `fake-dashboard.mjs` | the server contract on `node:http` — answers AND refusals (401, 404 unknown device, 409 offset, whole-lines, 4 MiB per chunk / 24 MiB for one line alone, 32 MB body) — recording everything it receives Also the skills library a device reads: `GET /api/skills`, `…/{name}/manifest` (ETag / 304), `…/{name}/file`, `POST /api/skills/sync` — with knobs to serve wrong bytes (`skillTamper`) or a changed file list (`manifestPatch`) `POST /api/skills/sync` is worked out from `skills` like the real dashboard unless `syncAnswer` is set; `slowPaths` makes one route answer late. |
| `fixtures.mjs` | temp dirs, a sandboxed environment (HOME / config / Claude dir), temp git repos, `runCli()` |
| `transcripts.mjs` | Claude Code transcript files in Claude Code's own layout |

These files only export; they contain no tests.
