---
name: chromadb
description: >-
  Deep, production-grade ChromaDB (Chroma) expertise — the AI-native, Rust-engine
  vector database for RAG/LLM memory. Covers architecture (push-based morsel-driven
  execution engine; distributed Gateway/System-DB/WAL/Compactor/Query-Executor
  topology; storage–compute disaggregation), the Tenant→Database→Collection data
  model + dynamic index schema, indexing & retrieval (dense HNSW/SPANN, sparse
  BM25/SPLADE, scalar inverted, full-text; distance metrics; hybrid search with
  Reciprocal Rank Fusion), the where-filter DSL + the immutable Search API,
  embeddings & multimodal (OpenCLIP/Gemini/Superlinked, data loaders + URI
  references), deployment & security (thin vs full client, deprecated built-in auth
  → zero-trust network security, Chroma Cloud x-chroma-token, S3 Sync, Docker/K8s/
  Terraform), and performance/scaling (RAM sizing & "swap death", batch sizing,
  warm-up queries, per-tenant sharding, payload minimization). Use this whenever a
  task involves ChromaDB, Chroma, or "chromadb" — building or tuning a vector store
  for RAG, semantic/hybrid search, embeddings, collections/schema, or deploying/
  scaling/securing a Chroma cluster — even if the user only says "Chroma".
---

# ChromaDB — vector store for RAG & LLM memory

Chroma is an **AI-native vector database**: a "programmable memory layer" for LLMs
that pairs semantic vector search with exact metadata filtering. Since **v1.0.0** it
runs on a bespoke **Rust engine** (the old ClickHouse/DuckDB dependencies are gone),
offering an embedded single-node mode and a disaggregated distributed/Cloud mode
behind one client API.

**API-version caveat (read first):** Chroma's API changed a lot across
v0.4 → v1.0 → Cloud. Two surfaces coexist:
- **Classic collection API** (OSS single-node, most tutorials): `client.add/query/
  get`, `where`/`where_document` filters, HNSW params set at collection creation.
- **Newer Search API + Schema** (Chroma Cloud & recent OSS): the immutable
  `Search()` builder with `K`/`Knn`, explicit `Schema` index configs, SPANN, sparse
  vectors, RRF hybrid search. **Confirm the running Chroma version and whether it's
  OSS single-node vs Cloud before quoting an exact API** — some features
  (SPANN, S3 Sync, `x-chroma-token`, sparse-at-creation) are Cloud/distributed.

## When to use this skill

Reach for it when the work touches a **Chroma vector store**: standing up a RAG
retrieval layer; choosing/tuning HNSW vs SPANN or dense vs sparse vs hybrid;
designing collections, tenants, and index schema; writing `where`/`where_document`
filters or the `Search` pipeline; wiring embedding functions (local vs API) or
multimodal (image/video) retrieval; deploying Chroma (Docker/K8s/cloud) or securing
it; or diagnosing latency/RAM/throughput problems (swap death, cold starts, bloated
payloads). For a *SQL* database with a vector column, use the `postgresql` skill
(pgvector) instead — Chroma is a purpose-built vector engine, not an RDBMS.

## The mental models that drive everything

1. **A collection is `{id, embedding, metadata, document}` × millions.** Every
   record needs a unique string **id**; the embedding is the searchable vector, the
   metadata dict powers exact filtering, the document is the raw text. Retrieval =
   **approximate nearest-neighbour on the vector** + **exact filter on metadata**.
2. **Dense semantics + sparse lexical = hybrid.** Dense vectors (OpenAI/BGE/CLIP)
   capture meaning but miss exact acronyms/IDs/proper-nouns; sparse (BM25/SPLADE)
   nails keywords. Real RAG recall comes from running **both** and fusing with
   **Reciprocal Rank Fusion (RRF)**, which ranks by position not raw score.
3. **HNSW must live in RAM.** The dense index is an in-memory graph. Undersize the
   box and the OS swaps → latency degrades by orders of magnitude ("swap death").
   Size RAM to the vectors + graph, or use **SPANN** (space-partitioned, disk-
   friendly) in the distributed/Cloud tier for billions of vectors.
4. **Compute is separate from storage (distributed).** The WAL and materialized
   indices live in object storage (S3/GCS); Query Executors cache them on local NVMe
   and cross-check the WAL for strong consistency. First touch of a cold collection
   pays a fetch penalty → **warm-up queries**.
5. **Schema decides what's indexed — and write speed.** You can disable inverted/FTS
   indices you don't query to make writes faster and disk smaller. Sparse indices
   must be declared **at collection creation** (they change physical layout) and
   can't be added/removed later.
6. **The embedding function is a choice, not a default.** Pick local (heavy deps) vs
   API (thin client), and keep the **same** function for writes and queries — a
   mismatch silently wrecks recall.
7. **Select only what you need.** Returning 1536-dim float arrays for every hit
   burns bandwidth; use field selection (`.select()` / `include=[...]`) to fetch just
   `documents`/`metadatas` in the RAG generation step.

## Rules & defaults that matter in production

- **Ids are your dedup + upsert key** — deterministic ids (e.g. hash of source +
  chunk index) make re-ingestion idempotent via `upsert`.
- **Distance metric matches your embeddings:** `cosine` for normalized text
  embeddings (default choice), `ip` (inner product) for unnormalized recsys, `l2`
  for Euclidean. Set it at collection creation; it can't change later.
- **Built-in auth was removed in v1.0.0.** OSS Chroma has **no** application-level
  auth — secure it at the **network layer** (reverse proxy/API gateway doing JWT +
  rate-limit, private VPC, mTLS). Chroma Cloud authenticates via `x-chroma-token`.
- **Batch inserts 50–250 records** — bigger batches risk HTTP timeouts; use async
  clients to run batches in parallel up to vCPU count.
- **Shard per tenant** in B2B SaaS — one collection per customer isolates
  cold-starts, rate limits, and blast radius; never pool all tenants in one
  collection.
- **Persist `/data`** for embedded/Docker (SQLite + HNSW live there); mount a PVC in
  Kubernetes.

## Workflow

1. **Model the collection.** Choose ids, metric, embedding function, and a metadata
   shape you'll filter on. Disable indices you won't query. See
   `references/data-model-and-schema.md`.
2. **Choose retrieval.** Dense-only for pure semantics; add sparse + RRF hybrid for
   keyword-heavy corpora; add scalar/FTS filters for precision. See
   `references/indexing-and-search.md`.
3. **Wire embeddings.** Local (OpenCLIP/sentence-transformers) or API (OpenAI/Cohere/
   Gemini); multimodal via a shared space + data loaders for binaries. See
   `references/embeddings-and-multimodal.md`.
4. **Ingest well.** Deterministic ids, batches of 50–250, async parallelism,
   idempotent upserts; S3 Sync for bucket-driven pipelines. See
   `references/performance-and-scaling.md` + `references/deployment-and-security.md`.
5. **Query lean.** `where`/`where_document` pre-filters, select only needed fields.
   See `references/indexing-and-search.md`.
6. **Deploy + secure + size.** Docker/K8s/cloud IaC, network-layer auth, RAM sizing
   to avoid swap, warm-up crons, per-tenant sharding. See the deployment + perf
   references.

## Reference map — read the one you need

| File | Covers |
|---|---|
| `references/architecture-and-execution.md` | Rust rewrite, push-based morsel-driven engine (orchestrator + dispatcher), embedded vs distributed, the 5-component topology, storage/compute disaggregation, strong-consistency reads. |
| `references/data-model-and-schema.md` | Tenant→Database→Collection hierarchy, record shape, dynamic schema config + precedence, enabling/disabling indices for write throughput. |
| `references/indexing-and-search.md` | HNSW & SPANN (params, metrics), sparse BM25/SPLADE, scalar inverted + FTS, `where`/`where_document` operator DSL + missing-key semantics, the immutable Search API, hybrid search + RRF. |
| `references/embeddings-and-multimodal.md` | Embedding functions (local vs API), thin client, multimodal unified space (OpenCLIP/Gemini/Superlinked), data loaders + URI references for binaries. |
| `references/deployment-and-security.md` | Client modes (Cloud/Persistent/Ephemeral/Http), deprecated built-in auth → zero-trust network security (proxy/mTLS/VPC), Chroma Cloud + CLI, S3 Sync, Docker/K8s/Terraform, OpenTelemetry. |
| `references/performance-and-scaling.md` | RAM sizing & "swap death", HNSW tuning, batch sizing, async concurrency, warm-up queries, per-tenant sharding, payload minimization. |
| `references/clients-and-sdks.md` | Python (full vs `chromadb-client` thin), TypeScript, Rust, mobile (Swift/Android), API-consistency across modes. |

Each reference ends with the official **docs.trychroma.com / trychroma.com**
URL index for its topics. Confirm the Chroma version + deployment mode (OSS
single-node vs distributed/Cloud) before quoting an exact API.
