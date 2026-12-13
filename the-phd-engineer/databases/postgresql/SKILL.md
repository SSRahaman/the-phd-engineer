---
name: postgresql
description: >-
  Deep, production-grade PostgreSQL expertise — architecture (process model, MVCC,
  WAL, TOAST, shared memory, AIO/io_uring), data types (JSONB, SQL/JSON functions,
  numeric, ranges, exclusion constraints, pgvector embeddings), indexing & the
  cost-based query planner (B-Tree skip scan/Hash/GiST/GIN/HNSW, covering indexes,
  EXPLAIN/auto_explain, ANALYZE stats, Memoize/incremental sort), operational tuning
  (VACUUM/autovacuum/TidStore & bloat, connection pooling, memory & checkpoint
  sizing, wal_compression lz4/zstd), replication & high availability (physical
  streaming/hot standby, logical replication & failover slots, Patroni HA,
  incremental backup/pg_combinebackup, PITR/pg_basebackup/pg_rewind), security
  (pg_hba with includes, SCRAM-SHA-256, TLS/cert auth, Row-Level Security,
  pgcrypto, zero-downtime DDL), auditing (pgAudit, trigger ledgers, structured
  logging, pg_stat_statements/pg_stat_io observability), and scaling (declarative
  partitioning with data tiering, MERGE, Foreign Data Wrappers with async scans).
  Use this whenever a task involves PostgreSQL or "Postgres" — designing a schema,
  choosing types/indexes, tuning or diagnosing slow queries/bloat/locks, setting up
  replication/backups/HA, hardening access, auditing for compliance, or partitioning
  a large table — even if the user only says "Postgres" and never names the
  specific subtopic.
---

# PostgreSQL — architecture, performance, HA, and security

PostgreSQL is a **multi-process, MVCC** relational database. Get the handful of
core mechanics below right and almost every design/tuning/operations decision
follows from them. This SKILL.md is the map; the deep details live in
`references/` — read the one that matches the task rather than loading them all.

Version note: features here track **current PostgreSQL (18)**. PostgreSQL 18
is the 2026 production standard. When you advise on a version-sensitive
feature (e.g., AIO `io_uring`, `pgvector` HNSW indexes, or UUID v7), name the
version and confirm the target server's version first.

## When to use this skill

Reach for it when the work will **touch a PostgreSQL server or a schema that runs
on one**: modelling tables and picking column types; choosing or diagnosing
indexes; reading `EXPLAIN` output; a query is slow, a table is bloated, or
autovacuum is falling behind; sizing `shared_buffers`/`work_mem`/checkpoints;
standing up streaming or logical replication; designing backups/PITR/failover;
writing `pg_hba.conf`, enabling TLS, or building multitenant RLS; setting up
pgAudit or audit triggers; partitioning a multi-terabyte table; or federating with
Foreign Data Wrappers. Prefer it over generic SQL advice — PostgreSQL's MVCC/WAL
model makes several "obvious" choices wrong (e.g. `char(n)`, unpooled connections,
`UPDATE`-heavy hot rows).

If you're standing up MariaDB/MySQL instead, use the **`mariadb-best-practices`**
skill — the *operational* hygiene (least-privilege user, TLS, backups, config over
env) is shared, but the *engine* is different (MariaDB updates rows in place; there
is no VACUUM, no TOAST, no MVCC snapshot bloat).

## The mental models that drive everything

1. **One process per connection — so POOL connections.** The postmaster forks a
   backend per client. Great isolation (a backend crash can't take down the
   cluster), but each backend has real memory + fork cost. Hundreds of idle
   connections will crush a server. Put **PgBouncer** or **Supavisor** (transaction pooling) in
   front; size `max_connections` to what the hardware can actually run
   (often 100–400), not to your app's peak concurrency. This is mandatory at scale.
2. **MVCC never updates in place → dead tuples → VACUUM is not optional.** An
   `UPDATE` is a new row version + a dead old version; readers use snapshots, so
   readers never block writers and writers never block readers. The cost: dead
   tuples accumulate and must be reclaimed by **(auto)VACUUM**, and every table
   needs freezing before transaction-ID **wraparound**. Bloat, "why is my table
   20 GB for 2 GB of data", and long-running-transaction pain all trace back here.
3. **WAL is durability.** Data pages are only flushed *after* their WAL records
   are persisted; a crash replays WAL (REDO) to a consistent state. This is also
   the substrate for replication and PITR. Tune checkpoints and, where a few
   milliseconds of loss is acceptable, use **asynchronous commit** (never
   `fsync=off`).
4. **8 KB pages + TOAST.** A tuple can't cross an 8 KB page; big values are
   compressed and/or pushed **out of line** to a TOAST table transparently. It
   shapes how wide rows and large text/JSON/bytea perform.
5. **The planner is cost-based and only as smart as its statistics.** It picks
   plans from `ANALYZE`-gathered stats in `pg_statistic`. Stale or too-coarse
   stats (`default_statistics_target`) → catastrophic misestimates. Verify real
   plans with `EXPLAIN (ANALYZE, BUFFERS)`, not intuition.
6. **Pick the index to match the operator, not by habit.** B-Tree for equality/
   range/ordering (PG 18 adds skip scan for multi-column); GIN for containment/
   full-text/array/JSONB paths; GiST for ranges/geometry/nearest-neighbour +
   **exclusion constraints**; HNSW for vector embeddings; Hash only for bare
   equality. Use `INCLUDE` covering indexes to get index-only scans.
7. **Prefer `jsonb` over `json`, `text`/`numeric` over `char(n)`/`float` for
   money.** `jsonb` is indexable binary; `json` is just validated text.
   `char(n)` pads (waste); floats aren't exact. PG 17 adds standard SQL/JSON
   functions (`JSON_TABLE`, `JSON_VALUE`) for complex transformations.
8. **Observe everything with `pg_stat_*` views.** `pg_stat_statements` for
   query-level aggregate performance; `pg_stat_io` for I/O by backend type and
   context; `pg_stat_wal` for write amplification; `pg_stat_checkpointer` for
   checkpoint impact. Correlate via `compute_query_id = auto`.
9. **DDL is a production hazard — never run unguarded.** Always use
   `SET lock_timeout = '2s'` in migration sessions. Add constraints with
   `NOT VALID` first, then `VALIDATE CONSTRAINT` separately. Use
   `CREATE INDEX CONCURRENTLY`. Tools like `pgroll` automate the
   expand-contract pattern for zero-downtime schema changes.

## Defaults & rules that matter in production

- **Least-privilege, never the superuser for the app.** Use `pg_monitor` /
  `pg_read_all_data` for observability instead of granting superuser. Own one
  database with a role scoped to it.
- **`scram-sha-256` for passwords** (md5 is deprecated/broken); **TLS on**
  (`sslmode=verify-full` from clients); order `pg_hba.conf` most-specific first
  (first match wins).
- **Back up with `pg_basebackup` + WAL archiving (PITR)**, verify with
  `pg_verifybackup` against the `backup_manifest`. On PG 17+ use incremental
  backups (`--incremental` + `summarize_wal = on`) and `pg_combinebackup` to
  slash backup time and storage. A backup you've never restored is a hope,
  not a backup.
- **Compress WAL** with `wal_compression = lz4` (or `zstd`) — reduces WAL
  volume, replication bandwidth, and archive storage with minimal CPU cost.
- **utf8** databases; explicit, documented `lc_collate`. Beware collation changes
  across OS upgrades silently corrupting text indexes — reindex after.
- **Autovacuum stays ON.** If it can't keep up, make it *more* aggressive
  (per-table `autovacuum_vacuum_scale_factor = 0.01`, increase cost limits),
  don't disable it. PG 17's TidStore removed the 1GB vacuum memory ceiling.
- **Migrations:** most `ALTER TABLE ... ADD COLUMN` with a non-volatile default is
  fast (metadata-only since PG 11); adding indexes on a live table needs
  `CREATE INDEX CONCURRENTLY`; add constraints with `NOT VALID` then
  `VALIDATE CONSTRAINT`; always `SET lock_timeout = '2s'`.

## Workflow

1. **Model → types.** Choose the narrowest correct type (`references/data-types.md`):
   `bigint` keys, **UUID v7** (`uuidv7()`) for distributed IDs, `numeric` for
   money, `timestamptz` (not `timestamp`), `text` with `CHECK` over `char(n)`,
   `jsonb` for documents (+ `JSON_TABLE` for complex transforms), `vector`
   (`pgvector`) for AI embeddings, range types + exclusion constraints for
   scheduling.
2. **Index for the queries you actually run.** Match the operator class; add
   covering `INCLUDE`; consider partial indexes; use **HNSW** for vectors;
   leverage B-Tree skip scan for multi-column indexes (PG 18). See
   `references/indexing-and-query-planning.md`.
3. **Verify with the planner.** `EXPLAIN (ANALYZE, BUFFERS)`; if estimates are far
   off, raise `default_statistics_target` and re-`ANALYZE`; wire `auto_explain`
   to catch slow queries in prod. Look for `Memoize` and `Incremental Sort`
   nodes in modern plans.
4. **Observe.** `pg_stat_statements` + `pg_stat_io` + `pg_stat_wal` via
   Prometheus/Grafana. Use `compute_query_id = auto` to correlate queries
   across all views. See `references/auditing-and-logging.md`.
5. **Tune for the workload.** Memory (`shared_buffers` ~25–40% RAM, `work_mem`
   per-node), checkpoints (`max_wal_size`, `checkpoint_timeout`), autovacuum
   (per-table scale factor + cost limits), `wal_compression = lz4`,
   `synchronous_commit`, and AIO (`io_method = io_uring` on NVMe). See
   `references/wal-and-durability.md` + `references/architecture-and-mvcc.md`.
6. **Make it durable + available.** Streaming replica + hot standby + **Patroni**
   for automated failover; logical replication for selective/zero-downtime-upgrade
   needs; incremental PITR backups + `pg_rewind` for resync. See
   `references/replication-and-ha.md`.
7. **Lock it down + prove it.** `pg_hba` (with modular `include_dir`) + SCRAM +
   TLS + RLS + pgcrypto for PII; pgAudit / audit triggers / structured logs for
   compliance. See `references/security-and-access-control.md` +
   `references/auditing-and-logging.md`.
8. **Scale big tables.** Declarative partitioning (range/list/hash) + pruning +
   data tiering via tablespaces; `MERGE` for ETL; FDW with async scans for
   federation. See `references/partitioning-and-extensibility.md`.

## Reference map — read the one you need

| File | Covers |
|---|---|
| `references/architecture-and-mvcc.md` | Process/IPC model, shared memory + huge pages, AIO (`io_uring`), `pg_stat_io`, memory contexts/SPI, TOAST, MVCC & Serializable Snapshot Isolation, VACUUM/autovacuum/TidStore & bloat/wraparound, connection pooling (PgBouncer/Supavisor). |
| `references/data-types.md` | `json`/`jsonb` + SQL/JSON functions (`JSON_TABLE`), numeric & character types, UUID v7, `pgvector` embeddings, range/multirange types + exclusion constraints, choosing types in production. |
| `references/indexing-and-query-planning.md` | B-Tree (skip scan)/Hash/GiST/GIN (parallel builds)/HNSW/IVFFlat/BRIN, covering/partial indexes, `pg_statistic`/`ANALYZE`/extended stats, `EXPLAIN (ANALYZE, BUFFERS)`, Memoize/incremental sort, `auto_explain`, `pg_stat_io`, `work_mem`. |
| `references/wal-and-durability.md` | WAL, `wal_compression` (lz4/zstd), checkpoints, LSNs, `full_page_writes`, synchronous vs asynchronous commit, WAL summarizer/incremental backup, `pg_stat_wal`, `commit_delay`, COW filesystem tuning. |
| `references/replication-and-ha.md` | Physical streaming/hot standby, standby conflicts & `hot_standby_feedback`, Patroni HA, logical replication & failover slots, `pg_createsubscriber`, incremental PITR (`pg_combinebackup`), `pg_rewind`. |
| `references/security-and-access-control.md` | `pg_hba.conf` (includes)/`pg_ident.conf`, SCRAM-SHA-256 + channel binding, TLS & certificate auth, Row-Level Security & predefined roles, pgcrypto, `auth_delay`, zero-downtime DDL safety. |
| `references/auditing-and-logging.md` | Logging collector, csvlog/jsonlog, `log_line_prefix`, query ID correlation, pgAudit, PL/pgSQL audit-ledger triggers, `suppress_redundant_updates_trigger`, Prometheus/Grafana observability. |
| `references/partitioning-and-extensibility.md` | RANGE/LIST/HASH declarative partitioning, partition pruning, partition-wise join/aggregate, `MERGE`, data tiering with tablespaces, Foreign Data Wrappers & async query pushdown. |

Each reference ends with the official **postgresql.org/docs/current** URL index for
its topics — cite those when giving authoritative answers, and confirm the running
server version for anything version-sensitive.
