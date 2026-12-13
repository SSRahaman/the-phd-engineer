# Cloud Build pipelines — cloudbuild.yaml, triggers, private pools, provenance

Deep dive on the CI half of the pipeline: how a `cloudbuild.yaml` is structured, how a
commit or PR turns into a running build, how to reach private network resources from a
build, and how to prove what a build actually did.

## Table of contents
- [cloudbuild.yaml anatomy](#cloudbuildyaml-anatomy)
- [Substitutions](#substitutions)
- [Step ordering: waitFor and the build DAG](#step-ordering-waitfor-and-the-build-dag)
- [Triggers and source connections](#triggers-and-source-connections)
- [Private pools](#private-pools)
- [Secrets](#secrets)
- [Service accounts — and the 2024 default change](#service-accounts--and-the-2024-default-change)
- [Build provenance and SLSA](#build-provenance-and-slsa)
- [Cost, quota, and testing-gate notes](#cost-quota-and-testing-gate-notes)

## cloudbuild.yaml anatomy

### Top-level fields

| Field | Purpose |
|---|---|
| `steps` | Ordered (or DAG'd) list of build steps. Max 300 steps per build. |
| `images` | Docker images to push to Artifact Registry after all steps succeed. |
| `artifacts` | Non-image outputs to store: objects, Go modules, Maven/Python/npm packages, OCI images, or generic files. |
| `substitutions` | Map of custom `_VAR: value` pairs resolved at build time. |
| `options` | Build-wide settings — `machineType`, `diskSizeGb`, `logging`, `pool`, `env`, `volumes`, `requestedVerifyOption`. |
| `timeout` | Overall build time limit. Default 60 minutes, maximum 24 hours. |
| `tags` | Free-form labels for filtering/organizing builds in the console and `gcloud builds list`. |
| `secrets` | Legacy: KMS-encrypted env var pairs (superseded by `availableSecrets` + Secret Manager). |
| `availableSecrets` | Modern secret injection via Secret Manager (see [Secrets](#secrets)). |
| `logsBucket` | Cloud Storage bucket to hold build logs instead of the Cloud Build–managed default. |
| `queueTtl` | How long a build may sit queued before it's dropped. |
| `serviceAccount` | The IAM service account the build runs as — see the 2024 default-SA section below. |

### Step fields

Each entry under `steps:` is one container invocation:

| Field | Purpose |
|---|---|
| `name` | The builder image, e.g. `gcr.io/cloud-builders/docker` or a plain public image like `python:3.12-slim`. |
| `args` | Arguments passed to the image's entrypoint. Max 100 args/step, 10,000 chars/arg. |
| `env` | `KEY=VALUE` environment variables for this step only. |
| `id` | Names the step so other steps can `waitFor` it. |
| `waitFor` | Which step `id`s must finish first — see the DAG section below. |
| `entrypoint` | Override the image's default entrypoint (e.g. force `/bin/sh` on an image whose entrypoint isn't a shell). |
| `secretEnv` | Legacy KMS-encrypted secret injection — env vars whose values are decrypted at run time. |
| `volumes` | Named Docker volumes (`name` + `path`) that persist files across steps beyond the shared `/workspace`. |
| `timeout` | Per-step time limit; cannot exceed the build-level `timeout`. |
| `dir` | Working directory for the step, relative to `/workspace`. |
| `script` | An inline shell script for the step. Mutually exclusive with `args`/`entrypoint` — Cloud Build picks the shell for you. |
| `allowFailure` | If `true`, this step failing doesn't fail the whole build (later steps still run). |
| `allowExitCodes` | Explicit list of exit codes that don't count as failure — takes precedence over `allowFailure`. |
| `automapSubstitutions` | If `true`, all substitutions are auto-injected as environment variables into this step (skips manually listing each one in `env`). |
| `results` | Stores step output as key/value data, usable as build attestation content (`attestationContent`, `attestationType`). |

```yaml
steps:
- id: 'lint'
  name: 'aquasec/tfsec'
  args: ['.']
  waitFor: ['-']              # start immediately, don't wait on anything

- id: 'unit-tests'
  name: 'python:3.12-slim'
  entrypoint: /bin/sh
  args: ['-c', 'pip install -r requirements.txt && pytest -q']
  waitFor: ['-']               # runs in parallel with lint

- id: 'build'
  name: 'gcr.io/cloud-builders/docker'
  args: ['build', '-t', 'us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA', '.']
  waitFor: ['lint', 'unit-tests']   # only starts once BOTH finish

- id: 'push'
  name: 'gcr.io/cloud-builders/docker'
  args: ['push', 'us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA']
  # no waitFor -> defaults to waiting on every prior step (here, just 'build')

images:
- 'us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA'
```

## Substitutions

Built-in substitutions available on every trigger-invoked build:

| Variable | Meaning |
|---|---|
| `$PROJECT_ID`, `$PROJECT_NUMBER` | The Cloud project running the build. |
| `$BUILD_ID` | Unique ID for this build. |
| `$LOCATION` | Region the build runs in. |
| `$TRIGGER_NAME` | Name of the trigger that started the build. |
| `$REPO_NAME`, `$REPO_FULL_NAME` | Repo name, and `owner/repo` for GitHub-style sources. |
| `$BRANCH_NAME`, `$TAG_NAME`, `$REF_NAME` | The branch or tag that was pushed (`$REF_NAME` is whichever applies). |
| `$COMMIT_SHA`, `$REVISION_ID` | Full commit SHA (two names for the same value). |
| `$SHORT_SHA` | First 7 characters of `$COMMIT_SHA` — what you want in an image tag. |
| `$TRIGGER_BUILD_CONFIG_PATH` | Path to the build config file that was used. |
| `$SERVICE_ACCOUNT`, `$SERVICE_ACCOUNT_EMAIL` | The build's service account, resource name and email form. |
| `$_HEAD_BRANCH`, `$_BASE_BRANCH`, `$_HEAD_REPO_URL`, `$_PR_NUMBER` | GitHub pull-request-trigger-only variables. |

Custom substitutions must match `_[A-Z0-9_]+` — a leading underscore, uppercase letters,
digits, and underscores only. This is not a style nit: it's how Cloud Build
disambiguates "yours" from its own built-ins, and a lowercase or unprefixed custom
variable is simply rejected. Set them per trigger (`--substitutions=_ENV=staging`) to
let one `cloudbuild.yaml` serve dev/staging/prod with different values, or per manual
invocation (`gcloud builds submit --substitutions=_ENV=staging`).

## Step ordering: waitFor and the build DAG

Without `waitFor`, Cloud Build runs steps **serially**, each one implicitly waiting for
every step before it. Two ways to change that:

- `waitFor: ['-']` — the special value meaning "start immediately," ignoring build
  order. Use it to kick off independent work (linting, a parallel test suite, an
  artifact download) at the same time as step 1.
- `waitFor: ['id1', 'id2']` — wait for specific named steps, not "everything before
  me." This is what turns a step list into an actual DAG instead of a single chain, and
  is the difference between a 12-minute serial pipeline and a 4-minute parallel one when
  you have independent lint/test/scan steps that all gate a single build step.

## Triggers and source connections

Cloud Build invokes a build on six kinds of events: **push to branch**, **push new
tag**, **pull request**, **manual** (console "Run" button or `gcloud builds triggers
run`), **Pub/Sub message**, or **incoming webhook**. Pull-request triggers report status
back as GitHub Checks — wire that check into GitHub branch protection and *that* is your
real merge gate, not Cloud Build itself.

### Connecting a repository: 1st-gen vs 2nd-gen vs Developer Connect

- **1st-gen** (legacy): the original GitHub App–based connection, or a Cloud Source
  Repositories mirror. Still works, but Google steers new setups away from it.
- **Cloud Build repositories (2nd-gen)** and **Developer Connect** are the modern,
  overlapping connection models — both let you connect GitHub, GitHub Enterprise,
  GitLab, GitLab Enterprise, Bitbucket Cloud, and Bitbucket Data Center, and both let
  you manage the connection programmatically (Terraform/`gcloud`) independent of any
  one trigger. Developer-Connect-backed triggers reached GA in 2025 and are the
  preferred route for new integrations.

```bash
# Create the connection (opens a GitHub App install/auth flow)
gcloud builds connections create github my-connection --region=us-central1
gcloud builds connections describe my-connection --region=us-central1
# -> installationState.stage == COMPLETE once the GitHub App is authorized

# Link a specific repo to that connection
gcloud builds repositories create my-repo \
  --connection=my-connection --region=us-central1 \
  --remote-uri=https://github.com/my-org/my-repo.git

# Create a trigger against the linked repository (note --repository, not --repo-name/--repo-owner)
gcloud builds triggers create github \
  --name=deploy-on-merge --region=us-central1 \
  --repository=projects/$PROJECT_ID/locations/us-central1/connections/my-connection/repositories/my-repo \
  --branch-pattern='^main$' \
  --build-config=cloudbuild.yaml \
  --service-account=projects/$PROJECT_ID/serviceAccounts/cloudbuild-deployer@$PROJECT_ID.iam.gserviceaccount.com
```

For a pull-request trigger instead of branch push, swap `--branch-pattern` for
`--pull-request-pattern` (matches the PR's base branch) so it fires `terraform plan`/
tests on every PR without touching production.

### Trigger flags worth knowing

| Flag | Why it matters |
|---|---|
| `--included-files` / `--ignored-files` | Glob patterns scoping which file changes actually fire the trigger — essential in a monorepo so a docs-only PR doesn't run a full `terraform apply`. |
| `--substitutions` | Trigger-specific default values for custom `_VAR`s (e.g., `_ENV=prod` on the prod trigger, `_ENV=staging` on the staging one, same `cloudbuild.yaml`). |
| `--service-account` | Pins this trigger to a specific least-privilege SA instead of the project default — do this per trigger, not just per project. |
| `--require-approval` | Gates the *trigger itself*: a matching push creates a build in "pending approval" state that a human must approve before it runs. This is a Cloud Build–level gate on whether a build runs at all, distinct from Cloud Deploy's target-level approval on whether a *rollout* proceeds (`references/cloud-deploy-progressive.md`). |

## Private pools

The default shared pool is Google-managed, multi-tenant, and has no path into your VPC.
A **private pool** is a dedicated set of workers, connected to your VPC via Google-managed
VPC peering (the same mechanism Cloud SQL private IP and other producer services use),
that can reach private IPs, custom machine types/disk sizes, and higher quota ceilings.

```yaml
# pool-config.yaml — private pool definition
privatePoolV1Config:
  networkConfig:
    peeredNetwork: 'projects/NETWORK_PROJECT_ID/global/networks/NETWORK_NAME'
    peeredNetworkIpRange: '192.168.0.0/24'   # optional; auto-allocated if omitted
    egressOption: NO_PUBLIC_EGRESS           # omit networkConfig entirely for public egress
  workerConfig:
    machineType: e2-medium                    # default if unset
    diskSizeGb: 100                           # 100–4000
    enableNestedVirtualization: false          # C3 machine types only
```

```bash
gcloud builds worker-pools create my-pool --region=us-central1 \
  --peered-network=projects/NETWORK_PROJECT_ID/global/networks/NETWORK_NAME \
  --worker-machine-type=e2-medium \
  --worker-disk-size=100 \
  --no-public-egress
```

Reference the pool from any `cloudbuild.yaml`:

```yaml
options:
  pool:
    name: 'projects/PRIVATEPOOL_PROJECT_ID/locations/REGION/workerPools/PRIVATEPOOL_ID'
```

Notes that bite in production:
- If you're on a **Shared VPC**, the project creating the private pool must be attached
  to the Shared VPC's host project — you can't peer a private pool into a network you
  don't have attachment rights on.
- `--no-public-egress` (not `--no-external-ip`) is the flag that removes the pool's
  external IP — do this inside a VPC Service Controls perimeter.
- Private pools support VPC Service Controls; the default shared pool does not, so VPC-SC
  shops end up on private pools for that reason alone even without a private-network need.
- A build referencing a `pool.name` in a project/region where that pool doesn't exist
  fails immediately with a clear "worker pool not found" error — it doesn't silently
  fall back to the shared pool.

## Secrets

Two generations, prefer the newer one:

- **`availableSecrets` + Secret Manager** (current): reference a secret version by
  resource name; Cloud Build fetches it at build time using the build's service account.
  Requires `roles/secretmanager.secretAccessor` granted to that SA on the specific
  secret (not project-wide, if you can help it).

  ```yaml
  availableSecrets:
    secretManager:
    - versionName: projects/$PROJECT_ID/secrets/db-password/versions/latest
      env: 'DB_PASSWORD'
  steps:
  - name: 'bash'
    entrypoint: 'bash'
    args: ['-c', 'echo "using secret, not printing it"']
    secretEnv: ['DB_PASSWORD']
  ```

- **`secrets` + Cloud KMS** (legacy): a Cloud KMS-encrypted ciphertext blob decrypted
  into an env var at build time. Still works, but Secret Manager is the better fit for
  anything that needs rotation, versioning, or per-secret IAM.

Either way, secrets never belong in `args` (visible in Cloud Build's build log and
history) — only ever in `env`/`secretEnv` backed by one of the two mechanisms above.

## Service accounts — and the 2024 default change

Every build runs as *some* service account. Historically that was the **Cloud Build
legacy service account**, `PROJECT_NUMBER@cloudbuild.gserviceaccount.com`, which Google
auto-granted the broad "Cloud Build Service Account" role on project creation. Over
May–June 2024, Google changed the default for **new** projects: builds without an
explicit `serviceAccount` now run as the **Compute Engine default service account**,
which is *not* auto-granted that role. The practical effect: infra-as-code steps
(`terraform apply`, `kubectl apply`, anything touching other GCP APIs) that "just
worked" against the legacy default now fail with 403s in a fresh project until you
explicitly grant IAM roles. An org policy constraint lets you opt back into the legacy
default fleet-wide if you're not ready to migrate every pipeline's IAM at once — but the
better fix is to stop relying on any broad default and assign a **purpose-built,
least-privilege service account per pipeline** (e.g., a `cloudbuild-terraform-deployer`
SA with only the roles that pipeline's `terraform apply` actually needs).

One enforced constraint to know before it surprises you: if you set a custom
`serviceAccount`, Cloud Build requires `options.logging` to be set to something other
than the default mixed mode (`CLOUD_LOGGING_ONLY` is the usual choice) — the default
logging mode depends on permissions tied to the legacy default SA, and Cloud Build fails
the build immediately rather than silently degrading log capture.

## Build provenance and SLSA

Cloud Build can generate cryptographically signed **build provenance** — verifiable
metadata about where, when, and how an artifact was built — meeting **SLSA (Supply-chain
Levels for Software Artifacts) build Level 3** per both the v0.1 and v1.0 specs. Level 3
means: builds run in a hardened, ephemeral, isolated environment, and the provenance
itself is non-falsifiable (signed by Google's build service, not by anything the build
steps themselves control).

Requirements:
- The build's output images must be **pushed to Artifact Registry**. Provenance is not
  generated for Container Registry or any non-Artifact-Registry destination.
- Opt in per build with `options.requestedVerifyOption: VERIFIED`:

  ```yaml
  images: ['us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA']
  options:
    requestedVerifyOption: VERIFIED
  ```

View provenance for a built image:

```bash
gcloud artifacts docker images describe \
  us-central1-docker.pkg.dev/$PROJECT_ID/app/svc@sha256:HASH \
  --show-provenance --format=json
```

Verify it independently with the SLSA community's own verifier (doesn't just trust
Google's console — reconstructs and checks the signature chain itself):

```bash
slsa-verifier verify-image "$IMAGE" \
  --provenance-path provenance.json \
  --source-uri github.com/my-org/my-repo \
  --builder-id=https://cloudbuild.googleapis.com/GoogleHostedWorker
```

Provenance is also the input Binary Authorization's SLSA check attestor consumes to
gate deploys on "was this image actually built by our trusted CI, from our trusted
source" — pairing `requestedVerifyOption: VERIFIED` with a Binary Authorization policy
is how you turn "we generate provenance" into "we enforce it."

## Cost, quota, and testing-gate notes

- **Machine types**: default is a 2-vCPU e2 machine; documented high-CPU options include
  `E2_HIGHCPU_8`, `E2_HIGHCPU_32`, and the price-matched `N1_HIGHCPU_8`/`N1_HIGHCPU_32`.
  Bump `machineType` for Docker-build-heavy or compilation-heavy steps before reaching
  for a private pool purely for speed — private pools solve *network reachability*, not
  primarily raw throughput.
- **`allowFailure`/`allowExitCodes` vs a hard-gating test step**: put tests in their own
  step with no `allowFailure` so a failing test stops the pipeline before a bad image
  ever gets built or pushed — don't rely on a later step to "notice" test failure.
- **Queueing**: `queueTtl` bounds how long a build sits queued (useful when a burst of
  pushes would otherwise pile up stale builds waiting on a busy pool); builds still
  count against your per-project concurrent-build quota while queued.
- **300-step / 100-args-per-step / 10,000-char-per-arg limits** are hard caps — a
  generated `cloudbuild.yaml` (e.g., one templated per-microservice) that fans out past
  300 steps needs restructuring (matrix builds via multiple triggers, not one giant file).
