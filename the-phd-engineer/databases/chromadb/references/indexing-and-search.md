# Indexing, filtering & the Search API

RAG needs multiple search modalities. Chroma supports **dense** vectors,
**sparse** vectors, **scalar** metadata, and **full-text** — often combined.

## Dense vector indices: HNSW & SPANN

Dense embeddings (OpenAI `text-embedding-3-*`, BGE, CLIP…) capture semantics.

- **HNSW (single-node)** — a multi-layer navigable small-world graph; queries
  descend from sparse upper layers to dense lower layers for ~logarithmic search.
  **Must reside in RAM.** Key params (set at collection creation):
  - `ef_construction` — candidate list size at build time. Higher (e.g. 200) →
    better graph, slower/heavier builds (default often 100).
  - `ef_search` — candidate pool at query time. Higher → better recall, **linearly**
    higher latency (default 100).
  - `max_neighbors` (M) — edges per node. Denser graph → better accuracy but much
    more RAM (default 16).
- **SPANN (distributed/Cloud)** — Space-Partitioned ANN for billions of vectors
  where HNSW's RAM is untenable. Partitions the space into clusters, ignores
  irrelevant clusters, then does local lookups. Tune `search_nprobe` (clusters
  probed per query, safely capped ~128 to bound latency) and `reassign_neighbor_count`.

**Distance metric** (fixed at creation): `cosine` (normalized text — the default
choice), `ip` (inner product; unnormalized recsys), `l2` (squared Euclidean).

## Sparse vector indices (lexical)

Sparse vectors map vocabulary tokens → weights; they nail exact keywords, acronyms,
IDs, and domain terms that dense search misses. Configured via
`SparseVectorIndexConfig` with a **SparseEmbeddingFunction** (e.g.
`Bm25EmbeddingFunction`, `ChromaCloudSpladeEmbeddingFunction`,
`HuggingFaceSparseEmbeddingFunction`). For BM25 an `bm25` flag toggles IDF scaling.
**Declare sparse at collection creation** (physical layout) — not addable/removable
later.

## Scalar inverted + full-text (FTS) indices

- **Inverted indices** on scalar metadata (string/int/float/bool) power instant
  equality, range, and membership filters.
- **FTS index** on the document (`#document`/`K.DOCUMENT`) powers substring and
  regex matching over the raw text.

## `where` / `where_document` filter DSL

Pre-filter the vector space **before** nearest-neighbour runs. Filters are nested
JSON or the fluent `K` DSL.

| Category | Operators | Notes |
|---|---|---|
| Equality | `$eq`, `$ne` | `{"status":"active"}` implies `$eq`. Strings/ints/floats/bools. |
| Numeric range | `$gt`, `$gte`, `$lt`, `$lte` | ints/floats only. |
| Set membership | `$in`, `$nin` | value in/not-in an array of like-typed scalars. |
| Array inspection | `$contains`, `$not_contains` | on array metadata (`["a","b"]`); no nested arrays. |
| Full-text (on `#document`) | `$contains`, `$not_contains` | case-sensitive substring search over raw text. |
| Regex (on `#document`) | `$regex`, `$not_regex` | pattern matching (emails, codes…). |
| Logical | `$and`, `$or` | arbitrary nesting; parenthesize in the DSL to avoid precedence bugs. |

**Missing-key semantics (important):** if a document lacks the filtered key,
**positive** ops (`$eq`,`$gt`,`$in`) evaluate **false**; **negative** ops
(`$ne`,`$nin`) evaluate **true**. Account for absent keys explicitly.

## The Search API (immutable builder)

The newer `Search` object replaces `.get()`/`.query()` with a composable, immutable
pipeline (clone + modify without side effects — thread-safe):

```python
from chromadb import Search, K, Knn
pipeline = (Search()
    .where((K("department") == "legal") & (K("year") >= 2024))
    .rank(Knn(query="Intellectual property updates"))
    .limit(5)
    .select(K.ID, K.DOCUMENT))     # return only what you need
results = collection.search(pipeline)
```
- `.where()` / `.where_document()` — deterministic filtering.
- `.rank(Knn(...))` — vector similarity.
- `.limit()` / `.offset()` — pagination.
- `.select(...)` — pick returned fields (**suppress `K.EMBEDDING`** to save
  bandwidth in RAG generation).

The classic API equivalent: `collection.query(query_texts=[...], n_results=k,
where={...}, where_document={...}, include=["documents","metadatas"])`.

## Hybrid search + Reciprocal Rank Fusion (RRF)

Run **dense + sparse** in one search; the engine traverses both indices
independently, then fuses with **RRF**. RRF ignores absolute distances (cosine vs
BM25 scores aren't comparable) and instead weights documents by their **rank
position** in each result set — bubbling up docs strong in *both* semantics and
keywords, neutralizing each method's weakness. This is the single biggest recall win
for keyword-heavy corpora.

## Topic-wise official reference URLs

- Index configuration (HNSW/SPANN/sparse) — https://docs.trychroma.com/cloud/schema/index-reference
- Configure collections — https://docs.trychroma.com/docs/collections/configure
- Sparse vector search — https://docs.trychroma.com/cloud/schema/sparse-vector-search
- Where filters + JSON format — https://docs.trychroma.com/reference/where-filter
- Filtering with where — https://docs.trychroma.com/cloud/search-api/filtering
- Metadata filtering — https://docs.trychroma.com/docs/querying-collections/metadata-filtering
- Full-text search — https://docs.trychroma.com/docs/querying-collections/full-text-search
- Search API overview (RRF/hybrid) — https://docs.trychroma.com/cloud/search-api/overview
- Search basics — https://docs.trychroma.com/cloud/search-api/search-basics
- Pagination & field selection — https://docs.trychroma.com/cloud/search-api/pagination-selection
