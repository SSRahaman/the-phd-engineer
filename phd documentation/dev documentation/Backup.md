# Backup

An owner downloads two files under **Settings → Backup**: everything in the dashboard, and the credentials behind a passphrase. One command loads them into a dashboard on a computer of your own. For the steps a person takes, see [Download a backup of everything](../user%20documentation/12-backup.md) and [Load a downloaded backup](../../the-phd-engineer-project-dashboard/deploy/macmini/README.md#load-a-downloaded-backup). Why it is built this way is ADR-021 and ADR-022 in `ARCHITECTURE.md`. What a new table, field or setting has to add is in `src/lib/backup/README.md`.

## What happens on a download

1. The page asks `GET /api/settings/backup` whether it may. A refusal is shown on the page.
2. The browser sends `POST /api/settings/backup` itself, as a form. The file goes to the disk and never through the page.
3. The server reads tables, documents and files page by page and packs them. It reads on only when the browser has taken what was written.
4. The index and `meta/complete.json` come last. Without them the file is not whole.

The answer has no length and goes out in pieces, so the 32 MB limit of Cloud Run for one answer does not apply.

For the credentials the page sends the passphrase to `POST /api/settings/backup/credentials`, gets the file as text, saves it and forgets both.

Both routes take only a person with the role owner, signed in in the browser. Every token is refused. The audit log gets `backup.download`, then `backup.done` with the size or `backup.broken` with the reason, and `backup.credentials`.

## The backup file

`phd-backup/1` is a `.tar.gz`. Long names and names in other alphabets are in PAX headers, which macOS and `tar` read.

```text
meta/part.json                          the format, when it began, what is in it and what is not
README.txt                              the same for a person
data/rows/<table>/<n>.ndjson            one row a line, about 8 MB a file
data/docs/<collection>[/<part>]/<n>.ndjson
objects/<key>                           the uploaded files
meta/summary.json                       when it ended, how much of each thing, what is missing
meta/index.ndjson                       size, SHA-256 and lines of every file above
meta/complete.json                      last, with the SHA-256 of the index
```

| While it runs | What happens |
| --- | --- |
| A file is deleted | It is named under `missing`. The backup is whole |
| A file is still being uploaded | It is not in the backup, and nothing is said about it |
| A file is replaced | The old one or the new one is in the backup, never half of one |
| A text in the Drive is edited | Its words of now are in the backup, under the storage name that its row has there ([Files](Files.md#a-storage-name-holds-one-version-of-one-file)) |
| A file cannot be read, or changes while it is read | The download breaks off, and the browser says so |
| A row changes | It is in the file as it was when its page was read |
| A table, collection or folder is found that is in no plan | It is named under `leftOut`, not copied |

## The credentials file

`phd-credentials/1` is a text file with two lines. The first can be read and says how the key is made. The second is locked: scrypt (N = 131,072, r = 8, p = 1, 128 MB) and AES-256-GCM, which also covers the first line. It holds the git tokens opened, the password hashes and the settings that `environment.ts` lists. `PHD_SECRET` is in neither file.

The file can be tried without an end, so `passphraseProblem` asks for more than the rule for passwords. It refuses few different characters, letters or numbers in a row, and one word or number, also with something added to it. It has no list of common passwords: `1q2w3e4r5t` passes.

## What happens on a restore

```sh
npm run backup:restore -- FILE
```

`--credentials FILE` adds the file with the passwords and keys. `--replace` answers the question of step 3 for a script.

It writes where the environment says that the dashboard keeps its data: SQLite or PostgreSQL, and a folder or a bucket. Set the same variables that the dashboard starts with, and stop the dashboard. One that still runs is noticed and stops the restore. On PostgreSQL that is one connection which stays open; a version from before 27 December 2026 let it go after 10 seconds without use, so stop such a one yourself. A second restore that is started meanwhile stops at once: the first one holds a lock (`phd-store.sqlite.restore-lock`, or one of the PostgreSQL server), which goes with its process. On a Mac mini `setup.sh --restore-from FILE` and the setup wizard see to both. Firestore is refused.

1. The credentials file is opened with the passphrase. It is typed and not shown, or comes on the standard input.
2. The backup is read to its last byte. A file that is cut or damaged stops here, and so does anything this version does not know, a name that leaves the folder, and two names that the disk takes for one.
3. The person reads what is in the file and what the dashboard has now. If it has something, they type `replace`, or the command was given `--replace`.
4. The backup is read again and written beside the old data: `phd-store.sqlite.restoring` or the schema `phd_restoring`, and `objects/restoring-<time>/`.
5. The tables are counted. If the counts are not those of the file, what was written is taken away and the old data stays.
6. One step puts the new database in the place of the old: a rename, or one transaction. The files follow.
7. All counts are printed beside those of the file, then what to do next.

| Stopped | What the dashboard has | The next run |
| --- | --- | --- |
| Before step 6 | All of the old data | Starts again, and clears away what was begun |
| Between the database and the last file | The new data. Some files are not in their place yet | Puts them in their place and says so |
| After that | The new data | Would load the backup once more |

What was there before is kept: `replaced-<time>/` beside the SQLite file and in the folder of the files, the schema `phd_replaced_<time>`, or `replaced-<time>/` in the bucket. Nothing deletes it. On a Mac mini `sudo /opt/phd/bin/phdctl restore` lists it and goes back to it ([below](#the-nightly-copies-of-a-mac-mini)).

**Signing in afterwards.** The workspace has its owner, so `/setup` stays closed. Only a backup of a dashboard without sign-in has none: then somebody becomes the owner at `/setup` with the setup code, and the command says so. If no owner of the backup has a way in that works here, the setup code (`PHD_SETUP_CODE`) becomes the password of the owner who signed in last, and sign-in with a password is switched on. The command names everybody else who cannot sign in yet, and each git sign-in without a token.

**Who has access** is what it was on the day of the backup: people, their roles and the shares of guests are in the file. Somebody who was removed since is back, with the old password when the credentials file is given. The command says so when there is more than one person (`others` in `SignIn`).

**Settings in the credentials file** are never taken by the command. It names them. `setup.sh` offers those it has a place for: Google sign-in, GitHub sign-in and the list of addresses.

It ends with 0 when the backup is loaded, 1 when it is not, 2 when it was called in a wrong way or stopped by the person, and 3 when the new data is there and not whole: files still wait for the next run, or a number differs from the file. After a 3 `setup.sh` leaves the dashboard stopped: what somebody uploads then would be put aside with the old files.

## The nightly copies of a Mac mini

`bin/phd-store-backup.sh` makes one each night, and `sudo /opt/phd/bin/phdctl restore` puts one back. That is a second way in, beside the downloaded file: it needs no Node program and no passphrase, and it fits only the kind of database it came from.

| Part | What it does |
| --- | --- |
| `bin/phdctl`, as root | Finds the copy, asks for the word `replace`, stops the app and starts it again. A copy in a folder that the service user cannot enter is brought along: four known names, real files only |
| `bin/phd-store-restore.sh`, as `_phd` | `list`, `holds`, `prepare`, `switch`, `discard`, `forget`. `prepare` checks the copy and builds the new data beside the old while the app runs. `switch` ends with 1 when all is as before, and with 3 when the files could not be put back |
| `lib/store.sh` | Where the data lies, for this script and the one that makes the copies |

- **The files move first, the database comes last and in one step.** Every step before it can be undone, and is. The app's own restore has it the other way round, because it can leave a note for its next run in the new database.
- **On PostgreSQL it is one transaction.** `COMMIT` is sent only after `pg_restore` has ended well. To `psql` the end of its input looks like the end of the work, also when `pg_restore` broke off in the middle.
- **The names are those of the app's own restore** (`replaced-<time>`, `phd_replaced_<time>`), so each goes back to what the other put aside.
- **Afterwards the self-check runs with `?scheduled=1`,** so its line about the clean-up waits for the coming night.
- `phdctl stop`, `stop all` and `start` are for work by hand on the data, such as a move to a disk. They wait for the end of the program, and running one twice is no error.

`test/macRestore.test.ts` runs both scripts with real dashboards, on SQLite and on a real PostgreSQL (`PHD_TEST_DATABASE_URL`, and `psql` in `PATH`). The kit's harness has the talk with the person, Ctrl+C, a failure in the middle and two at once (`deploy/macmini/test/run.sh`, section 16).

## Limits and cost

| | |
| --- | --- |
| Memory | A workspace of 703 MB went out with 316 MB held by the whole server, 223 MB of it before the download |
| At once | Two backups, one credentials file |
| Time | One request, which Cloud Run ends after 60 minutes (`--timeout` in `deploy/deploy.sh`). It gives up when the browser takes nothing for five minutes |
| Reads | One for each entry and one for each list: 15,031 reads for 14,875 entries on the Firestore stand-in |

## Check it

```sh
npm run backup:check -- FILE
node --import ./test/resolve-ts.mjs --test test/backup*.test.ts
```

`backup:check` ends with 0 when the file is good, 1 when it is not, and 2 when it was called in a wrong way. It needs Node and no installed package. It finds damage, not forgery: a file that someone made up to look like a backup can pass.

After a change in a store, run `npm run test:sqlite` too, and `npm run test:postgres` where a server is at hand.

## Real test on 27 December 2026

A production build with sign-in, SQLite and a folder for the files, made-up data, Chrome.

| Checked | Result |
| --- | --- |
| Small backup, then the check | Complete |
| 703 MB of data, on a server started with a heap of 160 MB | A file of 734 MB in 12.5 seconds, all on one computer. The check says complete |
| Stopped by the person, and a file that cannot be read | The download ends unfinished and the browser keeps no file. The audit log says why |
| Double-click on a Mac (Archive Utility) | All 65 files, also one with a name of 171 letters, among them ü and 東京 |
| A cut file, a changed file, the unpacked folder | Each is told apart and refused |
| Sign-in ended meanwhile, a member | A message on the page, no download. A member has no tab and gets 403 |
| Another page opened before the first byte or in the middle | The whole file arrives |
| A double-click on the button | One download. Before, everything was read and sent twice |
| A passphrase of 300 letters | Refused. Before, the page cut it to 256 and the file did not open with what was typed |
| `password123` as the passphrase | Refused, and the page says why. Before, the file was made |
| Six downloads asked for at the same moment | Two start, four are told to wait. Before, all six started |
| The server killed in the middle | The browser keeps no file. A program that kept its part is told that the backup is not complete |
| 818 cards made, 822 deleted and a Drive file written 662 times during one download | Complete. Each of the 20,000 cards from before is in it |
| A file of 3 MB in a folder, replaced all the time during 150 backups | Always whole. Before, 149 of them held half a file and the check said complete |
| 232,000 rows and entries on a server with a heap of 256 MB | 3 seconds, 281 MB held by the whole server. Other requests were answered within 0.12 seconds |
| The check in a fresh copy of the code, with nothing installed | Works |

**Not tested:** Cloud Run, a real Firestore, a real bucket, Safari, and Windows.

## Real test of the restore on 27 December 2026

A production build, put together as the Mac kit does it, with sign-in, SQLite and a folder for the files. Made-up data.

| Checked | Result |
| --- | --- |
| A dashboard filled through its own pages' routes, both files downloaded, loaded into an empty one with another secret | 16 answers of both dashboards are the same byte by byte, among them the board with 12 cards, a card's text and its picture, documentation, memory, SOP, Files, Drive and search. In the list of people only the time of the last sign-in differs |
| Sign-in with the old password, `/setup` | Works. `/setup` leads to the home page |
| `phd login --url NEW` on a computer that used the old dashboard | Signed in. `phd status` says that the folder is linked to another dashboard until `phd link` is run |
| PostgreSQL 19.0, a throwaway server on this Mac: the same backup into an empty and into a filled dashboard | Every row, document and file is the same, and the app's routes answer the same. A backup made there again has the same content |
| Files into a bucket: stand-ins for S3 and for Google Cloud Storage | The same. What was in the bucket is under `replaced-<time>/` |
| Back to the data from before, with the commands of the README, on SQLite and on PostgreSQL | The old project is there again, and the old files |
| Killed before each kind of step that a restore makes, on SQLite, on PostgreSQL 19.0, and before each request that changes a bucket (stand-in for S3) | The dashboard has the old data or the new, and the next run ends well |
| Two restores within one second | Each keeps what it replaced under a name of its own. Before, the second one took the data of the first for its own and stayed stuck |
| Two restores at the same time, on SQLite and on PostgreSQL 19.0 | One goes on, the other says so and changes nothing. Before, both wrote into one place: on PostgreSQL the dashboard could end with the cards of one backup and the log of the other |
| Two names that differ only in capital letters, or in the way an accent is typed, on this Mac's own disk | Refused by name, nothing written |
| A cut backup for an empty PostgreSQL | Refused. The database stays empty, without a single table |

The tests for PostgreSQL run where `PHD_TEST_DATABASE_URL` names a throwaway server, and are skipped elsewhere.

**Not tested:** a real bucket, and a real Mac mini with its background jobs and its keychain. The same holds for `phdctl restore`.
