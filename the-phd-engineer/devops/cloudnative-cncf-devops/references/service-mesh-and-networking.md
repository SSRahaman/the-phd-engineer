# Service mesh & networking

Choosing (or deliberately not choosing) a service mesh, and the Gateway API layer that
increasingly sits underneath all three mesh options.

## Contents
- Do you need a mesh at all?
- Istio: sidecar and ambient
- Linkerd: simplicity, and a licensing nuance to know
- Cilium: eBPF CNI and sidecar-free mesh
- Choosing among the three
- Gateway API and its implementations
- NetworkPolicy baseline
- Pitfalls

## Do you need a mesh at all?

The main SKILL's top-level pitfall is right to lead with this: a mesh's operational
cost (control plane, proxy upgrades, added latency hops, debugging a new layer) is
real and ongoing. Reach for one only when you have a concrete need that a good CNI +
Gateway API + app-level libraries can't cover:
- **mTLS everywhere, enforced, without touching app code** — every service, every hop,
  cryptographically identified (SPIFFE-style), not just "TLS at the edge."
- **L7 traffic policy that changes without a redeploy** — traffic splitting, retries,
  timeouts, circuit-breaking, fault injection, applied uniformly across many services'
  polyglot codebases.
- **Uniform per-service observability (golden signals) without instrumenting every
  service individually** — the mesh's proxy sees every request regardless of
  language.
- **Zero-trust network posture** — identity-based authorization instead of IP-based.

If your actual need is just "services should default-deny and only reach what they're
allowed to," that's **NetworkPolicy** (below), not a mesh. If it's "route external
traffic to the right service with retries/canary," that's **Gateway API** (below), not
a mesh. Add a mesh when you specifically need in-cluster, service-to-service
policy/identity/observability — not as a default.

## Istio: sidecar and ambient

**Istio** (Graduated, 2023) is the feature-richest mesh, run by an `istiod` control
plane. It now ships two data-plane modes:
- **Sidecar mode** — the original model: an Envoy proxy container injected into every
  pod. Full feature set, highest per-pod resource cost.
- **Ambient mode** — sidecar-less, reached **General Availability in Istio 1.24**
  (November 2024): a shared per-node **ztunnel** handles L4 (mTLS, basic policy) for
  every pod on the node with no injected sidecar, and an optional per-namespace
  **waypoint** proxy adds L7 features (retries, traffic splitting, authorization) only
  where you actually need them. This is the practical answer to "Istio is too heavy" —
  you get mTLS cluster-wide near-free, and pay the L7 proxy cost only in the
  namespaces that need it, with incremental adoption (turn ambient on per-namespace,
  not cluster-wide-or-nothing).

As of the KubeCon EU 2026 announcements, Istio is actively extending ambient further:
**ambient multicluster** and **Gateway API Inference Extension** support (GenAI/model
inference-aware routing) were both **beta**, with **agentgateway** support
**experimental** — treat all three as pre-GA and verify current status at
`istio.io/latest/blog` before depending on them in production.

## Linkerd: simplicity, and a licensing nuance to know

**Linkerd** (Graduated) is the simplicity-first mesh: a Rust-based micro-proxy
(smaller resource footprint than Envoy) and a deliberately smaller feature set than
Istio, positioned as "the mesh you don't need a dedicated team to run."

**Know this before you plan around "free and stable":** Linkerd's source is fully
Apache-2.0 and stays that way — every feature lands in the open GitHub repo. But **as
of February 2024, the open-source project itself stopped publishing "stable" release
artifacts.** What's free and unrestricted is the weekly **edge** release channel (no
reliability/support guarantee by design). Production-grade **stable** builds now come
from Buoyant's commercial distribution, **Buoyant Enterprise for Linkerd (BEL)**, which
offers its own stable and preview channels. This doesn't make Linkerd "not open
source" — the code is open — but it does mean the "grab the stable release for free"
assumption that held for years no longer does; budget for either tracking edge
releases yourself (and owning that risk) or a BEL relationship if you need
vendor-backed stable builds. Recent releases: Linkerd 2.20 (June 2026), 2.19 (October
2025).

## Cilium: eBPF CNI and sidecar-free mesh

**Cilium** (Graduated, 2023) is built on **eBPF**: it started as a CNI (pod networking
+ NetworkPolicy enforcement) and has expanded into kube-proxy replacement and an
optional sidecar-free service mesh.
- **kube-proxy replacement** — Cilium's eBPF datapath implements the Service
  abstraction directly in-kernel with O(1) hash-map lookups, instead of iptables' rule
  chains (which scale roughly linearly with Service/endpoint count). This is a
  meaningful latency/CPU win at scale independent of whether you use Cilium's mesh
  features at all.
- **CiliumNetworkPolicy** — a superset of Kubernetes NetworkPolicy: L3/L4 like the
  native API, plus L7-aware rules (HTTP method/path, gRPC), plus **DNS/FQDN-aware
  policy** (allow egress to `*.googleapis.com` by name, not just by IP/CIDR) —
  something plain NetworkPolicy cannot express at all.
- **Cilium as a mesh** — identity-based mTLS and L7 policy without injecting Envoy
  sidecars into every pod (per-node enforcement via eBPF, with Envoy used per-node
  only where L7 features are actually needed) — architecturally closer to Istio
  ambient than to Istio sidecar mode.
- **Hubble** is Cilium's built-in observability layer (service map, flow logs) that
  comes largely free with the eBPF datapath, without extra sidecars or agents.

Per CNCF's 2025 annual adoption survey (a self-reported survey, not a maturity claim —
cite as directional, not exact), Cilium has become the most-used CNI in production,
ahead of Calico and Flannel — worth knowing since "which CNI" and "do we also get mesh
features for free" are now often the same decision.

## Choosing among the three

| Need | Pick |
|---|---|
| Richest feature set, willing to run a dedicated platform team, want ambient's incremental sidecar-less adoption | **Istio** (ambient mode) |
| Simplest operational model, smaller team, and either comfortable tracking edge releases or buying BEL for stable | **Linkerd** |
| Already choosing/replacing your CNI, want mesh-grade mTLS/L7-DNS-policy without a second proxy layer, care about kube-proxy-replacement performance | **Cilium** |
| Just need default-deny + basic L3/L4 policy, no L7/mTLS requirement | **Skip a mesh** — Cilium (or any CNI) + NetworkPolicy is enough |

All three are Graduated — this is a "which fits your operational model" choice, not a
maturity-risk one.

## Gateway API and its implementations

**Gateway API** is the Kubernetes-project (SIG-Network) successor to Ingress for
north-south (and increasingly east-west) traffic, designed to be portable across
implementations the way Ingress never quite was. Core resources (`Gateway`,
`GatewayClass`, `HTTPRoute`) reached **GA (v1)** in **October 2023**; the project has
kept moving more of the spec from Experimental to Standard since — a **v1.5** release
(early 2026) was described by the maintainers as the biggest release yet, moving
several Experimental features to Standard, and a subsequent **v1.6** graduated
**UDPRoute** and **TCPRoute** to Standard/GA alongside promoting the CORS filter. The
project ships the Standard channel roughly every four months and tags the Experimental
channel monthly. Verify the exact current release at
`github.com/kubernetes-sigs/gateway-api/releases` — this reference intentionally
doesn't pin an exact patch version, since it moves faster than a quarterly skill
refresh.

This matters more than it used to, because **`ingress-nginx` is being retired.**
Kubernetes SIG-Network and the Security Response Committee announced in **November
2025** that `ingress-nginx` maintenance would be **best-effort only through March
2026**, after which there are no further releases, bugfixes, or security patches — the
stated reason is a years-long maintainer-capacity shortfall, not a technical
deprecation. SIG-Network's explicit recommendation is to migrate to Gateway API or
another actively-maintained Ingress controller; reporting at the time put roughly half
of cloud-native environments still on `ingress-nginx`. The underlying Kubernetes
`Ingress` API itself is not removed and remains GA, but it's feature-frozen with all
active development on Gateway API. **If you're starting a new project in 2026, default
to a Gateway API implementation, not `ingress-nginx`; if you're already on
`ingress-nginx`, this is a real migration to plan, not a someday item.**

Implementations you'll actually run one of: **Envoy Gateway** (a CNCF-hosted,
vendor-neutral Gateway API implementation built on Envoy, governed under the Graduated
Envoy project umbrella), **Istio** (Gateway API as its recommended ingress path,
alongside/replacing the older `Gateway`/`VirtualService` CRDs), **Cilium** (Gateway API
support built on its eBPF datapath), and various vendor gateways (Kong and others).
Production migrations from `ingress-nginx` to Envoy Gateway specifically are an
increasingly common, documented pattern (including on CNCF's own infrastructure).

A newer, actively-evolving extension worth flagging rather than depending on yet: the
**Gateway API Inference Extension** — model/inference-aware routing for LLM serving
(routing by model name, load-aware balancing across GPU-backed backends) — was at
**beta** as of the KubeCon EU 2026 timeframe. Prototype-worthy for AI-serving traffic,
not yet a settled default.

## NetworkPolicy baseline

Regardless of mesh/no-mesh, the Kubernetes-native **NetworkPolicy** default-deny
baseline (implemented by your CNI — Cilium, Calico, etc.) is the floor, not something
a mesh replaces. For the object-level mechanics (default-deny patterns, policy
precedence, debugging a blocked connection), see the `kubernetes-core-devops` skill —
this reference stays at the "which CNI/mesh should enforce it" altitude.

## Pitfalls
- **Adding a mesh before you have the concrete need** (see "Do you need a mesh at
  all?" above) — the main SKILL's top-level pitfall, worth repeating here because it's
  the single most common cloud-native over-engineering mistake.
- **Assuming Linkerd's "stable" channel is free by default.** Since February 2024 it
  isn't — verify whether you're tracking edge releases (self-supported) or need a
  Buoyant Enterprise relationship before you plan an SLA around it.
- **Running Istio sidecar mode cluster-wide "because that's how Istio works."**
  Ambient mode has been GA since late 2024; sidecar mode's resource tax is now opt-in
  territory, not the only option.
- **Treating CiliumNetworkPolicy YAML as portable to other CNIs.** Its L7/FQDN/DNS-
  aware features are Cilium-specific extensions, not part of the Kubernetes
  NetworkPolicy spec — a CNI switch means a policy rewrite, not just a redeploy.
- **Standardizing on `ingress-nginx` for a brand-new project in 2026.** It's in
  best-effort-only maintenance heading to full retirement (March 2026) — start new
  work on a Gateway API implementation instead.
- **Depending on the Gateway API Inference Extension or Istio's ambient multicluster/
  agentgateway features in production today.** Both are pre-GA as of this writing —
  fine to prototype, not yet a safe default.
