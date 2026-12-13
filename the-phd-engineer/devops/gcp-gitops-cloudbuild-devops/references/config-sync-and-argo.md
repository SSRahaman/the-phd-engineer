# In-cluster GitOps on GKE — Config Sync (RootSync/RepoSync) and Argo CD

Cloud Build is event-driven: it runs once, on a trigger, then stops watching. Nothing
about a `kubectl apply` step notices if someone later runs `kubectl edit` by hand, or if
a controller mutates a resource, or if a `HorizontalPodAutoscaler` and a GitOps tool
fight over replica count. **In-cluster reconciliation** fixes this by moving the "does
reality match git" check inside the cluster, running continuously, forever — that's what
Config Sync and Argo CD both are.

## Table of contents
- [Why in-cluster reconciliation beats push](#why-in-cluster-reconciliation-beats-push)
- [Config Sync architecture](#config-sync-architecture)
- [Installing Config Sync](#installing-config-sync)
- [RootSync vs RepoSync](#rootsync-vs-reposync)
- [Full RootSync/RepoSync field reference](#full-rootsyncreposync-field-reference)
- [Rendering: Kustomize and Helm](#rendering-kustomize-and-helm)
- [Checking sync status](#checking-sync-status)
- [Drift: self-healing vs the admission webhook](#drift-self-healing-vs-the-admission-webhook)
- [Multi-repo, multi-tenant fleet pattern](#multi-repo-multi-tenant-fleet-pattern)
- [Argo CD as the alternative](#argo-cd-as-the-alternative)

## Why in-cluster reconciliation beats push

A Cloud Build `kubectl apply` step needs a service account credential with **write**
access to the cluster, sitting in a CI system — exactly the kind of credential attackers
go looking for, and exactly the kind of access that's hard to audit ("what did this
build's SA actually change, three months ago?"). Config Sync/Argo CD invert this: the
reconciler runs as a pod **inside** the cluster and only needs **read** access to a git
repo. Nothing outside the cluster ever holds cluster-write credentials. The reconciler
also runs forever, not once — so it self-heals drift a one-shot `kubectl apply` step
would never even notice happened.

## Config Sync architecture

Config Sync is GKE Enterprise's (formerly Anthos Config Management's) GitOps operator.
Per synced source, a **reconciler pod** runs with sidecar containers doing the actual
work: `git-sync`/`oci-sync`/`helm-sync` (pulls the source), a **hydration-controller**
(renders Kustomize overlays or Helm charts into plain manifests), and the reconciler
proper (diffs rendered output against live cluster state and applies). An optional
**admission webhook** intercepts write requests to Config-Sync-managed objects for drift
*prevention* (see below).

## Installing Config Sync

```bash
gcloud services enable anthosconfigmanagement.googleapis.com configdelivery.googleapis.com

gcloud beta container fleet config-management enable

# apply-spec.yaml
# applySpecVersion: 1
# spec:
#   configSync:
#     enabled: true
#     sourceFormat: unstructured
#     syncRepo: https://github.com/my-org/fleet-config
#     syncBranch: main
#     policyDir: clusters/prod
#     secretType: gcpserviceaccount
#     gcpServiceAccountEmail: config-sync@PROJECT_ID.iam.gserviceaccount.com

gcloud beta container fleet config-management apply \
  --membership=MEMBERSHIP_NAME --config=apply-spec.yaml --project=$PROJECT_ID
```

That fleet-feature path is the documented, supported install for GKE Enterprise
clusters. Once installed, either let the fleet feature manage the `RootSync` for you via
`apply-spec.yaml`, or — for anything beyond the single root sync (multi-repo, per-team
delegation) — apply `RootSync`/`RepoSync` custom resources directly with `kubectl`, as
shown below.

## RootSync vs RepoSync

- **`RootSync`** — cluster-scoped. Can create and manage **any** resource, including
  cluster-scoped ones (`ClusterRole`, `Namespace`, CRDs) and RBAC for other syncs. There
  is conventionally one root sync per cluster, pointed at a "platform" repo that only
  platform/infra teams control.
- **`RepoSync`** — namespace-scoped. Can only manage resources **inside its own
  namespace**. This is how you delegate "team X owns everything under namespace `x`,
  synced from team X's own repo" without giving team X's repo any cluster-wide power.

## Full RootSync/RepoSync field reference

`spec.sourceType`: `git` (default), `oci`, or `helm`.

`spec.sourceFormat`: `unstructured` (recommended; matches a normal directory of YAML) or
`hierarchy` (Config Sync's older structured-repo convention). `RootSync` supports both;
`RepoSync` is always `unstructured`.

**`spec.git`:**

| Field | Notes |
|---|---|
| `repo` | Required. |
| `branch` | Default `master`. Prefer `revision` (below) in new configs. |
| `revision` | Branch, tag, or **full** commit hash (not abbreviated). Default `HEAD`. |
| `dir` | Root directory within the repo to sync from. Default `/`. |
| `auth` | Required. One of `none`, `ssh`, `cookiefile`, `token`, `gcenode`, `gcpserviceaccount`, `githubapp`. |
| `secretRef.name` | K8s Secret holding credentials, for the auth modes that need one. |
| `period` | Poll interval. Default `15s`. |
| `proxy` | Outbound proxy URL; compatible with `cookiefile`/`none`/`token` auth. |
| `noSSLVerify` | Disable TLS verification (self-signed internal git servers). |
| `caCertSecretRef.name` | Secret holding a custom CA cert, key `cert`. |

**`spec.oci`** (source is an OCI image, `tar` or `tar+gzip` compressed):

| Field | Notes |
|---|---|
| `image` | Required — OCI image reference. |
| `dir` | Default `/`. |
| `auth` | Required. One of `gcenode`, `k8sserviceaccount`, `gcpserviceaccount`, `token`, `none`. |
| `period` | Default `15s`. |
| `secretRef.name`, `caCertSecretRef.name` | As above. |

**`spec.helm`:**

| Field | Notes |
|---|---|
| `repo`, `chart` | Required. |
| `version` | Pinned version, a range, or `latest` (default). |
| `period` | Re-pull interval. Default 1 hour — much coarser than git's 15s. |
| `auth` | Required. One of `token`, `gcenode`, `k8sserviceaccount`, `gcpserviceaccount`, `none`. |
| `releaseName` | Helm release name. |
| `namespace` | Target namespace (`RootSync` only); mutually exclusive with `deployNamespace`. |
| `deployNamespace` | Uses kpt's `set-namespace` function to retarget rendered output. |
| `values` | Inline values override (YAML). |
| `valuesFileRefs` | ConfigMap refs (`name` + optional `dataKey`) for larger values files. |
| `includeCRDs` | Default `false`. |
| `secretRef.name`, `caCertSecretRef.name` | As above. |

**`spec.override`** (tuning knobs, all optional):

| Field | Notes |
|---|---|
| `statusMode` | `enabled` (default) or `disabled` — whether Config Sync writes detailed status. |
| `reconcileTimeout` | Per-resource reconcile timeout. Default `5m`. |
| `resources` | Per-container (`containerName`) CPU/memory request/limit overrides. |
| `enableShellInRendering` | Default `false`; set `true` to let Kustomize pull remote bases over HTTP(S) during hydration. |
| `logLevels` | Per-container verbosity 0–10 (git-sync defaults to 5). |
| `gitSyncDepth` | Commits to fetch; `0` = full clone. |
| `apiServerTimeout` | Default `15s`. |
| `namespaceStrategy` | `implicit` (default) or `explicit` — `RootSync` only. |
| `roleRefs` | RBAC bindings (`kind`, `name`, optional `namespace`) granted to the reconciler. |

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
    gcpServiceAccountEmail: config-sync@PROJECT_ID.iam.gserviceaccount.com
    period: 15s
```

```yaml
# Namespace-delegated example: platform repo's RootSync declares this RepoSync,
# which then hands namespace "payments" to the payments team's own repo.
apiVersion: configsync.gke.io/v1beta1
kind: RepoSync
metadata:
  name: repo-sync
  namespace: payments
spec:
  sourceType: git
  sourceFormat: unstructured
  git:
    repo: https://github.com/my-org/payments-k8s-config
    branch: main
    dir: /
    auth: gcpserviceaccount
    gcpServiceAccountEmail: payments-config-sync@PROJECT_ID.iam.gserviceaccount.com
    period: 15s
```

## Rendering: Kustomize and Helm

Kustomize `kustomization.yaml` overlays are rendered natively by the hydration
controller — no extra config needed for local bases. Remote bases fetched over
HTTP(S) need `spec.override.enableShellInRendering: true`. For Helm, either point
`spec.sourceType: helm` directly at a chart (table above), or keep using Kustomize with
its `helmCharts` field if you need Kustomize-style patches layered on top of a chart's
output.

## Checking sync status

```bash
gcloud components install nomos        # ships as part of the Google Cloud CLI
nomos status                            # per-cluster: last-applied commit hash + errors
nomos vet                               # validate a repo BEFORE pushing/merging
kubectl get rootsync,reposync -A -o wide
```

`nomos vet` is worth wiring into the config repo's own Cloud Build PR trigger — validate
the manifests Config Sync will try to apply *before* merge, the same way `terraform
plan` gates a Terraform PR (`references/gitops-branch-model.md`).

## Drift: self-healing vs the admission webhook

Two independent, complementary layers:

- **Self-healing** (always on, cannot be disabled): Config Sync continuously watches
  every object it manages and reverts any drift back to what the source of truth says,
  on the next reconcile — plus a full resync every hour even with zero detected drift,
  as a backstop. A `kubectl edit` on a managed `Deployment` gets silently reverted within
  one sync period (default 15s for git sources).
- **Drift-prevention admission webhook** (opt-in, **disabled by default**): intercepts
  the write request itself and rejects it outright if it doesn't match the source of
  truth, *before* it's ever applied — proactive instead of reactive. Turn this on for
  anything where even a few seconds of live drift is unacceptable (e.g., a security
  policy object you don't want touched even transiently). The trade-off is that
  legitimate emergency `kubectl` access to a managed object now requires either
  temporarily pausing the sync or going through the source repo — there's no more
  "quick fix now, reconcile later."

## Multi-repo, multi-tenant fleet pattern

The standard shape for a platform team managing infra while delegating app config to
product teams: one `RootSync` on a cluster points at a **platform** repo; that repo's
manifests *include* a `RepoSync` object per delegated namespace (like the `payments`
example above), each pointing at a **different, team-owned** repo. The platform team
controls which namespaces exist and which `RepoSync`s are allowed to exist (since only
the `RootSync` can create namespace-scoped `RepoSync` objects in the first place) —
product teams get self-service deploys into their own namespace without ever touching
the platform repo or getting cluster-wide RBAC.

## Argo CD as the alternative

Argo CD is the CNCF-graduated, UI-first GitOps operator — same reconciliation model
(pull-based, continuous, self-healing via `syncPolicy.automated.selfHeal`), different
operational shape: an `Application` CRD instead of `RootSync`/`RepoSync`, a web UI and
CLI most teams find more approachable for browsing sync state and diffs, and
`ApplicationSet` for templating many `Application`s across a fleet (Config Sync's
`RepoSync`-per-namespace equivalent). This skill doesn't re-derive Argo CD's mechanics —
`cloudnative-cncf-devops`'s `references/orchestration-gitops-crossplane.md` (same
collection) covers `Application`/`ApplicationSet`, the App-of-Apps pattern, and
Argo CD vs Flux in depth.

What's GKE-specific enough to call out here:
- Install Argo CD's `application-controller` and `repo-server` service accounts with
  **Workload Identity Federation for GKE** rather than long-lived K8s secrets, the same
  way you'd bind any other in-cluster workload to a Google service account.
  `gcp-gke-kubernetes-devops` (same collection) covers Workload Identity setup in depth.
  - Expose the Argo CD UI behind **IAP** (`gcp-compute-networking-devops`'s
  `references/secure-access-iap.md`) instead of a public LoadBalancer — Argo CD's own
  auth is not something to trust as your only perimeter.

**When to pick which:**

| Pick | When |
|---|---|
| **Config Sync** | Already a GKE Enterprise/fleet shop; want the hierarchical multi-repo delegation model built in; want Google support and tight integration with Policy Controller and fleet features; team is comfortable with CRDs + `kubectl`/`nomos` over a UI. |
| **Argo CD** | Multi-cloud or hybrid fleet (not all-GKE); want a UI for sync status/diffs/rollback as a first-class workflow; already standardized on Argo CD/Flux elsewhere in the org; want the CNCF-neutral tool with the largest ecosystem of plugins and examples. |

Both can coexist on the same fleet for different clusters — this is not an
all-or-nothing choice at the org level, only per cluster (or even per namespace, via
`RepoSync` on some namespaces and an Argo CD `Application` watching others, though
running both reconcilers against the *same* objects is a recipe for a fight — don't).
