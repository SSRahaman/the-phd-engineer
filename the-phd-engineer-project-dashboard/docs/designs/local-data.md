# Local open-source data backends for the Mac mini (design and prototype)

Status: **design, backed by a working prototype** (2026-12-14). Nothing in `/home/user/the-phd-engineer` was changed.
The prototype is a copy of the dashboard at repository commit `b17e071`, in
`/tmp/claude-0/s/201941433490/scratchpad/macmini/proto`. Paths below are relative to the dashboard
(`the-phd-engineer-project-dashboard/`) unless they are absolute.

Legend:

- **checked 2026-12-14**: run or measured here that day (Linux x86-64, Node v22.23.5, Docker for the servers).
- **from search**: from release pages, search summaries or `git ls-remote` only. Re-check at build.
- **check on a Mac**: cannot be tested on Linux. It must be checked on the Apple silicon M2 before release (§7).

What the owner asked for, in order: host the PhD Engineer on a Mac mini without Docker, on a public domain;
one command for the full setup on an M2; "You can use open source object db and sql etc run locally in mac
mini". The earlier directive "Do not use sql, I will use firebase" still holds **on Google Cloud**: there,
Firestore and Cloud Storage are unchanged and remain the default. On the Mac, the data stays on the Mac, and
Google Cloud is not needed. Firestore and GCS remain optional on the Mac.

---

## 0. The decision on one screen

| | Mac mini default | Supported option | Not recommended |
|---|---|---|---|
| Database | **SQLite through Node's built-in `node:sqlite`** (`PHD_DB_BACKEND=sqlite`) | **PostgreSQL** 17/18 from Homebrew (`PHD_DB_BACKEND=postgres`, npm `pg`) | FerretDB (needs a Postgres extension that has no macOS package; Docker-oriented), MongoDB Community (SSPL, not OSI) |
| Files | **The existing `fs` store** on the Mac's disk, now with atomic writes (`PHD_OBJECTS_BACKEND=fs`) | **New `s3` store** (`PHD_OBJECTS_BACKEND=s3`) for AWS S3, Cloudflare R2, Utho, and a local SeaweedFS or RustFS | MinIO Community Edition (source-only since October 2025, maintenance mode in December 2025, repository archived in 2026) |

Why SQLite is the default: it adds no npm dependency and no service to run. It needs no database password, so
there is no secret to keep. A backup is one file. Its native ordering (BINARY on UTF-8) is the contract's
code-point order. It stores every JS string, including U+0000 and lone surrogates. Durability on macOS
is made explicit with `fullfsync`. One Node process is all the Mac runs, so a single-writer database fits.
Postgres is the step up if the owner later wants several processes, a separate database machine, or SQL
tooling. It passed the same suites.

Why `fs` for files: the code already exists and is the simplest thing that can work. A local S3 server would add
a service, a key pair and a port, and would not make the data any safer than a folder that is backed up. The `s3`
store is **still worth building now**. It is about 240 lines with no dependencies, it passed 42 of 42 conformance
tests on two servers, and it is the only object store that works off Google Cloud on a machine whose disk does
not last (AWS, Utho, R2). It is also the path to put files on R2 while the dashboard runs on the Mac.

Three rules come with the choice:

1. **One Node process** serves the dashboard on the Mac. Neither SQL driver implements `watch()`, so the live
   bus is the in-memory fan-out of `src/lib/live.ts`. That bus is exact inside one process. A second process would
   not see the first one's events (§2.4).
2. **Backups use the online backup API, never a file copy.** ADR-002's "backup = copy the file" is wrong
   for a WAL database. Copying the main file alone lost **every** row in a test here (§5.7).
3. **The object store escapes file names on the Mac** (G3's escaped-name layout, a prerequisite of the Mac
   release). The fs conformance test is expected to fail on the default APFS volume without it. The cause is
   Unicode normalisation, plus letter case on the default case-insensitive variant (§3.4). Check on a Mac.
   *(Changed by the Mac mini guide, `macmini.md` §9.2: no separate case-sensitive volume, because it would not be
   unlocked with FileVault at boot and fixes case only.)*

Prototype in numbers (checked 2026-12-14, details in §6):

| Run | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|
| Whole suite, memory (today's `npm test`, no services) | 439 | 388 | 1 * | 50 |
| Whole suite, **every store build on SQLite** (`PHD_TEST_DB_BACKEND=sqlite`, no services) | 439 | 388 | 1 * | 50 |
| Whole suite, **every store build on PostgreSQL 17.12**, with `s3` tests on SeaweedFS 4.57 | 483 | 453 | 1 * | 29 |
| SQLite driver files (`store.sqlite`, `docstore.sqlite`) | 52 | 52 | 0 | 0 |
| Postgres driver files (`store.postgres`, `docstore.postgres`) | 46 | 46 | 0 | 0 |
| `s3` conformance on SeaweedFS 4.57 and on RustFS 1.0.7 | 21 + 21 | 42 | 0 | 0 |
| *Critic re-run, original prototype (native Postgres 17.12 and SeaweedFS 4.57 binaries, no Docker)*: memory / SQLite / Postgres+s3 whole suites | 439 / 439 / 483 | 388 / 388 / 453 | 1 * each | 50 / 50 / 29 |
| *Critic, after the fixes*: SQLite driver files (28 + 25) / Postgres driver files (23 + 25) | 53 / 48 | 53 / 48 | 0 | 0 |
| *Critic, after the fixes*: the changed files plus `secDataRaw`, `objects` on memory / SQLite / Postgres+s3 | 92 / 92 / 138 | 70 / 70 / 118 | 0 | 22 / 22 / 20 |

\* The one failure is not caused by this work. `test/deploy.test.ts` "the deploy script parses, and only sets
settings the app reads" expects `CMD ["node", "server.js"]`, but the Dockerfile at `b17e071` starts
`server/bodyGuard.cjs`. It fails the same way on every backend. Skips: 21 need the GCS emulator, 4 the Firestore
emulator, and 4 the `phd` agent checkout. Without services, another 19 `s3` tests and the 2 Postgres
placeholders skip with their messages. (Critic: a whole-suite run after the fixes, with the folder `fsync` of
§4 gap 13 still in, gave 441 / 441 / 487 tests and **5 more failures on SQLite and Postgres**, all in
`secDataRaw.test.ts`: it signs a token with a 60 s lifetime when the file loads, and its 5,000-piece setup took
103–128 s on this loaded machine (load average above 20). With the folder `fsync` reverted the file passes on all
three backends (setup 14–30 s). The test is fragile on a slow disk; on the Mac with `fullfsync` it should be
watched — sign the token inside each test instead.)

---

## 1. The contract the backends must meet

Taken from the seams in `src/lib/store/` (unchanged). The drivers are held to these rules by the shared suites
(`test/storeSuite.ts`, `test/docstoreConformance.ts`, the object conformance) and by driver-against-memory
comparisons.

**RowDriver** (`rows.ts`) holds tables from `TABLES` only. A row is a flat object whose values are
string, number, null, or (stored as text) JSON.

- `write(batch)` is **all or nothing**. `insert` of an existing key fails with `UNIQUE constraint failed: <table>.<pk>`
  (callers match that text). `update` of a missing row is an error. An update **keeps** an explicit `null`.
- `find(table, filter, {orderBy, dir, limit, omit})`: equality per column. A `null` filter matches a null column
  **and** a column the row never had. A list means "any of". Order is null < numbers < strings, strings by
  code point, ties by key ascending.
- `bump`/`counter`: atomic per-name counters. `readAll`, `readAfter(table, after, limit)` in key order,
  `writeAll` (upsert), `count`, `tables`.

**DocStore** (`docs.ts`): keyed JSON documents in collections from `collections.ts`.

- `create` is atomic create-if-absent. `increment` is atomic. `setMany` batches writes. `patch`, `delete`.
- `query({where, orderBy, limit, afterId})` (`orderBy` is `[field, "asc"|"desc"]`): the operators are `==`, `<`,
  `<=`, `>`, `>=` only (`DocOp` in `docs.ts`; there is no `!=` and no `in`), with at most one inequality field.
  Comparisons are **type-strict**: `"1"` is not `1`, and `true` is not `1`. `== null` matches an
  explicit null only. Order is null < boolean < number < string. Documents without the `orderBy` field are left
  out. Ties go by id **in the sort direction**. `afterId` is a key cursor. `checkQuery`/`applyDocQuery` are the
  reference.
- `increment(coll, id, field, by)` is binary-double arithmetic, like JavaScript and Firestore (`0.1 + 0.2` gives
  `0.30000000000000004`). Today every caller adds `1` or `-1`. (The Postgres prototype added in `numeric` and
  gave `0.3`; fixed by the critic, §4 gap 22.)
- `deleteWhere`. TTL: `expireAt` is the reserved field. Firestore deletes expired documents lazily. Callers
  never rely on an expired document being gone at once. The memory store never deletes them at all.
- `watch?()` is optional. `attachLiveRelay` does nothing without it (`src/lib/live.ts`).

**ObjectStore** (`types.ts`): `put/get/getHead/delete/list`. Every key goes through `cleanObjectKey`. `list` is in
code-point key order and skips folder markers and `.keep`. Missing gives `null`. Infrastructure errors
throw. Uploads are capped by `MAX_OBJECT_BYTES` (32 MB).

---

## 2. Database: the comparison

### 2.1 Candidates (licence and state as of late 2026)

| | **SQLite via `node:sqlite`** | **PostgreSQL** | **FerretDB** | **MongoDB Community** |
|---|---|---|---|---|
| Licence | SQLite: public domain. `node:sqlite`: part of Node (MIT) | PostgreSQL Licence (OSI, permissive) | Apache-2.0. Its engine, Microsoft's DocumentDB extension for Postgres, reported as MIT (from search; unresolved) | **SSPL**, not OSI-approved |
| State | Node 22: Stability 1.1 "active development", prints an `ExperimentalWarning` (checked: v22.23.5 bundles SQLite 3.54.1). Node 24.15+ and 25.7+: **1.2 Release candidate, warning removed** (nodejs/node#61262, from search). No flag needed since 22.13 / 23.4. `backup()` since 22.16 | 17.x and 18.x supported (tested 17.12 in Docker) | v2.7.0 latest (from search). v2 requires the DocumentDB extension | 8.x |
| Install on a Mac without Docker | Nothing to install: it ships with Node | `brew install postgresql@17` and `brew services start postgresql@17` (from search; check on a Mac) | No macOS package found. The DocumentDB extension would have to be built from source against Homebrew Postgres | Homebrew tap (SSPL) |
| npm weight | **0 packages** | `pg` 8.23.1 (MIT): **14 packages, 956 KB** (checked). `postgres` 4.3.0 (Unlicense) is the alternative | the `mongodb` driver, plus a Postgres server underneath | `mongodb` driver |
| Secrets | **none** (a file, mode 0600) | a password in a connection URL, or none with Unix-socket `peer` auth (check on a Mac) | Postgres password plus Mongo URL | user and password |
| Native order vs contract | BINARY collation on UTF-8 = code point order. **Equal to the contract** | Default collation is locale-aware (`B` sorts with `b`). Needs `COLLATE "C"` per column (done in prototype) | Mongo BSON order (null < numbers < strings < objects < bool), close but not equal: booleans sort after strings | same as FerretDB |
| Create-if-absent, increment, batch | `INSERT … ON CONFLICT DO NOTHING`, `UPSERT … RETURNING`, one transaction | same, plus row locks | `insertOne` (duplicate-key error), `$inc`, multi-document transactions only on a replica set | same |
| Queries the contract needs | expression indexes on `json_extract`, typed with `json_type` | expression indexes on `data->'f'`, typed with `jsonb_typeof` | native, but no "type-strict across number/bool" rule to match ours without extra filters | native |
| TTL (`expireAt`) | a column `expire_at` plus a sweep every 10 min (prototype) | same | TTL index (FerretDB support not checked here) | TTL index, 60 s sweep |
| `watch()` | none (no cross-process notification). Poll `PRAGMA data_version` if ever needed | `LISTEN/NOTIFY` could implement it later | change streams need a replica set | same |
| Durability (crash and power loss) | WAL + `synchronous=FULL` + **`fullfsync=ON`** on macOS (F_FULLFSYNC). Survived SIGKILL mid-write here | WAL. On macOS set `wal_sync_method = fsync_writethrough` (from Postgres docs; check on a Mac) | Postgres underneath | journal |
| Backup and restore | online `.backup` or `VACUUM INTO` gives one file. Restore = replace the file while stopped | `pg_dump -Fc` / `pg_restore`, round-trip checked here | `mongodump` | `mongodump` |
| Concurrency for one Node process | one connection, synchronous calls (sub-millisecond at this scale). 2,000 parallel increments exact | pool of 10. 500 parallel increments exact | | |
| Burden for a first-time Mac user | **none** | a service to start, upgrade (`pg_upgrade` between majors) and back up | two services, built from source | a service with a non-OSI licence |

**Excluded:** MongoDB (SSPL). FerretDB, because the user would have to run Postgres anyway and then compile its
extension by hand. Its order and type rules also differ from the contract, so it would need the same shims as
Postgres for no gain. Other embedded engines (LMDB, RocksDB through npm, PGlite) were not taken further. All add
native or WASM packages where `node:sqlite` adds none.

### 2.2 The default: SQLite

- **Zero dependencies, zero services, zero secrets.** The setup script only creates a folder. There is no
  password for the organisation rule ("Do not share credentials in chats") to protect.
- **Exact semantics with the least code.** Its key and string order is the contract's code-point order. NUL and lone surrogates
  round-trip (tested). Postgres rejects both, now with a plain sentence for each (§4, gap 10).
- **Backup is one file** made online by `sqlite.backup()` or `/usr/bin/sqlite3 … ".backup …"`, and it
  fits the planned Drive backup unchanged (§5.9).
- **Node version.** Use **Node 24 LTS 24.15 or later** (or a later LTS) on the Mac. There the module is a release
  candidate and prints no warning. On Node 22 it works (all tests here ran on 22.23.5), but every process must
  start with `--disable-warning=ExperimentalWarning`, as `npm test` already does. Node 22 reaches end of life on
  2027-04-30 (from search). Check at build: `node -p 'process.versions.sqlite'` must print 3.38 or later (STRICT tables,
  `RETURNING`, built-in JSON functions).
- **Risk and how it is held:** the API can still change before it is "Stable". The driver touches only
  `DatabaseSync`, `prepare/run/get/all`, `exec` and `backup`, behind local type declarations in
  `sqlite/db.ts`. A change is a one-file fix, and the 52 driver tests catch it.

### 2.3 The option: PostgreSQL

Pick it when more than one process must write, when the database should live on another machine, or when
the owner wants SQL tools (psql, pgAdmin). Everything in §1 passed. Costs: a Homebrew service to keep running
and upgrade, and the `pg` package (14 packages). On macOS it also needs
`wal_sync_method = fsync_writethrough` in `postgresql.conf` for power-loss safety, and the
`local … peer` (or `scram-sha-256`) lines in `pg_hba.conf` instead of the `trust` that a plain `initdb` leaves
(check both on a Mac). The prototype sets `COLLATE "C"` on every key column itself, so the cluster's locale
does not matter. It refuses a server whose encoding is not UTF8.

### 2.4 The live bus without `watch()`

`attachLiveRelay(docs)` is a no-op when the store has no `watch`. Events then travel only through the
in-memory bus of the process that made the change. On one Node process that is complete: every SSE
client is connected to the same process. The Mac setup must therefore run **one** `server.js`, not a cluster.
That is the default for `next start` and the standalone server. If a second process is ever needed,
implement `watch()` on Postgres with `LISTEN/NOTIFY` (payload = `{coll, id}`; the listener re-reads the
document). For SQLite, poll `PRAGMA data_version` once a second. Neither is needed now.

---

## 3. Files: the comparison

### 3.1 Candidates

| | Licence | State late 2026 | Mac install (no Docker) | Tested here | Notes |
|---|---|---|---|---|---|
| **`fs` (existing)** | (repo code) | in use | nothing | objects suite 11 pass, 20 GCS-emulator skips, 0 fail; with the upload and file security tests 70 tests, 50 pass, 0 fail | now writes atomically (§4, gap 13). APFS name caveats (§3.4) |
| **SeaweedFS** | Apache-2.0 (LICENSE file checked; a separate enterprise edition exists) | active. Tested 4.57; latest release 4.58 at critic time (2026-12-14) | Homebrew formula (from search). `weed mini` = one-process S3 server | **21/21** (Docker `chrislusf/seaweedfs`, `weed mini`; critic re-run: 21/21 on the native 4.57 linux-amd64 release binary, every port on 127.0.0.1) | admin keys **auto-create** a bucket on PUT. Give the app a bucket-scoped key |
| **RustFS** | Apache-2.0 (LICENSE file checked) | 1.0 GA reported 2026-09-16 (from search). Image 1.0.7, built 2026-11-26; a 1.1.0-preview.1 tag also exists | macOS packaging not checked here; check at build | **21/21** (Docker `rustfs/rustfs`) | young. Some features still marked preview |
| **Garage** | **AGPL-3.0-or-later** (Deuxfleurs) | active. Tags v2.6.0 and v3.0.0-beta1 (from search) | Homebrew bottle for Apple silicon (from search) | not tested (`git.deuxfleurs.fr` is blocked here) | built for geo-distributed clusters. Docs say a single node has no redundancy |
| **VersityGW** | Apache-2.0 (LICENSE file checked) | v1.12.0 (from search) | Go binary | not tested | an S3 gateway that keeps objects as plain files in a folder. A good fit if S3-on-the-Mac is ever wanted |
| **MinIO CE** | **AGPL-3.0** | **Not maintained.** No binaries after RELEASE.2025-09-07. Last source tag RELEASE.2025-10-15T17-29-55Z. Maintenance mode announced 2025-12-03; the README now opens "THIS REPOSITORY IS NO LONGER MAINTAINED" (checked by the critic). Archived 2026-02-12, briefly unarchived, archived again 2026-04-25 (from search). The vendor points to AIStor Free / Enterprise, which are **not** OSI-licensed. A community fork (`pgsty/minio`) exists; not evaluated | Homebrew formula frozen | not tested | **do not recommend**. No security fixes ahead |

S3 client:

| | Weight | Licence | Verdict |
|---|---|---|---|
| `@aws-sdk/client-s3` 3.1189.0 | **26 packages, 22 MB** installed (checked) | Apache-2.0 | too heavy for put/get/head/delete/list |
| `aws4fetch` 1.0.20 | 65 KB, 0 dependencies | MIT | fine, but a dependency for 70 lines |
| **Own SigV4 on `node:crypto`** (`s3Sign.ts`) | **0 packages, 74 lines** | repo | **chosen**. Matches AWS's published GET-object signature vector exactly (test) |

### 3.2 The default: `fs` on the Mac

A folder on the Mac's internal SSD, backed up with the database (§5.7). No server, no keys. The prototype
closes the one real weakness: `put` used to write the final file in place, so a crash mid-write left a
truncated object that `get` returned. `put` now writes `.tmp-<16 hex>` in the same folder (`wx`, 0600),
calls `fsync`, renames it over the target, and unlinks the temp file on error. `list` skips leftover temp
names.

### 3.3 Is an `s3` store worth building now? Yes, as an option

- It is small and proven: `s3Sign.ts` (74 lines) plus `s3Objects.ts` (166 lines), with no dependencies, and 21/21 on two
  independent servers. The suite covers path-style keys, prefix isolation, Range reads, 416 handling,
  paging past 1,000 keys, the 32 MB cap, and refusal of a missing bucket.
- It works with AWS S3, Cloudflare R2, Utho Object Storage and any local server, with the same code. This is the
  only object store for the non-Google hosting targets in `deploy.md`, where an instance disk does not last.
- On the Mac it lets the owner later move only the files offsite (R2) without moving the app.
- It refuses plain `http` unless the host is `127.0.0.1`, `localhost` or `[::1]`. It reads its keys per request
  from the environment, and they never appear in errors.
- **If you run SeaweedFS on the Mac itself, bind it to loopback.** `weed mini` listens on every interface by
  default, on many ports (master, volume, filer, S3, admin, WebDAV, message broker, metrics, debug). The critic's
  run needed `-ip=127.0.0.1 -ip.bind=127.0.0.1`, an explicit port for each of those, `-webdav=false`,
  `-metricsPort=0`, `-admin.port.legacy=0`, and an `-s3.config` identity file (0600) for the keys. Checked from
  `/proc`: all 13 listeners were on 127.0.0.1, including two ports no flag named (8181, 9101). The Mac setup does not install SeaweedFS (`--objects s3`
  only takes an endpoint), so this is the owner's step.

### 3.4 APFS names (check on a Mac)

*(Since 27 Dec 2026 a key has a random id before the name, `assets/<projectId>/<id>/<name>`, so two uploads no longer meet on such a
disk. ADR-023. What follows holds for files from before, for example in a backup.)*

Asset keys keep the user's file name (`assets/<projectId>/<folder>/<name>`, `src/lib/assetKey.ts`). APFS is
**normalization-insensitive** in both variants: `é` (U+00E9) and `e` + U+0301 name the same file. The default
**case-insensitive** variant also makes `Logo.png` and `logo.png` the same file. Firestore, GCS, S3 and Linux
keep them apart. The fs conformance test stores both `odd/é` and `odd/é`. It is therefore **predicted
to fail on any APFS volume**, and two uploads that differ only in case would overwrite each other on the default
volume.

What to do:

1. ~~The setup creates the data folder on an **APFS (Case-sensitive) volume**~~ — **dropped** (`macmini.md` §9.2):
   an extra volume is not unlocked by the boot volume's FileVault unlock, and it fixes case only, not normalisation.
2. Build an **escaped-name layout** for `FsObjectStore` (not in the prototype): every path segment that is not
   plain `[a-z0-9._-]` (upper-case letters escaped too, `macmini.md` §9.2) is stored as `~` plus its UTF-8 bytes in hex. A `.phd-fs-format` marker file
   (`2`) in the object root makes the store refuse to mix layouts. Watch the 255-byte name limit: escape only
   the bytes that need it, and hash-suffix names that would pass 255 bytes. Owner: build group G3.
3. Until then, `phd doctor` (or the setup) runs the fs conformance test on the Mac and reports the result.

---

## 4. Semantic gaps the prototype found and closed

Each gap is covered by a test that compares the driver with `MemoryRows`/`MemoryDocStore` (the reference) or
with the contract text.

| # | Gap | Where it bites | Fix in the prototype |
|---|---|---|---|
| 1 | **Type-strict equality.** `json_extract` turns JSON `true` into `1`, so `true == 1` and `"1" == 1` could match | DocStore `where` | every condition is typed: string → `json_type='text'`, number → `IN ('integer','real')`, boolean → `IN ('true','false')`. Postgres: `data->'f' = $n::jsonb` (jsonb equality is type-strict) |
| 2 | **Mixed-type order.** SQL sorts booleans as integers and puts strings by collation | `orderBy` | `ORDER BY` a rank `CASE` (null 0, bool 1, number 2, string 3), then the typed value, then id |
| 3 | **Code-point order.** Postgres default collation is locale-aware | keys, `orderBy`, `readAfter` | `id text COLLATE "C"` and `COLLATE "C"` on string sort expressions. SQLite BINARY already matches |
| 4 | **Tie order.** Rows break ties by key ascending. Documents break ties by id in the sort direction | paging | separate `ORDER BY` per seam, covered by comparison tests |
| 5 | **Explicit null on update.** JSON merge-patch (`json_patch`) deletes keys set to null | `update` | SQLite: read, merge in JS, write in one transaction. Postgres: `data || $2::jsonb` keeps nulls |
| 6 | **Null filter on rows** must match missing columns too, but `== null` on documents only explicit null | `find`, `query` | rows: `json_extract(...) IS NULL` / `data->>'c' IS NULL`; docs: `json_type = 'null'` / `jsonb_typeof = 'null'` |
| 7 | **Missing `orderBy` field** must drop the document | `query` | `json_type(...) IS NOT NULL` / `data ? 'f'` |
| 8 | **Cast safety.** `(data->>'f')::numeric > 3` throws on a string, and SQL does not promise evaluation order | Postgres inequalities | the cast sits inside `CASE WHEN jsonb_typeof(...) = 'number' THEN … END` |
| 9 | **TTL.** Firestore TTL is a server policy | `expireAt` | an `expire_at` column filled from `expireAt` (validated and normalised with `toISOString()`, a bad value throws), a partial index, and a sweep every 10 minutes (unref'd timer, stopped by `resetStores`). Nothing else sweeps: not on open, not from the daily housekeeping (the driver comment claimed both; corrected by the critic). Expired documents stay readable until the next sweep, as on Firestore. The **memory** DocStore never deletes them |
| 10 | **Characters Postgres cannot store.** U+0000 in `text`/`jsonb` and lone surrogates in `jsonb` | any write | **Closed by the critic.** `assertPgStorable` (`postgres/pool.ts`, was `assertNoNul`) finds a `\u0000` or `\ud800`–`\udfff` escape in the JSON text only when an even number of backslashes precedes it, and refuses with "PostgreSQL cannot store the NUL character (U+0000)…" or "…a lone UTF-16 surrogate (U+D800…)…" (tested on Postgres 17.12, rows and documents). The old `includes("\\u0000")` also **refused the literal six characters `\u0000`** typed in a note; that text now stores (tested). Still open: a NUL or lone surrogate inside a **query value** reaches Postgres and fails there with a driver error, where memory just matches nothing. SQLite stores both (tested) |
| 11 | **Key grammar parity.** A key the Mac accepts must also be valid on Firestore, so a backup can move between them | every write | `assertRowKey` uses the Firestore driver's grammar. Build: move it into `rows.ts` and share it |
| 12 | **Injection.** Table, collection and field names are not parameters | every query | tables only through `rowTable()` (refuses anything not in `TABLES`). Fields only through `jsonName()` (`^[A-Za-z_][A-Za-z0-9_]{0,63}$`). Postgres schema through `schemaName()`. Every value is a `?`/`$n` parameter. Tested with hostile names |
| 13 | **Torn object writes** on `fs` | crash during `put` | temp file + `fsync` + `rename` (§3.2). **Open (critic):** the folder is not `fsync`ed after the rename, so a power cut right after a `put` can bring back the old object or none, while a SQLite row committed later may already name it. Not torn, but lost. The critic tried a folder `fsync`: on this Linux disk it made a `put` 2–5× slower (1,000 puts: 1.8–3.3 s → 7.4–9.8 s) and pushed `secDataRaw.test.ts` past its 60 s token lifetime, so it was **reverted**. Whether APFS needs it (a later F_FULLFSYNC from SQLite may commit the rename anyway) must be measured on the Mac |
| 14 | **Power-loss durability on macOS.** `fsync` there does not flush the drive cache | every commit | `PRAGMA fullfsync=ON; checkpoint_fullfsync=ON` with `synchronous=FULL`. Postgres: `wal_sync_method=fsync_writethrough`. The effect needs a Mac to observe |
| 15 | **The old local-era file.** Pointing the new store at the pre-Firestore `phd.db` would mix schemas | startup | `ensureSchema` refuses a file that has `projects` but no `meta` table and names `npm run import-sqlite`. The default file name is `phd-store.sqlite`, never `phd.db` |
| 16 | **Downgrade.** An older app opening a newer store | startup | a `meta` row with key `schema` (value 1). A newer number is refused |
| 17 | **Test isolation** (prototype bug, fixed). Emptying the Postgres test schema inside `driver.init()` ran again when a second `RowStore` opened, which wiped data that two tests expected to survive "across restarts" | tests only | emptying moved to the factory branch and gated by `PHD_TEST_PG_FRESH=1` |
| 18 | **Bucket auto-create.** SeaweedFS creates a missing bucket on PUT for admin keys, which would hide a typo in `PHD_S3_BUCKET` | `s3` | `get/getHead/list/delete` on a missing bucket throw "does not exist" (tested). The setup gives the app a key limited to its bucket |
| 19 | **File modes.** The database, its `-wal`/`-shm` and its folder must not be world-readable | SQLite | folder 0700, new file chmod 0600 (tested). The backup script runs with `umask 077`, because `backup()`/`VACUUM INTO` copies were 0644 here |
| 20 | **APFS name collisions** | `fs` on a Mac | **open**. See §3.4 |
| 21 | Postgres `numeric` and `count(*)` come back as strings in `pg` | `bump`, `count` | type parser for OID 1700 → `Number`, `count(*)::int`, `RETURNING …::float8` |
| 22 | **Fractional increment** (found by the critic). Postgres `increment` added in `numeric` (decimal): `+0.1` then `+0.2` gave `0.3`, memory and JS give `0.30000000000000004` | `increment` | arithmetic in `float8` (`postgres/docs.ts`). New conformance test "increment uses binary-double arithmetic" in `test/docstoreConformance.ts` passes on memory, SQLite and Postgres. Not run against the Firestore emulator here (out of bounds); that Firestore adds doubles as IEEE-754 doubles is expected but **not re-checked** — the conformance test on the emulator settles it in the build. Today every caller adds 1 or −1 |

Contract mismatches noticed in the repo, not caused by this work (record for the build):

- `src/lib/store/README.md` says the memory DocStore honours `expireAt`, but `docsMemory.ts` does not.
- `scripts/import-sqlite.mjs` prints "Set PHD_GCP_PROJECT to import into Firestore" whenever the target is not
  Firestore. It needs a sqlite/postgres-aware message.

---

## 5. Build spec

### 5.1 Configuration (`src/lib/config.ts`, environment only, as ADR-007 requires)

| Variable | Values / default | Secret? |
|---|---|---|
| `PHD_DB_BACKEND` | `firestore` (default, unchanged) \| `memory` \| **`sqlite`** \| **`postgres`** | no |
| `PHD_SQLITE_FILE` | default `phd-store.sqlite` under `PHD_DATA_DIR`. An absolute path is allowed. `:memory:` is for tests | no |
| `PHD_DATABASE_URL` | Postgres URL. Read only at the point of use (`pgPool()`) | **yes**, unless it is a socket URL with `peer` auth (`postgresql:///phd?host=/tmp`, check on a Mac). Never in a plist or on a command line. The launcher puts it in the environment from the Keychain |
| `PHD_PG_SCHEMA` | default `phd`, `^[a-z][a-z0-9_]{0,40}$` | no |
| `PHD_OBJECTS_BACKEND` | `gcs` \| `fs` \| **`s3`**. Default unchanged | no |
| `PHD_OBJECTS_DIR` | default `objects` under `PHD_DATA_DIR` | no |
| `PHD_S3_ENDPOINT`, `PHD_S3_BUCKET`, `PHD_S3_PREFIX`, `PHD_S3_REGION` (default `us-east-1`) | `s3` store | no |
| `PHD_S3_ACCESS_KEY_ID`, `PHD_S3_SECRET_ACCESS_KEY` (fall back to `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`) | read per request | **yes**. Keychain → launcher environment |
| `PHD_DATA_DIR` | **must be set on the Mac** (hosted mode defaults to `/tmp/phd-data`) | no |
| `PHD_DISK_DURABLE` (new) | `1` = this machine's disk survives restarts | no |

New rules for the build (not in the prototype):

- When `isHosted()` and `PHD_DISK_DURABLE=1`, the default objects backend is `fs`, not `gcs`, and `cloudStatus`
  stops flagging `fs` + hosted as "fail".
- When `PHD_DB_BACKEND=sqlite` and `PHD_DATA_DIR` is unset in hosted mode, the config throws "set PHD_DATA_DIR to a
  durable folder", so a Mac never writes its only copy to `/tmp`.

### 5.2 Schema and migrations on init

The database is created on first use. There is nothing to run by hand.

- **SQLite** (`sqlite/db.ts` `ensureSchema`, one transaction): `meta(key TEXT PRIMARY KEY, value TEXT) STRICT` with
  the row `('schema', '1')`. `r_<table>(id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT` for each name in `TABLES`.
  Expression indexes `json_extract(data,'$.<col>')` from `ROW_INDEXES` (`sqlShared.ts`). `docs(coll TEXT, id TEXT,
  data TEXT, expire_at TEXT, PRIMARY KEY (coll, id)) STRICT`, a partial index on `expire_at`, and
  `(coll, json_extract(data,'$.<f>'))` indexes from `DOC_INDEXES`. PRAGMAs: `journal_mode=WAL`,
  `synchronous=FULL`, `fullfsync=ON`, `checkpoint_fullfsync=ON`, `busy_timeout=5000`.
- **Postgres** (`postgres/pool.ts` `ensureSchema`): under `pg_advisory_xact_lock(hashtext('phd-schema'))`, in one
  transaction: `CREATE SCHEMA IF NOT EXISTS`, `meta`, `r_<table>(id text COLLATE "C" PRIMARY KEY, data jsonb NOT NULL)`,
  `(data->'<col>')` indexes, `docs(coll text COLLATE "C", id text COLLATE "C", data jsonb, expire_at timestamptz,
  PRIMARY KEY (coll, id))` and indexes. Runs once per schema per process.
- **Later migrations**: one numbered function per version in the same file, applied in order inside the same
  transaction or lock, then the `schema` row is bumped. Adding a table to `TABLES` needs no migration:
  `CREATE TABLE IF NOT EXISTS` runs every start. Adding an index means adding it to `ROW_INDEXES`/`DOC_INDEXES`.

### 5.3 Files to add or change

Reference implementation for every file: the same path under
`/tmp/claude-0/s/201941433490/scratchpad/macmini/proto/`.

| File | Change | Group |
|---|---|---|
| `src/lib/store/sqlShared.ts` | **new** (136 lines): `rowTable`, `jsonName`, `assertRowKey`, `rowForStorage`, `uniqueFailed`, `missingRow`, `withExpiry`, `ROW_INDEXES`, `DOC_INDEXES` | G1 |
| `src/lib/store/sqlite/db.ts` | **new** (152): singleton, PRAGMAs, `tx`, `ensureSchema`, `backupSqlite`, local types for `node:sqlite` | G1 |
| `src/lib/store/sqlite/rows.ts` | **new** (148): `SqliteRows implements RowDriver` | G1 |
| `src/lib/store/sqlite/docs.ts` | **new** (198): `SqliteDocStore` (no `watch`), expiry sweep | G1 |
| `src/lib/store/rows.ts` + `src/lib/store/firestore/rows.ts` | move `assertRowKey` into `rows.ts`, used by both | G1 |
| `test/store.sqlite.test.ts`, `test/docstore.sqlite.test.ts` | **new**, always run (no service): 28 + 24 tests | G1 |
| `src/lib/store/postgres/pool.ts`, `rows.ts`, `docs.ts` | **new** (126 + 143 + 178). Add the lone-surrogate check (gap 10) | G2 |
| `test/store.postgres.test.ts`, `test/docstore.postgres.test.ts` | **new**, skipped with "PHD_TEST_DATABASE_URL is not set — point it at a throwaway PostgreSQL database to run the Postgres data-store tests" | G2 |
| `package.json`, `package-lock.json` | `pg ^8.23.1`, `@types/pg`. `@types/node` to `^22` (gives `node:sqlite` types). Scripts `test:sqlite`, `test:postgres` (below) | G2 |
| `src/lib/store/s3Sign.ts`, `src/lib/store/s3Objects.ts` | **new** (74 + 166) | G3 |
| `src/lib/store/fsObjects.ts` | atomic `put`, skip `.tmp-*` in `list`. Later: the escaped-name layout (§3.4) | G3 |
| `test/objectsConformance.ts` | **new**: the object conformance moved out of `objects.test.ts` so both files share it | G3 |
| `test/objects.test.ts` | imports the shared conformance | G3 |
| `test/objects.s3.test.ts` | **new**, skipped with "PHD_TEST_S3_ENDPOINT is not set — start an S3-compatible server to run the S3 tests" | G3 |
| `src/lib/config.ts` | backends, variables and rules of §5.1 | G4 |
| `src/lib/store/index.ts` | `sqlite`/`postgres` in `buildData`/`buildDocs`, `s3` in `buildObjects`, `closers` run by `resetStores` | G4 |
| `src/lib/runtime.ts` | `diskIsDurable()` (`PHD_DISK_DURABLE`) | G4 |
| `src/lib/cloudStatus.ts` | checks for sqlite (file path and mode, `integrity_check` quick variant, last backup age), postgres (connect, schema version, `wal_sync_method`), s3 (HEAD the bucket). No Firestore index probes when the backend is not Firestore. `fs` + hosted is fine when the disk is durable | G4 |
| `test/backend-override.mjs` | **new** preload: `PHD_TEST_DB_BACKEND=sqlite\|postgres` turns every `PHD_DB_BACKEND="memory"` in the tests into the backend under test | G4 |
| `test/secData2Store.test.ts` | add `sqlite` (always) and `postgres` (gated) to its backend list | G4 |
| `scripts/import-sqlite.mjs` | target message for sqlite/postgres. Refuse when the source and target are the same file | G4 |
| `scripts/store-backup.mjs` | **new**: an online backup for the configured backend (sqlite: `backupSqlite` + `integrity_check` + 0600; postgres: prints the `pg_dump` command; objects: `tar` of the fs folder). Used by the Mac launchd job and by people | G4 |
| `src/lib/store/README.md` | backend table (§5.5) | G5 |
| `ARCHITECTURE.md` | ADR-016 (§5.5). Add "*(Amended by ADR-016 for self-hosting; unchanged on Google Cloud.)*" to the ADR-007 heading | G5 |
| `docs/cloud-contract.md` | variables of §5.1. "There is no SQL" becomes "No SQL on Google Cloud; self-hosting drivers in `sqlite/` and `postgres/` (ADR-016)" | G5 |
| `README.md` | "Run it on your own machine (Mac mini)": points to the Mac mini guide and to `npm run test:sqlite` | G5 |
| Mac mini setup files (owned by the Mac mini guide) | `phd-store-backup.sh` and `com.phdengineer.store-backup.plist` (§5.7). Environment `PHD_DB_BACKEND=sqlite`, `PHD_OBJECTS_BACKEND=fs`, `PHD_DATA_DIR`, `PHD_DISK_DURABLE=1`. The case-sensitive volume (§3.4) | Mac group |

`package.json` scripts (G2):

```json
"test:sqlite":   "PHD_TEST_DB_BACKEND=sqlite node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./test/backend-override.mjs --import ./test/resolve-ts.mjs --test test/*.test.ts",
"test:postgres": "PHD_TEST_DB_BACKEND=postgres node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./test/backend-override.mjs --import ./test/resolve-ts.mjs --test test/*.test.ts",
"store-backup":  "node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs scripts/store-backup.mjs"
```

`npm test` stays as it is and needs no service. It runs the SQLite driver files every time and skips the Postgres
and S3 files with the messages above. `test:postgres` needs `PHD_TEST_DATABASE_URL` pointing at a **throwaway**
database (each process uses its own random schema). In CI, add a Postgres service container and a SeaweedFS
`weed mini` container and set `PHD_TEST_DATABASE_URL`, `PHD_TEST_S3_ENDPOINT` and the S3 keys from the CI secret
store.

### 5.4 Code standards the prototype already follows

- `>>> WHY` / `RULE` / `RESTRICTION` comments at every decision (layout, typing, durability, injection).
- **Parameterised queries only.** The only interpolated SQL fragments are table names from `rowTable()`
  (refuses names outside `TABLES`), field names from `jsonName()`, and the schema from `schemaName()`.
- Collections come from `collections.ts`, tables from `TABLES`. No name is a string literal in the drivers.
- Secrets are read at the point of use (`pgPool()`, per S3 request) and never logged. All test logs were grepped
  for `postgres://phd:` and the S3 keys: 0 hits.

### 5.5 Documentation text

`src/lib/store/README.md`, "Which backend":

| | Database | Files |
|---|---|---|
| Hosted on Google Cloud (Cloud Run) | Firestore | Cloud Storage bucket |
| **Self-hosted (Mac mini)** | **`PHD_DB_BACKEND=sqlite`**: one file, `phd-store.sqlite` under `PHD_DATA_DIR` | a folder (`fs`), or `s3` |
| Self-hosted, several processes or a separate DB machine | `PHD_DB_BACKEND=postgres` + `PHD_DATABASE_URL` | `fs` or `s3` |
| Other clouds (AWS, Utho) | Firestore, or Postgres | **`s3`** (AWS S3, R2, Utho) |
| Local, emulator | `FIRESTORE_EMULATOR_HOST` set | a folder under `data/` |
| Quick look / tests | `PHD_DB_BACKEND=memory`: nothing is saved | a folder |

The line "There is no SQL backend" is replaced by: "SQL exists only behind the seams, for self-hosting (ADR-016).
An old local-era SQLite workspace (`phd.db`) is still imported once with `npm run import-sqlite`. The new store
refuses to open it."

`ARCHITECTURE.md`:

> **ADR-016 — Local SQL backend for self-hosting.**
> Context: ADR-007 put the hosted dashboard on Cloud Run with Firestore and Cloud Storage, by the owner's
> directive "no SQL, I will use Firebase". The owner then asked to host the same dashboard on a Mac mini, with
> open-source databases and object storage running locally and no Google Cloud dependency.
> Decision: on Google Cloud nothing changes. Firestore and Cloud Storage remain the only backends there, and
> `firestore` stays the default. For a self-hosted machine, the same seams gain two drivers: `sqlite`
> (Node's built-in `node:sqlite`, the self-hosting default: no service, no password, one file) and
> `postgres` (opt-in, `pg`). An `s3` ObjectStore covers S3-compatible storage. SQL stays below the seam:
> `DataStore`/`DocStore` callers do not change, names come only from `TABLES` and `collections.ts`, every value
> is a parameter, and each driver passes the same conformance suites as Firestore and memory.
> Consequences: a self-hosted server runs one Node process, because neither driver implements `watch()`.
> Backup uses the online backup API, not a file copy: ADR-002's "copy the file" loses the WAL. ADR-002
> stays superseded. The local-era schema is not revived, the new store refuses that file, and
> `npm run import-sqlite` still converts it.

### 5.6 `cloudStatus` (the settings health page)

Today it assumes `firestore` or `memory`, flags `fs` + hosted as "fail", and probes Firestore indexes. Add:

- `sqlite`: file path, size, mode 0600 (warn otherwise), `PRAGMA quick_check` (on demand only, not on every
  page load), journal mode `wal`, `fullfsync` on, Node's SQLite version, age of the newest backup in
  `PHD_BACKUP_DIR` (warn after 36 h).
- `postgres`: connects, server version, UTF8, the `meta` row `schema`, `wal_sync_method` (warn unless
  `fsync_writethrough` on macOS). The URL is never shown.
- `s3`: HEAD on the bucket and the endpoint host only.
- No Firestore index probes when the backend is not Firestore.

### 5.7 Backup and restore commands

**SQLite (default).** Never `cp` the live file. Checked here: a copy of only `phd-store.sqlite` while the app had
written 4 projects gave `no such table: r_projects`, because everything was still in `-wal`. Both online methods
produced complete copies (4 of 4 projects, `integrity_check` = `ok`).

```bash
# back up (online; the service may keep running)
umask 077
/usr/bin/sqlite3 /opt/phd/data/phd-store.sqlite ".backup '/opt/phd/backups/manual/phd-store.sqlite'"
/usr/bin/sqlite3 /opt/phd/backups/manual/phd-store.sqlite 'PRAGMA integrity_check'        # prints: ok
tar -C /opt/phd/data --exclude '.tmp-*' -czf /opt/phd/backups/manual/objects.tar.gz objects
# or, without the sqlite3 command line:  npm run store-backup -- --to /opt/phd/backups/manual

# restore (the service must be stopped: a running process would keep writing to the old file)
# (Critic fix: the data folder is _phd-only 0700, so every step needs sudo; the old store is KEPT aside in a
#  dated folder instead of a fixed "replaced" folder a second restore would overwrite; the copy is checked first.)
B=/opt/phd/backups/<stamp>                                                           # a finished folder, never *.partial
(cd "$B" && shasum -a 256 -c SHA256SUMS)                                             # every file: OK
sudo launchctl bootout system/com.phdengineer.app
OLD=/opt/phd/data/replaced-$(date -u +%Y%m%dT%H%M%SZ)
sudo -u _phd mkdir "$OLD" && sudo -u _phd sh -c 'mv "$1"/phd-store.sqlite* "$2"/ && mv "$1/objects" "$2/"' _ /opt/phd/data "$OLD"   # file, -wal and -shm together
sudo install -o _phd -g _phd -m 600 "$B/phd-store.sqlite" /opt/phd/data/phd-store.sqlite
sudo -u _phd /usr/bin/sqlite3 /opt/phd/data/phd-store.sqlite 'PRAGMA integrity_check'   # prints: ok
sudo -u _phd tar -C /opt/phd/data -xzf "$B/objects.tar.gz"
sudo launchctl bootstrap system /Library/LaunchDaemons/com.phdengineer.app.plist
# when the app is healthy again and you are sure:  sudo rm -rf "$OLD"
```

The stale `-wal` and `-shm` files must move **with** the old file. A WAL left beside a restored file would be
replayed on top of it. The objects folder moves aside too, so objects uploaded after the backup do not linger.
`/opt/phd`, the label and `_phd` follow the Mac mini guide (`macmini.md` §8.7, which `phdctl` wraps). Note the
`bootout`→`bootstrap` timing caveat in `macmini.md` §13. macOS ships `/usr/bin/sqlite3`. It must be 3.37 or later (STRICT tables): check with
`sqlite3 --version` on a Mac.

Nightly job (content for the Mac mini group). Validated with `bash -n` and Python `plistlib`. Run three times on
Linux against a test stand-in for `sqlite3`: it kept the newest 2 when `PHD_BACKUP_KEEP=2`, wrote files 0600,
left `.tmp-*` files out, and `shasum -c` passed.

```bash
#!/bin/bash
# Nightly local backup of the PhD Engineer store on the Mac mini: the SQLite file (online copy,
# never `cp` — the newest writes live in the -wal file) plus the object folder.
# >>> RESTRICTION: no secret is read or printed here; the SQLite store has no password.
set -euo pipefail
umask 077                                   # copies are 0600, like the live file
DATA="${PHD_DATA_DIR:?PHD_DATA_DIR is not set}"
DEST="${PHD_BACKUP_DIR:?PHD_BACKUP_DIR is not set}"
KEEP="${PHD_BACKUP_KEEP:-14}"
DB="$DATA/${PHD_SQLITE_FILE:-phd-store.sqlite}"
OBJ="${PHD_OBJECTS_DIR:-objects}"
case "$DEST" in *"'"*|*$'\n'*) echo "PHD_BACKUP_DIR must not contain quotes or newlines" >&2; exit 1;; esac
[ -f "$DB" ] || { echo "no store at $DB" >&2; exit 1; }
final="$DEST/$(date -u +%Y%m%dT%H%M%SZ)"
out="$final.partial"                        # renamed only when every check passed (critic fix)
mkdir -p "$DEST"
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z.partial' -mmin +720 -exec rm -rf -- {} +
mkdir "$out"; trap 'rm -rf -- "$out"' EXIT
/usr/bin/sqlite3 "$DB" ".backup '$out/phd-store.sqlite'"
check="$(/usr/bin/sqlite3 "$out/phd-store.sqlite" 'PRAGMA integrity_check')"
[ "$check" = "ok" ] || { echo "backup failed integrity_check: $check" >&2; exit 1; }
if [ -d "$DATA/$OBJ" ]; then
  tar -C "$DATA" --exclude '.tmp-*' -czf "$out/objects.tar.gz" "$OBJ"
fi
( cd "$out" && shasum -a 256 ./* > SHA256SUMS )
mv -- "$out" "$final"; trap - EXIT; out="$final"
# keep the newest $KEEP backups (BSD-safe: no `head -n -N`)
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort -r | tail -n +"$((KEEP + 1))" |
  while IFS= read -r old; do rm -rf -- "$old"; done
echo "backup ok: $out"
```

*(Critic: before this fix a failed night left a dated folder that counted as a backup, and fourteen failed
nights in a row would have rotated out every good one. The Mac mini copy, `deploy-macmini/bin/phd-store-backup.sh`,
also covers Postgres and is the one to build from.)*

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.phdengineer.store-backup</string>
  <key>UserName</key>
  <string>phd</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>/opt/phd/bin/phd-store-backup.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PHD_DATA_DIR</key>
    <string>/opt/phd/data</string>
    <key>PHD_BACKUP_DIR</key>
    <string>/opt/phd/backups</string>
    <key>PHD_BACKUP_KEEP</key>
    <string>14</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>17</integer>
  </dict>
  <key>LowPriorityIO</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/opt/phd/logs/store-backup.log</string>
  <key>StandardErrorPath</key>
  <string>/opt/phd/logs/store-backup.log</string>
</dict>
</plist>
```

Install as a LaunchDaemon (`/Library/LaunchDaemons/`, root:wheel, 0644), then
`sudo launchctl bootstrap system /Library/LaunchDaemons/com.phdengineer.store-backup.plist`. Check on a Mac with
`plutil -lint`. No secret goes into the plist: the SQLite path needs none.

**Time Machine:** it may back up `/opt/phd/backups` and the objects folder. Exclude the **live** database
(`sudo tmutil addexclusion /opt/phd/data/phd-store.sqlite` and its `-wal`/`-shm`), because Time Machine copies files one
at a time and can capture the file and its WAL at different moments. The nightly online copy is the database
backup.

**Offsite (optional):** `restic` (BSD-2-Clause) from `/opt/phd/backups` to any S3-compatible bucket, the same tool
`deploy.md` D13 uses for servers. Its repository password lives in the Keychain.

**PostgreSQL (option).** The password comes from `~/.pgpass` (0600), or there is none with socket `peer` auth.
It is never on the command line:

```bash
pg_dump  -h /tmp -U phd -d phd -n phd -Fc -f /opt/phd/backups/<stamp>/phd.dump      # online, consistent snapshot
pg_restore -h /tmp -U phd -d phd --clean --if-exists /opt/phd/backups/<stamp>/phd.dump   # service stopped
```

Checked here: `pg_dump -Fc` of a schema and `pg_restore` into a new database restored all 28 tables, the same row
counts and the `meta` row `schema` = 1.

### 5.8 `npm run import-sqlite` with the new backend

`scripts/import-sqlite.mjs` writes through `getStore().rawWrite` and `getObjectStore()`, so it does not care what the
target is. Set `PHD_DB_BACKEND=sqlite` (or `postgres`) and the same `PHD_DATA_DIR` as the service, then run it.
It refuses a non-empty target without `--merge`, as before. Two rules for the build:

- **Stop the service while importing.** `node:sqlite` is synchronous: a second writer would hold the lock and
  block the app's event loop for up to `busy_timeout` (5 s) per write.
- The old file (`phd.db`, local-era schema) and the new store (`phd-store.sqlite`) are different files. The new
  store refuses to open the old one (gap 15). The script should also refuse a source that is the target.

The whole suite on SQLite and on Postgres includes `test/importSqlite.test.ts`. The import ran into both new
backends and passed.

### 5.9 The planned Google Drive backup (`platform/backup.md`)

That design exports **through the storage seams**: rows with `rawReadAfter(table, after, 500)`, documents with
`docs.query({ afterId, limit: 500 })`, objects with a new `ObjectStore.listAfter`. It therefore works on SQLite
and Postgres unchanged. Both drivers implement `readAfter` and `afterId` in code-point key order (tested), and
`docs.query` with no `orderBy` orders by id. For the `s3` store, `listAfter` maps to ListObjectsV2 `start-after`
(exclusive, the same meaning). Its restore writes through `rawWrite`/`setMany`/`put`, which the new drivers support. Its
"cron" is an HTTP call: on the Mac it comes from a launchd job with the cron secret read from the Keychain.

On the Mac the Drive backup adds an offsite copy. It does not replace the nightly local copy, which is a faster,
point-in-time restore for the whole machine.

**Overlap:** `backup.md` group G1 also edits `src/lib/store/types.ts`, `fsObjects.ts`, `gcsObjects.ts`,
`index.ts` and `test/objects.test.ts`. Do not build it in parallel with G3/G4 here. Land this work first, then the
backup's G1 adds `listAfter` to `fsObjects.ts`, `gcsObjects.ts` **and** `s3Objects.ts`.

### 5.10 Build groups (disjoint file lists)

| Group | Files (only these) | Depends on | Done when |
|---|---|---|---|
| **G1 SQLite** | `src/lib/store/sqlShared.ts`, `src/lib/store/sqlite/db.ts`, `src/lib/store/sqlite/rows.ts`, `src/lib/store/sqlite/docs.ts`, `src/lib/store/rows.ts`, `src/lib/store/firestore/rows.ts`, `test/store.sqlite.test.ts`, `test/docstore.sqlite.test.ts` | none (G2's conformance test runs here too) | 53/53 (28 + 25 with G2's conformance addition), `npm test` unchanged otherwise |
| **G2 Postgres** | `src/lib/store/postgres/pool.ts`, `src/lib/store/postgres/rows.ts`, `src/lib/store/postgres/docs.ts`, `test/store.postgres.test.ts`, `test/docstore.postgres.test.ts`, **`test/docstoreConformance.ts`** (critic: the fractional-increment test; it also runs for memory, SQLite and the Firestore emulator), `package.json`, `package-lock.json` | G1 (`sqlShared.ts`) | 48/48 (23 + 25) against a throwaway Postgres. Skipped with the message otherwise. The new conformance test must also pass on the Firestore emulator (not run by the critic: the emulator on :8085 was out of bounds) |
| **G3 Objects** | `src/lib/store/s3Sign.ts`, `src/lib/store/s3Objects.ts`, `src/lib/store/fsObjects.ts`, `test/objectsConformance.ts`, `test/objects.test.ts`, `test/objects.s3.test.ts` | none | `objects.test.ts` 0 fail. 21/21 on a SeaweedFS `weed mini`. Later: escaped-name layout |
| **G4 Wiring** | `src/lib/config.ts`, `src/lib/store/index.ts`, `src/lib/runtime.ts`, `src/lib/cloudStatus.ts`, `test/backend-override.mjs`, `test/secData2Store.test.ts`, `scripts/import-sqlite.mjs`, `scripts/store-backup.mjs` | G1, G2, G3 | `npm test`, `npm run test:sqlite`, `npm run test:postgres` match §6. A standalone build runs on sqlite + fs |
| **G5 Docs** | `src/lib/store/README.md`, `ARCHITECTURE.md`, `docs/cloud-contract.md`, `README.md` | G4 | text of §5.5 |
| **Mac group** (the Mac mini guide) | its setup script, launchd plists, `phd-store-backup.sh` | G4 | §7 checks done on the M2 |

G1 and G3 can run in parallel. G2 follows G1. G4 joins them. G5 is last. None of these groups shares a file with another.

---

## 6. Prototype results

Prototype: `/tmp/claude-0/s/201941433490/scratchpad/macmini/proto` (copy of `b17e071`, `npm ci` = 516 packages,
plus `pg` and `@types/pg`). Logs: `/tmp/claude-0/s/201941433490/scratchpad/macmini/final/` (whole suites, final code)
and `/tmp/claude-0/s/201941433490/scratchpad/macmini/*.log` (single files and earlier runs). Servers ran in Docker on
`127.0.0.1` ports above 18000 with generated credentials in 0600 files, which were never printed. All of them were
removed afterwards.

| What | Command (from the prototype folder) | Result |
|---|---|---|
| Whole suite, memory | `node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs --test test/*.test.ts` | 439 tests, **388 pass, 1 fail \*, 50 skipped**, 53 s |
| Whole suite on SQLite | `PHD_TEST_DB_BACKEND=sqlite node … --import ./test/backend-override.mjs --import ./test/resolve-ts.mjs --test test/*.test.ts` | 439 tests, **388 pass, 1 fail \*, 50 skipped**, 53 s. An earlier traced run showed every store build on SQLite (17 DataStore and 31 DocStore builds, the same counts as memory) |
| Whole suite on PostgreSQL 17.12 plus `s3` on SeaweedFS | `PHD_TEST_DB_BACKEND=postgres PHD_TEST_DATABASE_URL=… PHD_TEST_S3_ENDPOINT=http://127.0.0.1:18910 node … (same)` | 483 tests, **453 pass, 1 fail \*, 29 skipped**, 109 s. Logs grepped for the database URL and the S3 keys: 0 hits |
| SQLite driver files | `node … --test test/store.sqlite.test.ts test/docstore.sqlite.test.ts` | **28/28 and 24/24** |
| Postgres driver files | `PHD_TEST_DATABASE_URL=… node … --test test/store.postgres.test.ts test/docstore.postgres.test.ts` | **23/23 and 23/23** |
| `s3` on SeaweedFS 4.57 (`weed mini`) | `PHD_TEST_S3_ENDPOINT=http://127.0.0.1:18910 node … --test test/objects.s3.test.ts` | **21/21** (20/21 before gap 18 was handled) |
| `s3` on RustFS 1.0.7 | `PHD_TEST_S3_ENDPOINT=http://127.0.0.1:18900 …` | **21/21** |
| fs objects after the atomic-write change | `node … --test test/objects.test.ts` | 31 tests: 11 pass, 20 skipped (GCS emulator), 0 fail. With `secUploads*` and `secData2Files`: 70 tests, 50 pass, 20 skipped, 0 fail |
| SigV4 | AWS's published GET-object example | signature matches exactly |
| Crash safety | child process writing in a loop, killed with SIGKILL | `integrity_check` ok. No committed row lost, no gap |
| Concurrency | 2,000 parallel `increment` (SQLite), 500 (Postgres) | exact totals |
| Production build | `PHD_MODE=local npx next build` (in the prototype copy) | exit 0. `pg` traced into `.next/standalone/node_modules` as an external package (no `next.config.ts` change needed) |
| Standalone server on SQLite | `node --disable-warning=ExperimentalWarning --require ./server/bodyGuard.cjs server.js` (PORT 18431, 127.0.0.1) | `/api/health` reports sqlite + fs. 4 projects created, **all 4 still there after a restart**. `/` and `/projects` return 200. Database, `-wal` and `-shm` are 0600. No errors in the log |
| Standalone server on Postgres | same, schema `smoke` | health OK, create and list OK, 0 occurrences of `postgres://` in the log |
| SQLite backup | `VACUUM INTO`, `sqlite.backup()`, naive `cp` of the main file | 4/4, 4/4 (`integrity_check` ok), **0 (table missing)** |
| Backup script | §5.7 script, three runs, `PHD_BACKUP_KEEP=2`, with a test stand-in for `sqlite3` | 2 kept, files 0600, `shasum -c` OK |
| Postgres backup | `pg_dump -Fc -n smoke` → `pg_restore` into a new database | 28/28 tables, same counts, `meta` row `schema` = 1 |
| npm weight | `npm i` in empty folders | `pg`: 14 packages, 956 KB. `@aws-sdk/client-s3`: 26 packages, 22 MB. Own SigV4: 0 |

\* `test/deploy.test.ts` "the deploy script parses, and only sets settings the app reads" fails before and after
this work. It expects the Dockerfile's old `CMD`.

Size of the prototype: 2,070 new lines (9 source files, 1,321 lines; 7 test files, 749 lines). Changes to 4
existing files (`config.ts`, `store/index.ts`, `fsObjects.ts`, `objects.test.ts`) and `package.json`.

---

## 7. What was verified on Linux, and what must be checked on a Mac

| Checked here on Linux (2026-12-14) | Must be checked on the Apple silicon M2 |
|---|---|
| Every driver against the full suite and the conformance suites (§6) | `fullfsync`/`checkpoint_fullfsync` really issue F_FULLFSYNC (they are no-ops on Linux). Check `PRAGMA fullfsync` returns 1 and measure insert latency, which should be a few ms on the internal SSD |
| SIGKILL crash safety of the SQLite store | power-loss behaviour (only testable on the real machine, by pulling power during a write loop) |
| Online backups, the backup script (`bash -n`, run on Linux with a stand-in), plist (`plistlib`) | `plutil -lint`, `launchctl bootstrap`, `/usr/bin/sqlite3 --version` ≥ 3.37, BSD `tar --exclude`, `shasum`, BSD `find`/`sort`/`tail` |
| Postgres 17.12 in Docker (Linux) | Homebrew `postgresql@17`: `brew services`, its `initdb` locale and auth (`trust` → `peer`/`scram`), `wal_sync_method = fsync_writethrough`, socket path for `PHD_DATABASE_URL` |
| SeaweedFS and RustFS in Docker | the Homebrew SeaweedFS formula and the RustFS macOS binary, only if `s3` is wanted on the Mac |
| `node:sqlite` on Node 22.23.5 (and 24.24.0 linux-x64 in the Mac mini app copy) | Node 24.24.0 darwin-arm64 from nodejs.org, pinned by `macmini.md` (not Homebrew): no warning, `process.versions.sqlite` |
| fs conformance on ext4 | **APFS**: predicted failure of `odd/é` vs `odd/é`, and case collisions on the default volume. Until G3's escaped-name layout lands; the case-sensitive volume was dropped (`macmini.md` §9.2). Whether a power cut right after `put` can lose the rename (§4 gap 13: no folder `fsync`) |
| — | Secrets: none are needed for SQLite + fs. If Postgres or S3 is chosen, the Keychain → launcher → environment path (Mac mini guide) |

---

## 8. Sources and method

- `node:sqlite` stability: Node API docs for 22, 24 and 26, and nodejs/node#61262 (warning removed, 1.2 RC in 24.15+/25.7+), from
  search. Version and SQLite version checked locally on v22.23.5.
- MinIO: the minio/minio README (maintenance notice), release tags through `git ls-remote --tags`, news coverage
  of the archive. Archive date differs by source (2026-04-25 in most, February 2026 in one).
- SeaweedFS 4.57, Garage v2.6.0 / v3.0.0-beta1, RustFS 1.0.7, VersityGW v1.12.0, FerretDB v2.7.0: `git ls-remote --tags`
  and project pages. The GitHub REST API (`gh api`) was refused for this session, and `formulae.brew.sh` and
  `git.deuxfleurs.fr` are blocked by the network policy. Homebrew details are therefore **from search** and must be
  re-checked.
- npm sizes and licences: measured with `npm i` into empty scratch folders on 2026-12-14.
- Postgres jsonb behaviour (NUL, lone surrogates, collation): probed on postgres:17-alpine (17.12).

---

## Critic notes

Adversarial review, 2026-12-14. The suites were re-run on this Linux machine **without Docker** (the daemon was
not running and starting it would have changed shared state): Postgres 17.12 from the MIT-licensed
`@embedded-postgres/linux-x64` npm package, run as `nobody` in a private mount namespace on 127.0.0.1:18532 with a
generated password in a 0600 file; SeaweedFS 4.57 from its GitHub release (`weed mini`, every listener on
127.0.0.1). No container was created. Both servers were stopped by pid at the end. Critic workspace and logs:
`/tmp/claude-0/s/201941433490/scratchpad/macmini/critic/`. Nothing under `/home/user/the-phd-engineer` was written.

**Claimed counts, re-checked on the original prototype:** memory 439 / 388 pass / 1 fail / 50 skipped; SQLite the
same; Postgres + `s3` 483 / 453 / 1 / 29; SQLite driver files 28 + 24; Postgres driver files 23 + 23; `s3` on
SeaweedFS 21/21. **All confirmed.** Logs grepped for the database password and the S3 secret: 0 hits.

**Changes to this document**

1. §1: the DocStore operators are `==, <, <=, >, >=` only — the text listed `!=` and `in`, which `DocOp` does
   not have. `orderBy` is `[field, dir]`. Added that `increment` is binary-double arithmetic and that the memory
   store never deletes expired documents.
2. §0 rule 3 and §3.4: the case-sensitive APFS volume is marked dropped (as `macmini.md` §9.2 decided); the
   escaped-name plain set is `[a-z0-9._-]` (upper case escaped too), as in `macmini.md`.
3. §3.1: licences of SeaweedFS, RustFS and VersityGW checked in their LICENSE files (Apache-2.0); SeaweedFS
   4.58 is now the latest release (4.57 tested); RustFS has a 1.1.0-preview.1 tag. **MinIO**: the README now
   opens "THIS REPOSITORY IS NO LONGER MAINTAINED" (read by the critic); maintenance mode announced 2025-12-03,
   archived 2026-02-12, briefly unarchived, archived again 2026-04-25 (from search — this reconciles the two dates
   the text gave); AIStor Free is not OSI; a community fork `pgsty/minio` exists and was not evaluated.
4. §3.3: SeaweedFS on the Mac must be bound to loopback (it listens on every interface and on many ports by
   default; two of the critic's 13 listeners were on ports no flag named).
5. §4 gap 9: the sweep runs only on the 10-minute timer; the driver comment claimed a sweep on open and from
   the daily housekeeping, which do not exist (comment corrected in `sqlite/docs.ts`).
6. §4 gap 10: **closed in the prototype** (`assertPgStorable`), see below. Remaining: such characters in a
   *query value* still give a driver error on Postgres.
7. §4 gap 13: **open** — no folder `fsync` after the rename; the critic's attempt was measured and reverted.
8. §4 gap 16, §5.2, §5.6, §5.7 and §6: the `meta` key is `schema`, not `schema_version`.
9. §4 new gap 22 (fractional increment on Postgres), **fixed** (`float8`).
10. §5.7: the restore used the user `phd` and moved files in the 0700 data folder without `sudo`, overwrote a
    fixed `replaced/` folder and never checked `SHA256SUMS`; rewritten with `_phd`, `sudo`, a dated folder kept
    aside (objects too) and the checksum check. The inline nightly script builds into `<UTC>.partial`.
11. §5.10: G2 now owns `test/docstoreConformance.ts`; G1 done-when 53/53, G2 48/48.
12. §6: critic re-run rows; the 5 `secDataRaw.test.ts` failures seen in one run, and why.
13. §7: Node is pinned from nodejs.org by the Mac mini guide (not Homebrew); the dropped case-sensitive volume
    removed; the folder-`fsync` question added for the Mac.

**Prototype changes** (`/tmp/claude-0/s/201941433490/scratchpad/macmini/proto/`):

- `src/lib/store/postgres/pool.ts`: `assertNoNul` → `assertPgStorable`. The old `json.includes("\\u0000")` let a
  lone surrogate through to a raw "invalid input syntax for type json" **and refused the literal six characters
  `\u0000`** that a user might type in a note (JSON-escaped as `\\u0000`). The new check matches a `\u0000` or
  `\ud800`–`\udfff` escape only after an even number of backslashes. Callers in `postgres/rows.ts`, `postgres/docs.ts`.
- `src/lib/store/postgres/docs.ts`: `increment` adds in `float8` instead of `numeric` (probe: `+0.1, +0.2` gave
  `0.3` on Postgres, `0.30000000000000004` on memory and SQLite).
- `src/lib/store/sqlite/docs.ts`: header comment on the sweep corrected.
- Tests: `test/docstoreConformance.ts` "increment uses binary-double arithmetic" (memory, SQLite, Postgres: pass);
  `test/docstore.postgres.test.ts` NUL / lone surrogate / literal `\u0000` (pass); `test/store.postgres.test.ts`
  lone surrogate and literal text on rows (pass).
- `src/lib/store/fsObjects.ts`: a folder `fsync` was added and **reverted** (2–5× slower `put` here; see gap 13).
- After the fixes: driver files SQLite 53/53, Postgres 48/48; the changed files plus `secDataRaw` and `objects`
  on memory 70 pass / 22 skipped, SQLite the same, Postgres + `s3` 118 / 20, 0 fail everywhere; 0 secret hits.

**Probes that found nothing wrong** (critic file `/tmp/claude-0/s/201941433490/scratchpad/macmini/critic/probes/probes.test.ts`):
create-if-absent and `increment` across 4 racing processes on one SQLite file (300 ids, exactly 300 wins,
1,200 increments exact); a 6 MB document round-trips on SQLite; injection review of every SQL string (tables via
`rowTable`, fields via `jsonName`, schema via `schemaName`, every value bound; the increment field is a bound
jsonb key) — no injectable path found.

**Left open**

- Gap 13 folder `fsync` (measure on APFS); gap 10 query values; APFS names until G3's escaped layout.
- The memory DocStore never honours `expireAt`, while `src/lib/store/README.md` says it does (repo text).
- The SQL stores, like memory, accept documents over Firestore's 1 MiB limit; the contract's "under ~500 KB" is
  a caller rule nobody enforces, so a Mac store could hold a document that a later move to Firestore refuses.
- `secDataRaw.test.ts` (repo test) signs a 60-second token at load; a slow disk (the Mac with `fullfsync`)
  can push its setup past that.
- The new conformance test was not run on the Firestore emulator (out of bounds here).
- Build groups overlap **across** documents (`fsObjects.ts`, `store/index.ts`, `cloudStatus.ts` with
  `backup.md`; `README.md`, `ARCHITECTURE.md`, `docs/cloud-contract.md` with `deploy.md`, `backup.md`,
  `stacks.md`); see `macmini.md` §12. Run those groups one after another.
- Homebrew facts (formulae, `brew services`) remain "from search": `formulae.brew.sh` is blocked here.
