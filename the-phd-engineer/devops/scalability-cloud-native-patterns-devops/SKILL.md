---
name: scalability-cloud-native-patterns-devops
description: >-
  Design and review systems that serve millions of concurrent users — the
  scalability and cloud-native patterns behind horizontal scaling, caching,
  queues, sharding, and resilience. Covers the scale cube, statelessness and the
  12-factor app, multi-layer caching (CDN, cache-aside vs read/write-through/
  write-behind, TTL invalidation, Redis/Valkey/Memcached, stampede mitigation,
  hot keys), async queues (Kafka, RabbitMQ, SQS, Pub/Sub, at-least-once vs
  exactly-once, idempotency, transactional outbox, dead-letter, backpressure,
  consumer groups, partitioning), database scaling (replicas, replication lag,
  range/hash/directory sharding, partitioning, PgBouncer pooling, N+1), CQRS,
  event sourcing, consistency (CAP/PACELC, eventual, sagas), resilience (circuit
  breaker, bulkhead, retries with exponential backoff plus full jitter,
  token-bucket rate limiting, timeouts, load shedding, graceful degradation),
  and microservices decomposition (DDD bounded contexts, strangler fig, API
  gateway, distributed-monolith pitfalls). Use this whenever you scale a
  service, add a cache or queue, shard or pool a database, harden against
  cascading failures, or split a monolith — even when the user only says "make
  it scale" or "it falls over under traffic". Part of the **DevOps skills
  collection** (its name ends in `-devops`) — when the user asks to "load all
  devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

# Scalability & cloud-native patterns — caching, queues, sharding, resilience, CQRS

Scaling is not a feature you add; it is the set of properties that let a system
absorb more load by adding hardware instead of rewriting. Two ideas generate
almost everything here: **push state out of the request path** (stateless
compute + externalized session/cache/queue/DB) so you can run N identical copies
behind a load balancer, and **decouple in time and in consistency** (async
queues, replicas, caches, CQRS) so a slow or failed dependency degrades one path
instead of toppling the whole system. Every pattern below is a specific way to
buy throughput or availability by trading away immediacy, strong consistency, or
simplicity — the engineering is knowing *which* trade you are making and where
it bites.

## Current snapshot (verified 2026-07-17 — refresh monthly)

| Area | Fact to know now | Why it matters |
|---|---|---|
| **Redis / Valkey** | Redis 8 (GA May 2025) returned to open source under **AGPLv3**, tri-licensed AGPLv3 / RSALv2 / SSPLv1. **Valkey** is the Linux Foundation **BSD** fork (drop-in, no copyleft). | For new deploys at cloud/managed scale, **Valkey** avoids AGPL/source-available terms; API is compatible. Verify current patch level. |
| **Kafka 4.0** (Mar 2025) | **KRaft-only** — ZooKeeper support fully **removed**. Adds **share groups / queues** (KIP-932, early access) for queue-like consumption. | New clusters must run KRaft; upgrades require metadata ≥ 3.3 before jumping to 4.x. |
| **RabbitMQ 4.x** | **Classic mirrored queues removed**. **Quorum queues** (Raft) are the replicated default; **Khepri** metadata store maturing (default targeted 4.2). | Use quorum queues for durability; migrate any `ha-mode` policies — they now no-op. |
| **PgBouncer 1.25.2** (May 2026) | Security fixes (CVE-2025-12819 patched in 1.25.1). **Transaction pooling** is the scaling mode; **named prepared statements** work in transaction mode since 1.21 (`max_prepared_statements`). | Keep pgbouncer patched (it terminates auth); transaction mode multiplexes thousands of clients onto a small server pool. |
| **Retries** | **Full jitter** (`sleep = rand(0, min(cap, base·2^n))`) is the canonical AWS default; decorrelated jitter is the alternative. | Constant or additive backoff synchronizes clients into retry storms. See `references/resilience-patterns.md`. |
| **Resilience libs** | **Resilience4j** (JVM) and **Polly** (.NET) are the maintained choices. **Netflix Hystrix is in maintenance since 2018** — don't start new work on it. | Pick a library that composes breaker + bulkhead + retry + timeout with metrics. |

## Scaling axes & statelessness (start here)

- **Vertical (scale up)** — bigger box. Simple, zero code change, one failure
  domain, hard ceiling, exponential $/unit. Use it to buy time, not as the plan.
- **Horizontal (scale out)** — more boxes behind a load balancer. The default
  for cloud-native; requires **stateless** compute.
- **The scale cube** (from *The Art of Scalability*): **X** = clone identical
  instances (horizontal duplication); **Y** = split by function/service
  (microservices); **Z** = split by data (sharding, per-tenant/per-region).
  Real systems combine all three.
- **Statelessness / 12-factor**: keep no per-client state in the process —
  externalize sessions to Redis/JWT, config to **env vars** (never baked into
  the image), files to object storage. Treat backing services as **attached
  resources** (swap by URL). Processes are **disposable** (fast start, graceful
  SIGTERM drain). **Sticky sessions are a scaling smell**: they pin users to
  nodes, defeat even load spread, and lose state on deploy/failure — externalize
  instead. The full 12 factors and where each bites → the decomposition
  reference.

## Caching — the highest-leverage lever (and the sharpest edge)

Cache close to the reader and invalidate deliberately. Layers, from client out:
browser → **CDN edge** → API/response cache → **distributed cache (Redis/Valkey/
Memcached)** → DB buffer pool. Core decisions:

- **Cache-aside** (lazy) is the default: app reads cache, on miss loads DB and
  populates. **Read-through/write-through** put the cache inline (consistency,
  higher write latency); **write-behind** buffers writes async (fast, risks loss
  on crash). Pick per durability need.
- **Invalidation is the hard part.** Prefer short **TTL + jitter** plus explicit
  delete-on-write over trying to keep cache and DB perfectly in sync. Cache the
  *absence* of data too (negative caching) to stop miss storms on non-existent
  keys.
- **Stampede / thundering herd**: when a hot key expires, thousands of concurrent
  misses hit the DB at once. Mitigate with **jittered TTL**, **request
  coalescing / single-flight** (one loader, others wait), and **probabilistic
  early expiration (XFetch)**. Copy-pasteable code, Redis eviction policies, hot-
  key and Redis-Cluster handling → `references/caching-strategies.md`.

## Async processing & message queues — decouple in time

Move slow, spiky, or failure-prone work (email, thumbnails, fan-out, third-party
calls) off the request path onto a broker. The three things people get wrong:

- **Delivery semantics.** **At-least-once is the realistic default** — so
  **consumers must be idempotent** (dedup key + upsert). True end-to-end
  exactly-once is a distributed-systems unicorn; Kafka offers exactly-once
  *within Kafka* (idempotent producer + transactions), SQS FIFO offers
  dedup within a 5-minute window.
- **The dual-write problem.** Never write your DB and publish to the broker as
  two independent steps — a crash between them loses or invents events. Use the
  **transactional outbox**: insert the event in the *same DB transaction*, then a
  relay/CDC (Debezium) publishes it. Table DDL + relay → the messaging reference.
- **Ordering, backpressure, DLQ.** Order holds only within a **partition/key**;
  choose the partition key to co-locate related events. Bound consumer prefetch
  so a fast producer can't OOM a slow consumer (**backpressure**). Route poison
  messages to a **dead-letter queue** after N attempts — never block the
  partition. Broker-by-broker config (Kafka/RabbitMQ/SQS) →
  `references/async-messaging-queues.md`.

## Database scaling — the usual bottleneck

The DB is where scaling stops being easy. Escalation ladder:

1. **Indexes + kill N+1** before anything exotic. One join or batched `IN (…)`
   beats 500 round-trips.
2. **Connection pooling.** App connections are cheap; Postgres backends are not
   (each is a process, ~5–10 MB + planner memory). Front the DB with **PgBouncer
   in transaction mode** to multiplex thousands of clients onto ~25 server
   connections. Config → `references/database-scaling-sharding.md`.
3. **Read replicas** for read-heavy loads — but they are **asynchronous**, so
   **replication lag** breaks read-your-writes. Route a user's post-write reads
   to the primary (or wait for the replica's LSN).
4. **Partitioning** (one DB, table split by range/hash/list) — smaller indexes,
   cheap old-data drop, before you shard.
5. **Sharding** (data split across independent DBs) is the last resort:
   **range** (scan-friendly, hotspot-prone), **hash** (even, no range scans),
   **directory** (flexible, extra lookup). Shard-key choice is nearly
   irreversible; hot shards and resharding are the pain. Tradeoff table + Citus/
   Vitess notes → the sharding reference.

## Consistency, CQRS & event sourcing

- **CAP** says: during a network **partition** you choose **consistency or
  availability**, not both. **PACELC** adds the common case: *else* (no
  partition) you trade **latency vs consistency**. Most scaled systems pick
  **AP + eventual consistency** and design around it with idempotency and
  reconciliation.
- **CQRS** separates the **write model** (normalized, command side) from the
  **read model** (denormalized, query side), often in different stores, synced by
  events. The canonical example is **Bank of Anthos**: the write-heavy
  `ledger-writer` is physically separated from the read-heavy `balance-reader` /
  `transaction-history`. It buys independent scaling at the cost of **eventual
  consistency between sides** — don't reach for it on simple CRUD.
- **Sagas** replace distributed 2PC: a business transaction becomes a sequence of
  local transactions with **compensating actions** to undo on failure, via
  **orchestration** (central coordinator) or **choreography** (event reactions).
  Deep dive + when-not-to-use → `references/microservices-decomposition-cqrs.md`.

## Resilience — assume every dependency will fail

At scale, partial failure is the steady state; the goal is to fail **fast,
isolated, and recoverably** instead of cascading.

- **Timeouts everywhere** (no unbounded waits) with a **deadline budget**
  propagated down the call chain — a downstream retry must fit the remaining
  budget.
- **Retries with exponential backoff + full jitter** — and a **retry budget** so
  retries can't amplify an outage. Retry only idempotent, retryable failures.
- **Circuit breaker** (closed → open → half-open) short-circuits a failing
  dependency so callers fail fast instead of piling up.
- **Bulkhead** isolates resource pools per dependency so one saturating call
  can't exhaust all threads/connections.
- **Rate limiting** (token bucket) and **load shedding** protect goodput under
  overload; **graceful degradation** serves a reduced answer (stale cache, no
  recommendations) instead of an error. Code for all of these →
  `references/resilience-patterns.md`.

## Microservices decomposition — split by domain, not by layer

Split along **DDD bounded contexts** (business capabilities), give each service
its **own datastore**, and communicate async where you can. Migrate a monolith
with the **strangler fig**: front it with a proxy/gateway and peel off one
capability at a time until the monolith is gone. The failure mode to fear is the
**distributed monolith** — services so coupled (synchronous call chains, shared
DB, lock-step deploys) that you pay distribution's cost with none of its
benefits. Boundaries, gateway, and anti-patterns → the decomposition reference.

## Production checklist / pitfalls (the ones that actually bite)

- **Sticky sessions / in-process state** — breaks horizontal scaling and loses
  data on deploy. Externalize sessions.
- **Cache with no jitter and no stampede guard** — a synchronized expiry becomes
  a self-inflicted DDoS on your DB.
- **Dual write (DB + broker)** — silently drops or invents events. Use the
  outbox.
- **Non-idempotent consumers on at-least-once queues** — duplicates corrupt
  data. Dedup on a business key.
- **No connection pooler** — a traffic spike opens thousands of Postgres
  backends and the DB falls over from memory, not query load.
- **Reading your own writes off a replica** — replication lag shows users stale
  data. Route critical reads to primary.
- **Retries without jitter or a budget** — turns a blip into a retry storm and a
  thundering herd on recovery.
- **Missing timeouts** — one hung dependency exhausts every thread and the whole
  service hangs (cascading failure).
- **Choosing a bad shard key** — hot shards and near-impossible resharding.
  Model access patterns first; sharding is close to irreversible.
- **CQRS/event sourcing on simple CRUD** — you inherit eventual consistency and
  event-versioning pain for no scaling benefit.
- **Synchronous request chains across services** — one slow hop multiplies
  latency and couples availability; the distributed monolith.
- **Unbounded queues / no backpressure / no DLQ** — a slow consumer OOMs, and a
  poison message blocks the partition forever.

## Reference index

| Read this | When |
|---|---|
| `references/caching-strategies.md` | Adding/tuning a cache; cache-aside vs write-through; TTL/invalidation; stampede, hot keys, Redis/Valkey eviction, Redis Cluster. |
| `references/async-messaging-queues.md` | Introducing a broker; delivery semantics; idempotency; **outbox**; DLQ; backpressure; ordering; Kafka/RabbitMQ/SQS specifics. |
| `references/database-scaling-sharding.md` | Read replicas + lag; **PgBouncer** pooling; partitioning; **sharding** strategies + shard-key choice + resharding; N+1. |
| `references/resilience-patterns.md` | Circuit breaker, bulkhead, **retries + jitter**, retry budgets, token-bucket rate limiting, timeouts/deadlines, load shedding, degradation. |
| `references/microservices-decomposition-cqrs.md` | DDD boundaries, strangler fig, API gateway, **CQRS/event sourcing**, **sagas**, consistency, avoiding the distributed monolith. |

Pair with the `postgresql` / `mariadb-best-practices` / `mongodb` skills for the
storage layer, `nodejs` for the runtime, and `chromadb` when the read model is a
vector store.
