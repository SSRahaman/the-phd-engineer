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
- Asking for the list reads every page and every card of the project once. The list and the context share both. Pages written in the dashboard under an app of a bench are read a second time, for the context of that app. A run asks once, and once more if something moved.
- The rules for every other request are in [Database reads](Database%20reads.md).

## Tests

From `the-phd-engineer`: `node --test test/documentation.test.mjs test/documentation-size.test.mjs`. The second one runs 2,500 pages, a file over the limit, a dropped connection, a dead one, Ctrl+C on the real command, and the output in a pipe and in a terminal.

From the dashboard: `node --import ./test/resolve-ts.mjs --test test/projectSync.test.ts`. It counts the page lists that saving a new page asks for, which must be none.
