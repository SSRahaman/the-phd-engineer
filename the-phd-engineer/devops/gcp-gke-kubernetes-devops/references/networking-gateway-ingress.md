# Networking: VPC-native, Gateway API, Ingress, and NEGs

## VPC-native clusters — the foundation everything else assumes

A VPC-native cluster uses **alias IP ranges**: nodes get an IP from the
subnet's primary range, Pods get IPs from a secondary range, Services get
ClusterIPs from a second secondary range. This is the default and
Google-recommended mode (`--enable-ip-alias`), and it's a hard prerequisite
for container-native load balancing (NEGs, below). Route-based clusters
(the pre-alias-IP legacy) are being phased out for new clusters — treat
VPC-native as non-optional.

```bash
gcloud container clusters create prod-standard \
  --region=us-central1 \
  --network=my-vpc \
  --subnetwork=my-subnet \
  --enable-ip-alias \
  --cluster-secondary-range-name=pods \
  --services-secondary-range-name=services
```

**Size the Pod secondary range generously up front — it cannot be resized
after the subnet is created without adding a new range.** Default max pods
per node is 110, which reserves a `/24` (256 addresses) per node by default.
A 100-node cluster at defaults needs at least 25,600 Pod IPs; a `/18`
(16,384) is already too small at that scale. Use a `/16` for anything you
expect to grow, not a `/20` sized to today's node count.

## Container-native load balancing (NEGs)

A **Network Endpoint Group (NEG)** lets a load balancer target Pod IPs
directly instead of routing through a node's `NodePort` and letting
`kube-proxy`/iptables hairpin the packet to the right node. This removes an
extra network hop, gives the load balancer accurate real-time endpoint
health (not just node health), and is what makes GKE Ingress and Gateway API
load balancers actually container-aware rather than node-aware. It requires
a VPC-native cluster. GKE-managed Ingress and Gateway resources provision
NEGs automatically; you only think about NEGs directly when exposing a
`Service` of type `ClusterIP` to a *standalone* load balancer you're wiring
up outside Ingress/Gateway, via the `cloud.google.com/neg` annotation.

## Choosing the traffic-entry layer: Ingress vs Gateway API

Both are real, supported, and shipping on new clusters. The practical
distinction:

- **GKE Ingress** (`networking.k8s.io/v1` `Ingress` + GKE's controller) is
  older, single-resource, and extends behavior through annotations plus two
  GKE-specific CRDs: `FrontendConfig` (SSL policy, HTTP-to-HTTPS redirect)
  and `BackendConfig` (health checks, timeouts, Cloud CDN, Cloud Armor,
  session affinity, IAP).
- **Gateway API** (`gateway.networking.k8s.io`) is the current, actively
  developed standard, designed by the Kubernetes community specifically to
  fix Ingress's annotation sprawl. It splits configuration by role: a
  `Gateway` (infra team: which load balancer, which addresses/ports/certs)
  and one or more `HTTPRoute`s (app team: path/header matching, weighted
  traffic splitting, request/response header manipulation) attach to it.
  New GKE load-balancing capability lands on Gateway API first.

Pick Gateway API for anything new; keep Ingress where it's already running
and working rather than rewriting for its own sake. Don't run both
controllers fighting over the same Service.

### GatewayClasses

| GatewayClass | Load balancer | Scope |
|---|---|---|
| `gke-l7-global-external-managed` | Global external Application LB | Internet-facing, global anycast |
| `gke-l7-regional-external-managed` | Regional external Application LB | Internet-facing, single region |
| `gke-l7-rilb` | Regional internal Application LB | VPC-internal only, single region |
| `gke-l7-gxlb` | Classic Application LB | Legacy — prefer the `*-managed` classes above for new Gateways |

Each has a `-mc` multi-cluster sibling (`gke-l7-global-external-managed-mc`,
`gke-l7-regional-external-managed-mc`, `gke-l7-cross-regional-internal-managed-mc`,
`gke-l7-rilb-mc`, `gke-l7-gxlb-mc`) for fleet-wide Gateways, below.

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: external-http
  namespace: gateway-infra
spec:
  gatewayClassName: gke-l7-global-external-managed
  listeners:
  - name: https
    protocol: HTTPS
    port: 443
    tls:
      mode: Terminate
      certificateRefs:
      - kind: Secret
        name: my-tls-cert
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: checkout-route
  namespace: online-boutique
spec:
  parentRefs:
  - name: external-http
    namespace: gateway-infra
  hostnames:
  - "shop.example.com"
  rules:
  - matches:
    - path:
        type: PathPrefix
        value: /checkout
    backendRefs:
    - name: checkoutservice
      port: 5050
```

Weighted canary split across two backend Services in one `HTTPRoute`:

```yaml
  rules:
  - backendRefs:
    - name: frontend-v1
      port: 80
      weight: 90
    - name: frontend-v2
      port: 80
      weight: 10
```

**CertificateMaps are global-only** — a `CertificateMap` reference works with
`gke-l7-global-external-managed` but fails against a regional class like
`gke-l7-rilb` or `gke-l7-regional-external-managed`; use a regional
Compute SSL certificate resource for those instead.

### Multi-cluster Gateway

Multi-cluster Gateway routes traffic across clusters in a **fleet**, driven
by a designated **config cluster** whose `Gateway`/`HTTPRoute` objects the
Google-managed multi-cluster Gateway controller reads and programs into the
underlying load balancer.

```bash
# Enable the fleet ingress feature (once per fleet)
gcloud container fleet ingress enable \
  --config-membership=projects/PROJECT_ID/locations/us-central1/memberships/gke-config-cluster

# Register each cluster into the fleet first if not already
gcloud container fleet memberships register gke-config-cluster \
  --gke-cluster=us-central1/gke-config-cluster \
  --enable-workload-identity
```

Even for zonal member clusters, multi-cluster Gateway operates at a
**region** level — use `--location=REGION`, not a zone, in the membership
and Gateway-related commands.

## GKE Ingress specifics

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: online-boutique-ingress
  annotations:
    kubernetes.io/ingress.class: "gce"
    networking.gke.io/v1beta1.FrontendConfig: "redirect-to-https"
spec:
  defaultBackend:
    service:
      name: frontend
      port:
        number: 80
---
apiVersion: networking.gke.io/v1beta1
kind: FrontendConfig
metadata:
  name: redirect-to-https
spec:
  redirectToHttps:
    enabled: true
---
apiVersion: cloud.google.com/v1
kind: BackendConfig
metadata:
  name: frontend-backend-config
spec:
  healthCheck:
    checkIntervalSec: 15
    timeoutSec: 5
    healthyThreshold: 1
    unhealthyThreshold: 2
    type: HTTP
    requestPath: /_healthz
  timeoutSec: 30
```

Attach a `BackendConfig` to a `Service` via the
`cloud.google.com/backend-config` annotation on the `Service`, keyed by port
name.

## DNS

GKE doesn't manage public DNS for you. The common pattern: Cloud DNS as the
managed zone, and either manual record creation pointed at the load
balancer's static IP (reserve one with `gcloud compute addresses create` and
reference it from the `Gateway`/`Ingress` so it's stable across recreation),
or **external-dns** running in-cluster with a Cloud DNS provider config,
watching `Gateway`/`Ingress`/`Service` objects and reconciling records
automatically. Reserve the IP as a named global or regional static address
first — an ephemeral IP that changes on Gateway recreation will silently
break DNS that points at it.

## Gotchas

- **A route with no matching Gateway listener 404s silently** — check
  `kubectl describe httproute` and `kubectl describe gateway` for
  `Accepted`/`ResolvedRefs` conditions before assuming the backend is
  broken.
- **Regional Gateways need regional backends in the same region** — a
  `gke-l7-rilb` Gateway can't route to a Service whose pods only exist in a
  different region's node pool in a multi-region cluster setup without
  additional multi-cluster wiring.
- **Subnet secondary ranges are immutable once attached to a cluster.**
  Running out of Pod IPs mid-life means adding a *new* secondary range and
  migrating, not resizing the existing one.
- **Internal-only services still need a firewall rule** allowing the load
  balancer's proxy-only subnet (a dedicated `/23` you must create once per
  region for regional internal/external managed LBs) to reach node/pod
  ranges — this is a one-time per-VPC setup step that's easy to miss on a
  first Gateway deployment.

## Reference

- [About Gateway API](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/gateway-api)
- [GatewayClass capabilities](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/gatewayclass-capabilities)
- [VPC-native clusters](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/alias-ips)
- [Enable multi-cluster Gateways](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/enabling-multi-cluster-gateways)
