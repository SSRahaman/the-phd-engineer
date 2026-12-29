# `src/lib/` — the server-side core

Everything a route handler or a server component calls. Data flows one way: server component →
`lib/store`; a change: client → route handler (`app/api/*`) → `lib/*` → `lib/store`.

Modules that open a database, read a secret or touch the network start with
`import "server-only"`; importing one into a client component fails the build. A few modules are
pure data or pure functions and are shared with the browser on purpose — they are marked below.

## Foundations

| Module | Role |
|--------|------|
| `mode.ts` · `runtime.ts` | local or hosted; is sign-in required (`authRequired()`); the public origin |
| `config.ts` | where the data lives — read from the environment and nowhere else; `publicConfig()` is the only shape allowed to reach the browser |
| `api.ts` | route helpers: `json` / `fail` / `readJson` (size-capped, and it takes only the fields that the route names) / `withBody` / `wrongQuery` (the same for the parts of an address), and the access checks `guard()` · `caller(req, scope)` · `person()` · `actorOf()`. `savedSince`: did somebody save another text after an edit began. What a route refuses before it writes: `notText` · `tooLong` · `longCardText` · `tooMany` · `wrongTags` · `notOneOf` · `notWhole` · `notSwitch` · `wrongWas` |
| `auth/` | who is calling — [README](auth/README.md) |
| `store/` | the storage seam — [README](store/README.md) |
| `host/` | the machine this dashboard runs on, when it is hosted on the owner's own: load, memory, disk, busiest programs, listening ports, running Claude Code programs. No package; a program's arguments are never shown — [README](host/README.md) |
| `live.ts` · `liveConnection.ts`, `useLive.ts` (client) | the change feed: "something changed, re-read it", across instances. Open pages follow it only with `PHD_LIVE_UPDATES=1`. Otherwise they are told once, when the reader comes back |
| `pageRefresh.ts` · `useRefresh.ts` (client) | reading a server-drawn page again: after a change, after Back, and what is owed when it could not be done. `useAskAgain` is "Try again" for what such a page could not read, `useAskFirst` the same for a button that loads another page. The one way: nobody calls `router.refresh()` |
| `secret.ts` | AES-256-GCM for secrets that must be recovered (stored git credentials); the key is `PHD_SECRET` |
| `ui/rules.ts` (pure) | the UI spec's five mechanical rules as a check (inline style, native select, native dialog, hex colour, key glyph) and its two lists of exceptions; `test/uiRules.test.ts` runs it over every screen |
| `sanitize.ts` | allowlist HTML sanitizer for rich text; SVG scrubber for uploads. `isHtml` says whether a text is HTML or Markdown. `cleanText` is a text as it is stored (Markdown as typed, and nothing for what is no text), `textWords` its words for Claude (HTML as the page shows it: `&lt;` is read) |
| `longText.ts` (pure) | tags, `<name>…</name>` blocks and end slashes read in time with the length of a text. A pattern that reads a person's or a file's text gets a line in `test/longText.test.ts`, which holds its processor time |
| `cloudStatus.ts` | "is this deployment wired up?" — answered by doing each thing; can repair. A warning means that a person has something to do, and says what, for the kind of server this is ([Cloud check](../../../phd%20documentation/dev%20documentation/Cloud%20check.md)). `signingCheck`: can the app sign an upload address for a big skill file — a warning at most, never a failure |

## Claude and devices

| Module | Role |
|--------|------|
| `agentBriefing.ts` | the standing brief (session start, resume, after compaction), the per-prompt digest, `.phd/SOP.md`, feedback-seen state |
| `standingRules.ts` (shared) | the rules every project carries without an SOP step: documentation, how a new computer gets the skill, and where memory lives on a Frappe bench. The brief, the digest, `.phd/SOP.md`, the standing prompt and the project context all read them here |
| `briefing.ts` | the briefing attached to a card when Claude picks it up |
| `asked.ts` (pure, shared) | what a person asked, out of a prompt they sent, for the log and the title of a conversation; and part 2 of a whole prompt, which everything that composes one takes from here. `phd` has the same rule in `lib/asked.mjs` |
| `appInfo.ts` | what the app is, in one sentence: the browser tab, the home-screen manifest and the MCP server's card all read it from here |
| `mcp/rpc.ts` | the MCP protocol, pure: the revisions spoken, the version header, what an older client is sent (the tool table is `app/api/mcp/tools.ts`) |
| `mcp/once.ts` | a call of Claude's that adds something counts once for ten minutes, on every server (`mcpCalls` in the DocStore) |
| `mcp/uris.ts` | the `phd://` addresses of what a person can attach, built and taken apart in one place |
| `mcp/summary.ts` | the tools counted for a person (reads, adds, can replace or remove, reaches the git host), from the same hints `tools/list` sends; the Connect screen shows it |
| `devices.ts` · `deviceData.ts` | registered computers; what each pushed: git state, framework facets (Rust, Frappe) |
| `benchReports.ts` | what a computer sends from the folder of one app, or from a clone of it, never takes the place of the whole bench: its folder in Devices, its Git report, its index |
| `claude/` | session sync (`sync.ts`), transcript parsing (`transcript.ts`), the session list (`sessions.ts`) |
| `projectIndex.ts` | accepting a code index pushed by the agent |
| `appScope.ts` | where the texts for one place lie: under one app, or under the project. A project that is one Frappe app and no bench has both names, and both are read as one. `wrongApp` refuses the name of an app that the project does not have on any computer |
| `projectTexts.ts` | the texts and addresses of a project, and what is wrong with them: shared by the route that makes one and the route that changes one |
| `projectSop.ts` | the SOP steps in force in one place: the bench's, then what one app adds. Everything that instructs Claude reads them here; `.phd/SOP.md` holds the bench's part only |
| `projectContext.ts` · `contextForModel.ts` | everything about a project in one answer, for the API and a computer's copy · the part of it Claude gets from `phd_project_context`, sized for one answer. When the saved prompt cannot be read, Claude is told to ask for it, and a computer keeps the copy it has |
| `projectMemory.ts` | the memory notes in force in one place: one app's, then the bench's. Everything that tells Claude about memory reads them here |
| `promptTemplate.ts` · `sopSeed.ts` · `frameworks.ts` | the work prompt draft; the default SOP per framework; the framework list |
| `guide.ts` (shared) | the in-app Guide, also served by `phd_guide` |

## The domain

| Module | Role |
|--------|------|
| `search/` | one search across the workspace, the pure half: folding and plain text, the query, the ranking, the excerpt (its own README; design `docs/designs/search.md`). Nothing reads the store yet |
| `changedFields.ts` (pure) | what a person changed in a form: the only fields its save sends |
| `drafts.ts` · `promptDraft.ts` (browser) | words a person typed that the server does not have yet · the request of the Prompt tab, which saves itself. [Drafts](../../docs/drafts.md) |
| `boardLanes.ts` (pure) · `boardWork.ts` | lane rules; the one definition of "what is on this board". `currentWork` leaves out finished cards, `projectWork` reads everything. With an app, `noApp` has the open cards that name none, and `noAppLine` says them to Claude |
| `storeFile.ts` · `fileName.ts` | how a file of the Drive or of a project gets its bytes and its name: each version under a storage name of its own, the next free name (ADR-023), and how a typed word is compared with a name |
| `files.ts` · `attachments.ts` · `assetKey.ts` | the Files list, where each upload is used, deleting, retention and the nightly clean-up. Its rules: `Files.md` in `phd documentation/dev documentation` |
| `fileList.ts` (shared) | a file as the list shows it, when it counts as unused, and the filters. The server's whole answer and the page are built from the same functions |
| `whoDidIt.ts` | who did something, for whoever reads it: You, Claude, or the name of a colleague. Everything with an author answers through it. Its rules: `Who did it.md` in `phd documentation/dev documentation` |
| `bin.ts` | deleting for good, by hand and at night. Lists every table, collection and folder with what happens to it when a project goes: a new one gets its line here |
| `connections.ts` · `frappeApps.ts` · `projectPaths.ts` | links between projects; Frappe app facts; which folder a project's code is in |
| `appApi.ts` · `appApiText.ts` (shared) | what the Frappe apps of a project offer, functions and DocTypes: cleaned, kept for each branch, compared with the last list, and told to the connected projects · the words for it, for the page and for Claude. Its rules: `What a Frappe app offers.md` in `phd documentation/dev documentation` |
| `forge.ts` · `forgeAuth.ts` · `repoUrl.ts` | GitHub / GitLab REST for pull requests; resolving the stored credential; remote URL → browsable URL (credentials stripped) |
| `jsonObject.ts` | a value kept as one JSON object of the store: `readJsonObject`, and `changeJsonObject` for one with more than one writer. What cannot be read is an error, never "nothing stored" |
| `projectContents.ts` | how much is in a project that a person or Claude put there, its conversations, and the computers that have it linked: numbers only. The page asks before it disconnects or deletes a project, `phd unlink` before it offers the Bin. A new kind of content is counted here too |
| `appAccounts.ts` · `services.ts` | an account for each app of a bench, saved together with its repository; the table of services (projects of a group, apps of a bench) and what `phd` and the brief are told of accounts. `forgeRepo` in `forgeAuth.ts` is the one function that says which pair a call uses |
| `resources.ts` · `stackSkills.ts` · `cheatsheets.ts` | the resource catalogue and its digest; stack → companion skills; bundled cheatsheets |
| `noteDoc.ts` · `noteFields.ts` · `markdown.ts` · `mdInline.ts` · `mdToHtml.ts` · `docx.ts` | document notes and their index; what a caller sends of a note, made safe to store; Markdown rendering, and the same text for the rich-text editor (`editorHtml`) (`mdInline.ts` is the bold, italics and links that both converters share); Word export |
| `docs/` | cloud docs and each scope's `.claude` folder; `docs/contract.ts` (shared with the browser and copied by the agent) is the frozen contract — [README](docs/README.md) |
| `featuresView.ts` · `fmt.ts` (shared) | a feature's documentation (purpose, use cases) joined to the index; dates and byte sizes |
| `icons/` | the icon catalogue — [README](icons/README.md) |
| `backup/` | the whole dashboard as one checked file, the credentials as a second one behind a passphrase, and the check of both — [README](backup/README.md) |

## Rules

- **RESTRICTION: secrets never leave their point of use.** `PHD_SECRET`, OAuth client secrets and
  `PHD_CRON_SECRET` are read from `process.env` where they are needed — never copied into config,
  never logged, never returned by a route.
- **RESTRICTION: nothing here reads a user's disk or runs a command.** What only a computer knows
  arrives through `devices.ts` / `deviceData.ts` / `claude/sync.ts` (ADR-008).
- **RULE: a route never re-derives a rule that lives here.** "What is on this board", "is this file
  used", "may this caller write" each have one function; the MCP tools call the same routes.
- **RULE: every external text is data.** Transcripts, pushed indexes and remote URLs are stored
  and shown, never interpreted or executed; HTML goes through `sanitize.ts` on the way in, and Markdown
  is escaped when it is shown (`renderRich`).
