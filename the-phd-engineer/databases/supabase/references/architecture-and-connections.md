# Architecture, connection pooling & extensions

## Composable, Postgres-native architecture

At the core is a **fully-privileged PostgreSQL** database (you have superuser-level
control: raw SQL, extensions, roles). Around it sit interoperable microservices, each
usable in isolation:
- **PostgREST** — auto-generates a REST API from your schema (the "Data API").
- **postgres-meta** — a Node/TS REST API for table fetching, role assignment, and
  admin query execution (powers the dashboard/CLI).
- **GoTrue** (auth), **Supavisor** (pooler), **Realtime** (Elixir/Phoenix), **Storage**
  (S3-compatible), **Edge Functions** (Deno) — covered in their own references.

The philosophy: expose raw Postgres, don't hide it behind a proprietary abstraction.

## Supavisor connection pooling (critical)

Postgres **forks an OS process per connection** — memory-heavy. Serverless/edge
clients create ephemeral connections that instantly exhaust limits. **Supavisor** (a
multi-tenant Elixir pooler) keeps a pool of hot Postgres connections and triages
clients.

| Mode | Port | Use for | Mechanism |
|---|---|---|---|
| **Session** | 5432 | persistent backends, IPv4-only nets | one Postgres connection dedicated to a client for the whole session; supports **prepared statements**. |
| **Transaction** | 6543 | serverless / edge / many ephemeral clients | **multiplexes** backends; a connection is assigned only for one transaction, then returned to the pool. |

### The transaction-pooling leak pitfall (must know)

In Transaction mode, Supavisor **suppresses automatic session-state resets** for
throughput. So any command that changes **global session state** — e.g.
`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY` — **sticks to the underlying
backend**. When that backend is recycled to another client, the new client
**inherits** the read-only setting → sporadic, untraceable `UPDATE`/`INSERT`
failures.

**Rule:** on port 6543, never set global session state. Use **transaction-scoped**
commands (`BEGIN TRANSACTION READ ONLY`) or bypass the pooler for maintenance scripts
that genuinely need session-level settings.

### Pool sizing

Direct connections are bounded by RAM/CPU; exceeding them evicts `shared_buffers`
cache → disk thrashing. Best practice: dedicate **≤ 80%** of max connections to the
Supavisor pool — or **≤ 40%** if the app leans heavily on the PostgREST Data API — to
preserve headroom for internal Auth and Storage microservices.

## Extension ecosystem (do work in the DB)

Supabase leans on Postgres extensions instead of external services:
- **pg_net** — async HTTP/HTTPS **from SQL**. Unlike synchronous HTTP extensions, it
  delegates the request to a **Postgres background worker**, so external latency or
  provider outages never block the transaction or back up trigger queues. It's the
  foundation for **Database Webhooks** (triggers dispatch JSON payloads of mutated
  rows to external APIs on INSERT/UPDATE/DELETE).
- **pg_cron** — an in-database job scheduler. Combine with pg_net to run recurring
  network jobs (e.g. hit an Edge Function on a schedule) without external cron.
- Plus **pgvector** (AI), **pgmq** (message queue), **pgAudit** (auditing), **FDW**
  (federate external tables) — see their references.

**Pattern:** never call an external API **synchronously** in a write trigger — queue
it (pgmq) and drain asynchronously (pg_cron + pg_net) to keep writes fast and
transactions durable.

## Topic-wise official reference URLs

- Architecture — https://supabase.com/docs/guides/getting-started/architecture
- Database overview — https://supabase.com/docs/guides/database/overview
- Connect to your database (pooling) — https://supabase.com/docs/guides/database/connecting-to-postgres
- Supavisor FAQ — https://supabase.com/docs/guides/troubleshooting/supavisor-faq-YyP5tI
- Read-only-transaction pitfall — https://supabase.com/docs/guides/troubleshooting/resolving-cannot-execute-update-in-a-read-only-transaction-on-transaction-pooler-connections-ef582c
- Extensions — https://supabase.com/docs/guides/database/extensions
- pg_net — https://supabase.com/docs/guides/database/extensions/pg_net
- Database Webhooks — https://supabase.com/docs/guides/database/webhooks
