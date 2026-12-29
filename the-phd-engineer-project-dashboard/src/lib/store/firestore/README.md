# `store/firestore` — the Firestore adapters

| File | What it is |
| --- | --- |
| `client.ts` | The ONE Firestore client of the process (`firestore()`), and the collection naming (`tableCollection`, `docCollection`, `collectionPrefix`). **A test cannot open the real database here:** inside a test run it needs the emulator, or `PHD_TEST_REAL_FIRESTORE=1`. |
| `rows.ts`, `dataStore.ts` | The domain `DataStore` on Firestore: one collection per table (`<prefix>_<table>`). They document themselves. |
| `kept.ts` | Lists the driver keeps in memory between requests, the cards of a board and the pages of a project. A second reading costs three rows. **How it stays exact, and the rules for changing it:** `phd documentation/dev documentation/Database reads.md`. Decision: ADR-020. |
| `docs.ts` | The `DocStore` (keyed JSON documents — the contract is in `../docs.ts`) on Firestore. **The rest of this page is about this file.** |

Credentials: Application Default Credentials, nothing in code or config. The service account
needs `roles/datastore.user` **on this app's database only**: the deploy script grants it through
an IAM condition, `resource.name == "projects/<project>/databases/<database>"`, so the app cannot
read or write any other database in the project. A `PERMISSION_DENIED` says exactly that — the
role, the database and the condition — because a project-wide grant is the wrong fix.

## Writing a row (`rows.ts`)

- **An ordinary save sends the fields it names** and no others, so two people who change different fields never
  undo each other. Where a value may lie in parts, the row is read once before the write. The save also takes the part
  count of its fields away: a longer text stored in between lies in parts, and would be read instead of the newer one.
- **A large value makes the whole row be packed again:** a project's index, a save of more than 100 KB, a column
  that lies in parts. Such a row is stored only if nobody has changed it since it was read. When somebody has, it
  is read and packed again, up to ten times, and then the caller gets an error that says it was not saved. Without
  the condition, a text saved while a computer sent its index came back in its old form, without an error (#card1411).
- **`expectedUpdatedAt` is the caller's own condition.** The answer is `StaleDoc` as soon as the row has another time.
- Of the client's calls only `update` and `delete` take a condition. An `update` keeps the fields it does not
  name, so a value that moved from the row to its parts, or back, is taken away with `FieldValue.delete()`.
- **What fits one commit is stored whole or not at all** (400 writes, 8 MB). The largest index the agent sends, 7 MB, fits.
- **A deleted project is looked at once more.** An index that was stored after the deletion had read the row may have
  more parts than the deletion knows. They stayed for good, and emptying the Bin did not remove them (#card1566). The
  look costs one read. It leaves alone the parts that the deletion names, because a restore brings those back.
- **A reader gets a large value whole.** The row and its parts are two reads. When a part is missing, or the last one is
  full, the row was stored or deleted in between, and both are read again, three times at most. Otherwise it costs nothing.

## Where a document lives

```
users                  →  <prefix>_x_users/<id>
claudeTurns/<session>  →  <prefix>_x_claudeTurns/<session>/rows/<id>
```

`<prefix>` is `PHD_FIRESTORE_PREFIX` (default `phd`). The parent document of a partition is never
written; only its `rows` subcollection is.

## The document encoding

What is stored is **not** the caller's object verbatim.

- A top-level **scalar** — string of at most 1000 characters, finite number, boolean, `null` — is a
  native Firestore field of the same name. These are the only fields a query may touch.
- **Everything else** at the top level — objects, arrays, longer strings, and fields whose *name*
  Firestore cannot hold (`__x__`, `a.b`) — is packed into ONE JSON string in the reserved field `_j`.
- `expireAt` is a native **timestamp** (see TTL below).

```
docs.set("claudeSessions", "s1", {            Firestore document  phd_x_claudeSessions/s1
  userId: "u1",                                 userId    "u1"                       (string)
  turns: 42,                                    turns     42                         (number)
  endedAt: null,                                endedAt   null
  expireAt: "2027-01-01T00:00:00.000Z",         expireAt  2027-01-01T00:00:00Z       (timestamp)
  tags: ["a", "b"],                             _j        "{\"tags\":[\"a\",\"b\"],\"meta\":{\"cwd\":\"/x\",\"grid\":[[1,2],[3]]}}"
  meta: { cwd: "/x", grid: [[1, 2], [3]] },
})
```

> **WHY pack.** Firestore indexes every native field automatically, *including every key of a
> nested map and every array element*: each entry is paid for on write and a document may have at
> most 40,000 of them. Firestore also rejects an array inside an array, which JSON allows. And the
> contract only lets queries see top-level scalars — so nothing else needs to be visible. `_j`
> costs one (truncated) index entry per direction, whatever is inside.

> **RESTRICTION.** `_j` is reserved: a document with a top-level field of that name is refused.
> `patch` is a transaction (read, decode, merge, encode, replace) so a field that moves between
> native and `_j` never leaves a stale copy behind.

## Indexes

**No composite index is needed for**

- any number of equality filters, with no `orderBy`;
- one inequality (with or without `orderBy` on that same field), with no equality filter;
- `orderBy` alone; no filter at all (document-id order);
- `afterId` (document-id order, `orderBy(documentId()).startAfter(id)`), alone or after equality
  filters — the cursor for walking a whole collection. It cannot be combined with `orderBy` or an
  inequality; a query that tries is refused.

Those run on the single-field indexes Firestore builds by itself.

**A composite index is needed for** equality filter(s) **plus** an `orderBy` or an inequality on
another field — e.g. `where userId == … orderBy at desc`. Create those at deploy time
(`gcloud firestore indexes composite create …`). Every partition of a collection stores its rows in a subcollection
called `rows`, so an index for a partitioned collection is declared on collection id `rows` and
serves all partitioned collections alike.

**When an index is missing or still building**, Firestore answers `FAILED_PRECONDITION` (gRPC 9).
The adapter then runs only the equality filters on the server and applies the rest in memory with
the shared `applyDocQuery` — same rows, same order, just slower. Nothing else falls back: a
permission error or an outage is thrown.

**How a missing index surfaces.** Once per distinct index: a `console.warn`, and an entry in
`missingFirestoreIndexes()` — collection, collection id, ordered field list, and Firestore's own
"create this index" console link when the error carried one. The list is per process and capped
at 200 entries. No check clears it: Settings → Cloud counts what was asked for in vain since its own
check began (`missingFirestoreIndexes(since)`).

## TTL

`expireAt` is the one reserved field of the contract: an ISO-8601 string to callers, a Firestore
timestamp in storage, so a TTL policy can delete the document on its own:

```
gcloud firestore fields ttls update expireAt --collection-group=<prefix>_x_<name> --enable-ttl
```

(`--collection-group=rows` covers every partitioned collection.) TTL is a backstop — Firestore may
take a day. Anything that must expire on time also carries a plain `expiresAt` string, is checked
on read and swept with `deleteWhere`. `expireAt` reads back as `Date.toISOString()`; `null` means
"no expiry". It is not an indexed string, so a query on it is answered in memory.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| Encoded document | 900,000 bytes, refused with collection and id in the error | Firestore's hard limit is 1 MiB; the contract asks callers to stay under ~500 KB |
| Queryable string | 1000 characters | longer strings are payload and live in `_j` |
| `deleteWhere` batch | 400 documents per commit, looped until none are left | one commit is bounded |
| `patch` / `increment` | a transaction, retried up to 25 times; queued per document inside one process | concurrent writers of one document turn each other away |
| `watch` | re-subscribes from the highest value delivered, backoff capped at 30 s | the watched field must only ever grow |
| `collections()` | one small query per document of every flat collection | for tests and a migration. The backup asks `names()`, one request |

## Tests

The adapter is tested against the Firestore **emulator** — the same conformance suite the
reference adapter passes (`test/docstoreConformance.ts`), run twice (served by Firestore, and
forced through the in-memory fallback), plus a seeded randomized comparison of all three.

```
gcloud emulators firestore start --host-port=127.0.0.1:8085        # or: firebase emulators:start --only firestore

FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 \
  node --disable-warning=ExperimentalWarning \
       --import ./test/resolve-ts.mjs --test test/docstore.firestore.test.ts
```

Every test uses its own random collection prefix and deletes what it wrote. Without
`FIRESTORE_EMULATOR_HOST` the file is skipped, so `npm test` needs no emulator. A failing
randomized run prints its seed; repeat it with `PHD_TEST_SEED=<seed>`.

The row driver (`rows.ts`, `kept.ts`) is tested twice: on the emulator (`test/store.firestore.test.ts`), and in
every `npm test` over `test/firestoreStandIn.ts`, a stand-in for the client that needs no Java, counts reads and
writes as Firestore bills them and can hold a query or a commit back. The emulator remains the proof that the driver and
Firestore agree.

The emulator does not enforce composite indexes — which is why the fallback is forced through the
adapter's test-only `failNativeQuery` option rather than provoked.
