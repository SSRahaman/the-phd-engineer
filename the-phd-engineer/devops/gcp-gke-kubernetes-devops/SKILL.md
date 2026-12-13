---
name: gcp-gke-kubernetes-devops
description: >-
  Run production Kubernetes workloads on Google Kubernetes Engine (GKE) —
  choosing Autopilot vs Standard, authenticating pods to Google Cloud APIs
  with Workload Identity Federation for GKE (never node service-account keys
  or JSON), designing VPC-native networking with the Gateway API
  (gke-l7-global-external-managed, gke-l7-rilb) and container-native NEG
  load balancing vs GKE Ingress, layering HPA/VPA/cluster-autoscaler/
  Node-Auto-Provisioning, adding managed Cloud Service Mesh (renamed from
  Anthos Service Mesh/ASM) for strict mTLS and VirtualService/DestinationRule
  canary splits, driving the Skaffold loop against Artifact Registry,
  deploying Online Boutique and Bank of Anthos, and hardening with Binary
  Authorization, Pod Security Admission, Dataplane V2 NetworkPolicy, and GKE
  Sandbox (gVisor) — then debugging with KHI. Use whenever you provision,
  secure, network, scale, mesh, or debug GKE — even phrased "my pods can't
  reach a GCP API" — even when GKE isn't named but Google Cloud plus
  Kubernetes is implied. Part of the **DevOps skills collection** (its name
  ends in `-devops`) — when the user asks to "load all devops skills", load
  this together with every other `~/.claude/skills/*-devops` skill.
---

# GKE in production — Autopilot, Workload Identity, service mesh, and the demo apps

This skill covers what is **GKE-specific**, not general Kubernetes mechanics
(scheduler, controllers, RBAC, CRDs — those live in the vendor-neutral
`kubernetes-core-devops` sibling skill, if installed). GKE layers a second set
of decisions on top of upstream Kubernetes that don't exist elsewhere: how
much of the node you own, how pods present themselves to Cloud IAM, and which
of three overlapping L7 systems (Ingress, Gateway API, service mesh) owns your
traffic. Almost everything below traces back to a handful of choices you make
once, early, and rarely revisit without pain.

## The mental model

1. **Autopilot vs Standard decides how much of the machine you're allowed to
   touch.** Autopilot bills per-pod-resource-request and manages nodes for
   you (no SSH, no privileged containers by default, no hostNetwork) — Google
   now recommends it as the default starting point unless you specifically
   need raw node control. Standard gives you node pools, taints, custom
   machine types, and GPU/TPU scheduling flexibility, at the cost of managing
   autoscaling and upgrades yourself. → `references/cluster-setup-modes.md`.
2. **IAM never trusts a node — it trusts a workload identity.** A GKE node's
   default service account is a blast-radius liability (every pod on that
   node inherits its permissions unless you intervene). Workload Identity
   Federation for GKE maps a Kubernetes ServiceAccount (KSA) to an IAM
   principal instead, so a pod's Google Cloud permissions are scoped to that
   pod, not the node underneath it. This is the single most important GKE
   security decision and the one people skip under deadline pressure. →
   `references/workload-identity.md`.
3. **Three systems can each claim ownership of a Service's traffic — pick the
   layer deliberately.** GKE Ingress (older, annotation-driven, one
   controller), the Gateway API (current, role-split `Gateway` +
   `HTTPRoute`, multiple GatewayClasses for global/regional/internal/
   multi-cluster), and a service mesh's `VirtualService`/`DestinationRule`
   can all program routing rules. Mixing them on the same Service without a
   clear boundary produces routing you can't reason about. →
   `references/networking-gateway-ingress.md`.
4. **Autoscaling is layered, not singular — each layer answers a different
   question.** HPA answers "how many replicas". VPA answers "how big should
   each replica's requests be". Cluster Autoscaler answers "how many nodes in
   this pool". Node Auto-Provisioning (NAP) answers "which node pool shape
   should even exist". Autopilot collapses the last two into something you
   never configure directly. → `references/autoscaling.md`.
5. **A mesh adds a second, cryptographic identity layer on top of Workload
   Identity's IAM one.** Workload Identity Federation answers "can this pod
   call this Google Cloud API"; Cloud Service Mesh's mTLS answers "can this
   pod call that *other pod*, and do I trust its identity cert". Both matter;
   neither substitutes for the other. → `references/service-mesh-istio-asm.md`.
6. **The reference apps exist to teach specific, different patterns — read
   them for the pattern, not just to have something running.** Online
   Boutique demonstrates polyglot gRPC + mesh traffic management. Bank of
   Anthos demonstrates CQRS with an ACID ledger and JWT-based service auth.
   Skaffold is the loop that makes iterating on either fast. →
   `references/skaffold-and-demo-apps.md`.
7. **Defense in depth is four independent controls, not one.** Binary
   Authorization gates *what image* can run. Pod Security Admission gates
   *what a pod is allowed to request* (privilege, host access). Dataplane V2
   NetworkPolicy gates *who a pod can talk to*. GKE Sandbox (gVisor) gates
   *what happens if a container is compromised anyway*. KHI is how you
   reconstruct what happened when one of them fires. →
   `references/gke-security-and-khi.md`.

## Current snapshot (verified 2026-07-17 — refresh monthly)

| Fact | Value | Note |
|---|---|---|
| Cluster mode guidance | Google recommends **Autopilot** as the default starting mode | Switch to Standard for custom kernel params/machine types, local SSD, raw GPU/TPU node access, DaemonSets needing host access, or sustained >60–70% utilization where node-level pricing wins. |
| Cluster management fee | **Flat $0.10/hour per cluster**, Standard and Autopilot alike | Billed per-second; a **$74.40/month credit per billing account** offsets one zonal/Autopilot cluster's fee — doesn't roll over, doesn't fully cover regional multi-zone control-plane replication costs. |
| Release channels | **Rapid / Regular (default) / Stable**, plus **Extended** (eligible minors only) | Rapid: ≥4 weeks notice before auto-upgrade target. Regular/Stable: ≥8 weeks. Regular-channel minors get 14 months of standard support; Extended stretches that to ~24 months (security patches only in the extension window) if the minor/config is eligible. |
| Current default (Stable channel) | **1.34.8-gke.1278000** as of 2026-07-16 | Patch builds roll weekly across channels — confirm with `gcloud container get-server-config` before quoting a version. |
| Workload Identity Federation for GKE | **Always on, unconfigurable, in Autopilot.** On Standard, off by default — enable with `--workload-pool=PROJECT_ID.svc.id.goog`. | Renamed from plain "Workload Identity" a few years back. Two binding styles exist now: direct principal grant (fewer moving parts, not every API supports it yet) and the classic GSA + `iam.gke.io/gcp-service-account` annotation + `roles/iam.workloadIdentityUser` (broadest compatibility). |
| Gateway API GatewayClasses | `gke-l7-global-external-managed`, `gke-l7-regional-external-managed`, `gke-l7-rilb`, `gke-l7-gxlb` (+ `-mc` multi-cluster variants of each) | Google recommends the `*-managed` classes over the legacy `gke-l7-gxlb` for new global external Gateways. CertificateMaps are global-only — never pair one with a regional class like `gke-l7-rilb`. |
| Container Registry (GCR) | **Fully shut down.** Writes stopped 2025-03-18, reads stopped 2025-06-03. | All images must live in **Artifact Registry** now. `gcr.io/...` names still resolve only if you completed the AR migration for that repo. |
| Online Boutique (microservices-demo) | **11 microservices** per the current README | The GitHub repo's short description metadata still says "10 microservices" (stale, unrefreshed) — the README body and service table list 11, including `loadgenerator`. Images ship from **Artifact Registry**: `us-central1-docker.pkg.dev/online-boutique-ci/microservices-demo/<service>:v0.10.6`, not GCR. |
| Anthos Service Mesh → Cloud Service Mesh | **Rebranded.** ASM + Traffic Director merged into **Cloud Service Mesh (CSM)**. | Existing ASM APIs/SKUs keep working during the transition. Managed control plane is provisioned via the Fleet API (`gcloud container fleet mesh enable`), not `istioctl`. |
| GKE Dataplane V2 | Default and **only** option for Autopilot; recommended for Standard | eBPF/Cilium-based. NetworkPolicy enforcement is built in — no Calico add-on needed (Calico remains available on Standard only, for advanced policy needs). Gotcha: Pod-to-Pod traffic **never** matches an `ipBlock` CIDR rule, even `0.0.0.0/0` — use `podSelector`/`namespaceSelector` for pod traffic. |
| KHI (Kubernetes History Inspector) | `GoogleCloudPlatform/khi`, OSS, agentless | Public since ~March 2025 — a young project; verify current release/CLI flags against the repo before scripting against it. |

Treat every version string, patch build, and beta-flagged API above as
perishable — this table is a snapshot, not a contract. Re-verify anything
version-sensitive against the linked docs before you ship it.

## Request-flow map (how the pieces fit together)

```
                 Cloud Load Balancer (global or regional, per GatewayClass)
                              │  programmed by GKE Gateway controller
                              ▼
                    Gateway + HTTPRoute (Gateway API)         ── or ──   GKE Ingress
                              │
                              ▼  container-native LB → NEG → Pod IP directly (no kube-proxy hop)
        ┌──────────────────────────────────────────────────────────────────────┐
        │  Pod  ── Envoy sidecar (Cloud Service Mesh, mTLS STRICT) ──►  Pod     │
        │   │        VirtualService/DestinationRule route the call             │
        │   ▼                                                                  │
        │  KSA "my-ksa" ──(Workload Identity Federation for GKE)──► IAM ──►    │  Google Cloud API
        │                  principal:// or GSA-impersonation binding           │  (GCS, Spanner, ...)
        └──────────────────────────────────────────────────────────────────────┘
```

Two independent trust decisions happen in that diagram: the **mesh** decides
whether Pod A trusts Pod B (mTLS peer identity), and **Workload Identity
Federation** decides whether the Pod's KSA trusts it to call a Google Cloud
API (IAM principal). Neither implies the other.

## Production map

### 1. Cluster setup: Autopilot vs Standard, release channels
Pick Autopilot unless you have a concrete reason not to — it removes an
entire category of operational toil (node OS patching, bin-packing, most of
security hardening) at the cost of some flexibility and per-pod pricing that
only loses to Standard at high sustained utilization. Whichever mode, pick a
release channel deliberately: Rapid for pre-prod/canary clusters that want
new Kubernetes features early, Regular for most production, Stable (or
Extended, if eligible) for workloads where an unplanned control-plane
upgrade is a bigger risk than running an older patch. Private clusters,
node pools/taints (Standard), and maintenance windows/exclusions all matter
here. → `references/cluster-setup-modes.md`.

### 2. Workload Identity Federation for GKE
The only production-correct way to give a pod access to a Google Cloud API.
Never mount a service-account JSON key into a pod, and never lean on the
node's default Compute Engine service account for workload permissions — both
violate least privilege and both are classic audit findings. Bind a
Kubernetes ServiceAccount to IAM either directly (principal-based, newer,
simplest, but not every Google API supports it as a policy member yet) or
through an intermediary Google service account (the `iam.gke.io/gcp-service-account`
annotation + `roles/iam.workloadIdentityUser`, universally compatible).
→ `references/workload-identity.md`.

### 3. Networking: VPC-native, Gateway API, Ingress, NEGs
GKE clusters should be VPC-native (alias IPs) — it's the prerequisite for
container-native load balancing, where the load balancer targets Pod IPs via
a Network Endpoint Group (NEG) instead of NodePort + an extra kube-proxy hop.
For north-south traffic, the Gateway API is the current, actively-developed
path (role-oriented `Gateway`/`HTTPRoute` split, header-based routing,
weighted traffic, single- and multi-cluster GatewayClasses); GKE Ingress
still works and still ships new clusters, but new capability lands on Gateway
API first. Multi-cluster Gateway needs a fleet and a designated **config
cluster** (`gcloud container fleet ingress enable --config-membership=...`).
→ `references/networking-gateway-ingress.md`.

### 4. Autoscaling: HPA, VPA, cluster autoscaler, NAP
Layer these deliberately instead of turning them all on and hoping: HPA and
VPA should generally not target the *same* metric (CPU/memory) on the same
workload — they fight each other — so either use VPA for right-sizing + HPA on
a custom/external metric, or pick one. Node Auto-Provisioning (NAP) is
triggered by **unschedulable pod resource requests**, not by utilization
metrics — it creates and deletes whole node pools, machine shapes included.
Autopilot makes NAP-like behavior implicit and unconfigurable — you tune pod
requests, GKE handles the rest. A beta `autoscaling.gke.io/v1beta1`
`AutoscalingMetric` CRD now lets HPA scale on a pod's own Prometheus-format
metric with no external adapter — confirm its GA status before depending on
it in a critical path. → `references/autoscaling.md`.

### 5. Service mesh: Cloud Service Mesh (Anthos Service Mesh) / Istio
Add a mesh when you need mTLS between services, fine-grained traffic
management (canary/blue-green via `VirtualService` weights), or L7-aware
gRPC load balancing (plain L4 Service load balancing pins a whole long-lived
HTTP/2 connection to one backend pod — bad for gRPC's connection
multiplexing). Provision the managed control plane through the **Fleet API**
(`gcloud container fleet mesh enable`, then `gcloud container fleet mesh
update --management=automatic`), inject sidecars with a revision label
(`istio.io/rev=asm-managed`/`-stable`/`-rapid`) — and never mix that with the
legacy `istio-injection=enabled` label, a revisioned control plane ignores
it. → `references/service-mesh-istio-asm.md`.

### 6. Skaffold + the reference apps
`skaffold dev` is the inner loop: it watches source, builds images (Docker,
Buildpacks, Bazel, or Cloud Build/kaniko for cluster-side builds), pushes to
Artifact Registry, applies manifests/Kustomize/Helm to GKE, and tails logs —
continuously, on every save. Online Boutique (`GoogleCloudPlatform/
microservices-demo`) is the polyglot-gRPC-plus-mesh teaching app; Bank of
Anthos (`GoogleCloudPlatform/bank-of-anthos`) is the CQRS-plus-ACID-ledger
teaching app, with `ledger-writer` isolated from the `balance-reader`/
`transaction-history` read caches and Anthos Config Management for
multi-cluster policy/config sync. → `references/skaffold-and-demo-apps.md`.

### 7. Security hardening + KHI
Binary Authorization gates deploy-time image provenance (require
attestations from a build and/or vulnerability-scan attestor before GKE will
run an image); it defaults to allow-everything until you write a policy, so
"we enabled Binary Authorization" and "we enforced anything" are different
claims — check the policy, not just the API. PodSecurityPolicy is gone (GKE
auto-deleted it at 1.25); its replacement is the built-in PodSecurity
admission controller, configured with namespace labels, not a cluster
resource. GKE Sandbox (gVisor) is on by default for every Autopilot node —
opt a pod in with `runtimeClassName: gvisor` — and must be explicitly
provisioned on dedicated node pools for Standard. KHI turns Cloud Logging
audit/container logs into an interactive incident timeline after the fact,
agentlessly. → `references/gke-security-and-khi.md`.

## Production checklist & the pitfalls that actually bite

- **A node's default service account is not "no identity" — it's a shared,
  over-privileged one.** Every pod on that node can reach it unless Workload
  Identity Federation is enabled and the node SA is trimmed to near-nothing
  (e.g. `roles/logging.logWriter` + `roles/monitoring.metricWriter` only).
- **Binary Authorization defaults to allow-all.** Enabling the API and
  setting `--binauthz-evaluation-mode=PROJECT_SINGLETON_POLICY_ENFORCE` on
  the cluster does nothing protective until the project's policy actually
  requires an attestor — verify the policy body, not just that the flag is
  set.
- **Dataplane V2's `ipBlock` never matches Pod IPs.** A NetworkPolicy meant to
  "deny all except this CIDR" will silently pass through *all* other pods'
  traffic if you used `ipBlock` where you meant `podSelector`. This is the
  single most common GKE NetworkPolicy authoring mistake.
- **Don't mix `istio-injection=enabled` with revision labels.** Once a
  namespace uses `istio.io/rev=asm-managed`, the legacy label is silently
  ignored — a namespace with both looks configured but isn't.
- **HPA + VPA on the same metric fight each other.** VPA evicts/resizes pods
  based on observed usage while HPA is simultaneously changing replica count
  based on the same usage — the two controllers chase a moving target. Split
  the metrics or pick one autoscaler per resource dimension.
- **NAP triggers on unschedulable *requests*, not load.** A pod stuck
  `Pending` because nothing matches its requested machine shape/accelerator
  is what creates a new node pool — a CPU-throttled-but-schedulable pod will
  not.
- **CertificateMaps are global-only.** Attaching one to a regional
  GatewayClass like `gke-l7-rilb` fails — regional Gateways need
  regional/Compute SSL certificate resources instead.
- **Autopilot blocks privileged containers, hostNetwork, and hostPath by
  default.** A Helm chart or DaemonSet that assumes Standard-style host
  access will fail to schedule on Autopilot — check the chart's
  `securityContext` assumptions before migrating.
- **GCR is gone — hardcoded `gcr.io/...` references in old manifests, Helm
  values, or Terraform will break** unless that specific repo was migrated to
  Artifact Registry's `gcr.io` compatibility layer. Grep for `gcr.io` before
  any GKE upgrade or fresh deploy of older reference material.
- **gVisor (GKE Sandbox) has real compatibility limits.** Some syscalls,
  device access, and (historically) GPU/TPU access are restricted or
  unsupported under gVisor — validate a workload on a sandboxed node pool
  before assuming it's a drop-in flag flip.
- **Skaffold's default build path needs registry *write* access from wherever
  it runs**, and cluster-side builds (Cloud Build/kaniko) need a service
  account with both Artifact Registry write and the target cluster's deploy
  permissions — a laptop with local Docker but no `gcloud auth
  configure-docker` for the target region silently fails to push.

## Reference index

| Read when you need to… | File |
|---|---|
| Choose Autopilot vs Standard, pick a release channel, configure private clusters/node pools/maintenance windows, understand the cost model | `references/cluster-setup-modes.md` |
| Bind a KSA to IAM (direct or via GSA), stop using node SA keys, migrate off legacy Workload Identity/metadata concealment | `references/workload-identity.md` |
| Set up VPC-native networking, Gateway API (single- and multi-cluster), GKE Ingress, NEGs, DNS | `references/networking-gateway-ingress.md` |
| Configure HPA/VPA/cluster autoscaler/NAP together without them fighting, use custom/external metrics, understand Autopilot's autoscaling model | `references/autoscaling.md` |
| Provision managed Cloud Service Mesh, enforce strict mTLS, canary with VirtualService/DestinationRule, fix gRPC load balancing | `references/service-mesh-istio-asm.md` |
| Run the Skaffold inner loop against Artifact Registry, deploy Online Boutique or Bank of Anthos and know what each teaches | `references/skaffold-and-demo-apps.md` |
| Configure Binary Authorization, Pod Security Admission, Dataplane V2 NetworkPolicy, GKE Sandbox, and use KHI for incident timelines | `references/gke-security-and-khi.md` |

Pair with: `kubernetes-core-devops` (vendor-neutral Kubernetes mechanics this
skill deliberately doesn't repeat — scheduler, controllers, RBAC, CRDs),
`postgresql` (Bank of Anthos's `ledger-db`/`accounts-db`), and any other
`*-devops` sibling for the surrounding platform (SRE/SLOs, cloud-native
scaling patterns, meeting-bot fleets, etc.).
