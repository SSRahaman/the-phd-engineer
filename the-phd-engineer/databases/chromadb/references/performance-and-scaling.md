# Performance, sizing & scaling

## Size RAM so the HNSW index never swaps ("swap death")

HNSW is an in-RAM graph. If the VM is undersized the OS falls back to **swap**, and
graph-based vector search — with its scattered memory access — degrades read/write
latency by **orders of magnitude**. This is the #1 single-node failure mode.

**Estimate memory** (single-node, rough): you need the vectors + the graph resident:
```
bytes ≈ num_vectors × dimensions × 4      (float32 vectors)
      + num_vectors × max_neighbors × ~8  (HNSW graph links)
RAM   ≈ that + a ≥ 1 GB OS/buffer headroom
```
e.g. 1M × 1536-dim ≈ ~6 GB for vectors alone before graph overhead. **Provision RAM
above the total, with a ≥1 GB buffer.** For billions of vectors where this is
untenable, move to the distributed/Cloud tier and use **SPANN** (disk-friendly,
partitioned) instead of HNSW.

## Bulk ingestion

Writes go **sequentially to the WAL** and flush to disk iteratively.
- **Batch size 50–250 records.** Throughput scales with batch size up to CPU
  saturation, but big batches risk **HTTP timeouts** — 50–250 is the sweet spot for
  throughput + consistent latency.
- **Parallelism:** queries and writes parallelize up to host vCPU count — use
  **async clients** to dispatch concurrent batches simultaneously.
- **Idempotency:** deterministic ids + `upsert` make re-ingestion safe.

## Kill cold-start latency with warm-up queries

In the distributed tier, disaggregated storage means an un-cached collection's index
must be pulled from object storage into the NVMe cache on first query — a real
cold-start penalty. **Fire lightweight synthetic queries on a cron** against critical
collections to keep their indices hot in cache, holding sub-20ms p50 for real user
requests.

## Shard per tenant to avoid noisy neighbours

In B2B SaaS, **never pool all customers into one collection.** Give each tenant its
**own collection**: cold-starts, rate limits, and failures are isolated per tenant,
minimizing blast radius and maximizing cluster efficiency. (Combine with S3 Sync
`path_prefix` routing for bucket-driven multi-tenant ingestion.)

## Minimize payloads

By default a fetch can return the full high-dimensional embedding alongside document
+ metadata — transferring 1536-dim float arrays per hit is huge bandwidth. In the
RAG **generation** step you usually need only the text: use `.select(K.DOCUMENT)` (or
`include=["documents","metadatas"]`, omitting `"embeddings"`) to suppress
`K.EMBEDDING`. This is a common, easy latency + cost win.

## HNSW tuning cheat-sheet (recall ↔ latency ↔ RAM)

- Need more **recall**? Raise `ef_search` (↑ latency linearly) and/or
  `ef_construction`/`max_neighbors` at build (↑ RAM & build time).
- Need lower **latency/RAM**? Lower `max_neighbors` and `ef_search`; accept some
  recall loss, or add sparse+RRF hybrid to recover exact-match recall cheaply.
- Metric must match your embeddings (`cosine` for normalized text).

## Topic-wise official reference URLs

- Single-node performance & RAM tuning — https://docs.trychroma.com/guides/performance/single-node
- General performance — https://docs.trychroma.com/guides/performance/general
- Distributed/Cloud performance — https://docs.trychroma.com/guides/performance/distributed
- Pagination & field selection — https://docs.trychroma.com/cloud/search-api/pagination-selection
