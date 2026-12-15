# Roadmap — the-phd-engineer-project-dashboard

What exists, what was taken out, and what is not done. "Built" means it has tests or was run
end to end; anything only written is listed under **Not verified**.

## Built

**Hosting**
- Next.js on Cloud Run; Firestore for data, Cloud Storage for files; nothing kept on the instance.
- One idempotent deploy command: APIs, database, indexes and expiry rules, bucket and folders,
  service account, secrets, service, nightly job, self-check (`deploy/deploy.sh`).
- A self-check and repair inside the app (Settings → Cloud, `/api/cloud/*`).
- One-time import of an old local SQLite workspace (`npm run import-sqlite`).

**Access**
- Owner claim with a one-time setup code; invitations; password, Google and GitHub sign-in.
- API tokens, device tokens, OAuth 2.1 for MCP clients (dynamic registration, PKCE, device flow).
- The Access portal: tokens, devices, connected apps, browser sessions, people (invite, change
  role, turn off, remove), password, audit.

**Claude**
- `/api/mcp`: the dashboard's own MCP endpoint (33 read + 31 write tools); read-only tokens see
  only read tools.
- The standing brief: SOP in full at session start, on resume and after compaction; a digest
  with every prompt; `.phd/SOP.md` imported by `CLAUDE.md`; card feedback delivered once.
- Session sync from every computer, live; read on any device; name, star, search; continue on
  another computer with `phd pull`.
- `phd`, the device agent (`../the-phd-engineer`): login, setup, link, index, git, sync, pull,
  hooks, stdio MCP proxy.

**Work**
- Boards where cards are the only unit of work, tagged task or bug; lanes To do → Working on it
  → Testing → UAT → Done; history on every card; feedback, rework and accept in UAT.
- Per project: SOP, work prompt, memory, log, roadmap, notes and documents, cheatsheets, assets
  and palette, connections between projects.
- Code facts pushed by the agent: features, stack, directory, dependency graph, git per device,
  Rust workspace, Frappe bench. Pull requests through the forge API.
- Rust as a project type: Rust steps in the default SOP, Cargo workspace facet.

**Files**
- One Files list over pasted images, images pasted into Claude Code, assets and Drive files —
  per project, with where each is used, single and bulk delete.
- Unused pasted files expire after a retention period; the Bin restores almost anything else.

**Interface**
- One design system (`docs/ui-spec.md`, `src/components/ui/`); desktop sidebar, tablet rail,
  phone drawer; installable to a phone's home screen; light and dark.

## Removed

| What | Why |
|------|-----|
| Mind-map canvas, project Structure tab | a drawing tool, not tracking (ADR-006) |
| Tasks & Issues section and its tools | cards carry a task/bug tag instead (ADR-011) |
| SQLite and every SQL backend, the storage wizard, relocate-to-SSD, backup/restore of a data folder | hosted on Firestore; backups are Google Cloud's (ADR-007) |
| Server-side git commands, file reading, dev-server and port tools, bench commands | the server never reads or runs anything on a machine (ADR-008) |
| The `.claude` folder browser | replaced by synced Sessions and the per-device files report |
| Double-click `.command` launchers, `phd.config.json` | configuration is environment variables only |
| The per-project `tpe-api-key.json` file | devices sign in with `phd login`; no key is written into a repository |

## Not verified

- A deploy into a real Google Cloud project. The script was run against a stand-in `gcloud` and
  every command and flag was checked against the installed SDK; the app was run against the
  Firestore emulator and a Cloud Storage emulator.
- The Cloud Shell and Cloud Run buttons, and the Cloud Shell tutorial.
- Google and GitHub sign-in (no provider was configured in testing).
- The agent's hooks inside a live Claude Code session, and `claude --resume` after `phd pull`.
  The hook input and output follow the documented format and were run by hand.
- Windows, for the agent.

## In progress (designed and checked, not built yet)

Each of these has a written, reviewed design. Each will be built and tested before it is listed
under **Built**.

- Cloud docs: documentation kept in the dashboard instead of the repository, with a `.claude`
  folder (`memory/`, `skills/`, `CLAUDE.md`) for the project and for every sub-project. The
  path rules are built (`src/lib/docs/`); the store, tools and screens are not.
- Native stack guides for Frappe, Next.js, React Native, Vue, Angular, Svelte, Node, HTML, CSS,
  Tailwind, JavaScript, Electron, Python, Django, FastAPI, PHP, Ruby, Flutter, Swift, Kotlin,
  Java, C#, C++, Go, Rust and the Claude API. The stack registry is built
  (`../the-phd-engineer/stacks/registry.json`); the guides are not written.
- A code reference map, so Claude looks a symbol up and reads only the lines it needs.
- Deploys to AWS, Utho and bare-metal servers, CI/CD pipelines, git authentication, and a daily
  backup to Google Drive.
- Running the dashboard on a Mac mini with one command (no Docker), on SQLite and local files,
  reachable on your own domain.
- A skills library: Claude skills of any size kept in the storage bucket, read by Claude over
  the connector only when a task needs them, and updated on every computer after one click.
  Built and tested so far: the shared rules (`src/lib/skills/contract.ts`), storage by SHA-256,
  versions that only a person publishes, upload sessions for large skills, bounded reads, the 17
  routes under `/api/skills`, and the five MCP tools (`phd_list_skills`, `phd_get_skill`,
  `phd_read_skill_file`, `phd_search_skill`, `phd_publish_skill`), and the screens: `/skills`
  (the list, search and tags, **Add skill** from a `.zip`, the one-click **Update all**, deleted
  skills to restore) and `/skills/<name>` (the rendered `SKILL.md`, files, versions with
  Publish / Reject / go back, devices, settings), and on a computer `phd skills list / install /
  update / remove / status / auto` (in `../the-phd-engineer`), which downloads only what changed,
  never replaces a file you edited, and tells the dashboard which devices are behind. Installed
  skills update by themselves when a Claude Code session starts, and a skill marked "install on
  every linked device" arrives the same way (`phd skills auto off` stops both on a machine).
  `phd skills push <folder>` sends a skill folder of any size up from a computer (only the files
  the library lacks travel; the version waits for a person's look).
  `phd skills fetch <name> <path>` brings one large file of a lite install onto a computer, where
  it then stays across updates.
  **Add skill** in the browser takes a dropped folder of any size: it is checked before anything is
  sent, only the files the library lacks travel (a large one in parts), and it can be cancelled.
  Every skill the agent package ships fits Claude's limits (a description of at most 1,024
  characters, no angle brackets) and is accepted by the library; 59 of the 69 were not, and the
  agent's skill sync now fits each one as it mirrors it.
  The daily clean-up closes uploads nobody finished and, thirty days after a skill was deleted,
  removes its records and frees its name. It then removes from the bucket the files no version
  uses any more, once they have gone unchanged for a day; it removes nothing when it cannot read
  every record first.
  A skill's page shows its files as a folder tree with the chosen file's text beside it. A version
  that is waiting is shown against the published one: every added, changed and removed file is
  marked, and a changed file shows which lines changed. Characters a screen does not draw, or that
  change the direction text is read in, are written out, so a reviewer reads what Claude would.
  The deploy script sets the bucket up for big files: the app may sign upload addresses as its
  own service account (and no other), browsers on the dashboard's address may send a file
  straight to the bucket, and the bucket clears upload parts nobody finished after a day. Each is
  a warning when a project refuses it — files then pass through the app — and bucket settings
  the owner made are kept. `./deploy/deploy.sh uploads` sets the two bucket settings alone.
  Not built yet: a `.zip` over 32 MB in the browser (drop the unzipped folder instead).
  `docs/build/README.md` has the exact state.
- A plain-language guide to all of it.

## Not done

- A project token that can only see one project (tokens are workspace-wide, with a scope).
- Publishing the agent to npm — it installs from a clone.
- Search across everything (each list has its own search).
