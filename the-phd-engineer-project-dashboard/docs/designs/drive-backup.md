# Daily backup of the whole PhD Engineer workspace to Google Drive, with restore — design

Status: **design only** (2026-12-14), except for the archive. Area: platform / backups.
*(27 Dec 2026: the layout `phd-backup/1` is built as one file that the owner downloads under **Settings → Backup**,
see ADR-021 and `src/lib/backup/`. One stream has one end, so `meta/complete.json` stands there instead of the catalog
and the signed `MANIFEST.json` of §3.6. That file is not encrypted, so the credentials are not in it, not even sealed:
they are in a second file behind a passphrase. The plan in the code is newer than the table in §3.7. The daily copy to
Google Drive is not built. The restore is, on a Mac mini, and works in another way than below: ADR-022.)*
Repositories: `the-phd-engineer-project-dashboard/` (the dashboard, `D/` in §9) and `the-phd-engineer/` (the `phd`
agent and the skill, `A/` in §9). Paths in §2–§8 are relative to the repository they belong to.

## 0. The design on one screen

- **Settings → Backups** (owner only): connect a Google account with the `drive.file` scope, save a
  **recovery key** (shown once), choose the time and how many to keep (default 14), turn it on. Status, size,
  a link to the folder in Google Drive, the last error, a history, **Back up now** and **Check a backup**.
- Every day after the chosen hour the workspace is exported **by the app itself** through its own storage seams:
  every Firestore table and collection that belongs in a backup (as NDJSON, paged by key, never all in memory),
  every object in every bucket folder, a catalog with counts, and a manifest with SHA-256 per file — packed as
  `tar.gz`, **encrypted with age** to the workspace's recovery key, and streamed to Google Drive with the
  **resumable upload protocol** (8 MiB chunks = 32 × 256 KiB) into one Drive folder per backup.
- The work runs in **slices** of at most 20 minutes, started by an **hourly Cloud Scheduler call** to
  `POST /api/cron/backup` (the existing cron secret) and, for **Back up now**, by the open Settings page. Progress is
  checkpointed in Firestore as **create-only records** (the run document itself, each slice lease, each part, and the
  catalog/README/MANIFEST of the finalize step), so a crash, a deploy, two instances or two schedulers can never
  corrupt a backup — at worst one part is redone.
- A backup is **complete** only when its `MANIFEST.json` (HMAC-authenticated with a key derived from the recovery
  key) is written. Retention runs **only after a backup succeeds**, and never touches anything it did not make.
- **Restore is a command**, `npm run restore-backup`, run from Cloud Shell (or any terminal with gcloud) with the
  operator's own credentials, **into an empty database** — a new project, a new Firestore database in the same
  project (blue/green), or the emulator. The documented source is the backup folder **downloaded from
  drive.google.com** (`--from <dir>`); reading Drive directly (`--from-drive`) is an optional shortcut. It verifies the
  MAC and every checksum before it writes, refuses
  unknown or excluded collections, and prints an after-restore checklist. `--verify-only` and `--extract` read a
  backup without writing anywhere. A weekly **server-side check** decrypts the newest backup end to end.
- Not in a backup, on purpose: sessions, API/device/OAuth tokens, invitations, OAuth client registrations,
  short-lived codes and counters, the Google connection and recovery key themselves. Sealed fields (stored git
  credentials) travel sealed: readable after a restore only under the same `PHD_SECRET` — detected and reported,
  never silent.
- Claude gets **`phd_backup_status`** (read), a one-line notice in the session brief when backups are failing, and
  a new top-level skill **`phd-workspace-backup`** (setup, health, restore runbook, the rule that the recovery key
  is a credential Claude never asks for, reads or prints). The agent gets **`phd backup`** (status).

---

## 1. Goal, and the user's words it answers

**The user's words (binding):** "google drive integration for daily backup".

| Word | What it binds |
|---|---|
| "google drive" | The destination is the person's **Google Drive** — not a second bucket, not another cloud. |
| "integration" | It is a feature of the dashboard: connected from the dashboard, run by it, visible in it. Not a shell script the person must schedule. |
| "daily" | Automatic, once a day, without anyone opening the app. |
| "backup" | A copy that can be **restored**. A backup nobody can restore is not one, so restore, verification and the key that unlocks it are part of the same request. |

**Why this is needed now.** Today `deploy/README.md` ("Backups") and the in-app Guide (`src/lib/guide.ts:239`) point at
Google Cloud's own features — Firestore scheduled backups, PITR, bucket versioning. All of them live **inside the same
Google Cloud project**: they do not survive a deleted project, a suspended billing account, a lost Google Cloud login,
or a mistaken `gcloud projects delete`. A copy in the person's Google Drive is outside that blast radius, is portable
to a new project or the emulator, and is something they can see.

**Goals**

1. A complete, encrypted, verifiable copy of the workspace (data + files) lands in Google Drive every day.
2. It keeps the last N copies (default 14) and nothing else; it never fills Drive silently.
3. A failure is visible: Settings → Backups, Settings → Cloud, a live toast, Claude's session brief, `phd backup`.
4. Restore works into a new project, a new database, or the emulator, and is tested end to end in CI against a fake
   Google Drive.
5. No secret is ever typed into a chat, printed, logged, committed, or put on a command line.
6. Safe on Cloud Run: bounded memory, bounded request time, any number of instances.

**Non-goals (v1)**: incremental/deduplicated backups; shared drives and the Google Picker; restoring from inside the
dashboard; backing up a different deployment's data; replacing Firestore PITR (it stays the recommended "undo the
last hour" tool — the two complement each other, §10 D2).

---

## 2. User-visible behaviour

### 2.1 Settings → Backups (new tab, owner only)

`src/components/SettingsView.tsx` gains `{ id: "backups", label: "Backups" }` after "Cloud". Like the Cloud tab, it is
left out when `GET /api/settings/backup` answers 401/403 (members never see it). The panel is
`src/components/backup/BackupsPanel.tsx`. It reads `GET /api/settings/backup` and re-reads it on live events of
area `settings` with `entityId: "backup"`. House components only (`Field`, `Dropdown`, `ConfirmButton`, `CopyButton`,
`StatusDot`, `Badge`, `RelativeTime`, `Dialog`, `Spinner`), no native `<select>`, no emoji, sentence case, the
copy rules of `docs/ui-spec.md` §6. The destination is always written **"Google Drive"** — the app already has an
unrelated in-app "Drive" (`/drive`).

The panel walks through five states. Each state is one `.panel` with a `.panel-header`; later states keep the earlier
facts as one muted line.

**A — Not set up on this deployment** (no `PHD_GDRIVE_CLIENT_ID` / `PHD_GDRIVE_CLIENT_SECRET`).

> **Google Drive backups** · Not set up
> Saves an encrypted copy of the whole workspace to a Google Drive every day. It needs a Google sign-in client on this
> deployment, set up once in Google Cloud:
> 1. Turn on the Google Drive API in project `acme-prod` (the next deploy does this for you).
> 2. Google Auth Platform → Audience: **External, In production** — or **Internal** on Google Workspace. *In "Testing",
>    Google stops the access after 7 days.* Data access: add `…/auth/drive.file` (Google lists it as non-sensitive, so no
>    sensitive-scope review is needed; Google may still ask for basic brand verification if you add a logo).
> 3. Clients → Create client → Web application. Authorized redirect URI: `https://…/api/settings/backup/google/callback` [Copy]
> 4. In your own terminal (it reads the secret from the keyboard; it is never shown or saved in history): [Copy]
>    `read -rs SECRET && printf '%s' "$SECRET" | gcloud secrets create phd-engineer-gdrive-oauth-secret --data-file=- --project acme-prod && unset SECRET`
> 5. Deploy again with the client id (not a secret): [Copy] `PHD_GDRIVE_CLIENT_ID=<client id> ./deploy/deploy.sh --project acme-prod --region asia-south1 --yes`
>
> You can use the same client as "Sign in with Google": add the second redirect URI to it.

The values come from the server (`setup` in §4.2); nothing secret is shown. Where each comes from: project =
`PHD_GCP_PROJECT`; secret name = `${K_SERVICE}-gdrive-oauth-secret` (Cloud Run sets `K_SERVICE`; the deploy names every
secret `<service>-…`); redirect URI = `publicOrigin()` + the callback path; **region** = parsed from a
`https://<service>-<number>.<region>.run.app` public URL when it has that shape, otherwise the commands show the
placeholder `<your region>`. (Cloud Run puts no region in the environment, and the server does not ask the metadata
server for it — no new outbound call for a hint.)

**Not available in the open local posture.** The Google callback is a cross-site navigation, which `guard()` in the
open local posture (same-origin browser trust, `src/lib/api.ts`) cannot accept. So backups need sign-in: hosted, or local
with `PHD_AUTH=required` (the Mac mini). In the open local posture the panel shows one line instead of state A: "Google
Drive backups need sign-in. Start the dashboard with PHD_AUTH=required." and every write route answers `409 needs_sign_in`.

**B — Set up, not connected.** Primary button **Connect Google Drive**. Hint under it: "Google asks to let this app
create files in your Drive and manage only those. It cannot see any other file." Clicking calls
`POST /api/settings/backup/google/start` and navigates to the URL it returns. Google's consent screen → back to
`/settings?tab=backups&drive=connected` (or `&drive=<error code>`, shown as one `.error-text` line: what happened + what
to do). On success the app creates the folder **"The PhD Engineer backups — <host>"** in the root of My Drive.

**C — Connected, no recovery key.** "Google account: sam@example.com · connected 14 Dec 2026". Step **Save the recovery
key**. Button **Create recovery key** → `POST /api/settings/backup/key` → the browser saves
`phd-backup-recovery-key-<host>-2026-12-14.txt` (a Blob download; the text is never put in the DOM or in storage) and
opens a `Dialog`:

> **Keep this file safe.** It is the only way to read your backups. Put it in a password manager or somewhere offline —
> not in the same Google Drive. It is shown once.
> To confirm you have it, choose the file: [Choose file]

The chosen file is read **in the browser**; the browser computes its check value (§3.6) with Web Crypto and sends only
`{ check }` (`POST …/key/confirm`); the **server** compares it with the stored one. The `POST …/key` response does
**not** carry `check`, and the panel drops its reference to the key text as soon as the Blob is made — so the only way to
confirm is to choose the saved file. Until confirmed, backups cannot be turned on.

**D — Ready.** The schedule form (one column of `Field`s, primary action bottom-left):

| Field | Control | Default | Hint |
|---|---|---|---|
| Time | `Dropdown`, 24 options "00:00" … "23:00" | 03:00 | "Starts within the hour after this time." |
| Time zone | read-only text + ghost button **Use this browser's time zone** | the browser's zone at connect time | — |
| Keep | `input.input.w-short type=number` 1–60 | 14 | "The oldest is deleted after a new backup succeeds — never before." |
| Include Claude Code transcripts | `label.check-line` checkbox | on | "Needed to continue a session on another computer after a restore." |
| Check the newest backup every week | checkbox | on | "Downloads and decrypts it to prove it can be restored." |

Below the form: "About 1.2 GB per backup · Google Drive has 9.4 GB free" (from the last run and Drive's quota) and,
when `(keep + 1) × size` exceeds the space Google Drive has for it (`limit − usage` + what the kept backups already
use), a `.badge-warn` line: "14 backups will not fit. Keep fewer, or free space." (`keep + 1`: the newest backup is
written before the oldest is deleted.)
Primary: **Turn on daily backups**.

**E — On.** Header row: `StatusDot` + label **Healthy** / **Needs attention** / **Failing** (text, never colour alone),
meta line "Last backup 3 h ago · 1.24 GB · 14 kept · next after 03:00 (Asia/Kolkata)". Actions: **Back up now**,
**Open in Google Drive** (link to the folder), **Check a backup** (verifies the newest).

- *Running*: "Backing up — 1,204 files · 380 MB sent · part 2" with a `Spinner`, and a ghost **Cancel**. While this
  panel is visible it keeps the run moving by calling `POST …/run/step` back to back (each ≤ 50 s); if it is closed,
  the hourly call continues the run — the line then says "Continues in the background within the hour."
- *Last run failed*: `.error-text`: "The backup at 03:23 failed: Google Drive is full (needs about 1.3 GB, 0.4 GB
  free). Free space in Google Drive, or keep fewer backups." The sentence is the error code's text (§7, table T-codes).
- *History* (`.table`; on phones stacked rows per ui-spec §4b): When (RelativeTime) · Kind (Scheduled / Manual /
  Check) · Result (`Badge`: Done ok, Failed danger, Cancelled neutral, Running accent) · Size · Took · Checked
  ("12 Dec" or "—") · row menu: **Open in Google Drive**, **Restore…**.
- **Restore…** opens a `Dialog` with the exact commands for that backup (project, database and folder id filled in;
  the identity path left as `~/phd-backup-recovery-key.txt`) and a link to the runbook (§2.6). The dashboard never
  restores by itself (§10 D1).
- *Google account* block: account, when, by whom; **Disconnect Google Drive** (`ConfirmButton`, two-step). Hint:
  "Backups stop. The backups already in Google Drive stay there." (A run in progress is cancelled; its unfinished folder
  — encrypted, without a MANIFEST — is deleted first when the token still works, otherwise it stays and is marked as
  incomplete by its missing MANIFEST.)
- *Recovery key* block: "Key 9f2c 41d0 · created 14 Dec 2026"; **Replace recovery key** (`ConfirmButton`). Hint:
  "Backups made before today still need the old key. Keep the old file until they are deleted (14 days)."
- *After a restore* (when `restoredFrom` is set): an info line "This workspace was restored on 14 Dec from the backup
  of 12 Dec. Connect Google Drive again to keep backing it up."

Loading follows ui-spec §7: previous content stays, a small `Spinner` in the header; a live update never moves focus.

### 2.2 Settings → Cloud (`src/lib/cloudStatus.ts`)

Two new checks, never `fail` (the deploy's self-check must not stop a deploy because of a backup):

- **Backups** — `ok` "Daily to Google Drive; last 3 h ago (1.2 GB)"; `warn` "Not set up" (with the fix: Settings →
  Backups), "Failing since 12 Dec: …", "Google stopped the access — connect again".
- **Stored git credentials** — `warn` when a `forge_credentials` row cannot be opened with this deployment's
  `PHD_SECRET` ("2 git credentials were saved under a different secret — a restore from another deployment? Add them
  again under Settings → Git credentials"). This is how a secret mismatch after a restore becomes visible (§10 D8).

### 2.3 Live toasts

`publish({ area: "settings", entityId: "backup", action: "progress" | "done" | "failed" })`. Only `failed` carries
`text` ("Backup to Google Drive failed — see Settings, Backups"); progress events are throttled to one per 10 s and
carry no text. No event carries a size, an account, a link or an error detail (the live feed reaches every signed-in
person).

### 2.4 What appears in Google Drive

```
My Drive/
  The PhD Engineer backups — phd-engineer-1234.asia-south1.run.app/          (app-created; appProperties phdKind=root, phdWorkspace=<ws>)
    2026-12-14 0323 UTC · r000042/                                           (phdKind=run, phdWorkspace, phdRun=r000042, phdComplete=1)
      README.txt              what this is, that it is encrypted, how to restore; "do not put your own files in here"
      MANIFEST.json           plaintext: format, run, file list with sizes and SHA-256, key id, MAC — no workspace content
      catalog.json.age        encrypted: counts per table / collection / folder, what was left out and why, warnings
      part-00001.tar.gz.age   encrypted parts, each a complete tar.gz, ≤ 256 MiB before compression
      part-00002.tar.gz.age
```

With only `drive.file` the app can see and change **only** these files. The person can download any of them; with
the recovery file, `age -d -i phd-backup-recovery-key.txt part-00001.tar.gz.age | tar xz` opens one by hand.

### 2.5 CLI — `phd backup` (agent)

```
phd backup [status] [--json] [--check]
```

Reads `GET /api/backup/status` with the machine's existing token (read scope):

```
  Workspace backup to Google Drive
  state       healthy — last backup 3 h ago (1.24 GB)
  next        after 03:00 Asia/Kolkata (in 19 h)
  checked     12 Dec (restorable)
  manage      https://<dashboard>/settings?tab=backups
```

`--check` exits 1 when the state is `failing` (for a person's own monitoring); `--json` prints the route's JSON.
There is **no** `phd backup now` and no key command: starting a backup and handling the key are a person's actions at
the dashboard (§10 D16). Text from the server is printed only through `printable()`.

### 2.6 Restore — `npm run restore-backup` (dashboard repository, run by a person)

Restore runs from a clone of the repository, with the operator's own Google credentials (Application Default
Credentials, like `npm run import-sqlite`), **never** through the running app. Three documented scenarios:

| Situation | What the person does |
|---|---|
| **The project is gone** (deleted, billing lost) | New project → `./deploy/deploy.sh` (do not claim the setup code) → `npm run restore-backup` into it → sign in with the old email and password → each computer: `phd login` |
| **Data is damaged, project is fine** (blue/green) | `gcloud firestore databases create --database=phd-restore-20261214 …` → restore into that database (and, ideally, a new bucket) → check it with a local `npm run dev` pointed at it → `./deploy/deploy.sh --database phd-restore-20261214 [--bucket …]` switches the service. The live service is untouched until that last step. |
| **Just look inside** | `--verify-only` (decrypt and check everything, write nothing) or `--extract ./out` (plain NDJSON + the files) |

Command line (full reference in §4.6 and in the skill's runbook). The **documented** source is a folder downloaded from
drive.google.com (right-click the backup's folder → Download; Google zips it, and splits a large folder into several
zips — unzip **all** of them into one empty directory):

```sh
cd the-phd-engineer/the-phd-engineer-project-dashboard && npm ci
gcloud auth application-default login                    # the target project's data (Firestore + bucket)
PHD_GCP_PROJECT=acme-new PHD_GCS_BUCKET=acme-new-phd-files \
  npm run restore-backup -- --from ~/Downloads/r000042 --identity ~/phd-backup-recovery-key.txt
```

Optional shortcut, **verify at build**: `--from-drive <folder URL or id>` reads the folder straight from Drive with the
token of `gcloud auth login --enable-gdrive-access`. That flag asks for Google's full `drive` scope, which is a
*restricted* scope: Google or a Google Workspace admin may block it for the gcloud client ("This app is blocked"). The
runbook therefore never depends on it — when it fails, the download path above always works.

The identity comes from a **file path** or, when omitted on a terminal, a **hidden prompt** — never from an argument
value or an environment variable. The script ends with a report and the after-restore checklist:

```
  Restored backup r000042 of 14 Dec 2026 03:23 UTC (made by https://phd-engineer-1234.asia-south1.run.app)
  data      26 tables · 18 collections · 412,055 rows and documents
  files     9 folders · 12,480 files · 1.9 GB  (3 already present, kept)
  left out  sessions, tokens, invitations, OAuth clients — by design
  next:
    [ ] Sign in with your usual email and password (Google/GitHub sign-in: add this address's callback to the OAuth client)
    [ ] On each computer: phd login --url <this dashboard>
    [ ] Settings → Cloud: if "Stored git credentials" warns, add them again
    [ ] Settings → Backups: connect Google Drive again and create a new recovery key
    [ ] Access: check the people and owners are who you expect
```

### 2.7 What Claude does

- **Answers "are my backups OK?"** with `phd_backup_status` (read; no account, link or key in the answer).
- **Sees a failing backup without asking**: at session start / resume / after compaction the brief carries, only while
  the state is `failing`, one section:
  `## Workspace backup` — "Backups of this workspace to Google Drive are failing (last good backup 4 days ago: Google
  Drive is full). Tell the person — the workspace owner fixes it in Settings → Backups. Do not try to fix it from here."
- **Before a bulk change to the dashboard's own data** (an import, a migration script, a restore) it checks
  `phd_backup_status` and asks the person to press **Back up now** first — a new clause in SKILL.md's "destructive steps
  still gate" rule.
- **Guides setup and restore** through the `phd-workspace-backup` skill: the person types every secret into their own
  terminal or the dashboard; Claude never asks for, reads (`cat`, Read tool), prints, or passes the recovery key or the
  OAuth client secret. It may run `restore-backup --verify-only|--extract` when the person asks and names the key file
  path; switching a service to a restored database is the person's step.

---

## 3. Data model

### 3.1 `settings/backup` (DocStore `SETTINGS`, id `backup`) — the deployment's backup configuration

One document; small (< 8 KB). **Never backed up, never restored** (it belongs to the deployment, not the workspace).

| Field | Type | Notes |
|---|---|---|
| `workspaceId` | string, 16 hex | minted on first connect; tags every Drive file (`phdWorkspace`) so retention only touches this deployment's folders |
| `enabled` | boolean | the owner's switch |
| `hour` | 0–23 | local hour in `timeZone` |
| `timeZone` | IANA name | validated by `new Intl.DateTimeFormat("en", { timeZone })` not throwing — **not** by membership in `Intl.supportedValuesOf("timeZone")`, which lists canonical names only and would refuse a browser's alias (e.g. `Asia/Calcutta` vs `Asia/Kolkata`) |
| `keep` | 1–60 | default 14 |
| `includeTranscripts` | boolean | default true; `claude/sessions/` objects |
| `verifyWeekly` | boolean | default true |
| `google` | `{ account, sub, connectedAt, connectedBy, clientId, refreshSealed, rootFolderId, state: "ok"\|"needs_reconnect", error }` or null | `refreshSealed = encryptSecret(JSON {v:1, purpose:"gdrive-refresh", clientId, refreshToken})` (`src/lib/secret.ts`); opened only when `purpose` and `clientId` match the running client |
| `keys` | `[{ kid, recipient, identitySealed, check, createdAt, createdBy, confirmedAt, retiredAt }]` | ≤ 1 active + ≤ 3 retired; `identitySealed = encryptSecret(JSON {v:1, purpose:"backup-identity", kid, identity})`; a retired key is dropped when no kept backup uses its `kid`. When `identitySealed` no longer opens (the deployment's `PHD_SECRET` changed), runs fail with `key_unreadable` and the panel asks for a new recovery key — the server never falls back to running without one |
| `day` | `{ key: "YYYY-MM-DD", attempts, lastAttemptAt, satisfied }` | the local day's scheduled attempts: at most 3 per day, ≥ 1 h apart; `satisfied` once a backup of any kind succeeds after the due time (or within 12 h before it) |
| `lastTickAt` | ISO | when the hourly call last arrived; written at most once per 50 min. Lets the status say "the hourly call is not arriving" |
| `lastSuccess` | `{ run, at, bytes, parts, folderId }` or null | cache for status |
| `quota` | `{ limit, usage, at }` or null | from Drive `about`, refreshed per run |
| `failStreak` | number | consecutive failed runs |

### 3.2 `backupRuns` (new flat collection, `BACKUP_RUNS`)

id `r` + 6 digits (`r000042`), from the previous run's number + 1 (§4.3 "starting a run" — no counter document).
**Creating the run document with `DocStore.create` is the compare-and-set that starts a run**: two callers that computed
the same next id cannot both succeed, and a caller that crashes right after the create leaves a `running` run the next
tick simply continues. (The first version used a separate `next-<runId>` lease; a crash between that lease and the run
document would have blocked every later start until the lease's TTL — up to 7 days. Removed.)

| Field | Notes |
|---|---|
| `n`, `kind` (`scheduled` \| `manual` \| `verify`), `target` (verify: the run checked) | |
| `state` | `running` \| `done` \| `failed` \| `cancelled` \| `abandoned` (equality-queried) |
| `phase` | `data` \| `objects` \| `finalize` \| `retention` \| `verify` |
| `createdAt`, `startedAt`, `finishedAt`, `lastProgressAt` | ISO; `createdAt` ordered (single-field index) |
| `requestedBy` | user id or `"scheduler"` |
| `plan` | the **frozen plan** (§3.7) — ~40 small entries; a deploy mid-run cannot change what this run walks |
| `kid` | the key the parts are encrypted to |
| `folderId`, `folderName` | Drive |
| `slices`, `cancelRequested` | lease generation; cancel flag |
| `progress` | `{ rows, docs, objects, plainBytes, bytesSent, parts }` (a cache; the part records are the truth) |
| `bytes`, `parts`, `warnings[]` (≤ 20 strings) | final |
| `error` | `{ code, message, at }` (message = the code's sentence + a safe detail; never a URL, token or session URI) |
| `verifiedAt`, `verify` (`ok` \| `failed`), `verifyError` | set on the checked run by a verify run |
| `prunedAt` | its Drive folder was deleted by retention |
| `expireAt` | `finishedAt` + 120 days (TTL) — history only |

Queries: `orderBy createdAt desc limit 30` (history; single-field), `where state == "running" limit 2` (equality).
**No composite index.**

### 3.3 `backupParts/<runId>` (new partitioned collection, `backupParts(runId)`)

Doc id `p00001`… **Create-only** (`DocStore.create`): two writers of the same part number cannot both succeed.

`{ n, name: "part-00001.tar.gz.age", driveFileId, bytes, sha256, md5, plainBytes, entries, start: Cursor, end: Cursor, createdAt }`.
The last record's `end` is where the next part starts.

The finalize step writes three more create-only records in the same partition, ids `catalog`, `readme`, `manifest`
(`{ name, driveFileId, bytes, sha256, md5, createdAt }`). A file in the run folder is **kept** only if one of these
records names its `driveFileId`; everything else there is an orphan (§4.3).

Deleted with `deleteWhere` when the run's folder is deleted — by retention (pruned), by cancel, or by the 48 h clean-up
of a failed/abandoned run — not only on pruning.

`Cursor = { src: number /* index into run.plan */, after: string | null, parent?: string | null, child?: number }`.

### 3.4 `backupLeases` (new flat collection, `BACKUP_LEASES`, TTL)

| id | Meaning |
|---|---|
| `<runId>.s<k>` | slice `k` of a run: `{ holder, until }`; `until` = start + budget + 5 min |

`expireAt` = +7 days. Created, never updated — `create` is the compare-and-set (§4.3). (No `next-…` lease: starting a
run is the create of the run document itself, §3.2.)

### 3.5 `settings/restored` (id `restored`)

Written by the restore script: `{ run, createdAt (of the backup), restoredAt, source: publicUrl }`. Shown in Settings →
Backups. Backed up like any other settings document.

### 3.6 The archive (in Google Drive)

**Format id** `phd-backup/1`. A restore refuses any other major version.

**Keys** (`src/lib/backup/crypto.ts`, `age-encryption` 0.3.1, checked 2026-12-14):

- *identity*: an age X25519 identity (`AGE-SECRET-KEY-1…`), generated **server-side** by `age.generateIdentity()`;
  *recipient*: `age1…` from `age.identityToRecipient()`.
- `kid` = first 16 hex of `SHA-256("phd-backup-kid\0" + recipient)` — public, printed in MANIFEST and the UI.
- `check` = first 16 hex of `SHA-256("phd-backup-check\0" + identity)` — computed by the **browser** from the chosen
  file and compared by the server with its stored value, for the "choose the file" confirmation. Never sent to the
  browser.
- `macKey` = `HKDF-SHA256(ikm = UTF-8(identity), salt = "", info = "phd-backup/1 manifest", 32)`.
- `secretKeyId` = first 16 hex of `HMAC-SHA256(deriveKey("backup-secret-id"), "phd")` — identifies the **deployment's**
  `PHD_SECRET` (a new `deriveKey` purpose label, per `secret.ts`'s rule), so a restore can say whether sealed fields
  will be readable.

**Recovery file** (standard age identity file; `#` lines are comments to every age implementation):

```
# The PhD Engineer — backup recovery key
# Workspace: https://phd-engineer-1234.asia-south1.run.app
# Created:   2026-12-14T09:12:44Z   Key id: 9f2c41d0a7e3b512
# Public key: age1…
# Anyone with this file can read your backups. Keep it in a password manager or offline.
# Restore: deploy/README.md → "Restore from Google Drive".
AGE-SECRET-KEY-1…
```

**`MANIFEST.json`** (plaintext, written **last** — its presence with a valid MAC is what "complete" means):

```json
{
  "format": "phd-backup/1",
  "run": "r000042",
  "workspace": "5b0c…",
  "createdAt": "2026-12-14T03:23:02Z",
  "finishedAt": "2026-12-14T03:31:40Z",
  "app": "0.1.0",
  "encryption": { "scheme": "age-x25519", "kid": "9f2c41d0a7e3b512" },
  "files": [
    { "name": "catalog.json.age", "bytes": 4412, "sha256": "…" },
    { "name": "part-00001.tar.gz.age", "bytes": 201338012, "sha256": "…" }
  ],
  "mac": "hmac-sha256:…"
}
```

`mac` = HMAC-SHA256(`macKey`, canonical JSON of the object without `mac` — keys sorted, no whitespace, UTF-8). It
binds every file's SHA-256, so a part cannot be swapped, dropped or reordered, and a backup cannot be **forged** by
someone who only knows the public recipient (age encryption alone is not sender-authenticated — §7 T2).

**`catalog.json.age`** (encrypted): `{ format, run, createdAt, finishedAt, source: { publicUrl, gcpProject,
firestoreDatabase, firestorePrefix, bucket, appVersion, secretKeyId }, plan: [{ source, included, why }], counts: {
rows: {table: n}, docs: {coll: n}, objects: {prefix: { count, bytes }} }, skipped: { objects: [{ key, why }] ≤ 100 },
warnings: [...], parts: [{ name, entries, plainBytes }] }`.

**A part** = `tar` (ustar + PAX for long names) → `gzip` (level 6) → `age` (STREAM, 64 KiB chunks). Each part is a
complete tar archive. Entries, in this order:

| Entry | Content |
|---|---|
| `meta/part.json` | `{ format, run, part, kid }` — inside the encryption, so a part from another run is detected after decryption too |
| `data/rows/<table>/<seq6>.ndjson` | one RowStore row per line, exactly as `RowDriver.readAfter` returns it (its key column included). Binary column values (the cloud-docs `BLOB_COLUMNS`, if landed) are written `{"$bytes":"<base64>"}` and decoded only for **top-level row columns** |
| `data/docs/<name>/<seq6>.ndjson` | one document per line: `{"id":"…","d":{…}}` (`d` is the decoded DocData; `expireAt` stays an ISO string) |
| `data/docs/<name>/<partition>/<seq6>.ndjson` | the same, for a partitioned collection |
| `objects/<key>` | the object's bytes; `<key>` is the ObjectStore key (already through `cleanObjectKey`) |
| `meta/index.ndjson` | last entry: one line per entry above — `{ path, kind, source, count?, bytes, sha256 }` |

No content type is recorded: the `ObjectStore` seam has none to give (`get` returns bytes, `ObjectListing` has key, size
and time). The restore stores each object with `typeForName(key)` from `src/lib/contentType.ts`, and the app never trusts
a stored type anyway — the DB rows carry the type and every byte route re-checks it (`servedType`).

An NDJSON entry is closed at 8 MiB (the tar header needs the size first, so an entry is buffered); a part is closed at
256 MiB of plaintext or when the slice's time is nearly up (§4.3).

### 3.7 What a backup contains — the plan (`src/lib/backup/plan.ts`)

Every table in `TABLES` (`src/lib/store/rows.ts`), every collection in `collections.ts` and every prefix in
`BUCKET_LAYOUT` is **classified here, with a reason**. `test/backupPlan.test.ts` fails when a new one is not — so the
work being built at the same time must add lines (§9.1): cloud-docs (`SPEC.md` §2.1: tables `doc_nodes`, `doc_versions`
→ include; collection `docSpaces` → include; prefix `project-docs/` → include) and deploy automation
(`platform/deploy.md`: table `project_deploy_targets` → include; `deployState`, `deployEvents/<targetId>` → exclude).

An object outside every `BUCKET_LAYOUT` prefix (today only a crashed self-check's root-level `.selfcheck-*` probe) is
not walked; `BUCKET_LAYOUT`'s own rule ("a feature that writes under a NEW prefix adds it here") plus the plan test is
what keeps every feature's files inside the walk.

| Source | In | Why |
|---|---|---|
| rows `counters` | yes | card refs and one-time migration flags — without them new cards collide with old refs |
| rows `projects`, `project_groups`, `project_group_members`, `boards`, `board_columns`, `cards`, `card_moves`, `project_log`, `project_sop`, `project_memory`, `project_roadmap`, `project_docs`, `project_notes`, `project_cheatsheets`, `project_folders`, `project_assets`, `project_icons`, `app_connections`, `claude_session_names`, `drive_nodes`, `abbreviations`, `trash` | yes | the workspace |
| rows `project_items` | yes | legacy; `afterImport()` turns them into cards |
| rows `forge_credentials` | yes, **sealed as stored** | readable after restore only under the same `PHD_SECRET` (§10 D8) |
| rows `api_keys` | **no** | legacy key hashes (same rule as `import-sqlite`) |
| docs `users` | yes | sign-in after restore (scrypt hashes, roles) |
| docs `sessions` | **no** | everyone signs in again |
| docs `tokens` | **no** | a restore must never revive a token revoked after the backup; computers run `phd login` |
| docs `invites` | **no** | short-lived; a revoked invitation must not come back |
| docs `oauthClients` | **no** | MCP clients register again by themselves |
| docs `oauthCodes`, `deviceCodes`, `rateLimits`, `live`, `agentState` | **no** | expire within minutes or days |
| docs `audit` | yes | who did what — the record outlives the disaster |
| docs `settings` | yes, **except** `backup` and `selfcheck` | retention (`files`), the workspace `claim`, `housekeeping` stamps, `restored`; `selfcheck` is the old deployment's probe record (ids in use today, checked 2026-12-14: `claim`, `files`, `housekeeping`, `selfcheck`) |
| docs `devices` | yes | history; each computer signs in again |
| docs `claudeSessions` → partitions `claudeTurns/<id>`, `claudeParts/<id>` | yes | walked by parent id (§4.3) |
| docs `claudeClaims` | yes | small; checked on read |
| docs `attachments` | yes | the Files list |
| docs `devices` → partition `claudeFiles/<id>` | yes | |
| rows `projects` → partitions `gitSnapshots/<id>`, `projectFacets/<id>` | yes | |
| docs `backupRuns`, `backupParts/*`, `backupLeases` | **no** | the backup's own bookkeeping |
| objects `rich/`, `assets/`, `drive/`, `claude/files/`, `prompt-templates/`, `feature-docs/`, `gcp-docs/`, `gcp-icons/` | yes | every file the workspace shows |
| objects `claude/sessions/` | yes unless `includeTranscripts` is off | raw transcripts — `phd pull` needs them |

A partition whose parent row is gone (an orphan) is not walked; it is garbage the app no longer reaches.

### 3.8 Caps and constants (`src/lib/backup/limits.ts`)

| Constant | Value | Why |
|---|---|---|
| `TICK_SLICE_MS` | 20 min | under Cloud Scheduler's 30-min HTTP deadline (max), under Cloud Run's 60-min timeout |
| `PUMP_SLICE_MS` | 50 s | a browser request, under any proxy's idle limit |
| `LEASE_GRACE_MS` | 5 min | a lease outlives its slice's own deadline |
| `PART_MAX_PLAIN` | 256 MiB | bounds the work redone after an interruption |
| `PART_CLOSE_RESERVE` | 90 s (tick) / 20 s (pump) | close the part while there is time to flush it |
| `ENTRY_MAX` | 8 MiB | one NDJSON entry buffered for its tar header |
| `UPLOAD_CHUNK` (in `drive.ts`, a protocol constant) | 8 MiB = 32 × 256 KiB | Drive requires multiples of 256 KiB except the last chunk |
| `OBJECT_MAX` | 64 MiB | larger objects are skipped and listed in `catalog.skipped` (none exist today: uploads are capped at 32 MB, `MAX_OBJECT_BYTES`) |
| `READ_AHEAD` | 4 objects / 64 MiB in flight | hides GCS latency, keeps tar order |
| `PAGE` | 500 rows or docs | one Firestore page |
| `RUN_MAX_AGE` | 20 h | a run older than this is `abandoned` (code `too_long`) |
| `INCOMPLETE_GRACE` | 48 h | an unfinished folder of a dead run is deleted after this |
| `KEEP` | 1–60, default 14 | |
| `MANUAL_PER_DAY` / `VERIFY_PER_DAY` | 6 / 3 | `reserveAttempts` keys `backup-manual`, `backup-verify` |
| Working set | ≈ 64–100 MiB | one object + one chunk + gzip/age buffers; fits the default 1 GiB instance beside normal traffic |

### 3.9 Object store — no new prefix; one new method

Backups go to Google Drive, so `BUCKET_LAYOUT` is unchanged. To walk very large folders without re-listing from the
start, `ObjectStore` gains (types.ts, both adapters):

```ts
/** Keys under `prefix` that sort AFTER `after` (null = from the first), in key order, at most `limit` (≤ 1000).
 *  >>> RULE: the cursor of a whole-folder walk (backups) — never a page number. Same skips as `list` (folder markers, .keep). */
listAfter(prefix: string, after: string | null, limit: number): Promise<ObjectListing[]>;
```

GCS: `getFiles({ prefix: root + prefix, startOffset: root + after, maxResults, autoPaginate: false })`, following
`nextPageToken` until `limit` keys are collected (the `.keep`/marker skips can make a page short). `startOffset` is
**inclusive**, so the adapter drops a first key equal to `after` — no NUL suffix (a control character in a query
parameter is not something to rely on), and `root` (the adapter's `<prefix>/`) is applied to both, as every other method
does. fs: the existing sorted walk, but it **skips a whole subdirectory** whose keys all sort at or before `after` (compare
`rel + "/"` with `after` by `compareStrings`), so page k does not re-walk pages 1…k−1. Conformance asserted for both in
`test/objects.test.ts` (and against the GCS emulator when `STORAGE_EMULATOR_HOST` is set). Any other `ObjectStore`
(the local-data design's `s3` store) must implement it too (§9.1).

### 3.10 Environment

| Variable | Where | Meaning |
|---|---|---|
| `PHD_GDRIVE_CLIENT_ID` | env (deploy.sh, not a secret) | the OAuth client for backups; may be the same client as Google sign-in |
| `PHD_GDRIVE_CLIENT_SECRET` | Secret Manager `<service>-gdrive-oauth-secret` → env | read at its one point of use (`lib/backup/google.ts`) |
| `PHD_GOOGLE_API_EMULATOR` | tests / local only | `http://127.0.0.1:<port>`: every Google endpoint goes there. Honoured **only** when `NODE_ENV !== "production"` **and** the host is loopback (`127.0.0.1`, `::1`, `localhost`). `NODE_ENV` and not `isHosted()`: the security tests set `PHD_MODE=hosted` (as `secForge2.test.ts` does) and must still reach the fake, while every real server — the Docker image (`ENV NODE_ENV=production`) and `next start` on a Mac mini in local mode — is production. Settings → Cloud warns if it is set while `NODE_ENV=production` |
| `PHD_CRON_SECRET` | existing | the hourly call's bearer |

`PHD_` names are deliberate: `test/deploy.test.ts` checks that every `PHD_*` the deploy sets is read by the app.

---

## 4. API routes and MCP tools

### 4.1 Where they sit in the auth policy (`src/lib/auth/policy.ts` — unchanged)

| Prefix | Policy today | Effect for backups |
|---|---|---|
| `/api/settings/backup/**` | `ADMIN_PREFIXES` → `admin` scope (owner only; device tokens never carry it) | the whole configuration surface |
| `/api/backup/status` | default → `read` | the one thing Claude and `phd` may see |
| `/api/cron/backup` | `PUBLIC_PREFIXES` `/api/cron/` → the handler checks `PHD_CRON_SECRET` | the hourly tick |

No policy change is needed. Every route below additionally calls `guard()`; **every** route under
`/api/settings/backup` — reads included, as for `/api/access/*` — goes through `person(req, "admin")`: a signed-in person
in a browser, never a token. API tokens *can* carry `admin` (`tokens.ts`: `"read,write,admin"`), so without this an
owner's admin token could connect a Drive, mint a key, start runs, or read the connected account and folder link.
OAuth callback: a top-level GET; the session cookie is `SameSite=Lax` (`cookieHeader()` in `auth/http.ts`) so it
arrives, and the proxy's CSRF check does not apply to a GET — the state cookie + nonce + PKCE do that job (T6).
Every write first checks `authRequired()` and answers `409 needs_sign_in` in the open local posture (§2.1).

### 4.2 Routes (all JSON; errors are `{ error, code }` with the code table of §7)

| Method + path | Scope / caller | Body → response |
|---|---|---|
| `GET /api/settings/backup` | admin + person | → `{ configured, setup: { redirectUri, project, region, secretName, clientIdSet, secretSet }, google: { account, connectedAt, connectedBy, state, folderUrl } \| null, key: { kid, createdAt, confirmed, retired: [{kid, retiredAt, usedBy}] } \| null, settings: { enabled, hour, timeZone, keep, includeTranscripts, verifyWeekly }, health: Status (§4.4), run: RunView \| null, history: RunView[] ≤ 30, quota, estimate: { bytes, fits }, restoredFrom }`. Never returns a sealed field, a token, `check` or an identity. |
| `PATCH /api/settings/backup` | admin + person | `{ enabled?, hour?, timeZone?, keep?, includeTranscripts?, verifyWeekly? }` (zod, strict) → the GET shape. Turning on needs a connection and a confirmed key (`409 key_unconfirmed` / `not_connected`). Audit `backup.settings`. |
| `POST /api/settings/backup/google/start` | admin + person | `{ timeZone? }` → `{ url }` (`Cache-Control: no-store`). 409 `not_configured`. Sets cookie `phd_gdrive_state = sealEnvelope("gdrive-oauth-state", { nonce, verifier, userId, timeZone }, 600)` via `cookieHeader(req, …, 600, "/api/settings/backup/google")` (`HttpOnly; SameSite=Lax`, `Secure` on https). `sealEnvelope` **signs, it does not encrypt** (its own comment: "do not put a secret in it") — the PKCE verifier rides in it exactly as in the sign-in flow (`api/auth/[provider]/start`), which is acceptable because the client is confidential (the code also needs the client secret) and the cookie is HttpOnly and path-scoped. A new `deriveKey` purpose label `gdrive-oauth-state`. URL: `accounts.google.com/o/oauth2/v2/auth` with `client_id=PHD_GDRIVE_CLIENT_ID`, `redirect_uri=<publicUrl>/api/settings/backup/google/callback`, `response_type=code`, `scope="openid email https://www.googleapis.com/auth/drive.file"`, `access_type=offline`, `prompt=consent`, `include_granted_scopes=false`, `state=nonce`, `code_challenge=S256(verifier)`. Rate: `reserveAttempts(3600, [["gdrive-connect:<userId>", 10]])` (the real signature: window seconds, then `[key, limit]` pairs; `release()` on a non-guess failure). |
| `GET /api/settings/backup/google/callback` | admin + person (cookie) | Google's redirect → `302 /settings?tab=backups&drive=connected\|<code>` (via `redirectWithCookies`, which answers 302). Checks: state cookie opens, `state` matches, same `userId` as the session, no `error` param; exchanges the code (PKCE) at `oauth2.googleapis.com/token`; requires a `refresh_token` and `drive.file` in the granted `scope` (granular consent can drop it → `drive=scope_missing`); reads `email`/`sub` from userinfo; revokes the **previous** refresh token if any; seals and stores; creates or re-finds the root folder (by `appProperties.phdKind=root and phdWorkspace`); clears the cookie. Audit `backup.connected` (detail: account). Never logs the code or tokens. |
| `POST /api/settings/backup/google/disconnect` | admin + person | `{}` → 204. Best-effort `POST oauth2.googleapis.com/revoke`; clears `google`; sets `enabled=false`; cancels a running run. Audit `backup.disconnected`. |
| `POST /api/settings/backup/key` | admin + person | `{ replace?: boolean }` → `201 { fileName, file, kid }` with `Cache-Control: no-store` (no `check`: the browser must compute it from the saved file, §2.1 C). Refuses when an active key exists and `replace` is not true (`409 key_exists`), and when a run is in progress (`409 busy`). Generates, seals, stores (`confirmedAt: null`); `replace` retires the old key (kept while a kept backup uses it). The **only** response in the system that carries the identity. Audit `backup.key_created` / `backup.key_replaced` (detail: kid only). Rate 5/day. |
| `POST /api/settings/backup/key/confirm` | admin + person | `{ check: string(16 hex) }` → `{ kid, confirmed: true }` or `400 key_mismatch`. Constant-time compare. Audit `backup.key_confirmed`. |
| `POST /api/settings/backup/run` | admin + person | `{ kind?: "manual" \| "verify", run?: string /* ^r\d{6}$, verify only, must be a done run of this workspace */ }` → `202 { run: RunView }` after up to `PUMP_SLICE_MS` of work, `409 busy` (with the running run), `409 not_connected \| key_unconfirmed`, `429` (6 manual / 3 verify per day). Audit `backup.started`. |
| `POST /api/settings/backup/run/step` | admin + person | `{ run }` → `200 { run: RunView, more: boolean }` — one ≤ 50 s slice if the lease is free, else the current view with `more: true` (the panel waits 5 s). No audit (progress). |
| `POST /api/settings/backup/run/cancel` | admin + person | `{ run }` → `{ run }`. Sets `cancelRequested`; the next slice stops at a part boundary, deletes the run folder and marks `cancelled`. Audit `backup.cancelled`. |
| `GET /api/backup/status` | read (people and tokens) | → `Status` (§4.4). Nothing else. |
| `POST /api/cron/backup` | `Authorization: Bearer PHD_CRON_SECRET` | no body; ignores the query → `200 { action: "off" \| "idle" \| "started" \| "continued" \| "finalized" \| "verified" \| "busy" \| "abandoned", run? }`; `500 { error, code }` when a slice fails (Cloud Scheduler logs it as a failed attempt). Never takes a parameter that changes what it does; only `POST` is exported (any other method is Next's 405). Constant-time secret check with `safeEqual`, closed when `PHD_CRON_SECRET` is unset — copied from `cron/housekeeping/route.ts`. |

`RunView = { id, kind, state, phase, createdAt, finishedAt, tookMs, bytes, parts, progress, error: {code, message} \| null, verify, verifiedAt, folderUrl \| null, requestedBy: {id, name} }`.

### 4.3 The engine (`src/lib/backup/runner.ts`) — what one call does

```
tick(budget):
  s = settings/backup;  touch s.lastTickAt (cron calls only, at most once per 50 min)
  if !s.enabled or !s.google or !activeConfirmedKey: return "off"
  sweep(): runs in state running with lastProgressAt > 20h ago → abandoned/too_long (delete their folder after 48h)
  r = newest run where state == running
  if r: return slice(r, budget)                       // continue
  if due(s) or verifyDue(s): r = startRun(kind); return slice(r, budget)
  return "idle"

due(s):   localHour(now, s.timeZone) >= s.hour  and  not s.day.satisfied (for today's local date)
          and s.day.attempts < 3  and  s.day.lastAttemptAt older than 1h
          and not (lastSuccess within 12h)            // a manual backup in the morning satisfies the day
startRun: nextId = (latest run by createdAt desc, limit 1).n + 1   (r000001 when none)
          ok = create(backupRuns, nextId, { state: running, plan: freezePlan(s), kid, slices: 0, ... })
          if !ok: return "busy"                         // someone else started it — the run doc IS the CAS
          s.day.attempts += 1 (scheduled only); create the Drive run folder (phdComplete=0)
slice(r, budget):
  cur = get(backupLeases, r.id + ".s" + r.slices);  if cur and cur.until > now: return "busy"
  k = r.slices + 1
  if !create(backupLeases, r.id + ".s" + k, { holder, until: now + budget + 5min }):
     nxt = get(backupLeases, r.id + ".s" + k)
     if nxt.until <= now: patch run slices = max(r.slices, k)   // a winner crashed before its patch: move on
     return "busy"
  patch run slices = k                                  // the next slice's lease id moves on
  if r.cancelRequested: cancel(r); return
  cursor = last part's end (or start of plan)
  while time left > PART_CLOSE_RESERVE and cursor not at end:
     part n: open Drive resumable session → tar → gzip → age → 8 MiB chunks →  (§4.5)
             walk the plan from cursor; close at 256 MiB plain or when time is short
     create(backupParts(r.id), "p" + pad5(n), { driveFileId, sha256, md5, bytes, start, end, ... })
        └─ if create fails (someone else wrote part n): delete MY Drive file; stop this slice
  if at end: finalize(r), each step create-only and skipped when its record exists:
             catalog.json.age → record "catalog"   ┐ a loser of any create deletes ITS OWN upload and stops;
             README.txt       → record "readme"    │ nothing else deletes a file before the MANIFEST exists
             list the folder: every recorded driveFileId present with its recorded size, else fail upload_mismatch
             MANIFEST.json (MAC over the recorded names + hashes) → record "manifest"   ← the commit point
             → folder phdComplete=1 (PATCH appProperties) → state done → lastSuccess
             → orphan sweep: delete every file in the folder whose id no record names
             → retention(s.keep) → audit backup.done → publish done
```

- **Lease = create-only document.** A caller first reads the current lease `<run>.s<slices>`: while its `until` is in
  the future the run is owned (`busy`). Otherwise it `create`s `<run>.s<slices+1>`; Firestore `create` fails if the id
  exists, so of two instances, two scheduler attempts or a tick racing a browser pump, exactly one wins slice `k+1`. A
  stale caller that read an old `slices` collides on an id already taken and backs off. A crashed slice's lease simply
  runs out (`until` = its own deadline + 5 min), and the slice itself stops at its budget, so an old holder is never
  still writing when the next one starts; even if it were, part records are create-only (next point). A winner that
  crashes between its lease create and its `slices` patch would otherwise leave every later caller colliding on the same
  id forever; the caller that collides with an **expired** lease advances `slices` itself, so the run moves on at the
  next call. No transactions, no `update`-with-precondition — the same create-marker pattern as `housekeepingIfDue()` in
  `files.ts`.
- **The slice really stops at its deadline.** No Drive request *starts* after the slice deadline, and every request in
  flight carries an `AbortSignal` that fires at deadline + 2 min. So the worst overrun (2 min) is inside the 5 min lease
  grace — the 30 s / 120 s per-call timeouts and the 1–16 s backoff never stack past it, because a retry is not started
  when the deadline has passed.
- **Part records are the truth.** A part either has a record (its Drive file finished and checked) or it does not (any
  bytes in Drive for it are an orphan). A crash mid-part costs at most one part.
- **Finalize is create-only too, and the orphan sweep runs after the commit point.** The first version swept orphans
  *before* writing the MANIFEST; two finalizers racing (a stale slice and a fresh one) could then delete each other's
  catalog, and the winner's MANIFEST would name a file that no longer exists — a "complete" backup that cannot be
  restored. Now: catalog, README and MANIFEST each get a create-only record; before the MANIFEST, the finalizer lists the
  folder and checks every recorded file is there with its size; the only deletes before the MANIFEST are a loser deleting
  its *own* upload; the sweep after the MANIFEST deletes only files no record names. Until the sweep runs, a folder can
  hold two files with the same name (Drive allows it) — restore picks by the MANIFEST's SHA-256 (§4.6).
- **Walk order** (`plan.ts`): rows in `TABLES` order → flat collections → partitioned collections by parent
  (`claudeSessions` → `claudeTurns/<id>`, `claudeParts/<id>`; `devices` → `claudeFiles/<id>`; `projects` →
  `gitSnapshots/<id>`, `projectFacets/<id>`) → objects by prefix (`listAfter`). Every step pages by key
  (`rawReadAfter(table, after, 500)` / `docs.query({ afterId, limit: 500 })`); nothing loads a whole table. The parent
  ids are walked with their own key cursor, so a session with 200k turns does not hold the parent list in memory.
- **Not a point-in-time snapshot.** The walk takes minutes to hours; writes during it land or not depending on key
  order. The restore's `afterImport()` repairs the derived links that matter (card refs, group members). Firestore
  PITR (7 days, in-project) remains the tool for exact-moment recovery (§10 D18).
- **Verify run** (`kind: verify`, weekly when `verifyWeekly`, or "Check a backup"): downloads each file of the target
  backup with `alt=media` (streamed), checks size and SHA-256 against the MANIFEST, verifies the MAC, decrypts every
  part with the stored identity, gunzips, reads every tar entry and checks it against `meta/index.ndjson`, and compares
  the counts with the catalog. Writes **nothing** to the store except the run docs. Result on the target run:
  `verify: ok|failed`. It decrypts with the identity whose `kid` the MANIFEST names (a retired key while a kept backup
  uses it; `key_unreadable` when that identity no longer opens). A verify slice holds the decrypted stream only in
  memory, never in the object store or on disk.
- **Retention** (only inside a successful finalize): list this workspace's run folders (`appProperties
  phdWorkspace=<ws> and phdKind=run`), keep the newest `keep` with `phdComplete=1`, delete the rest with
  `DELETE files/<id>` (permanent — Drive's trash would still count against the quota). Google's `files.delete` reference
  says it permanently deletes a file the user owns and, for a folder, "all descendants owned by the user" (checked
  2026-12-14 via search; the folder and its files are created by the person's own grant, so they are the person's).
  A file someone else put in the folder (a shared folder) would survive — harmless, and `drive.file` cannot see it
  anyway. Folders without `phdComplete=1` older than 48 h are deleted too (never the folder of a run still `running`).
  A folder whose `phdWorkspace` differs is never touched. Pruned runs get `prunedAt`; their `backupParts` records are
  deleted with `deleteWhere`.
- **Quota pre-check** at start: `GET about?fields=storageQuota`; if `limit - usage < lastSuccess.bytes × 1.2`, fail fast
  with `drive_full` (nothing uploaded). Unlimited quota (no `limit`) skips the check. Retention frees space only after
  the new backup is complete, so steady state needs room for `keep + 1` backups — the Settings estimate says so (§2.1 D).
- **Cost note.** Upload traffic from Cloud Run to `www.googleapis.com` is egress to a Google service; whether it is billed
  as internet egress is **verify at build** (Google's network pricing lists egress to Google products as free for
  Compute Engine; the Cloud Run wording was not checked here). The weekly verify downloads one backup (ingress, free).
- **Who connected must still be an owner.** Each slice checks `google.connectedBy` is an active user with role owner;
  if not, the run fails with `connector_not_owner` and `enabled` turns off (§7 T4).

### 4.4 Status — the one shape every reader shares (`src/lib/backup/status.ts`)

```ts
type Status = {
  state: "off" | "not_configured" | "healthy" | "attention" | "failing" | "running";
  reason: string | null;            // one sentence: the error code's text, e.g. "Google Drive is full."
  lastSuccessAt: string | null; lastSuccessBytes: number | null;
  lastRunAt: string | null; lastRunState: "done" | "failed" | "cancelled" | "abandoned" | "running" | null;
  nextDueAt: string | null; verifiedAt: string | null; verify: "ok" | "failed" | null;
};
```

`healthy` = a success within 36 h and the newest verify not failed; `attention` = 36–72 h, or exactly one failure since
the last success; `failing` = > 72 h, `google_reconnect`, two failures in a row, or the newest verify failed;
`running` overrides while a run is active and the last success is < 36 h. When backups are on but `lastTickAt` is
older than 3 h, `reason` says "The hourly backup call is not arriving — run ./deploy/deploy.sh again." Never includes the account, folder link,
key id, workspace id or error details beyond the sentence.

### 4.5 Google Drive client (`src/lib/backup/drive.ts`, `google.ts`)

Plain `fetch`, no SDK (same as `providers.ts`): `redirect: "error"`, 30 s timeout per call (chunk PUTs 120 s).

| Call | Endpoint (base `https://www.googleapis.com` or the emulator) |
|---|---|
| token refresh | `POST https://oauth2.googleapis.com/token` `grant_type=refresh_token` — access token kept **in memory only**, per slice |
| revoke | `POST https://oauth2.googleapis.com/revoke` |
| userinfo | `GET https://openidconnect.googleapis.com/v1/userinfo` |
| quota | `GET /drive/v3/about?fields=storageQuota,user(emailAddress)` |
| folder | `POST /drive/v3/files` `{ name, mimeType: "application/vnd.google-apps.folder", parents, appProperties }` |
| list | `GET /drive/v3/files?q=…&spaces=drive&fields=nextPageToken,files(id,name,size,md5Checksum,appProperties,createdTime)&pageSize=100` — `q` built only from fixed strings and validated ids (`'<id>' in parents and trashed=false and appProperties has { key='phdWorkspace' and value='<hex>' }`) |
| upload start | `POST /upload/drive/v3/files?uploadType=resumable&fields=id,size,md5Checksum` with metadata; response `Location` = session URI. **The session URI's origin must equal the API base's origin**, or the call fails (`drive_unreachable`) — the client never follows a URL elsewhere |
| upload chunk | `PUT <session>` `Content-Range: bytes a-b/*` (last: `/total`); `308` + `Range` → resume from the acknowledged byte (the unacknowledged tail of the chunk is resent from the chunk buffer); `200/201` → file id; `5xx`/`429` → backoff 1, 2, 4, 8, 16 s then `drive_rate_limited`/`drive_unreachable`; `404/410` (session gone) → restart the part; `403 storageQuotaExceeded` → `drive_full`; `401` once → refresh then retry; `invalid_grant` on refresh → `google_reconnect` |
| mark complete | `PATCH /drive/v3/files/<id>` `{ appProperties: { phdComplete: "1" } }` (appProperties values are strings) |
| download | `GET /drive/v3/files/<id>?alt=media` (verify) |
| delete | `DELETE /drive/v3/files/<id>` |

`appProperties` are private to the app that set them (Drive's files reference: "private to the requesting app", checked
2026-12-14 via search), so another person's app cannot read or forge the `phdWorkspace` tag — and, for the same
reason, the restore script (a different OAuth client) cannot use them: it addresses a backup by folder id only.

After a part's last chunk, the returned `md5Checksum` and `size` are compared with what was streamed (`upload_mismatch`
otherwise). SHA-256 is computed locally and recorded. The File resource does have a `sha256Checksum` field (checked
2026-12-14 via search; whether it is populated right after an upload is **verify at build**) — when present, compare it
too.

The chunk size is a constant multiple of 256 KiB (§3.8); the fake server rejects anything else (§8).

### 4.6 Restore script (`scripts/restore-backup.mjs`, dashboard)

```
npm run restore-backup -- (--from <dir> | --from-drive <folder url or id>) [--identity <file>]
                          [--verify-only | --extract <empty dir>] [--dry-run] [--overwrite-objects] [--json] [--yes]
```

- **Target** = env exactly like `import-sqlite.mjs`: `PHD_GCP_PROJECT`, `PHD_FIRESTORE_DATABASE`, `PHD_FIRESTORE_PREFIX`,
  `PHD_GCS_BUCKET` (or `FIRESTORE_EMULATOR_HOST`/`PHD_DB_BACKEND=memory` + `PHD_OBJECTS_BACKEND=fs` for tests). It
  prints the target and asks to type the project id unless `--yes`.
- **Source**: `--from <dir>` (a downloaded folder — the documented path) or `--from-drive` (optional): the script runs
  `gcloud auth print-access-token` with `execFile` (no shell) and reads Drive with it in memory; the token is never
  printed or written. The `gcloud` login must have Drive access (`gcloud auth login --enable-gdrive-access`, a
  *restricted* scope Google or a Workspace admin may block — **verify at build**; the runbook leads with `--from`).
  `--from-drive` takes a folder URL or id but **never fetches the URL**: the id is extracted with
  `/^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,200})(?:[/?#].*)?$/` or taken whole
  when it matches `^[A-Za-z0-9_-]{10,200}$`; anything else is a usage error (exit 2). Every request goes to the fixed
  `https://www.googleapis.com` base (or the loopback emulator under the §3.10 rule), with `redirect: "error"`.
- **Which file is which.** Drive allows two files with the same name in one folder, and before the orphan sweep a folder
  can hold them (§4.3). The script reads `MANIFEST.json` candidates and keeps the one whose MAC verifies (two different
  valid MANIFESTs → refuse `ambiguous_backup`); for every other name it uses the file whose size and SHA-256 match the
  MANIFEST and ignores the rest. Files the MANIFEST does not name are never read. In a `--from <dir>` download the
  browser may have renamed duplicates (`name (1).age`) — the script matches on hash, not on the suffix.
- **Identity**: `--identity <path>` (refused if the file is group/world-readable on POSIX — a warning, not a stop, on
  Windows) or a hidden TTY prompt. Never an argument value, never an environment variable.
- **Order** (`src/lib/backup/restore.ts`, shared with tests):
  1. Read `MANIFEST.json`; check `format`; derive `macKey`; verify the MAC → `bad_mac` ("wrong recovery key, or the
     backup was changed").
  2. Check every file's size + SHA-256 (streamed) before anything is written.
  3. Decrypt `catalog.json.age`; print what will be restored; compare `secretKeyId` with the target deployment's when
     the script can see `PHD_SECRET` (it normally cannot — then it prints the recipe, §7 T11).
  4. Refuse a non-empty target: any `projects` row or `users` document → `target_not_empty` (no `--merge` in v1).
     The bucket is not part of this check (a fresh deploy writes `.keep` markers), so objects that already exist are
     **kept, never overwritten** — unless `--overwrite-objects`, which is refused together with `--yes` and always asks
     the operator to type the bucket name (the blue/green case can point at the live bucket).
  5. Stream each part: decrypt → gunzip → tar reader. **Per entry**: path must match one of the shapes of §3.6, a table
     or collection must be in the plan **and** marked included in *this script's* plan registry (an excluded or
     unknown name is refused, not skipped silently — "this backup was made by a newer version; update the repository
     and run again"; a table the app has since retired is skipped with a note via `isRetiredTable`, and retired
     columns are dropped with `withoutRetiredColumns`, both from `src/lib/store/rawRows.ts`, so an old backup restores
     into a newer app), `meta/part.json` must match the run, each entry's SHA-256 must
     match `meta/index.ndjson`. Rows → `rawWrite(table, rows)` in pages of 500; docs → `setMany`; objects →
     `cleanObjectKey(key)` must equal the key, then `put(key, bytes, typeForName(key))` (skip when the key exists unless
     `--overwrite-objects`).
  6. `afterImport()`; `reconcileAttachments(true)` (as `import-sqlite` does); write `settings/restored`; write the audit
     entry **directly and awaited** (`docs.set(AUDIT, …)` with the same shape as `audit()`): `audit()` itself is
     fire-and-forget (`void (async …)()`), so a CLI that exits right after it could lose the line. Event
     `backup.restored`, actor `restore-script`, `detail` a **string** (`"r000042 of 2026-12-14T03:23Z"` — the field is
     `string | null`, cut to 300 characters).
  7. Print the report and the checklist (§2.6); `--json` prints `{ ok, run, counts, skipped, warnings, checklist }`.
- `--verify-only` = steps 1–3 + decrypt/read every part without writing; `--extract <dir>` writes
  `data/**.ndjson` and `objects/**` under an empty directory (paths re-validated; no symlinks or hard links created;
  `..`, absolute paths and NUL refused; directories `0700`, files `0600` under `umask 077` — the output holds password
  hashes, transcripts and sealed credentials in plaintext form, and the script says so before writing);
  `--dry-run` = verify + count what would be written.
- Exit codes: 0 ok, 1 refused (with a fix line), 2 usage.

### 4.7 MCP tools (`src/app/api/mcp/tools.ts`)

| Tool | Scope | Input schema | Output |
|---|---|---|---|
| `phd_backup_status` | read | `{ "type": "object", "properties": {}, "additionalProperties": false }` | the `Status` JSON of §4.4, as the tool's text content (`JSON.stringify(status, null, 2)`) |

Description (it decides when Claude calls it): "Whether this workspace's daily backup to Google Drive is healthy: last
successful backup, its size, the next scheduled one and whether the newest backup was checked as restorable. Read-only.
Call before a bulk change to the dashboard's own data, or when the person asks about backups. Setup, keys and restore
are done by the workspace owner in Settings → Backups — no tool changes them."

**No write tool**: the RESTRICTION in `tools.ts` ("nothing under /api/access, /api/settings or /api/auth is exposed over
MCP") stays true; the tool calls the `GET` handler of `src/app/api/backup/status/route.ts` directly through `call()` —
the same in-process pattern as every other tool, not a self-fetch — not a settings route. `test/mcp.test.ts` pins **no
exact tool count** today (`tools.length >= 55`, names unique, description 20–700 characters); it gains assertions that
`phd_backup_status` exists with scope `read` and that no tool's handler is imported from `@/app/api/settings/**`.

---

## 5. Agent CLI changes, hooks, and SOP / briefing text

### 5.1 `phd backup` (`the-phd-engineer/lib/commands/backup.mjs`, new)

- Dispatch in `bin/cli.mjs`, in the house shape: `case "backup": return await (await import("../lib/commands/backup.mjs")).backup(rest, ctx);`
  (`export async function backup(argv, { env, cwd })`, flags through `parseArgs`); HELP gains one line:
  `  backup [status] [--json] [--check]   Is the workspace's daily Google Drive backup healthy?`
- `loadConfig({ env, cwd })` → `createApi({ url, token })`; `GET /api/backup/status`; output per §2.5 using the same column
  layout as `status.mjs`; every server string through `printable()` (`lib/log.mjs`).
- Errors: not logged in → `Fail("Not signed in to a dashboard.", { fix: "phd login --url <dashboard>" })`; 404 (an older
  dashboard) → `Fail("This dashboard has no backups yet.", { fix: "update the dashboard, then Settings → Backups" })`.
- `--check`: exit 1 when `state === "failing"`, 0 otherwise (`off`/`not_configured` exit 0 with a note).
- `phd status` gains one line, **only** when the dashboard answers and the state is `failing` or `off`:
  `  backup      failing — Google Drive is full (Settings → Backups)` (one extra GET, 3 s timeout, ignored on error).
  **Decision**: owned by G9; if the cloud-docs work also edits `status.mjs`, this is a merge point (§9).

### 5.2 Hooks — **no change**

The hooks (`HOOK_EVENTS` in `lib/settings.mjs`: `SessionStart`, `UserPromptSubmit`, `PreCompact`, `Stop`, `SessionEnd`)
already fetch the brief from the dashboard (`SessionStart` → `GET /api/agent/briefing` with `event` = start / resume /
compact from the session's `source`); the backup notice rides in that brief (§5.3). No new hook, no new network call
from a hook, nothing that slows session start.

### 5.3 Briefing (`src/lib/agentBriefing.ts`)

- New optional section after "Feedback", before "Open cards", **only** on `event` start / resume / compact and **only**
  when `backupStatus().state === "failing"`:
  ```
  ## Workspace backup
  Backups of this workspace to Google Drive are failing (last good backup 4 days ago: Google Drive is full).
  Tell the person — the workspace owner fixes it in Settings → Backups. Do not try to fix it from here.
  ```
  ≤ 300 chars, counted inside `TEXT_BUDGET`. `backupStatus()` is memoized per instance for 5 min (one Firestore read).
  No change to the `digest` (per-prompt) — a failing backup is not news on every prompt.
- The text says *what happened + who fixes it*, never an account, link or key id (the brief reaches members' sessions).

### 5.4 SOP / SKILL.md text (`the-phd-engineer/SKILL.md`)

(Line numbers as of 2026-12-14: companion-skills table at line 215, "Destructive or irreversible steps still gate" at
191, the "never ask for, paste or print a token" rule at 139.)

1. **Companion-skills router** — new row: "Operating the dashboard itself: backup, restore, moving it to a new project
   → [`references/ops-skills.md`](references/ops-skills.md) (the `phd-workspace-backup` skill)."
2. **Destructive steps still gate** — add: "Before a bulk change to the dashboard's own data (an import, a migration
   script, `restore-backup`), call `phd_backup_status`. If the last good backup is older than a day, ask the person to
   press **Back up now** in Settings → Backups and wait for it."
3. **Credentials rule** (the line "never ask for, paste or print a token") — extend to: "…a token, a password, **the
   backup recovery key or an OAuth client secret**. Those go from the person's keyboard into the dashboard, Secret
   Manager or a hidden prompt — never into the chat, a file you write, or a command's arguments."
4. **Reference files** — add the `references/ops-skills.md` line (a router of the same shape as
   `references/design-skills.md`: one row per `ops/` skill, "read the router, then ONE file").

No change to the dashboard-pushed SOP template (ADR-012): backups are a workspace concern, not a project's.

---

## 6. Skill files

### 6.1 New family `the-phd-engineer/ops/`

`scripts/sync-skills.mjs` deletes and re-copies `devops/`, `programming/` and `databases/` from upstream — a hand-written
skill there would be wiped. So hand-written skills about operating The PhD Engineer itself get their own family,
`ops/`, which the sync never touches (asserted by a test).

```
the-phd-engineer/references/ops-skills.md the family's router (same shape as design-skills.md); SKILL.md's table points here
the-phd-engineer/ops/
  README.md                               what the family is; "hand-written, not synced"; one row per skill
  phd-workspace-backup/
    SKILL.md
    references/
      google-setup.md                     the OAuth client, Audience/publishing status, scopes, the secret, the redeploy; screenshots-free, step by step
      restore-runbook.md                  the three scenarios of §2.6, each as a numbered checklist with every command; the PHD_SECRET recipe; blue/green switch and switch-back
      archive-format.md                   §3.6 verbatim + how to open a part with the standard age CLI and tar (for a person without the repository)
      troubleshooting.md                  every error code of §7 → what it means, who fixes it, the exact steps
```

### 6.2 `ops/phd-workspace-backup/SKILL.md`

Frontmatter:

```yaml
---
name: phd-workspace-backup
description: >-
  Back up and restore The PhD Engineer workspace (the hosted dashboard's database and files) with the daily Google
  Drive backup: setting it up (Google OAuth client, Drive connection, recovery key), checking whether backups are
  healthy (phd_backup_status, phd backup), explaining a failed backup, verifying one, and restoring a backup into a new
  Google Cloud project, a new Firestore database or a local emulator with npm run restore-backup. Use whenever the
  person asks about backing up, restoring, recovering, migrating or moving their PhD Engineer dashboard data, mentions
  the Google Drive backup or its recovery key, or before a destructive change to the dashboard's own data. Not for
  adding backup features to the person's own applications.
---
```

Section outline:

1. **What a backup is** — 6 lines: daily, encrypted, Google Drive folder per backup, keep N, what is left out (and why
   the person signs in again / runs `phd login` after a restore).
2. **Hard rules** — never ask for, read (`cat`, Read tool, `grep`), print, upload or pass as an argument the recovery
   key or the OAuth client secret; secrets are typed by the person into the dashboard, Secret Manager (`read -rs`
   pattern) or the restore script's hidden prompt; a restore and a service switch are the person's steps — Claude
   prepares the commands and waits; never delete anything in the backups folder by hand.
3. **Is it healthy?** — `phd_backup_status` / `phd backup`; the four states; what to tell the person for each.
4. **Setting it up** — the five steps of §2.1 A–D, pointing at `references/google-setup.md`; the Testing-mode 7-day trap.
5. **When a backup failed** — the code table (short), link to `references/troubleshooting.md`.
6. **Restoring** — choose the scenario (project gone / data damaged / just look) → `references/restore-runbook.md`;
   always `--verify-only` first; the empty-target rule; the after-restore checklist.
7. **Before risky dashboard changes** — check status, ask for Back up now.
8. **What this skill does not do** — backups of the person's own apps (→ devops skills), Firestore PITR setup (it points
   at `deploy/README.md`).

### 6.3 Install and package

- `lib/install.mjs`: generalize `BUNDLED_SKILLS` (today a flat list of the seven design names, copied from
  `design/<name>`) to a list of `{ family, name }` — add `{ family: "ops", name: "phd-workspace-backup" }` — and give
  `installBundledSkills(env, { root, families })` a family filter. Installed **top-level** into the skills directory with
  the `.phd-bundled` marker, exactly as the design skills (so it triggers on its own description; refreshed on
  `phd setup`; a folder without the marker is the person's and is left alone). **Correction:** `phd setup --remove`
  does *not* remove bundled skills today — it leaves them in place and says so; that stays.
- `lib/commands/setup.mjs`: today step 1b runs `installBundledSkills(env)` only `if (!args.noSkill && !args.noDesign)`.
  With one list, `--no-design` would also drop the backup skill. Step 1b becomes two calls — design family (skipped by
  `--no-design`) and ops family (skipped only by `--no-skill`) — with their own result lines; the `--remove` "Left in
  place" sentence names both.
- **One mechanism with the deploy design.** `platform/deploy.md` (§6.2, "Cross-design reconciliation") introduces a
  skills manifest whose `installTopLevel` list replaces `BUNDLED_SKILLS`. Whichever lands second converts the other: the
  manifest gains `{ "id": "ops", "dir": "ops", "router": "references/ops-skills.md", "source": "repo" }` and the
  `installTopLevel` entry `{ "family": "ops", "name": "phd-workspace-backup" }`; `install.mjs` then reads only the manifest.
- `package.json` `files`: add `"ops/"`.
- `README.md` (agent) Layout section: the `ops/` row; command table: `phd backup`.

---

## 7. Security analysis

Assets: the workspace data (all projects, transcripts, files, user records with password hashes, audit), the Google
refresh token, the recovery key, the backup archives in a place outside Google Cloud, and the ability to write into a
fresh deployment (restore).

| # | Threat | How the design closes it |
|---|---|---|
| T1 | **Someone reads the backups in Google Drive** (the account is shared, compromised, or a folder is shared by mistake) | Every byte of workspace content is age-encrypted (X25519 + ChaCha20-Poly1305) to a key that is not in Drive. Plaintext in Drive: README, MANIFEST (names, sizes, hashes, kid, timestamps) and folder names — no workspace content, no user names. The UI and the key file say "not in the same Google Drive". |
| T2 | **A forged or altered backup is restored** (someone with Drive access swaps a part, or builds a new backup to the public recipient to plant an owner account) | MANIFEST MAC with a key derived from the **identity** (not the public recipient) binds every file hash; a forger who knows only `age1…` cannot produce it. `meta/part.json` binds each part to the run inside the encryption. Restore checks MAC + hashes before writing anything; writes only included tables/collections of the script's own plan registry; refuses excluded names (`tokens`, `sessions`, `oauthClients`, …) outright; requires an empty target. |
| T3 | **The database leaks the Google refresh token** | Sealed with `encryptSecret` (AES-256-GCM, key from `PHD_SECRET`) with `purpose` and `clientId` inside the ciphertext — a sealed value copied into another field or another deployment does not open. `drive.file` limits the token to files this app created. `settings/backup` is excluded from backups. Disconnect revokes at Google. |
| T4 | **An owner exfiltrates the workspace to their own Drive** (or keeps receiving it after being removed) | Only owners (admin scope + `person()`) can connect; `backup.connected` is audited with the account; Settings → Backups shows the account to every owner; each slice checks the connector is still an active owner, else `connector_not_owner` and backups turn off. An owner can already export data through the app — this adds no new power, but makes it visible. |
| T5 | **Anyone calls `/api/cron/backup`** | Constant-time `PHD_CRON_SECRET` check (existing pattern); the route takes no parameters; leases make extra calls cheap no-ops ("busy"/"idle"); Cloud Run `--max-instances 3` caps parallel cost. **Pre-existing, left open:** `deploy.sh` puts the cron secret on the `gcloud scheduler jobs … --headers "Authorization=Bearer …"` command line and Cloud Scheduler stores it in the job's config (readable with `cloudscheduler.jobs.get`). The backup job repeats the housekeeping pattern rather than inventing a second one; moving all cron jobs to Scheduler OIDC tokens verified by the app is recorded in Critic notes. |
| T6 | **OAuth CSRF / code injection / mix-up** on connect | **Signed** (not encrypted — `sealEnvelope` signs), HttpOnly, path-scoped, 10-min state cookie with a nonce, the PKCE verifier and the user id — the same construction as the sign-in flow; PKCE S256; fixed redirect URI from `publicOrigin()` (`PHD_PUBLIC_URL` first); the callback requires the **same signed-in person** who started it (and `person()` + admin again); `include_granted_scopes=false` and an explicit check that `drive.file` was granted and a refresh token returned. |
| T7 | **Secrets in logs or responses** (refresh/access tokens, OAuth code, session URI, identity) | Access tokens live in memory per slice; error messages are built from codes, never from upstream bodies or URLs (`explain()` pattern of `gcsObjects.ts`); the session URI (a bearer capability) is never stored in Firestore or logged — a lost session restarts the part instead; the identity appears in exactly one response (`POST …/key`, `no-store`). `test/secBackup.test.ts` greps every response, log line and stored doc for the fake server's token strings. |
| T8 | **SSRF / request redirection** | Endpoints are constants; `redirect: "error"`; the resumable `Location` must have the API's origin; `PHD_GOOGLE_API_EMULATOR` is honoured only when `NODE_ENV !== "production"` and only for a loopback host (and Settings → Cloud warns if set in production). Drive `q` strings are built from fixed text and validated hex/ids. The restore's `--from-drive` argument is parsed to a folder id by a strict pattern and the URL itself is never fetched (§4.6). |
| T9 | **A malicious archive attacks the restore machine** (path traversal, symlinks, decompression bomb, huge entries) | Restore verifies the MAC first (only the key holder can make a valid archive). Then, defence in depth: tar reader accepts only regular-file entries (`0`/`\0`) and PAX headers; no symlink/hardlink/device entries; paths must match the §3.6 shapes; object keys must survive `cleanObjectKey` unchanged; `--extract` refuses `..`, absolute paths and NUL and writes only under the given empty dir; caps per entry (`ENTRY_MAX` for NDJSON, `OBJECT_MAX` for objects), per part (plain bytes ≤ 2 × `PART_MAX_PLAIN` before aborting), and gunzip output bounded by the index. |
| T10 | **A restore resurrects access** (revoked tokens, old sessions, a removed person's invite) | Excluded at backup time (§3.7) and refused at restore time. Users *are* restored — a person removed after the backup comes back: the checklist's last line ("check the people and owners") and `settings/restored` tell the owner. |
| T11 | **Different `PHD_SECRET` on the target** | Sealed fields (`forge_credentials`) restore as stored. `secretKeyId` in the catalog vs the target lets the script say "sealed git credentials will not open here" when it can; the new "Stored git credentials" cloud check reports it after deploy. Recipe (runbook): to keep them, create the new project's `<service>-secret` **before** the first deploy, typed by the person with the `read -rs` pattern from their password manager — `deploy.sh` never rotates an existing secret (ADR-014). **Caveat:** the deploy generates `PHD_SECRET` and nobody ever sees it, so in the "project is gone" scenario the old secret is normally gone too — the expected outcome there is "add the git credentials again", which the cloud check reports. Blue/green inside the same project keeps the same secret, so sealed fields open with no step. Password sign-in is **not** affected: scrypt hashes are not peppered with `PHD_SECRET` (`auth/crypto.ts`). The backup's own key is independent of `PHD_SECRET` (the recovery key), so a backup is never lost with the secret. |
| T12 | **Retention deletes someone else's files**, or another deployment's backups in the same Drive | `drive.file` already limits visibility to this OAuth client's files; additionally every delete is filtered by `appProperties.phdWorkspace == settings.workspaceId` and `phdKind`. Two deployments sharing one Google account and one client never prune each other. |
| T13 | **Retention destroys the good backups** (bug, failing runs, cancelled runs) | Retention runs only inside a successful finalize and counts only `phdComplete=1` folders; failed runs never delete completed backups; `keep ≥ 1`. A run's own folder is the newest complete one, so it is never pruned by itself. |
| T14 | **Two writers corrupt a run** (two instances, scheduler retry + browser pump, a deploy mid-slice) | Create-only leases and part records (§4.3); a loser deletes its own Drive upload; finalize removes orphans; MANIFEST is the commit point. |
| T15 | **Denial of wallet** (Firestore reads, egress, Drive quota) | One full read per day ≈ the document count (shown in Settings as "about N reads per backup"); manual 6/day, verify 3/day; slice time caps; quota pre-check; a run older than 20 h is abandoned. Cloud Run min-instances stays 0 — the hourly tick is a few ms when idle. |
| T16 | **The recovery key leaks** from the app | Shown once to a person (not a token, not MCP, not `phd`), `no-store`, never put in the DOM; the confirmation's hash prefix is computed by the browser from the saved file and never sent by the server; Claude's rules forbid reading or printing it. Stored sealed in `settings/backup` (excluded from backups) so the server can run verify drills — see T18. Replace key → new backups use the new key; the old key can only open backups made before. |
| T17 | **XSS in the dashboard steals data via the backup panel** | Not new: an XSS can already read the workspace. The panel renders server strings as text (React), the key download is a Blob. Accepted. |
| T18 | **A compromised server (or `PHD_SECRET` + database) reads old backups** | The server holds the sealed identity (needed for verify drills). Someone who has both the database and `PHD_SECRET` already has the live data, so old backups add little. **Accepted and documented**; the alternative (the person keeps the only key, no server verify) is recorded in §10 D6. |
| T19 | **Compression side channel** (CRIME-style) | No attacker-chosen data is compressed with secrets across an interactive channel; archives are written once. Negligible. |
| T20 | **Network tampering** | All Google endpoints are `https://`; `fetch` validates TLS; the emulator override is local only. Integrity is end-to-end anyway (MAC + age AEAD). |
| T21 | **The connection silently dies after 7 days** (External app left in "Testing") | Setup step 2 says "In production" (or Internal); on `invalid_grant` the run fails with `google_reconnect`, health turns `failing`, and the text names the Testing-mode cause first. |
| T22 | **Over-broad Google access** | `drive.file` only (non-sensitive): the app sees only what it created; no `drive`, no `drive.readonly`, no Picker in v1. |
| T23 | **The restore operator's credentials** | `--from-drive` uses the operator's own gcloud token (which may have full Drive access) — kept in memory, passed only to `googleapis.com`, never logged; documented. `--from <dir>` (the documented path) needs no Google Drive token at all. |
| T24 | **Two finalizers race and commit a broken backup** (a stale slice and a fresh one both reach the end) | Finalize records are create-only; before the MANIFEST every recorded file is checked present; nothing deletes a recorded file; the orphan sweep runs after the MANIFEST (§4.3). Tested by racing two finalizers in `backup.test.ts`. |
| T25 | **A run or the next start is wedged forever** (a winner crashes between two writes) | Starting a run is the create of the run document (no separate lease to orphan); a caller that collides with an expired slice lease advances `slices` itself (§4.3). Tested. |
| T26 | **An admin-scoped API token reads or drives backups** | `person()` on every `/api/settings/backup/**` route, reads included (§4.1); tokens get 403 `person_required`. |
| T27 | **Plaintext copies on the operator's disk** (`--extract`) | Written `0700`/`0600` under `umask 077` into a directory that must be empty; the script prints that the folder holds password hashes and transcripts and should be deleted after use. |

**Error codes** (each has one sentence of "what happened" + "what to do", in `status.ts` and the troubleshooting
reference): `not_configured`, `not_connected`, `key_unconfirmed`, `key_exists`, `key_mismatch`, `google_reconnect`
("Google stopped the access — a client left in Testing expires after 7 days. Connect again."), `scope_missing`,
`connector_not_owner`, `drive_full`, `drive_rate_limited`, `drive_unreachable`, `upload_mismatch`, `too_long`,
`store_read_failed`, `cancelled`, `verify_failed`, `busy`, `internal`, `key_unreadable` ("The recovery key stored on
this deployment can no longer be opened — its PHD_SECRET changed. Create a new recovery key."), `needs_sign_in`;
restore-only: `bad_mac`, `bad_format`, `hash_mismatch`, `target_not_empty`, `refused_entry`, `ambiguous_backup`.

---

## 8. Tests and docs

Dashboard tests follow the house pattern: `test/*.test.ts`, run by `npm test` on the memory store and the fs object
store; the Firestore leg lives in a `*.firestore.test.ts` twin that runs a shared suite and is **skipped** unless
`FIRESTORE_EMULATOR_HOST` is set (as `store.firestore.test.ts` / `docstore.firestore.test.ts` do). **Nothing talks to
Google**: every Google endpoint is served by `test/fakeDrive.ts` on `127.0.0.1` via `PHD_GOOGLE_API_EMULATOR`. Agent
tests: `node --test test/`.

### 8.1 Dashboard tests

| File | Group | What it proves |
|---|---|---|
| `test/objects.test.ts` (add cases) | G1 | `listAfter`: key order, the cursor key itself excluded, `limit`, prefix boundary (`drive/` does not return `drive-x/`), `.keep` and folder markers skipped, a page that ends inside a nested folder resumes correctly, a non-empty adapter `root` prefix, a key with an astral character (code-point order on both backends) — on fs, and on GCS when `STORAGE_EMULATOR_HOST` is set |
| `test/backupPlan.test.ts` | G2 | every name in `TABLES`, every collection constant and partition function in `collections.ts` and every `BUCKET_LAYOUT` prefix is classified with a reason; the excluded set is exactly §3.7's (`api_keys`, `sessions`, `tokens`, `invites`, `oauthClients`, `oauthCodes`, `deviceCodes`, `rateLimits`, `live`, `agentState`, `backupRuns`, `backupParts`, `backupLeases`, doc `settings/backup`); the walk order is deterministic; `includeTranscripts: false` drops only `claude/sessions/`. **Fails when anyone adds a table, collection or prefix without classifying it.** |
| `test/backupTar.test.ts` | G2 | writer → reader round trip of ustar + PAX (names > 100 bytes, UTF-8, sizes ≥ 8 GiB headers via PAX); entries close at `ENTRY_MAX`; the reader rejects symlink/hardlink/device entries, `..`, absolute paths, NUL, a size beyond its cap, and a truncated stream; when a system `tar` exists, `tar -tzf` lists a part (skipped otherwise) |
| `test/backupCrypto.test.ts` | G2 | fixed vectors for `kid`, `check`, `macKey`, `secretKeyId`; streaming age round trip of a 20 MiB input; recovery-file parse ignores `#` lines and CRLF; MAC over canonical JSON is key-order independent; **a MANIFEST re-signed with a key derived from the recipient fails**; a different identity fails; when the `age` CLI exists, it decrypts a part made by the app (skipped otherwise) |
| `test/fakeDrive.ts` | G3 | helper, not a test: token / revoke / userinfo / about / files (create, list with the `q` subset the app uses, get, `PATCH` of `appProperties`, `alt=media`, delete — a folder delete removes its children) / resumable upload; allows **duplicate names** in a folder, like Drive. **Enforces** chunk sizes that are multiples of 256 KiB except the last, `Content-Range` arithmetic, `308` + `Range`; fault injection: accept only part of a chunk, drop the session (`404`), `429`/`503`, `403 storageQuotaExceeded`, `401` once, `invalid_grant`, wrong `md5Checksum`, a `Location` on another origin; quota numbers; records every request (for "no token in logs" checks) |
| `test/backupDrive.test.ts` | G3 | the Drive client against the fake: aligned chunks; resume after a partial `308`; restart after `404`; backoff then `drive_rate_limited`/`drive_unreachable`; refresh on `401`; `invalid_grant` → `google_reconnect`; `upload_mismatch`; a `Location` to another origin refused; `PHD_GOOGLE_API_EMULATOR` ignored when hosted or not loopback; error messages and thrown errors contain no token, code or session URI |
| `test/backupSuite.ts` | G4 | shared suite for the two files below |
| `test/backup.test.ts` / `test/backup.firestore.test.ts` | G4 | seed a workspace (projects, cards, groups, users, sessions, tokens, invites, `claudeTurns`/`claudeParts` partitions, `gitSnapshots`, sealed forge credentials, binary row values, objects in every prefix incl. a > 1 MiB binary); run the engine to completion with **tiny caps** (parts of 1 MiB, slices of a few hundred ms) so it spans many slices and parts; **restore into an empty store** with `restore.ts` and assert included data is byte-equal and excluded data is absent; then: a slice killed mid-part resumes and the orphan Drive file is removed after the MANIFEST; two `tick()`s in parallel → exactly one works, part ids unique; two callers computing the same next run id → one run; a stale caller backs off; **a lease winner that "crashes" between its create and its `slices` patch does not wedge the run** (the next call after `until` moves on); **two finalizers racing** → one MANIFEST, every file it names exists, the loser's uploads are gone; a slice whose Drive fake stalls stops within deadline + 2 min (fake clock); `key_unreadable` after `PHD_SECRET` changes; retention keeps `keep` complete backups, only after a success, never another workspace's folder, deletes incomplete folders after 48 h; cancel; `verify` passes and detects a swapped part, a flipped byte, a dropped part; quota pre-check; `connector_not_owner`; `too_long`; due logic across time zones and a DST change; a manual success within 12 h satisfies the day; at most 3 scheduled attempts a day |
| `test/backupRestore.test.ts` | G4 | restore refusals on hand-built archives: `bad_mac`, `bad_format` (unknown major version), `hash_mismatch`, `target_not_empty`, an excluded collection inside a validly-MACed archive (`refused_entry`), an unknown table (newer backup) refused, a retired table skipped with a note, retired columns dropped, an object key that `cleanObjectKey` changes refused; duplicate file names in the source (picked by SHA-256), two different valid MANIFESTs (`ambiguous_backup`); an existing object is kept without `--overwrite-objects`; the audit line is written before `restore()` resolves; `--extract` writes only under its directory, with `0700`/`0600` modes |
| `test/secBackup.test.ts` | G5 | members get 403 on every `/api/settings/backup/**`; an owner's **token** (even with `admin`) gets 403 `person_required` on every route there, **reads included**; in the open local posture every write answers `409 needs_sign_in`; `GET /api/cron/backup` is 405 and a query string changes nothing; the `POST …/key` body has no `check`, and confirming with the check of a different identity fails; `/api/cron/backup` without / with a wrong secret → 401 and does nothing; the callback rejects a missing/foreign/expired state cookie, a different signed-in person, a missing refresh token, a grant without `drive.file`; the identity appears only in the `POST …/key` response, with `no-store`; no response, audit detail, live event, log line or stored document contains the fake server's refresh/access token strings or the identity; `GET /api/backup/status` carries no account, link or kid |
| `test/backupRoutes.test.ts` | G5 | the happy path through the routes against the fake: start → callback → root folder created → key → confirm → PATCH on → `run` (202) → `run/step` until done → status healthy → history → disconnect revokes; `409 busy`, `429` after 6 manual runs, `key_exists`, `key_mismatch`; audit events written; live events carry no details |
| `test/mcp.test.ts` (update) | G5 | `phd_backup_status` is listed with scope `read` (no exact total is pinned: the file asserts `>= 55`); its output equals `GET /api/backup/status`; `tools.ts` imports no handler from `@/app/api/settings/` |
| `test/secDataBriefing.test.ts` (add a case) | G5 | the "Workspace backup" section appears only when failing, only on start/resume/compact, within budget, with no account/link/kid |
| `test/deploy.test.ts` (**unchanged**, must pass) | G1/G7 | its existing checks cover the new work: every `PHD_*` set between `service_settings() {` and `release() {` is read somewhere under `src/lib` or `src/app/api` (`PHD_GDRIVE_CLIENT_ID`, and `PHD_GDRIVE_CLIENT_SECRET` from the `--update-secrets` string — both read in `src/lib/backup/google.ts`), and `deploy/firestore.indexes.json` equals the generated object (TTL for `backupRuns`, `backupLeases`) |
| `test/secDeployBackup.test.ts` | G7 | with the `secDeploy2Harness.ts` fake gcloud: `drive.googleapis.com` is enabled; the gdrive secret is wired **only** when it exists in Secret Manager and is never created, read or printed by the script; `PHD_GDRIVE_CLIENT_ID` is passed as plain env; the service account is granted `secretAccessor` on the gdrive secret when it exists (the same loop as the sign-in secrets); the `<service>-backup` scheduler job is created (`23 * * * *`, `Etc/UTC`, `--attempt-deadline 1800s`, the existing cron-secret header) only when the client id is configured (in this run or already on the service), updated idempotently on re-deploy; `--remove-backups` removes the env, secret binding and job and nothing else; the summary prints the redirect URI |
| `test/restoreScript.test.ts` | G7 | runs `scripts/restore-backup.mjs` as a child process against the memory/fs backends and a fixture backup made by the engine: `--verify-only`, `--dry-run`, `--extract`, a full restore, `--json` shape, exit codes; the identity via `--identity` works, an `--identity` value that is not a path is refused, the key never appears in stdout/stderr; `--from-drive` with a stub `gcloud` on `PATH` and the fake Drive; `--from-drive` refuses a non-Drive URL and an id with other characters (usage error, **no request made** — the fake records none); `--overwrite-objects` with `--yes` is refused |
| `test/cloudStatus` cases (in `secBackup.test.ts`) | G5 | the "Backups" check is never `fail`; "Stored git credentials" warns when a sealed row does not open |

UI (G6) is covered by the route tests plus the manual check of §8.3; the panel's pure helpers (state → copy, the check
comparison, the hour list) live in `src/components/backup/state.ts` and are tested in `test/backupPanelState.test.ts`.

### 8.2 Agent tests (`the-phd-engineer/test/`)

| File | Group | What it proves |
|---|---|---|
| `test/backup.test.mjs` | G9 | `phd backup` against a local stub server: the four states print as specified; `--json`; `--check` exit codes; 404 → the "older dashboard" fix line; not logged in → `phd login` fix; server strings go through `printable()` (control characters stripped); `phd status` shows the backup line only when failing/off |
| `test/ops-skills.test.mjs` | G9 | `ops/phd-workspace-backup/SKILL.md` frontmatter parses (`name`, `description` ≤ 1024 chars); every `references/*.md` it names exists; `references/ops-skills.md` lists it; `installBundledSkills` installs it top-level with `.phd-bundled`; `phd setup --no-mcp --no-design` **still** installs it, `--no-skill` does not; `scripts/sync-skills.mjs` never touches `ops/` (its `FAMILIES` list has no `ops`); the skill text contains the "never ask for, read or print the recovery key" rule; no file under `ops/` contains a **complete** key-shaped string — `AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}`, `GOCSPX-[A-Za-z0-9_-]{20,}`, `ya29\.[A-Za-z0-9_-]{20,}`, `1//0[A-Za-z0-9_-]{20,}` (the docs' placeholders such as `AGE-SECRET-KEY-1…` must still pass, so a bare prefix is not the pattern) |
| `test/design-skills.test.mjs` (update) | G9 | its "SKILLS in the vendoring script and BUNDLED_SKILLS in setup name the same seven skills" assertion compares the vendoring list with the **design-family** entries of the new `{ family, name }` list (today it deep-equals two flat name lists and would break) |
| `test/cli.test.mjs` (update) | G9 | HELP lists `backup` |

### 8.3 Manual check before release (no real Google in CI)

One run against a **test** Google account and a scratch project by the person releasing (never by an agent): connect,
key, Back up now, open the folder in Drive, `age -d` one part by hand, `restore-backup --verify-only --from-drive`,
restore into the emulator. Recorded in the PR, without any key or token.

### 8.4 Docs to update

| Doc | Change | Group |
|---|---|---|
| `ARCHITECTURE.md` | new ADR "Workspace backups to Google Drive" (**next free number at merge** — today the file ends at ADR-015; cloud-docs `SPEC.md` takes ADR-016 to ADR-019, local-data also claims ADR-016, and `platform/deploy.md` expects ADR-021 after this one): context (GCP-native backups die with the project), decision (app-level encrypted export, slices, create-only records, CLI restore), consequences, the comparison of Appendix A. ADR-007's line "backups are Google Cloud's" (and the ROADMAP row that repeats it) gets "*(revised by ADR-0xx)*" | G8 |
| `docs/cloud-contract.md` | §1 env table (`PHD_GDRIVE_CLIENT_ID`, `PHD_GDRIVE_CLIENT_SECRET`, `PHD_GOOGLE_API_EMULATOR`); §2.3 `listAfter`; §8 item 5 reworded ("the local-era storage/backup settings were removed; hosted backups are §15"); new **§15 Backups** — the plan, the format id, the routes, the scheduler call, the restore contract | G8 |
| `README.md` (dashboard) | features line; "npm run restore-backup" under scripts; the docs table row for deploy/README.md says "backups and restore" | G8 |
| `START-HERE.md` | after the first deploy: "Turn on backups: Settings → Backups" | G8 |
| `ROADMAP.md` line 55 (the "Removed" table row "…backup/restore of a data folder — hosted on Firestore; backups are Google Cloud's (ADR-007)") | keep the removal (the *local folder* backup is gone) and change the reason to "backups: daily to Google Drive (ADR-0xx) + Google Cloud's PITR as a complement" | G8 |
| `src/lib/guide.ts` (~239) | the in-app Guide's **Backups** paragraph: Settings → Backups first, PITR second | G8 |
| `deploy/README.md` | options table (`PHD_GDRIVE_CLIENT_ID`); "Backups" section rewritten: *Google Drive backups (in the app)* with the setup steps and the secret pattern, *Google Cloud's own* kept as the complement, new **Restore from Google Drive** (the three scenarios) | G7 |
| `deploy/TUTORIAL.md` | one plain-language step: turning on backups | G7 |
| `src/lib/README.md` | `backup/` module row; the rule "the recovery key leaves the server once" | G4 |
| `src/lib/backup/README.md` (new) | the module map (plan, tar, crypto, format, google, drive, export, runner, settings, status, restore, limits), the run lifecycle diagram, the invariants (create-only, MANIFEST last, retention after success) — the A1 component doc for the folder | G4 |
| `src/lib/store/README.md` | `listAfter`; the three new collections and why they are not backed up | G1 |
| `src/app/api/README.md` | **remove** the stale local-era `settings/storage/ · settings/backup/` row; add `settings/backup/**`, `backup/status`, `cron/backup` | G5 |
| `src/components/README.md` | **remove** the stale `StorageSettings.tsx` row; add the `backup/` folder | G6 |
| `src/components/backup/README.md` (new) + `BackupsPanel.md` | the A1 component docs: states A–E, live events, the pump loop | G6 |
| `the-phd-engineer/README.md` | command table `phd backup`; Layout `ops/`; Troubleshooting: "backup failing" | G9 |
| `the-phd-engineer/lib/commands/README.md` | `backup.mjs` row; the `setup.mjs` row says the ops skill is installed unless `--no-skill` | G9 |
| `the-phd-engineer/the-phd-engineer-project-dashboard endpoints.md` | `GET /api/backup/status`, `phd_backup_status` | G9 |
| `the-phd-engineer/ops/README.md` (new) | the family | G9 |
| `the-phd-engineer/references/ops-skills.md` (new) | the family's router | G9 |
| `the-phd-engineer/test/README.md` | the two new test files | G9 |

---

## 9. BUILD GROUPS

`D/` = `the-phd-engineer-project-dashboard/`, `A/` = `the-phd-engineer/`. C = create, M = modify. **No file appears in
two groups.** Where a group needs something from a file another group owns, it says what (the "needs" column).

```
G1 store seams ─┬─► G2 format+crypto ─┐
                │                      ├─► G4 engine ─┬─► G5 routes+Claude ─┬─► G6 UI (final wiring)
                └──────────────────────┤              │                     └─► G9 agent (final check)
G3 google ─────────────────────────────┘              └─► G7 ops (restore script; deploy.sh part has no dependency)
G8 dashboard docs: starts at once from this design; final pass after G5 and G7
```

**Every group follows the house rules**: `>>> WHY / >>> RULE / >>> RESTRICTION` comments at the decisions (the
create-only lease, MANIFEST-last, retention-after-success, the emulator restriction, "the identity leaves the server
once"); a component doc per non-trivial file (`src/lib/backup/README.md` has a section per module, `BackupsPanel.md`
for the panel, the route table in `src/app/api/README.md`, the restore script's header comment plus `deploy/README.md`
— `scripts/` has no README today; if one appears, add a row); no native `<select>`, no emoji in UI chrome; dashboard
checks `npm test` **and** `FIRESTORE_EMULATOR_HOST=… npm test`; agent checks `node --test test/`. Builders work in
their own worktree, never run anything against real Google, and never put a token, client secret or key — real or
realistic-looking — in code, tests, fixtures or docs (fixtures generate keys at test time).

### G1 — Store seams (no dependency)

| C/M | File |
|---|---|
| M | `D/src/lib/store/types.ts` — `ObjectStore.listAfter(prefix, after, limit)` with its `>>> RULE` comment |
| M | `D/src/lib/store/gcsObjects.ts` — `listAfter` via `getFiles({ prefix, startOffset, maxResults, autoPaginate: false })` |
| M | `D/src/lib/store/fsObjects.ts` — `listAfter` over the sorted walk |
| M | `D/src/lib/store/index.ts` — the lazy `getObjectStore()` facade forwards `listAfter` |
| M | `D/src/lib/store/collections.ts` — `BACKUP_RUNS = "backupRuns"`, `BACKUP_LEASES = "backupLeases"`, `backupParts(runId)`; both flat names into `FLAT_COLLECTIONS` and `TTL_COLLECTIONS` |
| M | `D/deploy/firestore.indexes.json` — regenerated with `npm run indexes` (TTL overrides only; no composite index) |
| M | `D/src/lib/store/README.md` |
| M | `D/test/objects.test.ts` |

### G2 — Archive format and crypto (needs from G1: the three collection names, to classify them)

| C/M | File |
|---|---|
| C | `D/src/lib/backup/limits.ts` — §3.8 caps (all but `UPLOAD_CHUNK`) |
| C | `D/src/lib/backup/plan.ts` — §3.7 registry, `freezePlan(settings)`, walk order, `isIncluded(kind, name)` |
| C | `D/src/lib/backup/tar.ts` — streaming ustar + PAX writer and a strict reader (regular files only) |
| C | `D/src/lib/backup/crypto.ts` — identity/recipient, `kid`, `check`, `macKey`, `secretKeyId`, age encrypt/decrypt streams, recovery-file render/parse |
| C | `D/src/lib/backup/format.ts` — `phd-backup/1` shapes (MANIFEST, catalog, part meta, index line), canonical JSON + MAC, entry path builders/parsers, the row codec (`{"$bytes"}`) |
| M | `D/package.json` — dependency `"age-encryption": "0.3.1"` (exact; checked 2026-12-14) and script `"restore-backup": "node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs scripts/restore-backup.mjs"` (the file itself is G7's) |
| M | `D/package-lock.json` — from `npm install age-encryption@0.3.1` (in the build worktree, not here) |
| M (only if needed) | `D/next.config.ts` — add `"age-encryption"` to `serverExternalPackages` **only if** `next build` with `output: "standalone"` fails to bundle it (Appendix B). No other group touches this file. |
| C | `D/test/backupPlan.test.ts`, `D/test/backupTar.test.ts`, `D/test/backupCrypto.test.ts` |

### G3 — Google OAuth and Drive client (no dependency)

| C/M | File |
|---|---|
| C | `D/src/lib/backup/google.ts` — config (`PHD_GDRIVE_CLIENT_ID/SECRET`, read at point of use), API bases + the emulator rule, auth URL + PKCE, code exchange, refresh, revoke, userinfo |
| C | `D/src/lib/backup/drive.ts` — about, folder create/find, list (`q` builder), resumable upload as a `WritableStream` with `UPLOAD_CHUNK`, download stream, delete; error → code mapping |
| C | `D/test/fakeDrive.ts`, `D/test/backupDrive.test.ts` |

### G4 — Backup engine and restore core (depends on G1, G2, G3)

| C/M | File |
|---|---|
| C | `D/src/lib/backup/export.ts` — the plan walker: cursor → tar entries (rows, docs, partitions by parent, objects via `listAfter`) |
| C | `D/src/lib/backup/runner.ts` — `tick()`, `startRun()` (run-document create as the CAS), `slice()` (leases with the expired-collision advance), part records, create-only finalize records, post-MANIFEST orphan sweep, retention, verify, cancel, sweep. Takes `{ limits, now, signal }` as parameters so tests can shrink caps and drive a fake clock |
| C | `D/src/lib/backup/settings.ts` — `settings/backup` read/patch, seal/open the connection, key create/confirm/replace/retire, `workspaceId` |
| C | `D/src/lib/backup/status.ts` — `Status`, health rules, the error-code sentences |
| C | `D/src/lib/backup/restore.ts` — verify + apply (used by the script and the tests); uses `isRetiredTable`/`withoutRetiredColumns` from `rawRows.ts` (read, not modified) and `RowStore.rawWrite`/`afterImport` |
| C | `D/src/lib/backup/README.md` |
| M | `D/src/lib/README.md` |
| C | `D/test/backupSuite.ts`, `D/test/backup.test.ts`, `D/test/backup.firestore.test.ts`, `D/test/backupRestore.test.ts` |

### G5 — Routes and Claude's surface (depends on G4; its tests use G3's `fakeDrive.ts`)

| C/M | File |
|---|---|
| C | `D/src/app/api/settings/backup/route.ts` (GET, PATCH) |
| C | `D/src/app/api/settings/backup/google/start/route.ts`, `…/google/callback/route.ts`, `…/google/disconnect/route.ts` |
| C | `D/src/app/api/settings/backup/key/route.ts`, `…/key/confirm/route.ts` |
| C | `D/src/app/api/settings/backup/run/route.ts`, `…/run/step/route.ts`, `…/run/cancel/route.ts` |
| C | `D/src/app/api/backup/status/route.ts` |
| C | `D/src/app/api/cron/backup/route.ts` (the cron-secret pattern of `cron/housekeeping`) |
| M | `D/src/app/api/mcp/tools.ts` — `phd_backup_status` (read) |
| M | `D/src/lib/agentBriefing.ts` — the "Workspace backup" section |
| M | `D/src/lib/cloudStatus.ts` — checks "Backups" (≤ warn) and "Stored git credentials"; warn when `PHD_GOOGLE_API_EMULATOR` is set on a hosted service |
| M | `D/src/app/api/README.md` — remove the stale local-era row; add the new routes |
| C | `D/test/secBackup.test.ts`, `D/test/backupRoutes.test.ts` |
| M | `D/test/mcp.test.ts`, `D/test/secDataBriefing.test.ts` |

`src/lib/auth/policy.ts` and `src/proxy.ts` are **not** modified (§4.1).

### G6 — Settings → Backups UI (builds against the §4.2 contract; final wiring after G5)

| C/M | File |
|---|---|
| C | `D/src/components/backup/BackupsPanel.tsx`, `BackupSetup.tsx`, `BackupStatus.tsx`, `BackupHistory.tsx`, `RecoveryKey.tsx`, `RestoreDialog.tsx` |
| C | `D/src/components/backup/state.ts` — pure helpers (state → copy, hour options, file check compare) |
| C | `D/src/components/backup/README.md`, `D/src/components/backup/BackupsPanel.md` |
| M | `D/src/components/SettingsView.tsx` — the `backups` tab, hidden on 401/403 like Cloud; remove the stale "Backup, restore… are gone" comment |
| M | `D/src/components/README.md` — remove the stale `StorageSettings.tsx` row; add `backup/` |
| C | `D/test/backupPanelState.test.ts` |

No CSS file changes: house classes only. No native `<select>`.

### G7 — Deploy and restore script (deploy part: no dependency; script: depends on G4's `restore.ts`)

| C/M | File |
|---|---|
| M | `D/deploy/deploy.sh` — enable `drive.googleapis.com`; `SECRET_GDRIVE=${SERVICE}-gdrive-oauth-secret` added to `provision_secrets()`'s optional-secret loop (grant the service account `roles/secretmanager.secretAccessor` on it when it exists — without this the revision cannot read it) and wired with `--update-secrets PHD_GDRIVE_CLIENT_SECRET=…:latest` **only if it exists** (never created or read by the script); `service_sign_in()`'s Python list gains `PHD_GDRIVE_CLIENT_ID` so the "already on the service" check below can read it back; `PHD_GDRIVE_CLIENT_ID` from the environment as a plain env line; `schedule_backup()` → job `${SERVICE}-backup`, `23 * * * *`, `Etc/UTC`, POST `/api/cron/backup`, `--attempt-deadline 1800s`, the existing cron-secret header — created/updated only when the client id is configured (given in this run **or already on the service**: settings are merged with `--update-env-vars`, so it is read back like `service_sign_in()` does); new flag `--remove-backups` (mirrors `--remove-sign-in`) removes the env, the secret binding and the job — never the secret itself or anything in Google Drive; `status` lists the job; the summary prints the redirect URI |
| C | `D/scripts/restore-backup.mjs` — the CLI of §4.6 (argument parsing, target banner and confirmation, hidden prompt, `gcloud` token via `execFile`, report and checklist) over `src/lib/backup/restore.ts` |
| M | `D/deploy/README.md`, `D/deploy/TUTORIAL.md` |
| C | `D/test/secDeployBackup.test.ts`, `D/test/restoreScript.test.ts` |
| M | `D/test/secDeploy2Harness.ts` — **only if** the fake gcloud lacks a verb the new steps use |

### G8 — Dashboard docs (starts now from this design; final consistency pass after G5 and G7)

| C/M | File |
|---|---|
| M | `D/ARCHITECTURE.md` — new ADR (next free number at build) |
| M | `D/docs/cloud-contract.md` — §1, §2.3, §8 item 5, new §15 |
| M | `D/README.md`, `D/START-HERE.md`, `D/ROADMAP.md` |
| M | `D/src/lib/guide.ts` — the Guide's Backups paragraph |

### G9 — Agent and skill (builds against §4.4 / §4.6 contracts; final check after G5 and G7)

| C/M | File |
|---|---|
| C | `A/lib/commands/backup.mjs` |
| M | `A/bin/cli.mjs` (dispatch + HELP), `A/lib/commands/status.mjs` (the failing/off line), `A/lib/commands/README.md` |
| M | `A/lib/install.mjs` — `BUNDLED_SKILLS` generalized to `{ family, name }`, adds `ops/phd-workspace-backup`; `installBundledSkills(env, { root, families })` |
| M | `A/lib/commands/setup.mjs` — step 1b split: design family (skipped by `--no-design`), ops family (skipped only by `--no-skill`); the `--remove` "Left in place" sentence |
| M | `A/SKILL.md` — router row, destructive-step clause, credential rule, reference line |
| M | `A/README.md`, `A/package.json` (`files` + `"ops/"`), `A/the-phd-engineer-project-dashboard endpoints.md`, `A/test/README.md` |
| C | `A/references/ops-skills.md` (router) |
| C | `A/ops/README.md`, `A/ops/phd-workspace-backup/SKILL.md`, `A/ops/phd-workspace-backup/references/google-setup.md`, `…/restore-runbook.md`, `…/archive-format.md`, `…/troubleshooting.md` |
| C | `A/test/backup.test.mjs`, `A/test/ops-skills.test.mjs` |
| M | `A/test/cli.test.mjs`, `A/test/design-skills.test.mjs` (the seven-names equality now compares the design-family entries) |

The agent's MCP proxy (`A/lib/mcp.mjs`) forwards `tools/list`, so `phd_backup_status` reaches Claude with **no agent
change**.

### 9.1 Merge points with other areas being built at the same time

These files are owned by one group **here**, but other designs also touch them: cloud-docs (`clouddocs/SPEC.md` +
A1–A3), the Next.js upgrade (done, `d5dcb1a`), deploy automation (`platform/deploy.md`), local data backends
(`platform/local-data.md`) and the Mac mini hosting guide. Whoever merges second rebases; none of the changes overlap in
lines. `platform/deploy.md` already lists this design in its own coordination note and requires the two to merge one
after the other on the shared files, never in parallel.

| File | Here | Also touched by | What to keep |
|---|---|---|---|
| `D/src/lib/store/collections.ts` | G1 (3 names) | cloud-docs (`DOC_SPACES = "docSpaces"`); deploy (`deployState`, `deployEvents(targetId)`) | all name sets; `backupPlan.test.ts` classifies `docSpaces` (include), `deployState` and `deployEvents/<targetId>` (exclude — operational history, D35 of deploy.md) |
| `D/src/lib/store/rows.ts` | — (not modified) | cloud-docs (`doc_nodes`, `doc_versions` in `TABLES`; "neither is a blob table"); deploy (`project_deploy_targets`) | `plan.ts` classifies all three (include). (The first version named `MCP_SEEN` and `BLOB_COLUMNS` — those come from the superseded `design-a.md`, not from `SPEC.md`; the `$bytes` codec stays as a guard but no blob column is planned today.) |
| `D/src/lib/store/types.ts` | G1 (`listAfter`) | cloud-docs, deploy (DataStore methods) | both |
| `D/src/lib/store/index.ts` | G1 (facade forwards `listAfter`) | local-data (`s3` backend in `buildObjects`) | both; the `s3` store implements `listAfter` (S3 `ListObjectsV2` with `StartAfter`, which is exclusive) and runs the `objects.test.ts` cases |
| `D/deploy/firestore.indexes.json` | G1 | cloud-docs, deploy | regenerate after both (`npm run indexes`) — never hand-merge |
| `D/src/lib/store/bucketLayout.ts` | — (not modified) | cloud-docs (`project-docs/`) | **G2's `plan.ts` must classify the new prefix** (→ included) |
| `D/src/lib/backup/plan.ts`, `D/test/backupPlan.test.ts` | G2 | deploy G1 ("only if the backup design has already merged") | whichever lands second adds the other's names |
| `D/src/app/api/mcp/tools.ts`, `D/test/mcp.test.ts` | G5 | cloud-docs, deploy | no exact count is pinned here; deploy.md says the last to land sets any count it adds |
| `D/src/lib/agentBriefing.ts` | G5 | cloud-docs | sections in the order: SOP, feedback, **workspace backup**, open cards, … |
| `D/src/lib/cloudStatus.ts` | G5 | cloud-docs?, local-data (sqlite/postgres/s3 checks, incl. "age of the newest backup" of the local SQLite file) | both check lists; label the local one "Database file backup" so it is not confused with "Backups" (Google Drive) |
| `D/deploy/deploy.sh`, `D/deploy/README.md` | G7 | cloud-docs, deploy automation | separate functions; one `enable_apis` list; one optional-secret loop |
| `D/package.json`, `D/package-lock.json` | G2 | local-data (`store-backup` script, `pg`), deploy? | regenerate the lock after both; `restore-backup` and `store-backup` are different things (whole-workspace encrypted archive vs. a local SQLite/pg dump) and the README says so |
| `D/docs/cloud-contract.md`, `D/ARCHITECTURE.md`, `D/src/lib/guide.ts`, `D/src/app/api/README.md`, `D/README.md` | G8/G5 | cloud-docs (§12–14, ADR-016–019), local-data (ADR-016 claim), deploy (expects ADR-021) | backups take §15 and the next free ADR number at merge |
| `A/bin/cli.mjs`, `A/lib/commands/status.mjs`, `A/lib/commands/README.md`, `A/SKILL.md`, `A/README.md`, `A/package.json`, `A/the-phd-engineer-project-dashboard endpoints.md`, `A/test/README.md` | G9 | cloud-docs, deploy | both |
| `A/lib/install.mjs`, `A/lib/commands/setup.mjs`, `A/test/design-skills.test.mjs` | G9 | deploy (skills manifest, `installTopLevel`) | **one mechanism** (§6.3): whichever lands second converts the other into the manifest |
| Mac mini hosting (no Cloud Scheduler) | — | the Mac mini design | it must call `POST /api/cron/backup` hourly (launchd + `curl`), like housekeeping. The cron secret goes to `curl` from a `0600` file (`curl -H @/path/to/header-file` or `--config`), **never** on the command line, where every local process can read it |
| Local data backends (sqlite / postgres) | — | local-data | the backup walks only the `DataStore`/`DocStore`/`ObjectStore` seams, so it needs no driver change; whichever lands second runs `backupSuite.ts` under those drivers too |

---

## 10. Decisions made where the request was open

| # | Question | Default chosen | Why |
|---|---|---|---|
| D1 | Restore from the dashboard or from a CLI? | **CLI only** (`npm run restore-backup`, Cloud Shell or any terminal) | After a disaster the dashboard may not exist, and a fresh deployment cannot see the old backups with `drive.file` (they were made by an OAuth grant it does not have) without asking for a broad Drive scope or the Picker; uploading a multi-GB archive and a key through a browser to Cloud Run fights the 32 MB body cap and request time; restoring needs data-owner rights the service account should not use for this. The CLI uses the operator's own credentials, runs as long as it needs, and works into the emulator. A dashboard import can come later on the same `restore.ts`. |
| D2 | Firestore managed export / scheduled backups, or an app-level export? | **App-level export** (Appendix A); keep **PITR** recommended as the complement | Managed exports land in the same project (a Cloud Storage bucket) and die with it; their format is LevelDB, readable only by an import into Firestore; they need extra IAM (`datastore.importExportAdmin`, bucket rights) and cannot write to Google Drive; they do not include the bucket's files. The app export is portable (NDJSON + files), encrypted, goes outside Google Cloud, and restores into the emulator. |
| D3 | How to run a long job on Cloud Run? | **Hourly Cloud Scheduler tick + resumable slices (≤ 20 min)**, browser pump for "now" | No new infrastructure (Cloud Run Jobs would need their own image entrypoint, IAM, and a second deploy path); bounded by the 30-min Scheduler deadline and the 60-min Cloud Run timeout; request-based CPU is only billed while a slice runs; any instance can continue any run. |
| D4 | One archive or many files? | **A folder of parts** (≤ 256 MiB plaintext each) + catalog + MANIFEST | A crash costs one part, not the whole backup; resumable sessions are short-lived; a single huge file cannot be checkpointed across slices without storing the session URI (a bearer capability). Each part is a complete `tar.gz`, so any one opens with standard tools. |
| D5 | Encryption optional? | **Mandatory**, age X25519 + MANIFEST MAC | The archive contains password hashes, the audit log, transcripts and sealed git credentials, and goes to a consumer cloud account outside the project's IAM. "Optional" would be off. `age` is a standard, small, audited format with a pure-JS implementation and a CLI anyone can install. |
| D6 | Who holds the key? | **Server generates it, shows it once, keeps it sealed** for weekly verify drills | A person who loses the only copy loses every backup, and an unverified backup is a hope. The server copy enables "Check a backup". Trade-off (T18): a full server compromise can read old backups — it can already read the live data. Bring-your-own public key (server cannot decrypt, no server verify) is a v2 option. |
| D7 | What to leave out? | Sessions, tokens, invitations, OAuth clients/codes, device codes, rate limits, live, agent state, legacy `api_keys`, the backup's own docs and `settings/backup` (§3.7) | A restore must not revive access that was revoked after the backup, and must not carry the Google connection or key into another deployment. Everything a person made is in. |
| D8 | Re-seal secrets inside the backup? | **No — sealed fields travel as stored** | Re-sealing would put plaintext git tokens into the archive's trust domain (the recovery key). As stored, they open only with the same `PHD_SECRET`; a mismatch is detected and reported, and the person adds them again. |
| D9 | Restore into what? | **An empty target only** (new project, new database, emulator) | Merging into live data has no safe semantics for ids, refs and counters. Blue/green with a new Firestore database keeps the running service untouched until the person switches. |
| D10 | Reuse the sign-in OAuth client env? | **Separate `PHD_GDRIVE_CLIENT_ID` / secret**; the values may be the same client | Sign-in may be GitHub-only or off; Drive backup must not turn sign-in on; different redirect URIs; revoking one must not break the other. |
| D11 | Which Drive scope and place? | **`drive.file`, a folder in My Drive** | Non-sensitive scope, no Google review, sees only what it created (checked 2026-12-14). Shared drives need `supportsAllDrives` and different quota rules — v2. |
| D12 | Retention | **Keep 14** complete backups (1–60), **permanent delete**, only after a success | 14 dailies cover two weeks of "when did this go wrong"; Drive's trash counts against quota, so trashing would double the footprint for 30 days. |
| D13 | Schedule | **03:00 in the owner's browser time zone**, hourly tick, up to 3 attempts a day ≥ 1 h apart | Quiet hour for the people using it; retries absorb a transient Google outage without hammering it. |
| D14 | Full or incremental? | **Full every day**, transcripts included (toggle) | Each backup restores on its own; incremental chains multiply the ways a restore can fail. Size is visible and `keep` is adjustable. Dedup is a v2 if sizes demand it. |
| D15 | Verify | **Weekly automatic check** of the newest backup + "Check a backup" | Proves the key, the format and the upload — the failures you otherwise discover during a disaster. |
| D16 | Can Claude or `phd` start a backup? | **No** — status only | Starting runs, keys and connections are a person's actions in a browser (`person()`); a token that leaks must not be able to push data to a Drive or burn quota. Claude asks the person to press the button. |
| D17 | Who manages backups? | **Owners only** | It exports everything, including other people's records. |
| D18 | Point-in-time? | **No** — a consistent-enough walk; PITR recommended alongside | A Firestore read-time snapshot over hours of slices is not available across requests; `afterImport()` repairs derived links. |
| D19 | Restore the workspace id / Google connection? | **No** | The restored deployment is a new place: it connects its own Drive and makes a new key, so its backups never mix with the old deployment's folders. |
| D20 | tar library? | **In-house ustar + PAX writer/reader** (~300 lines) | Only regular files are needed; a strict reader is part of the restore's security (T9); one dependency less. (`tar-stream` 3.3.0, checked 2026-12-14, was the alternative.) |
| D21 | Very large objects | **Skip objects > 64 MiB**, listed in the catalog and shown as a warning | None exist today (uploads cap at 32 MB); keeps memory bounded. |
| D22 | Running out of Drive space | **Pre-check** against the last size × 1.2; fail fast with `drive_full` | Better than failing at 90 % after an hour of reads. |
| D23 | Naming | Always **"Google Drive"** in UI and docs | The app already has an in-app "Drive". |
| D24 | Time zone control | Read-only value + **"Use this browser's time zone"** | A dropdown of ~400 zones without search breaks the house Dropdown; the browser knows the right answer. |
| D25 | Where the skill lives | New hand-written family **`ops/`**, installed top-level | `sync-skills.mjs` wipes `devops/`, `programming/`, `databases/`; top-level install lets the description trigger it. |
| D26 | Create the Scheduler job always? | **Only when `PHD_GDRIVE_CLIENT_ID` is configured** (this run or already on the service); `--remove-backups` takes it away | No idle job, no cost, nothing to explain on deployments that do not use backups; the flag mirrors `--remove-sign-in`. |
| D27 | Status for members | **Yes, via `GET /api/backup/status` (read)** — state and times only | Claude in any member's session should know backups are failing and tell someone; account, folder and key stay owner-only. |
| D28 | Archive format versioning | **`phd-backup/1`**; restore refuses other majors; unknown tables refused, retired tables skipped | An old backup always restores into a newer app; a newer backup tells the operator to update the repository. |
| D29 | What "daily backup" covers | **The PhD Engineer workspace** (the dashboard's database and files) — not the apps the person deploys with the deploy-automation work | The request sits next to "cloud deploy automation" in the same task; the dashboard is the one system every deployment of The PhD Engineer has, and the only one this repository owns. Backups of the person's own servers stay with `platform/deploy.md`'s restic role (restic can reach Google Drive through rclone — a possible follow-up, flagged in Critic notes). |
| D30 | Open local posture (no sign-in) | **Backups need sign-in** (hosted, or `PHD_AUTH=required`) | The Google callback is a cross-site navigation that the open posture's same-origin trust cannot accept, and an unauthenticated local dashboard should not hold a Drive grant. The Mac mini runs with sign-in. |
| D31 | How a run starts exactly once | **The create of the run document is the CAS**; no separate "next" lease | One write instead of two, and no state in which a crash between the two blocks every later start. |
| D32 | Documented restore source | **The folder downloaded from drive.google.com** (`--from <dir>`); `--from-drive` optional | `--from-drive` needs gcloud's full-`drive` (restricted) scope, which Google or a Workspace admin may block; a browser download needs nothing but the person's Google sign-in. |
| D33 | Recovery-key confirmation | **Server never sends `check`**; the browser derives it from the chosen file | Otherwise the confirm step proves nothing — the page could confirm with the value it was just given. |

---

## Appendix A — Why an app-level export (comparison)

| | **This design** (app export → Google Drive) | Firestore managed export (`gcloud firestore export` / scheduled) | Firestore scheduled backups + PITR | Cloud Run Job running the export | Single request, single archive |
|---|---|---|---|---|---|
| Survives deletion of the project / billing | **yes** (Google Drive) | no (bucket in the project; cross-project needs extra IAM) | no | yes (same export) | yes |
| Includes the bucket's files | **yes** | no | no | yes | yes |
| Restore into emulator / another backend | **yes** (NDJSON) | import into Firestore only (LevelDB) | same project only | yes | yes |
| Encrypted by a key the person holds | **yes** | Google-managed / CMEK | Google-managed | yes | yes |
| New infrastructure / IAM | none beyond a Scheduler job | export IAM, a bucket, a scheduler or workflow | none (console toggle) | Job, image entrypoint, IAM, second deploy path | none |
| Fits Cloud Run limits | **yes** (slices) | n/a (server-side) | n/a | yes (up to 24 h tasks) | **no** — 60-min timeout, 30-min Scheduler deadline, memory |
| Crash recovery | **part-level resume** | operation retry | n/a | restart from zero unless checkpointed | restart from zero |
| Point-in-time | no | near (export is not a snapshot either) | **yes** (PITR, 7 days) | no | no |
| Visible in the app | **yes** | no | no | partly | yes |

Verdict: the app export is the only option that meets "Google Drive" and survives the project. PITR stays the best
"undo the last hour" tool and is still recommended in `deploy/README.md`.

## Appendix B — Facts and their status

| Fact | Status |
|---|---|
| `drive.file` is a non-sensitive scope; apps using only non-sensitive scopes need no full verification (brand verification optional) | checked 2026-12-14 (Google developer docs via search; exact wording: verify at build) |
| External apps in **Testing** get refresh tokens that expire after 7 days; "In production" or Internal avoids it | checked 2026-12-14 |
| Resumable upload chunks must be multiples of 256 KiB except the last; `308` carries `Range` | checked 2026-12-14 |
| Cloud Scheduler HTTP `attemptDeadline` is 15 s – 30 min (default 3 min) | checked 2026-12-14 |
| npm `age-encryption` latest **0.3.1** (typage, BSD-3-Clause; deps `@noble/*`, `@scure/base`; ESM; Node ≥ 20) | checked 2026-12-14 (`npm view`) |
| npm `tar-stream` latest 3.3.0 (not used) | checked 2026-12-14 |
| Lifetime of a resumable session URI | verify at build (only a legacy GData page says one week; the design does not depend on it: a lost session restarts the part) |
| Drive `files.sha256Checksum` field exists (with `md5Checksum`, `sha1Checksum`) | checked 2026-12-14 (field documented; whether it is populated right after upload: verify at build; optional extra check) |
| `files.delete` on a folder permanently deletes the descendants the user owns (no Trash) | checked 2026-12-14 (Drive API reference via search; the orphan code path still deletes files first if it ever differs) |
| `gcloud auth login --enable-gdrive-access` grants a token Drive accepts for the folder | verify at build; it requests the restricted full `drive` scope, which some Workspace admins block (documented restore source is the downloaded folder, `--from <dir>`) |
| Whether `drive.file` visibility is per OAuth client or per Cloud project | verify at build (matters only for D1's "a fresh deployment cannot see old backups") |
| Node in Cloud Shell supports `--experimental-transform-types` (≥ 22.7) | verify at build (same requirement as `npm run import-sqlite`; fallback `nvm install 22`) |
| `age-encryption` bundles cleanly in Next.js standalone output | verify at build (else add it to `serverExternalPackages`) |
| Drive `appProperties` are visible only to the app that set them; `properties` are visible to all apps | checked 2026-12-14 |
| Cloud Run egress to Google APIs (Drive) is free or billed | verify at build (cost note in §4.3) |
| Cloud Scheduler: 3 free jobs per billing account, then a small monthly fee per job | verify at build |

## Appendix C — Run lifecycle

```
     create run doc (create-only)        slices (each: lease .s<k>, parts p00001…)            MANIFEST written
 (due) ──────────────────────► running ───────────────────────────────────────────────► finalize ──► done ──► retention
                                  │  cancelRequested ─► cancelled (folder deleted)                    │
                                  │  slice error ─────► failed (folder deleted after 48 h)           └─► verify run (weekly)
                                  └─ no progress 20 h ─► abandoned (too_long)
```

## Appendix D — Open questions for the person (defaults already chosen above)

1. Is the owner's personal Google account the right home, or a dedicated "backups" Google account? (Default: whichever
   the owner connects; the docs suggest a dedicated account with 2-step verification.)
2. Should members' sessions see backup health? (Default: yes, state only — D27.)
3. Keep 14 — enough? (Default 14; the field allows up to 60.)
4. Does "daily backup" also mean the apps the dashboard deploys (their databases and volumes)? (Default: no — this
   design backs up the workspace only, D29; deployed-app backup would be a separate follow-up.)

## Critic notes

Adversarial review, 2026-12-14. The repository was read only; every file and function named below was opened. External
facts were checked by web search and read-only `npm view` (developers.google.com could not be fetched directly from this
sandbox, so Google facts rest on search results and are marked "verify at build" where the exact wording matters).

### Changes made (in place)

**Security**
1. Every `/api/settings/backup*` route, reads included, now calls `person(req, "admin")`. `policy.ts` only puts
   `/api/settings` in `ADMIN_PREFIXES`, so a token carrying `admin` could otherwise read folder ids, the key id and run
   history (§4.1, §4.2, T26, tests in `secBackup.test.ts`).
2. The confirm step proved nothing: the server returned `check` alongside the key. Now `POST /key` returns only
   `{fileName, file, kid}`; the browser computes the check from the file the person picks; the server compares (§2.1 C,
   §3.6, §4.2, D33, test "no check in /key").
3. Backups need sign-in (`PHD_AUTH=required`). In the open local posture the Google callback cannot be tied to a person;
   writes answer `409 needs_sign_in` (§2.1 A, §4.1, D30, test).
4. `sealEnvelope` in `src/lib/auth/http.ts` signs, it does not encrypt (its own comment says so). The design treated the
   state cookie as sealed; it now says signed-only, explains why carrying the PKCE verifier there is still acceptable
   (same as the existing sign-in flow; confidential client; HttpOnly, path-scoped, 10 min), names a new `deriveKey`
   label, and the start route sends `no-store` (§4.2, T6).
5. `PHD_GOOGLE_API_EMULATOR` is honoured only when `NODE_ENV !== "production"` and the host is loopback. The earlier
   `PHD_MODE` rule broke the tests (they run hosted mode) and the Dockerfile sets `NODE_ENV=production` (§3.10, T8).
6. `phd backup restore --from-drive` accepts only a strict folder-id pattern and never fetches a URL (SSRF), refuses
   duplicate names with `ambiguous_backup`, and is optional; the documented restore source is the downloaded folder
   `--from <dir>` (§0, §2.6, §4.6, D32).
7. Restore over a non-empty bucket: `--overwrite-objects` is refused together with `--yes` and asks the person to type
   the bucket name; `--extract` writes with umask 077 (dirs 0700, files 0600) (§4.6, T27, tests).
8. The cron route is POST-only and uses the existing `safeEqual` + `bearerOf` pattern; GET answers 405 (§4.2, test).
9. Admin tokens, an unreadable key (`key_unreadable` when `PHD_SECRET` changed) and the plaintext extract are now
   threats T24–T27 with their answers.

**Engine correctness**
10. Removed the separate `next-<runId>` lease: a crash between the lease and the run doc wedged the schedule forever.
    Creating the run doc (create-only) is now the compare-and-set (§3.2, §3.4, §4.3, Appendix C, D31).
11. Slice leases: an expired lease whose `create` collides now advances to the next slice number instead of retrying the
    same id forever (§4.3, test "lease crash").
12. Finalize race: two ticks could both finalize, and the orphan sweep could delete a part the other tick had just
    listed, leaving a "complete" backup missing a part. Finalize records (`catalog`, `readme`, `manifest`) are now
    create-only, the folder listing is checked against the parts before MANIFEST, and the orphan sweep runs only after
    MANIFEST (§3.3, §4.3, T24, test).
13. Each slice gets a deadline and an `AbortSignal` at deadline + 2 min, inside Cloud Scheduler's 30-min attempt limit
    and `deploy.sh`'s `--timeout 3600` (§4.3, G4 runner signature `{limits, now, signal}`).
14. Space estimate and quota check use `(keep + 1) × size` (a new backup exists before the oldest is pruned) (§2.1 D,
    §4.3).
15. `listAfter` on GCS: keys carry the store root prefix, and `startOffset` is inclusive, so the equal key is dropped
    (the earlier "append NUL" trick does not work on GCS). The fs store prunes subdirectories in its sorted walk; the
    planned s3 store must implement it with exclusive `StartAfter` (§3.9, §9.1, tests).
16. `ObjectStore.get` returns no content type, so `index.ndjson` drops `contentType` and restore uses
    `typeForName(key)` from `src/lib/contentType.ts` (§3.6, §4.6).
17. Settings excluded from the archive now also list `backup` and `selfcheck` (the real ids in `collections.ts` /
    housekeeping); objects outside `BUCKET_LAYOUT` are named as not walked (§3.7).
18. `timeZone` is validated with `new Intl.DateTimeFormat("en", {timeZone})`; Drive duplicate names, a missing
    mark-complete `PATCH`, and `appProperties` privacy are handled in §4.5.

**False claims about the codebase, corrected**
19. `reserveAttempts(windowSec, [[key, limit]])` and `audit(event, {actor, userId, detail: string|null, ip})` real
    signatures; `audit` is fire-and-forget, so the CLI restore writes its audit row directly and awaits it.
    `redirectWithCookies` answers 302 (the callback row now says so).
20. Agent: hook names are `SessionStart, UserPromptSubmit, PreCompact, Stop, SessionEnd`; CLI dispatch is
    `(await import(...)).backup(rest, ctx)`; `phd setup --remove` leaves bundled skills in place (the design said it
    removed them); `test/mcp.test.ts` asserts `>= 55` tools, not an exact count; MCP tools call route handlers in
    process via `call()`; SKILL.md line references fixed.
21. Merge points (§9.1) rewritten with the real names in `clouddocs/SPEC.md` (`doc_nodes`, `doc_versions`,
    `docSpaces`, `project-docs/`), `platform/deploy.md` (`project_deploy_targets` include, `deployState` /
    `deployEvents` exclude, manifest reconciliation) and `platform/local-data.md` (sqlite/postgres/s3 drivers). The
    `MCP_SEEN` / `BLOB_COLUMNS` names came from a superseded draft and were removed. ADR numbers: this design takes the
    next free number after the others land (ADR-015 is the last today; cloud docs claims 016–019, deploy expects 021,
    local-data also claims 016 — collision flagged), plus an ADR-007 revision.

**Build groups and tests**
22. G9 was missing `lib/commands/setup.mjs` (step 1b is gated by `!args.noDesign`, so `--no-design` would have skipped
    the ops skills), `test/design-skills.test.mjs` (it deep-equals `SKILLS` with `BUNDLED_SKILLS` and would fail) and
    a router file `references/ops-skills.md`. `install.mjs` now filters by family.
23. G7: `deploy.sh`'s optional-secret loop must grant `secretAccessor` on `${SERVICE}-gdrive-oauth-secret`, and
    `service_sign_in()` must read `PHD_GDRIVE_CLIENT_ID` or `test/deploy.test.ts` fails (it checks every `PHD_` name in
    `service_settings()` is read in `src/`). G2 adds `next.config.ts` only if `age-encryption` does not bundle.
24. Tests added to §8: lease crash, finalize race, deadline abort, `key_unreadable`, run-id CAS, token reads 403,
    `needs_sign_in`, cron GET 405, no `check` in `/key`, fake Drive `PATCH` and duplicate names, `--from-drive`
    refusal, overwrite + `--yes` refusal, IAM grant in the deploy security test, full-length key-shape regexes in the
    ops-skills leak test (age secret key, `GOCSPX-`, `ya29.`, `1//0`), `--no-design` still installs ops skills.
25. Docs (§8.4): stale rows found and listed — `src/app/api/README.md` line 42, `src/components/README.md`
    (`StorageSettings.tsx`), `SettingsView.tsx` comment, `guide.ts` Backups paragraph, `ROADMAP.md`, cloud-contract §8
    item 5; agent docs rows for `commands/README.md`, `references/ops-skills.md`, `test/README.md`.
26. Decisions D29–D33 added: scope is the workspace, not deployed apps (D29); sign-in required (D30); run-doc CAS
    (D31); downloaded folder is the documented restore source (D32); no check from the server (D33).
27. Appendix B: statuses updated (folder delete semantics, `appProperties` privacy, `sha256Checksum` field checked;
    session-URI lifetime, egress billing, Scheduler pricing, restricted Drive scope left as verify at build).
    Appendix C diagram no longer shows the removed `next-` lease.

### Left open

- **Cron secret on argv.** `deploy.sh` passes `--headers "Authorization=Bearer $cron"` to `gcloud scheduler`, so the
  secret is on the process list and stored in the Scheduler job config (pre-existing, also used by housekeeping).
  Better: Scheduler OIDC token verified by the route. Not changed here because it touches every cron route (T5).
- **"Daily backup" of deployed apps.** The person's words could also mean backing up the apps the dashboard deploys
  (their databases and volumes). This design covers the workspace only (D29); a restic + rclone-to-Drive follow-up for
  deployed apps is suggested but not designed. Asked in Appendix D item 4.
- **Google facts not fetched directly:** resumable session lifetime, when `sha256Checksum` is populated, whether
  `drive.file` visibility is per OAuth client or per Cloud project, Cloud Run → Drive egress billing, Scheduler
  free-tier, and whether `--enable-gdrive-access` is accepted under Workspace policies. All marked verify at build;
  none is load-bearing for correctness.
- **Testing-status 7-day refresh tokens.** The setup steps tell the owner to publish the OAuth app ("In production");
  brand verification may still be asked for. If the owner leaves it in Testing, backups stop after 7 days and the
  dashboard shows `reconnect` — acceptable, but worth a release-note line.
- **`age-encryption` in standalone output** is unverified; fallback `serverExternalPackages` is in G2.
- **ADR number collision** between `local-data.md` and `clouddocs/SPEC.md` (both claim ADR-016) is outside this design;
  the orchestrator should assign numbers at merge.
- **Objects outside `BUCKET_LAYOUT`** prefixes are not backed up; acceptable today (nothing writes there), but a new
  prefix added by another area must be added to the walk list.
- **Old `PHD_SECRET`.** If the person rotates `PHD_SECRET`, stored Drive tokens and the sealed key become unreadable
  (`key_unreadable`); the archives themselves stay readable with the downloaded key file. The scrypt-derived key is not
  peppered beyond `PHD_SECRET` (T11).
