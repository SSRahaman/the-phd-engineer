---
name: kubernetes-core-devops
description: >-
  Run production Kubernetes the vendor-neutral way (distinct from the GKE-specific
  gcp-gke-kubernetes-devops): the core object model and how to operate it safely.
  Covers workloads (Deployment/StatefulSet/DaemonSet/Job/CronJob, init + native
  sidecar containers), scheduling (requests/limits + QoS, affinity/anti-affinity,
  taints/tolerations, topologySpreadConstraints, PriorityClass, PodDisruptionBudgets),
  networking (ClusterIP/NodePort/LoadBalancer, EndpointSlices, CoreDNS, Ingress vs the
  Gateway API, NetworkPolicy default-deny, CNI), storage (PV/PVC/StorageClass, CSI,
  access modes), config (ConfigMap/Secret, encryption-at-rest, external secrets),
  autoscaling (HPA v2/VPA/Cluster Autoscaler/KEDA), rollouts (rolling/canary/blue-green,
  probes, graceful termination), security (RBAC, ServiceAccount token projection, Pod
  Security Admission after PSP removal, securityContext, ValidatingAdmissionPolicy/CEL,
  OPA Gatekeeper/Kyverno), packaging (Helm, Kustomize, Argo CD/Flux), CRDs/operators,
  and hands-on debugging (kubectl describe/logs/events, `kubectl debug` ephemeral
  containers, CrashLoopBackOff/OOMKilled/ImagePullBackOff/Pending triage). Use whenever
  you write or debug Kubernetes manifests, size or schedule pods, wire Services/Ingress/
  NetworkPolicy, mount volumes, set RBAC, autoscale, or diagnose a broken pod on ANY
  cluster (kind/k3s/EKS/AKS/on-prem) — even phrased "my pod won't start" or "expose this
  deployment". Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# Kubernetes core — production workloads, networking, storage, RBAC, and ops

Kubernetes is a **declarative reconciliation engine**: you write the desired state
(objects in the API server, persisted in etcd), and controllers continuously drive the
cluster toward it. Almost every operational decision follows from three facts — (1) you
describe *what*, never *how*, so debugging means comparing desired vs observed
(`kubectl describe`, events, controller status); (2) the **Pod** is the atom of
scheduling and every higher object (Deployment, StatefulSet, Job) just manages Pods; and
(3) scheduling, healing, scaling, and networking are all **level-triggered control
loops**, so transient failures self-correct and permanent ones loop forever (that's what
`CrashLoopBackOff` *is*). This skill is vendor-neutral core Kubernetes; for GKE-specific
Autopilot/Workload-Identity/Gateway details use `gcp-gke-kubernetes-devops`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Version** | Track the current stable minor (≈1.33, released ~Apr 2026; ~3 minors supported, 14-month patch window). Verify exact latest via kubernetes.io/releases each refresh. | Feature gates and API GA depend on the minor. Don't cite an API `beta` if it's since GA. |
| **Native sidecar containers** | `initContainers` with `restartPolicy: Always` — beta since **1.29**, targeting GA around 1.33. They start before app containers and stay running; they fix the old "sidecar outlives Job" problem. | Use native sidecars for log shippers/proxies instead of plain containers so ordering + Job completion work. |
| **PodSecurityPolicy** | **Removed in 1.25.** The replacement is **Pod Security Admission** (namespace labels: `privileged`/`baseline`/`restricted`). | Any manifest or guide mentioning PSP is stale; enforce PSA + a policy engine. |
| **Gateway API** | GA (`v1`) since Oct 2023; the modern successor to Ingress for L7 (and L4 via TCPRoute). Ingress is stable but frozen. | New north-south routing should prefer Gateway API where the controller supports it. |
| **ValidatingAdmissionPolicy** | CEL-based, in-tree admission — **GA in 1.30**. Also `MutatingAdmissionPolicy` (newer). | For simple policy you may not need OPA/Kyverno; CEL runs in-process with no webhook. |
| **Autoscaling** | HPA `autoscaling/v2` (multi-metric), VPA (separate install), Cluster Autoscaler, **KEDA** for event-driven/scale-to-zero. | Pick HPA for CPU/RPS, KEDA for queue-depth/cron/external metrics. |

If any version fact above is stale when you read this, trust kubernetes.io over the table.

## The mental model in one paragraph

`kubectl apply` writes your object to the API server → the relevant **controller**
notices the delta → for a Deployment it creates/updates a **ReplicaSet** → the ReplicaSet
creates **Pods** → the **scheduler** binds each Pod to a node that fits its
requests/affinity/taints → the **kubelet** on that node pulls images and starts
containers, running probes → **kube-proxy**/CNI wire Service VIPs and pod networking →
**CoreDNS** resolves Service names. When something is wrong, walk that chain in order:
`kubectl get`/`describe` the object, read its **events**, then its Pods, then the node.

## Production map — where to go

- **Workloads & scheduling** — Deployment vs StatefulSet vs DaemonSet vs Job/CronJob,
  init + native sidecars, requests/limits + QoS, affinity, taints, topology spread,
  PriorityClass, PodDisruptionBudgets → `references/workloads-and-scheduling.md`
- **Services, networking, Ingress/Gateway** — Service types, EndpointSlices, CoreDNS,
  Ingress vs Gateway API, NetworkPolicy default-deny, CNI → `references/services-networking-ingress.md`
- **Storage & config** — PV/PVC/StorageClass, CSI, access modes, ConfigMap/Secret,
  encryption-at-rest, external secrets → `references/storage-and-config.md`
- **RBAC & pod security** — Roles/bindings, ServiceAccount token projection, PSA,
  securityContext, ValidatingAdmissionPolicy/CEL, Gatekeeper/Kyverno → `references/rbac-and-pod-security.md`
- **Autoscaling & rollouts** — HPA/VPA/Cluster Autoscaler/KEDA, rolling/canary/blue-green,
  probes, graceful termination → `references/autoscaling-and-rollouts.md`
- **Helm, Kustomize, operators** — templating vs overlays, Argo CD/Flux GitOps, CRDs +
  the operator pattern → `references/helm-kustomize-operators.md`
- **Debugging & troubleshooting** — the diagnosis order, CrashLoopBackOff/OOMKilled/
  ImagePullBackOff/Pending/Evicted, `kubectl debug` ephemeral containers → `references/debugging-and-troubleshooting.md`

## Production checklist / the mistakes that bite

- **Always set resource `requests` (and usually `limits`).** No requests → the scheduler
  guesses, packing nodes until they OOM/evict. CPU limits throttle; memory limits kill
  (OOMKilled). Set memory `request == limit` for critical pods (Guaranteed QoS).
- **Readiness ≠ liveness.** Readiness gates traffic; liveness restarts the container. A
  too-aggressive liveness probe on a slow-starting app causes restart loops — use a
  `startupProbe` for slow starts.
- **`Secret` is base64, not encrypted.** Enable **encryption-at-rest** for etcd and/or use
  an external secrets manager; restrict RBAC `get secrets`.
- **Default-deny NetworkPolicy per namespace**, then allow. Without a policy, every pod can
  reach every pod — a flat, lateral-movement-friendly network.
- **Set PodDisruptionBudgets** or a node drain during upgrade can take all your replicas at
  once. Pair with anti-affinity/topology spread across zones.
- **Don't run as root / mount the SA token you don't use.** `runAsNonRoot`,
  `readOnlyRootFilesystem`, drop all caps, `automountServiceAccountToken: false` when the
  pod doesn't call the API.
- **Pin images by digest**, not `:latest` — `:latest` breaks reproducibility and rollback.
- **CrashLoopBackOff is a symptom, not a cause** — the container is exiting; read
  `kubectl logs --previous` and events, don't just bump the restart backoff.

## Reference index

| Read this | When |
|---|---|
| `references/workloads-and-scheduling.md` | Choosing a workload kind; sizing, placement, disruption |
| `references/services-networking-ingress.md` | Exposing/serving traffic, DNS, NetworkPolicy |
| `references/storage-and-config.md` | Persistent volumes, StatefulSet storage, config/secrets |
| `references/rbac-and-pod-security.md` | Permissions, hardening pods, admission policy |
| `references/autoscaling-and-rollouts.md` | Scaling, safe deploys, probes, termination |
| `references/helm-kustomize-operators.md` | Packaging, GitOps, extending the API with CRDs |
| `references/debugging-and-troubleshooting.md` | A pod/Service is broken and you need the cause fast |
