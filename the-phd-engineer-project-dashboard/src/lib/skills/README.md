# `src/lib/skills/` — the skills library ("App global skills")

**What this folder is.** One shared place for the workspace's Claude skills. A skill is a folder
with a `SKILL.md` and any number of other files; it may be large (2 GB). The bytes live in the
bucket, named by their SHA-256. Claude reads a skill over the MCP endpoint only when a task needs
it, one file or one part of a file at a time. A new version is an **update request**: it is held
to the standard checks when it arrives and waits until the owner publishes it. One click publishes
every waiting request that nothing blocks.

The full design is `docs/designs/skills-library.md`. This README is the map.

**"App global skills"** is the owner's name for this library (19 Dec 2026). It is shown on the
screens and in what Claude is told; the storage prefixes, collections, routes and tool names keep
their `skills` names, because stored data and Claude's tools depend on them (design §12.1).

**How it differs from `.claude/skills/` in cloud docs** (`src/lib/docs/`): those are small text
skills that belong to ONE project and are mirrored into its repository. The library is for the
whole workspace, takes any file type and any size, and is installed per computer or read on demand.

## The one rule to know

A skill is instructions Claude follows in every project and on every device. So a token (Claude
itself, or a computer running `phd skills push` or `phd skills sync <name>`) and a team member may **send an update request**;
only the workspace's **owner**, signed in at the dashboard, **publishes** one (`publishesAtOnce`
in the contract; `ownerCaller` in `http.ts` on the routes; `requireOwner` in `service.ts` behind
them). A token the owner made is not the owner. Claude and the devices are only ever given the
published version.

**The standard checks** (`standardChecks` in the contract) are what a request is held to and what
the owner is shown, every line passed or to look at: SKILL.md (refused without a name and a
description), tools, hooks, commands on load, secrets (these four keep a version out of "Update
all"), scripts, index, links to files that are not in the skill (`missingLinks` in `content.ts`),
and a note saying what changed. Claude is given the same list before it sends (`SKILL_PROTOCOL` in
`layout.ts`); a test holds the two lists to each other.

## Files

| File | What it does | Who imports it |
|------|--------------|----------------|
| `contract.ts` | **The contract.** Every limit (`SKILL_LIMITS`), every stored and wire shape (`SkillDoc`, `SkillVersionDoc`, `SkillManifest`, `SkillSummary`, upload and sync bodies), every error code with its status and a plain message (`SkillError`), and the pure rules: `checkSkillName`, `checkSkillPath`, `ingestSkip`, `wrapperFolder`, `isTextPath`, `checkManifestFiles`, `canonicalManifest`, `diffFiles`, the bucket keys, `hasLoadCommand`, `publishesAtOnce`. Imports nothing. | everything in this folder; the routes; the UI (`src/components/skills/`); the tests |
| `zip.ts` | A .zip reader and writer with no dependency. The reader trusts only the central directory and refuses everything a skill does not need: a password, ZIP64, a symbolic link, an absolute or `..` path, a name listed twice, two files that share data, a checksum or size that does not match. No `node:` import (the inflate function is passed in). | the import route, the package download, later the browser |
| `zipNode.ts` | The two `node:zlib` functions `zip.ts` is given on the server (inflate capped at the declared size). | server code that reads or writes a .zip |
| `content.ts` | Reads a `SKILL.md`: the front matter (`parseFrontMatter`), the rules of §4.2 with every reason at once (`checkSkillMd`), the review flags (`versionFlags`), the credential check (`looksSecret` — answers yes or no, never the match), and the index rule: `indexPath` (the top-level `index.md`, any letter case) and `lacksIndex` (a LARGE skill without one → the flag `noindex`, which notes and never blocks). No `node:` import. | the service, `forModel.ts`, later the browser |
| `layout.ts` | **The recommended layout** (design §12.2), with the owner's Next.js example: `SKILL.md`, `index.md` (every topic: topic, file, one line; the learning path; sources with dates), `topics/<topic>.md`, `learn/NN-<part>.md` (a guide for a non-developer, each part naming what it needs first). `SKILL_LAYOUT_TEXT` is how Claude is told it; `skillTemplate({ name, subject })` writes the files with `<placeholders>` — unchanged, its description is refused, so a template never becomes an empty skill. Pure. | the `write_skill` MCP prompt, `MISSING_SKILL`, **Download template** (`components/skills/SkillTemplate.tsx`, in the browser); tested in `test/skillsLayout.test.ts` |
| `refs.ts` | A skill **named in a prompt**: `skill:<name>`, what the `//` picker inserts (`skillRefText`). `skillRefsIn` finds every reference (a whole token, once each, at most 20); `skillsToLoad` writes the one block "Load these skills before you start": the skills the text names, those used in the project (`used.ts`) and those that fit its stack; published only, sorted by name, at most 8. `leftOut` says why a skill of the list is not among them. `withSkillUpdate` adds the sentence about updating a skill after part 3. Pure; browser and server share it. | `lib/promptTemplate.ts` (`composePrompt` → `phd_work_prompt`), `lib/briefing.ts`, `components/PromptTab.tsx` (the copy), `components/UsedSkillsPanel.tsx`, `components/skills/skillPicker.ts`; tested in `test/skillsRefs.test.ts` |
| `blobs.ts` | The bucket side: a file's bytes by SHA-256 (`hasBlob`, `readBlob` — the empty file is answered from memory, never stored) and a version's file list by digest (`putManifest`, `loadManifest`, `manifestDigest`). **A yes from `hasBlob` is also a claim**: a stored file older than `REUSE_FRESH_MS` (12 hours) is touched before the answer (`claimObject`), and an old file list is written again, so that the sweep of unused files can never remove something a writer has just decided to reuse. Never answer "it is already there" from a bare `stat` on a path that writes. `missingBlobs(files)` asks the same question for a whole file list, 16 look-ups at a time: what is not there yet, each content once, in list order; a look-up that fails is an error, never a yes. | the service, uploads, reads |
| `service.ts` | **The rules.** `finalizeVersion` is the one way a version comes to exist (SKILL.md check, review flags, quota, next sequence number, publish now or wait, prune). `publishVersion`, `rejectVersion`, `publishAll` (skips versions with a blocking flag), `patchSkill`, `deleteSkill`, `restoreSkill` are a person's decisions and refuse a token. `resolveVersion` is the gate every read goes through: a read-only caller only ever gets the published version. `listSkills`, `skillDetail`. | the routes, the MCP tools |
| `uploads.ts` | The upload session (design §3.1): `startUpload` answers with only the files the bucket lacks, `putPart` takes a file or one 8 MB part of one, `commitUpload` copies each staged file to a key nothing else can write, hashes THAT copy, and only then files it under its hash. `cancelUpload`, `sweepUploads` (housekeeping). A session belongs to the caller that opened it. | the upload routes, housekeeping |
| `ingest.ts` | The two small ways in: `importZip` (two passes — hash and check everything, then store what is missing, so a refused .zip leaves nothing behind) and `putText` (text files from Claude or the editor; `merge` starts from the newest version). | the import and text routes, the MCP tool |
| `clientUpload.ts` | The BROWSER's half of the upload session: `planFolder` (which dropped files are the skill, what is left out, what is wrong with `SKILL.md` — before anything is sent) and `uploadSkill` (hash every file, announce the list, send only what the library lacks — in 8 MB parts through the app, or to a signed bucket address with a silent fallback — commit, resend once on `incomplete`, delete the session on failure or cancel). No `node:` import and no DOM beyond `Blob`, `fetch`, `AbortSignal`. | `components/skills/AddSkill.tsx`; `test/skillsClientUpload.test.ts` runs it against the real route handlers |
| `sha256.ts` | SHA-256 of a file without holding it in memory (`Sha256`, `sha256OfBlob`): piece by piece in plain TypeScript, with the browser's `crypto.subtle` as a faster path for a small file when the page has it (it does not on plain http from another machine). | `clientUpload.ts` |
| `read.ts` | Reading (design §5), every function through `resolveVersion`: `skillManifest`, `findFile` + `parseRange` (for the bytes route), `readSkillText` (by line, at most 2,000 lines / 60,000 characters, continued by byte offset), `searchSkill` (plain text, 50 hits, 20 MB scanned), `skillDiff` (paths only), `skillPackage` (the .zip for claude.ai's "Upload skill"). | the read routes, the MCP tools |
| `http.ts` | What every route under `src/app/api/skills/**` shares, so no route decides these alone: `viewerOf` / `viewerFor` (what this caller may see — `?published=1` narrows anyone to published versions only), `isOwnerPerson` (the owner, signed in: never a token), `whoOf` / `whoFor` (a person or Claude, and whether they are the owner — a token, or `?ai=1`, makes it Claude's, which then waits for the owner), `ownerKey` (whose upload session), `ownerCaller` (403 `person_required` for a token, 403 `owner_required` for a team member), `skillRoute` (a `SkillError` becomes its own status and body), `notModified` (ETag). Tested end to end in `test/skillsRoutes.test.ts` |
| `forModel.ts` | The words Claude receives from the five MCP tools (design §5.2): `listForModel` (with `MISSING_SKILL` when nothing fits: say what is missing, offer to write it, research at official sources, check against the standard, send — the owner publishes), `commitForModel` (what the dashboard's own checks found, in the words the owner is shown), `skillForModel` (names the skill's `index.md` with the exact call before its files, or says to search a large skill that has none), `fileTextForModel`, `binaryFileForModel`, `commitForModel`; and `skillsBriefBlock`, the last block of the session start brief ("App global skills": published skills by name, those used in the project first, ≤ 1,200 characters, only in the room that is left). Pure functions. Every answer fits `MODEL_BUDGET` (56,000 characters), is cut at a line, and ends with the exact call that continues it. Tested in `test/skillsMcp.test.ts`, which also runs the tools through the real `/api/mcp` endpoint |
| `sync.ts` | What a computer has installed (design §7): `syncInstalls(deviceId, installed)` records the report in `skillInstalls` (replacing what was known, writing only what differs) and answers `{ updates, autoInstall, removed }`; `cleanInstalled` validates a report whole; `forgetDeviceInstalls` when a device is removed. | Only published versions are offered. The route decides which device the caller speaks for. Tested in `test/skillsSync.test.ts`. |
| `used.ts` | The skills Claude Code really used in a project's sessions, one document per project (`projectFacets/<id>/skillsUsed`): `usedSkills` reads the list, `noteUsedSkills` adds names and writes only when one is new, `setUsedSkill` takes a name off or puts it back. A name a person took off stays off when the skill is used again. | `lib/claude/sync.ts` (adds the names of the skills a transcript shows as loaded), the `projects/[id]/skills` route; tested in `test/skillsUsed.test.ts` |
| `gc.ts` | The library's part of the daily tidy-up (design §9), called by `runHousekeeping` in `lib/files.ts` and by nothing else: `sweepSkills` closes upload sessions past their hour (`sweepUploads`) and removes the rows of skills deleted longer ago than they can be restored (`purgeDeletedSkills`: version rows, install rows, then the skill's own row LAST, so the name stays taken until the rest is gone). Then `sweepSkillBytes` removes from the bucket what no version row names any more (file bytes, file lists, and what an upload left in staging when its row vanished). It reads every row first and removes NOTHING if any of that fails or if no version exists at all; it only removes keys of the library's exact shape, only through `deleteIfOlder` with a cutoff of one day before the run started, and for at most an hour after reading the rows. It works to a time budget and remembers where it stopped (`settings/skillsSweep`). Never throws; what went wrong is in the report's `error`. | `lib/files.ts` (housekeeping) |
| `pool.ts` | `eachLimit(items, n, fn)`: run over a list at most `n` at a time; the first failure stops new starts and is thrown. Imports nothing. | `blobs.ts`, `uploads.ts`, `gc.ts` |
| `README.md` | this map | — |

The safety of that removal rests on three things, and each has tests in `test/skillsGc.test.ts`: a writer refreshes what it reuses (`blobs.ts`), the sweep deletes with a second look (`ObjectStore.deleteIfOlder`), and the sweep refuses to act on a picture that is incomplete or more than an hour old. Change one of the four numbers (`REUSE_FRESH_MS`, the deploy's one-hour request cap, `SWEEP_MAX_MS`, `SWEEP_GRACE_MS`) only together with the others.

## The shared test vectors

`test/fixtures/skill-contract.json` holds the vectors for names, paths, what an import leaves out,
text detection, sort order, canonical manifests with their digests, and load-time commands.
`test/skillsContract.test.ts` runs them here; the agent's `test/skills-library.test.mjs` runs the
same file against its hand copy of the rules (`the-phd-engineer/lib/skillPaths.mjs`).

>>> WHY one file for both sides: a device and the server must compute the SAME digest for the same
folder. If they differed, every `phd skills push` would upload a "new version" of an unchanged skill.
Non-ASCII characters in the fixture are written as `\uXXXX`, so an editor cannot change them unseen.
