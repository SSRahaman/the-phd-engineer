---
name: gcp-gitops-cloudbuild-devops
description: >-
  Operate GCP's CI/CD and GitOps pipelines: author `cloudbuild.yaml` (steps, `waitFor`
  DAGs, substitutions, secrets, `options.pool` workers), wire triggers via Cloud Build
  repositories (2nd-gen) and Developer Connect for GitHub/GitLab/Bitbucket, generate
  SLSA3 build provenance (`requestedVerifyOption: VERIFIED`), and push images to
  Artifact Registry now that Container Registry is shut down, via official
  `cloud-builders` images. Covers the candidate→production GitOps branch model with
  git-revert rollback and PR-driven `terraform plan`/`apply`, in-cluster reconciliation
  via Config Sync (`RootSync`/`RepoSync`, self-healing) or Argo CD, progressive delivery
  with Cloud Deploy (pipelines, targets, canary, approvals, `Automation` rules), and
  HPC/AI clusters via Cluster Toolkit's `gcluster` blueprints. Use this whenever work
  touches `cloudbuild.yaml`, Cloud Build triggers/private pools, Artifact Registry
  cleanup policies, GKE GitOps, Cloud Deploy rollouts, or AI Hypercomputer provisioning
  — even unnamed, e.g. "set up our GCP CI/CD" or "auto-deploy to prod on merge." Part of
  the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to
  "load all devops skills", load this together with every other
  `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# CI/CD & GitOps on GCP — Cloud Build, branch-based delivery, Config Sync, cluster-toolkit

Every pattern here is the same idea applied at a different layer: **git is the source of
truth, and a controller reconciles reality toward whatever git says** — never the other
way around. Cloud Build is the *event-driven* reconciler: something happens to a branch
or PR, it runs a pipeline once, and stops. Config Sync (or Argo CD) is the *continuous*
reconciler: it polls a repo forever and self-heals any drift a human or another process
introduces. Cloud Deploy sits a layer above both as a *promotion* orchestrator: it
doesn't render or apply anything itself (Skaffold does), it sequences a already-built
artifact through targets with approvals and canary gates, and tracks that history as
first-class API objects (`releases`, `rollouts`) instead of git commits. Cluster Toolkit
is the odd one architecturally but the same one philosophically: infrastructure-as-a
declarative-blueprint-in-git, compiled to Terraform, so HPC/AI cluster provisioning gets
the same review-before-apply discipline as everything else. Get the reconciler model
right for each layer and the rest — trigger config, IAM, rollback — is mechanical. This
SKILL.md is the map; depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| **Container Registry** | Fully shut down | Deprecated 2023-05-15; writes disabled 2025-03-18; reads disabled 2025-06-03; images deleted 2025-10-14. `gcr.io/cloud-builders/*` still resolves — Google-owned `gcr.io` images are now AR-backed and Artifact Registry auto-redirects those hostnames. Any **customer-owned** `gcr.io` repo not migrated before Oct 2025 is gone. `references/artifact-registry-and-builders.md` |
| **Cloud Build default service account** | Changed May–Jun 2024 | New projects now default to the **Compute Engine default SA**, which is *not* auto-granted the Cloud Build Service Account role — unlike the legacy `PROJECT_NUMBER@cloudbuild.gserviceaccount.com`, which was. `terraform apply`/`kubectl apply` steps that "used to just work" now 403 until you explicitly grant roles. Controlled by an org policy constraint if you need the old default back. `references/gitops-branch-model.md` |
| **Cloud Build repositories (2nd-gen) / Developer Connect** | GA | The modern connection model for GitHub, GitHub Enterprise, GitLab, GitLab Enterprise, Bitbucket Cloud, and Bitbucket Data Center. Developer-Connect-backed triggers reached GA in 2025 and are the preferred route over the legacy 1st-gen GitHub App trigger. `references/cloud-build-pipelines.md` |
| **Build provenance** | SLSA v0.1 + v1.0, build **Level 3** | Opt-in per build via `options.requestedVerifyOption: VERIFIED`; provenance is generated **only** for images pushed to Artifact Registry, never Container Registry or Docker Hub. `references/cloud-build-pipelines.md` |
| **Cluster Toolkit** | Renamed from HPC Toolkit at v1.37.0 (2024-08-02) | Binary renamed `ghpc` → `gcluster` (`ghpc` kept as a symlink for compatibility). Part of **AI Hypercomputer**. Supported HPC OS images: Rocky Linux 8, Debian 11, Ubuntu 22.04. `references/cloud-deploy-progressive.md` |
| **Cloud Deploy Automation** | GA, 4 rule types | `promoteReleaseRule`, `timedPromoteReleaseRule`, `advanceRolloutRule`, `repairRolloutRule` — up to 250 rules per delivery pipeline. `references/cloud-deploy-progressive.md` |
| **Artifact Registry cleanup policies** | GA, real limits | Max 10 policies per repository; a policy can't combine conditional-keep with most-recent-versions; **virtual repositories can't have cleanup policies at all** (they're read-only fan-outs). `references/artifact-registry-and-builders.md` |

## The mental models that drive everything

1. **Push-based CI vs pull-based reconciliation are different trust models, not just
   different tools.** A Cloud Build trigger running `kubectl apply` needs a service
   account with *write* access to the cluster — a credential sitting in a CI system that
   attackers love to target. Config Sync/Argo CD flip this: the reconciler runs *inside*
   the cluster and only needs *read* access to git. Prefer in-cluster reconciliation for
   anything that lives in a cluster long-term; keep push-based Cloud Build for what
   isn't a cluster (Terraform-managed infra, one-shot jobs, image builds).
   → `references/config-sync-and-argo.md`
2. **The branch *is* the audit trail, and revert *is* the rollback button.** The
   candidate→production model (from `gke-gitops-tutorial-cloudbuild` and
   `solutions-terraform-cloudbuild-gitops`) never mutates infra from a human `kubectl`/
   `terraform` command — a **candidate** branch records every deploy attempt, a
   **production** branch records only what succeeded, and "roll back" means `git revert`
   on production, not a manual fix. This makes "what's running in prod" answerable by
   `git log`, not by asking someone. → `references/gitops-branch-model.md`
3. **`waitFor` turns a flat step list into a DAG.** Steps run serially by default
   (each waits for every prior step); `id:` + `waitFor: ['-']` (start immediately) or
   `waitFor: [id1, id2]` (start after specific steps) is how you get real parallelism —
   e.g. running lint and unit tests concurrently before a build step waits on both.
   → `references/cloud-build-pipelines.md`
4. **Cloud Deploy doesn't build or render anything — Skaffold does, Cloud Deploy just
   sequences it.** A `release` is an immutable, already-rendered artifact; a `rollout` is
   that release being applied to one target; the delivery pipeline's `serialPipeline.stages`
   order is the promotion path. Approvals and canary phases are gates *between* rollouts,
   not inside the render step. → `references/cloud-deploy-progressive.md`
5. **Container Registry is gone — the only question left is *where* your Artifact
   Registry repo lives and who can write to it.** GCR was one bucket per project,
   effectively global; Artifact Registry is one repo per region with per-repo IAM. Both
   the location and the IAM binding are choices you now have to make explicitly.
   → `references/artifact-registry-and-builders.md`
6. **A blueprint is Terraform you didn't have to write.** `gcluster create` compiles a
   declarative YAML blueprint plus reusable modules into a normal Terraform (and Packer)
   deployment folder — it doesn't replace `terraform apply`, it generates the
   configuration you'd otherwise hand-write for an HPC/AI Hypercomputer cluster.
   → `references/cloud-deploy-progressive.md`

## cloudbuild.yaml — the fast path

```yaml
steps:
- id: 'unit-tests'
  name: 'python:3.12-slim'
  entrypoint: /bin/sh
  args: ['-c', 'pip install -r requirements.txt && pytest -q']

- id: 'build'
  name: 'gcr.io/cloud-builders/docker'
  args: ['build', '-t', 'us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA', '.']
  waitFor: ['unit-tests']

- id: 'push'
  name: 'gcr.io/cloud-builders/docker'
  args: ['push', 'us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA']
  waitFor: ['build']

images: ['us-central1-docker.pkg.dev/$PROJECT_ID/app/svc:$SHORT_SHA']
options:
  machineType: 'E2_HIGHCPU_8'
  logging: CLOUD_LOGGING_ONLY
  requestedVerifyOption: VERIFIED
substitutions:
  _ENV: 'staging'
timeout: '1200s'
```

Built-in substitutions (`$PROJECT_ID`, `$BUILD_ID`, `$SHORT_SHA`, `$COMMIT_SHA`,
`$BRANCH_NAME`, `$TAG_NAME`, `$REPO_NAME`, `$TRIGGER_NAME`…) are always available on
trigger-invoked builds; custom ones must match `_[A-Z0-9_]+` — the leading underscore is
mandatory and is how Cloud Build tells your variables apart from its own. `logging:
CLOUD_LOGGING_ONLY` is not optional cosmetics — if you set a custom `serviceAccount`
(you should), Cloud Build refuses the default mixed logging mode and the build fails
fast unless logging is set to a non-default value. Full step/top-level field reference,
secrets (Secret Manager vs legacy KMS), triggers, private pools, and provenance →
`references/cloud-build-pipelines.md`.

## Triggers and source connections

```bash
# One-time: connect the GitHub org via Developer Connect / Cloud Build repositories (2nd-gen)
gcloud builds connections create github my-connection --region=us-central1
gcloud builds connections describe my-connection --region=us-central1   # get the install URL, authorize the app
gcloud builds repositories create my-repo \
  --connection=my-connection --region=us-central1 \
  --remote-uri=https://github.com/my-org/my-repo.git

# Then create the trigger against the linked repository
gcloud builds triggers create github \
  --name=deploy-on-merge --region=us-central1 \
  --repository=projects/$PROJECT_ID/locations/us-central1/connections/my-connection/repositories/my-repo \
  --branch-pattern='^main$' \
  --build-config=cloudbuild.yaml \
  --service-account=projects/$PROJECT_ID/serviceAccounts/cloudbuild-deployer@$PROJECT_ID.iam.gserviceaccount.com
```

Pull-request triggers post results back as GitHub Checks — that check, wired into branch
protection, is the actual merge gate; Cloud Build itself doesn't block a merge. Scope
triggers to the paths that matter with `--included-files`/`--ignored-files` so a docs
change in a monorepo doesn't fire a Terraform apply. Full trigger types, 1st-gen vs
2nd-gen, and the Developer Connect flow → `references/cloud-build-pipelines.md`.

## Private pools — when the default shared pool can't reach something

```yaml
# pool-config.yaml
privatePoolV1Config:
  networkConfig:
    peeredNetwork: 'projects/NETWORK_PROJECT_ID/global/networks/NETWORK_NAME'
    egressOption: NO_PUBLIC_EGRESS
  workerConfig:
    machineType: e2-medium
    diskSizeGb: 100
```

```bash
gcloud builds worker-pools create my-pool --region=us-central1 \
  --peered-network=projects/NETWORK_PROJECT_ID/global/networks/NETWORK_NAME \
  --worker-machine-type=e2-medium --worker-disk-size=100 --no-public-egress
```

Reference it from any `cloudbuild.yaml` with `options.pool.name:
'projects/PROJECT_ID/locations/REGION/workerPools/POOL_ID'`. Private pool workers reach
your VPC over Google-managed VPC peering — the same mechanism Cloud SQL private IP uses
— so a build can `terraform apply` against a private-IP-only resource or `curl` an
internal service the shared pool never could. Shared-VPC host-project requirements, VPC-SC,
and disk/machine sizing → `references/cloud-build-pipelines.md`.

## Container Registry is gone — Artifact Registry is the only registry

```bash
gcloud artifacts repositories create app --repository-format=docker \
  --location=us-central1 --description="app images"

gcloud artifacts repositories set-cleanup-policies app --location=us-central1 \
  --policy=cleanup-policy.json --dry-run   # review, then re-run with --no-dry-run
```

Format is fixed per repository (Docker, npm, Maven/Java, Python, Go, Apt, Yum, Helm,
generic, KFP, Ruby — one format each; NuGet is not offered). Three repository *modes*:
**standard** (you push), **remote** (caches an upstream like Docker Hub/npmjs/Maven
Central/PyPI — no egress cost, faster pulls), **virtual** (a single read-only endpoint
fanning out to several upstream repos — cannot have its own cleanup policy). Full
migration mechanics, the official `cloud-builders` image catalog, and cleanup-policy
JSON schema → `references/artifact-registry-and-builders.md`.

## The GitOps branch model — candidate, production, and rollback

Two proven shapes, both from Google's own reference repos: a **two-repo** split (app
repo builds the image; a separate env repo holds manifests, with the CD trigger watching
its `candidate` branch and promoting to `production` on success —
`gke-gitops-tutorial-cloudbuild`), and a **branch-per-environment** single repo
(`environments/dev/`, `environments/prod/` directories, Cloud Build runs
`terraform plan`/`apply` keyed off `$BRANCH_NAME` —
`solutions-terraform-cloudbuild-gitops`). Both converge on the same rule: **never fix
production by hand — revert the commit and let the pipeline re-apply it.** Full worked
examples (real `cloudbuild.yaml` from both repos), drift detection via a scheduled
`terraform plan -detailed-exitcode`, and state locking → `references/gitops-branch-model.md`.

## In-cluster reconciliation — Config Sync or Argo CD

```yaml
apiVersion: configsync.gke.io/v1beta1
kind: RootSync
metadata:
  name: root-sync
  namespace: config-management-system
spec:
  sourceType: git
  sourceFormat: unstructured
  git:
    repo: https://github.com/my-org/fleet-config
    branch: main
    dir: clusters/prod
    auth: gcpserviceaccount
    gcpServiceAccountEmail: config-sync@$PROJECT_ID.iam.gserviceaccount.com
    period: 15s
```

Config Sync's **self-healing is always on** — any manual `kubectl edit` on a
Config-Sync-managed object gets reverted on the next reconcile (plus an hourly full
resync even with zero drift). The admission webhook that *rejects* out-of-band changes
before they land (rather than reverting after) is a separate opt-in, off by default. For
multi-cloud/on-prem fleets, a UI-first workflow, or shops already standardized on it, Argo
CD is the alternative — see `cloudnative-cncf-devops`'s
`references/orchestration-gitops-crossplane.md` for its mechanics; this skill's
`references/config-sync-and-argo.md` covers the GKE-specific install and the
decision between the two.

## Progressive delivery — Cloud Deploy

```bash
gcloud deploy apply --file=clouddeploy.yaml --region=us-central1 --project=$PROJECT_ID
gcloud deploy releases create rel-$(date +%s) --delivery-pipeline=app-pipeline \
  --region=us-central1 --source=.
gcloud deploy rollouts approve rel-1730000000-to-prod-0001 \
  --delivery-pipeline=app-pipeline --release=rel-1730000000 --region=us-central1
```

A `release` is Skaffold-rendered once and is immutable; each `rollout` applies it to one
target in the pipeline's `serialPipeline.stages` order. `requireApproval: true` on a
`Target` pauses the rollout until someone with `roles/clouddeploy.approver` approves (or
a `clouddeploy-approvals` Pub/Sub subscriber does it programmatically — the ServiceNow
integration pattern). Canary is pod-count-based on GKE service-networking (a `-canary`
Deployment gets created alongside the original, Service selector adjusted) and true
traffic-percentage-based on Cloud Run — different mechanics for the same
`strategy.canary` config. Full DeliveryPipeline/Target schema, the four `Automation`
rule types, and turnkey HPC/AI blueprints via Cluster Toolkit's `gcluster` →
`references/cloud-deploy-progressive.md`.

## Production checklist / pitfalls that actually bite

- **Assuming the Cloud Build default SA still has project-Editor-equivalent power.**
  Since the May–Jun 2024 change, new projects' default SA (Compute Engine default SA) is
  *not* auto-granted broad access — a `terraform apply`/`kubectl apply` step that "just
  worked" in an old project 403s in a new one until you explicitly grant IAM roles.
  Use a purpose-built, least-privilege service account per pipeline either way.
- **Giving Cloud Build's service account standing write access to a production
  cluster.** If Config Sync/Argo CD reconciles that cluster, Cloud Build never needs
  `container.pods.*` write permissions on it at all — it only needs to push a commit to
  the config repo. Removing that credential removes an entire attack path.
- **Forgetting `logging: CLOUD_LOGGING_ONLY` (or another non-default value) when setting
  a custom `serviceAccount`.** Cloud Build's default logging mode requires the legacy
  default SA; pairing a custom SA with default logging fails the build outright.
  - **Hardcoded `gcr.io/PROJECT_ID/...` image references you never migrated.** Google's
  own `gcr.io/cloud-builders/*` images still resolve via redirect, but a *customer*
  GCR repository not migrated before the Oct 2025 deletion date is gone — check for any
  remaining hardcoded GCR paths in old Dockerfiles/manifests/Helm charts.
- **Treating `git revert` and "re-run the old Cloud Build job" as equivalent
  rollbacks.** They're not: revert changes the source-of-truth commit (traceable,
  works with any reconciler); re-running an old job redeploys old content but must
  still update the production branch/manifest to match, or the next sync overwrites it.
- **Mixing a conditional-keep and a most-recent-versions cleanup policy on one Artifact
  Registry policy entry.** Not allowed — and cleanup policies silently do nothing on a
  virtual repository (they only apply to standard and remote repos).
- **A `pool` mismatch between a Cloud Deploy `Target`'s `executionConfigs` and where you
  actually need network access.** Cloud Deploy's render/deploy phases run in the
  *default* Cloud Build pool unless a target's `executionConfigs[].workerPool` points at
  a private pool — the same VPC-reachability rules from Cloud Build apply here too.
- **100% canary on GKE service-networking or Cloud Run.** Not a valid configuration —
  the last phase is always `stable` (a full standard rollout), not a 100% canary phase.
- **Assuming Config Sync's self-healing means you don't need the admission webhook.**
  Self-healing is reactive (drift gets reverted on next reconcile, up to the sync
  period); the webhook is proactive (rejects the change before it's ever applied) and is
  opt-in — turn it on for anything where even a few seconds of drift is unacceptable.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/cloud-build-pipelines.md` | Writing or debugging a `cloudbuild.yaml`: step/top-level field reference, substitutions, `waitFor` DAGs, triggers (1st-gen vs 2nd-gen vs Developer Connect), private pools, secrets, SLSA provenance, and the 2024 default-service-account change. |
| `references/gitops-branch-model.md` | Designing the candidate→production branch model, PR-driven `terraform plan`/`apply`, git-revert rollback, environment promotion, drift detection, and state locking — with real `cloudbuild.yaml` from Google's reference repos. |
| `references/config-sync-and-argo.md` | Standing up in-cluster GitOps on GKE: Config Sync install, full `RootSync`/`RepoSync` field reference, self-healing vs drift-prevention webhook, multi-repo/multi-tenant fleet patterns, and Argo CD as the alternative. |
| `references/artifact-registry-and-builders.md` | Migrating off Container Registry, choosing standard/remote/virtual repositories, writing cleanup policies, and using or extending the official `cloud-builders` images. |
| `references/cloud-deploy-progressive.md` | Building a Cloud Deploy delivery pipeline: DeliveryPipeline/Target schema, canary strategies (GKE vs Cloud Run), approvals, `Automation` rules, and Cluster Toolkit's `gcluster` blueprint workflow for HPC/AI clusters. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com`
(Cloud Build, Artifact Registry, Config Sync, Cloud Deploy, Cluster Toolkit sections) and
the actual repos this skill is anchored to — `GoogleCloudPlatform/cloud-builders`,
`GoogleCloudPlatform/gke-gitops-tutorial-cloudbuild`,
`GoogleCloudPlatform/solutions-terraform-cloudbuild-gitops`, and
`GoogleCloudPlatform/cluster-toolkit`. Flag/field behavior shifts release to release —
re-verify anything version-sensitive before relying on it.
