# Architecture & the execution engine

## Why the Rust rewrite

Early Chroma (v0.x) stored vectors/metadata on **ClickHouse then DuckDB + SQLite**.
That worked for a prototype but brought operational complexity, thread-safety gaps,
and consistency issues as Chroma became a general-purpose operational embeddings
store. **v0.4 → v1.0.0** re-architected onto a **bespoke Rust engine**, dropping the
legacy dependencies and enabling a horizontally scalable distributed mode behind the
same simple client API.

## Push-based, morsel-driven execution (not Volcano/pull)

Classic SQL engines are **pull-based** (Volcano): each operator recursively pulls
tuples from its child; control flow lives implicitly on the call stack. That's hard
to parallelize or throttle under contention because state is trapped in the stack.

Chroma uses a **push-based, morsel-driven** engine: data is split into small chunks
("morsels") that upstream operators **push** into downstream operators, moving
control flow into explicit scheduling. Two components:
- **Query Execution Orchestrator** — a state machine tracking task dependencies.
  Because a vector DB's API surface is small, it uses a **finite set of static
  logical/physical plans** (e.g. a KNN query dispatches the KNN orchestrator) and
  packages operators + inputs into discrete tasks.
- **Dispatcher** — the central scheduler. A pool of worker threads pulls work from
  it; because data movement is explicit, the dispatcher can inject control for
  **inter- and intra-query parallelism**, balancing fairness across tenants and
  scaling parallelism up/down with real-time hardware contention (QoS).

**Practical consequence:** Chroma is designed for concurrent multi-tenant AI
workloads with quality-of-service, and queries parallelize up to the host vCPU
count — dispatch concurrent batches from **async clients** to saturate it.

## Two deployment shapes

- **Embedded / single-node:** an in-process library backed by **SQLite + local
  storage** with an in-RAM **HNSW** index. Great for dev, notebooks, and small
  production. Persist `/data` for durability.
- **Distributed / Cloud:** compute separated from storage for independent scaling.

## Distributed topology (5 components)

| Component | Role |
|---|---|
| **Gateway** | Single entry for all HTTP/gRPC traffic; handles auth, quota, rate-limit; routes to query executors via **rendezvous hashing on collection id** (preserves cache coherence). |
| **System Database** | Internal SQL-backed catalog of tenants, databases, collections, and schema config — the cluster's source of truth. |
| **Write-Ahead Log (WAL)** | Durable in **object storage (S3/GCS)**; records every mutation before the gateway acks success → atomicity for multi-record ops + replay on failure. |
| **Compactor** | Async background service that reads the WAL and **materializes** new versions of vector (HNSW/SPANN), metadata inverted, and FTS indices, writing artifacts back to object storage. |
| **Query Executor** | Compute node for reads/similarity. Aggressively caches materialized indices on local **NVMe SSD**, and **cross-references cache with the WAL** to guarantee **strongly consistent** reads. |

**Storage/compute disaggregation** is the key idea: durable state lives in cheap
object storage; hot state is cached on NVMe near compute. The cost is **cold-start
latency** when an un-cached collection is first queried (the executor must fetch its
index from object storage) — mitigated by warm-up queries (see the perf reference).

## Topic-wise official reference URLs

- Execution engine (push vs pull) — https://www.trychroma.com/engineering/execution-engine
- Distributed architecture overview — https://docs.trychroma.com/reference/architecture/distributed
- Architecture overview — https://docs.trychroma.com/reference/architecture/overview
- Getting started — https://docs.trychroma.com/docs/overview/getting-started
- Migration notes (v1.0.0) — https://docs.trychroma.com/docs/overview/migration
