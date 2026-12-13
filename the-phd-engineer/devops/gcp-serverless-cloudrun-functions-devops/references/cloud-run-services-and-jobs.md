# Cloud Run services, jobs, and worker pools — picking and tuning the primitive

Cloud Run is one control plane (the Cloud Run Admin API) with three resource
types on top of it, plus a fourth identity layer (Cloud Run functions) that
rides on top of the service resource type. All four share IAM, networking,
Secret Manager wiring, and execution environments — the differences that
matter are scaling model and traffic shape.

## Table of contents

- [Decision matrix](#decision-matrix)
- [Cloud Run functions: gen2 vs 1st gen, by the numbers](#cloud-run-functions-gen2-vs-1st-gen-by-the-numbers)
- [Services: concurrency, scaling, CPU](#services-concurrency-scaling-cpu)
- [Execution environments: gen1 (gVisor) vs gen2 (microVM)](#execution-environments-gen1-gvisor-vs-gen2-microvm)
- [Revisions and traffic splitting](#revisions-and-traffic-splitting)
- [Jobs: run to completion](#jobs-run-to-completion)
- [Worker pools: continuous non-HTTP work](#worker-pools-continuous-non-http-work)
- [Terraform](#terraform)
- [Gotchas](#gotchas)
- [Sources](#sources)

## Decision matrix

| | Service | Job | Worker pool |
|---|---|---|---|
| Traffic model | Inbound HTTP request | None — runs to completion | None — pulls/produces continuously |
| Public URL | Yes (`*.run.app` or custom domain) | No | No |
| Autoscaling | Yes, request-driven, to zero | N/A — fixed task count | Manual (`--instances=N`) on the GA gcloud surface; `AUTOMATIC` scaling mode exists in the Terraform/API schema — verify current CLI support before relying on it |
| Concurrency setting | Yes (`--concurrency`, up to 1000) | N/A | N/A — no per-request concept at all |
| Typical use | APIs, webhooks, UIs, Cloud Run functions | Batch/ETL, migrations, report generation | Pub/Sub/Kafka consumers, CI runners, GPU training loops |
| Deploy command | `gcloud run deploy` | `gcloud run jobs deploy` | `gcloud run worker-pools deploy` |

## Cloud Run functions: gen2 vs 1st gen, by the numbers

"Cloud Run functions" (current gen, backed by a real Cloud Run service) and
legacy "Cloud Run functions (1st gen)" (the old, non-Cloud-Run Cloud Functions
backend) are not the same platform wearing different names — the resource
ceilings are materially different:

| | Cloud Run functions (current) | 1st gen (legacy) |
|---|---|---|
| Max memory / CPU | 16 GiB / 4 vCPU | 8 GB / 2 vCPU |
| Max HTTP request timeout | 60 minutes | 9 minutes |
| Concurrent requests per instance | Up to 1000 | 1 (strictly sequential) |
| Traffic splitting across revisions | Yes | No |
| Container registry | Artifact Registry only | Artifact Registry or (deprecated) Container Registry |
| Backend | A real Cloud Run service | Separate, older internal infrastructure |
| Deploy | `gcloud run deploy --function` or `gcloud functions deploy --gen2` | `gcloud functions deploy --no-gen2` |

Function naming is normalized into the underlying Cloud Run service name:
`Function_1` → service `function-1` (uppercase lowered, underscores become
hyphens). If `--gen2`/`--no-gen2` is omitted from `gcloud functions deploy`,
gcloud resolves the generation from the `functions/gen2` config property, or —
if that's unset too — by looking up the target function's *existing*
generation. In a fresh CI environment with no config property set and no
existing function, that fallback chain can silently produce the generation you
didn't intend; pass `--gen2` explicitly.

## Services: concurrency, scaling, CPU

```bash
gcloud run deploy api \
  --image=us-docker.pkg.dev/PROJECT/repo/api:latest \
  --region=us-central1 \
  --concurrency=80 \
  --min-instances=0 --max-instances=100 \
  --cpu=1 --memory=512Mi \
  --cpu-boost --cpu-throttling \
  --execution-environment=gen2 \
  --timeout=300
```

- **`--concurrency`**: max simultaneous requests one instance will accept
  (1–1000). New services default to `80 × vCPU count` when deployed via
  CLI/Terraform, or a flat `80` via Console. Higher concurrency amortizes
  cold-start and idle-CPU cost across more requests, but only helps if your
  workload is I/O-bound enough that requests genuinely overlap without
  starving each other for CPU.
- **`--min-instances`/`--max-instances`** (revision-scoped, immutable —
  changing either deploys a new revision) vs **`--min`/`--max`**
  (service-scoped, mutable without a new revision, divided across whichever
  revisions are currently receiving traffic). Prefer the service-scoped form
  when you want to tune scaling without triggering a redeploy. Every service
  gets a default max-instances ceiling even if you never set one — it's a
  quota-backed safety net, not "unlimited by default."
- **`--scaling=SCALING`**: unified flag, `auto` or a positive integer for a
  fixed manual instance count service-wide.
- **`--cpu-throttling` / `--no-cpu-throttling`**: default (`--cpu-throttling`)
  is request-based billing — CPU is allocated only while a request is being
  processed, at instance start, and at shutdown; this is what "scale to zero"
  cost efficiency depends on. `--no-cpu-throttling` switches to instance-based
  billing (CPU always allocated for the instance's full lifecycle) — required
  for background work after you've already sent the response, in-memory
  caches that need upkeep between requests, or long-lived WebSocket/gRPC
  streams, but it means you're billed for idle time too.
- **`--cpu-boost` / `--no-cpu-boost`**: startup CPU boost, **on by default for
  new services**. Extra CPU is granted during container startup and for 10
  seconds after the instance reports ready, to shrink perceived cold-start
  latency — you're billed for the boosted CPU during that window (e.g., 2 CPU
  boosted to 4 CPU for a 15-second startup means paying for 4 CPU across that
  15s plus the following 10s, then 2 CPU normally after).
- **`--min-instances` cost tradeoff**: keeping instances warm with
  `min-instances > 0` incurs cost even while fully idle — it's the direct
  purchase of "no cold start," not a free scaling knob.

## Execution environments: gen1 (gVisor) vs gen2 (microVM)

```bash
gcloud run deploy api --image=IMAGE --execution-environment=gen2
gcloud run services update api --execution-environment=gen1
```

This is a **different gen1/gen2** from the Cloud Functions naming above — same
words, unrelated axis. Cloud Run's execution environment controls the sandbox
your container runs in:

| | gen1 (gVisor) | gen2 (microVM) |
|---|---|---|
| Sandbox | gVisor user-space kernel intercepts/reimplements syscalls | Full Linux kernel in a lightweight microVM |
| Syscall compatibility | Most, not all — unusual syscalls can fail | Complete |
| Cold start | Faster | Slightly slower (roughly 100–500 ms more, container-size dependent) |
| Sustained CPU/network throughput | Lower | Higher |
| Attack surface | Smaller (syscalls reimplemented, not passed through) | Larger (real kernel) |
| Pricing | Same | Same |

Default is gen2 for new Cloud Run functions. Pick gen1 only if you've hit a
specific gVisor incompatibility or need every last millisecond off cold start
and can't otherwise justify `min-instances > 0`; otherwise gen2's full syscall
compatibility and better sustained performance is the safer default for
general-purpose services.

## Revisions and traffic splitting

Every deploy creates an immutable **revision**; traffic is what you route to
it:

```bash
# Deploy without shifting traffic — validate the new revision first
gcloud run deploy api --image=NEW_IMAGE --no-traffic --tag=canary

# Send 10% of traffic to the canary tag, 90% to whatever's already serving
gcloud run services update-traffic api --to-tags=canary=10 --to-latest=90

# Once confident, cut over fully
gcloud run services update-traffic api --to-latest
```

`--tag` gives a revision its own stable URL
(`https://canary---api-HASH.run.app`) for direct testing before it takes any
percentage of the default URL's traffic — the standard Cloud Run canary/
blue-green pattern, no external load balancer required for the basic case.

## Jobs: run to completion

```bash
gcloud run jobs deploy nightly-etl \
  --image=us-docker.pkg.dev/PROJECT/repo/etl:latest \
  --region=us-central1 \
  --tasks=50 --parallelism=10 \
  --max-retries=3 --task-timeout=30m \
  --set-env-vars=MODE=production

gcloud run jobs execute nightly-etl --region=us-central1 --wait
```

- **`--tasks`** (default `1`, up to 10,000): number of task instances that
  must run to completion for the execution to be "done."
- **`--parallelism`**: cap on how many tasks run concurrently; must be ≤
  `--tasks`.
- **`--max-retries`** (default `3`, range 0–10): per-task restart budget on
  failure — `0` means run once, never retry.
- **`--task-timeout`** (default 10 minutes, max 7 days, capped at 1 hour for
  GPU-attached tasks): per-attempt deadline; each retry gets a fresh timeout
  window.

Each task container receives three environment variables so your code can
shard deterministically and detect retries:

| Env var | Meaning |
|---|---|
| `CLOUD_RUN_TASK_INDEX` | 0-based index of this task, `0` to `tasks - 1` |
| `CLOUD_RUN_TASK_COUNT` | Total task count for this execution |
| `CLOUD_RUN_TASK_ATTEMPT` | Which retry attempt this is (0 = first try) |

```python
import os

task_index = int(os.environ.get("CLOUD_RUN_TASK_INDEX", "0"))
task_count = int(os.environ.get("CLOUD_RUN_TASK_COUNT", "1"))
# Shard a fixed input list deterministically across tasks:
my_shard = full_input_list[task_index::task_count]
```

Trigger a job three ways: one-off (`gcloud run jobs execute`), on a schedule
(Cloud Scheduler configured to call the Cloud Run Admin API's
`jobs.run` method with an OAuth/OIDC token), or as a step in a Workflows
definition. Because retries re-run the *same* task index from scratch, jobs
must be **idempotent per task** — write results keyed by `CLOUD_RUN_TASK_INDEX`
(or check-then-write / upsert semantics) rather than assuming exactly-once
execution.

## Worker pools: continuous non-HTTP work

GA as of April 2026 — the newest of the three primitives, purpose-built for
work that's continuous but never answers an inbound request: Pub/Sub or Kafka
consumers, Redis task-queue workers, self-hosted CI runners (e.g., GitHub
Actions runners), and distributed LLM training/fine-tuning loops. Google states
worker pools run roughly 40% cheaper than a service or job contorted into
faking the same always-on background workload.

```bash
gcloud run worker-pools deploy kafka-consumer \
  --image=us-docker.pkg.dev/PROJECT/repo/consumer:latest \
  --region=us-central1 \
  --instances=5 \
  --cpu=2 --memory=2Gi \
  --network=default --subnet=default --vpc-egress=private-ranges-only
```

As installed and verified here (gcloud SDK 575.0.0), `worker-pools deploy`
exposes:

- **`--instances=N`**: the *only* scaling knob on the stable CLI surface —
  "a positive integer to configure manual scaling with the given integer as a
  fixed instance count." There is no `--min-instances`, `--max-instances`,
  `--concurrency`, `--ingress`, or `--allow-unauthenticated` flag — worker
  pools have no inbound request path for any of those to apply to.
- **`--no-promote`** and `gcloud run worker-pools update-instance-split
  --to-latest`: the worker-pool analog of traffic splitting — here it's
  *instance* splitting across revisions, since there's no request traffic to
  split.
- GPU support: `--gpu-type`, `--gpu-zonal-redundancy` — worker pools are one of
  the three resource types (with services and jobs) that can attach NVIDIA L4
  or RTX PRO 6000 (Blackwell) GPUs.
- Same volumes, secrets, env vars, Cloud SQL, and service-account flags as
  services and jobs.

The `google_cloud_run_v2_worker_pool` Terraform resource documents a richer
`scaling` block than the gcloud CLI currently exposes — `scaling_mode`
(`MANUAL`, default, or `AUTOMATIC`), plus `min_instance_count`/
`max_instance_count` for the automatic case, alongside `manual_instance_count`
for the fixed case. Flagged explicitly: confirm whether `AUTOMATIC` scaling
mode is reachable and stable for your use case before depending on it — the GA
gcloud CLI surface as verified here only demonstrates manual scaling.

## Terraform

```hcl
resource "google_cloud_run_v2_service" "api" {
  name                = "api"
  location            = "us-central1"
  deletion_protection = false
  ingress             = "INGRESS_TRAFFIC_ALL"

  template {
    scaling {
      min_instance_count = 0
      max_instance_count = 10
    }

    vpc_access {
      network_interfaces {
        network    = "default"
        subnetwork = "default"
        tags       = ["cloud-run-api"]
      }
    }

    containers {
      image = "us-docker.pkg.dev/PROJECT/repo/api:latest"

      resources {
        limits            = { cpu = "1", memory = "512Mi" }
        cpu_idle          = true  # true == request-based billing (--cpu-throttling)
        startup_cpu_boost = true
      }

      env {
        name = "DB_PASSWORD"
        value_source {
          secret_key_ref {
            secret  = "db-password"
            version = "2"
          }
        }
      }
    }
  }

  traffic {
    type    = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST"
    percent = 100
  }
}

resource "google_cloud_run_v2_job" "nightly_etl" {
  name     = "nightly-etl"
  location = "us-central1"

  template {
    template {
      containers {
        image = "us-docker.pkg.dev/PROJECT/repo/etl:latest"
      }
      max_retries = 3
      timeout     = "1800s"
    }
    task_count  = 50
    parallelism = 10
  }
}

resource "google_cloud_run_v2_worker_pool" "kafka_consumer" {
  name                 = "kafka-consumer"
  location             = "us-central1"
  deletion_protection  = false

  template {
    containers {
      image = "us-docker.pkg.dev/PROJECT/repo/consumer:latest"
    }
  }

  scaling {
    scaling_mode          = "MANUAL"
    manual_instance_count = 5
  }
}
```

## Gotchas

- **Assuming `min-instances=1` on a service is "basically a worker pool."** It
  isn't — a service instance kept warm with no traffic still bills as an idle
  Cloud Run instance under request-based rules, and gets no worker-pool
  pricing. If the work is truly continuous and non-HTTP, migrate it to the
  resource that actually matches the traffic shape.
- **`--max-retries` and `--task-timeout` on jobs apply per task attempt, not
  per job.** A job with `--tasks=50 --max-retries=3` can execute up to 200 task
  attempts in the worst case (50 tasks × up to 4 attempts each) — budget
  downstream side effects (API quota, database writes) accordingly, and make
  every task idempotent.
- **Revision-scoped `--min-instances`/`--max-instances` silently deploys a new
  revision.** If a deploy pipeline expects "just a config change, no new
  image," use the service-scoped `--min`/`--max` instead — the revision-scoped
  flags are for when a new revision was already going to happen.
- **Worker pools are not "scale to zero" the way services are.** The usual
  Cloud Run cost story of "no compute charge while idle" does not apply once
  `manual_instance_count > 0` — those instances run continuously by design and
  bill accordingly. The often-cited 40%-cheaper figure is *relative to* faking
  the same always-on workload with a service or job, not relative to zero.
- **Cloud Run functions inherit every Cloud Run service knob**, including ones
  that are easy to forget apply to "just a function": execution environment,
  CPU throttling/boost, VPC egress, and min/max instances are all configurable
  on a Cloud Run function exactly as on any other service.

## Sources

- [Compare Cloud Run functions](https://docs.cloud.google.com/run/docs/functions/comparison)
- [Cloud Run functions release notes](https://docs.cloud.google.com/functions/docs/release-notes)
- [About instance autoscaling](https://docs.cloud.google.com/run/docs/about-instance-autoscaling)
- [Configure CPU limits for services](https://docs.cloud.google.com/run/docs/configuring/services/cpu)
- [Select an execution environment](https://docs.cloud.google.com/run/docs/configuring/execution-environments)
- [Create jobs](https://docs.cloud.google.com/run/docs/create-jobs)
- [Set maximum retries for jobs](https://docs.cloud.google.com/run/docs/configuring/max-retries)
- [Deploy worker pools to Cloud Run](https://docs.cloud.google.com/run/docs/deploy-worker-pools)
- [Manage worker pools](https://docs.cloud.google.com/run/docs/managing/workerpools)
- [google_cloud_run_v2_service](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/cloud_run_v2_service), [_job](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/cloud_run_v2_job), [_worker_pool](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/cloud_run_v2_worker_pool) — hashicorp/google provider
- `gcloud run deploy --help`, `gcloud run jobs deploy --help`, `gcloud run worker-pools deploy --help` — verified against installed SDK 575.0.0
