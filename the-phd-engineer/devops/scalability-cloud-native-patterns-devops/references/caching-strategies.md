# Caching strategies — layers, patterns, invalidation, stampede, Redis/Valkey

Caching trades **freshness and complexity for latency and load relief**. The
whole discipline is: cache as close to the reader as correctness allows, give
every entry a bounded lifetime, and have an explicit answer for *how it becomes
wrong* (invalidation) and *what happens when a hot entry expires* (stampede).

## Contents
- Cache layers (edge → distributed → local)
- Read/write patterns (cache-aside, read/write-through, write-behind)
- Cache-aside in code (Redis/Valkey) + the write path
- TTL, jitter, negative caching, key design
- Stampede / thundering-herd mitigation (single-flight, XFetch)
- Redis/Valkey operations: eviction, hot keys, cluster, persistence
- CDN edge caching
- Pitfalls

## Cache layers

| Layer | Lives where | Good for | Watch out |
|---|---|---|---|
| **Browser / client** | user device | static assets, per-user data | you can't invalidate it — version URLs |
| **CDN edge** | POPs worldwide | static + cacheable GETs, images, API GETs | cache-key must exclude auth; purge lag |
| **Reverse-proxy / gateway** | your edge | full-response cache, micro-cache | vary on the right headers |
| **Distributed cache** (Redis/Valkey/Memcached) | your network | shared objects, sessions, computed results | network hop; single hot key becomes a bottleneck |
| **Local / in-process (L1)** | app RAM | ultra-hot tiny keys, config | per-instance, can go stale independently |
| **DB buffer pool** | the database | working set of pages | not yours to manage, but size it |

A common high-scale layout is **L1 (in-process, tiny TTL) + L2 (Redis)**: L1
absorbs the hottest keys and shields Redis from a single-key hot spot; L2 is the
shared source of truth. Keep L1 TTL short (seconds) so staleness is bounded.

## Read/write patterns

- **Cache-aside (lazy loading)** — application owns the cache. Read: check
  cache, on miss load DB and populate. Write: update DB, then **invalidate** the
  key. Default choice; cache only holds what's actually read; resilient to cache
  outages. Downside: first read after a write is a miss.
- **Read-through** — cache library loads from DB on miss (app talks only to the
  cache). Cleaner code; couples you to a cache that understands your store.
- **Write-through** — write goes to cache *and* DB synchronously. Cache is always
  warm and consistent; every write pays cache + DB latency.
- **Write-behind (write-back)** — write to cache, flush to DB asynchronously.
  Fast writes and write coalescing; **you can lose writes on a crash** and
  reads-from-DB see stale data. Only with a durable cache and a tolerance for
  loss.

**Update or invalidate on write?** Prefer **invalidate (delete)** over
update-in-place. Writing the new value into the cache races with concurrent
readers and other writers and can leave a permanently stale entry (the classic
"set the old value just after someone deleted it" race). Deleting is safe: the
next read repopulates from the DB.

## Cache-aside in code (Redis / Valkey, redis-py)

```python
import json, random, redis

r = redis.Redis(host="cache", port=6379, socket_timeout=0.2)  # ALWAYS time out
TTL = 300  # base seconds

def get_user(uid: int) -> dict | None:
    key = f"user:{uid}"
    hit = r.get(key)
    if hit is not None:
        return None if hit == b"\x00" else json.loads(hit)   # honor negative cache
    row = db.query_one("SELECT id, name, email FROM users WHERE id=%s", uid)
    if row is None:
        r.set(key, b"\x00", ex=30)          # negative cache: short TTL, stops miss storms
        return None
    # jittered TTL so a batch of keys created together don't all expire at once
    r.set(key, json.dumps(row), ex=TTL + random.randint(0, TTL // 5))
    return row

def update_user(uid: int, patch: dict) -> None:
    db.execute("UPDATE users SET ... WHERE id=%s", uid)   # source of truth first
    r.delete(f"user:{uid}")                               # then invalidate (not set)
```

Two non-negotiables shown above: a **socket timeout** (a cache must never be able
to hang a request — treat a slow cache as a miss) and **jittered TTL**.

## TTL, key design, negative caching

- **Every key gets a TTL.** An un-expiring cache is a memory leak and a
  consistency bug waiting to happen. Set TTL from how stale the data may be.
- **Jitter the TTL** (`ttl + rand(0, ttl/5)`) so keys populated in a burst don't
  expire in a synchronized wave (the root of many stampedes).
- **Negative caching**: cache "not found" with a short TTL so repeated lookups
  for missing/invalid IDs don't hammer the DB (a common scraping/abuse vector).
- **Key naming**: stable, namespaced, versioned — `v2:user:42:profile`. Bump the
  version prefix to invalidate an entire class instantly. Never put unbounded
  user input directly in keys without hashing (memory blow-up + injection of
  control chars).

## Stampede / thundering herd

When a **hot key** expires, every concurrent request misses simultaneously and
stampedes the origin DB — which then slows, which lengthens the miss window,
which admits more stampede. Three complementary defenses:

**1. Jittered TTL** (above) — spreads expiries so they don't align.

**2. Single-flight / request coalescing** — only one caller recomputes; the rest
wait or serve stale. Implement with a short-lived lock:

```python
def get_with_lock(key, loader, ttl=300, lock_ttl=10):
    val = r.get(key)
    if val is not None:
        return json.loads(val)
    lock = f"lock:{key}"
    if r.set(lock, b"1", nx=True, ex=lock_ttl):     # I won the right to recompute
        try:
            data = loader()
            r.set(key, json.dumps(data), ex=ttl + random.randint(0, ttl // 5))
            return data
        finally:
            r.delete(lock)
    else:                                            # someone else is loading
        time.sleep(0.05)                             # brief wait, then retry/serve-stale
        return get_with_lock(key, loader, ttl, lock_ttl)
```

**3. Probabilistic early expiration (XFetch)** — before the key actually
expires, each reader *probabilistically* volunteers to recompute early, with
probability rising as expiry nears. This means one reader typically refreshes the
value *while the old one is still being served*, so no synchronized cliff. From
Vattani et al., "Optimal Probabilistic Cache Stampede Prevention":

```python
import math, random, time

def xfetch_should_recompute(delta, ttl_remaining, beta=1.0):
    # delta = measured cost (seconds) to recompute the value
    # recompute early if: delta * beta * -ln(rand) >= ttl_remaining
    return delta * beta * -math.log(random.random()) >= ttl_remaining
```

Store `delta` (last recompute cost) and the absolute expiry alongside the value;
on read, if `xfetch_should_recompute(...)` fires, refresh in the background and
still return the current value. Raising `beta` recomputes earlier/more eagerly.

## Redis / Valkey operations

- **Eviction policy** (`maxmemory` + `maxmemory-policy`): a cache should evict,
  not error. Use **`allkeys-lru`** (or `allkeys-lfu` for skewed popularity) for a
  pure cache; **`volatile-ttl`/`volatile-lru`** if the instance mixes cache and
  must-keep keys. `noeviction` (the default) turns a full cache into write errors
  — wrong for a cache.
- **Hot key** (one key = huge share of traffic, e.g. a celebrity/trending
  object): a single Redis shard owns each key, so a hot key pins one CPU. Fix
  with an **L1 in-process cache** in front, **read replicas** for that key, or
  **key-splitting** (`obj:{id}:{0..N}` copies chosen at random on read).
- **Redis Cluster** shards the keyspace into **16384 hash slots** by
  `CRC16(key) mod 16384`. Multi-key ops must land in the same slot — use **hash
  tags** `{user42}:profile`, `{user42}:sessions` to co-locate. Clients must
  follow `MOVED`/`ASK` redirects (any maintained client does).
- **Pipelining / MGET** to amortize round-trips; a chatty cache (one RTT per key
  in a loop) is often slower than the DB it fronts.
- **Persistence**: a pure cache can run RDB-only or diskless — losing the cache
  is survivable (cold start repopulates). Don't pay AOF fsync overhead for data
  you can recompute. If Redis is *also* your source of truth (sessions, queues),
  then AOF `everysec` + replication is warranted.
- **Managed choice**: for new clusters, **Valkey** (Linux Foundation, BSD) is the
  license-clean drop-in; ElastiCache/MemoryDB and most clouds offer it. Redis 8
  is fine but AGPLv3/source-available — check your legal posture.

## CDN edge caching

- Cache static assets aggressively with **content-hashed filenames**
  (`app.9f2c.js`) + `Cache-Control: public, max-age=31536000, immutable`; change
  the hash to "invalidate".
- Cacheable API GETs: `Cache-Control: public, s-maxage=60,
  stale-while-revalidate=300` lets the CDN serve slightly stale data while
  refreshing — a built-in stampede guard at the edge.
- **Never cache authenticated responses at a shared edge** unless the cache key
  includes the identity; `Vary: Authorization` or route per-user traffic around
  the edge cache. Getting this wrong leaks one user's data to another.
- Purge is eventually consistent across POPs; design for `max-age` expiry, treat
  explicit purge as best-effort.

## Pitfalls

- **No TTL** → stale forever + memory leak.
- **Update-in-place on write** → lost-update races; delete instead.
- **No socket timeout on the cache client** → a slow cache hangs every request
  (the cache becomes a availability risk instead of a relief).
- **Unjittered TTL + hot key** → synchronized-expiry stampede.
- **`noeviction` on a cache** → writes start failing when full.
- **Caching auth-varying data at a shared CDN without keying on identity** →
  cross-user data leak.
- **Treating Redis as durable by default** → it isn't unless you configure AOF +
  replication; a pure cache shouldn't, a source-of-truth store must.

### Sources
- AWS — [Caching best practices](https://aws.amazon.com/caching/best-practices/)
- Redis — [Client-side caching](https://redis.io/docs/latest/develop/reference/client-side-caching/), [Eviction](https://redis.io/docs/latest/develop/reference/eviction/)
- Valkey — [valkey.io](https://valkey.io/)
- Vattani, Chierichetti, Lowenstein — [Optimal Probabilistic Cache Stampede Prevention (VLDB)](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf)
- MDN — [HTTP caching / Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching)
