# `store/sqlite` — the database for a dashboard on a machine of your own

For a dashboard that runs on your own computer (a Mac mini at home or in the office) and keeps
its data on that computer's disk. No cloud database, no database password, nothing to pay for.

It uses SQLite through `node:sqlite`, which is part of Node. No package is added.

| File | What it is | State |
| --- | --- | --- |
| `db.ts` | Opens the file, refuses the two kinds of file it must not write to, sets the durability and file modes, creates the tables. One handle per file per process (`sharedSqlite`). | built |
| `rows.ts` | `SqliteRows` — the `RowDriver` (`../rows.ts`). The whole `DataStore` runs on it. | built |
| `docs.ts` | The `DocStore` (users, tokens, devices, Claude sessions) on the same file. | **not built yet** |
| `../sqlShared.ts` | Name checks, the key rule, the stored shape of a row, and the list of indexed columns. | built |

**Not selectable yet.** `PHD_DB_BACKEND` still accepts only `firestore` and `memory`
(`lib/config.ts`). The setting is added once the document store is in, so that nobody can start a
dashboard whose projects are on disk while its sign-ins are in memory.

## What is in the file

| Table | Holds |
| --- | --- |
| `meta` | `schema` = the layout number (`SCHEMA_VERSION`). A file with a higher number is refused. |
| `r_<table>` (`id`, `data`) | one workspace table each; `data` is the row as JSON text |
| `docs` (`coll`, `id`, `data`, `expire_at`) | every keyed document |

A filter is `json_extract(data,'$.column')`. The columns that are filtered on every page have an
index on exactly that expression (`ROW_INDEXES`).

## Rules

- **One Node process per file.** There is no `watch()`; the live feed is the in-process one.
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

Not measured here: behaviour on macOS (the tests ran on Linux), and speed on a large workspace.
