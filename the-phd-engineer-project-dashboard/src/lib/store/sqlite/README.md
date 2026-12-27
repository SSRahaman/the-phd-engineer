# `store/sqlite` — the database for a dashboard on a machine of your own

For a dashboard that runs on your own computer (a Mac mini at home or in the office) and keeps
its data on that computer's disk. No cloud database, no database password, nothing to pay for.

It uses SQLite through `node:sqlite`, which is part of Node. No package is added.

| File | What it is | State |
| --- | --- | --- |
| `db.ts` | Opens the file, refuses the two kinds of file it must not write to, sets the durability and file modes, creates the tables. One handle per file per process (`sharedSqlite`). | built |
| `rows.ts` | `SqliteRows` — the `RowDriver` (`../rows.ts`). The whole `DataStore` runs on it. | built |
| `docs.ts` | `SqliteDocStore` — the `DocStore` (`../docs.ts`): users, sign-ins, tokens, devices, synced Claude sessions, on the same file. | built |
| `../sqlShared.ts` | Name checks, the key rule, the stored shape of a row, and the list of indexed columns. | built |

## Selecting it

| Setting | Meaning |
| --- | --- |
| `PHD_DB_BACKEND=sqlite` | use this database. Rows and documents always go to the same file, on one handle (`../index.ts`): there is no way to put projects on disk and sign-ins in memory |
| `PHD_SQLITE_FILE` | the file. Default `phd-store.sqlite` under `PHD_DATA_DIR`. A bare name goes under that folder; a full path is used as it is |
| `PHD_DATA_DIR` | the folder. On your own computer the default is `data/` beside the app. A hosted dashboard MUST set it (its default is under `/tmp`, which a Mac empties at every start) |
| `PHD_DISK_DURABLE=1` | required when hosted: you state that this machine's disk outlives the dashboard. Without it the app refuses to start on SQLite, because on Cloud Run the file would be in memory and gone with the instance. Any spelling other than `1` or `0` is refused |

On your own computer: `PHD_DB_BACKEND=sqlite npm run dev`. Settings → Cloud then shows
"SQLite, a file on this machine" and the file's name (never its folder).

## What is in the file

| Table | Holds |
| --- | --- |
| `meta` | `schema` = the layout number (`SCHEMA_VERSION`). A file with a higher number is refused. |
| `r_<table>` (`id`, `data`) | one workspace table each; `data` is the row as JSON text |
| `docs` (`coll`, `id`, `data`, `expire_at`) | every keyed document |

A filter is `json_extract(data,'$.column')`. The columns that are filtered on every page have an
index on exactly that expression (`ROW_INDEXES`).

## Documents

- **A value is compared with values of its own kind only.** SQLite would call the number `1` and
  `true` equal, and would put a number before every text. The contract does neither, so every
  condition names the JSON type beside the value. `== null` matches a field that IS null, never
  a missing one.
- **Order:** null, then false and true, then numbers, then text by code point, then lists and
  objects (those tie; the id decides). A document without the ordered field is left out. A tie
  is broken by id in the same direction.
- **Expiry.** A document of an expiring collection (`TTL_COLLECTIONS`, partitions included) with
  an `expireAt` in the past is deleted by a sweep. The sweep runs with a call, at most once every
  five minutes (`SWEEP_EVERY_MS`); there is no timer. Until then the document can still be read,
  exactly as on Firestore, so callers must go on checking `expireAt` themselves. A bad `expireAt`
  is refused in every collection, as on Firestore.
- **The statement is tested alone** (`SqliteDocStore.sqlOnly`). The adapter also runs the
  contract's own filter and sort over what the statement returned; the tests never rely on that
  second pass, because a loose statement with a `limit` would cut the wrong documents first.
- **No index on a document field yet.** A query reads its whole collection (the key is
  `(coll, id)`). That is fine for one person's dashboard; it is not measured on a large one.

## Rules

- **One Node process per file.** There is no `watch()`; the live feed is the in-process one.
- **Node 22 prints one warning at start** ("SQLite is an experimental feature"). It comes from
  Node, once per process, and is expected.
- **Never copy the file while the app runs.** The newest rows are in the `-wal` file beside it.
  Stop the app, or use SQLite's own `VACUUM INTO`.
- **The file is private.** Mode 0600, in a folder created 0700. It holds sign-in records and
  token hashes.
- **A commit waits for the disk** (`synchronous=FULL`; on macOS also `fullfsync`, because a plain
  fsync there does not empty the drive's cache).
- **Keys follow Firestore's rule** (`assertRowKey`), so a workspace can move between this file
  and Google Cloud in either direction.
- **Every value is a statement parameter.** Table and column names are checked against a plain
  pattern before they are written into a statement.

## Refused files

| The file has | Why it is refused |
| --- | --- |
| a `projects` table and no `meta` table | It is from the dashboard's old local version. The layouts differ; import it with `npm run import-sqlite` instead. |
| a `schema` number above this build's | A newer build wrote it. Update the dashboard. |

In both cases the file is left byte for byte as it was.

## Evidence

`test/store.sqlite.test.ts` (always runs, needs no service): the 16 scenarios every driver
passes (`storeSuite.ts`); the driver side by side with the memory driver for 27 filters and 15
order, limit and omit cases; file mode, restart, and the two refusals. Each protection was broken
once on purpose (38 ways) and a test failed every time.

`test/docstore.sqlite.test.ts` (always runs): the 20 scenarios every document adapter passes
(`docstoreConformance.ts`); the adapter AND its statement alone beside the memory adapter for
every kind of value against every operator, with and without a second filter and a limit (over
500 questions), and for 18 order, limit and cursor queries; all-or-nothing writes; expiry with a
clock the test controls; rows and documents in one file across a restart. Each protection was
broken once on purpose (32 ways) and a test failed every time. Four of those were missed at first
because the second pass repaired the answer; testing the statement alone is what catches them.

`test/selfHosted.test.ts` (always runs): the setting. What the config accepts and refuses, both
stores on one file and one handle across a restart, where a bare name and a full path land, and
what the self-check says on your own computer, on a hosted machine with a durable disk, and on
an in-memory file. Each rule was broken once on purpose (24 ways) and a test failed every time.

`npm run test:sqlite` runs the WHOLE suite with every test that asks for the in-memory database
given an in-memory SQLite file instead (`test/backend-override.mjs`). None fails, and as many pass
as on the memory database (counted on macOS on 27 Dec 2026). A file that is about the choice of
database, or that counts reads on the memory driver, leaves with one line at its top and says why.

**RULE: a test that lets something happen in the middle of a read or a write replaces the method
of `rowsInUse()`** (`test/rowsInUse.ts`), never of `MemoryRows.prototype`. Nothing calls that one
here, so such a test proves nothing on SQLite, and those that expect a refusal fail (#card1570).

A real start of the built app (`next start`) on a file: a project was created over HTTP, the
process was stopped, started again, and the project was still there; the self-check answered
ok for the database, a write, and the files folder.

Not measured here: a real start on macOS (that one was on Linux), and speed on a large workspace.
