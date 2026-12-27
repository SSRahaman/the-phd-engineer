# `src/lib/backup/`: the whole dashboard as one file

**What this folder is.** It writes everything the dashboard stores as one checked file (#card1351), writes
the credentials as a second file behind a passphrase (#card1352), reads both back to say whether they
are whole, and loads them into a dashboard on a computer of your own (#card1353). The owner downloads them
under **Settings → Backup**. Why it is built this way is ADR-021 and ADR-022 in `ARCHITECTURE.md`. How a
download and a restore run, their limits and what was tested are in
`phd documentation/dev documentation/Backup.md`.

## Files

| File | What it does |
|------|--------------|
| `plan.ts` (shared with the browser) | what is in the backup and what is not, with the reason: a line for each table, collection and folder. `WITHHELD` names the fields that go into the credentials file instead |
| `environment.ts` | the same for each environment variable and the credentials file |
| `format.ts` | the layout of a backup, `phd-backup/1` |
| `tar.ts` | the archive: writes and reads plain files, nothing else. `BackupError` says whether a file is cut, damaged, of another kind, or locked |
| `export.ts` | reads the three stores page by page and writes the archive |
| `download.ts` | the archive as the body of an answer: packed, no faster than the browser takes it, two at once |
| `credentials.ts` | collects the credentials and refuses a weak passphrase |
| `locked.ts` | the credentials file, `phd-credentials/1`: writes it and opens it |
| `check.ts` | reads a backup to its last byte and says whether it is whole. Hands each file on to the restore |
| `restore.ts` | the restore: `inspect` reads everything and writes nothing, `restore` writes, `signInAfter` says who can get in |
| `target.ts` | the places it writes to: SQLite or PostgreSQL, a folder or a bucket. Builds beside the old data and changes over in one step |

They are used by `src/app/api/settings/backup/` (the two routes), `src/components/BackupTab.tsx` (the page),
`scripts/backup-check.mjs` (`npm run backup:check`) and `scripts/backup-restore.mjs` (`npm run
backup:restore`). The Mac kit runs both scripts from its release: `deploy/macmini/setup.sh --restore-from`.

## When you change something

- **A new table, collection or folder** gets its line in `plan.ts`. `test/backupPlan.test.ts` fails until it has one.
  A restore takes only what `plan.ts` lets into a backup and refuses the whole file for anything else.
- **A new field with a token, a password or a hash of one** goes into `WITHHELD`, and its value into
  `credentials.ts`. Or its table stays out. `test/backupSecrets.test.ts` looks for one of each kind in a whole backup.
- **A new environment variable** gets its line in `environment.ts`. The same test as for a table looks for it.
- **The layout** may grow. A change of what is there already needs a new number, and the check goes on reading
  the old one. `test/fixtures/phd-backup-1.tar.gz` and `phd-credentials-1.txt` were written by the first
  version. Never make them again: `test/backupCheck.test.ts` holds each later version to reading them.
- **RESTRICTION:** `format.ts`, `tar.ts`, `check.ts` and `locked.ts` import `node:` modules and each other,
  nothing else. The check has to run on a computer where nothing was installed.

## What a restore keeps to

1. `checkBackup` reads the whole file before the first row is written. Half a file is found only at its end.
2. An object `{"$withheld": …}` is not a value. The credentials file has it. Without that file a person has no
   password yet, and a git sign-in has to be added again.
3. The git tokens in the credentials file are open. The new dashboard seals them with its own `PHD_SECRET`.
4. `data/docs/<collection>/<part>/` belongs into the collection `<collection>/<part>`.
5. A file goes back under the key behind `objects/`. Its type comes from its name (`typeForName` in
   `lib/contentType.ts`), as with an upload.
6. The counters are read last while the backup is made, so none is lower than a number in the file. Keep them as they are.
7. `meta/summary.json` has the numbers to compare with afterwards.
8. **RULE:** the new data is built beside the old, which stays in use until one step puts the new in its place. What
   was there is kept. `test/backupRestoreKill.test.ts` stops a restore before each kind of change.
9. **RULE:** one restore into a dashboard at a time. The command holds a lock (`DatabasePlace.only`) from its first look
   to its end. Without it two of them would build their new data in one place.
10. **RULE:** a value that comes from a backup is data of a stranger. A table, collection or name that no backup may
    hold is refused (`placeOf` in `restore.ts`), also when every checksum is right.
