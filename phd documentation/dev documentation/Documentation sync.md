# Documentation sync

`phd context sync` and `phd docs sync` are the same command. It compares the `phd documentation` folder of a checkout with the pages in the dashboard, moves what changed in each direction, and saves the project context. Claude's hooks and the background receiver call the same function.

| Part | File |
| --- | --- |
| Compare, send, download, finish | `the-phd-engineer/lib/documentation.mjs` |
| What a person sees while it runs | `the-phd-engineer/lib/progress.mjs` |
| The command, its result and Ctrl+C | `the-phd-engineer/lib/commands/docs.mjs` |
| The server's side | `src/app/api/projects/[id]/docs/sync/route.ts`, `src/lib/docs/projectSync.ts` |

## How one run goes

1. Ask the dashboard for its list of pages with their hashes, and the project context.
2. Read and hash every file here. A file over the limit is set aside and named. It does not stop the run.
3. Compare three versions of each file: here, the dashboard, and the last one both had (the journal, `versions.json`). `compare()` changes nothing. It returns what to download, what to send, and what a person has to decide.
4. Move the files. Each finished one is reported to `onProgress`.
5. Ask for the list again if anything moved, check both copies, save the context, and report to **Knowledge → Docs**.

| | Run by a person | Hooks and background |
| --- | --- | --- |
| Files at one time | 4 | 1 |
| Attempts for each request | 5, waiting 2, 4, 8 and 16 seconds | 1 |
| Longest wait for an answer | 2 minutes | 20 seconds |

The hook's worker is stopped after a fixed time, so it makes one attempt and leaves the rest to the next turn.

## Rules that keep both copies whole

- **It can stop at any moment.** A file is written beside its place and renamed, and Node runs a signal handler between two steps, never inside one. The dashboard checks the hash of a page before it keeps it.
- **The next run needs no journal to go on.** Equal hashes mean equal files. The journal is therefore written about once a second and at the end. Writing it after each file would cost the square of the number of pages.
- **A lost answer is not a conflict.** If a page arrived and only the answer was lost, the second attempt gets a 409. After the run both sides are compared again, and a page that is now the same is counted as sent.
- **A dead connection ends the run.** After three files in a row without an answer the run stops and says how many are done. It does not try every remaining file.
- **Progress goes to stderr, and only to a terminal.** Scripts, pipes and Claude read stdout, which holds the result and every name.

## Limits

| Limit | Value | Where |
| --- | --- | --- |
| A file | 5.5 MB | `FILE_LIMIT` in the agent. As base64 in JSON it must stay under `MAX_JSON_BODY`, 8,000,000 bytes, in `src/lib/auth/policy.ts` |
| A Markdown page | 100,000 characters | The sync route. The agent shows the server's sentence |

Before agent 0.3.4 the limit was 6 MB. A picture between 5.7 and 6 MB was sent and refused on every run, and one over 6 MB stopped the whole sync.

## What it costs

Firestore bills every page that a list returns.

- Saving a new page reads a handful of documents, whatever the size of the project. `pathTaken` looks for another page with the same path by its id, which is made from the path. It reads the pages only for a file named like a page written in the dashboard (`page-ID.md`). Before that, a first upload of 1,350 pages read about 900,000 of them.
- **Asking for the list loads no text.** Each page carries the fingerprint of its text (next section), and the server keeps the list of pages and the cards between two checks. Before 27 Dec 2026 each check loaded the text of every page, 19 MB on the largest project, to work the fingerprints out again (#card1369).
- **The project context is made anew for each check that asks for it** (`contextSnapshot`), because its version is worked out from everything in it. The project, its rules, its notes and its group are read once for all apps of a bench, and the apps side by side.
- **A computer loads the copy again only when its version is another one.** So nothing may be in it that changes by itself. A conversation is listed there with its title, its branch, its model and its computer, and without its last activity, its length and whether somebody works in it now (`listed` in `src/lib/projectContext.ts`). With those, every piece that a session sent made a new version, and each linked computer loaded the whole copy, up to 2 MB, at its next check (#card1568). A computer’s Git report comes after each turn as well, so it is listed with its day and without the time. A new conversation, a removed one, another commit, a rule or a card still gives a new version. So does a log entry, and each request that a person types is one.
- **RULE: leave such a field out of the copy, never only out of the version.** Every `phd` since 0.3.1 works the version out again from the copy it was sent. When the two do not fit, it says “Project context verification failed” and keeps the old copy.
- A run asks once, and once more if something moved.
- The rules for every other request are in [Database reads](Database%20reads.md).

Counted on a made-up project with 1,350 pages of 14 KB and 1,304 cards of 2 KB, nothing to send. The second row is the same project as a Frappe bench, with five apps of its own, a file tree of 12,000 folders, a group and three connections:

| | Before | Now, a server that has just started | Now, after that |
| --- | --- | --- | --- |
| A check | 2,980 rows, 22 MB | 2,936 rows, 3.5 MB | 287 rows, 0.05 MB |
| A check of the bench | 3,567 rows, 79 MB | 3,018 rows, 4.9 MB | 369 rows, 1.5 MB |
| Only the list of pages, without the context | 1,352 rows, 19 MB | 1,352 rows, 0.5 MB | 5 rows |

With 25 ms for each question to the database, a check of the bench went from 3.2 s to 0.6 s.

**What is left of a check** is the context: the project's sessions (up to 500 rows), what people wrote on its cards, the memory, the log, and the file tree of the project (up to 2 MB).

## The fingerprint of a page

The SHA-256 of a page's text is stored with the page (`content_hash`), together with the `updated_at` it was made for (`content_hash_at`). A picture needs none, its hash is in `image_hash`.

- **It counts only while the two times are the same.** A release that does not know the two columns gives the page a new `updated_at` when it saves, so the old fingerprint no longer counts. Two releases can therefore run side by side, and going back is safe.
- **Every save writes both,** in `createDoc` and `updateDoc` of `rowStore.ts`, the one place all saves go through, for every database.
- **A page without a valid one is read once and then remembered** (`listDocHashes`), 200 pages at a time. People who look at the same moment share that reading.
- **Storing it never changes `updated_at`,** because a sync compares that. When the page is saved at the same moment, the save wins: its time is newer, and the late fingerprint does not count.
- **A save is not refused because of it.** Firestore refuses a save when anything was written to the page meanwhile, also a fingerprint. So the driver sends a refused save again by itself, as long as the page's `updated_at` is still the one the save began with (`write` in `src/lib/store/firestore/rows.ts`). When someone has really changed the page, it is refused.
- **A text typed into the Firebase console** keeps its old fingerprint, so no sync sees the change unless you set a new `updated_at` as well. Even then it can take 12 hours ([Database reads](Database%20reads.md)). Edit pages in the dashboard.

The first check of a project after the release that brought this reads each text once. On a project of that size that is about 5,600 billed reads and 1,350 writes, one time. The checks in the minutes after it read the list of pages once more.

## Tests

From `the-phd-engineer`: `node --test test/documentation.test.mjs test/documentation-size.test.mjs`. The second one runs 2,500 pages, a file over the limit, a dropped connection, a dead one, Ctrl+C on the real command, and the output in a pipe and in a terminal.

From the dashboard: `node --import ./test/resolve-ts.mjs --test test/projectSync.test.ts`. It counts the page lists that saving a new page asks for, which must be none, and compares each answer of a check with one made from the texts of the pages. `test/docHashes.test.ts` plays saves, deletions and checks at the same moment on two servers.
