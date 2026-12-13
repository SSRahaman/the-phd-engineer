# Microservices decomposition & CQRS — bounded contexts, strangler fig, sagas

Splitting a monolith buys independent deployability and scaling at the price
of network calls where function calls used to be, and eventual consistency
where a transaction used to be atomic. The pattern to get right is *where*
you cut — along business boundaries (DDD bounded contexts), not technical
layers — and *how* you cut without a big-bang rewrite (the strangler fig).
Once services own their own data, cross-service consistency stops being the
database's job and becomes yours: CQRS separates read and write models that
scale differently, and sagas replace the distributed transaction you no
longer have. Get the boundaries wrong, or skip the consistency machinery, and
you land in the worst outcome — the **distributed monolith**: all of
microservices' operational cost, none of its independence.

## Contents
- DDD bounded contexts & service boundaries
- The strangler fig migration
- API gateway (and BFF)
- CQRS: read/write separation
- Event sourcing
- Sagas: orchestration vs choreography
- Consistency & idempotency across a saga
- The distributed monolith — the failure mode to fear
- Pitfalls

## DDD bounded contexts & service boundaries

- Decompose by **business capability** (what the business does — "place
  order," "authorize payment," "manage inventory"), never by technical layer.
  A "database service" or a "validation service" isn't a bounded context;
  it's a distributed function call waiting to become a chatty API.
- A **bounded context** (Domain-Driven Design, Eric Evans) is the boundary
  within which a model and its **ubiquitous language** are internally
  consistent. The same word can — and should — mean different things in
  different contexts: "Customer" in Billing has a payment method and a
  balance; "Customer" in Support has a ticket history and an SLA tier.
  Forcing one shared "Customer" model across both is how you end up with a
  bloated entity nobody can safely change.
- **Finding the boundaries**: Event Storming (Alberto Brandolini) is the
  practical workshop technique — domain experts and engineers timeline out
  domain events on a wall, then cluster them into aggregates and contexts.
  Boundaries follow the events and the language, not the entity-relationship
  diagram.
- **Context mapping** — how contexts relate once split:
  - **Shared Kernel** — two teams explicitly share a small subset of the
    model; high coordination cost, use sparingly.
  - **Anticorruption Layer (ACL)** — translate at the boundary so a legacy or
    foreign model doesn't leak into your clean one; the standard way to
    integrate with a system you don't control (or haven't strangled yet).
  - **Open Host Service / Published Language** — a stable, versioned
    API/schema for many consumers, instead of a bespoke integration per
    consumer.
  - **Conformist** — you adopt the upstream's model as-is (cheap, but you
    inherit its warts).
  - **Separate Ways** — no integration at all; duplicate the little you need
    rather than couple two contexts that barely interact.
- **The enabling constraint: each service owns its data exclusively.** No
  other service touches its tables directly — only its API or its published
  events. This is what makes independent deployment possible, and its
  absence is the single most common root cause of the distributed monolith
  (below).

## The strangler fig migration

Named by Martin Fowler after the vine that grows around a host tree and
gradually replaces it. Migrate a monolith **incrementally, live in production
the whole time** — never a big-bang rewrite, which is a multi-quarter bet
that must match old-system behavior on day one with zero incremental
validation.

1. Put a **facade/proxy** (often the API gateway itself) in front of the
   monolith; all traffic still goes to the monolith.
2. Pick one capability to peel off — ideally high-pain (frequently changed,
   or a scaling hotspot) with a boundary DDD already helped you find.
3. Build it as a new service. Point the facade's routing for **that
   capability's traffic** at the new service; everything else still hits the
   monolith.
4. Migrate the relevant data — often **dual-write during transition**, or CDC
   off the monolith's database (Debezium — the same mechanism used to relay
   the outbox in `references/async-messaging-queues.md`) so the new
   service's store fills without a risky one-shot cutover.
5. Verify with shadow traffic or a dark launch — compare the new service's
   output against the monolith's for the same requests before trusting it —
   then cut over fully and delete the old code path from the monolith.
6. Repeat, capability by capability, until the monolith is gone or reduced to
   a core not worth extracting further.

The discipline that makes this safe: the facade sends any **given request to
exactly one side** — route by entity ID range, by tenant, or by a
feature-flagged percentage with a clean data-ownership handoff, never a naive
dual-write without outbox-style safety. Worst case at any point, you route
back to the monolith — the system stays shippable and reversible at every
step, which a big-bang rewrite never is.

## API gateway (and BFF)

The single entry point for external clients: TLS termination, authn/authz,
routing, rate limiting (the edge is the cheapest place to enforce it — see
`references/resilience-patterns.md`), request/response transformation, and
**aggregation** (fan out to N services, merge into one response so the client
makes one call instead of N). Real products: Kong, AWS API Gateway, Envoy
Gateway, Apigee, NGINX.

- **Gateway vs service mesh**: the gateway handles **north-south** traffic
  (client → cluster); a mesh sidecar (Istio, Linkerd) handles **east-west**
  traffic (service → service) — mTLS, retries, and observability between
  your own services. Conflating the two is a common source of duplicated or
  missing policy.
- **Backend-for-Frontend (BFF)**: instead of one generic gateway serving web,
  iOS, Android, and partner APIs identically, give each client type its own
  thin aggregation layer shaped to what that client actually needs. Avoids a
  single gateway accumulating client-specific branching logic that couples
  unrelated clients' release cycles together.
- The gateway is also the natural home for the strangler fig's routing
  facade — same infrastructure, dual purpose.
- **Pitfall to watch here specifically**: a gateway that calls 10 services
  **serially** to build one response has centralized the distributed-monolith
  latency problem at the edge. Fan out in parallel and set a tight per-call
  timeout budget (deadline budgets, in the resilience reference) — don't let
  the slowest of 10 calls set the whole page's latency.

## CQRS: read/write separation

**Command Query Responsibility Segregation** splits the **write model**
(command side — normalized, validates business rules, optimized for
correctness) from the **read model** (query side — denormalized, shaped
exactly for the queries the UI needs, often several read models for several
views). They synchronize via **events** published by the write side.

The canonical example is **Bank of Anthos**: `ledger-writer` is physically
separate from `balance-reader` / `transaction-history`. The split earns its
complexity here because the two sides have genuinely different needs —
ledger writes must never allow an overdraw (strict validation, strong
consistency, comparatively low volume), while balance reads are extremely
high volume (every account holder checking their balance) and can tolerate a
few seconds of staleness. Scaling them independently — many cheap
`balance-reader` replicas, a small strongly-consistent `ledger-writer` — is
the entire point.

Mechanics: the write side commits, then publishes a domain event through the
**transactional outbox** (`references/async-messaging-queues.md`), never a
bare dual-write. A **projector** consumes the event and updates a
denormalized materialized view, which can live in a completely different
store than the write side — Postgres for writes, Elasticsearch for a search
read model, a wide pre-joined table for one specific screen.

**The cost: eventual consistency between sides.** A client can write, then
immediately query the read model and see the old value — the same
read-your-writes problem as an async replica
(`references/database-scaling-sharding.md`). Handle it by returning the
just-written data directly from the command response instead of re-querying,
or with a client-side optimistic update.

**When not to use it**: plain CRUD with one natural shape and no meaningfully
different read/write load or structure. CQRS buys you a second model, a sync
mechanism, and eventual-consistency bugs — for zero benefit if reads and
writes don't actually diverge.

## Event sourcing

Store the sequence of **domain events** as the system of record instead of
(or alongside) current state: `AccountOpened`, `FundsDeposited`,
`FundsWithdrawn` — not an `accounts` row with a `balance` column. Current
state is a fold over history: `balance = events.reduce(apply, initial)`.

Event sourcing and CQRS **pair naturally but are independent** — most CQRS
systems use plain "update the read table" projectors without event-sourcing
the write side; that's the simpler and more common combination. Reach for
event sourcing itself only when the **event history has business value on
its own**:

- **Benefits**: a free, complete audit trail; temporal queries ("what was the
  balance on March 1st" = replay to that point); new read models can be
  derived retroactively by replaying history through a new projector.
- **Costs**: **event schema evolution** — events are immutable and
  long-lived, so a `v1 OrderPlaced` shape must be handled forever (upcast old
  versions to the current shape on read, or version the event type
  explicitly). **Snapshotting** becomes mandatory once a stream gets long —
  replaying 50,000 events to compute current state is slow, so periodically
  persist a snapshot and only replay events after it. Querying "current
  state" directly is awkward without a projected read model — which is
  exactly why event sourcing leans on CQRS rather than standing alone.
- Reach for it in audit/compliance-heavy domains (ledgers, inventory,
  clinical records) — not as a default persistence style.

## Sagas: orchestration vs choreography

Once each service owns its own database, a business transaction spanning
services ("place order" = reserve inventory + charge payment + create
shipment) can't be one ACID transaction. Two-phase commit exists on paper but
holds locks across the whole call while it blocks on the coordinator,
doesn't survive a coordinator crash cleanly, and doesn't work at all against
third-party systems (a payment gateway) that don't speak your 2PC protocol —
it's essentially unused at this scale. A **saga** replaces it with a sequence
of **local transactions**, each paired with a **compensating transaction**
that undoes its effect if a later step fails.

**Orchestration** — a central saga orchestrator explicitly calls each service
in turn and, on failure, calls compensations in reverse:

```python
class OrderSaga:
    steps = [
        (inventory.reserve, inventory.release),
        (payment.charge,    payment.refund),
        (shipping.create,   shipping.cancel),
    ]

    def run(self, order):
        completed = []
        try:
            for do, _ in self.steps:
                do(order)
                completed.append(do)
        except StepFailed:
            for do in reversed(completed):
                compensate = dict(self.steps)[do]
                compensate(order)          # undo in reverse order
            raise
```

**Choreography** — no central coordinator; each service reacts to the
previous service's event and publishes its own:

```python
# InventoryService — reacts to OrderCreated
def on_order_created(event):
    try:
        inventory.reserve(event.order_id, event.items)
        publish("InventoryReserved", order_id=event.order_id)
    except OutOfStock:
        publish("InventoryReservationFailed", order_id=event.order_id)

# OrderService — reacts to a failure anywhere downstream with its own compensation
def on_payment_failed(event):
    publish("OrderCancelled", order_id=event.order_id)
```

| | Orchestration | Choreography |
|---|---|---|
| Flow visibility | Explicit, lives in one place | Implicit, spread across every participant's handlers |
| Coupling | Orchestrator knows every participant | Services know events only, not each other |
| Best for | Many steps, branching, needs monitoring/retry at the flow level | A few steps, simple reactions, maximum decoupling |
| Adding a step | Change the orchestrator | Every relevant service must know to react/emit |
| Tooling | Temporal, AWS Step Functions, Camunda/Zeebe (durable execution — survives a crash mid-saga) | Plain broker (Kafka, RabbitMQ, SNS/SQS) |

**Compensating transactions are not rollback** — the original step already
committed and may already be externally visible (the customer saw the charge
go through), so the compensation is a **new forward business operation**
("refund," not "pretend it never happened"). Compensations must themselves be
**idempotent** — a saga step can be retried exactly like a queue consumer,
and for the same reason (`references/async-messaging-queues.md`).

**Isolation**: sagas give up ACID isolation — another request can observe
the system **mid-saga** (inventory reserved, payment not yet charged).
Mitigate with a **semantic lock** (mark the order `PENDING` so other
operations treat it as provisional) or design compensations to be safe under
any interleaving.

## Consistency & idempotency across a saga

This reference's saga material is the sharp end of the **CAP/PACELC**
tradeoff the main skill describes: split data ownership and you've chosen
availability and independent scaling over a single atomic commit, and
idempotency plus reconciliation is how you live with that choice day to day.
Two things become mandatory once you have sagas that a single-database
transaction gave you for free:

- **Idempotency keys on every command/step** — a retried step (network blip,
  at-least-once delivery) must be a no-op the second time, exactly like the
  idempotent-consumer pattern.
- **Correlation/saga IDs propagated on every event and log line** — a single
  business operation now spans many services and async hops; without a
  shared ID threaded through logs and traces (OpenTelemetry), reconstructing
  "what happened to order 1001" means manually cross-referencing N services'
  logs by timestamp.

## The distributed monolith — the failure mode to fear

All of microservices' operational cost (network calls, serialization,
independent deploys to coordinate, more moving parts to monitor) with none of
the benefit, because the services are too coupled to actually move
independently. Symptoms:

- **Synchronous call chains.** A calls B calls C to satisfy one request:
  latency adds serially, and availability **multiplies down** — five
  services at 99.9% each, called serially, give at best `0.999^5 ≈ 99.5%`
  combined availability, not 99.9%. Prefer async (events) wherever the
  caller doesn't need an immediate answer.
- **Shared database.** Multiple services reading/writing the same tables is
  the single most common root cause: a schema change in one service breaks
  another, and you can no longer deploy or scale services independently even
  though you're already paying for the network hop and serialization.
- **Lock-step deploys.** Service versions are secretly coupled (contracts
  aren't independently versioned), so you must deploy A and B together —
  full distributed-systems mechanics, monolith-level release coupling.
- **Chatty APIs.** Fine-grained RPC calls (`getCustomer`, then
  `getCustomerAddress`, then `getCustomerOrders` as three round trips)
  instead of one API shaped around the use case — N+1, but over the network,
  which is far more expensive per round-trip than N+1 against a local DB.
- **Shared "common" libraries carrying business logic** — not just utility
  code — force every service to upgrade in lockstep, smuggling
  monolith-style release coupling back in through a side door.

**The test**: *can I deploy this service alone, right now, with no
coordination with another team?* If not, you have a distributed monolith
regardless of how many repos or containers you've split it into. The fix is
everything above: own data exclusively, prefer events to synchronous calls,
put a translation layer (ACL) at any boundary you don't fully control, and
contract-test (consumer-driven contracts, e.g. Pact) so a service can change
without a shared "deploy everything together" staging step.

## Pitfalls

- **Splitting by technical layer** ("database service," "UI service")
  instead of business capability — produces chatty synchronous coupling, not
  real boundaries.
- **Shared database across services** — the top cause of the distributed
  monolith; kills independent deployability outright.
- **Big-bang rewrite instead of strangler fig** — unshippable for months, no
  incremental validation, high abandonment/over-budget rate.
- **Gateway doing serial synchronous fan-out** — centralizes the
  distributed-monolith latency problem at the edge.
- **CQRS/event sourcing on plain CRUD** — you inherit eventual consistency
  and event-versioning cost for no scaling benefit.
- **Treating a compensating transaction as rollback** — it's a forward
  business operation and must be idempotent itself.
- **Choreography with no correlation ID / tracing** — a saga spread across N
  services becomes undebuggable the first time it fails halfway through.
- **Orchestrator reaching into another service's internals** (its DB, not
  its API) — recreates tight coupling inside services that are supposedly
  decoupled.
- **No consumer-driven contract tests** — an independent deploy silently
  breaks a downstream consumer, and you find out in production.

### Sources
- Martin Fowler — [StranglerFigApplication](https://martinfowler.com/bliki/StranglerFigApplication.html), [CQRS](https://martinfowler.com/bliki/CQRS.html), [Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html)
- Chris Richardson, microservices.io — [Saga](https://microservices.io/patterns/data/saga.html), [Database per service](https://microservices.io/patterns/data/database-per-service.html), [API Gateway](https://microservices.io/patterns/apigateway.html)
- Eric Evans — *Domain-Driven Design* (book); Vaughn Vernon — *Implementing Domain-Driven Design* (book) — bounded contexts, context mapping
- Alberto Brandolini — [EventStorming](https://www.eventstorming.com/)
- Google Cloud — [Bank of Anthos](https://github.com/GoogleCloudPlatform/bank-of-anthos)
- Temporal — [docs](https://docs.temporal.io/) (durable execution for saga orchestration)
