# `src/app/api/` — REST API (Route Handlers)

The ONE surface the `the-phd-engineer` skill + its MCP server talk to (local or
hosted). Every mutating route calls `await guard(req)` (auth) and validates its body.

**The contract of the main routes is [`docs/cloud-contract.md`](../../../docs/cloud-contract.md)** — keep it in
lock-step with them whenever one changes. The others are described where they are: each `route.ts` begins with
what it takes and what it answers.

A change of one thing by its id answers 404 when that thing is gone, also when somebody deletes it while the change is
on its way. `test/lateEdits.test.ts` holds the routes to it.

**Deleted twice is deleted.** What goes to the Bin answers "ok" the second time too: two tabs do that, and a press that is sent
again after its answer was lost. What never was there is a 404: "There is no such card. Nothing was deleted." So a ref in the
place of an id (`card1`) is said back, and the thing that is still there is not taken for gone (#card1797). A page of the
documentation, a group, a product, a link for guests, a computer, an invitation, a Git account, an abbreviation, a cheatsheet,
an icon and an entry of the Bin answer 404 the second time as well. Their pages take that as done.

An address can name anything. Under an id that cannot exist (`__x__`, `a/b`) nothing is found: never an error of the server. Next has decoded a parameter before a route gets it. Do not decode it again, a `%` in it fails
then. `test/strangeIds.test.ts` asks every address that has a parameter (#card1720).

What is saved under a name (an icon, a cheatsheet, an abbreviation) is found by that name. Gone before, it is stored as
new. Deleted in that very moment, the answer is 404 with a sentence that says to try again (`unlessDeleted` in
`src/lib/api.ts`).

**RULE: a file never takes the bytes of another one.** An upload under a taken name puts the older version into the Bin
(`replaced` in the answer), or keeps both with `taken=both`. The bytes go through `storeFile` and the row through
`upsertAsset` or `upsertDriveFile` (`Files.md` in `phd documentation/dev documentation`, #card1581).

**RULE: a route that adds something to a project asks `projectGone` first**, or for the project itself. A page can still be
open on a project that was deleted for good, and nobody would ever see or remove what it stores (#card1576).
`test/binSuite.ts` lists every address under `projects/[id]`, and a new one fails until it has a line there.

**RULE: a route reads JSON with `readJson`, inside `withBody`** (`src/lib/api.ts`). What cannot be read, is no object or is too
large is then a 400 or a 413 with a sentence. Without `withBody` the caller got an empty error 500 for a typing mistake
(#card1720). `test/unreadableBody.test.ts` sends such bodies to every route that reads JSON, a new one included.

**RULE: a route that stores a text of the body asks `notText` first** (`src/lib/api.ts`). JSON carries any type. A list as the
text of a memory entry was stored, and the page of that project did not open any more (#card1675). The answer is a 400 that
names the field. `test/listForText.test.ts` sends a list for every text, and a new route without the check fails there.
Where a text has to be there, one of only spaces is none, and gets the same words as an empty one (#card1720).
The actor of a log entry, the author of a memory entry and the texts that a project can be without count as left out when they are only spaces.

**RULE: a text is stored whole, or refused with a sentence that says how long it can be** (`tooLong` in `src/lib/api.ts`, 413,
#card1796). **RULE: a value that cannot be used is refused, never replaced or left out** (`notOneOf`, `notWhole`, `notSwitch`,
`wrongApp`, 400, #card1797). Both say what became of it: "Nothing was saved." `test/tooLong.test.ts` and
`test/wrongValues*.test.ts` hold the routes to it.

**RULE: a route says which names it takes.** `readJson` wants the names of all fields, and refuses another one. `wrongQuery` does
the same for an address that says what is deleted or replaced. A misspelt name was left out, and then the wider thing happened:
the pictures of every project were deleted in place of those of one (#card1797). Requests of `phd` are exempt, because its version
can be another than the server's. `Long texts and wrong values.md` in `phd documentation/dev documentation` says the rest: also
which things a computer sends by itself, and why those keep their cut.

**RULE: never answer with the message of an error you did not write.** It can name files and tables of the server. Throw it
on: Next puts it into the log and answers 500 without a body, and the page has its own words for that (#card1567).

| Route dir | Endpoints |
|-----------|-----------|
| `health/` | GET — reachability + live backends |
| `projects/` · `projects/[id]/` | list · create (unique name, auto-board) · get · update · delete |
| `projects/[id]/context/` | GET — **one-call situational awareness** (resume cold): project+philosophies, SOP, session-stamped log, memory, open cards, boards, roadmap, UAT `humanFeedback`. `?list=1` leaves the cards' descriptions out |
| `projects/[id]/index/` | PUT the index a computer made (size, tech, folders, features, libraries, pages, and in `leftOut` what the limits of `phd` took away), 409 for one app alone when the project is its whole bench (`lib/benchReports`) · GET when it was made, by which computer, and what it leaves out |
| `projects/[id]/app-api/` | PUT what one Frappe app offers, as a computer read it from the code (`kept`: the list of another computer stays) · GET which lists there are, and one of them (`?app=`, `?branch=`). `lib/appApi.ts` |
| `projects/[id]/skills/` | GET the skills Claude Code used in this project's sessions, and the names taken off that list · POST `{name, shown}` takes one off (`false`) or puts it back (`true`); a wrong name is 400 |
| `projects/[id]/git/` | GET the state each device last reported (`needsApp`: a bench without a project app) · POST `{action}`: **pr-create/pr-merge** (a forge call, never this machine) · `git/prs` GET open pull requests, with `?app=` of one app of a bench: refused with the reason when that app is in another repository than the account, or in none that a computer sent · `git/report` GET the GitHub report · `git/snapshot` PUT what a device reports · `git/account` PUT `{app, repoUrl, forgeCredentialId}`: which account works on the project (`app` null) or on one app of its bench. **An owner in the browser only, never a token** (`person(req, "admin")`), for the repository that stood on the screen |
| `projects/[id]/contents/` | GET — how much is in a project, and which computers have it linked: numbers, no list. What `phd unlink` and the dialog in Connected projects ask first. Rules in `src/lib/projectContents.ts` |
| `projects/[id]/services/` | GET — the services of one product, a row each: the projects of the group, or the apps of the bench (`?of=group`, `?of=apps`). Repository, folder, account, branch, changed files, open cards, and which computer said so. Of an account it holds the login name and nothing else. The page asks for it after it has opened. Rules in `src/lib/services.ts` |
| `projects/[id]/memory/` · `memory/[id]/` | project cloud memory: list · add · delete |
| `projects/[id]/roadmap/` · `roadmap/[id]/` | roadmap: list · add · set status · delete |
| `projects/[id]/log/` | AI/human working log: list · append (markdown, any language; `sessionId`-stamped — AI logs every small change) |
| `projects/[id]/sop/` · `sop/[id]/` | project SOP (read-before-code): list · add · delete |
| `ref/[ref]/` | resolve `#proj7`/`#card34` → what it names |
| `projects/[id]/folders/` · `folders/[id]/` | asset folders: list · create · delete (one that every project has stays, and the answer says so) |
| `projects/[id]/assets/` · `assets/[id]/` | assets: list · **upload** (SVG sanitized) · serve (sandboxed) · delete |
| `projects/[id]/logo/` | set/clear the project logo |
| `projects/[id]/icons/` · `icons/[id]/` | icon configs (module/section/option → asset) |
| `projects/[id]/palette/` | set the project colour palette |
| `projects/[id]/cheatsheets/` · `cheatsheets/[id]/` | per-library version-specific cheatsheets |
| `projects/[id]/docs/` · `docs/[id]/` | authored dev/user documentation. `?list=1` leaves the text out, `docs/[id]` has one page’s |
| `drive/` · `drive/folder/` · `drive/upload/` · `drive/doc/` · `drive/[id]/` · `drive/[id]/raw/` | Drive: list · folder · upload · markdown · get/patch/delete · serve. A name has at most 160 characters, with its ending |
| `skills/` · `skills/[name]/` · `skills/[name]/{manifest,file,text,search,diff,package.zip}/` · `skills/[name]/{publish,reject,restore}/` · `skills/publish-all/` · `skills/import/` · `skills/uploads/` · `skills/uploads/[id]/` · `skills/uploads/[id]/blobs/[sha256]/` · `skills/uploads/[id]/commit/` · `skills/sync/` | The skills library (`docs/designs/skills-library.md`): list · detail/settings/delete · read a version (file list, bytes with Range, text by line, search, diff, .zip) · publish/reject/restore/settings/delete (**the owner only**: a token gets 403 `person_required`, a team member 403 `owner_required`) · one-click publish of everything pending · a .zip in one request · upload sessions for large skills. A version sent with a token, or by a team member, is an update request: it waits until the owner publishes it. Two flags only ever narrow: `?published=1` on a read gives published versions only (what the MCP tools and the CLI send); `?ai=1` on a send marks it as Claude's, so it waits. `sync`: a device reports what it has installed and learns what to update (read permission; for its own device only; only published versions are offered). Rules in `src/lib/skills/`, shared route code in `src/lib/skills/http.ts` |
| `abbreviations/` · `abbreviations/[id]/` | `$`-menu expansions: list · upsert · delete |
| `search/` | GET — one search across the workspace (14 kinds): `q`, optional `kinds`, `project`, `limit`, `cursor`. Needs `read`. Excerpts are text plus ranges, never markup; `partial`, `missing` and `capped` say when the answer may be incomplete. Rules: `src/lib/search/README.md` |
| `icon-catalog/primitive/[code]/` | GET — one architecture **primitive** (server, database, queue…) as a standalone SVG, for the icon picker's `<img>` in notes and docs. Formerly `flow/icon/[code]/`; `next.config.ts` redirects that address because saved notes carry it |
| `boards/` · `boards/[id]/` | list · create (seeds lanes) · get (with columns+cards; `?list=1` leaves out the descriptions and `counts`) · delete |
| `columns/` · `columns/[id]/` | create · rename · delete |
| `cards/` · `cards/[id]/` | create · edit **or** move (move records history + `note`) · delete |
| `cards/[id]/text` · `cards/[id]/history` · `cards/[id]/feedback` | GET one description (one read; `cards/[id]` also brings the mission) · GET the lifecycle trail · POST UAT feedback / rework (**the one human board write**) |
| `files/` · `files/places/` · `files/clean/` · `files/settings/` | Files: GET every uploaded file with where each is used (seconds: it searches everything ever written) · `?list=1` leaves that out and answers at once · `files/places` GET only where they are used · DELETE some · POST `clean` deletes the unused ones · the retention. 503: not everything could be read, so nothing is called unused |
| `uploads/` · `uploads/[key]` | rich-text inline images: POST image bytes → `{ url }` · GET the bytes (SVG sandboxed). Embedded as `<img src>` in any rich-text body; refs survive AI fetch. |
| `host/` | GET — the machine this dashboard runs on: load, memory, disks, the busiest programs, listening ports, running Claude programs and the latest synced session in each one's folder. **A signed-in person with the admin permission only, never a token** (`person(req, "admin")`), and only where sign-in is required; elsewhere it answers `{ available: false, reason, message }` and reads nothing. `cache-control: no-store`. See `src/lib/host/README.md`. |
| `settings/forge/` · `settings/forge/[id]` | Git-account vault: list (masked) + env status · add (validated then AES-256-GCM encrypted; `action: "test"` only checks) · delete (404 for one that is gone). Token never returned. |
| `settings/backup/` | GET: may a download start? · **POST: the whole dashboard as one file**, streamed. POST, because a link on any website can start a GET with the owner's cookie. **An owner signed in in the browser only, never a token** (`person(req, "admin")`), from our own page, two at once. Rules: `src/lib/backup/README.md` |
| `settings/backup/credentials/` | POST `{ passphrase }` → `{ name, file, holds, unreadable }`: the credentials, locked. For the same person. 400 `weak_passphrase` says why. The passphrase is in no address, log or error, and no answer is cached |

## Auth model (`>>> RESTRICTION`)

`guard()` allows a same-origin browser request (the dashboard's own UI, trusted
because the owner is at the machine) OR a valid API key on external callers
(CLI/MCP). This is the LOCAL-first posture — a hosted/multi-user deployment must
enable real sessions (the later auth pass) so a spoofed `Sec-Fetch-Site` header
can't substitute for a signed-in owner.
