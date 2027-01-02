# Roadmap — the-phd-engineer-project-dashboard

What exists, what was taken out, and what is not done. "Built" means it has tests or was run
end to end; anything only written is listed under **Not verified**.

## Built

**Hosting**
- Next.js on Cloud Run; Firestore for data, Cloud Storage for files; nothing kept on the instance.
- One idempotent deploy command: APIs, database, indexes and expiry rules, bucket and folders,
  service account, secrets, service, nightly job, self-check (`deploy/deploy.sh`).
- A self-check and repair inside the app (Settings → Cloud, `/api/cloud/*`).
- Google Cloud + Utho: the app on Cloud Run, the database in Firestore, the files in a Utho object
  storage bucket (`deploy/deploy.sh --objects s3`, `deploy/GOOGLE-UTHO.md`). The bucket's key is
  asked for on the terminal and kept in Secret Manager; an update keeps the store; the deploy
  refuses to move a running service's files without `--files-copied`.
- An S3 bucket's privacy is checked by the app itself: a file, a listing and a write are asked for
  with no key, and the self-check fails if one is answered (Settings → Cloud, "File privacy").
- One-time import of an old local SQLite workspace (`npm run import-sqlite`), into whichever
  database the dashboard is set to (Firestore, SQLite or PostgreSQL).
- A native Mac mini installer (`deploy/macmini/setup.sh`) and a seven-step browser wizard.
  New installs default to PostgreSQL 19 on a private Unix socket. SQLite remains available.
  Keep files on the internal drive, an external SSD, Google Cloud Storage, Utho Noida or another
  S3 service. The database and nightly backups have independent disk choices. The app waits
  for a disconnected drive, runs on loopback as an unprivileged user and uses launchd and the
  System keychain. Updates can roll back automatically. Tailscale is the default route, with
  optional SSH and Screen Sharing. A public name can use Cloudflare Tunnel or Caddy.
  The Machine screen shows the Mac's load, memory, disk, busy programs and open ports
  to the signed-in owner.
- Behind a proxy on the same machine, the sign-in limits count each visitor by the address that
  proxy sets (`PHD_CLIENT_IP_HEADER`, believed only from the machine itself).

**Access**
- Owner claim with a one-time setup code; invitations; password, Google and GitHub sign-in.
- API tokens, device tokens, OAuth 2.1 for MCP clients (dynamic registration, PKCE, device flow).
- Run without sign-in, the dashboard answers only to a name that can only be this computer or
  this network, so a website open in the same browser cannot reach it (ADR-017).
  `PHD_ALLOWED_HOSTS` adds names you own.
- The Access portal: tokens, devices, connected apps, browser sessions, people (invite, change
  role, turn off, remove, see and end one person's browsers and devices), password, audit.
- Sign-in controls for the owner (Access → Sign-in): email and password, Google and GitHub each
  switched on or off (a provider only once set up; never the last way in the owner uses),
  several browsers per person at once or one, an optional limit (a new sign-in ends the least
  recently used), and how many days a sign-in lasts (1 to 90). Settings → Cloud names what is on.
- Sign-in with Firebase Authentication (`deploy.sh --identity firebase`): Firebase keeps the
  passwords and runs Google sign-in, with "Forgot your password?" emails; the app still decides
  who comes in. No package: Identity Toolkit's REST API, and the ID token checked by Firebase's
  published rules. An account is matched by its Firebase uid, then by a verified email only;
  Firebase not answering refuses a password (it never falls back to an old hash). Existing
  passwords move to Firebase at their next sign-in. The deploy only reads Firebase's settings.
  `deploy/GOOGLE-UTHO.md` is the guide for Cloud Run + Firestore + Firebase + Utho.

**Claude**
- `phd sessions`: every Claude Code conversation of a computer in one list, with its folder and id, also without a sign-in. A number opens one in its
  own folder, whichever Claude account is signed in. Names and stars are the same on the computer, in the dashboard and in Claude Code. With `--cloud`
  a conversation of another computer is brought here and opened in one step.
- `/api/mcp`: the dashboard's own MCP endpoint (35 read + 31 write tools); read-only tokens see
  only read tools.
- An adding call that arrives again within 10 minutes counts once. A move names the lane it saw the
  card in, and an edit the text it began with.
- Every tool tells the client what it is: a short title, and whether it only reads, adds, or can
  replace or remove. Three reach your git host and say so.
- The arguments of every call are held against the tool's own description first. A field that the tool
  does not know, or a value that it cannot use, is named in the answer, and nothing is done. A field
  that is `null` counts as left out, and a text is stored as it was sent.
- Claude replaces no text that a person has just written: not in a card, an SOP step or a project, and
  not in a cheatsheet, a work prompt or the notes on a product. It gets the present text instead. The same
  goes for a tag of a file and a colour of a project that it would take away.
- What a person attaches to a conversation and starts like a command: the guide, a project's
  brief, a published skill and its files (MCP resources), and two prompts (`use_skill`,
  `start_work`). Both only read.
- Protocol revisions `2025-11-25` back to `2024-11-05`. A client on the newest one is given the
  server's description, its icon and a link to the dashboard.
- The Connect screen lists everything Claude gets, read from the endpoint's own tables.
- The standing brief: SOP in full at session start, on resume and after compaction; a digest
  with every prompt; `.phd/SOP.md` imported by `CLAUDE.md`; card feedback delivered once.
- Session sync from every computer, live; read on any device; name, star, search; continue on
  another computer with `phd pull`. A conversation goes to the project of the folder in which Claude
  was started, or nowhere, and then the person reads why. It shows all that the person said:
  also a message that was sent while Claude worked, an answer to its question and a reason for a no. `phd pull <id>` brings only a session of the folder's project.
- **Activity** shows what a person asked Claude, in their own words. Of the project's whole prompt it
  is the request in it, and in front of a long pasted text it is what they wrote themselves.
- `phd`, the device agent (`../the-phd-engineer`): login, setup, link, index, git, sync, pull,
  hooks, stdio MCP proxy. Since 0.3.6 it asks in the background only where a person switched that on,
  and loses nothing without a word on a bad line. What one of its limits leaves out it says in one line, and
  **Code** shows the same.
- Work in a second copy of a repository (`git worktree`, which Claude Code makes by itself) reaches
  the dashboard after the merge, and not before. Its conversation is stored as always.

**Work**
- Boards where cards are the only unit of work, tagged task or bug; lanes To do → Working on it
  → Testing → UAT → Done; history on every card; feedback, rework and accept in UAT.
- Per project: SOP, work prompt, memory, log, roadmap, notes and documents, cheatsheets, assets
  and palette, connections between projects.
- Code facts pushed by the agent: features, stack, directory, dependency graph, git per device,
  Rust workspace, Frappe bench. Pull requests through the forge API.
- Several services in one master folder, or the apps of a Frappe bench: `phd link --all` shows what
  it found, asks once, then links and connects them. **Overview → Connected projects** lists each
  service with its folder, repository, GitHub account, branch and open cards. A Frappe bench in the
  folder of a product is one of these services, and the group remembers which of its apps the others
  build on. What the projects share is one text that a person changes on the page. A service keeps its
  project on every Git branch, also on one that is older than its link.
- A service that is added later is noticed: one line where a person looks anyway, never a question
  about a folder that somebody left out. What was linked by mistake goes out with `phd unlink`, or
  with a question on the page, and stays out. From the terminal only an empty project goes to the Bin.
- A linked Frappe project looks after itself. After an update of `phd`, at the start of a session and
  after an answer, its apps, branches, versions, sites and code index go up when something there
  changed. No timer and no command. What only a person can decide is said in one line.
- What a Frappe app offers: its whitelisted functions with their arguments, and its DocTypes with
  their fields, read from the code by `phd`. **Code → Frappe** shows them. Claude asks with
  `phd_app_api`, also in the project of a mobile app that is connected with it, and hears of a change
  there that breaks something.
- A GitHub account for each project, and for each app of a bench. `phd git account` sets it in one
  folder of a computer, and Claude and the person hear before a push that another one is in use.
- One app of a bench never takes the place of the bench: not its folder, code index or Git state. In
  a project that is one app, the pages show the same rules, notes and prompts that Claude gets.
- Projects that belong to one product show as connected on every page and in Claude's tool, each with
  its own role. A connection of single apps has a role for each end.
- The history of a card, the log, Memory, the Bin and the Drive name the person who made a change:
  **You**, a colleague's name, or Claude (ADR-025). A person changes their own name, an owner every
  name, and nobody can be called Claude or You.
- The editor keeps what Claude wrote: lists, tables, check boxes and code. A click on a picture in a
  doc, note or card opens it large.
- Rust as a project type: Rust steps in the default SOP, Cargo workspace facet.

**Skills library**
- Claude skills of any size kept in the storage bucket, each file stored once by its SHA-256.
  Claude reads a skill over the connector only when a task needs it, a part at a time
  (`phd_list_skills`, `phd_get_skill`, `phd_read_skill_file`, `phd_search_skill`); what it sends
  back (`phd_publish_skill`) waits for the owner.
- Only the owner publishes. What Claude, a device or a team member sends is an **update request**:
  held to the standard checks when it arrives (tools, hooks, commands on load, secrets, scripts,
  index, links to missing files, a note), listed under **Update requests** with who sent it, what
  they say changed and how it stands, and decided there or on its own page. Claude is given the
  same checks before it sends.
- A waiting version is shown against the published one: every added,
  changed and removed file, the changed lines, and any character a screen does not draw written
  out, so a reviewer reads what Claude would.
- `/skills`: the list, search and tags, **Add skill** from a `.zip` or a dropped folder of any
  size (only the files the library lacks travel, a large one in parts), the one-click **Update
  all**, deleted skills to restore. `/skills/<name>`: the rendered `SKILL.md`, the files as a
  tree, versions with Publish / Reject / go back, devices, settings.
- On a computer: `phd skills list / install / update / remove / status / sync / auto / push / fetch`
  (`../the-phd-engineer`). An update downloads only what changed and never replaces a file you
  edited. Installed skills update by themselves when a Claude Code session starts; a skill
  marked "install on every linked device" arrives the same way.
- `phd skills sync <name>` makes one skill the same on a computer and in the library: it downloads
  the newer version, or sends the folder as a version that waits for the owner, and stops when both
  sides changed. Since agent 0.3.6 one rule holds in both directions: only files a person agreed to
  are sent, and no file leaves or comes back without a word. `phd skills push` has `--keep` and
  `--delete` for the same questions.
- The daily clean-up closes uploads nobody finished, removes a deleted skill's records after
  thirty days, then removes the files no version uses. It removes nothing when it cannot read
  every record first.
- The deploy script sets the bucket up for big files (signed upload addresses, browser uploads
  straight to the bucket, unfinished parts cleared after a day). Each is a warning when a
  project refuses it, and files then pass through the app.
- Every skill the agent package ships fits Claude's limits (a description of at most 1,024
  characters, no angle brackets); the agent's skill sync fits each one as it mirrors it.

**Search**
- One search over the whole workspace: projects, boards, cards, notes, documents, memory,
  roadmap items, SOP steps, cheat sheets, abbreviations, Drive file names, sessions, devices and
  published skills (`GET /api/search`, design in `docs/designs/search.md`). Every word must be
  found; a title outranks a body; an exact ref wins; ties go to the newest. The Bin is never
  searched, and neither are transcripts, file contents or the log.
- The command palette: Ctrl K (Cmd K on a Mac) on any page, or the Search button in the sidebar
  and the phone's top bar. Hits grouped by kind with the match marked, every page of the app
  under "Go to", what you opened lately, all by keyboard.
- `phd_search` for Claude: the same answer as text, each hit with its ref or id, a link, and the
  tool that reads it.
- An answer that is not whole says so: which kinds could not be read, and which were only
  searched in part.

**Files**
- One Files list over pasted images, images pasted into Claude Code, assets and Drive files —
  per project, with where each is used, single and bulk delete. The names are there at once, the
  places of use follow.
- An upload under a taken name asks: Replace, Keep both or Cancel. A replaced file goes to the Bin.
- Unused pasted files expire after a retention period; the Bin restores almost anything else.
- The clean-up runs once a night. A visit to Files starts it only when the night was missed, and never on the
  day of a new version or of a loaded backup.

**Backup**
- Settings → Backup: the owner downloads the whole workspace as one file, checked entry by entry,
  and the credentials in a second file locked with a passphrase. `npm run backup:check` says whether
  a file is complete. The format is in ADR-021.
- The setup of the Mac mini loads such a backup into a new dashboard, or in the place of the one
  that is there. It replaces and never merges, and keeps what was there (ADR-022).
- On the Mac mini `sudo /opt/phd/bin/phdctl restore` lists the nightly copies and loads one. It is built beside
  the data and changed over in one step, and what was there can be brought back.

**Interface**
- What a person types stays in their browser until the server has it, for up to 30 days. A text
  somebody else saved meanwhile is shown beside it, and the person chooses.
- What is sent is stored whole, or refused with a sentence that says what is wrong. Nothing is cut,
  replaced or left out without a word, a misspelt name in a request included, and the form stays open
  with the words in it.
- A page says when it could not load, keeps what it had, and reads again by itself when the
  connection is back. Back and Forward leave working tabs.
- The keyboard keeps its place: after a save, after **Cancel**, and when a question appears or goes.
- One design system (`docs/ui-spec.md`, `src/components/ui/`); desktop sidebar, tablet rail,
  phone drawer; installable to a phone's home screen; light and dark.
- The Guide inside the app, written for somebody who is no developer. Every section shows its
  screens with numbered marks beside the buttons, light and dark. `npm run pictures` takes them all
  again with made-up names, and a test fails when a section or a user page has none.

## Removed

| What | Why |
|------|-----|
| Mind-map canvas, project Structure tab | a drawing tool, not tracking (ADR-006) |
| Tasks & Issues section and its tools | cards carry a task/bug tag instead (ADR-011) |
| SQLite and every SQL backend, the storage wizard, relocate-to-SSD, backup/restore of a data folder | hosted on Firestore; backups are Google Cloud's (ADR-007), and the owner's own copy is a download (ADR-021). SQLite and then PostgreSQL (19 Dec 2026) came back later as self-hosted drivers behind the same store seams (ADR-018, ADR-019) |
| Server-side git commands, file reading, dev-server and port tools, bench commands | the server never reads or runs anything on a machine (ADR-008) |
| The `.claude` folder browser | replaced by synced Sessions and the per-device files report |
| Double-click `.command` launchers, `phd.config.json` | configuration is environment variables only |
| The per-project `tpe-api-key.json` file | devices sign in with `phd login`; no key is written into a repository |

## Not verified

- The deploy script from start to end on a new Google Cloud project. It was run against a stand-in
  `gcloud`, and every command and flag was checked against the installed SDK. The app itself runs on
  Cloud Run with a real Firestore and a real bucket; its releases go out with `gcloud run deploy`.
- The Cloud Shell and Cloud Run buttons, and the Cloud Shell tutorial.
- Google and GitHub sign-in (no provider was configured in testing; the callback was driven with
  Google's two answers made up in the test).
- Firebase Authentication against a real Firebase project: the app's side ran against a stand-in
  Identity Toolkit in the shapes of its REST reference (`test/firebaseAuth.test.ts`), the deploy's
  read against a stand-in admin API (`test/secDeployFirebase.test.ts`). Not seen: Google's page
  through Firebase's client, the reset email, Firebase's answer to a restricted key.
- `claude --resume` after `phd pull`. In a test two made-up computers pass a session to and fro
  (`the-phd-engineer/test/two-computers.test.mjs`); no real session was continued from a pulled file.
- Windows, for the agent.
- The skills library against real Cloud Storage: uploads by signed address, the bucket settings the
  deploy script makes, and the clean-up's removals. Their adapter tests need the emulators and were
  skipped where this was built; the same rules were tested on the filesystem and in-memory stores,
  and the script against a stand-in `gcloud`. Publishing, reading and `phd skills sync` are in use
  with a real bucket and a real Firestore.
- How a Claude app shows tool titles and hints, resources, prompts, or the server's icon. Claude Code
  uses the tools and gets the server's instructions; the rest was tested by the endpoint's own
  harness and over HTTP.
- A DNS-rebinding attack from a real browser on a dashboard run without sign-in. The requests
  such a page sends were replayed over HTTP and refused.
- Search against real Firestore: how long the first search after a start takes, and its ordered
  reads. The tests use the in-memory store, which is held to the same behaviour.
- A real Mac mini deployment. The Mac-only harness now runs on an Apple M1 Max MacBook Pro with
  simulated accounts. Chrome covered phone, tablet and desktop widths. A separate local test ran the production build with PostgreSQL 19 and Caddy. A real install on the Mac mini is still needed to check launchd, the System keychain,
  Tailscale/Caddy/cloudflared, power and firewall settings, external-disk startup, and Homebrew
  PostgreSQL (`deploy/macmini/README.md`, "Checked on a Mac").
- Loading a backup on a real Mac mini, or into a real bucket. The restore ran with SQLite, with a
  real PostgreSQL 19 and with stand-ins for S3 and Google Cloud Storage; the setup around it ran in
  the Mac harness only.
- A real screen reader, on any screen. In Chrome the names, roles and spoken regions of the search
  window were read from the page: its field is a named combo box with a list, and the number of
  results is announced (27 Dec 2026).
- Safari, Firefox and a real phone. The screens were looked at in Chrome only, also at phone width.

## In progress (designed and checked, not built yet)

Each of these has a written, reviewed design. Each will be built and tested before it is listed
under **Built**.

- Cloud docs: documentation kept in the dashboard instead of the repository, with a `.claude`
  folder (`memory/`, `skills/`, `CLAUDE.md`) for the project and for every sub-project. The
  path rules are built (`src/lib/docs/`); the store, tools and screens are not.
- Native stack guides for Frappe, Next.js, React Native, Vue, Angular, Svelte, Node, HTML, CSS,
  Tailwind, JavaScript, Electron, Python, Django, FastAPI, PHP, Ruby, Flutter, Swift, Kotlin,
  Java, C#, C++, Go, Rust and the Claude API. The stack registry, detection and
  `phd skills which` are built; 6 guides are written (Tailwind CSS, Next.js, CSS, HTML, Node.js
  back ends, JavaScript), the rest are not.
- A code reference map, so Claude looks a symbol up and reads only the lines it needs.
  The engine (ranking, search, the six tools' answers, the hook texts), its contract and the
  builder that reads a repository into the map (regular expressions, every language) are built
  and tested; the `phd map` command, the hooks, Claude's tools and the screens are not.
- Deploys to AWS, Utho and bare-metal servers, CI/CD pipelines, git authentication, and a daily
  backup to Google Drive.

## Asked for on 19 and 20 Dec 2026, not built yet

Paused by the owner on 19 Dec and resumed on 20 Dec; the order and the plan for each are in
`docs/build/README.md`.

- A best-in-class interface for skill management, project management, the project's feature
  records tree and update requests, with the whole life of a project tracked.

- Team access: per-project view, edit and manage, who may create projects, and tokens that never
  exceed their person's access.
- The MCP server's sign-in gaps (audience, `iss`, step-up, client metadata documents) and protocol
  revision `2026-07-28` with the Skills extension.
- A git strategy for big repositories.
- The agent as a native Claude Code plugin with all its skills.

## Not done

- A project token that can only see one project (tokens are workspace-wide, with a scope).
- Publishing the agent to npm. It installs from the dashboard's **Connect** page.
- Adding a `.zip` over 32 MB in the browser. Drop the unzipped folder, or use `phd skills push`.
- MCP: the stateless revision `2026-07-28`, and the sign-in additions of `2025-11-25`.
