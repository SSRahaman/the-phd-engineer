---
name: mongodb
description: >-
  Deep, production-grade MongoDB expertise — the document database. Covers the
  document model (JSON/BSON, _id/ObjectId, dot notation), the WiredTiger storage
  engine (document-level locking, MVCC, cache sizing, compression, journaling/
  checkpoints), data modeling (embed vs reference, $lookup, schema design patterns:
  bucket/outlier/subset/computed/polymorphic, schema validation via $jsonSchema),
  indexing & query optimization (B-tree, the ESR rule, multikey/wildcard/TTL/
  geospatial/hidden indexes, covered queries, explain plans, SBE + cost-based
  ranker + plan cache), the aggregation framework (pipeline stages, optimizer,
  100 MB limit + allowDiskUse, pipeline updates), high availability & scale
  (replica sets + oplog + Raft elections + read preference, sharded clusters +
  shard key strategy: ranged vs hashed, config servers, mongos), and production
  security (RBAC, LDAP/OIDC, network isolation/private endpoints, TLS,
  encryption-at-rest vs CSFLE vs Queryable Encryption, backups/PITR, auditing).
  Use this whenever a task involves MongoDB, Mongo, Atlas, BSON, aggregation
  pipelines, sharding, replica sets, or document schema design — even if the user
  only says "Mongo".
---

# MongoDB — the document database

MongoDB stores flexible **BSON documents** in collections and scales out
horizontally. Schema flexibility ≠ no design — it **shifts** design from
normalization toward **application access patterns**. The cardinal rule:
**data accessed together is stored together.**

## When to use this skill

Reach for it when the work touches **MongoDB / Atlas**: modeling documents (embed vs
reference, applying a schema pattern); adding schema validation; designing indexes or
reading `explain()`; writing aggregation pipelines; setting up replica sets or
sharded clusters (and choosing a shard key); or hardening security (RBAC, network
isolation, encryption, backups). For a relational/SQL workload use the `postgresql`
or `mariadb-best-practices` skills — Mongo is a document store with a very different
data-modeling and scaling model.

## The mental models that drive everything

1. **Model for the query, not the entity.** No joins-first normalization — decide
   **embed** (denormalize into one document → single read, great for 1:1/1:few) vs
   **reference** (separate collections + `$lookup` → for 1:many, m:n, independently-
   updated or unbounded data). The **16 MB document limit** caps embedding.
2. **WiredTiger = document-level locking + MVCC.** Multiple clients modify different
   docs in one collection concurrently; write conflicts on the *same* doc are
   detected and transparently retried; every op reads a **point-in-time snapshot**.
3. **Durability = checkpoints + journal (WAL).** A consistent checkpoint every ~60 s;
   between them the journal persists changes (flushed ~every 100 ms or on
   `j:true`). Crash → restore last checkpoint + replay journal.
4. **Indexes or death.** No index → **collection scan** (reads every doc). Design
   compound indexes by the **ESR rule: Equality, then Sort, then Range.** The prize
   is a **covered query** (all needed fields in the index → zero docs fetched).
5. **Aggregation is a stream pipeline.** Documents flow stage→stage; filter early
   (`$match` first, index-backed) to shrink the working set; each stage caps at
   **100 MB RAM** unless `allowDiskUse:true`.
6. **Replica sets give HA; sharding gives write/scale.** A replica set (≥3 voting
   members, one primary) = redundancy + read scaling + auto-failover (Raft). Sharding
   partitions data across shards by a **shard key** — the single most critical, hard-
   to-change decision.
7. **The shard key makes or breaks a cluster.** It needs **high cardinality + low
   frequency + non-monotonic** access. A monotonically increasing key (auto-inc id,
   timestamp) creates a write **hotspot**; hashed sharding spreads writes but kills
   range queries.

## Rules & defaults that matter in production

- **Every document has an immutable `_id`** (auto `ObjectId` if omitted). Store UUIDs
  as **BSON `BinData`**, not strings, for size + index speed. Use `Decimal128` for
  money (never `double`).
- **Enforce a schema at the DB with `$jsonSchema`** validation. `validationLevel`
  strict vs moderate (moderate skips legacy invalid docs); `validationAction` error
  vs warn.
- **Replica set = availability, not backup.** An errant `drop`/`delete` replicates
  instantly to all secondaries. You need **backups + PITR** (snapshots + oplog).
- **Prefer P-S-S over P-S-A.** A data-bearing third node beats an Arbiter (arbiters
  hurt write durability/majority under failure).
- **Never expose Mongo to the internet.** Bind to private interfaces (`net.bindIp`);
  in cloud use VPC peering or **private endpoints** (PrivateLink/Private Service
  Connect); **TLS** for all client + inter-node traffic; **RBAC** deny-by-default.
- **OS/storage:** WiredTiger on Linux → **XFS** (not EXT4), dedicated **NVMe/SSD
  RAID10**, avoid NFS; disable NUMA interleaving; manage **THP** per version.
- **Encryption tiers:** at-rest (AES-256) stops disk theft but not a compromised DBA;
  use **Queryable Encryption** (or CSFLE) to keep sensitive fields ciphertext even in
  RAM. Prefer **QE** over deterministic CSFLE on low-cardinality data (frequency
  analysis risk).

## Workflow

1. **Model.** Embed vs reference; apply a schema pattern; set the 16 MB budget. See
   `references/data-modeling.md`.
2. **Validate.** `$jsonSchema` + validation level/action. Same reference.
3. **Index.** ESR-ordered compound indexes; aim for covered queries; verify with
   `explain("executionStats")`. See `references/indexing-and-query-optimization.md`.
4. **Aggregate.** Pipeline with `$match` first, mind the 100 MB limit / `allowDiskUse`.
   See `references/aggregation-framework.md`.
5. **Scale + HA.** Replica set first; shard only when write/throughput demands it —
   choose the shard key carefully. See `references/replication-and-sharding.md`.
6. **Secure + operate.** RBAC, network isolation, TLS, encryption, backups/PITR, OS
   tuning. See `references/security-and-operations.md`.

## Reference map — read the one you need

| File | Covers |
|---|---|
| `references/architecture-and-storage.md` | JSON/BSON + types, `_id`/ObjectId, dot notation; WiredTiger (document locking, MVCC, cache sizing, Snappy/prefix compression, journaling + checkpoints, durability). |
| `references/data-modeling.md` | Embed vs reference + `$lookup`, schema design patterns (bucket/outlier/subset/computed/polymorphic/approximation/versioning), `$jsonSchema` validation. |
| `references/indexing-and-query-optimization.md` | Index types (single/compound/multikey/wildcard/TTL/geo/hidden), the **ESR rule**, covered queries, `explain()` verbosity, SBE + cost-based ranker + plan cache. |
| `references/aggregation-framework.md` | Pipeline model + core stages (`$match/$group/$unwind/$lookup/$facet/$out/$merge`), optimizer (projection/sequence/coalescence), 100 MB + `allowDiskUse`, pipeline updates. |
| `references/replication-and-sharding.md` | Replica sets (oplog, Raft elections, read preference, initial sync, P-S-S vs P-S-A), sharded clusters (shards/config servers/mongos), shard-key strategy (ranged vs hashed). |
| `references/security-and-operations.md` | RBAC + IdP (LDAP/OIDC), network isolation/private endpoints, TLS, at-rest vs CSFLE vs Queryable Encryption, backups/PITR, OS/storage tuning, auditing/compliance. |

Each reference ends with the official **mongodb.com/docs** URL index for its topics.
Confirm the MongoDB version (features like Queryable Encryption and the SBE/CBR
evolve) and whether it's self-managed vs Atlas for anything version- or
platform-sensitive.
