# lib/commands/ — one file per group of `phd` commands

Thin: parse flags, call the lib modules, print. No protocol logic lives here.

| file | commands |
|---|---|
| `login.mjs` | `phd login`, `phd logout` |
| `link.mjs` | `phd link`. The link is for a whole repository, so `keepLink` stops a folder inside one from moving it to another project. In an app of a linked bench it stops as well (`belongs`): the app would take the place of the bench. `tieFolder()` has the steps for one folder: the link, the state of Git, the pages and the rules. `phd link --all` uses it too |
| `linkAll.mjs` | `phd link --all [--check] [--yes]`: looks (`look`), shows the plan (`show`), asks, carries it out folder by folder (`carryOut`) and says what comes next. `noteOut` keeps which folders stay without a project, so that no session calls them new. A bench in the folder of a product is a service like the others: what it holds comes from `benchIn`, and it is closed (`leaveOut`) before anything else happens to it. **RULE:** nothing is written before the answer. **RULE:** each step leaves a sign by which the next run knows that it is done, so a run that is cut off is finished by the same command. **RULE:** one run at a time on a computer (`alone`): two of them made two groups |
| `push.mjs` | `phd index`, `phd git`, `phd sync` |
| `gitAccount.mjs` | `phd git account` (`<login name>`, `--name`, `--email`, `--all`): the account of this folder, or of each service or app. For a bench in the folder of a product it shows the apps of one's own. For a folder without an address it lists the steps to GitHub. What was typed is repeated only once it is a login name, because it can be a key |
| `pull.mjs` | `phd pull` (alias `phd resume`) |
| `docs.mjs` | `phd context` and `phd docs` (one command, two names): `sync [--delete]`, `status`, `pull [--accept-cloud]`, `show`, `start` and `stop` (background sync, `lib/receiver.mjs`), `watch` (its loop; in a terminal it is your own run). `syncByHand()` shows the steps, answers Ctrl+C, names the files a lost connection left undone and is what `phd link` uses for its first download |
| `skills.mjs` | `phd skills` (`list`, `install`, `update [--check]`, `remove`, `status`, `sync` (download the marked skills), `sync <name>… [--check] [--note] [--add] [--delete]` (one skill, both ways: `lib/skillsSync.mjs`; only with a name is anything sent), `auto [on\|off]`, `push <folder> [--name] [--note] [--check]`, `fetch <name> [<path>…]`; `--project`, `--lite` / `--full`, `--force`). `remove` remembers the name in the config (`skillsDeclined`) so the automatic install never brings it back; `install` forgets it. |
| `setup.mjs` | `phd setup` (`--update`, `--remove`, `--stdio`, `--no-mcp`, `--no-skill`, `--no-design`, `--refresh-families`). `--update` ends with one line for each linked folder (`linkedFolders`): what of it was sent, or why nothing was. A dashboard that does not answer is asked for three of them, not for all |
| `status.mjs` | `phd status`, `phd doctor`. Both name a service that came into the folder later. For `phd doctor` that is a hint and no fault: a folder may stay without a project |
| `context.mjs` | shared: signed-in client, the linked folder, a terminal question (`ask`; with `ended`, Ctrl+C and Ctrl+D are an answer too), and the refusal without a repository or with one that Git does not open (`requireGit`) |

`phd hook` and `phd mcp` go straight to `../hooks.mjs` / `../mcp.mjs`.
