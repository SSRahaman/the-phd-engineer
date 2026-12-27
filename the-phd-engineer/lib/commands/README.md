# lib/commands/ — one file per group of `phd` commands

Thin: parse flags, call the lib modules, print. No protocol logic lives here.

| file | commands |
|---|---|
| `login.mjs` | `phd login`, `phd logout` |
| `link.mjs` | `phd link`. The link is for a whole repository, so `keepLink` stops a folder inside one from moving it to another project |
| `push.mjs` | `phd index`, `phd git`, `phd sync` |
| `gitAccount.mjs` | `phd git account` (`<login name>`, `--name`, `--email`, `--all`): the account of this folder, or of each service or app. For a folder without an address it lists the steps to GitHub. What was typed is repeated only once it is a login name, because it can be a key |
| `pull.mjs` | `phd pull` (alias `phd resume`) |
| `docs.mjs` | `phd context` and `phd docs` (one command, two names): `sync [--delete]`, `status`, `pull [--accept-cloud]`, `show`, `start` and `stop` (background sync, `lib/receiver.mjs`), `watch` (its loop; in a terminal it is your own run). `syncByHand()` shows the steps, answers Ctrl+C, names the files a lost connection left undone and is what `phd link` uses for its first download |
| `skills.mjs` | `phd skills` (`list`, `install`, `update [--check]`, `remove`, `status`, `sync` (download the marked skills), `sync <name>… [--check] [--note] [--add] [--delete]` (one skill, both ways: `lib/skillsSync.mjs`; only with a name is anything sent), `auto [on\|off]`, `push <folder> [--name] [--note] [--check]`, `fetch <name> [<path>…]`; `--project`, `--lite` / `--full`, `--force`). `remove` remembers the name in the config (`skillsDeclined`) so the automatic install never brings it back; `install` forgets it. |
| `setup.mjs` | `phd setup` (`--update`, `--remove`, `--stdio`, `--no-mcp`, `--no-skill`, `--no-design`, `--refresh-families`) |
| `status.mjs` | `phd status`, `phd doctor` |
| `context.mjs` | shared: signed-in client, the linked folder, a terminal question |

`phd hook` and `phd mcp` go straight to `../hooks.mjs` / `../mcp.mjs`.
