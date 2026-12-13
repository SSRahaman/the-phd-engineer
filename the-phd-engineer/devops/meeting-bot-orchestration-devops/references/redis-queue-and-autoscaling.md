# Redis reliable queue & queue-depth autoscaling

Contents:
- [Why a reliable queue (not RPOP)](#why-a-reliable-queue-not-rpop)
- [The processing-list pattern](#the-processing-list-pattern)
- [BLMOVE syntax and semantics](#blmove-syntax-and-semantics)
- [Reclaimer (visibility timeout)](#reclaimer-visibility-timeout)
- [Atomic ack with Lua](#atomic-ack-with-lua)
- [Scheduling "join at start time" (delayed queue)](#scheduling-join-at-start-time-delayed-queue)
- [KEDA autoscaling on queue depth](#keda-autoscaling-on-queue-depth)
- [Scale-to-zero, backpressure, flapping](#scale-to-zero-backpressure-flapping)
- [AWS-native alternative: SQS + ECS](#aws-native-alternative-sqs--ecs)

## Why a reliable queue (not RPOP)

The naive queue — producer `RPUSH`, worker `BRPOP` — **loses jobs**. If a worker
`BRPOP`s a job and then crashes (OOM, node eviction, browser segfault) before it
finishes, the job is simply gone; no one is holding it, no one re-runs it, and a
customer's meeting is silently never recorded. For a bot fleet where each job is a
live, unrepeatable event, that is unacceptable.

The fix is the **reliable-queue / processing-list pattern**: claiming a job is an
*atomic move* from the pending list to a per-fleet "processing" list, so an
in-flight job is always recorded somewhere and a crashed worker's job can be
reclaimed. This is the pattern Redis documents for job queues (`LPUSH` +
`BLMOVE`, processing list, visibility timeout) and the one screenappai/meeting-bot
uses (`RPUSH` enqueue, `BLMOVE` claim into `jobs:meetbot:processing`, `LREM` ack).

## The processing-list pattern

Keys (names match screenappai defaults; override via env):

| Key | Type | Role |
|---|---|---|
| `jobs:meetbot:list` (`REDIS_QUEUE_NAME`) | list | pending jobs |
| `jobs:meetbot:processing` (`REDIS_PROCESSING_QUEUE_NAME`) | list | claimed / in-flight jobs |
| `jobs:meetbot:claims` | hash | `jobId → claimedAt` (epoch ms) for the reclaimer |
| `jobs:meetbot:recordings` (`NOTIFY_REDIS_LIST`) | list | completion notifications |
| `jobs:meetbot:failures` (`NOTIFY_REDIS_FAILURE_LIST`) | list | dead-letter |

Flow:

```
producer: LPUSH  jobs:meetbot:list  <job json>          # enqueue at head
worker:   BLMOVE jobs:meetbot:list jobs:meetbot:processing RIGHT LEFT 5   # atomic claim (FIFO)
          HSET   jobs:meetbot:claims <jobId> <now>       # record claim time
          ... process the meeting ...
worker:   LREM   jobs:meetbot:processing 1 <job json>    # ack (remove exactly this element)
          HDEL   jobs:meetbot:claims <jobId>
```

`LPUSH` (head) + `BLMOVE … RIGHT LEFT` (pop tail) gives **FIFO**: oldest pending
job is claimed first. screenappai's `RPUSH`-enqueue variant simply flips the ends;
keep producer and consumer ends consistent so ordering is intentional, not
accidental. The exact element bytes must match for `LREM`, so ack with the same
serialized string you claimed (don't re-`JSON.stringify` a mutated object — that
changes bytes and `LREM` removes nothing, leaking the job into the processing list
forever).

## BLMOVE syntax and semantics

```
BLMOVE source destination <LEFT | RIGHT> <LEFT | RIGHT> timeout
```

- **Available since Redis 6.2.0.** It is the blocking form of `LMOVE` and the
  replacement for the now-deprecated `BRPOPLPUSH`. `BLMOVE src dst RIGHT LEFT
  timeout` is exactly equivalent to `BRPOPLPUSH src dst timeout`.
- First `LEFT|RIGHT` = which end of `source` to **pop**; second = which end of
  `destination` to **push**.
- `timeout` is a **double** (seconds), e.g. `5` or `0.5`; **`0` blocks
  indefinitely**. Prefer a finite timeout (e.g. 5 s) so the loop periodically
  re-checks the drain flag and connection health.
- Returns the moved element, or **nil on timeout**. `O(1)`, flagged
  `write`/`denyoom`/`blocking`.
- In a `MULTI`/`EXEC` or Lua script it does **not** block — it behaves like
  `LMOVE` (returns nil immediately if source is empty). So the blocking claim must
  be a plain top-level command, not inside a transaction.
- **Cluster caveat:** `source` and `destination` must hash to the same slot. Give
  both keys a hash tag, e.g. `jobs:{meetbot}:list` and `jobs:{meetbot}:processing`,
  so the `{meetbot}` tag co-locates them; otherwise you get `CROSSSLOT`.

Use a **separate blocking Redis connection** for `BLMOVE`. A connection parked in a
blocking call can't serve other commands; keep a second client for `HSET`/`LREM`/
metrics.

## Reclaimer (visibility timeout)

A sidecar loop (or a leader-elected singleton) scans the processing list and
re-queues anything whose claim is older than the visibility timeout — that's a
worker that died mid-job. Set the timeout **above your max meeting length**
(`MAX_RECORDING_DURATION_MINUTES`) plus slack, or you'll reclaim live meetings and
double-join.

```ts
const VISIBILITY_MS = (+(process.env.MAX_RECORDING_DURATION_MINUTES ?? 180) + 15) * 60_000;

async function reclaimLoop() {
  for (;;) {
    const inflight = await redis.lrange(PROCESSING, 0, -1);
    const now = Date.now();
    for (const raw of inflight) {
      const { id } = JSON.parse(raw);
      const claimedAt = +(await redis.hget(CLAIMS, id) ?? 0);
      if (claimedAt && now - claimedAt > VISIBILITY_MS) {
        // Stale: move back to pending for retry, drop the claim record.
        const tx = redis.multi();
        tx.lrem(PROCESSING, 1, raw);
        tx.hdel(CLAIMS, id);
        tx.rpush(QUEUE, raw);               // re-queue (attempts handled by worker)
        await tx.exec();
        log.warn({ id }, 'reclaimed stale job');
      }
    }
    await sleep(30_000);
  }
}
```

Because the fleet is at-least-once, the worker's job handler **must be idempotent**
(deterministic artifact key on `jobId`) — see `single-job-worker-model.md`.

## Atomic ack with Lua

`LREM` + `HDEL` as two commands has a race (crash between them). For strict
correctness, ack in one round trip with a script:

```lua
-- KEYS[1]=processing  KEYS[2]=claims   ARGV[1]=raw job json   ARGV[2]=jobId
redis.call('LREM', KEYS[1], 1, ARGV[1])
redis.call('HDEL', KEYS[2], ARGV[2])
return 1
```

```ts
const ackSha = await redis.script('LOAD', ackLua);
await redis.evalsha(ackSha, 2, PROCESSING, CLAIMS, raw, job.id);
```

## Scheduling "join at start time" (delayed queue)

Meeting bots usually shouldn't join *now* — they should join at the meeting's start
(or a warm-up window before it). Use a **sorted set** as a delay layer, scored by
the epoch-ms join time, and a promoter that moves due jobs into the pending list:

```ts
// enqueue to join at `startAtMs` (e.g. 30s before the meeting)
await redis.zadd('jobs:meetbot:scheduled', startAtMs, JSON.stringify(job));

// promoter (runs every second): move all due jobs into the live queue atomically
const promote = `
  local due = redis.call('ZRANGEBYSCORE', KEYS[1], 0, ARGV[1])
  for _, m in ipairs(due) do
    redis.call('LPUSH', KEYS[2], m)
    redis.call('ZREM', KEYS[1], m)
  end
  return #due`;
setInterval(() => redis.eval(promote, 2, 'jobs:meetbot:scheduled', QUEUE, Date.now()), 1000);
```

This also gives you graceful **backpressure at the source**: if the fleet is at
`maxReplicaCount`, due jobs simply queue in the pending list and drain in order
rather than overrunning your account/IP budget.

## KEDA autoscaling on queue depth

Scale the worker Deployment on **pending-list length**, not CPU. KEDA's
**Redis-lists** scaler runs an HPA off `LLEN(listName)`; `listLength` is the
**target average items per replica**, so desired replicas ≈ `ceil(LLEN / listLength)`
(bounded by min/max). Watch the **pending** list only — if you point it at the
processing list you create a feedback loop (more workers → more in-flight →
scale-up on your own claims).

```yaml
apiVersion: v1
kind: Secret
metadata: { name: redis-secret, namespace: meetbot }
type: Opaque
stringData:
  redis_password: "REPLACE_ME"          # inject from a secrets manager, not git
---
apiVersion: keda.sh/v1alpha1
kind: TriggerAuthentication
metadata: { name: redis-auth, namespace: meetbot }
spec:
  secretTargetRef:
    - { parameter: password, name: redis-secret, key: redis_password }
---
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: meetbot-worker, namespace: meetbot }
spec:
  scaleTargetRef:
    name: meetbot-worker                # the Deployment
  pollingInterval: 15                    # check queue depth every 15s (default 30)
  cooldownPeriod: 300                    # wait 5m after last activity before →0 (default 300)
  minReplicaCount: 0                     # scale to zero when idle
  maxReplicaCount: 40                    # HARD budget cap (accounts/IPs are finite)
  idleReplicaCount: 0                    # optional; must be < minReplicaCount if set
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:                          # tame flapping (standard k8s HPA behavior)
        scaleDown:
          stabilizationWindowSeconds: 300
          policies: [{ type: Percent, value: 50, periodSeconds: 60 }]
        scaleUp:
          stabilizationWindowSeconds: 0
          policies: [{ type: Pods, value: 10, periodSeconds: 60 }]
  triggers:
    - type: redis
      metadata:
        address: redis.meetbot.svc.cluster.local:6379   # or host + port
        listName: "jobs:meetbot:list"    # the PENDING list
        listLength: "1"                  # ~1 pending job per replica (1:1 bot:meeting)
        activationListLength: "0"        # scale 0→1 as soon as ≥1 job (default 0)
        enableTLS: "false"
        databaseIndex: "0"
      authenticationRef: { name: redis-auth }
```

**Verified KEDA `ScaledObject` defaults (2.20):** `pollingInterval` 30 s,
`cooldownPeriod` 300 s, `initialCooldownPeriod` 0 s, `minReplicaCount` 0,
`maxReplicaCount` 100, `advanced.restoreToOriginalReplicaCount` false,
`fallback.behavior` `static`. Redis-lists trigger fields: `address` **or**
`host`+`port`; `listName` and `listLength` required; `activationListLength`
default 0; `enableTLS` default false; `databaseIndex` default 0;
`usernameFromEnv`/`passwordFromEnv` or a `TriggerAuthentication`.

`listLength: "1"` is the right target for meeting bots: the bot:meeting ratio is
1:1, so you want roughly one worker per pending job. Raising it batches jobs onto
fewer, busier workers (cheaper, higher latency); lowering it below 1 does nothing.

**KEDA activation vs HPA scaling.** KEDA itself only handles **0↔1**
(activation, governed by `activationListLength`). Once ≥1 replica exists, the
generated **HPA** does 1↔N off the exposed metric. If `minReplicaCount ≥ 1` the
scaler is always active and activation is bypassed.

## Scale-to-zero, backpressure, flapping

- **Scale-to-zero cold start.** With `minReplicaCount: 0`, the first job after idle
  pays image-pull + Chromium warm-up (tens of seconds) before the bot is in the
  call. If a few-second join latency is user-visible, keep a **warm floor**
  (`minReplicaCount: 1`, or `idleReplicaCount: 1`) and accept the idle cost. Use
  0 only when cost dominates and you schedule joins ahead (the delayed queue gives
  KEDA time to spin a pod up before the start time).
- **Backpressure = the `maxReplicaCount` cap + the pending list.** When demand
  exceeds the cap, jobs wait in `jobs:meetbot:list`. That is desired: it protects
  finite bot accounts and source IPs from being flagged for mass concurrent joins.
  Alert on **queue length and age** (a job pending longer than its start time = a
  missed meeting) rather than trying to scale past the cap.
- **Flapping.** A `scaleDown.stabilizationWindowSeconds` (300 s) plus the KEDA
  `cooldownPeriod` stops the fleet thrashing between meetings. Don't set both
  aggressive polling and instant scale-down.
- **Right metric, right list.** Autoscale on the **pending** list length only.

## AWS-native alternative: SQS + ECS

KEDA needs Kubernetes. On **ECS/Fargate** (as meetingbot/meetingbot deploys),
use **SQS** as the queue and **Application Auto Scaling** with a target-tracking
policy on the `ApproximateNumberOfMessagesVisible` CloudWatch metric (a "backlog
per task" target). SQS gives you the reliable-queue semantics natively:
**visibility timeout** (set above max meeting length) hides an in-flight message,
`DeleteMessage` is the ack, and a **redrive policy → dead-letter queue** after
`maxReceiveCount` replaces the Redis reclaimer + failure list. FIFO vs standard:
standard is fine (order isn't guaranteed but you schedule by start time anyway);
use a per-meeting **idempotency key** since standard SQS is at-least-once. KEDA
also ships an `aws-sqs-queue` scaler if you run workers on EKS but queue on SQS.
