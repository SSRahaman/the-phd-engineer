# Database scaling — replicas, pooling, partitioning, sharding

The database is where scale stops being free. Compute is stateless and clones
trivially; the DB holds the truth and every copy costs consistency. Climb this
ladder in order — each rung is cheaper and less irreversible than the next:
**indexes/N+1 → connection pooling → read replicas → partitioning → sharding.**
Do not shard to avoid adding an index.

## Contents
- Rung 1: indexes and killing N+1
- Rung 2: connection pooling (PgBouncer)
- Rung 3: read replicas & replication lag
- Rung 4: partitioning (one DB, many partitions)
- Rung 5: sharding (many DBs)
- Shard-key selection & resharding
- Managed sharding (Citus, Vitess, cloud)
- Pitfalls

## Rung 1 — indexes & N+1

- **Index the columns you filter/join/sort on**; verify with `EXPLAIN
  (ANALYZE, BUFFERS)` that you get an index scan, not a seq scan on a hot query.
  (Depth on Postgres planning → the `postgresql` skill.)
- **N+1** is the most common app-level scaling bug: fetch a list (1 query), then
  lazily load a relation per row (N queries). 200 orders → 201 round-trips.
  Fix by **eager loading** (a JOIN) or **batching** (`WHERE id IN (:ids)` /
  ORM `includes`/`selectinload` / a DataLoader). One batched query beats N
  network round-trips even when the DB isn't the bottleneck.

## Rung 2 — connection pooling (PgBouncer)

Postgres backends are **OS processes** (~5–10 MB each + work_mem per sort/hash);
a few hundred is a lot. A web fleet can open thousands of connections and the DB
falls over on **memory and context-switching**, not query load. Put **PgBouncer
in transaction mode** in front to multiplex many client connections onto a small
server pool.

```ini
[databases]
appdb = host=10.0.0.5 port=5432 dbname=appdb

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type   = scram-sha-256
auth_file   = /etc/pgbouncer/userlist.txt

pool_mode = transaction          ; return server conn at COMMIT — best reuse for web apps
max_client_conn      = 10000     ; how many app connections PgBouncer accepts
default_pool_size    = 25        ; server conns PER (db,user) — keep it small
min_pool_size        = 5
reserve_pool_size    = 5         ; burst headroom
reserve_pool_timeout = 3
server_idle_timeout  = 600
max_prepared_statements = 200    ; named prepared stmts in txn mode (PgBouncer ≥1.21)
```

Pooling-mode tradeoff:

| Mode | Server conn released | Reuse | Caveat |
|---|---|---|---|
| **session** (default) | at client disconnect | low | one server conn per idle client — barely pools |
| **transaction** | at `COMMIT`/`ROLLBACK` | **high** | no session state across txns: `SET`, advisory locks, `LISTEN/NOTIFY`, unnamed prepared stmts break unless handled (`max_prepared_statements` covers named ones ≥1.21) |
| **statement** | after each statement | highest | autocommit only; no multi-statement txns |

Keep PgBouncer patched — it terminates authentication and has had CVEs (e.g.
CVE-2025-12819, fixed 1.25.1). Size `default_pool_size` from
`(cores × 2) + effective_spindles`-ish per DB, not from client count — more
server connections is usually *slower*, not faster.

## Rung 3 — read replicas & replication lag

- Ship WAL to one+ **read replicas** and route read-only queries there; the
  primary takes writes. Great for read-heavy workloads.
- **Replicas are asynchronous → they lag** (ms to seconds under load). This
  breaks **read-your-writes**: a user updates their profile, the next read hits a
  replica, they see the old value.
- Mitigations:
  - **Route critical/post-write reads to the primary** for a short window
    (per-user "read from primary for N seconds after a write").
  - **Wait for the LSN**: capture `pg_current_wal_lsn()` at write, and only read
    from a replica whose `pg_last_wal_replay_lsn()` has caught up.
  - **Bounded staleness**: accept lag for non-critical reads (dashboards,
    listings); reserve strong reads for money/auth.
- **Failover**: promotion changes the write endpoint — use a proxy/virtual
  endpoint (RDS/Aurora reader+writer endpoints, or Patroni + HAProxy) so the app
  doesn't hardcode a primary. Split reads/writes at the pooler or a data-access
  layer, not scattered across the codebase.

## Rung 4 — partitioning (one database, many partitions)

Split one big table into partitions by a key — smaller per-partition indexes,
faster vacuum, and **drop old data by dropping a partition** (instant vs a giant
`DELETE`). Same DB, transparent to queries.

```sql
-- Postgres declarative range partitioning by month
CREATE TABLE events (
    id         bigint,
    occurred_at timestamptz NOT NULL,
    payload    jsonb
) PARTITION BY RANGE (occurred_at);

CREATE TABLE events_2026_07 PARTITION OF events
    FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
CREATE TABLE events_2026_08 PARTITION OF events
    FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
-- old data: DROP TABLE events_2026_01;  -- instant, no bloat
```

Include the partition key in `PRIMARY KEY`/`UNIQUE` and in query predicates so
the planner **prunes** to one partition. Automate partition creation (pg_partman)
so you never write into a missing future partition. Partitioning buys a lot of
runway before you must shard.

## Rung 5 — sharding (many independent databases)

Sharding splits data **horizontally across separate DB servers**, each holding a
subset. It's the Z-axis of the scale cube and the only way past a single
machine's write ceiling — but it's the **least reversible** decision here.

| Strategy | How | Pros | Cons / when it hurts |
|---|---|---|---|
| **Range** | key ranges → shards (`A–M`, `N–Z`; or by date) | scan-friendly; easy to reason about; add shards for new ranges | **hotspots** — sequential IDs/timestamps pile onto the newest shard |
| **Hash** | `hash(key) mod N` → shard | **even distribution**, no hotspots | **no range scans**; adding a shard rehashes almost everything unless you use consistent hashing |
| **Consistent hashing** | keys + shards on a ring, virtual nodes | adding/removing a shard moves only ~1/N of keys | more machinery; still no cross-shard range scans |
| **Directory / lookup** | a lookup service maps key → shard | **flexible** — rebalance by editing the map; heterogeneous shards | the directory is an extra hop and must be HA (cache it) |
| **Geo / entity** | by region or tenant | data locality, residency compliance | uneven tenant sizes → the "whale tenant" hotspot |

**The cost you sign up for when you shard:**
- **No cross-shard joins/transactions.** Queries spanning shards become
  scatter-gather + app-side merge; multi-shard writes need a **saga** (see the
  decomposition reference), not a DB transaction.
- **Globally unique IDs** must not be per-shard `SERIAL`. Use UUIDv7/ULID
  (time-ordered) or a Snowflake-style ID (timestamp + shard id + sequence).
- **Referential integrity** across shards is your job, not the DB's.

## Shard-key selection & resharding

The **shard key is the most important and most permanent choice.** Rules:

- Pick a key that **co-locates data queried together** — usually the tenant
  boundary (`tenant_id`/`customer_id`), so a request touches one shard.
- **High cardinality + even access** so no shard is hot. A boolean or
  `country` is a bad shard key (few values, skewed); `user_id` hashed is usually
  good.
- It must be **present on every query** you want to keep single-shard; queries
  without the shard key fan out to all shards.
- **Avoid monotonic keys** (auto-increment id, `created_at`) as the *range* key —
  all new writes land on one shard (the append hotspot).

**Resharding** (adding capacity) is the hard operational part: you must move keys
with **no downtime and no lost writes**. The proven approach is dual-write +
backfill + verify + cutover: (1) start writing to old **and** new placement, (2)
backfill historical rows, (3) verify counts/checksums, (4) flip reads, (5) stop
old writes. Consistent hashing minimizes how many keys move; a directory scheme
lets you move a tenant at a time. Plan more shards than you need now
(**over-shard into logical shards** and pack several onto each physical node), so
scaling out is "move logical shards," not "re-key everything."

## Managed sharding

Don't hand-roll a shard router if a proven system fits:

- **Citus** (Postgres extension) — distributes tables by a distribution column
  across worker nodes; you get parallel queries and (co-located) cross-shard
  transactions while keeping SQL. Great when the workload shards cleanly by
  tenant.
- **Vitess** (MySQL) — the sharding layer behind YouTube/Slack scale; VSchema,
  resharding workflows, connection pooling built in.
- **Cloud-native**: Aurora (read scaling + storage auto-grow, not write
  sharding), Spanner / CockroachDB / Yugabyte (horizontally scalable, synchronous
  consistency via consensus — you pay latency for not sharding by hand),
  DynamoDB/Cassandra (partition-key native, embrace the no-join model up front).

Reaching for one of these often beats DIY sharding — but the shard-key and
access-pattern discipline above still applies.

## Pitfalls

- **Sharding before pooling/indexing/partitioning** — you took the irreversible
  step to skip the cheap ones.
- **No connection pooler** — a spike opens thousands of backends and the DB dies
  on memory.
- **Reading your writes off a lagging replica** — stale UX; route critical reads
  to primary.
- **Monotonic shard/range key** — append hotspot; one shard does all the work.
- **Per-shard auto-increment IDs** — collisions the day you merge/rebalance. Use
  UUIDv7/ULID/Snowflake.
- **Queries missing the shard key** — silent fan-out to all shards; latency and
  load explode.
- **No resharding plan** — you can't add capacity without downtime. Over-shard
  logically from day one.
- **Transaction-mode pooler + session state** (`SET`, advisory locks,
  `LISTEN/NOTIFY`) — breaks subtly; know the mode's constraints.

### Sources
- PgBouncer — [config](https://www.pgbouncer.org/config.html), [features/pooling modes](https://www.pgbouncer.org/features.html)
- PostgreSQL — [Table partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html)
- Citus — [Distributed data / sharding](https://docs.citusdata.com/en/stable/sharding/data_modeling.html)
- Vitess — [Sharding](https://vitess.io/docs/concepts/sharding/)
- AWS — [Sharding / partitioning patterns](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/sharding.html)
