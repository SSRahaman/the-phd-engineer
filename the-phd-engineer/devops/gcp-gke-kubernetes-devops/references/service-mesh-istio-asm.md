# Service mesh: Cloud Service Mesh (Anthos Service Mesh) / Istio

## Naming: read "ASM" and "CSM" as the same thing

Google has rebranded **Anthos Service Mesh (ASM)** and **Traffic Director**
into a single product called **Cloud Service Mesh (CSM)**, combining Traffic
Director's control plane with ASM's Istio-based mesh. Existing ASM APIs and
SKUs keep working during the transition, documentation is moving to
`cloud.google.com/service-mesh`, and the underlying mesh is still Istio. If
you see "ASM," "Anthos Service Mesh," or "Cloud Service Mesh" in docs,
Terraform, or a teammate's Slack message from any point in the last few
years, they're describing the same control plane under different marketing
at different points in time. This reference uses **CSM** going forward and
notes ASM-era naming (revision labels, some CLI flags) where it's still
literally what you type.

## Why add a mesh on top of Workload Identity

Workload Identity Federation for GKE (`references/workload-identity.md`)
answers "can this pod call this Google Cloud API." It says nothing about
pod-to-pod traffic *inside* the cluster. A mesh adds:

- **mTLS between pods** — cryptographic peer identity for east-west traffic,
  not just "the packet arrived from an in-cluster IP."
- **L7-aware traffic management** — weighted canary splits, retries,
  timeouts, circuit breaking, fault injection — configured independently of
  application code.
- **Uniform telemetry** — every hop gets the same latency/error/traffic
  metrics without instrumenting each service by hand.
- **Correct gRPC load balancing** — see below.

## Provisioning the managed control plane

Managed CSM is provisioned through the **Fleet API**, not `istioctl` — no
client-side control-plane installation to manage or upgrade yourself.

```bash
# One-time per fleet project
gcloud container fleet mesh enable --project=FLEET_PROJECT_ID

# Register the cluster into the fleet if it isn't already
gcloud container fleet memberships register my-cluster \
  --gke-cluster=us-central1/my-cluster \
  --enable-workload-identity \
  --project=FLEET_PROJECT_ID

# Turn on the managed control plane for that membership
gcloud container fleet mesh update \
  --management=automatic \
  --memberships=my-cluster \
  --location=us-central1 \
  --project=FLEET_PROJECT_ID

# Check status
gcloud container fleet mesh describe --project=FLEET_PROJECT_ID
```

`--management=automatic` is the whole point: Google owns the control
plane's version, upgrades, and scaling. You still choose which release
channel of the *mesh* control plane a namespace uses, via revision labels.

## Sidecar injection: revision labels, not `istio-injection`

Managed CSM ships three control-plane revision channels, mirroring GKE's own
Rapid/Regular/Stable structure at the mesh layer:

| Revision label value | Mesh channel |
|---|---|
| `asm-managed-rapid` | Rapid |
| `asm-managed` | Regular |
| `asm-managed-stable` | Stable |

```bash
kubectl label namespace online-boutique istio.io/rev=asm-managed --overwrite

# Existing pods don't get a sidecar retroactively — restart them
kubectl rollout restart deployment -n online-boutique
```

**Do not mix this with the legacy `istio-injection=enabled` label.** A
revisioned control plane ignores `istio-injection` entirely — a namespace
carrying both labels looks configured to a casual `kubectl get ns --show-labels`
glance but only the revision label is actually doing anything. If you're
migrating a namespace from unmanaged/legacy Istio to managed CSM, remove
`istio-injection` explicitly rather than layering the new label on top.

## Strict mTLS

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: default
  namespace: istio-system   # mesh-wide default
spec:
  mtls:
    mode: STRICT
```

Namespace- or workload-level overrides take precedence over the mesh-wide
default:

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: default
  namespace: online-boutique
spec:
  mtls:
    mode: STRICT
```

Roll out `STRICT` in two steps on a live mesh, not one: start at
`PERMISSIVE` (accepts both mTLS and plaintext) while you confirm every
caller — including anything outside the mesh, like a health check or an
external monitoring probe hitting a pod directly — is actually presenting a
mesh certificate, then flip to `STRICT`. Jumping straight to `STRICT` on an
established cluster typically breaks whatever wasn't yet mesh-aware.

### Which CA signs the workload certificates

Managed CSM defaults to **Mesh CA** (`mesh_ca`) — a Google-operated
certificate authority whose cost is bundled into Cloud Service Mesh pricing,
with no separately-published SLA of its own. Two situations call for
swapping it out for **Certificate Authority Service (CAS)** instead: you
need multiple clusters/meshes to trust a **consistent** custom root (rather
than each getting Mesh CA's own root), or you need signing keys backed by a
managed HSM / an explicit CA uptime SLA. CAS is billed separately from CSM.
The older self-managed **Istio CA** (`citadel`) is what unmanaged/self-installed
Istio uses — largely legacy in a GKE context now that the managed control
plane defaults to Mesh CA. Configure CAS for managed CSM through the
`docs.cloud.google.com/service-mesh/docs/security/certificate-authority-service`
flow rather than hand-rolling `istiod` CA flags, which apply to self-managed
installs, not the managed control plane.

## Traffic management: canary with VirtualService + DestinationRule

`DestinationRule` defines the subsets (usually by pod label, e.g. `version`);
`VirtualService` routes weighted traffic across them.

```yaml
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata:
  name: frontend
  namespace: online-boutique
spec:
  host: frontend
  subsets:
  - name: v1
    labels:
      version: v1
  - name: v2
    labels:
      version: v2
---
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata:
  name: frontend
  namespace: online-boutique
spec:
  hosts:
  - frontend
  http:
  - route:
    - destination:
        host: frontend
        subset: v1
      weight: 90
    - destination:
        host: frontend
        subset: v2
      weight: 10
```

Resilience primitives live on the same two objects — retries/timeouts on
`VirtualService`, connection pool limits and outlier detection (passive
circuit breaking) on `DestinationRule`:

```yaml
spec:
  http:
  - route: [...]
    timeout: 3s
    retries:
      attempts: 2
      perTryTimeout: 1s
      retryOn: 5xx,reset,connect-failure
```

```yaml
# DestinationRule trafficPolicy
  trafficPolicy:
    connectionPool:
      http:
        http1MaxPendingRequests: 100
        maxRequestsPerConnection: 10
    outlierDetection:
      consecutive5xxErrors: 5
      interval: 30s
      baseEjectionTime: 30s
```

### Don't confuse Istio's `Gateway` with the Kubernetes Gateway API's `Gateway`

Istio's own `networking.istio.io` `Gateway` resource (mesh ingress/egress
gateway) predates and is a **different object** from the Kubernetes-native
`gateway.networking.k8s.io` `Gateway` covered in
`references/networking-gateway-ingress.md` — same word, same general idea
(a load-balanced entry point), different API group, different controller.
Google's recommended pattern for a meshed cluster is **"edge to mesh"**: use
the GKE-managed Kubernetes Gateway API resource for north-south (internet
→ cluster) ingress, and let the mesh's sidecars handle east-west (pod → pod)
traffic management and mTLS — rather than standing up a separate
self-managed Istio ingress gateway deployment for north-south traffic on top
of what GKE's Gateway controller already does well.

## Why gRPC needs this at all

A plain Kubernetes `Service` (ClusterIP) load-balances at L4 — per
*connection*, via kube-proxy/iptables or IPVS. gRPC multiplexes many RPCs
over one long-lived HTTP/2 connection, so L4 load balancing picks one backend
pod per connection and then sends *every* call on that connection to the
same pod until it closes — with long-lived clients, that's effectively no
load balancing at all, just one overloaded pod and N idle ones. A mesh
sidecar proxies at L7, load-balancing per-*request* across backend pods
instead of per-connection, which is what actually distributes gRPC traffic
evenly. (The alternative without a mesh is client-side gRPC load balancing
via a headless Service + `grpclb`/xDS-aware client — more code, less
uniform than getting it from the mesh for free.)

## Telemetry

Managed CSM integrates with Cloud Monitoring, Cloud Trace, and Cloud Logging
out of the box — a "Service Mesh" dashboard appears automatically in the
Google Cloud console for meshed clusters, showing per-service golden-signal
metrics (request rate, error rate, latency) without any manual Prometheus/
Grafana/Kiali stack to run yourself. Sidecars also still expose raw
Prometheus-format metrics on their admin port if you want to scrape them
into your own pipeline (e.g. Google Cloud Managed Service for Prometheus, to
feed the `AutoscalingMetric`/HPA path in `references/autoscaling.md`).

## Cost and overhead to plan for

Every meshed pod gets an Envoy sidecar container — budget real CPU/memory
per pod for it (sidecar resource requests count toward Autopilot's per-pod
billing same as the app container), and account for the extra network hop's
latency (typically low single-digit milliseconds, but non-zero) in latency
budgets for mesh-wide services.

## Reference

- [Cloud Service Mesh overview](https://docs.cloud.google.com/service-mesh/docs/overview)
- [Provision a managed Cloud Service Mesh control plane on GKE](https://docs.cloud.google.com/service-mesh/docs/onboarding/provision-control-plane)
- [Cloud Service Mesh control plane revisions](https://cloud.google.com/service-mesh/docs/revisions-overview)
- [From edge to mesh: deploy service mesh applications through GKE Gateway](https://cloud.google.com/architecture/exposing-service-mesh-apps-through-gke-ingress/deployment)
