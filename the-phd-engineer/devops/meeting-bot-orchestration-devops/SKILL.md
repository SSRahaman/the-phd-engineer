---
name: meeting-bot-orchestration-devops
description: >-
  Operate and scale a fleet of real-time meeting bots (Google Meet, Zoom,
  Microsoft Teams) as a control plane — the orchestration layer above
  per-platform join logic. Covers the single-job-per-container execution model
  (one Playwright/Chromium tab per worker, crash isolation, graceful drain,
  idempotent jobs, dead-letter), a Redis reliable queue (LPUSH/RPUSH enqueue,
  BLMOVE processing-list claim, visibility-timeout reclaimer), queue-depth
  autoscaling via KEDA's Redis-lists scaler with scale-to-zero, the Chrome
  sidecar + DevTools Protocol capture pattern (CDP on port 9222,
  --auto-accept-this-tab-capture, --remote-allow-origins, Xvfb),
  HMAC-SHA256-signed webhooks (X-Webhook-Signature, replay windows, timing-safe
  verify), token-and-IP-allowlisted realtime WebSockets, and 12-factor
  multi-cloud Terraform deploys to AWS/GCP/Utho with S3/Azure-Blob/GCS artifact
  storage. Anchored to screenappai/meeting-bot, meetingbot/meetingbot, recallai
  and dunkbing. Use this whenever you schedule, queue, autoscale, containerize,
  secure, or deploy meeting-recorder/notetaker bots at fleet scale — even phrased
  as "my recorder bots keep OOMing", "autoscale workers on queue depth", or
  "deploy the bot fleet". Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

# Orchestrating meeting-bot fleets — single-job workers, queues, sidecars, webhooks

This is the **control plane** for meeting bots, not the join logic. The
per-platform DOM sequences, capture, and transcription live in the `meeting-bots`
skill; this skill answers the operational half: *how do I run hundreds of these
heavy, brittle browser bots concurrently, safely, and cheaply?*

## The mental model

A meeting bot is a **stateful, CPU/RAM-heavy, single-tenant process**: one
Chromium tab with a live WebRTC session plus an encoder eats ~1 GB RAM and a
core, and it holds that meeting for its entire duration. Three consequences drive
every decision here:

1. **One job per container.** You cannot safely multiplex meetings inside a
   worker — concurrency means the OOM-killer reaps a random tab and you lose an
   unrelated customer's recording. The unit of scale is the *container*, not the
   thread. → `references/single-job-worker-model.md`.
2. **Bursty, unpredictable demand → a queue, not a request/response.** Meetings
   cluster on the hour. Accept jobs onto a **Redis reliable queue** and let a
   horizontally-scaled worker pool pull **one** each. Autoscale on *queue depth*,
   not CPU (a joining-but-idle bot has low CPU yet must not be preempted).
   → `references/redis-queue-and-autoscaling.md`.
3. **The bot is the blast-radius boundary.** Crash isolation, graceful drain, and
   per-meeting teardown are the reliability story. When the job ends the worker
   uploads its artifact, acks, and *exits* — a fresh container takes the next job,
   so no state leaks between meetings.

Everything else (sidecar capture, signed webhooks, 12-factor multi-cloud deploy)
serves those three facts.

## Current snapshot (verified 2026-07-17 — refresh monthly)

| Fact | Value | Note |
|---|---|---|
| Reference orchestrator | **screenappai/meeting-bot** | TypeScript · Node 20+ · Express · Playwright · MIT · `ghcr.io/screenappai/meeting-bot`. Single-job model, Redis queue, CDP sidecar, HMAC webhooks, S3/Azure storage. |
| IaC-fleet reference | **meetingbot/meetingbot** | TS (Next.js/Express/tRPC/Drizzle) + **HCL/Terraform → AWS ECS**, PostgreSQL, S3 state + DynamoDB lock. |
| Go implementation | **dunkbing/meeting-bot** | Golang recorder (Meet/Zoom/Teams). |
| Proprietary benchmark | **recallai** | Real-time WS is real: `wss://meeting-data.bot.recall.ai/api/v1/transcript` (audio buffers, transcripts, participant events) + Output-Media API. |
| Redis reliable-queue primitive | **`BLMOVE`** | Since Redis **6.2.0**; `BRPOPLPUSH` deprecated. `BLMOVE src dst RIGHT LEFT timeout` == old `BRPOPLPUSH src dst timeout`. |
| Autoscaler | **KEDA Redis-lists scaler** | `type: redis`, `listName`/`listLength`; `minReplicaCount: 0` for scale-to-zero; defaults `pollingInterval 30s`, `cooldownPeriod 300s`, `maxReplicaCount 100`. |
| Capture flag (Meet) | **`--auto-accept-this-tab-capture`** | Auto-selects the current tab for `getDisplayMedia`, no human click. |
| CDP change | **Chromium M113+** | forces `--remote-debugging-address` to `127.0.0.1`; connecting from another container needs `--remote-allow-origins` + same-netns/proxy. Port **9222**, no auth. |
| Webhook signing | **HMAC-SHA256**, header `X-Webhook-Signature` | Sign `timestamp.rawBody`; verify timing-safe; reject age > ~300 s (Stripe default tolerance 5 min). |
| Utho support | **`uthoplatforms/utho`** TF provider + S3-compatible object storage | Provider on the Terraform Registry (verify current version); buckets via S3 API. |

Verify repo versions and env-var names against the live repos before quoting —
they evolve. The env names below match screenappai/meeting-bot at time of writing.

## The topology

```
                       POST /google|microsoft|zoom/join            HMAC webhook  ──► your app
   client ─────────────────────────────►  API service  ──RPUSH──►  Redis list  (jobs:meetbot:list)
                                                                        │
                                                    BLMOVE (claim, one) │  processing list
                                                                        ▼          (jobs:meetbot:processing)
                                      ┌───────────────────── worker pod (1 job) ─────────────────────┐
   KEDA watches list depth  ───────► │  orchestrator container  ──CDP:9222──►  chrome sidecar (Xvfb) │
   scales 0..N workers               │  join → capture → encode → upload artifact → ack (LREM) → exit│
                                      └───────────────────────────────────────────────────────────────┘
                                                                        │  put object
                                                                        ▼
                                                        S3 / Azure Blob / GCS / Utho / MinIO
```

## Production map

### 1. Single-job execution & worker lifecycle
One meeting per container is the load-bearing rule. Guard it with a busy flag
(`GET /isbusy` returns 409 when occupied), isolate Chromium/FFmpeg as child
processes so a crash takes down one job not the fleet, and handle `SIGTERM` as a
**drain** (stop pulling, finish the in-flight meeting, upload, ack, exit 0). Jobs
must be **idempotent** (job id + idempotent artifact key) because a reliable queue
is at-least-once; exhausted retries go to a **dead-letter** list.
Worker loop, drain handler, K8s Job-vs-Deployment tradeoff, `activeDeadlineSeconds`
→ `references/single-job-worker-model.md`.

### 2. Redis reliable queue & queue-depth autoscaling
Never `RPOP`/`BRPOP` — a worker that dies after popping loses the job. Use the
**processing-list** pattern: atomic claim with `BLMOVE queue processing RIGHT LEFT
5`, a side hash of claim timestamps, and a **reclaimer** that re-queues anything
older than the visibility timeout. Autoscale the worker Deployment with **KEDA's
Redis-lists scaler** on `listLength`; set `minReplicaCount: 0` to scale to zero
between meetings (mind Chromium cold-start). Cap `maxReplicaCount` to your
platform-account/IP budget as backpressure. Schedule "join at start time" with a
`ZADD` delayed queue. Full worker + reclaimer code, Lua ack, the complete
`ScaledObject`, SQS-scaler alternative → `references/redis-queue-and-autoscaling.md`.

### 3. Browser sidecar + Chrome DevTools Protocol
For platforms with no media API you drive the *web client* and capture its tab.
Run two containers sharing a network namespace: a **Node orchestrator** and a
**Chrome sidecar** exposing **CDP on 9222**; connect with
`chromium.connectOverCDP('http://127.0.0.1:9222')`. Chromium must be **headful
under Xvfb** for reliable WebRTC/mediacapture. Launch flags that matter:
`--auto-accept-this-tab-capture` (silent Meet tab capture),
`--use-fake-ui-for-media-stream`, `--remote-debugging-port=9222`,
`--remote-allow-origins=*` (M113+), and a large `/dev/shm` or `--disable-dev-shm-usage`
so Chromium doesn't crash. Dockerfile.chrome-cdp, docker-compose, and the K8s
2-container Pod → `references/browser-sidecar-cdp.md`.

### 4. Webhook & realtime-WS security
Callbacks are signed **HMAC-SHA256** over `timestamp.rawBody`, delivered in
`X-Webhook-Signature` (+ a timestamp header). Receivers verify **timing-safe**,
reject deliveries outside a ~5-minute window, and de-dupe on delivery id to stop
replays. Rotate secrets by verifying against *any* currently-valid key while
signing with the newest. Live transcript/event WebSockets (`/ws/rt`) are gated by
a **shared token + IP allowlist**, `wss` only, token in a header (not the URL, it
leaks to logs). Sign/verify code, rotation, WS upgrade auth →
`references/webhooks-and-ws-security.md`.

### 5. 12-factor multi-cloud Terraform deploy
Every knob is an **env var** (Twelve-Factor) so the *same image* runs on AWS, GCP,
or Utho with zero code change; backing services (Redis, object store) are attached
by URL. Terraform is split into reusable `modules/` (network, redis, object-store,
worker-service, autoscaler) consumed by thin per-cloud `envs/`. Storage is
abstracted behind `STORAGE_PROVIDER` (S3 / Azure Blob / GCS / Utho / MinIO).
Secrets never land in state — inject from Secrets Manager / GCP Secret Manager /
K8s Secrets at runtime and mark TF vars `sensitive`. Module layout, per-cloud HCL,
remote-state backend → `references/multicloud-terraform-deploy.md`.

## Production checklist & the pitfalls that actually bite

- **Concurrency = OOM.** Two meetings in one container will OOM-kill a tab under
  load. Enforce one-job-per-container in code (busy flag) *and* infra (one pod =
  one job). Don't "optimize" by packing bots.
- **Autoscale on queue depth, not CPU.** A bot waiting in the lobby is near-idle;
  CPU-based HPA scales it down and drops the meeting. Use KEDA `listLength`.
- **Reliability requires the processing list.** Plain `BRPOP` loses jobs on crash.
  If you skip the reclaimer, a pod evicted mid-meeting silently drops the job.
- **`terminationGracePeriodSeconds` must cover your drain.** A 30 s default
  `SIGKILL`s an active recording. Either drain fast (upload partial + ack) or set
  the grace period to your max recording length; know which you chose.
- **Never expose CDP 9222.** It is unauthenticated remote control of the browser
  (file:// read included). Keep it on loopback/pod-internal; `--remote-allow-origins`
  is an allow-list, not auth.
- **`/dev/shm` too small crashes Chromium.** Default 64 MB tab-crashes under
  WebRTC. Mount a 1–2 GB shm or pass `--disable-dev-shm-usage`.
- **Verify webhooks over the RAW body.** Re-serializing parsed JSON changes bytes
  and breaks HMAC. Capture the raw buffer before any body parser.
- **Scale-to-zero has a cold start.** First job after idle waits on image pull +
  Chromium warm-up (tens of seconds). Keep a warm floor (`minReplicaCount: 1`) if
  join latency is user-visible; scale-to-zero only if cost dominates.
- **Cap `maxReplicaCount` to your account budget.** Signed-in bot profiles and
  source IPs are finite; unbounded scale-out gets your accounts flagged/blocked.
- **Consent is legal, not optional.** Fleet scale multiplies liability — the bot
  must announce itself; many jurisdictions require all-party consent.

## Reference index

| Read when you need to… | File |
|---|---|
| Design the worker: one-job guard, drain, crash isolation, idempotency, DLQ, K8s Job vs Deployment | `references/single-job-worker-model.md` |
| Build the reliable queue + reclaimer and autoscale on depth (KEDA / SQS, scale-to-zero, backpressure) | `references/redis-queue-and-autoscaling.md` |
| Wire the orchestrator↔Chrome sidecar, CDP flags, Xvfb, compose + K8s 2-container Pod | `references/browser-sidecar-cdp.md` |
| Sign/verify webhooks, stop replays, rotate secrets, secure the realtime WS | `references/webhooks-and-ws-security.md` |
| Ship the same image to AWS/GCP/Utho with 12-factor env + Terraform modules | `references/multicloud-terraform-deploy.md` |

Pair with: `meeting-bots` (per-platform join/capture/transcription), `nodejs`
(child_process, OOM, Permission Model), `postgresql` (job/metadata store), and
any `*-devops` sibling for the surrounding platform.
