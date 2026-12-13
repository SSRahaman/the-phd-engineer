# Declarative partitioning & Foreign Data Wrappers

Scaling into the multi-terabyte regime means splitting monoliths into managed
sub-tables and federating external data.

## Declarative partitioning

A logical parent table is physically split into partitions by an explicit rule.
Rows route automatically on insert; queries read only the relevant partitions.

- **RANGE** — the workhorse for **time-series/telemetry**. One partition per
  day/week/month; upper bounds are **exclusive** (no overlap). Drop old data by
  **detaching/dropping a partition** (instant metadata op) instead of a giant,
  bloat-generating `DELETE`.
  ```sql
  CREATE TABLE events (id bigint, at timestamptz, ...) PARTITION BY RANGE (at);
  CREATE TABLE events_2026_07 PARTITION OF events
    FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
  ```
- **LIST** — route by discrete category (region/tenant) — e.g. data-sovereignty by
  country.
- **HASH** — spread hot, uniformly-distributed keys (session ids) across N
  partitions by modulo to relieve write contention on one index page.

**Partition pruning** (`enable_partition_pruning = on`, default) is the payoff: the
planner drops partitions that can't match the `WHERE`/join clause — at plan time and
even at **execution time** (for parameterised/runtime values), slashing blocks
scanned. `EXPLAIN` shows only the surviving partitions.

- **Partition-wise joins & aggregates:** The planner can push joins and aggregates down into individual partitions when `enable_partitionwise_join` and `enable_partitionwise_aggregate` are ON (off by default due to planning overhead). Enable these for analytical workloads where partitioned tables are joined on their partition keys.
- **`MERGE` statement (PG 15+):** The SQL-standard `MERGE` command (upsert on steroids) works natively with partitioned tables. PostgreSQL 18 enhanced it with parallel execution support, making it ideal for ETL and data synchronization against partitioned targets.

**Operational notes:**
- Indexes/constraints declared on the parent propagate to partitions; a
  `UNIQUE`/PK **must include the partition key**.
- **Sub-partition** (e.g. RANGE by month, then HASH by tenant) for two-axis scale.
- **pg_partman for automation:** Automate the partition lifecycle with the `pg_partman` extension. It handles creation of future partitions, retention/dropping of old ones, and index management. This is essential for time-series workloads, as manual partition creation is error-prone. A missing "future" partition rejects inserts.
- **Data tiering with tablespaces:** Use tablespaces to tier storage. Pin hot partitions (like the current month) to fast NVMe SSDs and move cold historical partitions to cheaper HDD storage: `ALTER TABLE events_2025_01 SET TABLESPACE cold_storage;`
- Use `ATTACH PARTITION` / `DETACH PARTITION CONCURRENTLY` to add/retire partitions
  without long locks; `CREATE INDEX` per partition or `ON ONLY parent` then attach.
- Partitioning is the modern replacement for old **table inheritance** + manual
  constraint-exclusion triggers — use declarative partitioning for new designs.

## Foreign Data Wrappers (SQL/MED)

FDWs query external systems **as if they were local tables**.

- `CREATE EXTENSION postgres_fdw;` then `CREATE SERVER`, `CREATE USER MAPPING`,
  `CREATE FOREIGN TABLE` (or `IMPORT FOREIGN SCHEMA`) to reach a remote PostgreSQL
  node. Other wrappers reach MySQL, SQLite, MongoDB, columnar stores, or CSV/files
  (`file_fdw`).
- **Query pushdown** is what makes it viable: the planner ships `WHERE` filters,
  joins, and aggregates to the remote node so only the finished result set crosses
  the network — not the whole table. Verify with `EXPLAIN (VERBOSE)` that filters/
  aggregates are pushed (look at "Remote SQL"). Keep remote **statistics** current
  and set realistic `fetch_size`.
- **Async foreign table scans (PG 14+):** PostgreSQL 14+ can execute `postgres_fdw` scans asynchronously in parallel Append plans. Enable with `async_capable = true` on the foreign server. Multiple remote tables are scanned concurrently instead of sequentially.
- Use cases: federated reads across shards/services, gradual migrations, and
  read-through to legacy systems. It is **not** a substitute for real replication or
  a distributed database (no cross-node transactions by default).

## When to reach past core PostgreSQL

For true horizontal scale-out/sharding beyond partitioning + FDW, consider
**Citus** (distributed tables) or a purpose-built distributed Postgres — but only
when a single well-partitioned, well-indexed, replicated primary genuinely can't
keep up. Most "we need to shard" problems are actually a missing index, a runaway
autovacuum, or unpooled connections (see the other references first).

## Topic-wise official reference URLs

- Table partitioning — https://www.postgresql.org/docs/current/ddl-partitioning.html
- `CREATE TABLE ... PARTITION` — https://www.postgresql.org/docs/current/sql-createtable.html
- Table inheritance (legacy) — https://www.postgresql.org/docs/current/ddl-inherit.html
- `CREATE FOREIGN TABLE` — https://www.postgresql.org/docs/current/sql-createforeigntable.html
- `postgres_fdw` — https://www.postgresql.org/docs/current/postgres-fdw.html
- Foreign data (SQL/MED) — https://www.postgresql.org/docs/current/ddl-foreign-data.html
