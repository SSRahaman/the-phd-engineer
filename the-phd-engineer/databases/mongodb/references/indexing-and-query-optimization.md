# Indexing & query optimization

Without an index the engine does a **collection scan** (reads every document) →
catastrophic I/O at scale. Standard indexes are **B-trees**.

## Index types

- **Single-field** — one key.
- **Compound** — multiple fields; order matters (see ESR).
- **Multikey** — auto-created when you index an **array field**; one B-tree entry per
  array element.
- **Wildcard** (`"$**"` or `field.$**`) — index all scalar values under a subtree, for
  highly polymorphic/unpredictable field names.
- **TTL** — auto-expire documents after N seconds (on a date field) — sessions, logs.
- **Geospatial** (`2dsphere`) — coordinate queries.
- **Text** / **Atlas Search** — full-text (Atlas Search is the modern, richer option).
- **Hidden** — maintained on writes but **ignored by the planner**; toggle to test the
  impact of dropping an index **without** the risk of actually dropping it.
- **Partial / sparse** — index only docs matching a filter / only docs with the field.

## The ESR rule (compound index ordering)

Order compound-index keys: **Equality, then Sort, then Range.**
- **Equality** fields (exact match) first — tightest bounds.
- **Sort** fields next — so the index returns rows already ordered (no expensive
  **in-memory sort**).
- **Range** fields (`$gt`/`$lt`/`$in`-range) last.

Getting ESR wrong forces a blocking in-memory sort or a wider scan. Example: query
`{status:"active", age:{$gt:21}}` sorted by `createdAt` → index
`{status:1, createdAt:1, age:1}`.

## Covered queries — the goal

A **covered query** = every field in the **filter and the projection** exists in a
single index. The engine answers **entirely from the index**, never fetching
documents from WiredTiger → near-instant, **zero documents examined**. Project only
indexed fields (and usually exclude `_id` unless indexed) to achieve it.

## Reading `explain()`

Append `.explain(mode)` to a query:

| Mode | Behaviour | Output |
|---|---|---|
| `queryPlanner` (default for `db.coll.explain()`) | evaluates plans from metadata, **doesn't run** | the winning plan |
| `executionStats` | runs the winning plan to completion | `totalDocsExamined`, `totalKeysExamined`, `nReturned`, exec time |
| `allPlansExecution` (default for the `explain` command) | runs winner + captures rejected plans' trial stats | winner stats + rejected plans |

**What to check:** `totalKeysExamined` vs `totalDocsExamined` vs `nReturned` — ideal
is keys≈docs≈returned (tight index). A `COLLSCAN` stage on a big collection, or
`docsExamined ≫ nReturned`, means a missing/poor index; a `SORT` stage (in-memory)
means the index doesn't satisfy the sort (fix ESR).

## Query engine internals

Modern MongoDB uses a **Slot-Based Execution (SBE)** engine with a **Cost-Based
Ranker (CBR)** that scores candidate plans via a cost function + cardinality
estimates. The winning plan's shape is hashed (`planCacheShapeHash`) into the **plan
cache**, so subsequent same-shape queries skip re-planning → less CPU. (You can clear
the cache after big data/schema changes so it re-evaluates.)

## Topic-wise official reference URLs

- Indexes — https://www.mongodb.com/docs/manual/indexes/
- `createIndex` — https://www.mongodb.com/docs/manual/reference/method/db.collection.createindex/
- Query optimization — https://www.mongodb.com/docs/manual/core/query-optimization/
- Query plans — https://www.mongodb.com/docs/manual/core/query-plans/
- `explain()` — https://www.mongodb.com/docs/manual/reference/method/cursor.explain/
- Explain results — https://www.mongodb.com/docs/manual/reference/explain-results/
