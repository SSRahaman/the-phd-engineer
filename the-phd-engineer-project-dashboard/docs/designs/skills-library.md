# Skills library — big skills kept in the bucket, read by Claude on demand, updated in one click

The owner's words (15 Dec 2026): "user can store big skills in google cloud buckets and claude can
call as per required, one click update updated skills".

This file is the design. The frozen names, limits and pure rules are in
`src/lib/skills/contract.ts`; where this text and that file differ, the file wins.

## 0. What is being built, in one page

A **skill** is a folder with a `SKILL.md` (front matter `name` + `description`, then instructions)
and any number of other files: references, scripts, data. Claude reads the description to decide
whether the skill fits a task, then reads only the files it needs.

Today a skill has to sit on each computer (`~/.claude/skills/<name>/`), or be uploaded to claude.ai
by hand, and there is no shared copy. A skill that carries a large reference set is too big to
keep in a repository or in Claude's context.

The library is one shared place for the workspace's skills:

1. **Store.** A person drops a folder or a `.zip` on the Skills page, or a computer runs
   `phd skills push <folder>`. File bytes go to the bucket, addressed by their SHA-256. A file
   larger than 8 MB goes from the browser or the CLI straight to the bucket (a signed URL), so the
   32 MB request limit of Cloud Run does not cap a skill. One skill may hold 2 GB.
2. **Call when required.** Over the dashboard's MCP endpoint Claude lists the skills, loads one
   skill's `SKILL.md` and file list, reads a part of one file, or searches inside a skill. Nothing
   is downloaded that was not asked for. The session brief names the published skills, so Claude
   knows they exist without a tool call.
3. **One-click update.** A new version that arrives from a token (the CLI, Claude itself) waits.
   The Skills page says "3 skills have updates waiting" and one button publishes them. From that
   moment Claude over MCP reads the new version, and every computer that installed the skill
   picks it up at its next session start (`phd skills update` does the same on demand, for all
   installed skills, in one command).

### Why a person publishes (the security model)

A skill is instructions Claude follows, on every device and in every session. A write-scope token
is held by Claude itself and by every device. If a token could change what a skill says and have
that reach every machine unseen, one prompt injection in one session would become a standing
instruction everywhere.

So there are two pointers per skill:

- `pending` — the newest version nobody has approved yet;
- `published` — the version Claude and the devices are given.

**RULE:** only a person signed in at the dashboard moves `published` (`person()` in `lib/api.ts`,
the same lock as minting a token). A token may propose; it cannot publish. Every publish, reject,
delete and restore is written to the audit log.

A person's own upload is published at once, unless the version carries a review flag (§4.3); then
it waits for the same explicit click, with the flags shown.

## 1. Where things live

### 1.1 Bucket (three new prefixes in `BUCKET_LAYOUT`)

| prefix | holds |
|---|---|
| `skills/blobs/` | skill file bytes, each named by its SHA-256: `skills/blobs/<first 2 hex>/<sha256>`. Immutable; shared by every version and every skill that has the same file |
| `skills/manifests/` | one file list per skill version: `skills/manifests/<digest>.json`. Immutable |
| `skills/staging/` | uploads in progress: `skills/staging/<uploadId>/…`. Removed on commit; swept after a day |

A version's **manifest** is canonical JSON (contract `canonicalManifest`):

```json
{"schema":"phd-skill-manifest/1","name":"gcp-serverless","files":[{"path":"SKILL.md","size":4211,"sha256":"…"}]}
```

Files are sorted by path in Unicode code point order (`compareCodePoints` — the order the UTF-8
bytes sort in, not JavaScript's default); there is no whitespace; nothing else is in it (no time,
no author, no version label). Its **digest** is the SHA-256 of those bytes. So the same
folder always gives the same digest, on the server, in the browser and in the CLI — a push of an
unchanged skill is detected before a byte is sent.

### 1.2 Documents (DocStore; names only in `collections.ts`)

| collection | id | holds |
|---|---|---|
| `skills` | skill name | `SkillDoc`: title, description, tags, `published`, `pending`, counts, `autoInstall`, `deletedAt` |
| `skillVersions/<name>` | 6-digit sequence number | `SkillVersionDoc`: digest, label, description, files, bytes, note, flags, state, who and when |
| `skillUploads` | upload id | an upload session: name, digest, counts, who, `expiresAt` (+ `expireAt` TTL). Its file list is an object under `skills/staging/<id>/` — it can pass the 500 KB document bound |
| `skillInstalls` | hash of device + skill + scope | which device has which version installed (`deviceId`, `skill`, `digest`, `seq`, `scope`, `lite`, `at`) |

No composite index is needed: every query is one equality filter, or a walk in id order.

### 1.3 Limits (contract `SKILL_LIMITS`; sizes are decimal, like `lib/auth/policy.ts`)

| limit | value | error |
|---|---|---|
| one file | 512 MB | 413 `too_large` |
| one version | 2,000 MB (`PHD_SKILLS_MAX_MB`) | 413 `too_large` |
| files in one version | 5,000 | 413 `too_many` |
| `SKILL.md` | 128 KB (Claude Code skips a larger one) | 413 `too_large` |
| library total, current versions | 20,480 MB (`PHD_SKILLS_QUOTA_MB`) | 413 `quota` |
| a `.zip` sent through the app | 32 MB request; 256 MB unpacked; 10,000 entries | 413 `too_large` / `too_many` |
| a file sent through the app in one part | 8 MB | — (the client splits) |
| versions kept per skill | 50 (the published one is never pruned) | — |
| a path | 512 characters, 16 segments, 120 per segment | 400 `bad_path` |

## 2. The object store grows (seam change)

`ObjectStore` (`src/lib/store/types.ts`) holds an object in memory today (32 MB at most). The
library needs objects it never holds whole. Both adapters and the lazy handle in `store/index.ts`
implement the additions, and the conformance suite (`test/objects.test.ts`) runs the same
assertions against both:

```ts
stat(key): Promise<{ size: number; updatedAt: string } | null>;
/** Bytes start..end inclusive. null when the object does not exist. */
getRange(key, start, end): Promise<Buffer | null>;
/** The object as a stream (optionally a byte range). null when it does not exist. */
openRead(key, range?: { start: number; end: number }): Promise<Readable | null>;
/** Store a stream as one object of any size. Resolves the bytes written. */
putStream(key, body: Readable, contentType?): Promise<{ size: number }>;
/** Server-side copy. Throws when `from` does not exist. */
copy(from, to): Promise<void>;
/** Join `parts`, in order, into `to`, then delete the parts. */
compose(parts: string[], to, contentType?): Promise<void>;
/** A URL the CLIENT may PUT exactly `size` bytes to, or null when this backend cannot sign. */
signedPutUrl(key, o: { size: number; contentType: string; expiresSec: number }): Promise<{ url: string; headers: Record<string, string> } | null>;
/** A URL the CLIENT may GET the object from, or null when this backend cannot sign. */
signedGetUrl(key, o: { expiresSec: number; filename?: string }): Promise<string | null>;
/** The object looks just changed; its bytes are not rewritten. false when it does not exist. (Added for §9.) */
touch(key): Promise<boolean>;
/** Delete only if the last change is older than `before`; looking and deleting are one step. (Added for §9.) */
deleteIfOlder(key, before: string): Promise<boolean>;
```

- Filesystem adapter: streams and `rename`; both `signed*` resolve null. `touch` is `utimes`.
  `deleteIfOlder` moves the file aside first (an atomic rename that keeps its time), judges the
  moved file, and puts it back with `link` (which never replaces a newer object) when it turns out
  to have been touched.
- Cloud Storage adapter: `createReadStream` / `createWriteStream`, `file.copy`, `bucket.combine`
  (32 sources a call, folded in rounds), V4 signed URLs. A signing failure (the service account
  may not sign: no `iam.serviceAccounts.signBlob`) resolves null **once and is remembered for ten
  minutes**; the caller falls back to sending the file through the app in parts. With
  `STORAGE_EMULATOR_HOST` set, both resolve null (the emulator checks no signature).
- **RESTRICTION:** a signed PUT URL is only ever made for a key under `skills/staging/<uploadId>/`.
  It fixes the size (`x-goog-content-length-range: size,size`) and the content type
  (`application/octet-stream`), and lasts 30 minutes. It cannot overwrite a blob or a manifest.
- **RESTRICTION:** a signed GET URL is only ever made for a blob a published or pending manifest
  of the named skill lists, lasts 5 minutes, and forces a download
  (`response-content-disposition=attachment`, `response-content-type=application/octet-stream`).

## 3. Putting a skill in

All three ways end in the same function, `finalizeVersion` (§4).

### 3.1 The upload session (browser folder drop, `phd skills push`, any size)

```
POST /api/skills/uploads            { name, note?, files: [{ path, size, sha256 }] }
  → 200 { unchanged: true, skill }                        the newest version already has this digest
  → 201 { unchanged: false, uploadId, digest, expiresAt, partBytes,
          missing: [{ sha256, size, url?, headers? }] }   the blobs the bucket does not have yet

PUT  /api/skills/uploads/{id}/blobs/{sha256}?part=N       raw bytes, ≤ partBytes; for a `missing`
                                                          entry WITHOUT `url`
PUT  <url> with <headers>                                 straight to the bucket; for an entry WITH `url`

POST /api/skills/uploads/{id}/commit
  → 200 { skill, version, published: boolean, flags }
DELETE /api/skills/uploads/{id}                           give up; staging is removed
```

- The server checks the file list first (`checkManifestFiles`): names, paths, limits, a
  `SKILL.md` at the top. Nothing is uploaded for a list that would be refused.
- `missing` leaves out every blob the bucket already has (a file unchanged since the last
  version, or shared with another skill) and the empty file. An update of a large skill sends
  only what changed.
- A `missing` entry carries `url` when the file is larger than `partBytes` (8 MB) **and** the
  backend can sign. Everything else goes through the app, one request per part.
- `commit` reads every staged blob as a stream, checks size and SHA-256, and only then copies it
  to `skills/blobs/`. A mismatch is 400 `sha_mismatch` naming the path; nothing of that blob is
  kept. `commit` may be called again after a timeout: blobs already moved are found present.
- A commit that finds a blob missing answers 409 `incomplete` with the list, and the session
  stays open: send those blobs, commit again.
- A session lives 60 minutes (410 `expired` after that). One caller may hold 10 open sessions
  (429 `rate_limited`).

### 3.2 A `.zip` in one request (small skills, `curl`, the simplest client)

```
POST /api/skills/import?name=&note=     raw body = the .zip (≤ 32 MB; listed in UPLOAD_PATHS)
  → 200 { skill, version, published, flags, unchanged }
```

The reader (`src/lib/skills/zip.ts`) has no dependency and trusts nothing: it reads the central
directory, takes stored and deflated entries only, and refuses encryption, ZIP64, a symbolic
link, an absolute or `..` path, a duplicate name, a CRC mismatch, and anything that unpacks past
the limits (`inflateRaw` with `maxOutputLength`). A single top folder is dropped; `__MACOSX/`,
`.DS_Store` and `Thumbs.db` are skipped and reported. With no `?name=` the name is the front
matter's.

### 3.3 Text from Claude (MCP `phd_publish_skill`)

```
PUT /api/skills/{name}/text    { files: [{ path, content }], remove?: [path], note?, mode: "replace" | "merge" }
```

`merge` starts from the newest version and replaces, adds or removes the named files, so Claude
can correct one reference file of a large skill. Text only, 2 MB a file, 8 MB a request. It
always lands as `pending` when a token sends it.

## 4. One way in: `finalizeVersion`

Given a name, a checked file list whose blobs are all in `skills/blobs/`, a note and the caller:

1. Read `SKILL.md` and check it (`checkSkillMd`, §4.2). A refusal is 422 `skill_content` with
   every reason.
2. Compute the review flags (§4.3).
3. Write `skills/manifests/<digest>.json` (skip when it exists).
4. Create the version row with the next sequence number (`DocStore.create`, retried on a clash).
5. Publish it now when the caller is a person and no blocking flag is set; otherwise leave it
   `pending`.
6. Prune version rows past 50 (never the published one, never the newest pending).
7. Tell the live feed (`area: "skills"`) and, for a publish, the audit log.

### 4.1 Names and paths

- Skill name: `^[a-z0-9][a-z0-9-]{0,63}$`, the same rule as cloud docs. `the-phd-engineer` and
  `the-phd-engineer-cloud` are reserved (the agent installs those itself).
  So are the app's own addresses directly under `/api/skills/` — `uploads`, `import`, `publish-all`,
  `sync` (`APP_SKILL_NAMES` in the contract): a skill with one of those names would have a detail
  address that the fixed route answers instead. A new fixed address there adds its name to that list.
- A path is relative, `/`-separated, NFC (`checkSkillPath`). A segment is 1–120 characters, has
  no control or invisible character and none of `< > : " | ? * \`, does not start or end with a
  space, does not end with a dot, and is not `.`, `..`, or a Windows device name (`CON`, `NUL`,
  `COM1`…).
- Never part of a skill, anywhere in a path: `.git`, `node_modules`, `__pycache__`, `.venv`,
  `.env` and `.env.*`, the install marker `.phd-skill.json`, and system files (`__MACOSX`,
  `.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`). A client leaves these out before it sends
  anything (`ingestSkip`) and says which; a file list that still names one is refused.
- Two paths that differ only in letter case are refused (macOS and Windows would merge them), and
  so is a file whose path is also a folder of another file.
- A folder or a `.zip` that wraps the skill in one top folder has that folder dropped
  (`wrapperFolder`).

### 4.2 `SKILL.md` rules (`checkSkillMd`)

- starts with a `---` front matter block; `name` equals the skill's name; `description` is 1 to
  1,024 characters and holds no XML tag;
- at most 128 KB; valid UTF-8.

The front matter reader is the small one the agent already has (`lib/skillFormat.mjs`): plain,
quoted and block scalars, one nested level. Anything it does not understand is an error, never
a guess.

### 4.3 Review flags

Computed on every version and shown wherever a version is listed. They do not refuse a version;
they make a person look.

| flag | set when | blocks a person's auto-publish |
|---|---|---|
| `tools` | front matter has `allowed-tools` (the skill pre-approves tools) | yes |
| `hooks` | front matter has `hooks` | yes |
| `commands` | `SKILL.md` holds an inline shell injection (`` !`cmd` `` at a word start, or a `` ```! `` block) | yes |
| `secret` | a text file ≤ 2 MB matches a credential pattern (the paths are listed, never the match) | yes |
| `scripts` | the version holds script files (`.sh`, `.py`, `.js`, `.mjs`, `.ps1`, `.rb`, …) | no |
| `noindex` | a LARGE version (more than 8 text files besides `SKILL.md`, or more than 256 KB of text) has no top-level `index.md` (§12.2) | no |

## 5. Reading a skill

### 5.1 Routes (all `read` scope; the published version unless `?seq=`)

```
GET /api/skills?q=&tag=&state=                  → { skills, totals: { skills, bytes, pending, deleted }, limits }
                                                  state: pending | published | deleted (deleted: only a person who may publish; the skills that can still be restored)
GET /api/skills/{name}                          → { skill, versions, files, installs }
GET /api/skills/{name}/manifest?seq=            → { name, seq, label, digest, manifest }   ETag = digest, 304 on If-None-Match
GET /api/skills/{name}/file?path=&seq=          → the bytes. Range is honoured. In the cloud, a file over 8 MB is
                                                  answered 307 to a signed GET URL when the backend can sign
GET /api/skills/{name}/text?path=&seq=&startLine=&lines=&offset=
                                                → { path, text, startLine, endLine, totalLines?, nextOffset?, bytes }
GET /api/skills/{name}/search?q=&glob=          → { hits: [{ path, line, text }], scanned, skipped, truncated }
GET /api/skills/{name}/diff?from=&to=           → { from, to, added, changed, removed, truncated }   paths only
GET /api/skills/{name}/package.zip?seq=         → a .zip for claude.ai's "Upload skill" (≤ 100 MB; larger → 413 with the CLI command)
```

**RESTRICTION (bytes):** `file` serves like every other stored-byte route — `nosniff`, the
sandbox CSP and an attachment disposition (`lib/contentType.ts`); a text file is
`text/plain; charset=utf-8`. Nothing a skill holds is ever rendered as a page on this origin.

A pending or older version is readable by `?seq=` only by a caller who may write (so a person can
review it and Claude can check what it proposed). A read-only caller gets published versions only.

### 5.2 MCP tools (the "call when required" surface)

Read:
- `phd_list_skills { query?, tag? }` — every published skill: name, when to use it, version, size.
- `phd_get_skill { name }` — `SKILL.md` in full and the file list (path, size). The model's first
  call for a skill.
- `phd_read_skill_file { name, path, startLine?, lines?, offset? }` — part of one text file, with
  line numbers; a binary file is described (size, type) with the command that fetches it.
- `phd_search_skill { name, query, glob? }` — which files and lines mention something.

Write:
- `phd_publish_skill { name, files, remove?, note?, mode? }` — propose a new skill or a change.
  Its description says the change waits for a person.

`MCP_INSTRUCTIONS` gains one line on the library. The start brief (`/api/agent/briefing`) gains a
last, lowest-priority block "Skills in the cloud library" — name and the first 100 characters of
each description, 1,200 characters at most, then "…and N more: phd_list_skills".
Built: `skillsBriefBlock` (`src/lib/skills/forModel.ts`). It is sized to the room the brief has left, so it
can never push the SOP or the person's feedback out; with no room for one whole line it is left out. It is
not in the every-prompt digest.

Two request flags keep the promise "only a person publishes" true for a model, and both only
ever narrow what a caller gets:

- `?published=1` on any read route: the caller is treated as read-only, so it gets the published
  version or nothing. **RULE:** everything that hands a skill to Claude as instructions — the four
  read tools here, and `phd skills install` / `update` (§7) — always sends it. A caller who may
  write can otherwise read a version that still waits (that is how it is reviewed), and a waiting
  version may have come from a leaked token.
- `?ai=1` on a route that sends a version: the version is recorded as Claude's and waits.
  `phd_publish_skill` always sends it. **WHY:** on a local dashboard with no sign-in, a call from
  Claude over MCP arrives as the machine's owner; without the flag its skill would publish itself.
  A token presented to an open local dashboard counts as Claude too (`actorOf`), for sending and
  for the person-only routes.

What a model receives is shaped in `src/lib/skills/forModel.ts`: plain text for a skill and for
part of a file (numbered lines), each answer under 56,000 characters, cut at a line, ending with
the exact call that reads on. A file that is not text is described, never read into the context.

Bounds: a read returns at most 2,000 lines or 60,000 characters; a search scans text files up to
2 MB each and 20 MB in all, and returns 50 hits.

## 6. Publishing

```
POST /api/skills/{name}/publish   { seq }     person only. Also how an older version is restored
POST /api/skills/{name}/reject    { seq }     person only
POST /api/skills/publish-all                  person only → { published: [{ name, seq, label }], needsReview: [{ name, seq, flags }] }   ("Update all")
                                              a waiting version with a BLOCKING flag is not published here: it comes back in
                                              needsReview and is published one by one, after a look
PATCH /api/skills/{name}          { tags?, autoInstall? }   person only
DELETE /api/skills/{name}                     person only: soft delete (`deletedAt`); gone from every list and tool
POST /api/skills/{name}/restore               person only, within 30 days
```

Publishing version N sets `published`, marks older pending versions `superseded`, and clears
`pending` when N was the newest.

## 7. On a computer (`phd skills`, in `../the-phd-engineer`)

```
phd skills [list]                      the library, and what is installed here
phd skills install <name>… | --all     [--project] [--lite | --full]
phd skills update [<name>…] [--check]  every installed skill → its published version
phd skills remove <name>…              [--project]
phd skills fetch <name> <path>         one file a lite install left in the cloud
phd skills push <folder> [--name n] [--note "…"]
phd skills push --bundled [--family devops|programming|databases|design]
phd skills status                      what is behind, what changed locally
```

- Install target: `~/.claude/skills/<name>/`, or `<repo>/.claude/skills/<name>/` with `--project`.
- Ownership marker: `.phd-skill.json` in the skill folder (`{ library, name, seq, label, digest,
  lite, files: { path: sha256 }, kept?: [path] }` — `kept`: large files of a lite install the person
  fetched by name, which an update keeps on the machine). **RULE:** a folder without the marker is the user's own and
  is never touched. A file the marker lists but whose bytes changed locally is the user's edit:
  the skill is skipped with the paths named, unless `--force`.
- An update reads the manifest (`If-None-Match`), downloads only files whose SHA-256 differs,
  verifies each, writes through a temp file and a rename, and deletes files the new version
  dropped (only ones the marker lists).
- Lite: files over 256 KB stay in the cloud. `phd skills fetch` or `phd_read_skill_file` gets one.
  The default is full up to 50 MB and lite above it.
- **RESTRICTION:** the agent re-checks every path with its own copy of the path rules
  (`lib/skillPaths.mjs`, proven against `test/fixtures/skill-contract.json` in the dashboard) and
  refuses to write through a symbolic link. The server is not trusted with the file system.
- Session start: the hook sends the installed digests (`POST /api/skills/sync`, inside the hook's
  time budget) and, when something is behind or marked "on every device", starts the detached
  worker to update. `phd skills auto off` turns that off for a machine.

```
POST /api/skills/sync   { deviceId, installed: [{ name, digest, seq, scope, lite }] }
  → { updates: [{ name, seq, label, digest, bytes }], autoInstall: [{ … }], removed: [name] }
```

Built (`src/lib/skills/sync.ts`, `src/app/api/skills/sync/route.ts`): `deviceId` comes from the device's own
token; the body names it only for a caller that carries none, and `speaksFor` decides. The report REPLACES
what was known about that device (rows are written only when they differ), so the "devices behind" count on
the Skills page is true. A report with one bad entry is refused whole and changes nothing. A skill installed
for the user and in a project is two rows and one entry in `updates`.

Built in the agent (`../the-phd-engineer`: `lib/skillPaths.mjs`, `lib/skillsLibrary.mjs`,
`lib/commands/skills.mjs`): `list`, `install`, `update [--check]`, `remove`, `status`, with `--project`,
`--lite` / `--full` and `--force`. A version is downloaded and verified into a staging folder beside the
skills and applied only when every file arrived; the digest of the file list is recomputed on the device;
the marker's own paths go through the path rules too (in a project the marker is a committed file); a file
the person added inside an installed skill is theirs and blocks a library file of the same name unless
`--force`. After each change the device reports (`/api/skills/sync`). Files are written without the
executable bit.

Built in the agent, the update at session start (`lib/hooks.mjs`, `autoUpdate` in `lib/skillsLibrary.mjs`):
SessionStart posts the installed list to `/api/skills/sync` in the same moment as it asks for the brief and
waits for that answer at most 0.8 s after the brief is in — the brief is never delayed by it. Only when
`updates` or `autoInstall` is not empty does it start the detached worker, which holds the same lock as
the command and runs the update with no `--force`: a skill with the person's edits is left alone and named
in `phd skills status`; nothing is removed; an `autoInstall` skill the person took off by hand (kept in the
agent's config as `skillsDeclined`) is not installed again until they install it themselves.
`phd skills auto off` (config `skillsAuto: false`) turns the question and the worker off for a machine.
Two rules this made necessary: a new install is built whole in the staging folder and renamed into place
once, and an update that was cut short between its first file and its marker finishes on the next run —
a file that already holds the next version's bytes is not the person's edit.

Built in the agent, `phd skills push <folder> [--name n] [--note "…"] [--check]` (`lib/skillsPush.mjs`): the
client of the upload session of §3.1. It reads the folder itself — regular files only, a symbolic link is
never followed, `ingestSkip` (the agent's own copy, proven against the `ingest` vectors) leaves out what is
not the skill and the command names each — and refuses, before any request, a folder without a top-level
`SKILL.md`, a path `checkSkillPath` refuses, and two paths with one comparison key. It sends only the
entries of `missing` that are files of this push; a file larger than `partBytes` goes to the signed `url`
when one is given (never with the bearer, only `content-type` and `x-goog-*` headers, `https` unless the
dashboard itself is `http`), else — and whenever that PUT fails — through the app in parts. `409 incomplete`
is answered by sending the listed files once more and committing again; any other failure gives the session
up with `DELETE`.

Built in the agent, `phd skills fetch <name> [<path>…] [--project] [--force]` (`fetchFiles` in
`lib/skillsLibrary.mjs`): with no path it lists the files of the published version that the marker does not
hold; with paths it downloads those into the staging folder, verifies size and SHA-256, moves them in and
adds them to the marker's `files` and — on a lite install — to `kept`. `applySkill` treats a `kept` path as
wanted even on a lite install, so an update keeps the file on the machine and current, and drops it from
`kept` when the version no longer has it or it is no longer a large file. A file is added only to a copy
whose digest is the published one (else: "update first"). Not built yet: `push --bundled`.

## 8. Screens (`/skills`, `/skills/[name]`)

Nav: the Claude group becomes Sessions · Devices · Skills · Connect.

List: header "Skills" with the totals; "Add skill" (drop a folder or a `.zip`; progress per file;
flags shown after the commit); a banner when updates wait — "3 skills have updates waiting"
[Review] [Update all]; rows: name, title, description, version, size, "update waiting",
"on every device", how many devices have it and how many are behind; search and a tag filter.

Detail: Overview (the rendered `SKILL.md`; "Use it": over the connector, `phd skills install`,
download for claude.ai), Files (tree, sizes, text preview), Versions (state, flags, what changed
against the published one, Publish / Reject / Restore), Devices, Settings (tags, on every device,
delete).

Built (`src/app/skills/`, `src/components/skills/`): the list with search, tag and "waiting"
filters, the banner with **Update all**, **Add skill** from a dropped or chosen folder (through
the upload session of §3.1, with progress and a cancel) or from a `.zip` (one request), deleted
skills with **Restore**; the detail page with the rendered `SKILL.md` (no front matter, no images — a
waiting version must be safe to open), "Use it", **Files** as a folder tree with the chosen file's text beside it (line numbers, read in
parts; anything that is not text is a download), versions with Publish / Reject / go back, devices,
settings. `?v=<seq>` shows one version; a version with a blocking flag
is published only from its own view, under "Look at this before publishing". A version that is
not the published one is shown against it: the tree marks added, changed and removed files and
opens on the way to them, and a changed text file shows its **Changes** line by line
(`lineDiff` in `src/components/skills/fileView.ts`). Characters a screen does not draw, or that
change the direction text is read in, are written out (`<U+202E>`) in both views, so a reviewer
reads what Claude would read. Limit: two versions of a file are compared only when each fits one
answer of the text route (2,000 lines, 60,000 characters); a longer file is read, not compared.

The folder upload in the browser (`src/lib/skills/clientUpload.ts`): the folder is checked first
(`planFolder`: what is left out, the wrapper folder, `SKILL.md` and its reasons), each file is
hashed in the browser piece by piece (`sha256.ts`; memory stays flat for a 512 MB file, and it
works on a plain-http dashboard where `crypto.subtle` does not exist), three files travel at a
time, a file above one part goes to the signed address when the server gives one and falls back
to parts through the app when the bucket refuses the browser (no CORS rule yet, §9), and a failure
or a cancel deletes the session. `test/skillsClientUpload.test.ts` runs that code against the real
route handlers.

Not built yet: a `.zip` larger than the one-request limit unpacked in the browser (the same
directory reader, `DecompressionStream`) and sent through the upload session. Until then the
dialog says to drop the unzipped folder, which has no such limit.

## 9. Housekeeping (`runHousekeeping`)

- upload sessions past `expiresAt`: delete the staging objects and the row;
- skills deleted more than 30 days ago: delete the rows;
- then mark and sweep: every digest a version row names → its manifest → the set of live blobs;
  a blob or manifest not in the set and older than 24 hours is deleted. The sweep lists
  `skills/blobs/` shard by shard (256 two-hex folders).

Built (`src/lib/skills/gc.ts`, called from `runHousekeeping` in `src/lib/files.ts`; `test/skillsGc.test.ts`):
the first two. `sweepSkills` closes every upload session past `expiresAt` with what it staged, and
`purgeDeletedSkills` removes a skill's version rows, its install rows and then its own row once it was
deleted more than 30 days **and one hour** ago. The hour is there because a restore and the purge read
the same date against two servers' clocks. The skill's own row goes last, so a run that stops halfway
leaves the name taken and the next run finishes. The run's counts and any failure are in the saved
housekeeping report (`skills: { uploads, purged, error? }`), and `POST /api/cron/housekeeping` answers
500 when the skills half did not finish.

Built for the sweep, ahead of it (`src/lib/skills/blobs.ts`): **a writer refreshes what it reuses.**
Bytes are stored once and reused, so between "this file is already in the bucket, do not send it" and
the version row that names it, a file is needed and no row says so yet. `hasBlob` is therefore a claim
as well as an answer: a stored file older than `REUSE_FRESH_MS` (12 hours) is touched before the yes
(`claimObject`), and if it went in that instant the answer is no and the bytes are stored again.
`putManifest` writes an old file list again instead of skipping it. With the sweep removing only what
has not changed for 24 hours at the moment of removing (`deleteIfOlder`), the numbers leave room: a
writer leans on an object at most 12 hours old, names it in a row within one request (capped at one
hour by the deploy), and a sweep deletes for at most one hour after reading the rows, so an object
named by a row the sweep did not see is at most 14 hours old at the sweep's last delete.

Built (`sweepSkillBytes` in `src/lib/skills/gc.ts`): **the mark and sweep.** In order: note the time
("old" means unchanged since a day before that moment); read every version row of every skill row,
skills in the bin included, and each row's file list; then look through the bucket in 258 parts (the
file lists, the staging area, 256 folders of file bytes) and remove what no row names and what is old,
each through `deleteIfOlder`. What it will not do:

- act on an incomplete picture: a query that fails, a version row without a digest, a file list that is
  missing or unreadable — any one of them and nothing is removed, and the run reports which;
- act on an empty one: with no version row at all nothing is removed, because that is what a wrong or
  freshly restored database looks like, and every file would seem unused (the cost: after every skill is
  deleted and purged, the last files stay until one skill exists again);
- touch a key of another shape (`skills/blobs/<2 hex>/<64 hex>`, `skills/manifests/<64 hex>.json`, and in
  staging `<upload id>/<64 hex>`, `….pNNNN`, `….ok`, `files.json` are the only ones);
- remove staged files of an upload whose row still exists (closing that upload is `sweepUploads`' job);
- delete later than one hour after it read the rows (`SWEEP_MAX_MS`).

A listing that comes back full is asked again in narrower pieces (the prefix plus each next character),
since `ObjectStore.list` has no continuation. One daily run spends two minutes in the bucket; the first
part is always looked at, and a run that stops early saves where (`settings/skillsSweep`) so the next
one carries on from there. The report gains `files`, `bytes` and `sweep` (`done`, `partial` or
`skipped`), and removing anything writes one `skill.sweep` audit line.

A consequence handled in `finalizeVersion`: version rows under a name that has no skill row (what an
interrupted first upload leaves) are listed by nothing, so their file list is swept. A new upload under
that name therefore tolerates a missing file list for those rows, and only for those.

The deploy adds a bucket lifecycle rule (objects under `skills/staging/` older than one day) as a
backstop, enables `iamcredentials.googleapis.com`, lets the service account sign as itself
(`roles/iam.serviceAccountTokenCreator` on itself), and sets the bucket's CORS so a browser may
PUT to a signed URL from the dashboard's own origin.

**Built** (`deploy/deploy.sh`, `test/secDeployUploads.test.ts`), with four decisions the sentence
above leaves open:

- **Nothing here stops a deploy.** The app already falls back to parts through itself when it
  cannot sign or the browser is refused, so the API, the grant and both bucket settings are each
  a warning with the command to run later. The API is turned on in a call of its own for the
  same reason.
- **The grant is on the service account, to itself.** On the project the role would let the app
  sign as, and get tokens for, every service account there.
- **CORS is merged, lifecycle is not.** Both `--cors-file` and `--lifecycle-file` replace the
  whole setting. A CORS entry deletes nothing and has four plain fields, so the bucket's entries
  are sent back unchanged in front of ours (`PUT`, the dashboard's https origin, the two headers
  a signed upload carries, an hour's cache). A lifecycle rule deletes files: a bucket that
  already has rules is left alone and the rule is printed for the owner to add, because one
  field dropped on the way through an older gcloud would widen a rule. Ours is added only to a
  bucket with no rules, where the file holds that one rule and nothing else.
- **The address is settled first.** In the whole deploy and in `finish` the step runs after the
  self-check, which may switch to the address Cloud Run reports; `./deploy/deploy.sh uploads`
  runs it alone (after a custom domain is mapped, or after a warning). The script reads the
  bucket again and says "set" only when the setting is there. With `PHD_GCS_PREFIX` on the
  service the rule names the staging folder under it, and when the prefix cannot be read (it
  comes from a secret) no rule is added, since a rule for the bucket's root would clear a
  folder of whoever shares the bucket.
- **The owner can see it.** When the app cannot sign, nothing fails, so nothing would ever say
  so. `signingCheck` in `src/lib/cloudStatus.ts` asks the store for one upload address (one
  byte, under `skills/staging/selfcheck/`, good for a minute), throws it away, and adds a
  **Big files** line to Settings → Cloud and to `deploy.sh status`: fine, or a warning with the
  fix. It is a warning and never a failure, so it cannot stop a deploy's self-check; the
  address is never returned or logged; nothing is written to the bucket; and it is not asked
  at all for files on disk or on an emulator, where no address can be signed. It says nothing
  about CORS, which the service cannot observe.

Not run against Google Cloud: the flags, the two file formats and the role are from Google's
documentation; the tests run against a stand-in `gcloud` that refuses a file of the wrong shape.

## 10. Build groups

Each group owns its files. A group never edits another group's file; shared files are edited at
the named anchor only.

| group | files | needs |
|---|---|---|
| S0 contract | `src/lib/skills/contract.ts`, `test/skillsContract.test.ts`, `test/fixtures/skill-contract.json`, this file | — |
| S1 store | `src/lib/store/{types.ts,fsObjects.ts,gcsObjects.ts,index.ts,bucketLayout.ts,collections.ts}`, `test/objects.test.ts` | S0 |
| S2 backend | `src/lib/skills/{zip.ts,content.ts,service.ts,uploads.ts,read.ts,gc.ts,README.md}`, `src/app/api/skills/**`, `lib/auth/policy.ts` + `server/bodyGuard.cjs` (upload paths), `lib/live.ts` (area), `lib/files.ts` (housekeeping call), `test/skills*.test.ts` | S1 |
| S3 MCP + brief | `src/app/api/mcp/tools.ts` (five tools, one instruction line), `lib/agentBriefing.ts`, `test/mcp.test.ts` | S2 |
| S4 agent | `../the-phd-engineer/lib/{skillPaths.mjs,skillsLibrary.mjs,commands/skills.mjs}`, `bin/cli.mjs` (dispatch + help), `lib/hooks.mjs` (sync call), `test/skills-library.test.mjs` | S0 |
| S5 screens | `src/app/skills/**`, `src/components/skills/**`, `src/lib/skills/{sha256.ts,clientUpload.ts}`, `src/components/shell/nav.ts`, `globals.css` | S2 |
| S6 deploy + words | `deploy/deploy.sh`, `deploy/README.md`, `ROADMAP.md`, `ARCHITECTURE.md` (ADR-016), `README.md`, `../GUIDE.md`, `../the-phd-engineer/README.md` | S2, S4 |

## 11. What is not in this design

- Importing a skill from a URL or a git repository (the server would fetch an address a caller
  chose; that needs its own design).
- Signing skills, or per-skill access lists. Every signed-in member reads every skill.
- Pushing to a person's claude.ai account. Anthropic offers no way for a third party to do that;
  the download button and the connector are the two supported paths.

## 12. App global skills: the name, the layout, a missing skill, and `//` in the prompt

The owner's words (19 Dec 2026): "In object storage add folder "app global skills" where all skills
will be stored when ever claude need claude can fetch if any skills missing claude ask for research
and add skills and when learn new things add in on that skills. Suppose a skills called next js. In
the next js have folders: Index.md (all topic wise index so not need to full ready); Topic (folder);
Layman Learning topic wise (guide book a non developer learn from beginning to pro with
prerequisites). Also in the project prompt section when user use "//" the skill searchable dropdown
will appear in rich text as per available skills in object storage." Asked for whether the
dashboard runs in the cloud, on a Mac mini, or both.

### 12.1 The name — DECISION

"App global skills" IS this library. It already is what the words ask for: one place every
project's Claude reads skills from, in the dashboard's object store (Cloud Storage, S3 or a folder
on the Mac, whichever `PHD_OBJECTS_BACKEND` chooses), fetched a part at a time when a task needs it.
So the name is shown where a person or Claude reads it, and nothing stored is renamed:

| Shown as "App global skills" | Kept as it is, and why |
|---|---|
| the title of `/skills` and the back link of a skill's page; the page's one-line explanation | the navigation label "Skills" (short, a plain noun, like its neighbours) |
| the start brief's block (`## App global skills`), `MCP_INSTRUCTIONS`, the descriptions of `phd_list_skills` and `phd_publish_skill`, the `write_skill` prompt, the guide | the bucket prefixes `skills/blobs/`, `skills/manifests/`, `skills/staging/` — every stored byte and file list lives under them |
| | the collections `skills`, `skillVersions`, `skillUploads`, `skillInstalls`, the routes `/api/skills/**` and the tool names `phd_*_skill*` — Claude's tools and every installed device call them by these names |

>>> WHY not a folder literally named "app global skills": the bucket holds a skill's files by their
SHA-256 (§1.1), shared between versions and skills, so there is no per-skill folder to browse, and a
prefix with spaces in it would be one more thing every client has to quote. A rename would orphan
every stored skill for a word only people see. The name belongs on the screens and in Claude's
words, and is there.

### 12.2 The recommended layout (`src/lib/skills/layout.ts`)

```
nextjs/
  SKILL.md                  front matter (name, description) + how to read the skill
  index.md                  every topic in one table: topic | file | one line on what it answers;
                            the learning path; the official sources with the date each was checked
  topics/<topic>.md         one topic per file: when it applies, how, mistakes to avoid, sources
  learn/01-start-here.md    a guide for a person who is not a developer, in order, from the first
  learn/02-….md             step to expert; each part names its level and what it needs first
```

- **Index first.** `phd_get_skill` names the skill's `index.md` (any letter case, top level) with the
  exact call, before the file list: read SKILL.md, then the index, then only the topic files the task
  needs. A large skill with no index is read through `phd_search_skill` first. The brief block, the
  instructions and the tool descriptions say the same.
- **A recommendation, not a rule.** A skill of another shape is accepted. A LARGE skill — more than
  8 text files besides SKILL.md, or more than 256 KB of text (`SKILL_LIMITS.indexAbove*`) — with no
  `index.md` gets the review flag `noindex` ("No index.md"), which never blocks a publish (§4.3).
- **The template.** `skillTemplate({ name, subject })` writes the six files above with placeholders
  `<like this>`. Its description holds one, so a template uploaded unchanged is refused by
  `checkSkillMd` (no tags in a description) instead of becoming a skill that says nothing. A person
  gets it from **Download template** on `/skills` (built in the browser; no route, so no name taken
  under `/api/skills/`); Claude gets it from the MCP prompt `write_skill`.
- The bundled stack guides of the agent (`../the-phd-engineer/stacks/*`, design `stacks.md`) keep
  their own `references/` shape; this layout is for skills a person or Claude adds to the library.

### 12.3 A missing skill, and what Claude learns

- When `phd_list_skills` finds nothing, its answer (`MISSING_SKILL` in `forModel.ts`) tells Claude to
  say which skill is missing and **offer** to write it; when the person agrees, or writing it is the
  task, Claude researches the subject at its official sources (noting each address and the date it
  was checked), writes it in the layout and proposes it with `phd_publish_skill`.
  >>> WHY offer first: the owner's words are "claude ask for research". Research takes a while and is
  not what the person asked for in the middle of other work.
- When Claude learns something a skill should hold, it proposes an update to that skill (mode
  `merge`) with a `note` saying what changed and its source.
- **Unchanged: only a person publishes** (ADR-016). Every proposal arrives as Claude's and waits.
  A waiting version's notice on its page says "Proposed by Claude" and shows the note; the list's
  badges and the banner with **Update all** were already there.
- The MCP prompt `write_skill { name, subject? }` is the same method started by a person: check the
  skill does not exist, research, write in the layout (template included), propose, say it waits.

### 12.4 `//` in the project prompt (`src/components/skills/skillPicker.ts`)

- The Prompt tab's three parts are written in `MarkdownEditor` (markdown, not the card editor's rich
  text); `skillPicker` turns the picker on there. `//` at the start of a word (after a space, a line
  start, `(`, `[` or a backtick) opens a list of the **published** skills (`GET /api/skills?published=1
  &state=published`, one fetch per page, kept a minute), filtered as the name is typed: name start,
  then name, then title, then description; eight rows.
- Never inside a word (`https://`) or a fenced code block (where `//` starts a comment).
- Up and Down move and wrap; Enter or Tab inserts; Esc closes; Enter with no rows is a new line. The
  text field names the list (`aria-controls`) and its active option (`aria-activedescendant`); the
  editor's polite live region says how many match and which keys do what, in words.
- **What is inserted — DECISION:** `` `skill:<name>` `` (inline code), or bare `skill:<name>` inside an
  inline code span. It is plain markdown, so it survives the prompt's storage, every copy, and a card
  body whose HTML is stripped when it becomes part 2; it renders as a code pill; a person and Claude
  both read it without a legend. `skillsToLoad` (`src/lib/skills/refs.ts`) finds every reference in a
  prompt and adds "## Skills this prompt names — load each … `phd_get_skill { name }`" after part 1 in
  `phd_work_prompt`, the card briefing and the Prompt tab's copy; `start_work` and `MCP_INSTRUCTIONS`
  say that `skill:<name>` means "load it before you start".
- Not done: the picker in the card editor (`RichEditor`, HTML), and a rendered chip with its own
  style (the shared markdown renderer and sanitizer were left unchanged; inline code already reads as
  a pill).
