# Document model & the WiredTiger storage engine

## JSON, BSON & document structure

You interact in **JSON**; MongoDB serializes to **BSON** (Binary JSON) on disk/wire.
BSON matters because it:
- **Extends JSON's types** with DB-centric ones: 64-bit `NumberLong`, high-precision
  **`Decimal128`** (use for money), binary **`BinData`**, `ObjectId`, dates, etc.
- Is **traversal-optimized** — length prefixes let the engine **skip irrelevant
  fields** without parsing the whole document.

Every document has a unique, **immutable `_id`** primary key; if omitted, the driver
generates an **`ObjectId`** (a 12-byte value encoding a timestamp + machine/counter).
For app-generated UUIDs, store them as **`BinData`**, not strings, for storage
efficiency and index-traversal speed. **Dot notation** (`"a.b.c"`) queries/updates
nested fields and array elements — no ORM needed.

## WiredTiger — concurrency & MVCC

WiredTiger is the default storage engine.
- **Document-level locking:** uses **optimistic concurrency control** with intent
  locks at global/database/collection level, so multiple clients modify **different
  documents** in the same collection simultaneously. A write conflict on the **same
  document** is detected and the operation **transparently retried**.
- **MVCC:** each operation gets a **point-in-time snapshot** of in-memory data →
  queries never read uncommitted/partial writes, and reads don't block writes.

## Memory & compression

- **Internal cache size** defaults to `max(0.5 × (RAM − 1 GB), 256 MB)`. Data **in
  the internal cache is uncompressed** (fast to manipulate); data on the **filesystem
  cache/disk is compressed**.
- **Collections:** block compression, default **Snappy** (big I/O + disk savings for
  a little CPU); zstd/zlib available for higher ratios.
- **Indexes:** **prefix compression** in the cache (dedupes common indexed-field
  prefixes → less RAM).

## Durability — journal (WAL) + checkpoints

- **Checkpoints:** every **~60 s** (or on enough journal volume) WiredTiger writes a
  consistent on-disk snapshot — a hard recovery point.
- **Journal (WAL):** between checkpoints, all modifications (incl. index updates) go
  to the journal in buffers (≤128 kB), flushed to disk on `j:true` write concern or
  **~every 100 ms**.
- **Crash recovery:** on restart, restore the **last checkpoint** and **replay the
  journal** to reconstruct the exact pre-crash state.
- **Write concern** governs the durability/latency trade: `w:"majority"` (acked by a
  majority of the replica set) is the safe default for important writes; `j:true`
  waits for the journal flush.

## Topic-wise official reference URLs

- Documents — https://www.mongodb.com/docs/manual/core/document/
- Fundamentals — https://www.mongodb.com/resources/products/fundamentals/basics
- WiredTiger — https://www.mongodb.com/docs/manual/core/wiredtiger/
- Storage engines — https://www.mongodb.com/docs/manual/core/storage-engines/
- Journaling — https://www.mongodb.com/docs/manual/core/journaling/
