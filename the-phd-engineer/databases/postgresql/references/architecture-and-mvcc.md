# Architecture, MVCC, TOAST & operational hygiene

## Process & IPC model

- A supervisor process (**postmaster**/`postgres`) binds the listen socket and
  **forks one backend process per client connection**. Separate address spaces
  mean a segfault in one backend can't corrupt/crash the whole cluster — strong
  isolation, but a real **per-connection cost** (memory + fork).
- Backends coordinate through **shared memory** (the shared buffer cache, lock
  tables, WAL buffers) and **semaphores**. Historically System V shared memory +
  semaphores (allocated in sets of 16, sized from
  `max_connections + autovacuum_max_workers + max_wal_senders`); modern PostgreSQL
  maps a large **anonymous `mmap`** region for shared memory and keeps only a tiny
  (~48 byte) System V metadata segment.

### Shared Memory, Huge Pages, and Asynchronous I/O (AIO)

- `shared_buffers`: Usually **25–40% of RAM**. PostgreSQL caches data pages here
  before writing them to disk. The OS page cache holds the rest (double buffering
  is normal and expected).
- **Huge Pages:** Enable them (`huge_pages = on`) if `shared_buffers` > 8GB. They
  drastically reduce the page table memory footprint overhead in the page table
  lookup.
- **Asynchronous I/O (PG 18+):** Modern NVMe SSDs are bottlenecked by sequential I/O requests. Set `io_method = io_uring` (on Linux) to enable parallel AIO, drastically increasing read throughput.
- **`pg_stat_io` (PG 16+):** The new I/O statistics view that categorizes I/O by backend type (client, autovacuum, background writer, checkpointer) and by context (normal, vacuum, bulkread). Use it alongside `track_io_timing` to pinpoint I/O bottlenecks.

### Connection Pooling is Mandatory

PostgreSQL's process-per-connection model means 1,000 idle connections = 1,000
processes taking up RAM and context-switching overhead.

- Never let serverless functions (AWS Lambda) or highly concurrent app servers
  connect directly to PostgreSQL without a pooler.
- Use **PgBouncer** or **Supavisor** in **transaction pooling** mode.
- Set PostgreSQL's `max_connections` low (e.g. 100–400) matching CPU cores/I/O limits,
  and let the pooler handle the 10,000+ client connections.

## Memory contexts & SPI (extensions/PL C code)

- Inside a backend, allocations use **memory contexts** (hierarchical `palloc`),
  so an entire context can be freed at once — the leak-prevention mechanism for
  long/recursive queries and C functions.
- Using the **Server Programming Interface (SPI)** from C: `SPI_connect` creates a
  transient private context that `SPI_finish` obliterates. To return a
  pass-by-reference result to the caller, allocate it with **`SPI_palloc`** (upper
  executor context that was active at `SPI_connect`), or it dies with the SPI
  context.

## TOAST — the 8 KB page escape hatch

- A single tuple **cannot cross an 8 KB page**. Large values are handled by TOAST
  (The Oversized-Attribute Storage Technique), transparently to clients, by
  reading the varlena length word's high/low bits.
- Per-column **storage strategies** (`ALTER TABLE ... ALTER COLUMN ... SET STORAGE`):
  - **PLAIN** — no compression, no out-of-line; forced for fixed-length types
    (`integer`, `boolean`).
  - **EXTENDED** (default for varlena) — try compression first, then chunk the
    compressed payload (~2 KB chunks) into the auxiliary TOAST table.
  - **EXTERNAL** — out-of-line, **no compression**; speeds `substring`/regex on big
    text/bytea (fetch precise chunks without decompressing the whole value).
  - **MAIN** — compress to stay inline; spill only as a last resort.
- Out-of-line values leave an ~18-byte TOAST pointer in the heap page; a single
  field can reach **1 GB**. Keeping big values out of line keeps primary heap pages
  dense and cache-efficient.

## MVCC, snapshots & isolation

- **Multiversion Concurrency Control:** reads don't lock rows. An `UPDATE` is
  logically a DELETE + INSERT — a new row version tagged with the transaction's
  `xid`. Concurrent readers see the old version via their snapshot. **Readers never
  block writers; writers never block readers.**
- Isolation levels: **Read Committed** (default), **Repeatable Read** (snapshot),
  **Serializable** via **Serializable Snapshot Isolation (SSI)** — true
  serializability with no read locks; the engine tracks read/write dependencies and
  **aborts a transaction** (`40001` serialization failure) when a dangerous cycle is
  detected. Apps on `SERIALIZABLE` (or `REPEATABLE READ`) **must retry** on `40001`.

## VACUUM, autovacuum, bloat & wraparound (the MVCC tax — pay it)

MVCC's cost is dead tuples. **This is where most PostgreSQL production pain lives.**

- **VACUUM** reclaims dead tuples (space reused in-place; standard vacuum does not
  shrink files). **`VACUUM FULL`** rewrites the table to shrink it but takes an
  `ACCESS EXCLUSIVE` lock — avoid on live tables; prefer `pg_repack` for online
  reclamation.
- **Autovacuum is on by default — keep it on.** If it lags on a hot table, tune it
  *per-table* to run more often, e.g.
  `ALTER TABLE t SET (autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_cost_limit = 2000);` and raise `autovacuum_max_workers`.
  - **Per-table autovacuum tuning trick:** For high-churn tables, set `autovacuum_vacuum_scale_factor = 0.01` (down from default 0.2) and increase `autovacuum_vacuum_cost_limit` to `2000`+ with `autovacuum_vacuum_cost_delay = 2ms` to trigger vacuum sooner and let it work faster.
- **TidStore (PG 17+):** Vacuum now uses a radix-tree-based TidStore instead of a flat array for dead tuple IDs. This dramatically reduces memory consumption during vacuum — the old 1GB `maintenance_work_mem` ceiling is effectively removed. Large tables can now be vacuumed in a single pass without running out of memory.
- **`VACUUM (BUFFER_USAGE_LIMIT)` (PG 16+):** Limits how much of `shared_buffers` vacuum can use, preventing it from evicting hot data from the cache. Default is 256KB. Increase for large tables being vacuumed during off-peak hours.
- **Long-running transactions and idle-in-transaction sessions block cleanup** —
  they hold back the "xmin horizon" so dead tuples can't be removed cluster-wide,
  and bloat balloons. Cap them (`idle_in_transaction_session_timeout`,
  `statement_timeout`) and watch `pg_stat_activity`.
- **Transaction-ID wraparound:** every row must be *frozen* before the 32-bit xid
  counter wraps (~2 billion). Autovacuum does "anti-wraparound" freezing; if it
  can't keep up the cluster will refuse writes to protect data. Monitor
  `age(datfrozenxid)`. `HOT` updates (when no indexed column changes and the page
  has room) avoid new index entries and reduce bloat — a reason to keep hot rows
  narrow and their indexed columns stable.
- **Diagnose bloat** via `pg_stat_user_tables` (`n_dead_tup`, `last_autovacuum`),
  the `pgstattuple` extension, and monitoring dead-tuple ratios.

## Topic-wise official reference URLs

- Architecture / process model — https://www.postgresql.org/docs/current/tutorial-arch.html
- `postgres` server process — https://www.postgresql.org/docs/current/app-postgres.html
- Managing kernel resources (shared mem, semaphores, huge pages) — https://www.postgresql.org/docs/current/kernel-resources.html
- Preset options (`shared_memory_size_in_huge_pages`) — https://www.postgresql.org/docs/current/runtime-config-preset.html
- SPI memory management — https://www.postgresql.org/docs/current/spi-memory.html
- Storage / TOAST — https://www.postgresql.org/docs/current/storage-toast.html
- MVCC introduction — https://www.postgresql.org/docs/current/mvcc-intro.html
- Transaction isolation (SSI) — https://www.postgresql.org/docs/current/transaction-iso.html
- Routine vacuuming (bloat + wraparound) — https://www.postgresql.org/docs/current/routine-vacuuming.html
