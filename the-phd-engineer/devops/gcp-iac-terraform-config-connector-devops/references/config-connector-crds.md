# Config Connector — install, CRDs, Workload Identity, reconciliation, Direct resources

## Contents
- Namespaced vs cluster install mode
- Installing the Operator (manual and GKE add-on routes)
- `ConfigConnector` / `ConfigConnectorContext` CRs
- Workload Identity Federation for GKE — the controller's own auth
- The CRD catalog (verified `apiVersion`/`kind`) with real YAML
- Annotations that control reconciliation
- Direct resources — what's confirmed, and where to check what's current
- Config Controller (the managed flavor)
- Pitfalls

## Namespaced vs cluster mode

Both modes require installing the same Operator first; they differ in how the
controller(s) authenticate to GCP and how blast radius is scoped.

| | Namespaced mode | Cluster mode |
|---|---|---|
| Controllers | One `cnrm-controller-manager-<NAMESPACE>` per watched namespace | One `cnrm-controller-manager` for the whole cluster |
| GCP identity | One GSA **per namespace** (bound to that namespace's KSA) | One GSA for the entire cluster |
| Isolation | Strong — a compromised or misconfigured namespace can't touch another namespace's GCP project/permissions | Weak — every namespace's Config Connector resources reconcile with the same broad identity |
| Best for | Multi-tenant clusters, or any cluster where more than one team/project reconciles resources | Single-tenant platform clusters, small setups, fastest path to "it works" |
| Google's default guidance | Recommended for most production use cases | Simpler to reason about for a single owner |

Namespaced mode is the safer default the moment more than one team touches the
cluster. Don't reach for cluster mode just because it's fewer YAML files to
write.

## Installing the Operator

**Manual route** (either mode):
```bash
gcloud storage cp gs://configconnector-operator/latest/release-bundle.tar.gz release-bundle.tar.gz
tar zxvf release-bundle.tar.gz
kubectl apply -f operator-system/configconnector-operator.yaml
```

**GKE add-on route** — Google manages the Operator lifecycle for you, but the
cluster needs Workload Identity Federation for GKE enabled first
(`--workload-pool=PROJECT_ID.svc.id.goog` at cluster creation, or already
present on an existing cluster):
```bash
gcloud container clusters update CLUSTER_NAME \
  --location=LOCATION \
  --update-addons ConfigConnector=ENABLED
```
Enabling the add-on creates a `ConfigConnector` custom resource already
configured for **namespaced mode** by default; switching that installation to
cluster mode afterward requires applying your own `ConfigConnector` manifest
with `spec.mode: cluster` (below).

Terraform can drive the add-on directly instead of a separate `kubectl`/gcloud
step, which is the cleanest way to make "the cluster has KCC" part of the same
apply that created the cluster:
```hcl
resource "google_container_cluster" "platform" {
  name     = "platform"
  location = "us-central1"

  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  addons_config {
    config_connector_config {
      enabled = true
    }
  }
  # ... remaining cluster config
}
```

## `ConfigConnector` and `ConfigConnectorContext`

**Cluster mode** — one cluster-wide CR:
```yaml
apiVersion: core.cnrm.cloud.google.com/v1beta1
kind: ConfigConnector
metadata:
  name: configconnector.core.cnrm.cloud.google.com
spec:
  mode: cluster
  googleServiceAccount: "cnrm-system@my-project.iam.gserviceaccount.com"
  stateIntoSpec: Absent
```

**Namespaced mode** — the cluster-wide CR just declares the mode:
```yaml
apiVersion: core.cnrm.cloud.google.com/v1beta1
kind: ConfigConnector
metadata:
  name: configconnector.core.cnrm.cloud.google.com
spec:
  mode: namespaced
  stateIntoSpec: Absent
```
...and then **every namespace** that should reconcile GCP resources needs its
own context object naming the GSA to use for that namespace:
```yaml
apiVersion: core.cnrm.cloud.google.com/v1beta1
kind: ConfigConnectorContext
metadata:
  name: configconnectorcontext.core.cnrm.cloud.google.com
  namespace: team-checkout
spec:
  googleServiceAccount: "cnrm-team-checkout@my-project.iam.gserviceaccount.com"
  stateIntoSpec: Absent
```

`stateIntoSpec` controls **import behavior** for pre-existing GCP resources:
`Absent` (the current recommended default) means KCC won't copy live GCP state
back into `spec` on acquire, avoiding surprise diffs; `Merge` (the legacy
default) does copy it in, which can make an already-existing resource look
like it needs an immediate reconcile the moment you adopt it. Set it
explicitly rather than relying on whatever the installed version defaults to.

## Workload Identity Federation for GKE — the controller's own auth

**Cluster mode** binds a single GSA to the fixed `cnrm-controller-manager` KSA
in the `cnrm-system` namespace:
```bash
gcloud iam service-accounts create cnrm-system --project=HOST_PROJECT_ID

gcloud projects add-iam-policy-binding MANAGED_PROJECT_ID \
  --member="serviceAccount:cnrm-system@HOST_PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/owner"   # tighten this — see Pitfalls

gcloud iam service-accounts add-iam-policy-binding \
  cnrm-system@HOST_PROJECT_ID.iam.gserviceaccount.com \
  --member="serviceAccount:HOST_PROJECT_ID.svc.id.goog[cnrm-system/cnrm-controller-manager]" \
  --role="roles/iam.workloadIdentityUser"
```

**Namespaced mode** binds one GSA per namespace to that namespace's
controller, which uses a `-<NAMESPACE>` suffix:
```bash
gcloud iam service-accounts create cnrm-team-checkout --project=HOST_PROJECT_ID

gcloud projects add-iam-policy-binding MANAGED_PROJECT_ID \
  --member="serviceAccount:cnrm-team-checkout@HOST_PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/editor"   # tighten this — see Pitfalls

gcloud iam service-accounts add-iam-policy-binding \
  cnrm-team-checkout@HOST_PROJECT_ID.iam.gserviceaccount.com \
  --member="serviceAccount:HOST_PROJECT_ID.svc.id.goog[cnrm-system/cnrm-controller-manager-team-checkout]" \
  --role="roles/iam.workloadIdentityUser"

gcloud projects add-iam-policy-binding HOST_PROJECT_ID \
  --member="serviceAccount:cnrm-team-checkout@HOST_PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/monitoring.metricWriter"   # so controller metrics/logs still flow
```
`HOST_PROJECT_ID` and `MANAGED_PROJECT_ID` are frequently the same project;
they're written separately above because KCC supports a controller in one
project managing resources in another (a common pattern for a centralized
platform-team cluster managing per-team projects).

## The CRD catalog

All Config Connector CRDs are grouped `<service>.cnrm.cloud.google.com`, not a
single flat `cnrm.cloud.google.com` group — every resource verified below is
currently served at **`v1beta1`** (none has graduated to a `v1` GA version as
of this writing):

| Kind | apiVersion | Manages |
|---|---|---|
| `ConfigConnector` | `core.cnrm.cloud.google.com/v1beta1` | The cluster-wide operator configuration (mode) |
| `ConfigConnectorContext` | `core.cnrm.cloud.google.com/v1beta1` | Per-namespace GSA binding (namespaced mode) |
| `StorageBucket` | `storage.cnrm.cloud.google.com/v1beta1` | A GCS bucket |
| `ComputeNetwork` | `compute.cnrm.cloud.google.com/v1beta1` | A VPC network |
| `IAMServiceAccount` | `iam.cnrm.cloud.google.com/v1beta1` | A service account |
| `PubSubTopic` | `pubsub.cnrm.cloud.google.com/v1beta1` | A Pub/Sub topic |
| `RunService` | `run.cnrm.cloud.google.com/v1beta1` | A Cloud Run service (Knative-based Cloud Run Admin API) |
| `SpannerInstance` | `spanner.cnrm.cloud.google.com/v1beta1` | A Spanner instance |
| `SQLInstance` / `SQLDatabase` | `sql.cnrm.cloud.google.com/v1beta1` | A Cloud SQL instance / a database on it |
| `ConfigControllerInstance` | `configcontroller.cnrm.cloud.google.com/v1beta1` | A managed Config Controller instance itself (see below) |

This list is the resources named in this skill's brief, cross-checked against
the live reference docs — it is a small slice of the full catalog (the
project covers well over 100 GCP resource types). For anything not listed
here, check
`docs.cloud.google.com/config-connector/docs/reference/overview` directly
rather than guessing a `<service>.cnrm.cloud.google.com` group name — the
service-name segment doesn't always match the product's marketing name (e.g.
Cloud Run's is `run`, not `cloudrun`).

### Real YAML — cross-referenced resources

```yaml
# A network, a service account, and a bucket the SA can write to —
# showing how KCC resources reference each other by Kubernetes name.
apiVersion: compute.cnrm.cloud.google.com/v1beta1
kind: ComputeNetwork
metadata:
  name: app-vpc
  namespace: team-checkout
spec:
  autoCreateSubnetworks: false
---
apiVersion: iam.cnrm.cloud.google.com/v1beta1
kind: IAMServiceAccount
metadata:
  name: checkout-worker
  namespace: team-checkout
spec:
  displayName: "checkout worker"
---
apiVersion: storage.cnrm.cloud.google.com/v1beta1
kind: StorageBucket
metadata:
  name: acme-checkout-uploads
  namespace: team-checkout
  annotations:
    cnrm.cloud.google.com/force-destroy: "false"
spec:
  location: US
  uniformBucketLevelAccess: true
  publicAccessPrevention: enforced
  versioning:
    enabled: true
  softDeletePolicy:
    retentionDurationSeconds: 604800
---
apiVersion: iam.cnrm.cloud.google.com/v1beta1
kind: IAMPolicyMember
metadata:
  name: checkout-worker-can-write-uploads
  namespace: team-checkout
spec:
  member: "serviceAccount:checkout-worker@my-project.iam.gserviceaccount.com"
  role: "roles/storage.objectAdmin"
  resourceRef:
    apiVersion: storage.cnrm.cloud.google.com/v1beta1
    kind: StorageBucket
    name: acme-checkout-uploads
```

```yaml
# A Cloud SQL instance + database, and a PubSub topic — the SQLDatabase
# references its instance by Kubernetes name via instanceRef.
apiVersion: sql.cnrm.cloud.google.com/v1beta1
kind: SQLInstance
metadata:
  name: checkout-db
  namespace: team-checkout
spec:
  region: us-central1
  databaseVersion: "POSTGRES_15"
  settings:
    tier: db-custom-2-8192
---
apiVersion: sql.cnrm.cloud.google.com/v1beta1
kind: SQLDatabase
metadata:
  name: checkout
  namespace: team-checkout
spec:
  instanceRef:
    name: checkout-db
---
apiVersion: pubsub.cnrm.cloud.google.com/v1beta1
kind: PubSubTopic
metadata:
  name: checkout-events
  namespace: team-checkout
```

## Annotations that control reconciliation

Set these on the resource's `metadata.annotations` (or, for defaults, at the
namespace/`ConfigConnectorContext` level):

- **`cnrm.cloud.google.com/deletion-policy: "abandon"`** — on `kubectl delete`
  of the CRD, leave the underlying GCP resource in place instead of deleting
  it. The default deletes the live resource. Set this deliberately on
  anything where "someone deleted a namespace" should never mean "someone
  deleted a production database."
- **`cnrm.cloud.google.com/force-destroy: "true"|"false"`** (bucket-specific)
  — whether a non-empty `StorageBucket` can be deleted along with its objects.
- **`cnrm.cloud.google.com/project-id`** — pins which GCP project a
  cluster-mode resource belongs to, when it isn't implied by namespace/project
  annotation conventions.
- **`cnrm.cloud.google.com/state-into-spec`** — per-resource override of the
  `stateIntoSpec` behavior described above.

## How reconciliation actually behaves

`spec` is desired state; the controller polls/watches and calls the GCP API to
converge live state toward it, then reports `status.conditions` (`Ready`,
`UpToDate`) back onto the object — the same control-loop shape as every other
Kubernetes controller. Two consequences worth internalizing:

- **It fights console/CLI changes.** If someone edits the resource directly
  in the Cloud Console (a common "let me just quickly test something" move),
  KCC reverts it on the next reconcile. This is the point — it's the same
  self-healing property a Deployment has against a manually-edited Pod — but
  it surprises people who don't expect Kubernetes-style drift correction on
  what looks like "just a cloud resource."
- **Acquiring a pre-existing resource** (one KCC didn't create) works by
  applying a CR with the same identity (name/selfLink) and an
  `cnrm.cloud.google.com/state-into-spec` policy that matches your comfort
  level with the live state overwriting your YAML on first reconcile.

## Direct resources

Config Connector has historically reconciled a CRD through one of several
implementation strategies: a **Terraform-based** reconciler (conceptually
aligned with the same GCP-API-to-schema mapping the `google`/`google-beta`
providers use), a **DCL-based** reconciler (Google's internal Declarative
Client Library), and — increasingly, for new and migrated resources — a
**Direct** reconciler. The project is explicitly prioritizing Direct over the
older Terraform/DCL-based implementations going forward, for a more reliable
and more Kubernetes-native reconcile loop: Direct controllers are built
straight against the GCP service API with an explicit KRM↔API mapping layer,
are tested with **MockGCP** (a mock GCP API server used for controller unit
tests instead of hitting live GCP in CI), and — per the project's own
documentation — increasingly scaffolded with Gemini-assisted code generation
to speed up adding new resources and fields.

What this means practically: newer resources and newly-added fields on
existing resources increasingly land as Direct first. Each resource's own doc
page states its current reconciler/stability tier — check it before depending
on a brand-new field in production. **This section reflects what's confirmed
in the project's public docs as of this writing; the deepest, most current
architectural detail lives in the repo itself** —
`github.com/GoogleCloudPlatform/k8s-config-connector/tree/master/docs/develop-resources`
— read that directly before making an architecture decision that hinges on
exactly how a specific resource reconciles.

## Config Controller (the managed flavor)

Config Controller is Google's **hosted** version of Config Connector: instead
of installing the Operator yourself onto a cluster you run, Google provisions
and manages a dedicated GKE cluster (Standard or Autopilot) pre-bundled with
Config Connector, **Config Sync**, and **Policy Controller** — a turnkey
GitOps-plus-policy-plus-reconciliation control plane. As of **2026-09-02** it
no longer requires a GKE Enterprise/Anthos subscription; it's available as a
standard GKE capability.

Provision one via `gcloud`:
```bash
gcloud anthos config controller create CONFIG_CONTROLLER_NAME \
  --location=us-central1 \
  --full-management
```
or declaratively, once you already have a bootstrap KCC/Terraform presence, as
a `ConfigControllerInstance`:
```yaml
apiVersion: configcontroller.cnrm.cloud.google.com/v1beta1
kind: ConfigControllerInstance
metadata:
  name: platform-cc
spec:
  projectRef:
    external: "projects/my-project"
  location: us-central1
  managementConfig:
    fullManagementConfig:
      clusterCidrBlock: /20
      servicesCidrBlock: /24
```
Provisioning takes on the order of 15-20 minutes. Get credentials for the
resulting cluster with:
```bash
gcloud anthos config controller get-credentials CONFIG_CONTROLLER_NAME --location=us-central1
```

**Use Config Controller when** you want the GitOps-plus-policy bundle without
operating the cluster yourself — typically a platform team standing up a
central reconciliation control plane for many downstream teams. **Use
self-managed KCC on your own GKE cluster when** you already run GKE clusters
for workloads and want Config Connector as one more controller alongside your
application controllers, without a second dedicated cluster to operate.

## Pitfalls

- **Controller GSA over-permissioned from day one.** The getting-started docs
  bind `roles/owner` or `roles/editor` for speed. Replace that with
  predefined roles scoped to the resource types that namespace actually
  manages before any of this touches production data — a compromised
  controller pod with `roles/owner` on the managed project is a
  full-project compromise.
- **Default `deletion-policy` deletes the live resource.** A stray
  `kubectl delete namespace` (or a bad `kustomize` overlay) can delete a
  production Cloud SQL instance along with the namespace. Set
  `cnrm.cloud.google.com/deletion-policy: "abandon"` deliberately anywhere
  that's the wrong default.
- **Reconcile-loop API quota.** Every watched CRD generates periodic GCP API
  calls; a namespace with hundreds of Config Connector resources at a short
  reconcile interval can hit per-API read-QPS quotas, especially in cluster
  mode where every namespace shares one identity's quota bucket.
- **Fighting a human in the console.** Don't "just quickly test something" by
  hand-editing a KCC-managed resource in the Cloud Console — expect it to
  revert on the next reconcile, and don't be surprised when it does.
- **Assuming `v1beta1` means unstable in the casual sense.** These are
  production-used APIs at Google's own scale; `v1beta1` here signals "the
  schema may still evolve," not "don't run this in prod." Still, pin an
  Operator version rather than tracking `latest` for anything you can't
  tolerate a surprise upgrade on.
- **Config Connector and Terraform managing the same resource.** Whichever
  applies second treats the other's state as drift and reverts it in an
  endless fight. Pick one owner; see `references/terraform-vs-kcc.md`.
