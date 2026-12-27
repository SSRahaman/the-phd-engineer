# `src/lib/backup/`: the whole dashboard as one file

**What this folder is.** It writes everything the dashboard stores as one checked file (#card1351), writes
the credentials as a second file behind a passphrase (#card1352), and reads both back to say whether they
are whole. The owner downloads them under **Settings → Backup**. Why it is built this way is ADR-021 in
`ARCHITECTURE.md`. How a download runs, its limits and what was tested are in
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
| `check.ts` | reads a backup to its last byte and says whether it is whole |

They are used by `src/app/api/settings/backup/` (the two routes), `src/components/BackupTab.tsx` (the page)
and `scripts/backup-check.mjs` (`npm run backup:check`).

## When you change something

- **A new table, collection or folder** gets its line in `plan.ts`. `test/backupPlan.test.ts` fails until it has one.
- **A new field with a token, a password or a hash of one** goes into `WITHHELD`, and its value into
  `credentials.ts`. Or its table stays out. `test/backupSecrets.test.ts` looks for one of each kind in a whole backup.
- **A new environment variable** gets its line in `environment.ts`. The same test as for a table looks for it.
- **The layout** may grow. A change of what is there already needs a new number, and the check goes on reading
  the old one. `test/fixtures/phd-backup-1.tar.gz` and `phd-credentials-1.txt` were written by the first
  version. Never make them again: `test/backupCheck.test.ts` holds each later version to reading them.
- **RESTRICTION:** `format.ts`, `tar.ts`, `check.ts` and `locked.ts` import `node:` modules and each other,
  nothing else. The check has to run on a computer where nothing was installed.

## What a restore must keep to

Nothing loads a backup yet (#card1353). The file expects this of it:

1. `checkBackup` reads the whole file before the first row is written. Half a file is found only at its end.
2. An object `{"$withheld": …}` is not a value. The credentials file has it. Without that file a person has no
   password yet, and a git sign-in has to be added again.
3. The git tokens in the credentials file are open. The new dashboard seals them with its own `PHD_SECRET`.
4. `data/docs/<collection>/<part>/` belongs into the collection `<collection>/<part>`.
5. A file goes back under the key behind `objects/`. Its type comes from its name (`typeForName` in
   `lib/contentType.ts`), as with an upload.
6. The counters are read last while the backup is made, so none is lower than a number in the file. Keep them as they are.
7. `meta/summary.json` has the numbers to compare with afterwards.
