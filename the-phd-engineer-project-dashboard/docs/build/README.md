# docs/build — where the build stands, and how to resume it

This folder is the project's build memory. A new session that has nothing but this repository can
pick the work up from here. Keep it true: update it in the same push as any change of state.

**Last updated: 2026-12-15, 23:36 UTC.** The owner chose to keep building while the weekly usage
limit is nearly spent, so the session may stop at any point. Work now lands in small pushes, and this
file changes in the same push. Nothing described as "on main" below is anywhere else.

## The owner's instructions (their words, 15 Dec 2026)

1. "read the project and complete the project … make it perfect with max effort"
2. "any update always push and merge to main"
3. "do deep research and use the phd engineer skills mindset"
4. "ui should be world class, best in class, and natively support claude; user can store big skills
   in google cloud buckets and claude can call as per required; one click update updated skills"

Answers the owner has given:
- Installing the packages the dashboard's `package.json` lists, to build and test: **yes**.
  Nothing beyond that list is approved (see "Needs the owner's yes").
- A test browser to look at the screens: **yes**, but the build machine blocked browser downloads,
  so no screen has been looked at. Pages are checked by tests, types, lint and `next build` only.

## What is on `main`

| Commit | What |
|---|---|
| `c94b6b3` | The state the build started from. |
| `ab81280` | Skills library, group S0: the design (`docs/designs/skills-library.md`), the shared contract (`src/lib/skills/contract.ts`), its test vectors (`test/fixtures/skill-contract.json`), 31 tests (`test/skillsContract.test.ts`), the folder README, one ROADMAP line. |
| `5f6d199` | This folder and the root `CLAUDE.md`. Documentation only. |
| `1e77c1b` | Skills library, first half of group S1: the object store can now handle files it never holds whole. Eight new methods on `ObjectStore` (`stat`, `getRange`, `openRead`, `putStream`, `copy`, `compose`, `signedPutUrl`, `signedGetUrl`) in both adapters, the three `skills/…` prefixes in `bucketLayout.ts`, the signed-URL prefix guard in `objectKey.ts`, and 31 more tests in `test/objects.test.ts`. |
| `590f566` | Skills library: the rest of S1 (the four collections in `collections.ts`, `config.skills` from `PHD_SKILLS_MAX_MB` / `PHD_SKILLS_QUOTA_MB`, the TTL entry in `deploy/firestore.indexes.json`) and the first two files of S2: `src/lib/skills/zip.ts` + `zipNode.ts` (a .zip reader and writer with no dependency) and `content.ts` (the SKILL.md rules, review flags, credential check). 16 tests in `test/skillsZip.test.ts` and `test/skillsContent.test.ts`. The .zip code was also checked by hand against Python's `zipfile` and `unzip -t`, in both directions. |
| `dbb6268` | Skills library, S2: `src/lib/skills/blobs.ts` (bytes by SHA-256, file lists by digest) and `service.ts` (the rules: one way a version comes to exist, only a person publishes, a read-only caller sees only published versions, "update all" skips versions that need a look, soft delete and restore, pruning past 50, the quota), the `skills` live area in `live.ts`, and 12 tests in `test/skillsService.test.ts`. |
| `92a397b` | Skills library, S2: `uploads.ts` (upload sessions: start, parts, commit with the server's own size and SHA-256 check, cancel, expiry, ten per caller) and `ingest.ts` (a .zip in one request; text files with merge or replace), `readBytes` in `src/lib/api.ts`, and 7 tests in `test/skillsUploads.test.ts`. No route calls them yet. |
| `767802c` | Skills library, S2: `read.ts` (file list, one file, text by line with a byte offset to continue, search, diff, the .zip download) and 5 tests in `test/skillsRead.test.ts`. No route calls it yet. |
| `2faf25f` | Skills library, S2: the 17 routes under `src/app/api/skills/**` (list, detail, file list with ETag, one file with Range, text by line, search, diff, .zip download, upload sessions, .zip import, text save, publish, publish-all, reject, restore, settings, delete), their shared helper `src/lib/skills/http.ts`, the two upload addresses in `policy.ts` + `server/bodyGuard.cjs`, the reserved names `APP_SKILL_NAMES` in the contract, and 9 end-to-end tests in `test/skillsRoutes.test.ts`. |
| `d441100` | Skills library, S3 (tools): the five MCP tools in `src/app/api/mcp/tools.ts` (`phd_list_skills`, `phd_get_skill`, `phd_read_skill_file`, `phd_search_skill` read; `phd_publish_skill` write), the words they return (`src/lib/skills/forModel.ts`), one line in `MCP_INSTRUCTIONS`, the guide's tool list, and two narrowing flags on the routes: `?published=1` (`viewerFor`) and `?ai=1` (`whoFor`). 6 tests in `test/skillsMcp.test.ts`. The start-brief block is NOT built yet. |
| `01c0ffe` | Skills library, S5 (screens, first part): `/skills` (`src/app/skills/page.tsx`: list, search, tag and "waiting" filters, the banner with the one-click **Update all**, **Add skill** from a `.zip`, **Deleted** with Restore) and `/skills/[name]` (rendered `SKILL.md` without front matter or images, "Use it", files as downloads, versions with Publish / Reject / go back, devices, settings); the client parts and the shared wording in `src/components/skills/` (`skillView.ts`, `UpdatesBanner.tsx`, `AddSkill.tsx`, `SkillActions.tsx`, README); **Skills** in the navigation; `.notice-action` / `.notice-accent` in `globals.css`; `listSkills` answers `state=deleted` and `totals.deleted` for a person who may publish; `test/skillsView.test.ts` (11 tests) |
| `bdc11bb` | Skills library, S3 (brief): the session start brief ends with "Skills in the cloud library" — the published skills by name with the first 100 characters of each description, at most 1,200 characters and only in the room the brief has left (`skillsBriefBlock` in `src/lib/skills/forModel.ts`, called from `src/lib/agentBriefing.ts`); 3 tests in `test/skillsMcp.test.ts` |
| `2d70cf0` | Skills library, device sync (server half of S4): `POST /api/skills/sync` (`src/app/api/skills/sync/route.ts`, `src/lib/skills/sync.ts`) — a device reports what it has installed and is answered `{ updates, autoInstall, removed }`; rows in `skillInstalls` with id `<deviceId>.<name>.<scope>`, written only when they differ; read permission is enough; a device reports for itself only (`speaksFor`); only published versions are offered; removing a device forgets its installs (`src/lib/devices.ts`); `test/skillsSync.test.ts` (10 tests) |
| `0d47970` | Skills library, `phd skills` on a computer (agent half of S4, first part): in `../the-phd-engineer` — `lib/skillPaths.mjs` (the agent's own copy of the name, path and manifest rules, proven against `test/fixtures/skill-contract.json`), `lib/skillsLibrary.mjs` (install / update / remove with the `.phd-skill.json` marker, staging folder, SHA-256 check while downloading, no write or delete through a symbolic link, `published=1` on every read, the report to `POST /api/skills/sync`), `lib/commands/skills.mjs` (`list`, `install`, `update [--check]`, `remove`, `status`; `--project`, `--lite` / `--full`, `--force`), dispatch and help in `bin/cli.mjs`, the skills routes in `test/helpers/fake-dashboard.mjs`, 14 tests in `test/skills-library.test.mjs`. Dashboard: the "On a computer" line under "Use it" on `/skills/[name]` |
| `96391e7` | Skills library, the update at session start (agent half of S4, second part): `lib/hooks.mjs` — SessionStart posts the installed list to `/api/skills/sync` beside the brief request (never ahead of it; the answer is waited for at most 0.8 s after the brief is in) and starts the detached worker (`kind: "skills"`) only when something is behind; the `start` worker of a new machine does the same after registering. `autoUpdate` in `lib/skillsLibrary.mjs` is that unattended run: no `--force`, nothing removed, a skill the person removed by hand (`skillsDeclined` in the agent's config) is not installed again. `phd skills auto [on\|off]` (config `skillsAuto`); `phd skills status` shows the setting, what the last unattended run did and what it left alone (`state.skillsRun`). **Two correctness changes in `applySkill`:** a new install is built whole in the staging folder, marker included, and renamed into place once; and an update that was cut short between its first file and its marker now finishes on the next run — a file that already holds the next version's bytes is no longer read as the person's edit (before this, one interrupted update blocked that skill until `--force`). `test/skills-auto.test.mjs` (9 tests), the fake dashboard works out `/api/skills/sync` like the real one. The skill page's "On a computer" text now says so |
| `2b2cec1` | Skills library, sending a skill up from a computer (agent half of S4, third part): `phd skills push <folder> [--name] [--note] [--check]` — new `lib/skillsPush.mjs` (`readFolder`, `pushName`, `pushSkill`), `ingestSkip` in `lib/skillPaths.mjs`, a raw `bytes` body in `lib/api.mjs`, the `push` subcommand, the fake dashboard's upload routes and stand-in bucket, `test/skills-push.test.mjs` (13 tests). No dashboard code changed: the server half was already on main |
| `2a5619d` | Skills library, one large file on demand (agent half of S4, last part): `phd skills fetch <name> [<path>…] [--project] [--force]` — `fetchFiles` in `lib/skillsLibrary.mjs`, a `kept` list in the marker that `readMarker` and `applySkill` honour (a fetched file stays and is kept current by updates), the `fetch` subcommand, `test/skills-fetch.test.mjs` (6 tests). No dashboard code changed |
| `dd9c5b7` | Skills library, S5 (screens, second part): **Add skill takes a dropped or chosen folder of any size.** `src/lib/skills/clientUpload.ts` (`planFolder`, `uploadSkill`, `UploadError`, `showPath`) and `src/lib/skills/sha256.ts` (`Sha256`, `sha256OfBlob`) are the browser's half of the upload session and import nothing from Node or the page; `src/components/skills/readDrop.ts` reads a drop or `<input webkitdirectory>`; `AddSkill.tsx` shows the plan (name, files, size, what is left out), every reason a folder is refused, progress (a `.meter` `<progress>` in `globals.css`) and **Cancel upload**. A `.zip` is still one request (≤ 32 MB); a larger one is told to drop the unzipped folder. `test/skillsClientUpload.test.ts` (11 tests) runs the browser code against the real route handlers |
| `aee3b6c` | **Every skill this repository ships now fits Claude's limits and is accepted by the Skills library.** Found: 59 of the 69 shipped `SKILL.md` files were refused by the library's own `checkSkillMd` (59 descriptions over 1,024 characters, the longest 1,618; 11 with `<` or `>`, such as `Arc<Mutex<T>>`). Agent: `lib/skillDescription.mjs` (`descriptionProblems`, `fitDescription`, `fitSkillMd`, `wrapFolded`), `scripts/description-edits.mjs` (hand edits for 20 skills), `scripts/sync-skills.mjs` now fits every bundled copy as it mirrors it (the mirrored families are deleted and copied again from `~/.claude/skills` on each run, so a hand edit to a copy would not survive; the originals are never touched) and names what it could not fit; the 58 mirrored descriptions and the agent's own `SKILL.md` description rewritten (description blocks only, checked file by file); `test/skill-description.test.mjs` (13 tests). Dashboard: `test/skillsBundled.test.ts` (2 tests) runs the library's own reader and rules over every shipped skill. **For the owner:** the originals in `~/.claude/skills` on their machine are still over the limit; the bundle is fitted automatically at each `npm run sync-skills`, and shortening the originals is the lasting fix. |
| `6d977cd` | Skills library, daily clean-up, first part (S2's last file): **`src/lib/skills/gc.ts`** — `sweepSkills` (never throws) closes upload sessions past their hour and removes the rows of skills deleted more than 30 days and one hour ago (`purgeDeletedSkills`: version rows, install rows, the skill row last; each skill re-read just before; walked by id cursor). Wired into `runHousekeeping` (`src/lib/files.ts`; `HousekeepingReport.skills`), the cron route answers 500 when the skills half did not finish, `GET /api/files/settings` passes `lastRun.skills`, and Settings > Files says what the last run cleared. `sweepUploads` now counts a session only when it really closed and reports one that did not (without its id). `test/skillsGc.test.ts` (9 tests). **Not in this commit: removing BYTES** (`skills/blobs/`, `skills/manifests/`, orphaned `skills/staging/` objects whose row Firestore's TTL already removed) |
| `7086d30` | The object store's two safety methods for the sweep of unused files: **`touch(key)`** and **`deleteIfOlder(key, before)`** on `ObjectStore` (`src/lib/store/types.ts`), both adapters and the lazy handle in `index.ts`. Filesystem: `utimes`; and move aside (atomic rename), judge the moved file, put back with `link` so a newer object at the key is never replaced. Cloud Storage: a metadata-only update; and a delete that carries `ifGenerationMatch` + `ifMetagenerationMatch` from the look (412 or 404 → false; a missing `updated` / generation is an error, never "old"). `test/objects.test.ts`: 3 conformance tests (run on both adapters) + 3 filesystem race tests. **Nothing calls the two methods yet** — the next commits are: writers refresh what they reuse (`finalizeVersion`, `putManifest`), then the sweep itself |
| `db46399` | Skills library, ahead of the sweep: **a writer refreshes what it reuses** (`src/lib/skills/blobs.ts`). `REUSE_FRESH_MS` (12 h), `claimObject(store, key, size)` (there, the right size, and young or just touched; false when the touch finds nothing), `hasBlob` now claims through it (all 7 callers are writer paths: `ingest.ts`, `finalizeVersion`, `startUpload`, `putPart`, `promote`, `commitUpload`), and `putManifest` writes an old file list again. 4 new tests in `test/skillsGc.test.ts`. **`touch` is now called; `deleteIfOlder` still is not** — the next commit is the sweep itself in `gc.ts` |
| `b3756f3` | Skills library, **the removal of unused files from the bucket** (the last piece of S2): `sweepSkillBytes` in `src/lib/skills/gc.ts`, called by `sweepSkills` after the upload sweep and the purge. It reads every version row and file list first and removes nothing when any of that fails, when a row names no list, or when no version exists at all; it removes only keys of the library's exact shape, only through `deleteIfOlder` with a cutoff one day before the run started, only for an hour after reading the rows; staged files go only when their upload row is gone. A full listing is split by the next character of the name; one run spends two minutes and saves where it stopped in `settings/skillsSweep`. `src/lib/skills/pool.ts` (`eachLimit`). The report gains `files`, `bytes`, `sweep`; Settings > Files says how many unused files were removed; one `skill.sweep` audit line per run that removed something. `finalizeVersion` now tolerates a missing file list for version rows under a name with NO skill row (an interrupted first upload), and only for those. 13 new tests in `test/skillsGc.test.ts` (26 in all) |
| `9c8b252` | Skills library, **a large skill's files are checked 16 at a time instead of one by one**: `missingBlobs(files)` in `src/lib/skills/blobs.ts` (each content once, in list order, the empty file never looked up, every file it does not return claimed like a yes from `hasBlob`, a failed look-up is an error). Used by `startUpload`, `commitUpload` (which then moves staged files in 4 at a time) and `finalizeVersion`, which now names EVERY missing file in its `incomplete` answer (up to 500) instead of the first. 4 new tests in `test/skillsGc.test.ts` (30 in all) |
| `bce988e` | Skills library, S5 (screens, third part): **the file browser and the change view on a skill's page.** `src/components/skills/fileView.ts` (pure, tested: `buildTree`, `treeRows`, `openAtStart`, `firstFile`, `treeKey`, `textHref`, `joinText`, `lineDiff`, `revealHidden`) and `src/components/skills/FileBrowser.tsx` (draws it). `/skills/[name]` now shows **Files** as a folder tree with the chosen file's text beside it, read in parts with **Show more**; a version that is not the published one is compared with it (`skillDiff`, called by the page): added, changed and removed files are marked, the folders on the way to them are open, and a changed text file shows its lines changed. Characters a screen does not draw (zero-width, "tag", direction overrides) are written out like `<U+202E>` in both views. Styles: the `.files`, `.tree-*`, `.code-*`, `.diff-*` block in `src/app/globals.css`. Tests: `test/skillsFileView.test.ts` (41) |
| `ce07f2d` | Skills library, S6 (deploy, first part): **the deploy script sets the bucket up for big skill files.** `deploy/deploy.sh`: step 1 turns on `iamcredentials.googleapis.com` in a call of its own; step 4 grants `roles/iam.serviceAccountTokenCreator` ON the service account TO itself (never on the project); new `bucket_upload_settings` (helpers `bucket_plan`, `service_object_prefix`) adds one lifecycle rule (Delete, age 1, `matchesPrefix` the staging folder, only to a bucket with no rules of its own — otherwise the rule is printed and nothing is changed) and one CORS entry (PUT, the https origin of the public address, headers `Content-Type` + `x-goog-content-length-range`, existing entries kept in front), reads the bucket back before saying "set", and is a warning — never a stop — when refused. It runs after `self_check` in `all` and `finish`, and alone as the new step `uploads`. `retry` no longer sleeps under the tests' `PHD_TEST_WAIT_SECONDS=0`. `test/secDeploy2Harness.ts`: the stand-in gcloud knows `iam service-accounts add-iam-policy-binding` and `storage buckets update` (refuses a settings file of the wrong shape; keeps what it accepts in its state), with four new failure switches. `test/secDeployUploads.test.ts` (12 tests). Words: `deploy/README.md` (new section "Big skill files"), design §9, `ROADMAP.md`. Flags and formats checked at Google's documentation on the day (CORS file = a list; lifecycle file = `{"rule": [...]}`; preflight headers must be listed in `responseHeader`; an attached service account must hold Token Creator to sign as itself). |
| this commit | Skills library, S6 (deploy, second part): **Settings → Cloud says whether big files can go straight to the bucket.** `src/lib/cloudStatus.ts`: new `signingCheck(objects, emulator)` asks the store to sign one upload address (`skills/staging/selfcheck/probe`, 1 byte, 60 s), throws it away and returns a check with id `signing`, label "Big files": `ok`, or `warn` with the fix (run the deploy again; it turns on the IAM Credentials API and lets the service account sign as itself). Never `fail`, so `ok` of the whole status and the deploy's self-check are not affected; returns null (no line) for files on disk and on an emulator; `cloudStatus()` calls it only when the write-and-read of a file worked. No UI change: `SettingsView.tsx` draws checks from their label, detail and fix. Test added to `test/deploy.test.ts`. Docs: `deploy/README.md` (Checking a deployment; Big skill files), design §9, `src/lib/README.md`. |

Checks at `c94b6b3` (before any change): dashboard `npm test` 436 tests — 410 pass, 0 fail, 26 skipped
(they need emulators); agent `npm test` 170 pass; `npx tsc --noEmit` clean; `npx eslint` 0 errors,
14 warnings; `npx next build` succeeded.
Checks at `ab81280`: dashboard `npm test` 467 tests — 441 pass, 0 fail, 26 skipped; `tsc` clean;
`eslint` 0 errors, 14 warnings. (`next build` and the agent tests were not re-run: no route, page or
agent file changed.)
Checks at the S1 store commit: dashboard `npm test` 498 tests — 452 pass, 0 fail, 46 skipped; `tsc`
clean; `eslint` 0 errors, 14 warnings. **The Cloud Storage half of the new methods has not been run:**
its tests need the storage emulator (`STORAGE_EMULATOR_HOST`), which is not on the build machine, so
20 of the 46 skips are the new methods on Cloud Storage. The filesystem half passes all of them.
Checks at the zip and SKILL.md commit: 514 tests — 468 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` 0
errors, 14 warnings.
Run `test/objects.test.ts` against fake-gcs-server, and try a signed upload against a real bucket,
before trusting the cloud path.
Checks at the service commit: 526 tests — 480 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` 0 errors,
14 warnings.
Checks at the uploads commit: 533 tests — 487 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` 0 errors,
14 warnings.
Checks at the read commit: 538 tests — 492 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` 0 errors, 14 warnings.

Checks at the routes commit: 547 tests — 501 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` clean on
the touched files; `next build` succeeded and lists all 17 skills routes (first full build since `c94b6b3`).

Checks at the MCP tools commit: 553 tests — 507 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` clean on
the touched files.

Checks at the screens commit: 564 tests — 518 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` clean on
the touched files; `next build` succeeded and lists `/skills` and `/skills/[name]`. The built app was
also started locally (`next start`, memory database, files on disk, no sign-in) and asked over HTTP:
a `.zip` import published v1; a second `.zip` with `allowed-tools` waited and the pages said "Needs
review" and "Look at this before publishing"; a waiting version without a flag showed the one-click
button and `POST /api/skills/publish-all` published it; reject, delete, **Deleted (1)**, restore and
the `.zip` download all answered as designed; an image in `SKILL.md` left no `<img>` and no address
in the page. **Nobody has LOOKED at these pages:** no browser can be installed on the build machine,
so spacing, wrapping and the phone layout are unchecked by eye.

Checks at the brief commit: 567 tests — 521 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` clean on the
touched files. (`next build` not re-run: no route or page changed.)

Checks at the sync commit: 577 tests — 531 pass, 0 fail, 46 skipped; `tsc` clean; `eslint` clean on the
touched files. (`next build` not re-run since the screens commit; one route was added.)
Checks at the `phd skills` commit: agent `npm test` 184 tests — 184 pass, 0 fail (14 new); dashboard `tsc` clean, `npx next build` succeeded (18 skills routes, `/skills`, `/skills/[name]`); the dashboard's `npm test` was not re-run (one line of a page changed). **Run for real, not only against the fake:** the built dashboard was started locally (memory database, folder storage), a skill was imported, and the agent's `phd skills list / install / update --check / update / status / remove` and a `--project --lite` install were run against it with an API token: the digest the agent computed equalled the dashboard's, a 300 KB file arrived byte-identical, the Skills page said "1 device behind" after a second version was published and stopped saying so after `phd skills update`.

Checks at the session-start commit: agent `npm test` 193 tests — 193 pass, 0 fail (9 new). Each protection was broken on purpose once to see its test fail (the unattended run using `--force`; the worker starting when nothing is behind; half-applied files counted as edits) and then restored. Dashboard: `tsc` clean and `eslint` clean on the one page whose text changed; its `npm test` and `next build` were not re-run (no code changed). Not run against the real dashboard this time — the fake's `/api/skills/sync` follows the same rule as `src/lib/skills/sync.ts`, and the routes it calls are the ones the previous commit ran for real.

Checks at the push commit: agent `npm test` 206 tests — 206 pass, 0 fail (13 new). Four protections were broken on purpose once each to see a test fail (the bearer sent to the bucket address; a symbolic link followed; a signed address with a login in it trusted; every file sent again instead of only the missing ones). Run for real against this dashboard started locally (memory database, files on disk): a folder with a 20 MB file went up in three parts, `.git`, `.env` and a symbolic link were left out, the version waited, was published, installed back with `phd skills install` and compared equal byte for byte; a second push sent the one changed file (26 B); a third sent nothing. **Not run:** the signed-address path against real Cloud Storage (only against the fake's stand-in), and the dashboard's own `npm test` / `next build` (no dashboard code changed).

Checks at the fetch commit: agent `npm test` 212 tests — 212 pass, 0 fail (6 new). Four protections were broken on purpose once each to see a test fail (an update forgetting a fetched file; a file added to a copy of another version; the person's own file replaced without `--force`; a link on the way followed). **Not run** against the real dashboard (the routes it uses, `manifest` and `file`, are the ones `install` uses and were run for real at the `phd skills` commit).

Checks at the folder-upload commit: dashboard `npm test` 588 tests — 542 pass, 0 fail, 46 skipped (11 new); `tsc` clean; `eslint` 0 errors (13 warnings, none in the new files); `npx next build` succeeded. Five protections were broken on purpose once each to see a test fail (the session cookie sent to the bucket; any header from the server's answer passed on to the bucket; the session not deleted after a failure; no resend after `incomplete`; a part one byte too long). **Run for real over HTTP:** the built dashboard was started on this machine (memory database, files on disk) and `planFolder` + `uploadSkill` were run from Node against it — a folder with a 20 MB random file was published as v1 (3 files sent, `.env` left out), the served file was byte-identical, a second upload with one changed file sent 1 file of 4 bytes, and a third sent nothing; the server log held no error. **Not run:** a real browser (no test browser can be installed on the build machine, so `readDrop.ts`, the dialog's look and the drag-and-drop itself are unverified by eye), and an upload from a browser to a real Cloud Storage signed address (needs the bucket's CORS rule, §9 of the design — without it the code falls back to sending through the app).

Checks at the descriptions commit: agent `npm test` 225 tests — 225 pass, 0 fail (13 new); dashboard `npm test` 590 tests — 544 pass, 0 fail, 46 skipped (2 new); `tsc` clean. The fitter was first written as a throwaway script, then ported; the port, given each of the 68 original mirrored files, produced byte for byte the file now in the repo, and fitting a fitted file changes nothing. A YAML parser (PyYAML) and the library's own reader agree on all 69 descriptions. Ten things were broken on purpose once each to see a test fail (brackets inside code counted; the "distinct from" line dropped; list markers dropped; the sync not fitting; a hand edit applied once only; no collection shortening; the Use sentence cut; bytes counted for characters; angle brackets allowed; one shipped skill put back over the limit). Not checked: `scripts/sync-skills.mjs` against a real `~/.claude/skills` (there is none here; the test runs a copy against a made-up one).

Checks at the clean-up commit: `test/skillsGc.test.ts` 9 pass; fifteen protections were broken on purpose once each and each made a test fail (no margin; an unreadable date taken for old; no second read; the skill row removed first; version rows kept; install rows kept; only the first page walked; the restore window ignored; one failure stopping the rest; no audit line; not wired into housekeeping; open sessions closed too; a failed close counted; a failed close not reported; the cron route ignoring the skills error). Dashboard `npm test` 599 tests — 553 pass, 0 fail, 46 skipped (9 new); `tsc` clean; `eslint` clean on the changed files; `npx next build` succeeded. Not run: the clean-up against Firestore (the purge uses only `query` with an id cursor, `get`, `deleteWhere` and `delete`, which the document-store tests cover on the emulator when one is present).

Checks at the touch / deleteIfOlder commit: `test/objects.test.ts` 28 pass, 46 skipped (the Cloud Storage half; 6 of the skipped are new). Seven protections of the filesystem adapter were broken on purpose once each and each made a test fail (no second look after the move; the put-back replacing a newer object; a touch that changes nothing; the date ignored; a folder touched; the moved copy left behind; a bad date accepted). Dashboard `npm test` 611 tests — 559 pass, 0 fail, 52 skipped (12 new, 6 of them skipped); `tsc` clean; `eslint` 0 errors; `npx next build` succeeded. **The Cloud Storage `touch` and `deleteIfOlder` have never been executed** (no emulator here): they typecheck against `@google-cloud/storage` 9.0.0, and its source was read to confirm that `delete()` options become query parameters and that a failed precondition is a thrown 412.

Checks at the refresh-what-you-reuse commit: `test/skillsGc.test.ts` 13 pass (4 new). Eight protections were broken on purpose once each and each made a test fail (an old file reused without being touched; yes even when the touch found nothing; every reuse writes, young or not; the size not compared; an unreadable date taken for young; an old file list not rewritten; a young file list rewritten every time; `hasBlob` answering from a bare look). Dashboard `npm test` 615 tests — 563 pass, 0 fail, 52 skipped; `tsc` clean; `eslint` clean on the changed files; `npx next build` succeeded.

Checks at the unused-files commit: `test/skillsGc.test.ts` 26 pass (13 new). Twenty-four protections were broken on purpose once each and each made a test fail (no day of grace; a file or a file list a version names removed; an unreadable list skipped over; a row with no digest skipped over; a failed read of the rows carried past; an empty library swept; skills in the bin not counted as in use; an open upload's staged files removed; any name in staging removed; a list key or a blob key with a tail removed; a plain delete with no second look; deleting past the hour; a full listing taken for the whole; the budget ignored; the budget stopping the first part; the starting point not saved; the sweep not wired into housekeeping; no audit line; a lost file list forgiven for any skill, and one blocking a leftover name; the pool running everything at once, and starting more after a failure). Dashboard `npm test` 628 tests — 576 pass, 0 fail, 52 skipped; `tsc` clean; `eslint` 0 errors (13 warnings, none in the changed files); `npx next build` succeeded.

Checks at the check-many-at-once commit: `test/skillsGc.test.ts` 30 pass (4 new). Twelve protections were broken on purpose once each and each made a test fail (one look-up at a time again; every look-up at once; the same content looked up twice; the size left out of what makes two entries the same; the empty file looked up; an old file not claimed; a failed look-up counted as present; the answer inverted; a version created with files missing; only the first missing file named; a commit not moving staged files in; a commit counting a file that did not arrive). Dashboard `npm test` 632 tests — 580 pass, 0 fail, 52 skipped; `tsc` clean; `eslint` clean on `src/lib/skills` and the test; `npx next build` succeeded.

Checks at the file-browser commit: `test/skillsFileView.test.ts` 41 pass (all new). Forty-six rules were broken on purpose once each and each made a test fail (among them: `SKILL.md` not first; files before folders; the chain of single folders not joined; a removed file counted, or shown as removed while still there; a folder not marked when something inside changed; a closed folder showing its inside; unchanged folders opened; no cap on opened folders; the page opening on a picture, on a removed file before an added one, or on another file when `SKILL.md` changed; each arrow key going to the wrong row; a path not encoded in the address of a file's text; reading on from the first answer instead of the last; the last line break starting a line; added lines before removed ones; no limit on the line-up; the whole file kept as context; line numbers of the wrong side; a greedy match instead of the longest run; tag characters, direction overrides, isolates, the zero-width space or a lone carriage return not written out; a joiner or a tab written out). Two of them were missed by the first version of the tests, which were then fixed. Dashboard `npm test` 673 tests — 621 pass, 0 fail, 52 skipped; `tsc` clean; `eslint` clean on `src/components/skills`, `src/app/skills` and the test; `npx next build` succeeded. **Run against the built app** (`next start`, memory database, files on disk): a skill with two versions, `/skills/<name>` and `/skills/<name>?v=1` fetched — the tree rows, the change marks ("Against v2: 1 added, 1 changed, 1 removed"), the file opened first and the text and diff routes at the addresses the page builds all came out as designed. **Not seen in a browser:** the arrow keys, Show more, the Changes / File switch and how the two views look.

Checks at the deploy-for-big-files commit: `test/secDeployUploads.test.ts` 12 pass (all new); the older deploy tests (`secDeploy`, `secDeploy2`, `deploy`) 35 pass. Forty protections of the script were broken on purpose, one at a time (the grant moved to the project, the rule widened or given no prefix or age 0, the owner's lifecycle rules sent back, the owner's CORS entries dropped, a header or the method or the origin left out of the comparison, http allowed, the path or the default port kept in the origin, the bucket not checked first, the read-back removed, a refusal made a stop, the prefix ignored, the step left out of `finish` or put before the self-check or added to `status`, the help cut short or too long, and more): 37 were caught at once, 3 were missed, the tests were tightened, and all 40 are caught now. `npx tsc --noEmit` and eslint on the changed tests are clean; dashboard `npm test`: 685 tests, 633 pass, 0 fail, 52 skipped (the same emulator-only tests as before). `bash -n deploy/deploy.sh` is clean; no shellcheck on this machine. Not run: anything against Google Cloud (see `deploy/README.md`, Known limits).

Checks at the signing-check commit: `test/deploy.test.ts` 7 pass (1 new). Eight protections of `signingCheck` were broken on purpose, one at a time (a failure instead of a warning; asked on an emulator; asked for files on disk; signed for an hour; signed for any size; no fix given; the error not shown; fine when it cannot sign) and a test failed each time. `npx tsc --noEmit` clean, eslint clean on the two files, `npx next build` clean. Dashboard `npm test`: 686 tests — 634 pass, 0 fail, 52 skipped (the adapter tests that need emulators). Not run: the check against real Cloud Storage — whether a real refusal comes back as "cannot sign" is from reading the adapter, not from a run.

## What was in progress, and what was lost

Twelve builders were started at about 18:35 UTC, each in its own git worktree on its own branch,
each from one of the briefs in [`briefs/`](briefs/). The account's five-hour usage limit stopped
all twelve within about ten minutes. **None of them had written or committed anything**: every
worktree was checked afterwards and was identical to `ab81280`. So no code was lost — only their
reading. No branch other than `main` exists on GitHub.

**Lesson for the next session:** twelve builders at once, at the highest effort setting, used the
whole five-hour allowance in minutes and produced nothing. Run two or three at a time, at the
normal effort setting, smallest pieces first, and merge and push after each one finishes.

## What is left (not built unless the State column says so)

Roadmap "In progress" (each has a reviewed design in `docs/designs/`, with a build split and
"Critic notes" or "Verifier notes" at its end that override its body):

| Work | Design | Brief ready | State |
|---|---|---|---|
| Skills library: store seam (S1) | `skills-library.md` §2 | `briefs/skills-backend.md` | **built** (Cloud Storage half not run — see the checks above) |
| Skills library: backend and routes (S2) | `skills-library.md` §3–§6, §9 | `briefs/skills-backend.md` | `zip.ts`, `zipNode.ts`, `content.ts`, `blobs.ts`, `service.ts`, `uploads.ts`, `ingest.ts`, `read.ts`, `http.ts` and all 17 routes under `src/app/api/skills/**` **built and tested** (the `skills` live area and the two upload paths too). `gc.ts` and the housekeeping call are **built**, rows (upload sessions, skills deleted over 30 days ago) and bytes (`sweepSkillBytes`). **Nothing is left to build in S2.** Never run against real Cloud Storage: `touch`, `deleteIfOlder` and a listing of more than one page there. **How the sweep stays safe, do not undo:** a blob is deleted only when no version row of any skill row (soft-deleted ones included) names it AND it is older than 24 hours; and every writer that reuses an existing blob instead of storing it again first makes sure the blob is younger than 12 hours (**built**: `touch` on `ObjectStore`, `claimObject` / `hasBlob` / `putManifest` in `blobs.ts`), so a blob can never be swept between "it is already there" and the version row that names it. Re-check the age just before each delete (**built**: `deleteIfOlder` on `ObjectStore`). **The sweep as built:** live set = every version row of every skill row → each digest's manifest → its file hashes; if ANY of those reads fails or a named manifest is missing or unreadable, delete nothing and report it; candidates are only well-formed keys (`skills/blobs/<2 hex>/<64 hex>`, `skills/manifests/<64 hex>.json`) not in the live set, removed only through `deleteIfOlder(key, now − 24 h)`; `list` has no continuation, so a listing that comes back full is split by the next hex digit of the name; stop deleting one hour after the rows were read (`SWEEP_MAX_MS`), work to a time budget well inside the scheduler's 300 s, and keep a rotating shard cursor in `SETTINGS` so later shards are reached on later runs; also remove `skills/staging/<id>/` objects with no session row that are over a day old. The file checks in `startUpload`, `commitUpload` and `finalizeVersion` run 16 at a time (`missingBlobs`); `importZip` (one request, 32 MB at most) still checks one at a time |
| Skills library: MCP tools and brief block (S3) | `skills-library.md` §5.2 | `briefs/skills-backend.md` | **built and tested**: the five tools and the start-brief block. Nothing left in S3 |
| Skills library: `phd skills` on a computer (S4) | `skills-library.md` §7 | `briefs/skills-agent.md` | **built and tested:** the server half (`POST /api/skills/sync`) and, in the agent, `phd skills list / install / update [--check] / remove / status / auto [on\|off] / push / fetch` with `--project`, `--lite` / `--full`, `--force`, and the update a session start runs by itself (`lib/hooks.mjs`, `autoUpdate`). **Also built:** `phd skills push <folder>` (`lib/skillsPush.mjs`, the upload session's client). **Also built:** `phd skills fetch <name> [<path>…]` (`fetchFiles`; the marker's `kept` list). **Still to do:** `push --bundled` only (once the bundled stack guides exist). **RULES that stay:** every read sends `?published=1`; never write or delete through a symlink; a folder without `.phd-skill.json` is the user's own; a rule change goes into `test/fixtures/skill-contract.json` first, then into `contract.ts` and `lib/skillPaths.mjs`; the unattended run never forces, never removes, never re-installs what the person removed; preferences live in the agent's config, never in `state.json` (a cache that may be deleted) |
| Skills library: screens (S5) | `skills-library.md` §8 | no | **first and second part built** (see the screens commit and the folder-upload commit: Add skill takes a folder of any size through the upload session). **Third part built** (the file-browser commit: the file tree with a text preview, and the line-by-line change view against the published version). Still to do: a `.zip` over 32 MB unpacked in the browser (`zip.ts` is pure; inflate with `DecompressionStream`; then `uploadSkill`); comparing a file longer than one answer of the text route (today it is read with Show more, not compared). Local API calls from a script need `Origin` and `sec-fetch-site: same-origin` headers on an open dashboard, or they are answered 401 |
| Skills library: deploy and words (S6) | `skills-library.md` §9, §10 | partly | Deploy part built (see the table above). The Settings → Cloud check is built too. Still to do: the words — `ARCHITECTURE.md` (ADR-016 for the skills library), `README.md`, `../GUIDE.md`, `../the-phd-engineer/README.md`. |
| Stack guides: agent foundation (K0, AG1, S1) | `stacks.md` §9 | `briefs/stacks-foundation.md` | not started (R0 is already built) |
| Stack guides: the 31 guides (SG1–SG6) | `stacks.md` §6.4 | `briefs/sg-writers.md` | not started |
| Stack guides: dashboard (D1–D3) | `stacks.md` §9 | `briefs/stacks-dashboard.md` | not started |
| Stack guides: `phd skills which/check/…` (AG2), routers (SZ), docs (DX) | `stacks.md` §9 | no | after K0, AG1 and the guides |
| Code map: engine and extractor (CM1, CM2 with the regex extractor) | `code-map.md` §19 | `briefs/codemap.md` | not started |
| Code map: command, hooks, cloud copy, MCP, screens (CM3–CM6) | `code-map.md` §19 | no | after CM1, CM2 |
| Cloud docs (G1–G4; contract and paths are built) | `cloud-docs.md` §14 | no | not started |
| Deploys, CI/CD, git authentication | `deploy-ci-git.md` §9 | no | not started |
| Daily backup to Google Drive | `drive-backup.md` §9 | no | not started |
| Local data (SQLite and files) | `local-data.md` §5 | no | not started |
| Mac mini, one command | `macmini.md` §12 | no | not started |

Roadmap "Not done":
- Search across everything, plus a command palette — brief ready: `briefs/search.md`.
- A token that can see only one project — no brief yet.
- Publishing the agent to npm — can be prepared; the publish itself needs the owner's npm account.

The owner's interface ask ("world class", "natively support claude") beyond the above — planned,
no brief yet: an audit of every screen against `docs/ui-spec.md`; MCP upgrades (a `title` and
annotations on every tool, the newest protocol version, skills as resources, prompts); a Connect
page with steps per Claude client.

Last pass, after everything: ROADMAP, GUIDE, README, ARCHITECTURE (an ADR for the skills library),
the MCP tool counts in the docs.

## How the build was being run

- One integrator; builders work in parallel on disjoint files. Each builder gets its own worktree
  and branch (`git worktree add -b <name> <dir> main`), reads [`briefs/COMMON.md`](briefs/COMMON.md)
  and its own brief, commits locally and never pushes. The dashboard's `node_modules` is shared
  into a worktree by hard links (`cp -al`). Paths such as `/home/claude/wt/<name>` in the briefs
  are from the first build machine; use the new machine's paths.
- The integrator reviews each branch, merges it into `main`, runs the checks below, pushes with
  `git -c push.negotiate=true push origin main`, and reads the commit back from GitHub.
- Planned merge order for the first wave: skills-backend → stacks → the six guide branches (the
  web-frameworks one after stacks, because it deletes `programming/nextjs`) → stacks-dash → search →
  skills-agent → codemap. After the guides merge, run `npm run sync-stacks` in the dashboard and
  commit the generated files.
- Files several branches add to, merged by hand: `src/app/api/mcp/tools.ts` and `test/mcp.test.ts`
  (tool counts), `src/lib/agentBriefing.ts`, the agent's `package.json`, `bin/cli.mjs`.
- Checks before every push — dashboard: `npm test`, `npx tsc --noEmit`, `npx eslint`, and
  `npx next build` when a route, page or client component changed; agent: `npm test`.
- No pull requests: the owner asked for pushes merged straight to `main`.

## Decisions already made (do not redo them)

- Skills library: content-addressed blobs in the bucket; two pointers per skill (pending,
  published); **only a signed-in person publishes** — a token can only propose; files over 8 MB go
  straight to the bucket by a signed upload when the backend can sign. All of it is in the design.
- One `phd skills` command serves both the bundled guides and the cloud library:
  `phd skills install <name>` looks in the bundled skills first, then the library; `--library` and
  `--bundled` force one. `remove` only touches a folder marked `.phd-skill.json`; `uninstall` only
  one marked `.phd-bundled`.
- The agent's `SKILL.md` description is about 1,360 characters; the Agent Skills format allows
  1,024. It is to be shortened (in `briefs/stacks-foundation.md`), with a test.
- Code map: the regex extractor for every language first. Tree-sitter grammars are a download and
  wait for the owner's yes.

## Needs the owner's yes (not asked yet unless it says so)

- Any package or download beyond the dashboard's `package.json`: the tree-sitter grammars for the
  code map, a database driver or cloud SDK the local-data, deploy or backup designs may want, and
  the Firebase emulators (26 tests skip without them).
- Publishing the agent to npm.
- The two book PDFs at the repository root and the copies under `the-phd-engineer/books/`: this
  repository is public, and the books are under their publishers' copyright. Whether they stay is
  the owner's decision; nothing has been removed.

## Not verifiable from a build machine (say so in any report)

A real Google Cloud deploy; the Cloud Shell buttons; Google and GitHub sign-in; the hooks in a live
Claude Code session; Windows and macOS; and, without a browser, how any screen looks.

## Research leads (from 15 Dec 2026; check each at its official source before relying on it)

- Agent Skills: `name` and `description` front-matter rules; description at most 1,024 characters.
- MCP: newer protocol revisions than the three this server lists; tool `title` and annotations;
  a skills extension for servers was the least certain finding.
- Cloud Storage: V4 signed PUT with an exact `x-goog-content-length-range`; signing without a key
  file needs the service account to be allowed to sign as itself; compose takes 32 sources a call;
  only CRC32C and MD5 are kept, so SHA-256 is checked in the app.
- Zip import: read the central directory only; refuse encryption, ZIP64, links, `..` and absolute
  paths, duplicates; bound the inflated size.
