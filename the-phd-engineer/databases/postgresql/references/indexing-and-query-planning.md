# Indexing, statistics & the query planner

The planner is **cost-based**: it estimates each candidate plan from statistics and
picks the cheapest. Your job is to give it the right indexes and honest statistics,
then verify with real plans.

## Index access methods — match the operator class

| Method | Best for | Notes |
|---|---|---|
| **B-Tree** (default) | equality + range + ordering (`<, <=, =, >=, >`, `BETWEEN`, `ORDER BY`, `LIKE 'prefix%'`) | Needs a total order. Modern B-Trees **deduplicate** repeated keys (smaller indexes). Supports multicolumn, partial, expression, and `INCLUDE` covering indexes. **PG 18 introduces B-Tree skip scan** — the planner can now efficiently use multi-column B-Tree indexes even when the leading column isn't in the WHERE clause. This eliminates the need for redundant single-column indexes, reducing storage and maintenance overhead. |
| **Hash** | bare equality (`=`) only | 32-bit hash; no ordering, no range. Rarely worth it over B-Tree; WAL-logged & crash-safe since PG 10. |
| **GiST** | ranges, geometry, full-text, nearest-neighbour (`<->`) | Lossy signatures → scans can yield false positives, so a heap recheck confirms. Backs **exclusion constraints**. |
| **GIN** | containment/membership: `jsonb` (`@>`), arrays (`&&`, `<@`), full-text `tsvector` | Inverted index (element → row-id posting lists). `jsonb_path_ops` is much smaller/faster than default `jsonb_ops` for `@>`. Slower to update (mitigated by `fastupdate` pending list). **PG 18 supports parallel GIN index building**. Tune via `max_parallel_maintenance_workers`. This drastically speeds up GIN index creation on large JSONB, array, and full-text search columns. |
| **HNSW** | vector embeddings (`pgvector`) | Hierarchical Navigable Small World. The 2026 production default for AI workloads. Superior query speed and recall compared to IVFFlat. Tuned via `m` and `ef_construction`. |
| **IVFFlat** | vector embeddings (`pgvector`) | Only use when memory/build-time is strictly constrained. Requires representative training data before building. |
| **BRIN** | very large, naturally-ordered tables (append-only time-series) | Tiny index storing per-block-range min/max; great when physical order correlates with the column (e.g. an ever-increasing timestamp). |
| **SP-GiST** | non-balanced/partitioned structures (quadtrees, tries, IP prefixes) | Specialised. |

**Covering / index-only scans:** attach non-key payload with `INCLUDE` so the
executor answers entirely from the index without touching the heap:
```sql
CREATE INDEX ON orders (customer_id) INCLUDE (status, total);
```
Index-only scans still need the visibility map current — i.e. **VACUUM**.

**Partial indexes** shrink and speed up when you only query a subset:
```sql
CREATE INDEX ON orders (created_at) WHERE status = 'open';
```

**Expression indexes** index a computed value (`lower(email)`, `(doc->>'k')`).

**Build without blocking writes:** `CREATE INDEX CONCURRENTLY` (and
`DROP INDEX CONCURRENTLY`) — slower, no `ACCESS EXCLUSIVE` lock; can leave an
`INVALID` index if it fails (drop + retry).

## Statistics — feed the planner

- **`ANALYZE`** samples rows and writes stats into **`pg_statistic`** (readable via
  the `pg_stats` view): null fraction, average width, physical/logical
  **correlation**, **Most Common Values (MCVs)**, and equi-depth **histograms**.
  Autovacuum runs ANALYZE automatically; run it manually after big data loads.
- **`default_statistics_target`** (default 100) controls sample size / histogram
  granularity. Raise it (e.g. 500–1000, or per-column via
  `ALTER TABLE t ALTER COLUMN c SET STATISTICS 1000`) for **skewed** columns where
  the planner misestimates — at the cost of longer ANALYZE.
- **Extended statistics** (`CREATE STATISTICS`) capture **correlations between
  columns** (functional dependencies, n-distinct, MCV) — essential when two
  filtered columns are correlated and the planner otherwise multiplies
  selectivities and under-estimates rows.

## Reading plans — `EXPLAIN`

- **`EXPLAIN`** shows the estimated plan; **`EXPLAIN (ANALYZE, BUFFERS)`** *runs* it
  and reports actual time, row counts, and shared/temp buffer hits/reads. Enable
  **`track_io_timing`** to see milliseconds spent on OS reads/writes.
  ```sql
  EXPLAIN (ANALYZE, BUFFERS, VERBOSE) SELECT ...;
  ```
- **What to look for:** large gaps between *estimated* and *actual* rows (bad stats
  → fix ANALYZE / extended stats), unexpected **Seq Scan** on a big table, nested
  loops with huge inner-side row counts, `Sort`/`Hash` spilling to disk (**raise
  `work_mem`**), and rechecks/lossy bitmap scans.
- `EXPLAIN (ANALYZE)` on a mutating statement **executes it** — wrap in a
  transaction and `ROLLBACK` if you don't want the effect.

- **Incremental sort (PG 13+):** When data is already partially sorted by a prefix of the required ORDER BY, the planner uses incremental sort — sorting only the unsorted suffix. Watch for `Incremental Sort` nodes in EXPLAIN output.
- **Memoize node (PG 14+):** The planner can insert a Memoize node above the inner side of nested loop joins, caching results of parameterized scans. This dramatically reduces redundant work when the inner side produces the same results for repeated parameter values. Watch for `Memoize` with `Hits` and `Misses` in EXPLAIN output.

## `auto_explain` — catch slow queries in production

Reactive `EXPLAIN` misses transient regressions. Load `auto_explain` via
`shared_preload_libraries` and log plans of any query breaching an SLO:
```
auto_explain.log_min_duration = '250ms'
auto_explain.log_analyze = on        # careful: adds per-node timing overhead
auto_explain.log_buffers = on
auto_explain.log_nested_statements = on
```
`log_analyze` polls the clock per node and inflates timing for very iterative
queries — enable deliberately. Pair with **`pg_stat_statements`** (normalised
aggregate query stats) to find *which* statements to investigate.

## Memory knobs that change plans

- **`work_mem`** — per sort/hash **node per connection**; too low → disk spills,
  too high × many connections → OOM. Tune per workload, or per-session for heavy
  analytical queries.
- **`shared_buffers`** — cache size (~25% RAM is a common start; the OS page cache
  also helps). **`effective_cache_size`** (planner hint, ~50–75% RAM) shifts the
  planner toward index scans.
- **`pg_stat_io` (PG 16+):** Categorizes I/O by backend type and context. Pair with `pg_stat_statements` using `compute_query_id = auto` for per-query I/O correlation.

## Topic-wise official reference URLs

- Index types — https://www.postgresql.org/docs/current/indexes-types.html
- `CREATE INDEX` (INCLUDE, CONCURRENTLY, partial) — https://www.postgresql.org/docs/current/sql-createindex.html
- B-Tree internals — https://www.postgresql.org/docs/current/btree.html
- GIN indexes — https://www.postgresql.org/docs/current/gin.html
- Text-search index choice — https://www.postgresql.org/docs/current/textsearch-indexes.html
- `ANALYZE` — https://www.postgresql.org/docs/current/sql-analyze.html
- `pg_statistic` / `pg_stats` — https://www.postgresql.org/docs/current/catalog-pg-statistic.html · https://www.postgresql.org/docs/current/view-pg-stats.html
- Extended statistics — https://www.postgresql.org/docs/current/sql-createstatistics.html
- Using `EXPLAIN` — https://www.postgresql.org/docs/current/using-explain.html · https://www.postgresql.org/docs/current/sql-explain.html
- `auto_explain` — https://www.postgresql.org/docs/current/auto-explain.html
- `pg_stat_statements` — https://www.postgresql.org/docs/current/pgstatstatements.html
