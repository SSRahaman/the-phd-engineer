# 12-factor multi-cloud Terraform deploy

The worker image should not know which cloud it's running on. Every fact that
changes between AWS, GCP, and Utho — the Redis host, the object-storage
endpoint, the webhook secret — arrives as an **environment variable**
(Twelve-Factor's Config factor); Terraform's job is to stand up the backing
services per cloud and hand the *same* container image its env, never to bake
cloud-specific branches into the app. This file covers the real env-var seam
that makes that true, a module layout for AWS/GCP/Utho, remote-state backends
per cloud, and where secrets go so they never land in Terraform state.

Contents:
- [The 12-factor config principle](#the-12-factor-config-principle)
- [Storage portability across four clouds](#storage-portability-across-four-clouds)
- [Module and environment layout](#module-and-environment-layout)
- [Remote state backends per cloud](#remote-state-backends-per-cloud)
- [The object-store module](#the-object-store-module)
- [The worker-compute module](#the-worker-compute-module)
- [Secrets injection, never in state](#secrets-injection-never-in-state)
- [A thin per-cloud env wrapper](#a-thin-per-cloud-env-wrapper)
- [Checklist and pitfalls](#checklist-and-pitfalls)

## The 12-factor config principle

[12factor.net/config](https://12factor.net/config) (Factor III) defines
config as "everything that is likely to vary between deploys" — resource
handles, credentials, per-deploy values — and says it belongs in environment
variables, not in code or environment-named config files. The tell that a
codebase already follows this: booting it in a new cloud is an env-var
exercise, not a code-branch exercise. screenappai/meeting-bot's own boot
config (`src/config.ts`, verified live 2026-07-18) is a clean example — it
assembles its Redis connection **entirely** from env at startup:

```ts
// shape of screenappai/meeting-bot's src/config.ts — nothing cloud-specific
// in the code path, just env lookups with sane local-dev defaults
const host = process.env.REDIS_HOST || 'redis';
const port = process.env.REDIS_PORT || 6379;
const { REDIS_USERNAME: user, REDIS_PASSWORD: pass } = process.env;
const redisUri =
  user && pass ? `redis://${user}:${pass}@${host}:${port}`
  : pass       ? `redis://:${pass}@${host}:${port}`
  :              `redis://${host}:${port}`;
```

Whether that Redis is AWS ElastiCache, GCP Memorystore, or a self-hosted
container on Utho, the app never finds out — Terraform's only obligation to
it is "produce a host/port/credential and put them in the env." The same is
true of the object store (`STORAGE_PROVIDER`, `S3_ENDPOINT`, `S3_*`) and the
webhook sender (`NOTIFY_WEBHOOK_URL`, `NOTIFY_WEBHOOK_SECRET` — see
`webhooks-and-ws-security.md`). Twelve-Factor's companion rule (Factor IV,
"backing services as attached resources") is what makes this safe: a backing
service is swapped by changing a URL, with no code deploy.

## Storage portability across four clouds

The mechanism that actually makes "one image, four clouds" true for object
storage is narrower than it looks. screenappai/meeting-bot's real storage
switch (`src/config.ts`) has exactly **two** native branches:

```ts
storageProvider: (process.env.STORAGE_PROVIDER === 'azure' ? 'azure' : 's3') as 's3' | 'azure',
```

Everything that isn't Azure Blob goes through the **S3-compatible code
path** — which is the point: AWS S3, Google Cloud Storage, MinIO, and Utho's
object storage all speak (a large, compatible subset of) the S3 API, so they
share one `s3-storage-provider.ts` implementation and are told apart only by
`S3_ENDPOINT` + `S3_USE_MINIO_COMPATIBILITY` (path-style addressing):

| Cloud | `STORAGE_PROVIDER` | `S3_ENDPOINT` | Notes |
|---|---|---|---|
| AWS | `s3` | unset (native) | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_REGION` / `S3_BUCKET_NAME` |
| GCS | `s3` | `https://storage.googleapis.com` | GCS's XML API is S3-compatible; use a **GCS HMAC key** (`google_storage_hmac_key`) as the `S3_ACCESS_KEY_ID`/`SECRET` pair — verified: `docs.cloud.google.com/storage/docs/authentication/hmackeys` |
| Utho | `s3` | Utho object-storage endpoint | S3-compatible per this skill's SKILL.md snapshot; **verify the exact endpoint hostname/region** against current Utho docs — unconfirmed here |
| MinIO / self-hosted | `s3` | `http://minio:9000` | set `S3_USE_MINIO_COMPATIBILITY=true` for path-style addressing |
| Azure | `azure` | n/a | separate code path (`azure-blob-storage-provider.ts`); `AZURE_STORAGE_CONNECTION_STRING` or account+key/SAS/managed-identity |

Practically: the Terraform `object-store` module doesn't need to teach the
app anything new per cloud — it needs to **produce an endpoint + a key pair**
in the shape the S3 path already expects (or hand off to the Azure path when
`STORAGE_PROVIDER=azure`). That's the entire contract between infra and app.

## Module and environment layout

meetingbot/meetingbot's real Terraform (`src/terraform/`, verified live
2026-07-18) is **single-cloud** — a flat set of files (`main.tf`, `vpc.tf`,
`ecs.tf`, `alb.tf`, `rds.tf`, `s3.tf`, `dns.tf`, `ec2.tf`, `variables.tf`,
`output.tf`) that selects **environment** (prod/stage/dev) via
`terraform.workspace`, not **cloud** — there's one `provider "aws"` block and
workspaces only ever mean "which AWS account/tier." That's a fine shape when
you only ever deploy to AWS. Once cloud itself becomes a variable, workspaces
stop being enough — you need a distinct provider configuration (and often
distinct resource types) per cloud, which is what Terraform's module system
is for:

```
terraform/
├── modules/
│   ├── network/           # VPC / VNet / Utho VPC — subnets, routing
│   ├── object-store/      # bucket + lifecycle, per cloud (see below)
│   ├── redis/             # managed or self-hosted Redis
│   ├── worker-compute/    # ECS service / GKE node pool / Utho instances
│   └── secrets/           # Secrets Manager / Secret Manager / K8s Secret wiring
├── envs/
│   ├── aws/
│   │   ├── main.tf        # provider "aws"; calls modules/*
│   │   ├── backend.tf     # backend "s3"
│   │   └── terraform.tfvars
│   ├── gcp/
│   │   ├── main.tf        # provider "google"
│   │   └── backend.tf     # backend "gcs"
│   └── utho/
│       ├── main.tf        # provider "utho"
│       └── backend.tf     # backend "s3" pointed at an S3-compatible bucket
└── README.md
```

Each `envs/<cloud>` is thin on purpose — provider block, backend block, a
handful of `module` calls with cloud-specific variables. All the resource
logic lives once in `modules/`, so adding a fourth cloud means writing
`modules/*/<cloud>.tf` siblings, not rewriting the deploy.

## Remote state backends per cloud

**AWS.** meetingbot/meetingbot's real backend is exactly this shape —
partial config in `main.tf`, the account-specific values passed at
`terraform init -backend-config=backend.tfvars` (kept out of version
control):

```hcl
# envs/aws/backend.tf
terraform {
  backend "s3" {
    encrypt = true
  }
}
```

```hcl
# backend.tfvars — legacy DynamoDB lock (what meetingbot/meetingbot ships today):
bucket         = "tf-state-xxxx"
key            = "meetbot/terraform.tfstate"
region         = "us-east-2"
dynamodb_table = "tf-lock"

# Terraform >=1.11 (use_lockfile is GA in 1.11; shipped experimental in 1.10,
# and the DynamoDB-lock arguments are now deprecated) — no lock table to run:
# bucket        = "tf-state-xxxx"
# key           = "meetbot/terraform.tfstate"
# region        = "us-east-2"
# use_lockfile  = true
```

**GCP** uses the `gcs` backend — only `bucket`, `prefix`, and a handful of
auth-related args are valid; note **`project` is not a valid `gcs` backend
argument** (a common mistake carried over from provider config, confirmed
against HashiCorp's own backend docs):

```hcl
# envs/gcp/backend.tf
terraform {
  backend "gcs" {
    bucket = "meetbot-tf-state"
    prefix = "meetbot/state"
  }
}
```

**Utho** has no native Terraform backend type. Point the generic `s3`
backend at any S3-compatible bucket — Utho's own object storage, or a small
AWS bucket kept just for state — using the backend's custom-endpoint
arguments (the same `endpoints`/`use_path_style`/`skip_*` set widely used to
point the S3 backend at MinIO):

```hcl
# envs/utho/backend.tf — S3 backend against an S3-compatible bucket.
# Hostname/region below are placeholders: verify Utho's exact object-storage
# endpoint against current docs before using this for real state.
terraform {
  backend "s3" {
    bucket                       = "meetbot-tf-state"
    key                          = "meetbot/terraform.tfstate"
    region                       = "in-mumbai-1"                        # placeholder — verify
    endpoints                    = { s3 = "https://objectstorage.utho.example" } # placeholder — verify
    use_path_style                = true
    skip_credentials_validation  = true
    skip_region_validation       = true
    skip_requesting_account_id   = true
    skip_metadata_api_check      = true
  }
}
```

## The object-store module

Per-cloud resources behind one interface (a `name` in, an endpoint + key
pair out). AWS and GCP are native provider resources; Utho rides the
S3-compatible path from an **aliased `aws` provider** pointed at Utho's
endpoint rather than a bespoke bucket resource — consistent with the "one S3
code path, four clouds" seam from earlier:

```hcl
# modules/object-store/aws.tf
resource "aws_s3_bucket" "recordings" {
  bucket = "${var.name}-recordings"
}
resource "aws_s3_bucket_versioning" "recordings" {
  bucket = aws_s3_bucket.recordings.id
  versioning_configuration { status = "Enabled" }
}
resource "aws_s3_bucket_server_side_encryption_configuration" "recordings" {
  bucket = aws_s3_bucket.recordings.id
  rule { apply_server_side_encryption_by_default { sse_algorithm = "AES256" } }
}
```

```hcl
# modules/object-store/gcp.tf
resource "google_storage_bucket" "recordings" {
  name                        = "${var.name}-recordings"
  location                    = var.gcp_region
  uniform_bucket_level_access = true
  versioning { enabled = true }
}

# GCS's S3-compatible XML API authenticates with an HMAC key, not a native
# GCP key — this is what becomes the app's S3_ACCESS_KEY_ID/SECRET pair.
resource "google_service_account" "recordings_hmac" {
  account_id = "${var.name}-recordings-hmac"
}
resource "google_storage_hmac_key" "recordings" {
  service_account_email = google_service_account.recordings_hmac.email
  # NOTE: the resulting `secret` attribute is written to Terraform state in
  # plaintext — HashiCorp's own docs say so explicitly. This resource is a
  # confirmed exception to "secrets never land in state" (see below);
  # restrict who/what can read this module's state accordingly.
}
```

```hcl
# modules/object-store/utho.tf — Utho's object storage is S3-compatible;
# provision it through an aliased AWS provider pointed at Utho's endpoint
# rather than a native bucket resource. Endpoint/region are placeholders —
# verify against current Utho docs.
provider "aws" {
  alias                       = "utho"
  region                      = "in-mumbai-1"                 # placeholder — verify
  access_key                  = var.utho_object_storage_key
  secret_key                  = var.utho_object_storage_secret
  skip_credentials_validation = true
  skip_region_validation      = true
  skip_requesting_account_id  = true
  endpoints {
    s3 = "https://objectstorage.utho.example"                 # placeholder — verify
  }
}
resource "aws_s3_bucket" "recordings" {
  provider = aws.utho
  bucket   = "${var.name}-recordings"
}
```

Azure Blob (when `STORAGE_PROVIDER=azure`) uses its own resources —
`azurerm_storage_account` + `azurerm_storage_container` — since it's a
genuinely separate code path in the app, not an S3-compatible one.

## The worker-compute module

This is where the three clouds diverge the most, because "a container that
can run a headful Chromium + sidecar pair, scaled by queue depth" maps to a
different primitive per cloud:

- **AWS** — mirrors meetingbot/meetingbot's real `ecs.tf`/`alb.tf` shape: an
  ECS service (Fargate or EC2-backed) fronted by an ALB for the REST/health
  routes, a task definition holding both the orchestrator and chrome-cdp
  containers (see `browser-sidecar-cdp.md` for the 2-container shape), scaled
  by Application Auto Scaling on a custom queue-depth metric — or by running
  KEDA on EKS instead of plain ECS if you want the Redis-lists scaler from
  `redis-queue-and-autoscaling.md` directly.
- **GCP** — a **GKE** node pool sized for the ~1 GB RAM / 1 vCPU-per-bot
  profile, KEDA installed as usual (KEDA is Kubernetes-native, not AWS- or
  GCP-specific — the `ScaledObject` from `redis-queue-and-autoscaling.md` is
  unchanged here).
- **Utho** — provision **`utho_vpc`** and **`utho_cloud_instance`**
  (confirmed current resource names on the `uthoplatforms/utho` Terraform
  Registry provider; note a second, seemingly overlapping `uthoterraform/utho`
  provider namespace also exists on the Registry — **verify which is
  canonical/maintained before you pin a version**). The resource *names* are
  confirmed; the **arguments in the block below are illustrative shape,
  not independently verified** against the provider's full schema — check
  `registry.terraform.io/providers/uthoplatforms/utho` before using this for
  real. If Utho's managed-Kubernetes offering is what you actually want (to
  run KEDA the same way as GCP/EKS), its Terraform resource name wasn't
  confirmed while writing this file — the instance-based shape below is the
  more conservative, grounded option:

```hcl
# modules/worker-compute/utho.tf — resource *names* are confirmed real;
# argument names/values are illustrative and unverified against the
# provider's schema — check the registry docs before use.
resource "utho_vpc" "meetbot" {
  name = "${var.name}-vpc"
  dc   = var.utho_datacenter        # e.g. "innoida" — verify valid values
  cidr = "10.20.0.0/16"
}

resource "utho_cloud_instance" "worker" {
  count    = var.worker_instance_count
  vpc_id   = utho_vpc.meetbot.id
  plan     = var.utho_instance_plan  # size to ~1 vCPU / 1.5-2GB per bot
  image    = var.utho_image_id
  hostname = "${var.name}-worker-${count.index}"
}
```

Whichever cloud, the compute module's only contract with the app is the same
env-var surface from
[The 12-factor config principle](#the-12-factor-config-principle) —
`REDIS_*`, `STORAGE_PROVIDER`/`S3_*`, `GOOGLE_CHROME_CDP_URL`,
`NOTIFY_WEBHOOK_*`. Autoscaling mechanics (KEDA, the reclaimer, scale-to-zero
tradeoffs) live in `redis-queue-and-autoscaling.md` and don't change per
cloud once you're on Kubernetes; ECS is the one path with a genuinely
different autoscaler story.

## Secrets injection, never in state

meetingbot/meetingbot's real `variables.tf` (verified live 2026-07-18)
already marks secret-shaped inputs `sensitive`:

```hcl
variable "auth_github_secret" {
  type        = string
  description = "The GitHub secret for authentication"
  sensitive   = true
}
```

`sensitive = true` stops Terraform from **printing** the value in plan/apply
output — it does **not** stop the value from being written into state,
which is stored in plaintext (encrypted only at the backend's storage layer,
e.g. S3 SSE). Treat state itself as a secret store you don't want, and
design around it:

- **Don't pass secrets as `-var`.** They land in shell history and process
  listings. Pass them via `TF_VAR_*` env vars sourced from a real secrets
  manager, or a `-var-file` that's never committed.
- **AWS** — put the secret in **Secrets Manager**, reference it from the ECS
  task definition's `secrets` block by ARN (`valueFrom`), so the *value*
  never flows through Terraform at all — only the ARN does:
  ```hcl
  # in the ECS task definition (container_definitions JSON)
  secrets = [
    { name = "NOTIFY_WEBHOOK_SECRET", valueFrom = data.aws_secretsmanager_secret.webhook.arn }
  ]
  ```
- **GCP** — **Secret Manager**, read via a data source and mounted as an env
  var at the Cloud Run/GKE layer rather than baked into a Terraform resource
  argument:
  ```hcl
  data "google_secret_manager_secret_version" "webhook" {
    secret  = "notify-webhook-secret"
    project = var.gcp_project
    version = "latest"
  }
  ```
- **Utho / self-managed Kubernetes** — a `kubernetes_secret` resource
  populated from your secrets manager of choice at apply time, or (better,
  for anything that rotates) an external-secrets-operator-style controller
  that syncs live rather than storing the value in Terraform state at all.
- **The one confirmed exception in this file**: `google_storage_hmac_key`
  (used in the GCS object-store module above) outputs its `secret` as a
  resource attribute, and Terraform has no way around writing it to state —
  restrict state read access accordingly, or generate that particular key
  out-of-band and inject it the same way as any other secret instead of
  letting Terraform create it.

## A thin per-cloud env wrapper

`envs/aws/main.tf` is deliberately boring — provider, backend (shown above),
and module calls with cloud-flavored inputs:

```hcl
# envs/aws/main.tf
provider "aws" {
  region = var.aws_region
}

module "object_store" {
  source = "../../modules/object-store"
  name   = "meetbot-${terraform.workspace}"
}

module "worker_compute" {
  source           = "../../modules/worker-compute"
  name             = "meetbot-${terraform.workspace}"
  redis_host       = module.redis.host
  storage_provider = "s3"
  s3_endpoint      = ""                          # unset => native AWS S3
  webhook_secret   = data.aws_secretsmanager_secret.webhook.arn
}
```

`envs/gcp/main.tf` and `envs/utho/main.tf` mirror this shape with their own
`provider` block and the same module calls — `worker_compute` is the only
module whose *internals* differ meaningfully per cloud (see above); its
inputs and the app's env-var contract stay identical.

## Checklist and pitfalls

- [ ] Nothing in the app image branches on cloud — only on env vars it
      already reads (`STORAGE_PROVIDER`, `S3_ENDPOINT`, `REDIS_*`,
      `NOTIFY_WEBHOOK_*`). If you find yourself wanting a cloud-name env var
      read by the *app*, that logic belongs in Terraform, not the container.
- [ ] Object storage for GCS/Utho/MinIO goes through the **same S3 code
      path** as AWS — don't add a new native branch for them; produce an
      S3-shaped endpoint + key pair instead.
- [ ] `gcs` backend block only takes `bucket`/`prefix`(+ auth args) — no
      `project`.
- [ ] Prefer Terraform >=1.11 `use_lockfile` over a DynamoDB lock table for
      new AWS state; existing DynamoDB-locked state keeps working but the
      DynamoDB arguments are now deprecated.
- [ ] `sensitive = true` hides values from CLI/plan output; it does **not**
      keep them out of state. Route real secrets through Secrets
      Manager/Secret Manager/K8s Secrets by reference (ARN, resource id),
      not by Terraform-created value — except where a provider forces the
      value through state (`google_storage_hmac_key` is the confirmed case
      here).
- [ ] Verify before you pin: Utho has **two** provider namespaces on the
      Registry (`uthoplatforms/utho` and `uthoterraform/utho`) — confirm
      which is canonical/maintained at the time you write this, and pin an
      exact version either way.
- [ ] Placeholder Utho endpoints/regions/datacenter ids in this file are
      exactly that — placeholders, plus the `utho_vpc`/`utho_cloud_instance`
      argument names are illustrative and unverified. Nothing here should be
      copy-pasted into production without checking it against Utho's
      current provider docs.
- [ ] Keep `modules/` cloud-specific files separate (`aws.tf`, `gcp.tf`,
      `utho.tf` per module) rather than one file full of `count`/`for_each`
      cloud switches — Terraform can't conditionally load a provider block,
      so each cloud's resources need their own files and their own `envs/`
      entry point regardless.
