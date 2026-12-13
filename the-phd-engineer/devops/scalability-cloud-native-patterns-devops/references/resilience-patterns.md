# Resilience patterns — circuit breaker, bulkhead, retries, rate limiting, timeouts

Failure at scale is not exceptional — it is the steady state. Networks
partition, dependencies slow down, instances crash mid-request. Resilience
patterns don't prevent failure; they contain it, so one dependency's bad day
degrades one code path instead of cascading through every thread in the
fleet. The patterns below compose: a timeout bounds a single call, a retry
recovers from a blip (safely, with jitter), a circuit breaker stops retrying a
dependency that's actually down, a bulkhead keeps one saturated dependency
from starving the others, and rate limiting plus load shedding protect your
own service from being the next thing that falls over. Get the composition
order and the failure-mode assumptions right and the system fails **narrow
and fast** instead of **wide and slow**.

## Contents
- Timeouts & deadline budgets
- Retries: exponential backoff with full jitter
- Circuit breaker (state machine)
- Bulkhead
- Rate limiting (token bucket)
- Load shedding
- Graceful degradation
- Composing policies: order and why
- Resilience4j vs Polly quick reference
- Pitfalls

## Timeouts & deadline budgets

- **Every network call gets a timeout — no unbounded waits.** A call without
  one ties up a thread/connection until the OS gives up (minutes), and under
  load that's how one slow dependency exhausts every thread in the fleet
  (cascading failure). Set **connect** and **read/write** timeouts
  separately — a slow handshake and a slow response body are different
  failure modes:

```python
import requests
requests.get(url, timeout=(0.5, 2.0))   # (connect, read) seconds — never omit
```

- **Propagate a deadline budget, don't reset a fresh timeout per hop.** A
  request that enters with a 3s budget and spends 800ms in service A should
  hand service B a **2.2s** deadline, not a fresh 3s — otherwise a chain of
  "generous" per-hop timeouts adds up to far more latency than the caller
  will wait for, and downstream work continues after the caller has already
  given up. gRPC does this automatically: passing the inbound `context`
  through propagates the remaining deadline as the `grpc-timeout` header on
  every outbound call.

```go
// Go: derive each downstream call's timeout from the remaining budget, not a constant
ctx, cancel := context.WithTimeout(parentCtx, remaining)
defer cancel()
resp, err := client.Do(req.WithContext(ctx))
```

- Size timeouts from **measured P99 latency**, not guesses — too tight aborts
  healthy slow calls (and triggers needless retries); too loose lets threads
  pile up long before the timeout fires.

## Retries: exponential backoff with full jitter

Retry only **transient, retryable** failures (timeouts, 503s, connection
resets) on **idempotent** operations — retrying a non-idempotent write
without an idempotency key duplicates the side effect (the same problem the
idempotent-consumer pattern in `references/async-messaging-queues.md`
solves).

Naive retry — fixed delay, or even plain exponential backoff with no
randomness — **synchronizes clients**: everyone who failed at the same moment
retries at the same moment, turning a blip into a thundering-herd retry storm
against the system that just recovered. **Full jitter** (AWS's default
recommendation) fixes this by randomizing the *entire* sleep window, not just
adding noise to a fixed value:

```python
import random, time

def full_jitter_backoff(attempt: int, base: float = 0.1, cap: float = 20.0) -> float:
    """AWS 'full jitter': sleep = random_between(0, min(cap, base * 2**attempt))."""
    return random.uniform(0, min(cap, base * (2 ** attempt)))

def call_with_retry(fn, max_attempts=5, retryable=(TimeoutError, ConnectionError)):
    for attempt in range(max_attempts):
        try:
            return fn()
        except retryable:
            if attempt == max_attempts - 1:
                raise
            time.sleep(full_jitter_backoff(attempt))
```

The alternative, **decorrelated jitter**, grows the *next* delay off the
*previous* one instead of off the attempt count — competitive with full
jitter, slightly higher average delay, no shared attempt counter needed:

```python
def decorrelated_jitter(prev_sleep: float, base: float = 0.1, cap: float = 20.0) -> float:
    return min(cap, random.uniform(base, prev_sleep * 3))
```

**Resilience4j (Java):**
```java
RetryConfig retryConfig = RetryConfig.custom()
    .maxAttempts(5)
    .intervalFunction(IntervalFunction.ofExponentialRandomBackoff(
        100,   // base interval, ms
        2.0,   // multiplier
        0.5))  // randomization factor — jitters around the exponential value
    .retryExceptions(IOException.class, TimeoutException.class)
    .build();
Retry retry = Retry.of("paymentsService", retryConfig);
```
`ofExponentialRandomBackoff` randomizes *around* the computed interval
(equal-jitter-style) rather than the full `[0, interval]` range — for
textbook full jitter, supply a custom `IntervalFunction`.

**Polly (.NET, v8 pipeline)** has jitter built in via `UseJitter`:
```csharp
var pipeline = new ResiliencePipelineBuilder()
    .AddRetry(new RetryStrategyOptions
    {
        MaxRetryAttempts = 5,
        BackoffType = DelayBackoffType.Exponential,
        UseJitter = true,                  // avoids synchronized retries
        Delay = TimeSpan.FromMilliseconds(200),
        ShouldHandle = new PredicateBuilder().Handle<HttpRequestException>()
    })
    .Build();
```

**Retry budgets.** Unbounded retries amplify an outage: if 10% of calls are
failing and every failure retries 3x, you've turned 10% load into 30%+ load
on an already-struggling dependency. Cap total retry volume as a **fraction
of original traffic** (Envoy's `retry_budget.budget_percent`, default 20%,
plus a `min_retry_concurrency` floor) — once the budget's spent, fail fast
instead of retrying.

## Circuit breaker

A circuit breaker tracks a dependency's recent success/failure rate and, once
it's clearly unhealthy, **stops calling it** for a while — protecting both
the struggling dependency (no added load while it recovers) and the caller
(fail fast instead of piling up threads on a timeout). Three states:

| State | Behavior | Exits to |
|---|---|---|
| **CLOSED** | Calls pass through normally; the breaker tallies outcomes over a sliding window (count- or time-based). | → **OPEN** once the failure/slow-call rate crosses `failureRateThreshold`, after at least `minimumNumberOfCalls` samples. |
| **OPEN** | Every call fails immediately — a fast, cheap local exception, no network call is made. | → **HALF_OPEN** automatically once `waitDurationInOpenState` elapses. |
| **HALF_OPEN** | A limited number of **trial calls** (`permittedNumberOfCallsInHalfOpenState`) are let through to probe recovery; everything else still fails fast. | → **CLOSED** if the trial success rate clears the threshold; → **OPEN** again (timer resets) if trials still fail. |

`CLOSED → OPEN → HALF_OPEN → CLOSED` is the happy path; `HALF_OPEN → OPEN` is
the "still down" path that restarts the wait timer.

**Resilience4j (Java):**
```java
CircuitBreakerConfig config = CircuitBreakerConfig.custom()
    .failureRateThreshold(50)                          // % failing calls to trip
    .slowCallRateThreshold(80)                          // % calls slower than the line below
    .slowCallDurationThreshold(Duration.ofSeconds(2))
    .slidingWindowType(SlidingWindowType.COUNT_BASED)
    .slidingWindowSize(100)
    .minimumNumberOfCalls(20)                           // don't judge on a tiny sample
    .waitDurationInOpenState(Duration.ofSeconds(30))
    .permittedNumberOfCallsInHalfOpenState(5)
    .build();
CircuitBreaker cb = CircuitBreakerRegistry.of(config).circuitBreaker("paymentsService");

String result = Try.ofSupplier(CircuitBreaker.decorateSupplier(cb, () -> paymentClient.charge(req)))
    .recover(CallNotPermittedException.class, e -> "declined-fallback")
    .get();
```

**Polly (.NET, v8 pipeline):**
```csharp
var pipeline = new ResiliencePipelineBuilder()
    .AddCircuitBreaker(new CircuitBreakerStrategyOptions
    {
        FailureRatio = 0.5,
        SamplingDuration = TimeSpan.FromSeconds(30),
        MinimumThroughput = 20,
        BreakDuration = TimeSpan.FromSeconds(30),
        ShouldHandle = new PredicateBuilder().Handle<HttpRequestException>()
    })
    .Build();
```

Sizing notes: too-short `waitDurationInOpenState` means the breaker keeps
probing a dependency that hasn't actually recovered (flapping); too-long
means failing fast for longer than necessary after recovery.
`slowCallRateThreshold` matters as much as failure rate — a dependency
returning 200s at 30s latency is just as broken as one returning 500s.

## Bulkhead

Named for ship-hull compartments: a leak in one doesn't sink the ship. A
bulkhead **isolates the resource pool** (threads, connections, concurrent
calls) used by one dependency so a saturated or slow dependency can't starve
the threads or connections other dependencies need. Skip it and a shared pool
means one slow downstream call eventually occupies every thread — the
"missing timeouts" cascading-failure pitfall, caused by resource *sharing*
rather than a missing timeout.

Two flavors:
- **Semaphore isolation** — cap concurrent calls with a counter; cheap, no
  extra threads, the caller's own thread blocks/fails on rejection.
- **Thread-pool isolation** — route calls to a dependency through their own
  dedicated pool; a stuck dependency fills *its* pool and queue, leaving every
  other pool untouched. Costs more (context switches, more pools to size),
  buys true isolation even from a dependency that hangs indefinitely.

```java
// Semaphore bulkhead — fail fast at the concurrency cap, don't queue
Bulkhead bulkhead = Bulkhead.of("inventoryService", BulkheadConfig.custom()
    .maxConcurrentCalls(25)
    .maxWaitDuration(Duration.ZERO)
    .build());

// Thread-pool bulkhead — separate pool + bounded queue per dependency
ThreadPoolBulkhead tpBulkhead = ThreadPoolBulkhead.of("reportingService",
    ThreadPoolBulkheadConfig.custom()
        .coreThreadPoolSize(10)
        .maxThreadPoolSize(20)
        .queueCapacity(50)
        .build());
```

Size the bulkhead **below** total pool capacity — one capped at the same size
as the shared pool isolates nothing.

## Rate limiting (token bucket)

A **token bucket** holds up to `capacity` tokens, refilled continuously at
`rate` tokens/sec; each request consumes a token (or several, for a
weighted-cost request) and is allowed only if enough tokens exist. It's the
standard choice because, unlike a fixed-window counter, it has no
boundary-doubling problem (bursts either side of a window edge summing to 2x
the nominal rate), and unlike a strict leaky bucket, it **permits bursts** up
to `capacity` instead of forcing a perfectly constant output rate.

```python
import time, threading

class TokenBucket:
    def __init__(self, rate: float, capacity: int):
        self.rate, self.capacity = rate, capacity
        self.tokens, self.last = capacity, time.monotonic()
        self.lock = threading.Lock()

    def allow(self, cost: int = 1) -> bool:
        with self.lock:
            now = time.monotonic()
            self.tokens = min(self.capacity, self.tokens + (now - self.last) * self.rate)
            self.last = now
            if self.tokens >= cost:
                self.tokens -= cost
                return True
            return False
```

**Distributed limiter (Redis, atomic via Lua)** — needed the moment more than
one instance enforces the same limit:
```lua
-- KEYS[1] = bucket key; ARGV = rate, capacity, now, cost
local last   = tonumber(redis.call("HGET", KEYS[1], "ts"))     or tonumber(ARGV[3])
local tokens = tonumber(redis.call("HGET", KEYS[1], "tokens")) or tonumber(ARGV[2])
tokens = math.min(tonumber(ARGV[2]), tokens + (tonumber(ARGV[3]) - last) * tonumber(ARGV[1]))
local allowed = 0
if tokens >= tonumber(ARGV[4]) then
  tokens = tokens - tonumber(ARGV[4]); allowed = 1
end
redis.call("HSET", KEYS[1], "ts", ARGV[3], "tokens", tokens)
redis.call("EXPIRE", KEYS[1], 60)
return allowed
```

**Resilience4j's `RateLimiter`** refills a fixed number of permits every
`limitRefreshPeriod` — closer to a fixed-window limiter than a continuously
refilling token bucket, but serves the same purpose in practice:
```java
RateLimiter limiter = RateLimiter.of("searchApi", RateLimiterConfig.custom()
    .limitForPeriod(50)
    .limitRefreshPeriod(Duration.ofSeconds(1))
    .timeoutDuration(Duration.ofMillis(25))   // max wait for a permit before rejecting
    .build());
```

For true GCRA-style token-bucket accuracy with O(1) memory per key, look at
how Stripe's and Envoy's rate limiters work — both implement the **generic
cell rate algorithm** instead of storing a literal counter.

Enforce **per-identity** (user/API key/tenant — not just per-IP, since NATs
and mobile carriers share IPs), and prefer enforcing at the **edge/gateway**:
it's the cheapest place to reject a request, before it does any real work.

## Load shedding

Rate limiting protects you from *one* client sending too fast; load shedding
protects you from *aggregate* demand exceeding capacity regardless of any
single client's behavior. As utilization approaches 100%, queueing theory
says wait time diverges — accepting everything and queueing it produces
terrible latency for *every* request instead of fast failure for *some*.
Shed early, shed cheaply:

- **Bound queues by wait time, not just depth** — reject once a request has
  already waited longer than it'll be useful, for better tail latency than
  serving a response after the caller already gave up.
- **Shed by priority/criticality, not indiscriminately** — tag requests (e.g.
  `CRITICAL` / `SHEDDABLE`, per Google's SRE book) so login/checkout survives
  an overload that sheds background/best-effort traffic first.
- **Adaptive client-side throttling** (Google SRE book, ch. 21): each client
  tracks `requests` (attempts) and `accepts` (successes) in a rolling window
  and self-rejects locally with probability
  `max(0, (requests − K·accepts) / (requests + 1))` — this caps retry
  amplification at the client *before* the request even leaves, cheaper than
  the server rejecting it after the fact.
- Respond **503 + `Retry-After`** for shed load (a server-side capacity
  problem) vs **429** for rate-limit rejections (this specific client is over
  its limit) — callers can and should treat them differently.
- Shed at the **cheapest point in the call graph** (edge/gateway) — rejecting
  after you've already done 90% of the work wastes exactly the capacity
  you're trying to protect.

## Graceful degradation

When you can't serve the full answer, serve a **smaller true answer** instead
of an error: stale cache on origin failure (`stale-if-error`), an empty
recommendations rail instead of a failed page, a feature flag that disables
non-critical widgets under load, a cached/default value as a circuit
breaker's fallback. Degrading is only safe if it's **visible** — a fallback
that quietly swallows the real error hides an outage from monitoring as
effectively as it hides it from the user.

```java
Supplier<Recommendations> decorated = Decorators.ofSupplier(() -> recClient.get(userId))
    .withCircuitBreaker(cb)
    .withFallback(List.of(CallNotPermittedException.class, TimeoutException.class),
                  ex -> Recommendations.empty())   // degrade: no recs, not a 500
    .decorate();
```
```csharp
.AddFallback(new FallbackStrategyOptions<Recommendations>
{
    ShouldHandle = new PredicateBuilder<Recommendations>().Handle<BrokenCircuitException>(),
    FallbackAction = _ => Outcome.FromResultAsValueTask(Recommendations.Empty)
})
```

Emit a metric or log every time the fallback fires — degrade the response,
never degrade your visibility into *how often* you're degrading.

## Composing policies: order and why

The patterns above stack, and **order changes behavior, not just style**:

`Fallback( Retry( CircuitBreaker( RateLimiter( TimeLimiter( Bulkhead( call ) ) ) ) ) )`

- **Retry outside CircuitBreaker** — each retry attempt re-enters the
  breaker, so the breaker sees the *true* attempt failure rate (including
  retries) and can trip mid-retry-sequence to stop further retries against a
  known-down dependency. Reverse the order and the breaker only sees the
  *final* outcome of a whole retry sequence as one data point — it
  dramatically undercounts failures and rarely trips when it should.
- **Timeout/Bulkhead innermost** — they bound and isolate a *single* call
  attempt; with Retry above them, each attempt gets its own fresh timeout
  budget and bulkhead slot, not one shared across the whole retry sequence.
- **Fallback outermost** — it's the last resort after every other policy has
  given up, so it must wrap everything, including Retry.

**Resilience4j's `Decorators` builder wraps outward as you add calls** — the
*last* `.withX()` becomes the outermost layer, so build inside-out:
```java
Supplier<String> decorated = Decorators.ofSupplier(() -> paymentClient.charge(req))
    .withBulkhead(bulkhead)          // innermost
    .withTimeLimiter(timeLimiter)
    .withRateLimiter(rateLimiter)
    .withCircuitBreaker(cb)
    .withRetry(retry)
    .withFallback(List.of(CallNotPermittedException.class), ex -> "fallback")  // outermost
    .decorate();
```

**Polly's pipeline builder runs strategies in the order added** — the
*first* `.AddX()` is outermost, so build outside-in (opposite convention,
same resulting order):
```csharp
var pipeline = new ResiliencePipelineBuilder()
    .AddFallback(fallbackOptions)     // outermost
    .AddRetry(retryOptions)
    .AddCircuitBreaker(circuitBreakerOptions)
    .AddRateLimiter(rateLimiterOptions)
    .AddTimeout(timeoutOptions)       // innermost — bounds a single attempt
    .Build();
```

## Resilience4j vs Polly quick reference

| Concern | Resilience4j (JVM) | Polly (.NET, v8 pipeline) |
|---|---|---|
| Circuit breaker | `CircuitBreaker` | `AddCircuitBreaker` |
| Retry + jitter | `Retry` + `IntervalFunction` | `AddRetry` (`UseJitter = true`) |
| Bulkhead / concurrency cap | `Bulkhead` (semaphore) / `ThreadPoolBulkhead` | concurrency limiting via `AddRateLimiter` over a `ConcurrencyLimiter` (Polly v7 had a dedicated `BulkheadAsync`) |
| Rate limiting | `RateLimiter` | `AddRateLimiter` (`System.Threading.RateLimiting` limiters) |
| Timeout | `TimeLimiter` | `AddTimeout` |
| Fallback/degrade | `Decorators…withFallback` | `AddFallback` |
| Metrics | Micrometer bindings | `System.Diagnostics.Metrics` bindings |

Netflix Hystrix popularized this whole pattern set but has been in
**maintenance-only since 2018** — don't start new work on it.

## Pitfalls

- **Retrying without jitter** — synchronizes clients into a retry storm on
  the system that just recovered.
- **Retrying non-idempotent operations without an idempotency key** —
  duplicates the side effect (a charge, an email). Same fix as the
  idempotent-consumer pattern in the messaging reference.
- **No retry budget** — amplifies a partial outage into a total one.
- **Circuit breaker judged on too few samples** — set `minimumNumberOfCalls`;
  a low-traffic dependency can otherwise trip (or fail to trip) on noise.
- **Shared thread/connection pool across dependencies (no bulkhead)** — one
  slow dependency starves every other call sharing the pool.
- **Bulkhead sized to the whole pool** — isolates nothing; it must be
  strictly smaller than total capacity.
- **Missing or over-generous timeouts** — threads pile up waiting, and the
  pile-up *is* the cascading failure, not a side effect of it.
- **No deadline propagation** — downstream work continues on a request the
  caller already abandoned, and naive per-hop timeout budgets balloon total
  latency past what the caller will wait for.
- **Rate limiter with no burst allowance** (`capacity == rate`) — throttles
  legitimate bursty traffic that a token bucket would have absorbed.
- **Shedding load indiscriminately** — drops checkout/login traffic same as
  best-effort background jobs; shed by priority instead.
- **Silent fallback** — degrading without logging/alerting hides a real
  outage from whoever's on call.
- **Wrong composition order** (breaker outside retry, timeout outside retry)
  — quietly defeats whichever policy ends up on the outside.

### Sources
- AWS Architecture Blog — [Exponential Backoff and Jitter](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
- Martin Fowler — [CircuitBreaker](https://martinfowler.com/bliki/CircuitBreaker.html)
- Resilience4j — [docs](https://resilience4j.readme.io/docs)
- Polly — [pollydocs.org](https://www.pollydocs.org/)
- Google SRE Book — [Handling Overload (ch. 21)](https://sre.google/sre-book/handling-overload/), [Addressing Cascading Failures (ch. 22)](https://sre.google/sre-book/addressing-cascading-failures/)
- Envoy — [Circuit breaking](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/circuit_breaking)
