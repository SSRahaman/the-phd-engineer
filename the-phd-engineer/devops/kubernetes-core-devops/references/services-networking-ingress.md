# Services, networking, Ingress & Gateway

How traffic reaches pods, how pods find each other, and how to lock the network down.

## Contents
- Service types
- EndpointSlices & how a Service actually routes
- DNS (CoreDNS)
- Ingress vs the Gateway API
- NetworkPolicy (default-deny)
- CNI notes

## Service types

A **Service** is a stable virtual IP + DNS name in front of a set of pods (selected by
label), so clients don't chase ephemeral pod IPs.

| Type | Reaches | Use |
|---|---|---|
| **ClusterIP** (default) | In-cluster only | Service-to-service |
| **NodePort** | `<nodeIP>:<30000-32767>` | Rarely direct; usually behind an external LB |
| **LoadBalancer** | Cloud L4 LB → nodes → pods | External exposure on cloud |
| **ExternalName** | CNAME to an external DNS name | Alias an external service |
| **Headless** (`clusterIP: None`) | Returns pod IPs directly (no VIP) | StatefulSets, client-side LB, gRPC |

```yaml
apiVersion: v1
kind: Service
metadata: { name: web }
spec:
  selector: { app: web }
  ports: [{ port: 80, targetPort: 8080 }]
  # type: ClusterIP (default)
```

**gRPC/HTTP2 gotcha:** a ClusterIP Service load-balances L4 connections, but gRPC
multiplexes many requests over one long-lived connection → all requests pin to one pod.
Fix with a **headless Service + client-side LB**, or a service mesh / L7 proxy.

## EndpointSlices & how routing works

The Service selector produces **EndpointSlices** (the scalable replacement for the old
single `Endpoints` object) listing ready pod IPs. `kube-proxy` (iptables/IPVS) or a CNI's
dataplane (eBPF, e.g. Cilium) programs the node to DNAT the Service VIP to a backend. Only
**Ready** pods (passing readiness) receive traffic — that's why readiness probes gate
rollouts.

Debug: `kubectl get endpointslices -l kubernetes.io/service-name=web`. Empty endpoints =
no ready pods matching the selector → the #1 cause of "Service returns connection refused".

## DNS (CoreDNS)

- A Service is reachable at `web.<namespace>.svc.cluster.local` (and short `web` within the
  same namespace).
- Headless Service pods: `pod-0.web.<ns>.svc.cluster.local`.
- Debug DNS from a pod: `kubectl run -it --rm dbg --image=nicolaka/netshoot -- dig web.default.svc.cluster.local`.

## Ingress vs the Gateway API

**Ingress** — the classic L7 HTTP router (host/path → Service), implemented by a
controller (ingress-nginx, Traefik, cloud). Stable but feature-frozen; advanced routing is
vendor annotations.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, annotations: { nginx.ingress.kubernetes.io/rewrite-target: / } }
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http: { paths: [{ path: /, pathType: Prefix, backend: { service: { name: web, port: { number: 80 } } } }] }
  tls: [{ hosts: [app.example.com], secretName: web-tls }]
```

**Gateway API** (`gateway.networking.k8s.io`, GA v1) — the successor. Role-oriented:
- `GatewayClass` (infra, cluster-admin) → `Gateway` (a listener, platform team) →
  `HTTPRoute`/`GRPCRoute`/`TCPRoute` (app team). Cleaner multi-team model, portable
  cross-controller, native header/weight-based routing (canary) without annotations.

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: web }
spec:
  parentRefs: [{ name: prod-gateway }]
  hostnames: ["app.example.com"]
  rules:
    - matches: [{ path: { type: PathPrefix, value: / } }]
      backendRefs:
        - { name: web-v1, port: 80, weight: 90 }
        - { name: web-v2, port: 80, weight: 10 }   # 10% canary, no annotations
```

Prefer Gateway API for new clusters where your controller supports it; keep Ingress for
existing simple setups.

## NetworkPolicy — default-deny then allow

By default **all pods can talk to all pods**. A NetworkPolicy selects pods and restricts
their ingress/egress. Policies are additive and namespaced; they require a CNI that
enforces them (Calico, Cilium — not all do).

Default-deny all ingress in a namespace, then open specific paths:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-deny-ingress, namespace: prod }
spec:
  podSelector: {}          # all pods
  policyTypes: [Ingress]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: allow-web-from-ingress, namespace: prod }
spec:
  podSelector: { matchLabels: { app: web } }
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: ingress-nginx } }
      ports: [{ protocol: TCP, port: 8080 }]
```

Also add a **default-deny-egress** and explicitly allow DNS (UDP/TCP 53 to kube-system) —
forgetting DNS egress is the classic "everything broke after I added egress policy" bug.

## CNI notes
- The CNI plugin implements pod networking + (often) NetworkPolicy. Common: **Calico**
  (policy, BGP/overlay), **Cilium** (eBPF dataplane, L7 policy, replaces kube-proxy),
  Flannel (simple, no policy).
- `hostNetwork: true` pods share the node's network namespace — use sparingly (agents),
  it bypasses Services and NetworkPolicy.

## Pitfalls
- Service has no endpoints → selector/label mismatch or no ready pods.
- NetworkPolicy without a DNS-egress allow rule silently breaks name resolution.
- gRPC/long-lived connections don't balance over ClusterIP — use headless + client LB or a mesh.
