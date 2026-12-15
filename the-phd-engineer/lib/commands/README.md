# lib/commands/ — one file per group of `phd` commands

Thin: parse flags, call the lib modules, print. No protocol logic lives here.

| file | commands |
|---|---|
| `login.mjs` | `phd login`, `phd logout` |
| `link.mjs` | `phd link` |
| `push.mjs` | `phd index`, `phd git`, `phd sync` |
| `pull.mjs` | `phd pull` (alias `phd resume`) |
| `skills.mjs` | `phd skills` (`list`, `install`, `update [--check]`, `remove`, `status`; `--project`, `--lite` / `--full`, `--force`) |
| `setup.mjs` | `phd setup` (`--remove`, `--stdio`, `--no-mcp`, `--no-skill`, `--no-design`, `--refresh-families`) |
| `status.mjs` | `phd status`, `phd doctor` |
| `context.mjs` | shared: signed-in client, the linked folder, a terminal question |

`phd hook` and `phd mcp` go straight to `../hooks.mjs` / `../mcp.mjs`.
