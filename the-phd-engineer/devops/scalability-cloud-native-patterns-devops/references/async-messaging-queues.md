# Async messaging & queues — semantics, idempotency, outbox, DLQ, backpressure

A broker decouples producers from consumers **in time**: the producer returns as
soon as the message is durably enqueued, and consumers process at their own pace.
That buys you spike absorption, retries, fan-out, and independent scaling — at
the cost of **eventual consistency** and a fistful of failure modes (duplicates,
reordering, poison messages, backlog). Get delivery semantics, idempotency, and
the dual-write problem right and the rest is tuning.

## Contents
- Choosing a broker (Kafka / RabbitMQ / SQS / Pub/Sub)
- Delivery semantics: at-most / at-least / exactly-once
- Idempotent consumers (the real "exactly-once")
- The dual-write problem and the transactional outbox
- Ordering, partitioning, consumer groups
- Backpressure & flow control
- Dead-letter queues & poison messages
- Broker-specific config snippets
- Pitfalls

## Choosing a broker

| Broker | Model | Reach for it when | Notes |
|---|---|---|---|
| **Apache Kafka** | partitioned, replayable **log** | high throughput, event streaming, replay, many consumer groups on one stream | retention = time/size, not "until consumed"; ordering per partition; 4.0 is KRaft-only |
| **RabbitMQ** | **queues** + exchanges (AMQP) | classic task queues, complex routing (topic/fanout/headers), per-message TTL | use **quorum queues** (Raft) for durability; classic mirrored queues removed in 4.0 |
| **AWS SQS** | managed queue | zero-ops queue on AWS, decoupling Lambda/services | Standard = at-least-once + best-effort order; **FIFO** = ordered + dedup (5-min window), lower TPS |
| **GCP Pub/Sub** | managed pub/sub | serverless fan-out on GCP, global | at-least-once; ordering keys optional; ack-deadline extension |
| **NATS / Redis Streams** | lightweight | low-latency, simpler ops, edge | fewer durability/replay guarantees than Kafka — verify per use |

Rule of thumb: **log (Kafka)** when multiple independent consumers need the same
stream or you want replay; **queue (RabbitMQ/SQS)** when work is consumed once and
you want per-message routing/retry/TTL.

## Delivery semantics

- **At-most-once** — fire and forget; ack before processing. No duplicates,
  **can lose** messages. Only for pure-telemetry where loss is fine.
- **At-least-once** — ack *after* processing; redeliver on failure/timeout. **The
  realistic default.** Never loses, **can duplicate** (a slow consumer whose ack
  misses the visibility/ack deadline gets the message again).
- **Exactly-once** — every message effects the system once. **Impossible in
  general** across heterogeneous systems (the Two Generals problem). What exists:
  - **Kafka EOS** *within Kafka*: idempotent producer (`enable.idempotence=true`,
    PID + per-partition sequence numbers dedupe broker-side) + transactions
    (`transactional.id`) so a read-process-write that also commits consumer
    offsets is atomic; consumers set `isolation.level=read_committed`.
  - **SQS FIFO**: `MessageDeduplicationId` dedupes within a **5-minute** window.
  - Everywhere else: **at-least-once + idempotent consumer = effectively-once**.
    This is the pattern you actually build.

## Idempotent consumers (the pattern that makes duplicates harmless)

Give every message a stable **idempotency key** (a business key or a
producer-assigned UUID) and make processing a no-op the second time:

```sql
-- processed-messages ledger (unique key enforces exactly-once EFFECT)
CREATE TABLE processed_messages (
    message_id   uuid PRIMARY KEY,
    processed_at timestamptz NOT NULL DEFAULT now()
);
```

```python
def handle(msg):
    with db.transaction():                       # one transaction for effect + ledger
        try:
            db.execute("INSERT INTO processed_messages(message_id) VALUES (%s)",
                       msg.id)                     # PK violation => already done
        except UniqueViolation:
            return ack(msg)                        # duplicate: ack and move on
        apply_business_effect(msg)                 # the real work, same txn
    ack(msg)
```

Or fold the dedup into the effect itself with an **upsert** / conditional update
(`INSERT ... ON CONFLICT DO NOTHING`, or `UPDATE ... WHERE version = :expected`).
Idempotency is what lets you safely run an at-least-once broker.

## The dual-write problem & the transactional outbox

**The trap:** a handler updates the DB *and* publishes an event as two separate
operations. Crash between them and you either lose the event (DB committed, publish
didn't) or invent one (published, DB rolled back). You cannot make two systems
commit atomically without 2PC (which brokers don't offer).

**The fix — transactional outbox:** write the event into an `outbox` table **in
the same local transaction** as the business change. A separate relay publishes
outbox rows to the broker and marks them sent. Now the event exists **iff** the
business data committed.

```sql
CREATE TABLE outbox (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    aggregate_type text        NOT NULL,          -- e.g. 'order'
    aggregate_id   text        NOT NULL,          -- routing / partition key
    event_type     text        NOT NULL,          -- e.g. 'OrderPlaced'
    payload        jsonb       NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz                     -- NULL until relayed
);
CREATE INDEX outbox_unpublished ON outbox (id) WHERE published_at IS NULL;
```

```sql
BEGIN;
  INSERT INTO orders (id, customer_id, total) VALUES (...);
  INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
    VALUES ('order', '1001', 'OrderPlaced', '{"orderId":"1001","total":4200}');
COMMIT;                                            -- atomic: state + intent-to-publish
```

**Two ways to relay:**
1. **Polling publisher** — a worker `SELECT ... WHERE published_at IS NULL ORDER
   BY id LIMIT 100 FOR UPDATE SKIP LOCKED`, publishes each, sets `published_at`.
   `SKIP LOCKED` lets you run several relays without stepping on each other.
   Simple; adds poll latency; publish is at-least-once (consumers stay
   idempotent).
2. **CDC (log tailing)** — **Debezium** reads the Postgres WAL / MySQL binlog and
   streams outbox inserts to Kafka. No polling, low latency, no load on the
   primary's tables; more moving parts. Debezium ships an **Outbox Event Router**
   SMT that maps outbox rows to topics by `aggregate_type`.

Mirror image on the read side: the **inbox pattern** (dedup incoming message IDs
in a table) is exactly the idempotent-consumer ledger above.

## Ordering, partitioning, consumer groups

- **Order is per partition/key, never global.** Kafka guarantees order within a
  partition; choose the **partition key** so causally-related events share a
  partition (e.g. key by `orderId` or `userId`). Global ordering across
  partitions doesn't exist — design so you don't need it.
- **Parallelism is capped by partitions.** In a Kafka **consumer group**, each
  partition is consumed by exactly one member; adding consumers beyond the
  partition count leaves them idle. Size partitions for peak parallelism up front
  (raising them later rehashes keys).
- **RabbitMQ**: order holds on a single queue with one consumer; competing
  consumers (`prefetch > 1` or multiple consumers) trade ordering for throughput.
- **SQS FIFO**: order + dedup are per **MessageGroupId**; different groups run in
  parallel.

## Backpressure & flow control

An unbounded queue hides a throughput mismatch until the consumer OOMs or latency
explodes. Bound the in-flight work:

- **RabbitMQ**: set **`prefetch` (QoS `basic.qos`)** so each consumer holds only N
  unacked messages; a slow consumer stops pulling and the queue applies pressure
  upstream. Enable **publisher confirms** so producers block/slow when the broker
  can't keep up.
- **Kafka**: bound `max.poll.records` and pause partitions when the local buffer
  is full (`consumer.pause()`), resume when drained.
- **SQS**: control concurrency via the number of pollers / Lambda reserved
  concurrency; use the visibility timeout to avoid double-processing slow items.
- **System level**: if the queue only ever grows, you're under-provisioned —
  autoscale consumers on **queue depth / consumer lag**, and **shed load at the
  producer** (reject/deprioritize) rather than letting the backlog become
  unrecoverable.

## Dead-letter queues & poison messages

A **poison message** (malformed, or triggers a bug) fails forever and, on an
ordered partition, **blocks everything behind it**. Cap redelivery and divert:

- **SQS**: attach a **redrive policy** — after `maxReceiveCount` the message goes
  to a designated **DLQ**. Alarm on DLQ depth; redrive after a fix.
- **RabbitMQ**: set `x-dead-letter-exchange`; messages `nack`ed/rejected (or
  TTL-expired) route to the DLX. Add `x-delivery-limit` on quorum queues.
- **Kafka**: no native DLQ — the app (or Kafka Connect's
  `errors.deadletterqueue.topic.name`) publishes failures to a `*.DLT` topic and
  commits the offset so the group advances.
- Always **retain the failure reason + original headers** on the dead-lettered
  message so you can triage and replay.

## Broker-specific config snippets

**Kafka — idempotent + transactional producer (Java):**
```properties
enable.idempotence=true          # dedupe on the broker; implies acks=all
acks=all                         # wait for all in-sync replicas
transactional.id=order-svc-1     # enables transactions (atomic multi-write)
max.in.flight.requests.per.connection=5   # safe with idempotence on
# consumer side of a read-process-write:
isolation.level=read_committed
```

**RabbitMQ — durable quorum queue + reliable consumer (Python/pika):**
```python
ch.queue_declare(queue="jobs", durable=True,
                 arguments={"x-queue-type": "quorum",
                            "x-dead-letter-exchange": "jobs.dlx",
                            "x-delivery-limit": 5})
ch.basic_qos(prefetch_count=20)                 # backpressure
ch.basic_consume(queue="jobs", on_message_callback=cb, auto_ack=False)  # manual ack
# in cb: do work; on success ch.basic_ack(tag); on failure ch.basic_nack(tag, requeue=False)
```

**SQS — FIFO with dedup + DLQ (Terraform):**
```hcl
resource "aws_sqs_queue" "jobs_dlq" { name = "jobs-dlq.fifo" fifo_queue = true }
resource "aws_sqs_queue" "jobs" {
  name                        = "jobs.fifo"
  fifo_queue                  = true
  content_based_deduplication = true            # or supply MessageDeduplicationId
  visibility_timeout_seconds  = 60              # ≥ your max processing time
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.jobs_dlq.arn
    maxReceiveCount     = 5
  })
}
```

## Pitfalls

- **Dual write (DB + publish)** without an outbox → lost/ghost events. Use the
  outbox.
- **Non-idempotent consumer on at-least-once** → duplicates corrupt state. Dedup
  on a stable key.
- **`auto_ack` / ack-before-process** → silent message loss on crash. Ack after
  success.
- **Visibility/ack timeout shorter than processing time** → the broker redelivers
  a message that's still being worked → duplicate work. Size the timeout to the
  P99 processing time (or extend the deadline mid-flight).
- **No DLQ / infinite requeue** → a poison message loops forever and blocks the
  partition.
- **More consumers than partitions** → idle consumers, no extra throughput.
- **Unbounded prefetch / no backpressure** → one slow consumer OOMs or the
  backlog grows unrecoverably.
- **Assuming global ordering** → design for per-key ordering only.

### Sources
- microservices.io — [Transactional Outbox](https://microservices.io/patterns/data/transactional-outbox.html), [Idempotent Consumer](https://microservices.io/patterns/communication-style/idempotent-consumer.html)
- Debezium — [Outbox Event Router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html)
- Kafka — [Exactly-once semantics / transactions](https://kafka.apache.org/documentation/#semantics), [4.0 announcement](https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/)
- RabbitMQ — [Quorum queues](https://www.rabbitmq.com/docs/quorum-queues), [Consumer prefetch](https://www.rabbitmq.com/docs/consumer-prefetch)
- AWS — [SQS DLQs](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html), [FIFO](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues.html)
