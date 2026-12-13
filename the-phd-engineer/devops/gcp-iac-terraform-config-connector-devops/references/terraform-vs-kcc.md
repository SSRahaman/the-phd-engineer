# Terraform vs Config Connector — decision guide, and combining both

## Contents
- The core distinction: apply-once vs reconcile-forever
- Decision matrix
- Combining both: Terraform bootstraps the platform, KCC owns app-adjacent resources
- Real HCL: enabling KCC from the same apply that creates the cluster
- GitOps pairing: KCC + Config Sync/Argo/Flux
- Anti-pattern: dual ownership
- What real blueprints actually choose

## The core distinction

Terraform's model is **plan, review, apply, done** — a human or a pipeline
triggers a convergence, and nothing runs in between applies. Config
Connector's model is **always reconciling** — a controller inside a
Kubernetes cluster is continuously diffing a CRD's `spec` against live GCP
state and correcting drift, the same as any other Kubernetes controller.
Neither model is strictly better; they're suited to different lifecycles.

## Decision matrix

| Characteristic | Favors Terraform | Favors Config Connector |
|---|---|---|
| Change frequency | Rarely (networks, org policy, projects) | Tracks an app's own deploy cadence |
| Ownership | Platform/infra team, review-gated | App team, same PR as the app manifests |
| Scope | Can span multiple clouds/SaaS/on-prem | GCP + Kubernetes API only |
| Lifecycle coupling | Independent of any single workload | Coupled to a workload's namespace/Helm release |
| Operational prerequisite | None — just a CLI and a state backend | You already run (or will run) a GKE cluster with a controller |
| Failure mode if left unattended | Nothing happens — no apply, no change | Silently keeps reconciling — a bad `spec` gets continuously re-applied |
| Typical resources | VPCs, subnets, org policy, folders, IAM at the platform level, KMS key rings | A topic/bucket/database created and torn down alongside a specific microservice |

Use this as a first-pass filter, not a hard rule — plenty of teams run 100%
Terraform and never adopt KCC, and that's a perfectly reasonable choice too
(see "What real blueprints actually choose," below).

## Combining both: Terraform bootstraps, KCC owns the app layer

The common, effective pattern: **Terraform provisions the platform that KCC
runs on**, including turning KCC itself on, and then **KCC owns resources
whose lifecycle belongs to an application**, not the platform.

Concretely, Terraform is responsible for:
- The GKE cluster itself (Standard or Autopilot).
- Workload Identity Federation for GKE being enabled on that cluster.
- The Config Connector GKE add-on being enabled (or the Operator installed,
  for non-add-on installs).
- The GSA(s) Config Connector will use, and their Workload Identity bindings.
- Anything genuinely platform-level: the Shared VPC the cluster's node pool
  sits in, the org policy that governs the project, KMS key rings.

Config Connector is then responsible for:
- Anything an application team creates alongside their own Kubernetes
  manifests: a `PubSubTopic` a service publishes to, a `SQLDatabase` on a
  shared `SQLInstance`, a `StorageBucket` scoped to one workload.

## Real HCL: enabling KCC from the same apply that creates the cluster

```hcl
resource "google_container_cluster" "platform" {
  name     = "platform"
  location = "us-central1"
  project  = var.project_id

  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  addons_config {
    config_connector_config {
      enabled = true
    }
  }

  # ... network, node pool, release channel, etc.
}

resource "google_service_account" "kcc_checkout" {
  account_id   = "cnrm-team-checkout"
  display_name = "Config Connector — team-checkout namespace"
}

resource "google_project_iam_member" "kcc_checkout_roles" {
  for_each = toset([
    "roles/storage.admin",
    "roles/pubsub.admin",
    "roles/cloudsql.admin",
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.kcc_checkout.email}"
}

resource "google_service_account_iam_member" "kcc_checkout_wif" {
  service_account_id = google_service_account.kcc_checkout.name
  role                = "roles/iam.workloadIdentityUser"
  member              = "serviceAccount:${var.project_id}.svc.id.goog[cnrm-system/cnrm-controller-manager-team-checkout]"
}
```

Note the IAM roles above are **per-resource-type predefined roles**
(`roles/storage.admin`, `roles/pubsub.admin`, `roles/cloudsql.admin`), not the
`roles/owner`/`roles/editor` shortcuts the quickstart docs use — this is the
production-grade version of the binding shown in
`references/config-connector-crds.md`. Terraform then hands off: from this
point forward, `ConfigConnector`/`ConfigConnectorContext`/resource CRDs are
applied via `kubectl` or GitOps, not Terraform.

## GitOps pairing: KCC + Config Sync/Argo/Flux

KCC's reconciliation loop only does half the job on its own — it keeps GCP in
sync with whatever CRDs are currently applied to the cluster, but something
still needs to get the *right* CRDs onto the cluster from a reviewed source of
truth. Pair it with a GitOps controller — **Config Sync** (Google's own,
integrated with Config Controller's bundle), Argo CD, or Flux — watching a
repo where application manifests and their Config Connector CRDs live
side-by-side. The result: a single reviewed PR can add a Deployment, its
Service, and the `PubSubTopic` it needs, all reconciled by their respective
controllers the moment the PR merges and the GitOps controller syncs.

## Anti-pattern: dual ownership

Never let Terraform and Config Connector manage the **same** GCP resource.
Whichever tool applies second sees the other's most recent change as drift and
reverts it — an infinite fight, or worse, alternating "correct" states
depending on which reconciler last ran. If a resource genuinely needs to be
visible to both sides:

- Let one tool own it (create + update + delete).
- Have the other **read it only** — a `data "google_storage_bucket" "x"`
  data source in Terraform, or an `external-ref`-style read in KCC — rather
  than declaring a competing `resource`/CRD for the same underlying object.

## What real blueprints actually choose

Worth knowing as a data point when someone assumes "we're on GKE, so we
should use Config Connector everywhere": Google's own current app-layer
blueprint, `terraform-google-enterprise-application` (the replacement for the
deprecated `terraform-example-foundation-app` — see
`references/foundation-blueprint.md`), does **not** use Config Connector by
default. It's built on GKE Fleets, Config Sync, Cloud Service Mesh, Policy
Controller, and Cloud Deploy — all Terraform-and-Kubernetes-native, but
without KCC in the mix. That's not a signal KCC is deprecated or discouraged;
it's a signal that **KCC is genuinely opt-in** even for teams deep into GKE,
and the right call depends on whether you actually have app-adjacent GCP
resources whose lifecycle benefits from riding alongside Kubernetes manifests
— not on which platform you happen to run on.
