# Write-Ahead Log, checkpoints & commit durability

The **WAL** is PostgreSQL's ACID-durability substrate — and the source stream for
replication and PITR. Understand it before touching durability/throughput knobs.

## The WAL contract

- **Rule:** a modified data page may be flushed to disk **only after** the WAL
  record describing that change is durably persisted. On crash, the recovery daemon
  **replays WAL forward (REDO)** to a consistent state.
- **LSN (Log Sequence Number):** a monotonic 64-bit byte offset into the WAL
  stream; every record carries a **CRC-32C** checksum to catch bit-rot during
  recovery.
- **`full_page_writes` (keep ON):** the first change to a page after a checkpoint
  writes the **entire 8 KB page image** into WAL, so recovery has a torn-page-proof
  baseline. It inflates WAL volume (especially right after a checkpoint) — a reason
  not to checkpoint too frequently.
- **WAL summarizer (PG 17+):** A background process that tracks which blocks changed between WAL positions, enabling true incremental backups via `pg_combinebackup`. Set `summarize_wal = on` to enable. This eliminates the need for full base backups every time — only changed blocks are backed up.
- **`pg_stat_wal` (PG 14+):** A system view showing WAL generation statistics (`wal_records`, `wal_fpi`, `wal_bytes`, `wal_buffers_full`, `wal_write`, `wal_sync`, `wal_write_time`, `wal_sync_time`). Essential for monitoring WAL volume and identifying write amplification.
- **COW Filesystems:** On COW filesystems (ZFS, Btrfs), set `wal_recycle = off` and `wal_init_zero = off` — recycling WAL files on COW filesystems doubles the write amplification since the filesystem creates a new copy anyway.

## Checkpoints

A checkpoint flushes all dirty `shared_buffers` to disk and records the LSN in
`pg_control`, bounding crash-recovery time and letting old WAL be recycled.

- Triggered by **`checkpoint_timeout`** (time) or **`max_wal_size`** (volume).
- **Tuning:** frequent checkpoints = more full-page writes and I/O spikes; rare
  checkpoints = longer recovery + more WAL to keep. Common production start:
  ```
  max_wal_size = 4GB..16GB          # bigger → fewer checkpoints
  checkpoint_timeout = '15min'
  checkpoint_completion_target = 0.9  # spread the flush to smooth I/O (default 0.9 in PG 17+, no need to set explicitly)
  min_wal_size = 1GB..2GB
  ```
- Watch `pg_stat_checkpointer` (or `pg_stat_bgwriter` on older versions) for
  `checkpoints_req` (requested = you hit `max_wal_size` too often → raise it).

## Synchronous vs asynchronous commit

- **Default (`synchronous_commit = on`):** a `COMMIT` waits for `XLogFlush` to
  `fsync`/`fdatasync` WAL to durable storage before acknowledging. Zero data loss
  on crash.
- **`synchronous_commit = off` (asynchronous commit):** acknowledge immediately;
  the WAL writer flushes shortly after. **Huge** throughput gains for
  loss-tolerant, high-ingest workloads (telemetry, clickstream). **Crucially it is
  NOT `fsync=off`** — the WAL is still correctly ordered and checksummed, so the
  database stays internally consistent; an OS crash may lose only the **last few
  transactions**, never corrupt the cluster. Can be set **per-transaction**
  (`SET LOCAL synchronous_commit = off`) so critical writes stay durable.
- **Never `fsync = off`** in production — a crash can silently corrupt the whole
  cluster. It's only for throwaway bulk-load-then-rebuild scenarios.
- **`commit_delay`** (+ `commit_siblings`): the leader commit sleeps a few
  microseconds so concurrent commits batch their WAL into one disk flush — group
  commit for high-concurrency write bursts.
- **Synchronous replication** (`synchronous_commit = remote_apply|on|remote_write`
  + `synchronous_standby_names`) waits for a standby to receive/apply WAL — zero
  data loss across nodes at the cost of commit latency. See
  `replication-and-ha.md`.

## Practical durability posture

- OLTP with real money → keep `synchronous_commit = on`; consider synchronous
  replication for RPO-zero.
- High-volume ingest where a second of loss is fine → `synchronous_commit = off`
  (or per-transaction) + `commit_delay`.
- Always: `fsync = on`, `full_page_writes = on`, `wal_compression = lz4` or `zstd` (shrinks
  full-page images, `lz4` for best speed-to-compression ratio, or `zstd` for maximum compression. Reduces WAL volume, replication bandwidth, and archive storage. Avoid `on` which uses slow `pglz`), data checksums enabled at `initdb` (`--data-checksums`) to
  catch storage-level corruption.

## Topic-wise official reference URLs

- WAL introduction — https://www.postgresql.org/docs/current/wal-intro.html
- WAL internals (LSNs) — https://www.postgresql.org/docs/current/wal-internals.html
- Reliability — https://www.postgresql.org/docs/current/wal-reliability.html
- WAL configuration — https://www.postgresql.org/docs/current/wal-configuration.html
- WAL runtime config (`full_page_writes`, `wal_compression`) — https://www.postgresql.org/docs/current/runtime-config-wal.html
- Asynchronous commit — https://www.postgresql.org/docs/current/wal-async-commit.html
