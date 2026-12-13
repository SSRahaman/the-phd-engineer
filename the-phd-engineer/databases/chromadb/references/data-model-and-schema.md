# Data model & schema

## The hierarchy: Tenant → Database → Collection

- **Tenant** — top-level isolation boundary (a user, team, or account). Billing,
  quotas, and security isolation scope here.
- **Database** — a logical namespace within a tenant; use it to separate
  environments (dev/staging/prod) or distinct apps.
- **Collection** — the unit of storage & retrieval. Holds up to millions of
  **records**, each with a **unique string id** and optionally an **embedding
  vector**, a **metadata dict**, and a **document** (raw text).

```python
client.create_collection(
    name="kb",
    metadata={"hnsw:space": "cosine"},   # classic API: metric + HNSW params here
    embedding_function=ef,
)
```

**Ids are load-bearing:** they're the dedup + `upsert` key. Use **deterministic**
ids (e.g. `sha1(source_uri + chunk_index)`) so re-ingesting the same source updates
in place instead of duplicating.

## Dynamic index schema (newer / Cloud API)

The **Schema** object controls which indices a collection builds — the lever for
memory, disk, and **write throughput**. When indexing a metadata field, the engine
resolves config by a strict precedence:

1. **Key-specific configuration** (highest) — override behaviour for a named field.
2. **Default configuration** — a fallback per data type (e.g. all boolean fields).
3. **Built-in defaults** (lowest) — sensible internals (e.g. inverted indices for
   all scalar types) when no schema is given.

New metadata keys added on later writes **inherit the global default config** set at
creation — so you evolve the schema by writing new keys, not migrating.

**Turn off what you don't query.** Every enabled inverted/FTS index costs write time
and disk. Use the schema's `delete_index()` to disable indices you'll never filter
on → faster writes, smaller footprint. Two indices are special and **cannot be
disabled**: the dense vector index (bound to the internal `#embedding` key,
`K.EMBEDDING`) and the FTS index on the document (`#document`, `K.DOCUMENT`).

**Sparse is declare-at-creation.** Sparse vector indices change the collection's
physical layout, so they must be declared **when the collection is created** (via a
targeted metadata key) — they can't be appended to, or deleted from, an existing
collection.

## Metadata design

- Store only what you **filter or return** — Chroma is not a document store; keep
  large blobs out (use URIs + data loaders, see the embeddings reference).
- Supported scalar types get typed inverted indices: string, int, float, bool
  (`StringInvertedIndexConfig`, `IntInvertedIndexConfig`, …). Arrays are queryable
  with `$contains` (no nested arrays).
- Keep metadata keys stable and low-cardinality where you filter for tight
  selectivity.

## Topic-wise official reference URLs

- Schema overview — https://docs.trychroma.com/cloud/schema/overview
- Schema basics & configuration — https://docs.trychroma.com/cloud/schema/schema-basics
- Index configuration reference — https://docs.trychroma.com/cloud/schema/index-reference
- Configure collections (HNSW/metric) — https://docs.trychroma.com/docs/collections/configure
- Clients (Cloud/Persistent/Ephemeral) — https://docs.trychroma.com/docs/run-chroma/clients
