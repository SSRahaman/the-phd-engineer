# Replication, high availability & disaster recovery

Two replication mechanisms (physical & logical) plus continuous archiving give you
HA + DR. Pick per requirement; they compose.

## Physical streaming replication + hot standby

- Ships an **exact byte-for-byte WAL stream** from primary to one+ standbys
  (whole-cluster, same major version, binary-identical). Set up with
  `pg_basebackup -R` (writes `standby.signal` + `primary_conninfo`).
- **`hot_standby = on`** lets a standby serve **read-only** queries while it replays
  WAL — read scaling + a warm failover target.
- **The standby conflict:** the primary's VACUUM removes dead tuples a long-running
  read query on the standby might still need. Resolve with either:
  - **`max_standby_streaming_delay`** — how long the standby waits before
    **cancelling** the conflicting query to keep replay moving (`57014`/query
    conflict). Keeps the primary clean; can interrupt long standby reads.
  - **`hot_standby_feedback = on`** — the standby tells the primary its oldest
    snapshot so the primary's VACUUM **delays** cleaning those tuples. Standby
    queries succeed, at the cost of **extra bloat on the primary**. Pick per
    workload.
- **Failover:** promote a standby (`pg_ctl promote` / `SELECT pg_promote()`). For
  automated leader election + fencing, **Patroni (with etcd or Consul)** is the 
  industry standard in 2026. Do not hand-roll split-brain protection.
- **Zero-RPO option:** synchronous replication (`synchronous_standby_names` +
  `synchronous_commit = on|remote_apply`) waits for a standby before ack.

## Logical replication + failover slots

- Decodes WAL into **row-level DML** (INSERT/UPDATE/DELETE) and publishes it, so a
  subscriber can be a **subset of tables**, a **different major version**, or a
  different schema. Enables selective replication, **near-zero-downtime major
  upgrades**, and active-active (with conflict handling).
- Setup: `wal_level = logical`; `CREATE PUBLICATION` on the source,
  `CREATE SUBSCRIPTION` on the target.
- **Historic failover gap (now fixed):** logical slots lived only on the primary,
  so promoting a standby severed all subscribers. Modern PostgreSQL (17+) adds
  **`failover = true`** slots synchronised to the physical standby (+
  `synchronized_standby_slots`, and `sync_replication_slots`); after promotion the
  new primary keeps publishing without data loss. Validate readiness via
  `pg_replication_slots`.
- Caveats: logical replication doesn't copy DDL (schema changes must be applied
  separately), sequences, or (by default) `TRUNCATE` nuances — plan the schema
  lifecycle.
- **Parallel logical replication (PG 18):** Subscriptions use parallel streaming by
  default, improving throughput and reducing replication lag for large transactions.
- **`pg_createsubscriber` (PG 17+):** Converts a physical streaming standby directly
  into a logical replication subscriber. This dramatically simplifies near-zero-downtime
  major version upgrades: set up a physical standby on the new PG version, convert it
  to a logical subscriber, let it catch up, and promote.

## Continuous archiving & Point-In-Time Recovery (PITR)

- **`archive_command`** (or `archive_library`) ships completed WAL segments to
  durable, off-host, immutable storage. Combined with a base backup this lets you
  restore to **any point in time**.
- **`pg_basebackup`** streams a consistent atomic snapshot of the data directory
  via the replication protocol and emits a **`backup_manifest`** (JSON with
  **SHA-256** per file). **`pg_verifybackup`** validates the archive against the
  manifest without standing up an instance — *test your backups*.
- **Incremental backups (PG 17+):** `pg_basebackup --incremental` works with the WAL
  summarizer (`summarize_wal = on`) to capture only blocks changed since the last
  backup. Use **`pg_combinebackup`** to merge a full backup with incremental ones
  into a complete restorable image. This drastically reduces backup storage and time.
- **Restore:** lay down the base backup, provide a `restore_command` (or
  pre-staged WAL) + `recovery_target_time`/`_lsn`/`_name`, drop a `recovery.signal`,
  start, and it replays to the target. (Tools like **pgBackRest** / **WAL-G** wrap
  archiving, retention, compression, encryption, and parallel restore — prefer them
  over hand-rolled `archive_command` in production.)

## `pg_rewind` — resync a diverged old primary

After a failover the old primary's timeline diverges from the new one.
`pg_rewind` connects to the new primary, finds the **LSN where timelines split**,
and overwrites **only the blocks changed after divergence** — turning a "wipe +
full base backup" into a quick resync so the old node can rejoin as a standby.
(Needs `wal_log_hints = on` or data checksums on the old primary.)

## Connection pooling belongs here too

HA topologies multiply connection pressure (app + replicas + tools). Front every
node with **PgBouncer** (transaction pooling) and route reads to replicas / writes
to the primary via the pooler or app-side logic. See `architecture-and-mvcc.md`.

## Topic-wise official reference URLs

- Replication runtime config — https://www.postgresql.org/docs/current/runtime-config-replication.html
- Log-shipping / warm standby — https://www.postgresql.org/docs/current/warm-standby.html
- Hot standby — https://www.postgresql.org/docs/current/hot-standby.html
- Logical replication — https://www.postgresql.org/docs/current/logical-replication.html
- Logical replication failover — https://www.postgresql.org/docs/current/logical-replication-failover.html
- Continuous archiving & PITR — https://www.postgresql.org/docs/current/continuous-archiving.html
- `pg_basebackup` — https://www.postgresql.org/docs/current/app-pgbasebackup.html
- Backup manifest format — https://www.postgresql.org/docs/current/backup-manifest-format.html
- `pg_verifybackup` — https://www.postgresql.org/docs/current/app-pgverifybackup.html
- `pg_rewind` — https://www.postgresql.org/docs/current/app-pgrewind.html
