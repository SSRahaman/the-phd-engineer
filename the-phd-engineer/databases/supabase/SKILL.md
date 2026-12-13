---
name: supabase
description: >-
  Deep, production-grade Supabase expertise — the open-source, PostgreSQL-native
  backend platform. Covers the composable architecture (unabstracted Postgres +
  PostgREST, GoTrue auth, Supavisor pooler, Realtime, Storage, Edge Functions),
  connection pooling (Session vs Transaction mode + pool-leak pitfalls), the
  extension ecosystem (pg_net, pg_cron, pgvector, pgmq, FDW), auth & identity (JWT
  claims, OAuth 2.1/PKCE, SAML SSO, Auth Hooks, rate limits), Row-Level Security
  (initPlan wrapping, SECURITY DEFINER, pgTAP tests), Storage (S3-compatible, RLS
  on storage.objects, folder/prefix pitfalls), Edge Functions (Deno V8 isolates,
  verify_jwt, webhook signatures), AI/vector (pgvector + async embedding pipelines),
  Realtime (Broadcast/Presence/Postgres Changes + WAL, RLS-proxied channel auth),
  backups/PITR, and network governance (restrictions, JIT access, pgAudit). Use
  this whenever a task involves Supabase — schema + RLS design, auth flows, pooling,
  Edge Functions, Realtime, Storage policies, vector/RAG, or deploying/securing a
  Supabase project — even if the user only says "Supabase". For raw PostgreSQL
  engine internals (VACUUM, WAL, planner, indexing) pair with the `postgresql` skill.
---

# Supabase — Postgres-native backend platform

Supabase is **not** a proprietary NoSQL abstraction — it exposes a **full,
unabstracted PostgreSQL** instance and wraps it in composable, open-source
microservices (PostgREST data API, GoTrue auth, Supavisor pooler, Realtime,
Storage, Edge Functions). **Almost every performance/security decision is a Postgres
decision.** Master the Postgres mechanics and the platform follows.

**Companion skill:** for the *engine* underneath (MVCC/VACUUM, WAL, the planner,
index types, TOAST) use the **`postgresql`** skill. This skill is about the Supabase
*platform layer* on top of Postgres.

## When to use this skill

Reach for it when the work touches a **Supabase project**: designing tables + RLS
policies; wiring GoTrue auth (email/OAuth/SAML/MFA), JWTs, and custom claims; picking
Session vs Transaction pooling and sizing the pool; building Edge Functions and
webhooks; Realtime channels (broadcast/presence/postgres-changes); Storage buckets +
access policies; pgvector semantic search / RAG with permissions; backups/PITR;
or locking down the network (restrictions, JIT access, pgAudit). If the task is pure
Postgres tuning with no Supabase services, use `postgresql` directly.

## The mental models that drive everything

1. **The database IS the API.** PostgREST auto-generates a REST API from your schema;
   it sets the request's JWT claims into transaction-local settings and assumes the
   `authenticated`/`anon` Postgres role, then **RLS on every table is the security
   boundary.** No RLS = public data. Design RLS first, not last.
2. **Postgres forks a process per connection — so pool.** Serverless/edge clients
   spawn ephemeral connections that exhaust Postgres fast. Route through
   **Supavisor**: **Session mode (5432)** for persistent apps + prepared statements;
   **Transaction mode (6543)** for serverless (multiplexes; connection released per
   transaction).
3. **Transaction pooling shares backends — never set global session state on 6543.**
   `SET SESSION ...` (e.g. read-only) sticks to the recycled backend and leaks into
   the next client → sporadic, untraceable failures. Use transaction-scoped commands
   (`BEGIN TRANSACTION READ ONLY`) or bypass the pooler for maintenance.
4. **RLS is per-row boolean logic — write it so the planner runs it once.** Wrap
   functions in a scalar subquery — `(select auth.uid()) = user_id` — so the optimizer
   builds an **initPlan** and evaluates once, not per row. For relational checks, wrap
   the lookup in a **`SECURITY DEFINER`** function (bypasses RLS on the joined table)
   and compare with `= ANY(ARRAY(select ...))`.
5. **Push heavy/async work off the write path.** Don't call OpenAI/HTTP synchronously
   in a trigger — it cripples writes. Use **pg_net** (async HTTP from a background
   worker) + **pg_cron** + **pgmq** to queue and process out-of-band.
6. **Everything is auth-proxied through Postgres RLS — even Realtime and Storage.**
   Storage metadata lives in `storage.objects` (RLS applies to files); Realtime
   private-channel auth runs a synthetic RLS-checked transaction against
   `realtime.messages` then `ROLLBACK`s. One security model, everywhere.
7. **Shared Responsibility:** Supabase runs the infra; **you own schema design, index
   performance, query efficiency, and security policies.** Test RLS with pgTAP in CI.

## Rules & defaults that matter in production

- **Enable RLS on every table exposed via the API**, secure-by-default (deny until a
  policy allows). Verify with **pgTAP** tests mocking JWT claims
  (`set local request.jwt.claim.sub = '...'`) in CI on every commit.
- **Pool sizing:** dedicate ≤ **80%** of max connections to the Supavisor pool — or
  **≤ 40%** if you lean on the PostgREST Data API — to leave headroom for internal
  Auth/Storage services.
- **RBAC via a Custom Access Token Auth Hook:** compute the user's role **once at
  login**, embed it as a `user_role` JWT claim, then read `auth.jwt() ->> 'user_role'`
  in policies — no per-request `JOIN`. Lock the hook function down to
  `supabase_auth_admin` only.
- **PITR** for mission-critical projects (WAL archiving); use **"Restore to a New
  Project"** to verify a restore before rerouting traffic. Physical WAL backups
  replaced legacy `pg_dump` for DR.
- **Edge Functions:** `verify_jwt = true` for user calls (gateway validates the JWT);
  `verify_jwt = false` for third-party **webhooks** (you verify the provider
  signature yourself, `auth: 'none'`).
- **Network:** apply **Network Restrictions** (CIDR allow-list, IPv4 **and** IPv6);
  use **JIT temporary access** instead of static DB passwords; enable **pgAudit**
  selectively (a dedicated auditor role) — pervasive auditing kills IOPS.

## Workflow

1. **Schema + RLS first.** Model tables, then write & test RLS
   (`references/row-level-security.md`).
2. **Auth.** Choose providers, shape JWT claims, add Auth Hooks for RBAC/MFA
   (`references/auth-and-identity.md`).
3. **Connect right.** Session vs Transaction pooling, sizing, avoid session-state
   leaks (`references/architecture-and-connections.md`).
4. **Extend in-DB.** pg_net/pg_cron/pgmq for async; pgvector for AI
   (`references/architecture-and-connections.md` + `references/ai-and-vectors.md`).
5. **Compute + storage.** Edge Functions (JWT vs webhook signatures), Storage RLS +
   folder-hierarchy pattern (`references/edge-functions.md` + `references/storage.md`).
6. **Realtime.** Broadcast/Presence/Postgres-Changes + RLS channel auth + payload
   limits (`references/realtime.md`).
7. **Harden + operate.** Backups/PITR, network restrictions, JIT, pgAudit
   (`references/operations-and-security.md`).

## Reference map — read the one you need

| File | Covers |
|---|---|
| `references/architecture-and-connections.md` | Composable architecture, postgres-meta, **Supavisor** Session/Transaction pooling + pool-leak pitfall + sizing, extensions (pg_net async HTTP, pg_cron, webhooks). |
| `references/auth-and-identity.md` | GoTrue, JWT claims (`sub`/`role`/`aal`/`aud`), OAuth 2.1/PKCE + OIDC, SAML SSO + attribute→app_metadata, Auth Hooks (Custom Access Token / RBAC), rate limits + IP forwarding. |
| `references/row-level-security.md` | PostgREST role assumption, initPlan wrapping, SECURITY DEFINER for relational checks, pgTAP testing in CI. |
| `references/storage.md` | S3-compatible Storage, RLS on `storage.objects`, helper functions, operation filters, folder/prefix limitations + relational-hierarchy pattern, RPC pagination. |
| `references/edge-functions.md` | Deno V8 isolates, ESZip/global gateway, `verify_jwt` user vs webhook flows, signature verification, scheduling. |
| `references/realtime.md` | Elixir/Phoenix cluster, Broadcast/Presence(CRDT)/Postgres-Changes(WAL), RLS-proxied channel authorization, payload limits. |
| `references/ai-and-vectors.md` | pgvector columns + HNSW/IVFFlat, RPC match functions, async embedding pipeline (pgmq+pg_net+pg_cron), RAG with RLS + FDW. |
| `references/operations-and-security.md` | Backups/PITR + clone-to-new-project, network restrictions, JIT access, pgAudit selective auditing, connection logging, shared-responsibility. |

Each reference ends with the official **supabase.com/docs** URL index for its
topics. Confirm project specifics (plan, region, IPv4/IPv6) for anything
network- or quota-sensitive.
