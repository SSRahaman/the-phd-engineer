# Backup

An owner downloads two files under **Settings → Backup**: everything in the dashboard, and the credentials behind a passphrase. For the steps a person takes, see [Download a backup of everything](../user%20documentation/12-backup.md). Why it is built this way is ADR-021 in `ARCHITECTURE.md`. What a new table, field or setting has to add is in `src/lib/backup/README.md`.

**Nothing loads a backup yet.** That is #card1353.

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

**Not tested:** Cloud Run, a real Firestore, a real bucket, PostgreSQL (none was at hand), Safari, and Windows.
