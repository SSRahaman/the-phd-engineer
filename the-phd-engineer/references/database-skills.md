# Database & data-store expertise — the bundled skill family

5 skills ship inside this package under [`databases/`](../databases/).

## Read this file, then ONE topic — not the family

This is a **router**, and it indexes every skill down to its individual topic files.
Use it that way:

1. Scan the groups below for the skill that matches the problem.
2. Under it, pick the **one topic file** whose line describes what you need.
3. Open that path only — e.g. `databases/<skill>/references/<topic>.md`.
4. Open the skill's own `SKILL.md` only if you need its overall conventions, and read
   a second topic only when the first genuinely didn't cover it.

**Never read the whole family, and don't read a skill end-to-end to find one answer.**
That is the entire reason this index exists: it is a few hundred lines so the ~2 MB
behind it stays unread until one file of it is actually needed.

## How to use them

The PhD Engineer skill decides *how well* you build — these decide *what's idiomatic*
for the stack.

Read the store's skill before designing a schema, writing a migration, or
"fixing" a slow query. Databases are where a guess is most expensive: an index or a
column type is easy to add and painful to change once there's data behind it, and each
engine has its own reserved words, locking behaviour, and migration hazards.

The dashboard's own storage layer is a live example — its `SqlStore` supports
MariaDB/MySQL and PostgreSQL through one dialect seam, so a change there should follow
the matching skill rather than whatever the other engine happened to allow.

If a skill of the same name is also installed on the machine (`~/.claude/skills/<name>`),
prefer that copy: it is refreshed monthly and may be newer than this bundle.

## The family

### Relational (SQL)

#### `mariadb-best-practices`

Production best practices for using MariaDB (or MySQL) as an application database — secure setup, connection configuration, backups, schema design, and troubleshooting. Use this whenever you are wiring an app to MariaDB/MySQL, writing DB…

_Topics — open only what you need:_
  - `databases/mariadb-best-practices/references/backup-restore.md` — **Backup & restore**: For app-sized databases, use logical backups (mariadb-dump) — a portable
  - `databases/mariadb-best-practices/references/connection-config.md` — **Connection configuration: local vs remote, drivers, config**: The single most important design choice: write connection code that supports
  - `databases/mariadb-best-practices/references/schema-conventions.md` — **Schema conventions**: MySQL/MariaDB's utf8 is a legacy 3-byte encoding that cannot store emoji or
  - `databases/mariadb-best-practices/references/setup-and-security.md` — **Setup & security: database, users, hardening**: The app must not connect as root. Create one database and one user scoped
  - `databases/mariadb-best-practices/references/troubleshooting.md` — **Connection & permission troubleshooting**: MariaDB connection failures are systematic — the error code tells you exactly

#### `postgresql`

Deep, production-grade PostgreSQL expertise — architecture (process model, MVCC, WAL, TOAST, shared memory, AIO/io_uring), data types (JSONB, SQL/JSON functions, numeric, ranges, exclusion constraints, pgvector embeddings), indexing & the…

_Topics — open only what you need:_
  - `databases/postgresql/references/architecture-and-mvcc.md` — **Architecture, MVCC, TOAST & operational hygiene**: mean a segfault in one backend can't corrupt/crash the whole cluster — strong
  - `databases/postgresql/references/auditing-and-logging.md` — **Auditing, compliance logging & change ledgers**: For financial/healthcare compliance you need an immutable, forensically-rich trail
  - `databases/postgresql/references/data-types.md` — **Data types — JSON/JSONB, numeric, character, ranges**: PostgreSQL's extensible type system lets it absorb document, numeric, and temporal
  - `databases/postgresql/references/indexing-and-query-planning.md` — **Indexing, statistics & the query planner**: The planner is cost-based: it estimates each candidate plan from statistics and
  - `databases/postgresql/references/partitioning-and-extensibility.md` — **Declarative partitioning & Foreign Data Wrappers**: Scaling into the multi-terabyte regime means splitting monoliths into managed
  - `databases/postgresql/references/replication-and-ha.md` — **Replication, high availability & disaster recovery**: Two replication mechanisms (physical & logical) plus continuous archiving give you
  - `databases/postgresql/references/security-and-access-control.md` — **Security, access control & cryptography**: Defence in depth: network authorization → cryptographic transit → in-database
  - `databases/postgresql/references/wal-and-durability.md` — **Write-Ahead Log, checkpoints & commit durability**: The WAL is PostgreSQL's ACID-durability substrate — and the source stream for

#### `supabase`

Deep, production-grade Supabase expertise — the open-source, PostgreSQL-native backend platform. Covers the composable architecture, connection pooling (Session vs Transaction mode + pool-leak pitfalls), the extension ecosystem (pg_net,…

_Topics — open only what you need:_
  - `databases/supabase/references/ai-and-vectors.md` — **AI & vectors (pgvector)**: Supabase runs vector search inside Postgres via pgvector — so the same RLS,
  - `databases/supabase/references/architecture-and-connections.md` — **Architecture, connection pooling & extensions**: At the core is a fully-privileged PostgreSQL database (you have superuser-level
  - `databases/supabase/references/auth-and-identity.md` — **Auth & identity (GoTrue)**: Auth is a Go microservice (a fork of Netlify GoTrue) sitting between external
  - `databases/supabase/references/edge-functions.md` — **Edge Functions (Deno V8 isolates)**: Edge Functions run server-side logic globally, close to the user — for third-party
  - `databases/supabase/references/operations-and-security.md` — **Operations, backups & network governance**: schema design, index performance, query efficiency, and security policies. Most
  - `databases/supabase/references/realtime.md` — **Realtime — global WebSocket sync**: Realtime is a globally distributed Elixir cluster on the Erlang VM, using the
  - `databases/supabase/references/row-level-security.md` — **Row-Level Security: dynamics, performance, testing**: RLS is the security boundary for the auto-generated PostgREST API. When a client
  - `databases/supabase/references/storage.md` — **Storage — S3-compatible objects secured by Postgres RLS**: Supabase Storage is S3-compatible but stores all file metadata in the Postgres

### Document & NoSQL

#### `mongodb`

Deep, production-grade MongoDB expertise — the document database. Covers the document model (JSON/BSON, _id/ObjectId, dot notation), the WiredTiger storage engine (document-level locking, MVCC, cache sizing, compression, journaling/…

_Topics — open only what you need:_
  - `databases/mongodb/references/aggregation-framework.md` — **The aggregation framework**: Aggregation is a Turing-complete stream-processing pipeline for analysis,
  - `databases/mongodb/references/architecture-and-storage.md` — **Document model & the WiredTiger storage engine**: You interact in JSON; MongoDB serializes to BSON (Binary JSON) on disk/wire.
  - `databases/mongodb/references/data-modeling.md` — **Data modeling & schema design**: Schema flexibility shifts design from normalization to access patterns. Golden
  - `databases/mongodb/references/indexing-and-query-optimization.md` — **Indexing & query optimization**: Without an index the engine does a collection scan (reads every document) →
  - `databases/mongodb/references/replication-and-sharding.md` — **High availability & horizontal scale**: Hardware failure is assumed, not exceptional. Two constructs: replica sets (HA +
  - `databases/mongodb/references/security-and-operations.md` — **Production security & operations**: Deploy under a zero-trust model (HIPAA/PCI-DSS/GDPR). In Atlas, the Shared

### Vector / embeddings

#### `chromadb`

Deep, production-grade ChromaDB (Chroma) expertise — the AI-native, Rust-engine vector database for RAG/LLM memory. Covers architecture, the Tenant→Database→Collection data model + dynamic index schema, indexing & retrieval (dense…

_Topics — open only what you need:_
  - `databases/chromadb/references/architecture-and-execution.md` — **Architecture & the execution engine**: Early Chroma (v0.x) stored vectors/metadata on ClickHouse then DuckDB + SQLite.
  - `databases/chromadb/references/clients-and-sdks.md` — **Clients & SDKs**: Chroma keeps the same API across deployment modes — code written against a
  - `databases/chromadb/references/data-model-and-schema.md` — **Data model & schema**: quotas, and security isolation scope here.
  - `databases/chromadb/references/deployment-and-security.md` — **Deployment & security**: Pre-v1.0 Chroma had a brittle app-level auth system (nested Python providers via
  - `databases/chromadb/references/embeddings-and-multimodal.md` — **Embedding functions & multimodal retrieval**: An embedding function (EF) turns your text/images into vectors. Chroma calls it
  - `databases/chromadb/references/indexing-and-search.md` — **Indexing, filtering & the Search API**: RAG needs multiple search modalities. Chroma supports dense vectors,
  - `databases/chromadb/references/performance-and-scaling.md` — **Performance, sizing & scaling**: HNSW is an in-RAM graph. If the VM is undersized the OS falls back to swap, and

---

_Generated by `scripts/sync-skills.mjs` on 2026-12-16,
from the folders bundled in this package (`--from-package`). Run it without the flag on a machine that has the skills to refresh them._
