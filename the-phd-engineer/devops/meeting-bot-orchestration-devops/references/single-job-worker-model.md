# Single-job worker model — one meeting per container

The load-bearing rule of a meeting-bot fleet: **a worker processes exactly one
meeting at a time, then exits and is replaced.** This file covers why, the worker
lifecycle, crash isolation, graceful drain, idempotency, dead-lettering, and the
Kubernetes shape.

## Why one job per container (not one per thread/process)

A single meeting bot holds, for the whole meeting:

- a **headful Chromium tab** with a live WebRTC session (video decode of every
  remote peer) — ~0.7–1.2 GB RSS and a meaningful share of a vCPU;
- an **encoder** (FFmpeg, or the browser's `MediaRecorder`) writing `.webm`/`.mkv`;
- optionally an **Xvfb** framebuffer and a **PulseAudio** loopback.

Run two meetings in one container and peak memory doubles with no headroom. When
the node's memory tips over, the Linux **OOM-killer** reaps *a* process by
heuristic — very likely an unrelated customer's tab. You have now converted a
capacity problem into a random data-loss problem across tenants. That is why the
reference implementations (screenappai/meeting-bot's *Single Job Processing*,
enforced by its `JobStore`) accept **one job and run it to completion before
taking another**. The container is the isolation and scaling unit.

Corollary: **scale out, never up-pack.** Ten meetings = ten containers, scheduled
by the queue + autoscaler (see `redis-queue-and-autoscaling.md`), not one fat
container with ten tabs.

## The worker lifecycle (state machine)

```
 IDLE ──BLMOVE claim──► CLAIMED ──join──► IN_MEETING ──capture/encode──► FINALIZING
   ▲                       │ join fail (retry ≤10)      │ end conditions          │
   │                       └──────────► FAILED ◄────────┘                         │
   │                                     │ (dead-letter)                          ▼
   └────────────── reset/exit ◄── DRAIN ◄──────────────── UPLOADED ◄── ack (LREM) ┘
```

**End conditions** (all env-driven; these names match screenappai/meeting-bot):

| Env var | Default | Meaning |
|---|---|---|
| `MAX_RECORDING_DURATION_MINUTES` | 180 | Hard cap; stop and finalize. |
| `MEETING_INACTIVITY_MINUTES` | 1 | No audio/participants → leave. |
| `INACTIVITY_DETECTION_START_DELAY_MINUTES` | 1 | Grace before inactivity logic arms. |
| `LONE_PARTICIPANT_EXIT_DELAY_SECONDS` | 10 | Bot alone → leave after this. |
| `GOOGLE_ANONYMOUS_JOIN_REQUEST_ATTEMPTS` | 10 | Retry the "ask to join" up to N times (host hasn't admitted yet). |

The **single-job guard** is both an in-process flag and an HTTP probe:

```ts
// isBusy guard — reject overlap instead of queueing a second job in-process
let currentJob: Job | null = null;

app.get('/isbusy', (_req, res) =>
  res.status(currentJob ? 409 : 200).json({ busy: !!currentJob, jobId: currentJob?.id ?? null }));
```

In queue mode the worker simply doesn't `BLMOVE` a second job until the first is
acked, so `/isbusy` is mostly for the REST/direct path and for load balancers /
readiness checks that must not route a second join to a busy pod.

## The worker loop (TypeScript, ioredis)

This is the reliable-claim loop; the queue mechanics are detailed in
`redis-queue-and-autoscaling.md`. Note the **finally**-ack and the drain check.

```ts
import Redis from 'ioredis';

const redis = new Redis({ host: process.env.REDIS_HOST, port: +(process.env.REDIS_PORT ?? 6379),
  username: process.env.REDIS_USERNAME, password: process.env.REDIS_PASSWORD });

const QUEUE      = process.env.REDIS_QUEUE_NAME            ?? 'jobs:meetbot:list';
const PROCESSING = process.env.REDIS_PROCESSING_QUEUE_NAME ?? 'jobs:meetbot:processing';
const CLAIMS     = 'jobs:meetbot:claims';   // hash: jobId -> claimedAt (epoch ms)
const MAX_ATTEMPTS = 3;

let draining = false;
let currentJob: Job | null = null;

async function runWorker() {
  while (!draining) {
    // Atomic claim: pop tail of QUEUE, push to head of PROCESSING, block ≤5s.
    const raw = await redis.blmove(QUEUE, PROCESSING, 'RIGHT', 'LEFT', 5);
    if (!raw) continue;                       // timeout → re-check drain flag
    const job: Job = JSON.parse(raw);
    currentJob = job;
    await redis.hset(CLAIMS, job.id, Date.now());

    try {
      await processMeeting(job);              // join → capture → upload artifact
      await ack(raw, job);                     // success: remove from PROCESSING
    } catch (err) {
      await onFailure(raw, job, err);          // retry or dead-letter
    } finally {
      currentJob = null;
    }
    // One-job-per-container: for K8s Jobs, break here and let the pod exit.
    if (process.env.EXIT_AFTER_ONE_JOB === 'true') break;
  }
  await redis.quit();
}

async function ack(raw: string, job: Job) {
  const tx = redis.multi();
  tx.lrem(PROCESSING, 1, raw);                 // remove exactly this element
  tx.hdel(CLAIMS, job.id);
  await tx.exec();
}
```

## Idempotency — a reliable queue is at-least-once

Because the reclaimer re-queues jobs from crashed workers, the same job **can run
twice** (e.g. the worker finished and uploaded but died before `LREM`). Make the
work idempotent so a re-run is harmless:

- **Deterministic artifact key.** Derive the object key from the job id, not a
  timestamp: `meeting-bot/{userId}/{jobId}.webm`. A re-run overwrites the same key
  (or you `if-none-match` and skip). screenappai's default layout is
  `meeting-bot/{userId}/{fileName}{extension}` — make `fileName` contain the job id.
- **Idempotent completion signal.** Key the completion webhook / DB upsert on
  `jobId` so a duplicate delivery is a no-op upsert, not a second row.
- **Dedup on claim (optional).** Keep a `SET` of in-flight/finished job ids with a
  TTL; skip a job already terminal.

## Dead-lettering & retries

```ts
async function onFailure(raw: string, job: Job, err: unknown) {
  const attempts = (job.attempts ?? 0) + 1;
  await redis.lrem(PROCESSING, 1, raw);
  await redis.hdel(CLAIMS, job.id);
  if (attempts >= MAX_ATTEMPTS) {
    // Dead-letter for human/alert triage; screenappai emits a failure list too.
    await redis.rpush(process.env.NOTIFY_REDIS_FAILURE_LIST ?? 'jobs:meetbot:failures',
      JSON.stringify({ ...job, attempts, error: String(err), failedAt: Date.now() }));
    return;
  }
  // Re-queue with backoff metadata; a scheduler (ZADD) can delay the retry.
  await redis.rpush(QUEUE, JSON.stringify({ ...job, attempts }));
}
```

Distinguish **retryable** (transient join failure, network blip, browser crash)
from **terminal** (meeting cancelled, permanently denied entry, invalid URL) —
terminal failures should dead-letter immediately, not burn 3 attempts.

## Crash isolation — never let a child take down the worker

Node is single-threaded; the browser and encoder are separate OS processes. Spawn
them as **child processes**, supervise, and treat a child crash as *this job's*
failure, not the pod's:

```ts
import { spawn } from 'node:child_process';

const ff = spawn('ffmpeg', ffmpegArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
ff.on('exit', (code, signal) => {
  if (code !== 0) markJobFailed(new Error(`ffmpeg exited code=${code} signal=${signal}`));
});
process.on('uncaughtException', (e) => { log.error(e); gracefulExit(1); });
process.on('unhandledRejection', (e) => { log.error(e); gracefulExit(1); });
```

Because it's one job per container, a hard crash has a blast radius of exactly one
meeting: the pod dies, the reclaimer re-queues the job, a fresh pod retries.

## Graceful drain (SIGTERM)

Kubernetes sends `SIGTERM`, waits `terminationGracePeriodSeconds`, then `SIGKILL`.
On a recorder that window decides whether an in-flight recording survives:

```ts
async function gracefulExit(code = 0) {
  draining = true;                       // stop claiming new jobs
  if (currentJob) {
    try {
      await finalizeAndUpload(currentJob); // flush encoder, upload partial artifact
      await ackCurrent();                  // LREM so it isn't reclaimed+re-run
      await notifyWebhook(currentJob, 'partial'); // tell the app it was cut short
    } catch (e) { log.error('drain finalize failed', e); }
  }
  await redis.quit();
  process.exit(code);
}
process.on('SIGTERM', () => gracefulExit(0));
process.on('SIGINT',  () => gracefulExit(0));
```

**The grace-period decision (make it explicitly):**

- *Drain-partial* (above): finalize whatever you have in ~10–30 s, upload the
  partial file, ack. Keep `terminationGracePeriodSeconds` at ~45–60 s. Best for
  spot/preemptible nodes.
- *Run-to-completion*: set `terminationGracePeriodSeconds` to your
  `MAX_RECORDING_DURATION_MINUTES` and refuse to drain mid-meeting. Correct only
  on stable on-demand nodes with `restoreToOriginalReplicaCount`/PDBs; a long
  grace period delays every rollout.

If you drain-partial, **ack before exit** — otherwise the reclaimer re-queues a
meeting that already ended and a new bot joins a dead call.

## Kubernetes: Deployment worker vs Job-per-meeting

Two valid shapes:

1. **Long-lived Deployment of workers** (most common; matches KEDA). Each replica
   loops, but processes one meeting at a time and can serve many meetings over its
   life. KEDA scales the replica count on queue depth. Simpler ops, warm
   containers. Use this by default.

2. **One Kubernetes `Job` per meeting** (`EXIT_AFTER_ONE_JOB=true`). Maximum
   isolation — a fresh pod per meeting, guaranteed clean browser state, and
   `activeDeadlineSeconds` as a hard wall-clock kill. Downside: pod cold-start per
   meeting and you need a dispatcher creating Jobs (KEDA's `ScaledJob` can do this
   off queue depth). Use when residual browser state or noisy-neighbor risk is
   unacceptable.

Deployment worker resource block (right-size to your capture profile):

```yaml
resources:
  requests: { cpu: "1",    memory: "1.5Gi" }
  limits:   { cpu: "2",    memory: "2.5Gi" }   # headroom over ~1GB tab + encoder
terminationGracePeriodSeconds: 60               # matches drain-partial
```

- Set memory **request≈limit** for the tab so the scheduler reserves real RAM and
  the pod isn't the first evicted under node pressure.
- Add a `PodDisruptionBudget` so voluntary disruptions (node drain, upgrade) don't
  evict all recorders at once.
- For `ScaledJob`, set `.spec.jobTargetRef.activeDeadlineSeconds` a bit above
  `MAX_RECORDING_DURATION_MINUTES × 60` as a backstop against stuck bots.

## Checklist

- [ ] One job per container enforced in code (`/isbusy` 409) **and** infra (1 pod = 1 job).
- [ ] Worker acks with `LREM` in a `finally`; failure path re-queues or dead-letters.
- [ ] Artifact key is deterministic on `jobId` (safe re-run).
- [ ] `SIGTERM` drains: finalize → upload → **ack** → exit; grace period matches strategy.
- [ ] Child processes (Chromium/FFmpeg) supervised; a child crash fails the job, not silently hangs.
- [ ] `MAX_RECORDING_DURATION_MINUTES` / inactivity / lone-participant guards set so bots never linger and bill forever.
- [ ] Dead-letter list monitored/alerted; terminal vs retryable failures separated.
