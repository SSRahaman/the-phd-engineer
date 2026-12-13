# High availability & horizontal scale

Hardware failure is assumed, not exceptional. Two constructs: **replica sets** (HA +
read scale) and **sharded clusters** (write + storage scale).

## Replica sets

A group of `mongod` instances holding an identical dataset; a production set needs
**≥3 voting members** for election quorum.

- **Primary** — the sole target for writes. Every change is recorded in the **oplog**
  (a capped collection).
- **Secondaries** — continuously pull and **asynchronously apply** the primary's oplog
  → eventual consistency. Route reads to them via **read preference**
  (`primary`/`primaryPreferred`/`secondary`/`secondaryPreferred`/`nearest`) to scale
  reads — but beware **replication lag** (secondaries can be stale).
- **Arbiter** (P-S-A) — votes in elections but holds **no data**; a cost-saver.
  **Prefer P-S-S** (three data-bearing nodes): an arbiter weakens majority write
  durability and data redundancy under failure.
- **Initial sync:** a new node clones all collections from a sync source, builds
  indexes, buffers oplog entries generated during the clone, then applies them to
  catch up.
- **Elections (Raft):** if the primary stops sending heartbeats, voting members run a
  **Raft** election; the eligible secondary with the **most up-to-date oplog** (and
  highest priority) becomes primary — typically within **seconds**. Use
  `w:"majority"` writes so an acknowledged write survives a failover.

## Sharded clusters

Replica sets don't scale **write throughput or storage** past one machine. Sharding
partitions data horizontally. Three components:
1. **Shards** — each holds a subset of the data; **each shard is itself a replica
   set** (HA per shard).
2. **Config servers (CSRS)** — a replica set storing cluster metadata: the map of
   which data **chunks** live on which shards (the source of truth).
3. **mongos** — stateless query routers; cache config metadata and route each
   query/write to the right shard(s). Apps connect to `mongos`, not shards.

### Shard key — the make-or-break decision

Data distributes by the **shard key** (an indexed field/compound present in every
doc).

| Strategy | Mechanism | Good for | Drawback |
|---|---|---|---|
| **Ranged** | contiguous ranges of the key | range queries (routed to one/few shards) | a **monotonic** key (auto-inc id, timestamp) → all writes hit one shard = **hotspot**, defeating sharding |
| **Hashed** | hash of the key → random-but-deterministic placement | even write distribution, kills hotspots | range queries must **broadcast** to every shard (scatter-gather) |

An optimal shard key has **high cardinality** (many distinct values), **low
frequency** (values evenly distributed), and **non-monotonic** access. A bad key →
**jumbo chunks**, unbalanced shards, and painful **resharding**. A **compound** shard
key (e.g. `{tenantId:1, ts:1}`) often balances routing + distribution better than
either pure strategy.

## Topic-wise official reference URLs

- Replication — https://www.mongodb.com/docs/manual/replication/
- Deploy a replica set — https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set/
- Replica set sync — https://www.mongodb.com/docs/manual/core/replica-set-sync/
- Three-member replica sets — https://www.mongodb.com/docs/manual/core/replica-set-architecture-three-members/
- Sharding — https://www.mongodb.com/docs/manual/sharding/
- Database sharding explained — https://www.mongodb.com/resources/products/capabilities/database-sharding-explained
- Shards — https://www.mongodb.com/docs/manual/core/sharded-cluster-shards/
