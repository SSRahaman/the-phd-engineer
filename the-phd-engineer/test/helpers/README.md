# test/helpers/

| file | what |
|---|---|
| `fake-dashboard.mjs` | the server contract on `node:http` — answers AND refusals (401, 404 unknown device, 409 offset, whole-lines, 4 MiB per chunk / 24 MiB for one line alone, 32 MB body) — recording everything it receives |
| `fixtures.mjs` | temp dirs, a sandboxed environment (HOME / config / Claude dir), temp git repos, `runCli()` |
| `transcripts.mjs` | Claude Code transcript files in Claude Code's own layout |

These files only export; they contain no tests.
