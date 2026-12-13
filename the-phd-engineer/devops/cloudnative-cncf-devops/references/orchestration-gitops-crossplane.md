# Orchestration, GitOps & Crossplane

Standing up the deploy pipeline: the orchestration substrate, how config gets from Git
to a running cluster, progressive rollout of that config, and using Kubernetes itself
as a control plane for things that aren't Kubernetes.

## Contents
- The orchestration substrate (and where to go deeper)
- Packaging: Helm vs Kustomize, at ecosystem altitude
- GitOps CD: Argo CD vs Flux
- Progressive delivery: Argo Rollouts vs Flagger
- Crossplane: Kubernetes as a universal control plane
- Choosing a stack
- Pitfalls

## The orchestration substrate (and where to go deeper)

**Kubernetes** (Graduated) is the orchestration default; **containerd** or **CRI-O**
(both Graduated) is the container runtime underneath it via CRI; **etcd** (Graduated)
is the cluster's consistent key-value store of record. This reference stays at
ecosystem/tool-selection altitude — for the object model, scheduling, RBAC, storage,
and hands-on debugging, use the `kubernetes-core-devops` skill (vendor-neutral) or
`gcp-gke-kubernetes-devops` (GKE-specific: Autopilot, Workload Identity, GKE Gateway).

One selection note that *is* ecosystem-level: containerd vs CRI-O. Both are Graduated
CRI runtimes; containerd is the more widely deployed default (Docker's runtime
lineage, used by GKE/EKS/AKS by default), while CRI-O was purpose-built for Kubernetes
by Red Hat and is the default on OpenShift. Pick based on your platform's default
rather than switching deliberately — both are safe, boring choices.

## Packaging: Helm vs Kustomize, at ecosystem altitude

**Helm** (Graduated) and **Kustomize** (bundled in `kubectl`, part of the Kubernetes
project) are both safe defaults, solving different problems — Helm packages and
templates reusable software for distribution, Kustomize patches your own plain YAML
per environment. They compose (`helm template` piped into Kustomize overlays) more
often than they compete. For the full templating/overlay mechanics, release lifecycle,
Helm 3 vs 4 differences, and CRD/operator patterns, see the `kubernetes-core-devops`
skill's `references/helm-kustomize-operators.md` — this reference doesn't repeat that
depth.

## GitOps CD: Argo CD vs Flux

Both are Graduated CNCF continuous-delivery controllers that reconcile a Git repo
(desired state) against the cluster (actual state) using a **pull model**: an
in-cluster controller pulls and applies, so no external system needs cluster-admin
`kubectl` credentials. This is the practical meaning of "declarative + GitOps" in the
cloud-native principles list — Git becomes the one auditable source of truth for
cluster state.

**Argo CD** — an `Application` CRD points at a repo path (raw manifests, a Helm chart,
or a Kustomize overlay); ships a web UI for sync status/diffs; `ApplicationSet`
templates many Applications (per-cluster, per-tenant, per-environment generators).
Sync can be automatic or gated on manual approval; sync waves/hooks order
multi-resource rollouts (e.g. CRDs before the objects that use them). Argo CD is on
its 3.x line — **3.5 was in release-candidate as of mid-2026** (GA targeted shortly
after), adding **internal mTLS** between the repo-server and other components plus
**Source Integrity** (Git commit signature verification before sync, set via
`sourceIntegrity.required: true` on the `Application` spec or
`argocd app set --source-integrity-required`) — a direct response to supply-chain
pressure on GitOps pipelines. Verify the current GA version at
`github.com/argoproj/argo-cd/releases` before pinning a deployment guide to a version
number; this line moves on a roughly-quarterly cadence.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata: { name: web, namespace: argocd }
spec:
  project: default
  source: { repoURL: https://github.com/org/repo, path: overlays/prod, targetRevision: main }
  destination: { server: https://kubernetes.default.svc, namespace: prod }
  syncPolicy: { automated: { prune: true, selfHeal: true } }
```

**Flux** (v2) — composable controllers (`source-controller`, `kustomize-controller`,
`helm-controller`, `notification-controller`, `image-automation-controller`...) driven
by CRDs (`GitRepository`, `Kustomization`, `HelmRelease`, `ImagePolicy`); no bundled UI
(pair with Weave GitOps, Capacitor, or a third-party dashboard); leans "Kubernetes-
native, CLI/CRD-first." Recent Flux releases (2.8+) added Helm 4 support end-to-end,
including Server-Side Apply and richer `HelmRelease` health checks.

```yaml
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata: { name: web, namespace: flux-system }
spec:
  interval: 5m
  path: ./overlays/prod
  sourceRef: { kind: GitRepository, name: repo }
  prune: true
```

Both support `prune` (remove cluster objects deleted from Git) and self-heal (revert
manual `kubectl edit` drift back to Git) — turn both on deliberately, since together
they make Git the *only* legitimate place to change desired state. Pick on team fit:
Argo CD if you want a UI and per-Application visualization out of the box; Flux if you
want a composable-controller, no-UI-required model, or you're already in the
Flux/Flagger ecosystem.

## Progressive delivery: Argo Rollouts vs Flagger

Neither a Deployment's rolling update nor a bare GitOps sync gives you traffic-shifted
canary or blue-green rollout with automatic analysis/rollback — that's what a
progressive-delivery controller adds on top.

- **Argo Rollouts** replaces the `Deployment` kind with a `Rollout` CRD that drives
  canary/blue-green steps, integrates with a metrics provider (Prometheus, Datadog,
  CloudWatch) for automated `AnalysisRun` gating, and shifts traffic via a mesh (Istio,
  Linkerd) or an Ingress/Gateway API controller.
- **Flagger** (part of the Flux/Weaveworks ecosystem; not itself separately listed on
  CNCF's Graduated/Incubating ladder as of this writing — verify at `cncf.io/projects`
  if that matters to your procurement process) does the equivalent: progressively
  shifts traffic and rolls back automatically on metric regression, integrating with
  the same mesh/ingress layer.

Pick the one that matches your GitOps controller: Argo Rollouts pairs naturally with
Argo CD (same project family, same UI), Flagger with Flux.

## Crossplane: Kubernetes as a universal control plane

**Crossplane** graduated CNCF on **October 28, 2025**. It extends the Kubernetes API
with CRDs that represent *external* infrastructure (a cloud SQL instance, a DNS zone,
a whole application stack) and reconciles them the same way a Deployment controller
reconciles Pods — so `kubectl apply` and GitOps (Argo CD/Flux, above) become your
infrastructure-provisioning interface too, not just your workload interface.

Core building blocks:
- **Provider** — installs CRDs + a controller for one system's resources (e.g.
  `provider-aws`, `provider-gcp`, `provider-kubernetes`, `provider-helm`).
- **Managed Resource (MR)** — a Crossplane CRD representing one external resource 1:1
  (e.g. an RDS instance). Created/updated/deleted by the provider's controller.
- **Composition** — a template that assembles multiple MRs (and other resources) into
  one higher-level abstraction.
- **Composition Function** — a small program (Go, Python, KCL, or written against the
  function SDKs) invoked over gRPC as a pipeline step during composition — the modern
  replacement for the older patch-and-transform-only compositions, letting you write
  real logic (loops, conditionals, external calls) instead of a flat patch list.
- **Composite Resource (XR)** — the higher-level custom API a platform team exposes to
  application teams (e.g. `PostgresInstance`), backed by a Composition.

**Crossplane v2** changed the default shape of the last two: XRs are **namespaced by
default** (v1 made XRs cluster-scoped with an optional namespaced `Claim` as the
user-facing proxy), and **Managed Resources are namespaced too** — so a namespaced XR
can now compose purely namespaced resources end-to-end, including non-Crossplane
Kubernetes objects (a `Deployment`) or third-party CRs (a Cluster API `Cluster`) in the
same namespace. v1-style cluster-scoped XRs/MRs still work — most teams can upgrade
v1 to v2 without breaking changes. **v2.2** (March 2026) added a pipeline
debugger/inspector, CEL-based composition validation, unified runtime configuration,
and schema-aware composition functions.

```yaml
# A namespaced Composite Resource request (Crossplane v2 shape)
apiVersion: database.example.org/v1alpha1
kind: PostgresInstance
metadata: { name: app-db, namespace: team-payments }
spec:
  parameters:
    storageGB: 20
    version: "16"
  compositionSelector:
    matchLabels: { provider: gcp }
```

**When Crossplane, when plain Terraform-in-CI, when a cloud-native operator:**
- Reach for Crossplane when application teams should self-serve infrastructure through
  the *same* Kubernetes API/GitOps flow they already use for workloads, with drift
  detection and continuous reconciliation — not just apply-then-forget.
- Plain Terraform (run from CI, or via a Terraform-Kubernetes-operator bridge) stays
  simpler when infrastructure changes are infrequent, owned by a small platform team,
  and don't need to be exposed as a self-service API to other teams.
- On GCP specifically, **Config Connector (KCC)** is Google's own CRD-based
  alternative covering GCP resources only — see the `gcp-iac-terraform-config-connector-devops`
  skill for that comparison in depth. Crossplane's pitch is multi-cloud/multi-system
  control from one API; KCC's is deeper, more current GCP-native coverage without
  taking on Crossplane's provider-abstraction layer.

## Choosing a stack

| Decision | Default | Reach for the alternative when |
|---|---|---|
| GitOps controller | Argo CD | Flux, if you want CLI/CRD-first with no bundled UI |
| Progressive delivery | Argo Rollouts (with Argo CD) | Flagger (with Flux) |
| Packaging | Helm (third-party software) + Kustomize (your own overlays) | Rarely just one — most stacks use both together |
| Infra-as-Kubernetes-API | Crossplane | A cloud-specific operator (Config Connector on GCP) if you're genuinely single-cloud and want narrower, faster-updated coverage |

## Pitfalls
- **Turning on `prune` + `selfHeal` without scoping the source path tightly.** An
  over-broad `Application`/`Kustomization` source can prune cluster resources you
  never intended to bring under GitOps.
- **Hand-editing a GitOps-managed or Helm-managed resource with `kubectl edit`.**
  Self-heal reverts it (if on); if off, you've silently forked cluster state from Git
  without anyone noticing until the next sync.
- **Adopting Crossplane for a handful of rarely-changed resources.** The
  provider/composition/XR machinery is real ongoing operational surface — it pays off
  once multiple teams are self-serving infrastructure, not for "we provision one S3
  bucket."
- **Assuming Composition Functions are optional polish.** Patch-and-transform-only
  compositions run out of expressiveness fast (no loops/conditionals); budget for
  learning the function pipeline model from the start rather than migrating later.
- **Mixing management styles on one object** — e.g. `helm upgrade` and a GitOps
  controller both claiming ownership, or Terraform and Crossplane provisioning the
  same cloud resource — causes field-ownership conflicts and flapping reconciliation.
