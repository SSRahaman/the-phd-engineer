# `store/postgres` — a PostgreSQL server for a dashboard on a machine of your own

New Mac mini installations default to PostgreSQL. A local development workspace still defaults
to [SQLite](../sqlite/). Use PostgreSQL for multiple writers, an external database host or
access through SQL tools such as `psql`. See the comparison in
`docs/designs/local-data.md` §2. ADR-018 records the decision.

It uses the `pg` package (MIT; 14 packages), added on the owner's yes of 19 Dec 2026 ("Add pg").
It is loaded only when this backend is chosen.

| File | What it is | State |
| --- | --- | --- |
| `pool.ts` | Opens a pool, refuses the databases and schemas it must not write to, creates the tables, runs the migrations, refuses the characters PostgreSQL cannot store. One pool per database and schema per process (`sharedPg`). One of its connections stays open, so that a restore sees that a dashboard is running. | built |
| `rows.ts` | `PgRows` — the `RowDriver` (`../rows.ts`). The whole `DataStore` runs on it. | built |
| `docs.ts` | `PgDocStore` — the `DocStore` (`../docs.ts`), in the same schema. | built |
| `../sqlShared.ts` | Name checks, the key rule, the stored shape of a row, the indexed columns — shared with SQLite, so a workspace moves between the two row for row. | built |

## Selecting it

| Setting | Meaning |
| --- | --- |
| `PHD_DB_BACKEND=postgres` | use this database. Rows and documents always go to the same schema, through one pool |
| `PHD_DATABASE_URL` | where the server is. **A secret**: it may hold a password. Read only where the pool is opened (`pgTarget()` in `../index.ts`), never copied into the config, never logged, never shown. A connection error that would name the address is reworded (`reachable`). On the Mac mini it holds no password: `postgresql:///phd?host=/opt/phd/run`, peer authentication over a Unix socket |
| `PHD_PG_SCHEMA` | the schema the tables live in. Default `phd`. Lower-case letters, digits and `_`, starting with a letter; anything else is refused at start |

A hosted dashboard on PostgreSQL needs neither `PHD_DISK_DURABLE` nor `PHD_DATA_DIR` for the
database: the server keeps the data. (A files folder on the machine still needs both.)

On your own computer, with a server running:
`PHD_DB_BACKEND=postgres PHD_DATABASE_URL=postgresql:///phd npm run dev`.
Settings → Cloud then shows "PostgreSQL answered in N ms (schema phd)".

A URL with no user name means the system user the app runs as, as it does for `psql` and every
libpq program. (`pg` alone would take it from `$USER`, which the Mac's launcher does not set.)

## What is in the schema

| Table | Holds |
| --- | --- |
| `meta` | `schema` = the layout number (`SCHEMA_VERSION`). A schema with a higher number is refused. |
| `r_<table>` (`id text COLLATE "C"`, `data jsonb`) | one workspace table each |
| `docs` (`coll`, `id`, `data jsonb`, `expire_at timestamptz`) | every keyed document |

Every key column is `COLLATE "C"`: byte order on UTF-8 is the code-point order the contract asks
for, whatever locale the cluster was made with. The columns filtered on every page have an index
on `(data->'column')`, the exact expression `find` uses (`ROW_INDEXES`).

**Created on first use, migrated on start.** `ensureSchema` runs once per process, in ONE
transaction under an advisory lock: refuse what must not be written to, create what is missing
(`IF NOT EXISTS`, so a new table or index needs no step), run `MIGRATIONS[n]` for every number
above the stored one, record the new number. A failing step leaves everything as it was. There
are no steps yet: version 1 is the layout it creates.

**Two writes that wait for each other.** Each write is one transaction and locks its rows in the order it names them. A file
that is replaced takes its folder first, and the deletion of that folder takes the file first. PostgreSQL ends one of the two
(`40P01`, "deadlock detected") and stores nothing of it. `tx` runs that one again, up to five times (#card1581).

## Refused databases and schemas

| Found | Why it is refused |
| --- | --- |
| a database whose encoding is not UTF8 | The app stores text as UTF-8. Create it with `createdb -E UTF8`. |
| a schema with a `schema` number above this build's | A newer build wrote it. Update the dashboard. |
| a schema that holds tables but no `meta` | It is someone else's. Choose another `PHD_PG_SCHEMA`. |

Nothing is written in any of the three cases.

## Characters PostgreSQL cannot store

PostgreSQL's text and jsonb hold neither U+0000 nor half of a UTF-16 surrogate pair, and a
JavaScript string can hold both. Left alone, the first fails with a driver error and the second
is WORSE: `pg` turns a lone surrogate into U+FFFD before sending it, so a key would be stored
silently changed. So:

- a row, a document, a key, a column or field name holding either is refused with a sentence
  ("PostgreSQL cannot store the NUL character (U+0000), and this … holds one …");
- the six characters `\u0000` typed as text are NOT refused (the check reads the JSON escapes and
  counts the backslashes before them);
- as a **lookup** value the same text simply matches nothing — what every other backend answers,
  so an email typed with a NUL at sign-in is "no such user", not a server error. An inequality
  against such a text is refused in a sentence: PostgreSQL cannot order it the contract's way.
- what a **computer** sends by itself never holds either: `storable` (`lib/search/text.ts`) puts a blank for
  U+0000 and shortens between two characters. A whole conversation was refused for one of them (#card1797).

SQLite stores both characters; a workspace that needs them stays on SQLite.

## Documents

As on SQLite (`../sqlite/README.md`): type-strict comparisons (`==` is jsonb equality; an
inequality casts only inside a CASE that checked the type), the contract's order spelled out in
ORDER BY, the statement tested alone (`PgDocStore.sqlOnly`), the expiry sweep at the first call
and then at most every five minutes. `increment` adds in `float8`, so `0.1 + 0.2` is
`0.30000000000000004` here as in JavaScript and on Firestore (a `numeric` sum would give `0.3`).

## Rules

- **One Node process per schema.** There is no `watch()`; the live feed is the in-process one.
  `LISTEN/NOTIFY` is how a second process would be added; it is not built.
- **Back up with `pg_dump`, never by copying the cluster folder** while the server runs. The Mac
  mini kit does it nightly (`deploy/macmini/bin/phd-store-backup.sh`), and `phdctl restore` puts one back.
- **On a Mac, `wal_sync_method = fsync_writethrough`.** A plain fsync there leaves the commit in
  the drive's cache. The Mac mini kit sets it, and Settings → Cloud warns when it is not set.
- **Every value is a statement parameter.** The schema, table and column names are checked
  against a plain pattern before they are written into a statement.

## Evidence

Run against PostgreSQL 16.16 on Linux, in a database whose default collation is ICU `en-US`
(so `'B' < 'a'` is false there, and only `COLLATE "C"` gives the contract's order), with
`PHD_TEST_DATABASE_URL` set. Without it every file below skips with its reason.

- `test/store.postgres.test.ts` (34): the 16 scenarios every row driver passes; the driver beside
  the memory driver for 32 filters and 18 order, limit and omit cases; a failed batch takes its
  new table with it; 50 bumps at once; the three refusals; migrations in order, and a failing
  one changes nothing; every index used by its lookup (`EXPLAIN`); the characters above.
- `test/docstore.postgres.test.ts` (30): the 21 scenarios every document adapter passes; the
  adapter AND its statement alone beside the memory adapter for every kind of value (Infinity and
  NaN included) against every operator, with and without a second filter and a limit (over 700
  questions); 18 order, limit and cursor queries; 40 increments at once; expiry with a clock the
  test controls; rows and documents in one schema across a restart.
- `test/selfHostedPostgres.test.ts` (6): the setting, the factory, and what Settings → Cloud says
  (healthy; unreachable without the address or a password in the answer; the durability check).
- `npm run test:postgres` runs the WHOLE suite with every test that asks for the in-memory
  database given a fresh schema of its own instead (`test/backend-override.mjs`).

Each protection in the three driver files was broken once on purpose (20 ways) and a test failed
every time. One was missed at first — the rows statement compared text where it should compare
jsonb, and the second pass hid it — until queries with a limit were added.

On 20 Dec 2026 the Mac mini deployment checks also ran PostgreSQL 19.0 built from source on
macOS, including `fsync_writethrough`, the local socket, backup and restore. The Homebrew install
as part of setup, launchd under `_phd` and performance on a large workspace remain to be verified.
