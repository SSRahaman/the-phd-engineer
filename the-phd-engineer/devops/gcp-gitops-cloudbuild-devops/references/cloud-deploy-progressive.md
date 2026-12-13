# Cloud Deploy progressive delivery, and Cluster Toolkit for HPC/AI blueprints

Cloud Deploy is a promotion **orchestrator**, not a build or render tool — Skaffold does
the actual rendering and applying. Cloud Deploy's job is sequencing an already-built,
already-rendered artifact through a series of targets, with approvals and canary gates
between them, and keeping first-class API objects (`releases`, `rollouts`) as the audit
trail instead of relying on git history alone. Bundled into this same reference:
Cluster Toolkit, which brings the same "declarative YAML in git, compiled to
infrastructure" discipline to HPC/AI cluster provisioning.

## Table of contents
- [Mental model: release, rollout, pipeline](#mental-model-release-rollout-pipeline)
- [skaffold.yaml — the one hard requirement](#skaffoldyaml--the-one-hard-requirement)
- [DeliveryPipeline and Target schema](#deliverypipeline-and-target-schema)
- [Creating and promoting releases](#creating-and-promoting-releases)
- [Approvals](#approvals)
- [Canary deployment strategies](#canary-deployment-strategies)
- [Automation rules](#automation-rules)
- [Terraform for Cloud Deploy resources](#terraform-for-cloud-deploy-resources)
- [Cluster Toolkit: gcluster and blueprints](#cluster-toolkit-gcluster-and-blueprints)

## Mental model: release, rollout, pipeline

- A **`DeliveryPipeline`** defines the promotion *order*: an ordered list of target IDs
  (`serialPipeline.stages`) a release moves through, e.g. `dev` → `staging` → `prod`.
- A **`Target`** is one deploy destination: a GKE cluster, a Cloud Run location, or a
  `customTarget` (anything else, via a plugin contract).
- A **`release`** is created once from source + a Skaffold config, rendered by Skaffold
  immediately, and is **immutable** thereafter — promoting a release to the next target
  never re-renders it, it deploys the exact same rendered manifests everywhere.
- A **`rollout`** is one release being applied to one target. A release moving through
  three targets creates three rollouts, each independently trackable/approvable.

## skaffold.yaml — the one hard requirement

> "The only thing that's required in order for Cloud Deploy to operate is a
> `skaffold.yaml` file that identifies manifests to render."

At release-creation time, Cloud Deploy calls `skaffold render` to produce plain
manifests from whatever Skaffold config you point it at (raw YAML, Kustomize, Helm — any
renderer Skaffold itself supports). At deploy time, for each rollout, it calls Skaffold's
apply path against that target's runtime (GKE, Cloud Run, or a custom target's own apply
logic). Different Skaffold **profiles** per stage (`profiles: [prod]` on the prod stage
of `serialPipeline.stages`) is how one `skaffold.yaml` serves environment-specific
overlays without needing environment-specific delivery pipelines.

## DeliveryPipeline and Target schema

```yaml
apiVersion: deploy.cloud.google.com/v1
kind: DeliveryPipeline
metadata:
  name: app-pipeline
description: Progressive delivery for the app service
serialPipeline:
  stages:
  - targetId: staging
    profiles: []
  - targetId: prod
    profiles: ['prod']
    strategy:
      canary:
        runtimeConfig:
          kubernetes:
            serviceNetworking: {}
        canaryDeployment:
          percentages: [25, 50]
          disablePodOverprovisioning: false
---
apiVersion: deploy.cloud.google.com/v1
kind: Target
metadata:
  name: staging
gke:
  cluster: projects/my-project/locations/us-central1/clusters/staging-cluster
---
apiVersion: deploy.cloud.google.com/v1
kind: Target
metadata:
  name: prod
requireApproval: true
gke:
  cluster: projects/my-project/locations/us-central1/clusters/prod-cluster
executionConfigs:
- usages: ['RENDER', 'DEPLOY']
  workerPool: projects/my-project/locations/us-central1/workerPools/deploy-pool
  serviceAccount: clouddeploy-runner@my-project.iam.gserviceaccount.com
```

Field notes:
- `kind` is one of `DeliveryPipeline`, `Target`, `Automation`, `CustomTargetType`, or
  `DeployPolicy` — all under `apiVersion: deploy.cloud.google.com/v1`.
- A `Target` declares exactly one runtime: `gke.cluster`, `run.location`, or
  `customTarget.customTargetType` (plus `dnsEndpoint`/`internalIp`/`proxyUrl` options on
  `gke` for private-cluster access patterns).
- `executionConfigs[].usages` is an enum: `RENDER`, `PREDEPLOY`, `DEPLOY`, `VERIFY`,
  `POSTDEPLOY`, `ANALYSIS` — each can point at its own `workerPool` (a **Cloud Build**
  private pool, `references/cloud-build-pipelines.md`) and `serviceAccount`, so a prod
  target's deploy step can run inside your VPC on a private pool while staging's runs on
  the default shared pool.
- By convention, a file defining a pipeline **and** its targets together is named
  `clouddeploy.yaml`; one that only defines a pipeline referencing targets kept in
  separate files is `delivery-pipeline.yaml`. Either way:

  ```bash
  gcloud deploy apply --file=clouddeploy.yaml --region=us-central1 --project=$PROJECT_ID
  ```

## Creating and promoting releases

```bash
gcloud deploy releases create rel-$(date +%s) \
  --delivery-pipeline=app-pipeline --region=us-central1 --source=.

# Promotion to the next stage in serialPipeline.stages happens automatically unless
# an Automation rule or a requireApproval gate holds it (see below).
```

## Approvals

`requireApproval: true` on a `Target` pauses any rollout to that target in a "pending
approval" state. Approving requires `roles/clouddeploy.approver` on the approver's
identity:

```bash
gcloud deploy rollouts approve rel-1730000000-to-prod-0001 \
  --delivery-pipeline=app-pipeline --release=rel-1730000000 --region=us-central1
```

For approvals driven by an external system (a ticket needing sign-off in ServiceNow, a
Slack workflow, etc.) rather than a human running `gcloud`, subscribe to the
`clouddeploy-approvals` Pub/Sub topic and call the Cloud Deploy API to approve/reject
programmatically once your external workflow completes.

## Canary deployment strategies

Three configurations, same `strategy.canary` stanza, increasing control:

1. **Automated** (`canaryDeployment.percentages`) — give Cloud Deploy a list of
   percentages (e.g. `[25, 50]`) and it generates the phases for you:
   `canary-25` → `canary-50` → `stable`. Simplest option, no per-phase customization.
2. **Custom-automated** (`customCanaryDeployment.phaseConfigs`) — you define each phase
   explicitly: a name, a percentage, a Skaffold profile, and optional
   verify/predeploy/postdeploy jobs per phase. Use this when different canary phases
   need genuinely different config, not just "more traffic."
3. **Fully custom** — you own all the traffic-balancing configuration yourself via a
   custom target/renderer, for topologies Cloud Deploy's built-in GKE/Cloud Run
   mechanics don't model.

**GKE service-networking mechanics** (`runtimeConfig.kubernetes.serviceNetworking`):
Cloud Deploy creates a **second** `Deployment` (original name + `-canary` suffix),
copies `Secret`s/`ConfigMap`s alongside it (also `-canary`-suffixed), and updates the
`Service`'s selector so it matches pods from **both** Deployments. Canary percentage is
achieved by **pod count**, not a traffic-shaping proxy — a 25% canary on a 4-replica
Deployment means provisioning 1 extra canary pod (5 total, 1-of-5 ≈ 20-25%), not an
actual 25%-weighted traffic split. Set `disablePodOverprovisioning: false` (the default)
to let Cloud Deploy add pods to hit the target percentage more precisely; setting it
`true` reuses existing replica capacity instead, at the cost of percentage accuracy. GKE
**Gateway API** networking is a separate, more precise mode using Gateway API's native
weighted routing instead of pod-count approximation — reach for it when canary
percentage accuracy actually matters (e.g., statistically comparing canary metrics).

**Cloud Run** canary is different again: Cloud Run's own native traffic splitting does
an actual percentage-based split between revisions, not a pod-count approximation — the
same `strategy.canary` config produces more precise traffic control on Cloud Run than on
GKE service-networking.

**Constraint that applies everywhere**: 100% is not a valid canary percentage for GKE
service-networking, GKE attached clusters, or Cloud Run — the final phase is always
`stable`, a full standard (non-canary) rollout, never "canary at 100%."

## Automation rules

An `Automation` resource attaches one or more rules to a delivery pipeline (or specific
target labels), letting promotion/advancement/repair happen without a human running
`gcloud deploy` commands each time. Four rule types, up to 250 rules per pipeline:

| Rule | Behavior |
|---|---|
| `promoteReleaseRule` | Auto-promotes a release to the next target after a successful rollout to the current one. |
| `timedPromoteReleaseRule` | Auto-promotes on a schedule (e.g., "promote to prod every weekday at 9am") rather than immediately on success. |
| `advanceRolloutRule` | Auto-advances a rollout from one **phase** to the next within a canary (`sourcePhases`, optional `wait` up to `20160m`/14 days) — this is what auto-progresses `canary-25` → `canary-50` → `stable` without a human clicking through each phase. |
| `repairRolloutRule` | Automatically retries a failed rollout a configured number of times before giving up and surfacing it as failed. |

```yaml
apiVersion: deploy.cloud.google.com/v1
kind: Automation
metadata:
  name: auto-advance-canary
deliveryPipeline: app-pipeline
serviceAccount: clouddeploy-automation@my-project.iam.gserviceaccount.com
selector:
  targets:
  - id: prod
rules:
- advanceRolloutRule:
    id: advance-after-bake
    sourcePhases: ['canary-25']
    wait: 10m
```

Automation rules are how "canary with a bake time, then auto-promote if nothing paged"
gets built without a person in the loop for the common case, while `requireApproval`
and manual `rollouts approve` stay available for the targets that need a human gate
regardless of automation (a `Target` can have both an `Automation` rule advancing its
canary phases *and* `requireApproval: true` gating the final promotion into it).

## Terraform for Cloud Deploy resources

`GoogleCloudPlatform/terraform-google-cloud-deploy` and the upstream `hashicorp/google`
provider both expose Cloud Deploy natively: `google_clouddeploy_delivery_pipeline`,
`google_clouddeploy_target` (with an optional `worker_pool` field pointing at a
`google_cloudbuild_worker_pool` — the Terraform-native way to wire a target's render/
deploy execution to a private pool instead of the default), and
`google_clouddeploy_automation`. Managing pipeline/target/automation definitions as
Terraform resources — rather than hand-applied `clouddeploy.yaml` — puts them through
the same PR-review-then-apply pipeline as everything else in
`references/gitops-branch-model.md`, and is the natural choice if the surrounding infra
is already Terraform-managed. For deep Terraform-on-GCP patterns (state, modules,
Config Connector as the alternative CRD-based approach), see the `gcp-iac-terraform-config-connector-devops` skill in this same collection.

## Cluster Toolkit: gcluster and blueprints

[`GoogleCloudPlatform/cluster-toolkit`](https://github.com/GoogleCloudPlatform/cluster-toolkit)
(renamed from **HPC Toolkit** at v1.37.0, 2024-08-02 — the binary was renamed `ghpc` →
`gcluster`, with `ghpc` kept as a symlink so old scripts don't break) turns a
declarative YAML **blueprint** into a Terraform (and, for VM image baking, Packer)
deployment folder for turnkey HPC/AI clusters — part of Google Cloud's **AI
Hypercomputer** offering.

**Workflow:** author a blueprint → `gcluster create` compiles it (with its referenced
modules) into a deployment folder of generated Terraform/Packer config → `gcluster
deploy` (or a plain `terraform apply` inside that folder) actually provisions it →
`gcluster destroy` tears it down. `gcluster` ships as a standalone binary (release
bundles for Linux/macOS, amd64/arm64) or buildable from source with `make`.

```yaml
# blueprint.yaml — minimal example
blueprint_name: research-cluster

vars:
  project_id: my-hpc-project
  deployment_name: research-cluster-01
  region: us-central1
  zone: us-central1-a

deployment_groups:
- group: primary
  modules:
  - id: network
    source: modules/network/vpc

  - id: filestore
    source: modules/file-system/filestore
    use: [network]
    settings:
      local_mount: /home

  - id: slurm-controller
    source: community/modules/scheduler/schedmd-slurm-gcp-v6-controller
    use: [network, filestore]
```

Module fields: `id` (referenced by other modules' `use` lists), `source` (a path under
the toolkit's `modules/`, `community/examples/`/`community/modules/`, or a remote git
URL for third-party modules), `kind` (`terraform`, default, or `packer` for image-baking
modules), `use` (which other module IDs' outputs this module can consume — e.g. the
Slurm controller consuming the VPC's network output), `settings` (module-specific
config), and optional `outputs` to surface as Terraform outputs of the whole deployment.
`terraform_backend_defaults` at the blueprint level configures remote state (typically a
GCS backend) for every generated module in one place instead of per-module.

**Supported HPC OS images**: HPC Rocky Linux 8, Debian 11, Ubuntu 22.04 (additional/
Slurm-specific image options are tracked in the toolkit's own `vm-images.md` — verify
against it if pinning a less common image, since Slurm images must match specific
module versions).

**Where this connects back to GitOps**: a blueprint is just YAML in git — the same
candidate/production and PR-driven-plan discipline from
`references/gitops-branch-model.md` applies directly: run `gcluster create` (which only
*generates* Terraform, doesn't apply anything) as a Cloud Build PR-trigger step to catch
a broken blueprint before merge, and gate the actual `terraform apply` behind the normal
merge-to-main trigger. Treat an HPC/AI cluster blueprint exactly like any other
Terraform-generating input — because that's structurally all it is.
