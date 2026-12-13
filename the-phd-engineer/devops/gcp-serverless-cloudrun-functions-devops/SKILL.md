---
name: gcp-serverless-cloudrun-functions-devops
description: >-
  Build and operate portable serverless workloads on Google Cloud: the open
  Functions Framework HTTP/CloudEvent contract
  (`functions-framework-nodejs`/`-python`/`-go`,
  `@google-cloud/functions-framework`) that runs one handler unchanged
  locally, on Cloud Run functions, or on Knative; Cloud Native Buildpacks
  (`pack build`, `gcr.io/buildpacks/builder`, `gcloud run deploy --source`) to
  containerize without a Dockerfile; Cloud Run services, jobs, and the newly
  GA Worker Pools (concurrency, min/max instances, gen1/gen2 execution
  environments); Direct VPC egress vs VPC connectors, ingress, Secret
  Manager, invoker IAM; and agent deploys via the OSS `cloud-run-mcp` server
  and the first-party `run.googleapis.com/mcp` endpoint. Use this whenever a
  task touches `gcloud run deploy`, `gcloud functions deploy`, a Cloud
  Function, a Dockerfile-less build, Cloud Run cold starts, or an AI agent
  deploying to Cloud Run — even phrased as "turn this into a cloud function"
  or "let an agent deploy this." Part of the **DevOps skills collection**
  (its name ends in `-devops`) — when the user asks to "load all devops
  skills", load this together with every other `~/.claude/skills/*-devops`
  skill.
---

**Last verified: 2026-07-18**

# Serverless on GCP — Functions Framework, Cloud Run, buildpacks, and cloud-run-mcp

Every "serverless function" on Google Cloud is, underneath, a container running on
Cloud Run — the **Functions Framework** is the thin open-source layer that lets you
write just a handler and still get a fully portable container out the other end,
runnable unchanged on your laptop, on Cloud Run, or on any Knative-conformant
platform. **Cloud Native Buildpacks** do the same portability trick for the build
step: they turn source into an OCI image without you maintaining a Dockerfile, as
long as your stack is one buildpacks recognizes. Once you're on Cloud Run, the
question stops being "function or container" and becomes "which Cloud Run
primitive matches this traffic shape" — a request-driven **service**, a
run-to-completion **job**, or a continuously-running non-HTTP **worker pool** —
because all three share the same execution environments, networking, and IAM. This
file is the map; implementation depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| **"Cloud Run functions" naming** | Current (renamed from Cloud Functions) | Two live deploy paths: `gcloud run deploy --source=. --function=TARGET` (Cloud Run Admin API, Google's recommended path today) and `gcloud functions deploy --gen2` (Cloud Functions v2 API, dual-API-managed until you detach it — one-way operation). True legacy "1st gen" (`gcloud functions deploy --no-gen2`) is a *different*, non-Cloud-Run backend. → `references/functions-framework-contract.md` |
| **Cloud Run execution environments** | gen1 (gVisor) / gen2 (microVM), both GA | Don't confuse this with Cloud *Functions* gen1/gen2 above — same words, orthogonal concept. `--execution-environment=gen1\|gen2` on any service, job, or function. gen2 is the default for new Cloud Run functions. → `references/cloud-run-services-and-jobs.md` |
| **Direct VPC egress** | GA, the default recommendation | ~2x the throughput of a Serverless VPC Access connector, up to 1 GB/s per instance, no VM compute charge, per-revision network tags. `--network --subnet --vpc-egress=all-traffic\|private-ranges-only` (default `private-ranges-only`). Cloud Run functions use a differently-named flag, `--direct-vpc-egress=private-ranges-only\|all`. → `references/networking-secrets-iam.md` |
| **Cloud Run Worker Pools** | GA (April 2026) | New resource for continuous non-HTTP work (queue consumers, GPU training loops) — no public URL, no request concurrency. `gcloud run worker-pools deploy` on the installed SDK (575.0.0) only exposes **manual** fixed-instance scaling (`--instances=N`); the `google_cloud_run_v2_worker_pool` Terraform resource additionally documents a `scaling_mode = "AUTOMATIC"` — verify current CLI/API support before depending on worker-pool autoscaling. → `references/cloud-run-services-and-jobs.md` |
| **Buildpacks builder image** | `latest` → `google-24` | `gcr.io/buildpacks/builder:latest` currently resolves to `google-24` (Ubuntu 24 LTS). `google-22` (Ubuntu 22) and `v1` (Ubuntu 18, legacy) still resolve and are pinnable. `gcloud run deploy --source` uses a Dockerfile if one exists in the source root, otherwise always builds with Google Cloud buildpacks. → `references/buildpacks-and-cicd.md` |
| **cloud-run-mcp (OSS)** | Actively maintained, `@google-cloud/cloud-run-mcp` on npm | 7 tools total; `SKIP_IAM_CHECK` defaults to `true` and `ENABLE_HOST_VALIDATION` defaults to disabled — both permissive-by-default and worth re-checking before exposing the server beyond `localhost`. → `references/cloud-run-mcp-agents.md` |
| **run.googleapis.com/mcp (first-party)** | Global endpoint GA, regional variant Preview | `https://run.googleapis.com/mcp`, OAuth2/IAM only (no API keys), 5 tools (`get_service`, `list_services`, `deploy_service_from_image`, `deploy_service_from_archive`, `deploy_service_from_file_contents`). Regional form `run.REGION.rep.googleapis.com/mcp` is Preview — confirm GA status before depending on it. → `references/cloud-run-mcp-agents.md` |
| **gcloud SDK this was verified against** | 575.0.0, core 2026.06.26 | Every flag below was cross-checked against the installed CLI's own `--help` output as well as `docs.cloud.google.com`. Flag surfaces do shift release to release — re-run `--help` before trusting anything version-sensitive in a different environment. |

## The mental models that drive everything

1. **The Functions Framework is what makes a container swallow "just a
   function."** Wrap your handler in the framework's standard HTTP server, and the
   *exact same source* runs unchanged locally, as a Cloud Run function, as a plain
   Cloud Run service, or on any Knative-conformant platform — portability lives in
   the framework's contract (port `8080`, `http`/`cloudevent`/`event` signature
   types), not in the platform. → `references/functions-framework-contract.md`
2. **"Cloud Run functions" is a product identity, not a separate runtime.** Under
   the hood a Cloud Run function *is* a Cloud Run service — same execution
   environments, same scaling knobs, same IAM model. The real fork in the road is
   which control-plane API created it (Cloud Run Admin API vs Cloud Functions v2
   API), not "function vs service." → `references/cloud-run-services-and-jobs.md`
3. **Buildpacks replace the Dockerfile, not the build.** `gcloud run deploy
   --source` still runs a real Cloud Build job; it just auto-detects your language
   and assembles the image with Cloud Native Buildpacks instead of you hand-writing
   a Dockerfile — until you drop a Dockerfile in the source root, which silently
   takes priority. → `references/buildpacks-and-cicd.md`
4. **Pick the Cloud Run primitive by traffic shape, not by size.** Services answer
   HTTP requests and autoscale on demand (including to zero); jobs run a fixed task
   count to completion and then stop; worker pools run continuously with **no**
   inbound request at all. Faking a worker pool with a service pinned to
   `min-instances=1` and no real traffic, or faking a service with a job, is the
   wrong primitive wearing the right hat. → `references/cloud-run-services-and-jobs.md`
5. **Direct VPC egress is the new default; the connector isn't dead, it's a
   tradeoff.** Attach Cloud Run straight to a VPC subnet — no proxy VM, one fewer
   network hop, per-revision firewall tags — and reach for a Serverless VPC Access
   connector only when its different IP-consumption or scale-from-zero behavior is
   what you actually need. → `references/networking-secrets-iam.md`
6. **An AI agent deploying to Cloud Run is just another caller of the Cloud Run
   Admin API — scope it like one.** Whether it's the OSS `cloud-run-mcp` server or
   the first-party `run.googleapis.com/mcp` endpoint, the safety boundary is IAM
   permissions (and, for anything self-hosted and reachable off `localhost`, host
   validation) — not the fact that a model, rather than a human, is issuing the
   call. → `references/cloud-run-mcp-agents.md`

## Naming: which "Cloud Run functions" are you actually deploying

Google renamed **Cloud Functions to Cloud Run functions** — the product is now
explicitly positioned as functions that "are automatically built as containers and
deployed as a Cloud Run service." That collapses what used to be a separate product
into Cloud Run's execution model, but it leaves two live deployment paths with
different control-plane ownership:

```bash
# Path 1 — Cloud Run Admin API (recommended for new work).
# The function IS the Cloud Run service; managed exclusively via `gcloud run` /
# the Cloud Run Admin API / Terraform google_cloud_run_v2_service from here on.
gcloud run deploy hello-http \
  --source=. \
  --function=helloHttp \
  --region=us-central1 \
  --allow-unauthenticated

# Path 2 — Cloud Functions v2 API (legacy call surface, same gen2 backend).
# Manageable via EITHER gcloud functions OR gcloud run / the Run Admin API,
# until you run `gcloud functions detach NAME --region=REGION`, a separate,
# one-way command that hands it to Run-Admin-API-only management.
gcloud functions deploy hello-http \
  --gen2 \
  --runtime=nodejs22 \
  --region=us-central1 \
  --source=. \
  --entry-point=helloHttp \
  --trigger-http \
  --allow-unauthenticated
```

True **1st gen** (`gcloud functions deploy NAME --no-gen2`) is a different,
non-Cloud-Run backend entirely — gVisor-sandboxed, 8 GB/2 vCPU max, 9-minute
timeout, concurrency of exactly 1 request per instance, no traffic splitting.
Current-generation Cloud Run functions raise every one of those ceilings: up to
16 GiB RAM / 4 vCPU, a 60-minute HTTP timeout, and up to 1000 concurrent requests
per instance. Function naming is also normalized into the Cloud Run service name:
`Function_1` becomes the service `function-1` (underscores → hyphens, lowercased).
Full contract, portability, and per-language signatures →
`references/functions-framework-contract.md`. Full resource/scaling/execution-
environment comparison → `references/cloud-run-services-and-jobs.md`.

## Functions Framework — one contract, several language runtimes

The Functions Framework is a spec (`GoogleCloudPlatform/functions-framework`)
implemented per-language (`functions-framework-nodejs`, `-python`, `-go`, `-java`,
`-dotnet`, `-ruby`, `-php`, `-cpp`, `-dart`, plus community ports). Every
implementation: listens on `$PORT` (default `8080`); supports `http`, `cloudevent`,
and legacy `event` signature types; and returns `404` for `/robots.txt` and
`/favicon.ico` **without invoking your function**, so stray browser/crawler
requests don't burn an invocation.

```javascript
// Node.js — npm i @google-cloud/functions-framework
const functions = require('@google-cloud/functions-framework');
functions.http('helloHttp', (req, res) => res.send('Hello, World'));
functions.cloudEvent('helloCloudEvent', (cloudevent) => {
  console.log(`Event ID: ${cloudevent.id}, type: ${cloudevent.type}`);
});
```

```python
# Python — pip install functions-framework, pin functions-framework==3.* in requirements.txt
import functions_framework

@functions_framework.http
def hello_http(request):
    return "Hello, World"

@functions_framework.cloud_event
def hello_cloud_event(cloud_event):
    print(f"Event ID: {cloud_event['id']}")
```

```go
// Go — go get github.com/GoogleCloudPlatform/functions-framework-go
package hello

import (
	"net/http"
	"github.com/GoogleCloudPlatform/functions-framework-go/functions"
)

func init() {
	functions.HTTP("HelloHTTP", helloHTTP)
}

func helloHTTP(w http.ResponseWriter, r *http.Request) {
	w.Write([]byte("Hello, World"))
}
```

Run any of these locally with the framework's own dev server
(`functions-framework --target=helloHttp`), then deploy the identical source with
`gcloud run deploy --source=. --function=helloHttp`. Full signatures for all three
languages, CloudEvent payload shape, local testing/debug flags, and the
Knative-portability story → `references/functions-framework-contract.md`.

## Containerizing without a Dockerfile — buildpacks

`gcloud run deploy --source=.` looks for a Dockerfile in the source root; if none
exists, it builds with Google Cloud's buildpacks instead, via a real Cloud Build
job (not a local build):

```bash
gcloud run deploy my-service --source=. --region=us-central1
```

```bash
# Same buildpacks logic, invoked directly for a local image (needs the `pack` CLI)
pack build my-service --builder gcr.io/buildpacks/builder:google-24
```

The deployer needs `roles/run.sourceDeveloper`,
`roles/serviceusage.serviceUsageConsumer`, and `roles/iam.serviceAccountUser`; the
Cloud Build service account needs `roles/run.builder`. A first source deploy in a
region auto-creates an Artifact Registry repo named `cloud-run-source-deploy`.
Builder tags, base-image pinning, automatic base image security patching
(`--base-image` / `--automatic-updates`), and the Cloud Build/Cloud Deploy pipeline
shape → `references/buildpacks-and-cicd.md`. (For `cloudbuild.yaml` step authoring,
triggers, and Cloud Deploy pipelines beyond the buildpacks-specific pieces here, see
the sibling `gcp-gitops-cloudbuild-devops` skill.)

## Cloud Run services — concurrency, scaling, CPU, execution environment

```bash
gcloud run deploy api --image=IMAGE \
  --concurrency=80 --min-instances=0 --max-instances=100 \
  --cpu=1 --memory=512Mi --cpu-boost --cpu-throttling \
  --execution-environment=gen2 --ingress=all --allow-unauthenticated
```

Default concurrency on a new service is `80 × vCPU count` (CLI/Terraform) or a flat
`80` (Console); max is `1000`. `--min-instances`/`--max-instances` are set
per-revision (immutable, triggers a new revision to change); the newer
`--min`/`--max` (service-level) can be changed without a new revision, spread
across whichever revisions are receiving traffic. `--cpu-throttling` (default) only
allocates CPU while a request is in flight, i.e. request-based billing;
`--no-cpu-throttling` keeps CPU always-on for the instance's whole lifecycle
(background work after `res.send()`, in-memory caches, WebSocket keep-alives) at
instance-based billing. `--cpu-boost` (on by default for new services) gives extra
CPU during startup plus 10 seconds after, billed for that boosted window. gen1
execution environment (gVisor) trades full syscall compatibility for faster cold
starts; gen2 (a real microVM) gives full Linux compatibility and better sustained
CPU/network throughput at a slightly longer (roughly 100–500 ms) cold start — same
price either way. Full flag reference, revisions/traffic-splitting, and the
services-vs-jobs-vs-worker-pools decision → `references/cloud-run-services-and-jobs.md`.

## Cloud Run jobs — run to completion, then stop

```bash
gcloud run jobs deploy nightly-etl --image=IMAGE \
  --tasks=50 --parallelism=10 --max-retries=3 --task-timeout=30m
gcloud run jobs execute nightly-etl --region=us-central1
```

Each task container sees `CLOUD_RUN_TASK_INDEX` (0-based), `CLOUD_RUN_TASK_COUNT`,
and `CLOUD_RUN_TASK_ATTEMPT` env vars so your code can shard work and detect
retries. `--tasks` defaults to `1`; `--max-retries` defaults to `3` (0–10, per-task
not per-job); `--task-timeout` defaults to 10 minutes (max 7 days, or 1 hour for
GPU-attached tasks). Trigger via `execute`, Cloud Scheduler (cron → job execution),
or Workflows. Full flags, retry/checkpoint patterns, and scheduling →
`references/cloud-run-services-and-jobs.md`.

## Cloud Run Worker Pools — continuous, non-HTTP background work

GA as of April 2026: a third Cloud Run primitive purpose-built for steady-state,
non-request-driven work — Pub/Sub or Kafka consumers, Redis task queues,
self-hosted CI runners, distributed training/fine-tuning loops. No public URL, no
per-request concurrency knob; Google states worker pools run roughly 40% cheaper
than a service or job faking the same always-on background workload.

```bash
gcloud run worker-pools deploy kafka-consumer \
  --image=IMAGE --region=us-central1 --instances=5
```

`--instances=N` is the only scaling knob the installed gcloud SDK (575.0.0)
exposes, and it's manual/fixed — there is no `--min-instances`/`--max-instances`/
`--concurrency`/`--ingress`/`--allow-unauthenticated` flag on
`worker-pools deploy`. Same networking, GPU, secrets, and volume flags as services
and jobs. Full deploy flags, the Terraform `AUTOMATIC` scaling-mode caveat, and
GPU/queue-consumer patterns → `references/cloud-run-services-and-jobs.md`.

## Networking, secrets, and invoker IAM

```bash
# Direct VPC egress — no connector VM, per-revision network tags
gcloud run deploy api --image=IMAGE \
  --network=default --subnet=default --vpc-egress=private-ranges-only

# Restrict who can even reach the service, independent of IAM identity
gcloud run deploy api --image=IMAGE --ingress=internal-and-cloud-load-balancing

# Grant one service the right to call another
gcloud run services add-iam-policy-binding backend \
  --member="serviceAccount:frontend-sa@PROJECT.iam.gserviceaccount.com" \
  --role="roles/run.invoker"

# Inject a Secret Manager secret as an env var, pinned to a version
gcloud run deploy api --image=IMAGE \
  --set-secrets=DB_PASSWORD=db-password:2
```

`--ingress` is orthogonal to `--allow-unauthenticated` — one controls *where*
traffic can originate (public internet / VPC+Pub/Sub+Eventarc-only / only through
an external Application Load Balancer), the other controls *who* is allowed to call
once it arrives. A calling service authenticates with a Google-signed OIDC ID
token (fetched from the metadata server or a client library), sent as
`Authorization: Bearer ID_TOKEN` — or `X-Serverless-Authorization` if
`Authorization` is already occupied by something else in the request chain, in
which case only the `X-Serverless-Authorization` header is checked. Pin
`--set-secrets` versions for env vars specifically: an env-injected secret is
resolved once at instance startup, so `:latest` there is a false sense of
freshness until the next deploy; a volume-mounted secret at `:latest` *does*
live-refresh without a new revision. Full Direct-VPC-vs-connector tradeoffs,
ingress values, invoker patterns, and secrets mechanics →
`references/networking-secrets-iam.md`.

## Agent-driven deploys — cloud-run-mcp and run.googleapis.com/mcp

Two ways to let an AI agent deploy to Cloud Run on your behalf, both ultimately
just calling the Cloud Run Admin API under an IAM identity:

```json
{
  "mcpServers": {
    "cloud-run": {
      "command": "npx",
      "args": ["-y", "@google-cloud/cloud-run-mcp"],
      "env": { "GOOGLE_CLOUD_PROJECT": "my-project", "GOOGLE_CLOUD_REGION": "us-central1" }
    }
  }
}
```

The OSS `GoogleCloudPlatform/cloud-run-mcp` server runs locally over stdio (or
remotely over HTTP/SSE once deployed to Cloud Run itself) and exposes 7 tools —
including `deploy-local-folder` and `create-project`, which only make sense
locally. The first-party `https://run.googleapis.com/mcp` endpoint is narrower (5
tools: inspect + three deploy variants), requires OAuth2/IAM (never API keys), and
needs no install. Both are "Infrastructure as Prompt," not a new trust boundary —
the guardrails are the calling identity's IAM roles, plus (for the OSS server, if
you expose it past `localhost`) `ENABLE_HOST_VALIDATION`/`ALLOWED_HOSTS` against
DNS-rebinding. Full tool lists, env vars, and safe self-hosting →
`references/cloud-run-mcp-agents.md`.

## Production checklist / pitfalls that actually bite

- **Deploying a function via `gcloud functions deploy` without `--gen2` and
  assuming you got the modern platform.** If neither `--gen2` nor `--no-gen2` is
  passed, gcloud falls back to the `functions/gen2` config property, or to looking
  up the existing function's own generation — silently wrong in a fresh
  environment with no property set. Pass `--gen2` (or use the `gcloud run deploy
  --function` path) explicitly.
- **Conflating Cloud *Functions* gen1/gen2 with Cloud *Run* execution-environment
  gen1/gen2.** Same word, two unrelated axes — one is "which product/API," the
  other is "gVisor vs microVM sandbox." Say which one you mean.
- **A Dockerfile silently overriding buildpacks.** `gcloud run deploy --source`
  uses a Dockerfile the instant one exists in the source root, even a stale or
  accidental one — no warning that buildpacks were skipped.
- **`--min-instances` left at 0 on a latency-sensitive path**, then filing a "cold
  start" bug. Zero min-instances means scale-to-zero is working as designed; if
  that latency is unacceptable, pay for `min-instances > 0`, don't fight the
  platform.
- **Picking `--no-cpu-throttling` (always-on CPU) without checking the bill.**
  Instance-based billing charges for the instance's whole lifecycle, not just
  request-processing time — appropriate for background work after the response,
  wildly more expensive for a service that's mostly idle between requests.
- **Env-var secrets pinned to `:latest`, then wondering why a rotated secret never
  reaches running instances.** Env vars resolve once at startup; rotate by
  deploying a new revision, or use a mounted-volume secret if you need live
  refresh without a redeploy.
- **Serverless VPC Access connector left in place "because it already works,"
  paying for idle connector VMs.** Direct VPC egress removes that compute cost
  entirely for new and migrated services — connectors are for the specific cases
  where their different IP/scale characteristics are actually needed, not a
  default.
- **Trying to autoscale a Worker Pool from the gcloud CLI.** GA `worker-pools
  deploy` only exposes manual, fixed-instance scaling (`--instances=N`) as of SDK
  575.0.0 — don't assume `AUTOMATIC` scaling_mode (documented at the Terraform/API
  layer) is reachable from the CLI without checking current support first.
  Traffic-less resources also mean **no `--allow-unauthenticated` / IAM-invoker
  gate** in the usual sense — control worker-pool access through what it's allowed
  to *pull from* (Pub/Sub subscription IAM, VPC firewall rules on the queue
  backend), not through Cloud Run ingress.
- **`SKIP_IAM_CHECK=true` and `ENABLE_HOST_VALIDATION` unset on a self-hosted
  `cloud-run-mcp` deployment reachable off `localhost`.** Both are the OSS
  server's real defaults — fine for a strictly local, single-user stdio session,
  a live exposure gap the moment the server is reachable over a network.
- **Trusting `Authorization` header auth on a service that also front-ends an
  authenticated proxy.** Only `X-Serverless-Authorization` is checked when both
  headers are present — a service expecting its own bearer token in
  `Authorization` behind, say, IAP, needs the other header instead.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/functions-framework-contract.md` | Writing a portable HTTP or CloudEvent function, choosing a signature type per language, running/testing locally, or porting a function onto plain Knative. |
| `references/cloud-run-services-and-jobs.md` | Choosing between a service, a job, and a worker pool; tuning concurrency/scaling/CPU; picking gen1 vs gen2 execution environment; or deploying Cloud Run functions (gen2) vs legacy 1st gen. |
| `references/networking-secrets-iam.md` | Wiring Direct VPC egress or a VPC connector, setting ingress controls, injecting Secret Manager secrets, or granting/consuming `roles/run.invoker` for service-to-service calls. |
| `references/buildpacks-and-cicd.md` | Containerizing with Cloud Native Buildpacks instead of a Dockerfile, pinning/updating base images, or wiring a Cloud Build/Cloud Deploy pipeline around a buildpacks build. |
| `references/cloud-run-mcp-agents.md` | Letting an agent (Claude, Gemini CLI, or another MCP client) deploy to or inspect Cloud Run — via the OSS `cloud-run-mcp` server or the first-party `run.googleapis.com/mcp` endpoint — and locking down host validation and IAM scope while doing it. |

Cite primary sources for anything version-sensitive: `docs.cloud.google.com` (Cloud
Run, Cloud Run functions, and buildpacks sections), the `GoogleCloudPlatform` GitHub
org (`functions-framework-*`, `buildpacks`, `cloud-run-mcp`,
`terraform-google-cloud-run`), and `gcloud <command> --help` against the operator's
actually-installed SDK version — flag surfaces shift release to release.
