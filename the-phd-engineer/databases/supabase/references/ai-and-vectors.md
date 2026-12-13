# AI & vectors (pgvector)

Supabase runs vector search **inside Postgres** via **pgvector** — so the same RLS,
joins, and transactions apply to embeddings as to any row.

## Vector columns + indexes

Declare a `vector(N)` column sized to your model (e.g. `vector(384)` for `gte-small`,
`vector(1536)` for OpenAI `text-embedding-3-small`):

```sql
create table docs (
  id bigint generated always as identity primary key,
  content text,
  embedding vector(1536)
);
```

Similarity uses distance operators: `<=>` (cosine), `<#>` (negative inner product),
`<->` (L2). Sequential scans over big vector spaces are disastrous — build an
**HNSW** (better recall/latency, higher build cost) or **IVFFlat** index on the
embedding column, matched to the operator class you query:

```sql
create index on docs using hnsw (embedding vector_cosine_ops);
```

Invoke semantic search from the client via an **RPC** function that computes the
distance and filters by a `match_threshold`:

```sql
create function match_docs(query_embedding vector(1536), match_threshold float,
                           match_count int)
returns setof docs language sql stable as $$
  select * from docs
  where 1 - (embedding <=> query_embedding) > match_threshold
  order by embedding <=> query_embedding
  limit match_count;
$$;
```

## Async embedding pipeline (don't block writes)

Calling OpenAI **synchronously** in an `INSERT` trigger cripples write throughput.
Build a resilient async pipeline with **pgmq + pg_net + pg_cron**:

1. On text insert/update, a **trigger** enqueues the payload into a **pgmq** queue.
2. **pg_cron** fires a background job that **batches** queued payloads and routes them
   via **pg_net** (async HTTP) to an **Edge Function**.
3. The Edge Function fetches the embedding from the AI provider and **updates** the
   row.

Writes stay fast and transactions stay durable; embeddings sync eventually.

## RAG with permissions (RLS on retrieval)

Because pgvector lives in Postgres, **standard RLS restricts which embeddings a
semantic query may even see** — so a RAG retrieval automatically respects per-user/
per-tenant access. If tenancy data lives in an external system, use **Foreign Data
Wrappers (FDW)** to project those identity tables into Supabase and reference them in
the RLS `USING` clause. This is how you build **multi-tenant RAG** that can't leak
another tenant's documents.

## Topic-wise official reference URLs

- Vector columns — https://supabase.com/docs/guides/ai/vector-columns
- pgvector extension — https://supabase.com/docs/guides/database/extensions/pgvector
- Semantic search — https://supabase.com/docs/guides/ai/semantic-search
- Automatic embeddings (async queues) — https://supabase.com/docs/guides/ai/automatic-embeddings
- RAG with permissions — https://supabase.com/docs/guides/ai/rag-with-permissions
