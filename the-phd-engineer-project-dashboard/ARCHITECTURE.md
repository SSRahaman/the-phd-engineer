# Architecture — the-phd-engineer-project-dashboard

The single source of truth for a programmer working with Claude Code: each project's index,
board, SOP, memory, log, files and Claude sessions — hosted, and the same on every device. Paired
with `phd`, the device agent in `../the-phd-engineer`.

## Shape

```
 browser (desktop · tablet · phone) ─┐
 Claude / any MCP client ── /api/mcp ─┤        ┌─ lib/store  DataStore (RowStore) ─▶ Firestore
 phd agent on each computer ─ REST ───┼─▶ proxy ─▶ route handlers ─┼─ lib/store  DocStore ───────────▶ Firestore
   hooks · index · git · sessions     │  (who is this?)            └─ lib/store  ObjectStore ────────▶ Cloud Storage
 Cloud Scheduler ── /api/cron/* ──────┘
                                         one container on Cloud Run · nothing kept on the instance
```

- **One-way data flow.** Server Component → `lib/store` → backend. Mutations: client → route
  handler (`app/api/*`) → `lib/store`. `lib/*` is server-only.
- **Every caller comes through the same routes.** The browser, the agent and the MCP endpoint
  (which calls the route handlers in-process) hit one set of handlers with one set of rules.
- **The server never reads a user's machine.** What only a computer knows — its code, its git
  state, its Claude Code sessions — is pushed by the agent on that computer.
- **Stateless instances.** All state is in Firestore and the bucket; change events between
  instances go through the database, so any instance can serve any request. Open pages follow them
  only with `PHD_LIVE_UPDATES=1` (off by default: an open connection is a billed instance).

## Decisions (ADRs)

**ADR-001 — the storage seam is domain-shaped, not raw SQL.**
Context: must support MongoDB alongside SQL engines. Decision: `DataStore` exposes
domain methods (`listProjects`, `createCard`, …), each adapter implements them
natively. Consequence: adding a backend is one adapter file; no caller changes. A
raw-SQL interface was rejected — MongoDB could never satisfy it.

**ADR-002 — SQLite (`node:sqlite`) is the portable default.** *(Superseded by ADR-007.)*
Context: npm-installable, layman-runnable, SSD-relocatable, easy backup. Decision:
default DB = Node's built-in SQLite (no native build, unlike better-sqlite3); the db
is one file under `dataDir`; backup = copy the file. Consequence: zero external
services to run locally; server/cloud backends are opt-in via config/wizard.

**ADR-003 — skill ↔ dashboard over REST + MCP; API-key auth; same-origin UI trust.** *(Revised by ADR-009 and ADR-010.)*
Context: the skill must reach a local OR hosted dashboard. Decision: the dashboard
exposes REST; the skill ships an MCP server that calls it with a Bearer API key
(hash-stored, shown once). The dashboard's own browser UI is trusted via
same-origin. Consequence: the LOCAL-first posture is simple and safe on one
machine; **hosted/multi-user must add real sessions** (ADR revisit in Pass 8).

**ADR-004 — the kanban is AI-only / read-only to humans.** *(Superseded by ADR-011.)*
Context: product owner directive — the board auto-populates. Decision: `BoardView`
renders only; all writes come from Claude via the API/MCP. Humans "raise" tasks &
issues via a (planned) rich-text form; the AI organises the board. Consequence: no
drag/edit UI on the board; `@dnd-kit` is currently unused.

**ADR-005 — a mind-map is one validated JSON scene.** *(Superseded by ADR-006 — the
mind-map is gone, and its scene validator with it. Kept as the record of why it existed.)*
Context: the AI drew freely, but a scene reached an SVG renderer + storage.
Decision: every scene was whitelist-copied on write (known kinds, finite numbers,
safe colours, arrows that resolve), so the AI could not smuggle markup into SVG.

**ADR-006 — Mind-map and Structure tab removed.**
Context: the dashboard had grown a drawing surface — a canvas for mind-maps and
architecture diagrams (`/flow`, a per-project Mind-maps tab, `/api/flows`, a
dependency map redrawn after every index) and a "creative" Structure tab of
AI-authored folder zones. Decision: both are removed for good. This is a product
decision: the dashboard is the tracking source of truth for a project — its index,
its work, its memory and docs — not a drawing tool. Gone with them: the pages and
tabs, `/api/flows` and `/api/projects/{id}/structure`, the store's flow and structure
methods, `Project.structure` / `depFlowId`, and six MCP tools (`phd_list_flows`,
`phd_get_flow`, `phd_create_flow`, `phd_update_flow`, `phd_flow_icons`,
`phd_set_structure`). Kept: the Dir bubble, the Features tab, `Project.depGraph`
(the indexer still computes it), and the icon catalogue that notes, docs and the
cloud-resource notes embed — it now lives in `src/lib/icons/`, its primitive route
at `/api/icon-catalog/primitive/{code}`. Consequence: **nothing is dropped.** A
database from before the removal keeps its `flows` table and the two `projects`
columns, unread; a new one is never given them. The bin and a backend migration
both replay raw rows captured under the old shape, so they skip the retired table
and any column the live table lacks (`src/lib/store/rawRows.ts`) — and a binned
mind-map, which has nowhere to return to, refuses to restore and says why. The old
icon address `/api/flow/icon/{code}` redirects, because saved notes still carry it.

**ADR-007 — Hosted on Cloud Run; Firestore and Cloud Storage; no SQL.** *(Amended by ADR-018 for self-hosting; unchanged on Google Cloud.)*
Context: the dashboard only ran on one machine; the owner wants it online and chose Firebase
(owner directive: no SQL). Decision: one container on Cloud Run; rows in Firestore, file bytes in
a bucket. `DataStore` is still the domain-shaped seam of ADR-001, implemented once (`RowStore`)
over a small `RowDriver` — `FirestoreRows` in production, `MemoryRows` for tests and a
nothing-is-saved trial. Configuration is environment variables only (`lib/config.ts`): a
read-only image has nowhere to keep a config file. Consequence: SQLite and every SQL artifact are
gone; an old local workspace is brought across once with `npm run import-sqlite`. Queries that
need a composite index are declared in code (ADR-014) and fall back to in-memory filtering — and
say so — when one is missing, so a half-provisioned project degrades instead of failing.

**ADR-008 — The server never reads a user's machine; a device agent pushes.**
Context: locally the server walked the project folder, ran git and read `~/.claude`. Hosted, it
cannot — and must not hold that kind of reach. Decision: `phd` (in `../the-phd-engineer`) runs on
each computer and pushes the code index, per-framework facets (Rust, Frappe), git state and
Claude Code sessions. The server stores what it is sent, per device. Consequence: no route
executes a command or reads a path; pull requests are the one network action the server takes
itself, through the forge API with a stored, encrypted credential.

**ADR-009 — Sign-in is required when hosted; one principal for every kind of caller.**
Context: ADR-003 trusted the same-origin browser, which is only sound on localhost. Decision:
`src/proxy.ts` authenticates every request — a browser session cookie, or a bearer token (API
token, device token, OAuth access token) — and hands the route a signed principal with scopes
`read ⊂ write ⊂ admin`. The dashboard is its own OAuth 2.1 authorization server (dynamic client
registration, PKCE, device flow) so MCP clients and `phd login` sign in through the browser and
no secret is typed into a terminal. Tokens are stored as hashes and listed, with their last use,
under Access. Consequence: local mode stays open for a quick trial; `PHD_MODE=hosted` (or
`PHD_AUTH=required`) closes everything, and nothing that manages access is reachable by a tool.

**ADR-010 — The MCP server is the dashboard itself.**
Context: the tools lived in a stdio server on each machine, a second implementation of the API's
rules that had to be installed and kept in step. Decision: `POST /api/mcp` is a stateless
Streamable-HTTP MCP endpoint; each tool builds a request and calls the existing route HANDLER
in-process, carrying the caller's identity. Consequence: one set of validation and permission
rules; a read-only token sees only read tools; any MCP client can connect with a URL. The agent's
stdio server is now a thin proxy to this endpoint plus three tools that need the local disk.

**ADR-011 — Cards are the only unit of work; "task" and "bug" are a tag.**
Context: tasks and issues lived in their own tab beside the board, so the same work was tracked
twice (supersedes ADR-004: people and Claude both edit the board). Decision: a card carries
`kind: task | bug`; the separate Tasks & Issues section, its routes and tools are removed. Old
items are turned into cards once (an issue becomes a bug; a closed one lands in the last lane).
Consequence: one board to read, one history per piece of work; only a person accepts a card
into Done.

**ADR-012 — The SOP is pushed into Claude's context, not left to be fetched.**
Context: a long session forgets an instruction it read once, and a compaction summarises it
away. Decision: `/api/agent/briefing` returns a bounded brief; the agent's hooks inject it at
session start, on resume and after every compaction, and a short digest with every prompt; the
SOP is also written to `.phd/SOP.md`, which `CLAUDE.md` imports. Feedback a person leaves on a
card is delivered once per session. Consequence: the rules are in context by four independent
routes; a hook is bounded in time and silent on failure, so it can never block a prompt.

**ADR-013 — A Claude session is synced as an append-only byte stream.**
Context: the same session must be readable on every device, and uploads are retried, raced and
interrupted. Decision: the agent sends whole lines from a byte offset; the server accepts a
piece only if it starts exactly where the stored copy ends, and answers a mismatch with where to
continue. Raw bytes go to the bucket, parsed turns to Firestore. Consequence: uploading twice or
from two processes cannot duplicate or corrupt a transcript; `phd pull` on another computer
writes the same bytes back and continues from the same offset.

**ADR-014 — Infrastructure is declared in code and applied by one idempotent script.**
Context: "it works on my project" depends on indexes, expiry rules, bucket folders, secrets and
a scheduler nobody remembers creating. Decision: composite indexes, TTL fields and index
exemptions are declared once (`lib/store/firestore/indexes.ts`) and generated into
`deploy/firestore.indexes.json`; `deploy/deploy.sh` creates or updates everything and never
rotates an existing secret; the running app can check and repair itself (`lib/cloudStatus.ts`,
Settings → Cloud). Consequence: a deploy is one command, and running it again is the update.

**ADR-015 — One Files list over everything uploaded; unused pastes expire.**
Context: images pasted into editors and into Claude Code accumulated where nobody could see
them. Decision: every upload is recorded with its project and source, and `/files` lists
attachments, assets and Drive files together with where each is used. An attachment still shown
somewhere is not deleted unless the person insists; unreferenced ones are removed by the nightly
job after the retention period set in Settings.

**ADR-016 — Skills live in the bucket, by content; only a person publishes.**
Context: a skill had to sit on every computer or be uploaded to claude.ai by hand; a skill with
a large reference set fits neither a repository nor Claude's context; and a skill is
instructions Claude follows everywhere, while Claude itself and every device hold a write token.
Decision: (1) each file of a skill is stored once under `skills/blobs/`, named by its SHA-256,
and a version is a small manifest of paths and hashes — the same file is shared by every version
and every skill, and an upload sends only what the bucket lacks; (2) a file over 8 MB goes from
the browser or `phd skills push` straight to the bucket, to an address the app signs for that
one file and exact size, so Cloud Run's 32 MB request limit does not cap a skill (2 GB a skill
by default); (3) Claude reads over MCP — the list, one skill's `SKILL.md` and file list, a part
of one file, a search — so nothing is loaded that was not asked for; (4) a skill has two
pointers, `pending` and `published`: a token may propose a version, only a person signed in at
the dashboard moves `published`, and every publish, reject, delete and restore is audited.
"Update all" is that click for everything waiting; a version with a blocking review flag
(pre-approved tools, hooks, a command that runs on load, something that looks like a
credential) is left out of it and published singly, after a look. Consequence: one prompt
injection in one session cannot become a standing instruction on every machine; a computer
brings its installed skills to the published version at session start and never past it; and
signing is optional — when the app cannot sign, files pass through it in 8 MB parts and
Settings → Cloud says so. Rejected: skills in a git repository (no large files, no review per
version) and letting a token publish (the risk above). Design: `docs/designs/skills-library.md`.
Addendum (19 Dec 2026): the owner calls this library the **App global skills**. The name is shown
on the screens and in what Claude is told; the bucket prefixes, collections, routes and tool names
keep their `skills` names, so no stored skill or installed device is orphaned. A skill is best laid
out as `SKILL.md` + `index.md` + `topics/` + `learn/` (a large one without an index is flagged
`noindex`, never refused); Claude proposes a missing skill after offering it, and still only a
person publishes. Design §12.
Addendum (20 Dec 2026): **"a person" becomes "the owner".** The workspace has one owner and a
team they invite (the owner's words: "admin will approve the skill update request then it will
merge … else if any intern use my application he can mistakely update that with wrong skills").
A team member is a person with write permission, so under the rule above a member's upload was
published as it arrived. Now only the owner's own upload is (`publishesAtOnce`), and only the
owner publishes, rejects, deletes, restores and changes a skill's settings (`ownerCaller`: a token
gets 403 `person_required` as before, a member 403 `owner_required`). Everything else is an
**update request**: it is saved, shown to its sender as waiting, and used by nobody. Each request
is held to the **standard checks** when it arrives (`standardChecks`: SKILL.md, tools, hooks,
commands on load, secrets, scripts, index, links to files that are missing, a note) and the owner
is shown every line, passed or to look at. Claude is given the same list before it sends
(`SKILL_PROTOCOL`), so a request arrives already checked. A token the owner made is not the owner.

**ADR-017 — Without sign-in, the dashboard answers only to names that are private.**
Context: ADR-003 trusts the same-origin browser when no sign-in is asked for, and ADR-009 says
that is sound only on localhost. It was not enforced. A website the owner merely visits can be
served from its own name and then re-point that name at 127.0.0.1 (DNS rebinding); the browser
still calls its requests same-origin, and the open dashboard treated them as the owner's — every
project readable and every MCP write tool callable. The MCP transport names the same attack and
requires a 403 for an invalid `Origin` (revision 2025-11-25). Decision: in the sign-in-free
posture `src/proxy.ts` answers a request only when `Host` (and `X-Forwarded-Host` and `Origin`,
when present) is a name nobody on the public internet can own: an IP address, a one-word name,
or a name under `.localhost`, `.local`, `.test`, `.internal`, `.home.arpa`. The owner can list
more (`PHD_ALLOWED_HOSTS`, or the host of `PHD_PUBLIC_URL`). An API call carrying a valid token
is answered by any name, and the proxy checks that token itself. Rejected: checking `Origin`
only (a same-origin GET carries none); trusting `X-Forwarded-Host` (page script can set it);
letting any request with an `Authorization` header through to the route (most GET routes do not
check one in this posture — found on a real run, not by review). Consequence: localhost, an IP
address and LAN names work exactly as before; a tunnel or a public name in front of a
sign-in-free dashboard now gets a 403 that says what to set — and for that case the right
setting is `PHD_AUTH=required`.

**ADR-018 — A local SQL database for a dashboard on a machine of the owner's own.**
Context: ADR-007 put everything on Google Cloud and removed SQL. The owner then asked
(16 Dec 2026) for the dashboard to run on their own Mac mini, watched from a phone, with the
cloud bill kept small. Firestore from a Mac mini would still need a Google project, a
service-account key on that disk and a network round trip for every read. Decision: one more
backend below the same two seams, `PHD_DB_BACKEND=sqlite`: `SqliteRows` (a `RowDriver`) and
`SqliteDocStore` (a `DocStore`) on ONE file, through Node's own `node:sqlite` — no package is
added. Both are built on one shared handle (`sharedSqlite`). Firestore stays the default, and
nothing changes on Google Cloud. A hosted dashboard may use the file only when its owner states
that the disk outlives the process (`PHD_DISK_DURABLE=1`) and names the folder
(`PHD_DATA_DIR`); the same statement lets uploaded files live in a folder. The self-check
(`lib/cloudStatus.ts`) reports that as a healthy deployment and no longer names the Google
deploy script outside Cloud Run. Rejected at first: PostgreSQL (a package and a server to run;
designed in `docs/designs/local-data.md`). *(Amended 19 Dec 2026: PostgreSQL is now built, on the
owner's ask — "For macmini use posgressql. Or give user to choose posgressql or sqllite" — and their
yes to the one package it needs, "Add pg". `PHD_DB_BACKEND=postgres` puts `PgRows` and `PgDocStore`
(`store/postgres/`) in one schema, through one pool, on the layout SQLite uses (`sqlShared.ts`).
SQLite stays the default: no server, no password. The address is a secret (`PHD_DATABASE_URL`),
read only where the pool opens; a hosted dashboard on it needs no `PHD_DISK_DURABLE`, because the
server keeps the data. The schema is created and migrated on start, in one transaction under an
advisory lock. The Mac mini kit installs Homebrew's `postgresql@19` with `--db postgres` (a cluster
made earlier keeps its own major, such as 17; amended 20 Dec 2026), on a
socket with peer authentication and no password (ADR-019). Still one process per schema: no
`watch()`, `LISTEN/NOTIFY` not built.)* Also rejected: a second file for documents (two handles in one
process wait on each other's write lock); working out durability from the platform (nothing the
process can measure tells a Cloud Run instance's memory disk from a real one); refusing an
in-memory SQLite file in the config when hosted (the self-check fails it instead, exactly as it
fails the `memory` backend, which is what lets every hosted test also run on SQLite).
Consequence: one Node process per file and no `watch()` — the live feed is the in-process one,
which is right for one process. Keys follow Firestore's rule, so a workspace can move in either
direction. The whole test suite runs on every database (`npm test`, `npm run test:sqlite`, and
`npm run test:postgres` against a throwaway server).
On Node 22 `node:sqlite` prints an "experimental" warning once at start. A copy of the file
alone is not a backup while the app runs (the newest rows are in the `-wal` file beside it).
*(Amended 27 and 29 Dec 2026: the Mac mini kit makes a checked copy each night, `bin/phd-store-backup.sh`, and
`phdctl restore` puts one back;
a backup that does not depend on the database is ADR-021.)*

**ADR-019 — One script owns a Mac mini's setup; the way in is private by default.**
Context: the owner asked (16 Dec 2026) to host the dashboard on their Mac mini, not in the cloud,
and watch it from a phone while travelling. Decision: `deploy/macmini/setup.sh` owns that Mac's
state as `deploy/deploy.sh` owns a Google project's: idempotent, every change through one helper so
a dry run shows the whole plan, an update that backs up, switches and rolls itself back. Hosted mode
with a durable disk (ADR-018): SQLite (or, with `--db postgres`, Homebrew's PostgreSQL 19 on a cluster
of its own; an older cluster keeps its major) and a files folder under `/opt/phd/data`. Node (the kit's
own 26 LTS, never downgraded; amended 20 Dec 2026) listens on
127.0.0.1 only, as a hidden user that cannot write its own code; secrets are generated on the Mac,
kept in the System keychain and handed to the process's environment by a root wrapper. The way in
is **Tailscale Serve** by default (only the owner's devices; nothing public; Tailscale sets
`X-Forwarded-For` to the visitor), with Cloudflare Tunnel or Caddy for a public name; behind those
two the visitor's address comes from the header that proxy overwrites (`PHD_CLIENT_IP_HEADER`),
believed only from a loopback connection, which only the body guard can see. Consequences: one
machine is one failure domain (UPS, nightly copies, Time Machine, a restore drill); FileVault trades
unattended restarts for encryption; the Tailscale app does not run before someone logs in.
Rejected: Docker (a VM layer and a second update path on a Mac); Homebrew's own Node for a daemon
(an admin-writable prefix could change what root starts); Firestore on the Mac (a key the app
cannot read yet). PostgreSQL was refused at first (a package nobody had approved); *(amended
19 Dec 2026, on the owner's yes to `pg`)* it is offered with `--db postgres`: Homebrew's
`postgresql@19` (`@17` until 20 Dec 2026; a cluster keeps the major it was made with), installed by the admin from Homebrew's installer at a pinned commit and SHA-256,
running as `_phd` on a cluster in `/opt/phd/pgdata` (or on the database's disk), a Unix socket in
`/opt/phd/run` only `_phd` may open, peer authentication and no TCP, so no database password exists;
`wal_sync_method = fsync_writethrough`; a nightly `pg_dump -Fc` read back with `pg_restore -l`.
The one exception to the rule above: the server runs Homebrew's binary from the admin-writable
`/opt/homebrew`. It is not copied into `/opt/phd/runtime`, because its libraries load from
`/opt/homebrew` anyway and a copy would break when Homebrew upgrades them; the kit's README says so.

**ADR-020 — A list kept in the server's memory is as true as a query, or it is not kept.**
Context: Firestore bills every row a query returns and needs most of a second for 1,300 of them, and
a board was read in full each time somebody came back to it (24 Dec 2026, #card1363). The owner had
proposed a SQLite copy, synced every five minutes. Decision: the Firestore driver keeps the cards of a
board and the list of a project's pages in memory (`FindOpts.keep`, `store/firestore/kept.ts`). For each
reader it asks for the rows written since the last question and for the number of rows, both at one
moment. No answer is older than its question, on any server, and no timer runs. Consequences: every
write of those two tables carries `_at`, the time Firestore took it in; a row written past the driver is
seen after up to 12 hours (15 minutes until 27 Dec 2026, while a release that writes no `_at` could still
serve); a server that has just started reads each list in full once. Rejected: a
copy synced on a timer (between two rounds it is wrong, and a round that compares everything costs as
much as the list); SQLite on Cloud Run (its disk is memory and goes with the server); an answer that is
simply allowed to be old, as the search has (a card just moved would jump back); the list stored as one
document per board (it survives a restart and saves a few cents a month, but puts card titles in a second
place that every delete and every backup must know).

Three memories, three promises. Do not use one for the other's purpose:

| Memory | Its promise |
|--------|-------------|
| `store/firestore/kept.ts` — cards of a board (whole ones for the project's context), list of pages | as true as a query sent now |
| `lib/files.ts` — where each file is used | up to 30 seconds old, dropped when content changes. It only serves to say that a file is STILL used; whoever wants to know what is unused gets a new look (#card1368) |
| `lib/search/corpus.ts` — the text the search looks through | up to 2 minutes old, dropped when that kind changes |

**ADR-021 — A backup is one file that the owner downloads, and the credentials are a second, locked one.**
Context: the owner asked (19 Dec 2026) for *"option for download back update db and object files"* and
for the credentials and integration settings, so that the cloud data can move to a Mac mini. Google's own
backups stay in the project they protect and load only into Firestore, and a copy of a SQLite file or a
`pg_dump` fits only its own database. Decision: (1) the app writes the backup itself, through the three
storage seams, page by page and while the browser takes it: one `.tar.gz` in the layout `phd-backup/1`
(`lib/backup/format.ts`), the same from every database and every file store. (2) An index near the end
names the size, the SHA-256 and the number of lines of every file, and `meta/complete.json`, which names
the index, comes last. Whatever cannot be read breaks the connection off, so the browser says that the
download failed, and a file without that last entry is not whole. `npm run backup:check` reads a file to
its last byte. (3) `lib/backup/plan.ts` says for each table, collection and folder why it is in or out,
and a test fails for a new one without a line. What is found and stands in no plan is named in the
backup, not copied. (4) No credential is in that file; a mark stands in its place. The credentials file,
`phd-credentials/1`, holds the git tokens opened, the password hashes and the settings that connect the
dashboard to other services, locked with a passphrase (scrypt with 128 MB, AES-256-GCM, the readable first
line sealed too). `PHD_SECRET` is in neither. (5) Only an owner signed in in the browser may, from our own
page; no token may, not even the owner's, because one lies on every connected computer. Consequences:
people keep these files for years, so the layout may grow, a change of what is there gets a new number, and
two files of the first version stay in `test/fixtures/` for every later version to read. The main file can
be read by whoever has it, and the page says so. A backup is not one frozen moment: it says when it
began and ended, and the counters are read last, so that no number is given out twice. Each download
reads every row and every file once, which Google bills. One download is one request, which Cloud Run ends
after an hour; `part` in the format leaves room for a backup in several files. Rejected: the signed manifest,
the catalog and the parts of `docs/designs/drive-backup.md` (they hold a copy together that is made in
slices over hours; one stream has one end); a passphrase on the main file too (it must open with a
double-click, and a forgotten one would lose everything); git tokens sealed as they are stored (they would
need the old `PHD_SECRET` on the new dashboard); sessions, tokens and invitations in the file (a restore
could bring back one that was revoked).

**ADR-022 — A restore replaces everything in one step, and keeps what was there.**
Context: the backup of ADR-021 has to become a dashboard on a Mac mini (#card1353), also on a Mac that has
one already, and a power cut or a full disk in the middle must not cost anybody their data. Decision: (1) one
command, `npm run backup:restore`, writes to whatever store the environment names, through the same drivers
as the app. The Mac's setup and its wizard only call it, with the settings, secrets and user of the server.
Firestore is refused. (2) The whole file is read twice: first to check it, with nothing written, then to
write it. (3) It never merges. Two dashboards number their cards on their own, so together they would have
two cards with one number. What is there is replaced after a typed word. (4) The new data is built beside
the old and changed over in one step: the rename of a SQLite file, or one transaction that renames two
PostgreSQL schemas. The files follow by renames, or by copies in a bucket. The new database says which
restore it came from, so the next run of the command finishes files that a stop left waiting. (5) What was
there is moved to `replaced-<time>` and never deleted. (6) Only what `plan.ts` lets into a backup is taken,
and a file that holds anything else is refused whole. A backup can come from somebody else, and an access
token in it would open the new dashboard. (7) A git token is sealed again with the new `PHD_SECRET`. If no
owner has a way to sign in, the setup code becomes the password of one: `/setup` stays closed in a workspace
that has an owner. Consequences: a restore needs room for both copies, and the old one stays until a person
deletes it. The dashboard stands still meanwhile. A new table, collection or folder that `plan.ts` does not
know stops a restore, which is meant. An older version of the code refuses a newer backup. The release of
the Mac kit carries `src/lib` as sources, because the command runs from them. Rejected: loading through the
browser (an upload of the whole dashboard, into a server that would replace its own database while it runs);
`pg_restore` or a copied SQLite file (each fits one database only); writing into the live tables and undoing
it on a failure (a power cut has no undo).

**ADR-023 — A storage name holds one version of one file.**
Context: a file in the Drive had the storage name `drive/<id>`, and an asset `assets/<project>/<folder>/<name>`. An upload under a
taken name stored its bytes over the older ones, and the Bin, which keeps the bytes of what is deleted, knew nothing of it. Two
uploads in one moment could leave the size of the one beside the bytes of the other, a move had to copy the file, and purging an
entry of the Bin could take the bytes of the file that was there now (#card1566, #card1581, 27 Dec 2026). Decision: the bytes go
under a new random name first (`lib/storeFile.ts`), then one write of rows makes them the file and puts the version before into the
Bin, as a file of its own. A name in the storage is never written twice. Consequences: replacing, moving, deleting and restoring only
change rows, so each of them happens as a whole or not at all; a version that was replaced takes up room until the Bin lets it go; the bytes
of an upload that broke off between the two steps are removed by the same request when it can, and stay as a file that nothing names when the
server stops in that moment; whoever reads a Drive file looks at its row again when the bytes are gone (`readDriveFile`), because an edit
deletes the older ones. Files from before keep their names: nothing was moved over. A revision from before 27 Dec 2026 reads the new names
except in a shared folder, which takes them since `phd-engineer-00057-xeg`. Rejected: the versions that Cloud Storage can keep itself (the
other three file stores have none, and the Bin would not show them); the time in the name (two uploads in one moment); asking only on the
server (a page that sends twenty files would be asked in the middle).

**ADR-024 — One repository is one project. A bench is one project too, with an account for each of its apps.**
Context: one product is often several services side by side in one folder, each with its own repository and often its own GitHub account.
A Frappe bench is such a folder too, because each app in it is a repository. A project had one folder, one repository and one account. So a
person linked every service by hand, and only one app of a bench could have pull requests (#card1609 to #card1612, 27 Dec 2026). Decision:
(1) a service with a repository of its own is a project of its own, with its own board, rules and conversations, because GitHub gives access to
whole repositories. The projects are connected as a group. The folder around them is a project too, and its repository leaves the services out.
(2) A bench is one project with one board: one team works on its apps together, and they share the sites. Its own repository holds the files of
PhD Engineer and nothing else, because `sites/` and `archived/` hold passwords. (3) The repository and the account of an app are saved as a pair
in `projects.app_accounts`. The two fields of the project itself stay the pair of the app that is in their repository, because older releases,
`phd link` and the form on Overview read them. (4) Only an owner in the browser gives an app an account. A key cannot, so neither Claude nor a
computer gives itself another one. (5) On a computer the account is a setting of Git in that one folder. `phd` never holds a key: it asks Git
which login name it would use, and before Claude pushes with another account than the chosen one, a person is asked. Consequences: a folder
belongs to one project on each computer, and one app never takes the place of its bench. When an app gets a project of its own later, the cards
and notes that the bench has for it stay there. A release from before reads only the project's own pair: it shows no pull requests for the other
apps, and going back loses no choice. A service without a repository cannot have an account, so `phd link --all` names it and leaves it out.
Rejected: a project for each app of every bench (several boards for one team and one site; it stays possible by hand for an app with a team
of its own); one project with several repositories (every page, number and tool would have to say which one it means); a table of accounts beside
the projects (two places would say which repository a project has); keys that `phd` keeps or the dashboard sends (one stolen computer would open
every repository).

**ADR-025 — The account of the person stands beside the word "you", and becomes a name when somebody reads it.**
Context: every entry says `you` for a person and `ai` for Claude, and that word decides what counts as a person's own word. With two people
nobody could see which of them had changed a card or deleted a file (#card1676, 28 Dec 2026). Decision: (1) the word stays, and the account goes
into a column of its own. (2) An account id is made of the e-mail address, so it stays on the server; an answer holds `person`, which is left
out for the reader, a name for somebody else and null for somebody unknown. (3) The name is looked up when the entry is read, one read for each
person in a minute. (4) The name of somebody who is removed is written down first. (5) Entries from before belong to the first person up to the
day the second one came, and to nobody after it. Consequences: no migration, and an open tab or an older `phd` sees what it saw before. A new
name shows on old entries too. The name of somebody who left stays as long as the workspace. Rejected: the name in place of `you` (every rule
about a person's word would have to change, and so would the older `phd`); the name stored with each entry (a new name would leave the old ones
behind, and it would lie in every copy on a computer); one more list of people for each page.

**ADR-026 — What somebody sends is stored whole and as it was meant, or it is refused with a sentence.**
Context: about 35 routes cut a text at their limit or put another value in the place of a wrong one, and answered "ok". Claude read "ok" and told
the person that everything was saved. A clean-up with `olderThanDays: "a year"` deleted every unused picture, an access key with the scope
"readonly" could write, and a misspelt name did the wider thing: `projectId` in place of `project` cleaned up in every project (#card1796 and
#card1797, 28 Dec 2026). Decision: (1) a length or a number of entries answers 413, a wrong value 400, both before the first write and with a
sentence that names the field, the limit and what became of it. (2) An unknown name is refused: every route gives `readJson` the names it takes,
an address that says what is deleted asks `wrongQuery`, and the arguments of a tool are held against its schema. (3) What a computer sends by
itself keeps its cut, and `phd` says in the terminal what it left out. (4) The store refuses nothing: the prompt hook and the server write through
it. Consequences: a client that relied on the cut has to send less, so every form keeps its words after a refusal. A tool never loses a name from
its schema, because a session keeps the list it began with, and a route keeps the names that the pages of the release before send. Requests of
`phd` may have a name that the server does not know: its version can be newer or older. Rejected: saving the first part with a warning in the
answer (nobody reads it, and the end is gone); a limit in the store (a hook would lose its entry without anybody there); 422 (`phd` knows 400 and
413); a schema library for every route (the types are there already, and the compiler holds the names to them).
[Long texts and wrong values](../phd%20documentation/dev%20documentation/Long%20texts%20and%20wrong%20values.md) has the rules for a new route.

## Where things live

| Path | Role |
|------|------|
| `src/proxy.ts` · `src/lib/auth/` | who is calling: sessions, tokens, OAuth server, policy — [README](src/lib/auth/README.md) |
| `src/lib/store/` | the storage seam: rows, documents, objects; Firestore, memory, GCS, fs — [README](src/lib/store/README.md) |
| `src/lib/claude/` · `src/lib/devices.ts` | session sync, transcripts, devices |
| `src/lib/agentBriefing.ts` | the standing brief and the per-prompt digest |
| `src/lib/files.ts` · `src/lib/fileList.ts` · `src/lib/attachments.ts` | the Files list, usage, retention |
| `src/lib/services.ts` · `src/lib/appAccounts.ts` · `src/lib/forgeAuth.ts` | the services of a product, the apps of a bench, and which repository and account a call is about |
| `src/lib/appApi.ts` · `src/lib/appApiText.ts` | what a Frappe app offers: its functions and DocTypes, and who hears of a change |
| `src/lib/cloudStatus.ts` | the deployment self-check and repair |
| `src/lib/skills/` | the skills library: the contract, the checks, uploads, reading, publishing, clean-up — [README](src/lib/skills/README.md) |
| `src/lib/backup/` | the whole dashboard as one file, the locked credentials, and the check of both — [README](src/lib/backup/README.md) |
| `src/app/skills/` · `src/components/skills/` | the Skills screens — [README](src/components/skills/README.md) |
| `src/app/api/` | REST API — [README](src/app/api/README.md); `mcp/` is the MCP endpoint |
| `src/app/` · `src/components/` | pages · components — [README](src/components/README.md); the design system is `docs/ui-spec.md` |
| `deploy/` · `Dockerfile` | one-command Google Cloud deploy — [README](deploy/README.md) |
| `docs/cloud-contract.md` | the contract between server, agent and UI |
| `../the-phd-engineer/` | `phd`, the device agent, and the skill |

See `README.md` to run it, `START-HERE.md` for the plain-language version, `ROADMAP.md` for what
is built and what is not.
