# `src/lib/store/` — the storage seam

Everything the app keeps goes through three small contracts. Callers depend on the contract,
never on Firestore or Cloud Storage directly.

For [the request of the prompt](../../../docs/drafts.md), `DocStore.patch` can require an expected revision. Each backend checks it in the same atomic operation as the write. Omitting the revision retains ordinary patch behaviour.

**Two changes of one document at once.** Written back as a whole, the later one takes the earlier one away: a computer that reported itself while a folder was linked lost the link (#card1566). So a document is written in one of three ways:

- `patch` for fields that do not depend on what is stored, such as `lastSeenAt`.
- `changeDoc` in `docs.ts` for a change that is worked out from what is stored: a computer's folders, the sign-in settings, the file settings. It reads, writes with the revision it saw, and begins again when that was not the last one.
- `set` only for a whole document that one writer owns: what one computer reports, a new token, a cache.

`test/twoChanges.test.ts` puts a second change between the read and the write of the first, on the memory store and on Firestore's rules.

| Contract | Holds | Implementations |
|----------|-------|-----------------|
| `DataStore` (`types.ts`) | the domain: projects, boards, cards, notes, log, SOP, bin… | `rowStore.ts` — one implementation, over a `RowDriver` |
| `RowDriver` (`rows.ts`) | tables of rows: get, find, count, write (a batch), counters, and a whole-table walk by key (`readAfter`) | `firestore/rows.ts` · `memoryRows.ts` · `sqlite/rows.ts` · `postgres/rows.ts` |
| `DocStore` (`docs.ts`) | keyed JSON documents for everything cross-device: users, tokens, devices, Claude sessions, live feed. `count` says how many hold some values, without reading them | `firestore/docs.ts` · `docsMemory.ts` · `sqlite/docs.ts` · `postgres/docs.ts` |
| `ObjectStore` (`types.ts`) | file bytes by key — whole (`get`), only the first bytes (`getHead`), by folder (`list`; `listAfter` walks a whole folder page by page), or never held whole: `stat`, `getRange`, `openRead`, `putStream`, `copy`, `compose`, signed upload / download URLs (`signedPutUrl`, `signedGetUrl`; null where the backend cannot sign), `publicAccess` (what someone with no key can do to the bucket, asked with three unsigned requests; it throws when nothing was found open and one of them got no real answer; only S3 answers, the other two return null because a setting or the machine itself decides), and the two the sweep of unused files rests on: `touch` (the object looks just changed, bytes untouched) and `deleteIfOlder` (look and delete in one step, so a `touch` or `put` that lands meanwhile always wins; only for keys in the swept folders, `SWEPT_PREFIXES` in `objectKey.ts`) | `gcsObjects.ts` · `s3Objects.ts` · `fsObjects.ts` |

| File | Role |
|------|------|
| `index.ts` | the factory — the ONE place that knows which backend is live (`getStore`, `getDocStore`, `getObjectStore`) |
| `rowStore.ts` · `rowMap.ts` | the domain logic and the row ↔ entity mapping, written once for every driver |
| `rows.ts` | the row contract, the table list (`TABLES`) and each table's key |
| `collections.ts` | every DocStore collection name, and which ones expire (`TTL_COLLECTIONS`) |
| `bucketLayout.ts` | every key prefix used in the bucket (the "folders"), which of them are there (`foldersThere`), and the key of a documentation picture |
| `objectKey.ts` | the path guard every object key passes through; the only two prefixes a signed URL may be made for (`assertSignable`); byte-range and expiry checks |
| `byteCounter.ts` | a pass-through stream that counts bytes — shared by both adapters' `putStream` |
| `sigv4.ts` | request signing for the S3 protocol (AWS Signature Version 4): header signing and signed URLs, pure functions on `node:crypto`, no package. Checked in `test/sigv4.test.ts` against the five signatures Amazon publishes |
| `s3Objects.ts` | the adapter for the S3 protocol: Amazon S3, and any service that speaks it at an address of its own (Utho object storage, MinIO), chosen with `PHD_S3_BUCKET` (+ `PHD_S3_REGION`, `PHD_S3_ENDPOINT`, `PHD_S3_PREFIX`, `PHD_S3_ADDRESSING`). `fetch` + `sigv4.ts`, no package. The access key is read from `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN` at each request and kept nowhere. **`deleteIfOlder` here is a small protocol, not one call** (S3 has whole-second times and no delete-if-unchanged): the sweep writes a marker under `.sweeps/<key>/` between two looks, and every write under a swept folder looks for a fresh marker afterwards and checks its object is still there. `.sweeps/` is the adapter's own folder: never listed, never to be used for app keys. Checked by the shared suite in `test/objects.test.ts` and by `test/s3Objects.test.ts`, both against `test/fakeS3.ts`, a stand-in server that verifies every signature. **Never run against a real bucket by the build** |
| `rawRows.ts` | replaying rows captured under an older shape (a bin snapshot, an import) |
| `liveWrap.ts` | wraps a DataStore so every successful change publishes one live event |
| `firestore/` | the Firestore adapters and the index declarations — [README](firestore/README.md) |
| `sqlite/` · `sqlShared.ts` | the database for a dashboard on a machine of your own (a Mac mini): SQLite through `node:sqlite`, no package. Selected with `PHD_DB_BACKEND=sqlite`; rows and documents share one file and one handle — [README](sqlite/README.md) |
| `postgres/` | the same, on a PostgreSQL server, through `pg` (approved by the owner on 19 Dec 2026). Selected with `PHD_DB_BACKEND=postgres` + `PHD_DATABASE_URL` (a secret, read only where the pool opens) + `PHD_PG_SCHEMA` (default `phd`); rows and documents share one schema and one pool; the schema is created and migrated on start — [README](postgres/README.md) |

## Which backend

Chosen by the environment (`lib/config.ts`), nothing else:

| | Database | Files |
|---|---|---|
| Hosted (Cloud Run) | Firestore | Cloud Storage bucket |
| Local, real project | Firestore (your credentials via `gcloud auth application-default login`) | bucket, or a folder |
| Local, emulator | `FIRESTORE_EMULATOR_HOST` set | a folder under `data/` |
| A machine of your own (a Mac mini, a server with a real disk) | `PHD_DB_BACKEND=sqlite` — one file under `PHD_DATA_DIR` | a folder, or a bucket |
| A machine of your own that wants a database server (several processes, another machine, SQL tools) | `PHD_DB_BACKEND=postgres` + `PHD_DATABASE_URL` — the schema `PHD_PG_SCHEMA` (default `phd`) | a folder, or a bucket |
| Quick look / tests | `PHD_DB_BACKEND=memory` — nothing is saved | a folder |

On Google Cloud there is no SQL by default. The SQLite backend is for a dashboard that keeps its data on
its own machine (ADR-018; `sqlite/README.md` has the rules). When hosted it is refused unless
`PHD_DISK_DURABLE=1` and `PHD_DATA_DIR` are set, so a Cloud Run instance can never be started
on a file that lives in its memory. The whole suite also runs on it: `npm run test:sqlite`.
PostgreSQL is the server option beside it (ADR-018, amended; `postgres/README.md`): the server
keeps the data, so it needs neither of those two settings, and the Mac mini kit installs it with
`--db postgres`. The whole suite runs on it against a throwaway database:
`PHD_TEST_DATABASE_URL=… npm run test:postgres`.
A workspace from the dashboard's OLD local version (a different layout) is imported once: `npm run import-sqlite`
(`scripts/import-sqlite.mjs`, which copies whole tables through `rawWrite` and then runs
`RowStore.afterImport()`).

## Invariants (don't break)

- **RESTRICTION: no collection name as a string literal** outside `collections.ts` (DocStore) and
  `rows.ts` (tables). Indexes, TTL rules and the import all read those lists; a name used
  elsewhere is invisible to them.
- **RULE: a row under a key that cannot be is not found, and never written.** An address can name anything, such as `a/b` or
  `__x__`. Every driver answers a read with nothing, so the route says 404. The document store refuses such a key on every
  database: a route that makes one from its address asks `isSafeDocKey` first (`test/strangeIds.test.ts` goes through all of them).
  The pages of a project and of a skill showed "Something went wrong" there. What they read answers with nothing now (#card1720).
- **RESTRICTION: no object key built by hand.** Prefixes come from `bucketLayout.ts`; every key
  goes through `safeKey` (`objectKey.ts`).
- **RULE: a query that needs a composite index is declared in `firestore/indexes.ts`** in the same
  change, and `npm run indexes` regenerates `deploy/firestore.indexes.json` (a test fails if the
  two differ). Both adapters fall back to filtering in memory when an index is missing and record
  it, so Settings → Cloud can say which one.
- **RULE: the drivers are held to one behaviour.** `test/storeSuite.ts` and
  `test/docstoreConformance.ts` run the same assertions against memory, SQLite, PostgreSQL (when
  `PHD_TEST_DATABASE_URL` is set) and the Firestore emulator. A new driver passes those before
  anything else.
- **RULE: a method that changes one row by its id answers null when the row is gone**, also when it was deleted
  between the read and the write (the driver then throws `MissingRow`, or `StaleDoc` for a guarded write). `patch()` in
  `rowStore.ts` does that. A write with more in it goes through `unlessGone()`. The route answers 404 (#card1435).
- **RULE: whatever puts a card into a lane writes the lane along** (`laneStays`), so that nothing is stored when the
  lane is deleted in that moment. `restoreTrash` does the same with the lane of a card, the board of a lane and the
  project of a page. See “Where a moved card lands” in `docs/board.md` (#card1567).
- **RULE: `by` says whether a person or Claude did it, and `person_id` beside it which person** (`DoneBy`, `personColumn` and
  `withPerson` in `rowMap.ts`). The word decides what counts as a person's own word, so nothing else is written there. The
  account is a hidden property of the entry: it is made of the e-mail address and may not go out. More:
  `phd documentation/dev documentation/Who did it.md` (#card1676).
- **RULE: a list that is read often asks with `keep`** (`FindOpts.keep`), and always with the same columns:
  `CARD_INFO` through `cardsIn`, the same with the text through `getBoard(id, { keep: true })`, `DOC_INFO` through
  `listDocInfo` and `listDocHashes`. The Firestore driver then keeps it and reads only what changed
  (`firestore/kept.ts`, ADR-020). The other drivers ignore the wish. A row must never be written past the
  driver: a script that does leaves no `_at`, and its change is seen up to 12 hours late.
- **RULE: every save of a page writes the fingerprint of its text** (`textHash` in `rowStore.ts`) with the
  `updated_at` it belongs to. A sync check compares these and loads no text (`listDocHashes`). They count only while
  that time is still the page's own. More: `phd documentation/dev documentation/Documentation sync.md`.
- **RULE: `listForSearch(kind, limit)` is the one whole-table read for the workspace search**
  (`SEARCH_READS` in `rowStore.ts`). Each entry orders by ONE plain column and filters nothing,
  so it needs no composite index; it omits the heavy columns; it reads `limit + 1` rows to say
  whether the table was longer (`capped`); it never reads more than 5,000. Its name starts with
  `list`, so the live wrapper treats it as a read. A new searchable table is one new entry
  there, not a new method.
- **Removing a feature never strands the bin or an import.** Take its table out of `TABLES` and
  list it in `rawRows.ts` `RETIRED_TABLES` in the same change; a snapshot that still mentions it is
  replayed without it.
- **One-time data fixes are flagged, not repeated** (`RowStore.init`): each runs once per
  database behind a counter. An import calls `afterImport()` to run them again over the new rows;
  each skips what it already did.
- A document that expires carries `expireAt`; Firestore's TTL removes it. The memory store honours
  the same field so tests see the same behaviour. A document that must expire ON TIME carries a
  plain `expiresAt` string, is checked on read and swept with `deleteWhere`. `claudeClaims` (a
  Claude Code session id held for the person who asked or forgot it, 30 days) uses ONLY that —
  it is not in `TTL_COLLECTIONS` — and the daily housekeeping sweeps it.
- **RULE: a walk over a whole table or collection pages by KEY, never by offset or by a field a
  caller writes.** `RowDriver.readAfter(table, afterKey, limit)` and `DocQuery.afterId` (document-id
  order; not combinable with `orderBy` or an inequality) start each page after the last key of the
  one before. An offset is billed for every row it skips (~N²/(2·page) reads for N rows) and slides
  past a row when one before it is deleted mid-walk; a page of ties on a caller-written field never
  moves. `test/secData2Store.test.ts` holds both backends to it. `readAfter` takes `omit`, as `find` does:
  Firestore keeps a project's file index in parts of its own and bills each part that is read. For files it is
  `ObjectStore.listAfter(prefix, afterKey, limit)`; `test/objects.test.ts` holds all three stores to it.
- **RESTRICTION: read a text file you only search with `getHead(key, maxBytes)`**, not `get` —
  `get` downloads the whole object into memory. Do not choose between them by a size recorded
  elsewhere: a Drive row from before 27 Dec 2026 can hold the size of another version.
- **RULE: never `put` over the key of a file that is there.** A new version gets a key of its own (`storeFile.ts`), and the
  version before it goes to the Bin in the same write (ADR-023). Read a Drive file through `readDriveFile`.
- **RULE: a list that is kept as one object is changed with `change`, never with `get` and `put`** (#card1655). Claude saves
  several product notes at the same moment, and each save took the ones before it off the list. `change` lets the changes of
  a key wait for each other in this process (`inTurn.ts`), and a bucket stores only over the version that was read: Cloud
  Storage by its generation, S3 by its ETag. A service that answers 501 to that gets a plain write, which is enough with one
  server. A refused change is made again for up to 20 seconds, because Cloud Storage takes about one write of the same object
  a second. The page that sent it waits for 30. When Cloud Storage does not answer at all, a try ends after 10 seconds, so that
  the next change has its turn. When the answer to a write is lost, the change is made again on its own result.
  `src/lib/jsonObject.ts` is the way in for JSON.

See `ARCHITECTURE.md` (ADR-001, ADR-007, ADR-014, ADR-023).
