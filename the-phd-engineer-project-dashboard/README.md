# the-phd-engineer-project-dashboard

The single source of truth for a programmer working with Claude Code: every project's board,
SOP, memory, log, files, code index and Claude sessions — hosted on Google Cloud and the same on
every device, phone included. Its other half is **`phd`**, the device agent in
[`../the-phd-engineer`](../the-phd-engineer), which connects each computer and keeps the
project's SOP in front of Claude.

- **Next.js 16** (App Router, React 19, TypeScript) on **Cloud Run**
- **Firestore** for data · **Cloud Storage** for files · Secret Manager · Cloud Scheduler
- Sign-in with a password, Google or GitHub; API tokens, device tokens and OAuth for MCP clients
- An **MCP endpoint** at `/api/mcp` — Claude's tools are served by the dashboard itself

## Deploy

```sh
./deploy/deploy.sh --project YOUR-PROJECT --region YOUR-REGION
```

One command, safe to re-run (that is also how you update). It creates the database, its indexes
and expiry rules, the bucket and its folders, a least-privilege service account, the secrets, the
Cloud Run service and the nightly job — then asks the running app to check itself and prints the
address and a one-time setup code. Details, options, the Cloud Shell button, sign-in providers
and backups: **[deploy/README.md](deploy/README.md)**. Plain-language walkthrough:
**[START-HERE.md](START-HERE.md)**. Other clouds (AWS, Utho, a server you rent):
**[deploy/CLOUDS.md](deploy/CLOUDS.md)**. Your own Mac mini, reached from your phone over Tailscale
(no cloud bill): **[deploy/macmini/README.md](deploy/macmini/README.md)**.

## Connect a computer

Open **Connect** in the dashboard on each computer where you use Claude Code, and run its commands in
Terminal, one after the other. The first one installs `phd` from the dashboard, and the same command
updates it later. From a clone of this repository it works too, one command after the other:

| Command | What it does |
|---|---|
| `npm install -g ./the-phd-engineer` | Installs `phd` from its folder. Run it in the root of the repository |
| `phd login --url https://YOUR-DASHBOARD` | Signs this computer in. You approve the code in a browser |
| `phd setup` | Puts the skill, the hooks and the MCP server into Claude Code |
| `phd link` | Links a project. Run it in the folder of the project, once for each |

Tools only, nothing installed: `claude mcp add --transport http phd https://YOUR-DASHBOARD/api/mcp`.

## File uploads

Drive, project assets, Skills, resource icons and image-enabled editors support drag and drop alongside their pickers. See [file drops](docs/file-drops.md) for the browser and validation rules.

Project Docs and the Guest Portal share [a searchable page list](docs/documentation-reader.md) with a wide reading area.

## Skills library ("App global skills")

The workspace's Claude skills, kept in the object store instead of on each computer, shared by
every project.

- **Add one.** Drop a skill's folder or a `.zip` on **Skills**, or run `phd skills push <folder>`
  on a computer. A skill may hold large files (2 GB a skill by default); a file over 8 MB goes
  straight to the bucket.
- **Claude reads it when a task needs it.** Over MCP Claude lists the skills, opens one skill's
  `SKILL.md`, reads a part of one file, or searches inside a skill. Nothing else is loaded.
- **Or you hand it over.** A published skill is also something you can attach to a conversation
  (`phd://skills/<name>`), and the `use_skill` prompt loads one and tells Claude to work by it.
- **An index first.** The recommended layout is `SKILL.md`, `index.md` (every topic and its file),
  `topics/` and `learn/` (a guide for someone new to the subject); **Download template** on the
  page gives it. Claude reads the index, then only the topic files a task needs.
- **Named in a prompt.** In a project's Prompt tab, `//` lists the published skills and inserts
  `skill:<name>`; the work prompt tells Claude to load each skill it names.
- **A missing skill.** Claude offers to write it, researches it at official sources and proposes
  it (or start the `write_skill` prompt); the proposal waits for the owner like any other.
- **Updates wait for the owner.** A version sent by Claude, by a computer or by someone on the
  team is an update request: it is saved, checked against the standard, and waits.
  **Update all** on the Skills page publishes everything waiting in one click; a version that
  pre-approves tools, defines hooks, runs a command on load or seems to hold a credential is
  shown first and published by itself. A token can never publish.
- **Computers follow.** `phd skills install <name>` puts a skill into Claude Code, and `phd skills update`
  brings the published version. A skill that the owner marked with **Enable auto-sync** comes to every
  linked computer by itself, and so do its new versions, when a session starts.

Design and rules: [docs/designs/skills-library.md](docs/designs/skills-library.md). The commands:
[`../the-phd-engineer/README.md`](../the-phd-engineer/README.md).

## Run it locally

| Goal | Command |
|------|---------|
| A quick look — nothing is saved | `PHD_DB_BACKEND=memory npm run dev` |
| On your own machine, kept on its disk, no cloud at all | `PHD_DB_BACKEND=sqlite npm run dev` — the database is one file, `data/phd-store.sqlite`, and uploads go to `data/objects`. Set `PHD_DATA_DIR` to keep them somewhere else |
| The real database engine, locally | `npm run emulators` (downloads the Firebase CLI; needs Java), then `FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 PHD_GCP_PROJECT=demo-phd npm run dev` — data lasts until the emulator stops |
| Against your real project | `gcloud auth application-default login`, then `PHD_GCP_PROJECT=… PHD_GCS_BUCKET=… npm run dev` |
| Files in an S3 bucket instead (Amazon S3, Utho object storage) | add `PHD_S3_BUCKET=… PHD_S3_REGION=… AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=…` in place of `PHD_GCS_BUCKET`, and `PHD_S3_ENDPOINT=https://…` for a service other than Amazon. The database stays Firestore. Every setting is in [`docs/cloud-contract.md`](docs/cloud-contract.md) |

It serves on `http://127.0.0.1:4319`. Locally the dashboard is open (no sign-in) unless
`PHD_AUTH=required`. While it is open it answers only on localhost, an IP address or a name on
your own network (`mac-mini`, `mac-mini.local`); a public name or a tunnel gets a 403 until you
list it in `PHD_ALLOWED_HOSTS` — or, better, turn sign-in on. With a dev server running, `node scripts/seed-dev.mjs --url http://127.0.0.1:4319`
fills it with a sample project.

All configuration is environment variables — see the header of `src/lib/config.ts` and the table
in `deploy/README.md`. There is no config file. On Google Cloud there is no SQL database; a dashboard on a
machine of your own can keep everything in one SQLite file (`PHD_DB_BACKEND=sqlite`).

**Coming from the old local version:** `npm run import-sqlite -- --db ./data/phd.db --objects ./data/objects --dry-run`,
then again without `--dry-run`, with the environment pointing at the target project.

**Looking at the screens:** `npm run screens -- --out /tmp/phd-screens` photographs the pages of a
dashboard running on this machine (start one as above, then `node scripts/seed-dev.mjs` for
believable data) at the sizes `docs/ui-spec.md` names, in light and dark, and says which pages threw
a script error or scroll sideways. It uses the Chrome, Edge or Brave already installed, headless, on a
profile of its own: no download, no package, and it never opens your own browser profile. `--pages`,
`--sizes`, `--themes` and `--click "text=Add card"` narrow it (the top of `scripts/screens.mjs`).

**Done trying it on a Mac:** `bash ../clean-mac.sh` (from this folder) lists everything this project
put on the Mac, with sizes, and asks before deleting: `node_modules` and the build output in both
packages, the `phd-*` folders tests left in the temporary folder, the local `data/` folder and `.env`
files, the `phd` command with its Claude Code hooks, and the Mac mini kit if it is installed there.
`--dry-run` only shows; `--keep-data` frees space and keeps your data. It never deletes a file git
tracks, your `~/.claude/skills`, or anything in a cloud.

## Checks

| Command | What it does |
|---|---|
| `npm test` | The unit and route tests, with the data in memory. A test that names no database is refused, never sent to the real one |
| `FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 npm test` | The same tests on the Firestore emulator |
| `npx tsc --noEmit -p . && npm run lint` | The types and the lint rules |
| `npm run indexes` | Writes `deploy/firestore.indexes.json` again after a query changed |

## Where to read

| Doc | |
|-----|--|
| [START-HERE.md](START-HERE.md) | put it online and connect a computer, without jargon |
| [ARCHITECTURE.md](ARCHITECTURE.md) | the shape and the decisions (ADRs) |
| [docs/cloud-contract.md](docs/cloud-contract.md) | the contract between server, agent and UI: routes, tokens, sync |
| [docs/ui-spec.md](docs/ui-spec.md) | the design system: tokens, components, page patterns, what is banned |
| [docs/designs/skills-library.md](docs/designs/skills-library.md) | the skills library: storage, review before publishing, Claude's tools, `phd skills` |
| [docs/designs/search.md](docs/designs/search.md) | search across everything: what is searched, the ranking, `GET /api/search`, `phd_search`, the Ctrl K palette |
| [deploy/README.md](deploy/README.md) | deploying, updating, removing, backups |
| [src/lib/backup/README.md](src/lib/backup/README.md) | the downloaded backup: what is in it, its format, what a new table must add |
| [deploy/CLOUDS.md](deploy/CLOUDS.md) | choosing Google Cloud, AWS or Utho: where the files live, serverless hosting, a server you rent, and Firestore credentials on each |
| [ROADMAP.md](ROADMAP.md) | what is built, what was removed, what is not done |

Every folder under `src/` carries its own `README.md`. The in-app **Guide** (also `phd_guide`)
is `src/lib/guide.ts`.

## Conventions

- `lib/*` is server-only; data flows one way (server component → store; client → route → store).
- `>>> WHY / RULE / RESTRICTION` comments mark load-bearing intent — read them before editing.
- One component for one job (`src/components/ui/`); no native `<select>`, no emoji in the
  interface, no decoration that carries no information.
- Change code → update its folder README, the contract and the Guide in the same change.
