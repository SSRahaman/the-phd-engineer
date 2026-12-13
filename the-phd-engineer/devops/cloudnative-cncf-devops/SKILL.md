---
name: cloudnative-cncf-devops
description: >-
  Navigate and adopt the CNCF cloud-native ecosystem: read the landscape by maturity,
  pick the right graduated/incubating project per problem, and lay out a team's adoption
  and certification path. Covers the maturity ladder (Sandbox → Incubating → Graduated)
  and how to bet on a project, plus the major categories — orchestration/runtime
  (Kubernetes, containerd, etcd, Helm), GitOps/CD (Argo CD, Flux, Argo Rollouts,
  Crossplane), observability (Prometheus, OpenTelemetry, Jaeger, Fluent Bit, Grafana
  stack, Thanos/Mimir), service mesh & networking (Istio, Linkerd, Cilium/eBPF, Envoy,
  Gateway API), security/policy (OPA, Kyverno, Falco, cert-manager, SPIFFE/SPIRE, Harbor),
  serverless/eventing/scaling (Knative, KEDA, CloudEvents), and storage (Rook, Longhorn),
  the cloud-native architecture principles, and the certification track (KCNA/KCSA/CKA/
  CKAD/CKS/PCA). Use this whenever choosing between cloud-native tools, evaluating a
  project's maturity, planning a platform/observability/mesh stack, or mapping a
  team's CNCF learning path — even when the user just says "which service mesh should we
  use" or "what should our observability stack be". Part of the **DevOps skills collection** (its name ends in `-devops`) — when the user asks to "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# The CNCF cloud-native ecosystem — landscape, selection, adoption

The Cloud Native Computing Foundation hosts the projects that make up the modern
cloud-native stack. The value of this skill is **decision-making**: the landscape has
hundreds of tools, and the two questions that matter are "what's the right project for this
job?" and "is it mature enough to bet on?" The maturity ladder answers the second:
**Sandbox** (early, experimental) → **Incubating** (real production users, growing) →
**Graduated** (widely adopted, stable governance, safe default). Prefer Graduated for
anything load-bearing; use Incubating deliberately; treat Sandbox as promising-but-risky.

## Current snapshot (verified 2026-07-18 — refresh monthly; the graduated list changes)

The **Graduated** set to treat as safe defaults includes: **Kubernetes, Prometheus, Envoy,
containerd, etcd, Helm, Fluentd/Fluent Bit, Jaeger, CoreDNS, Harbor, Argo, Cilium, Istio,
Linkerd, OpenTelemetry, Falco, cert-manager, Flux, Open Policy Agent (OPA), KEDA, Vitess,
Rook, CloudEvents, gRPC, TUF, SPIFFE/SPIRE, Backstage** (verify the exact current list at
landscape.cncf.io / cncf.io/projects each refresh — projects graduate over time; e.g. Argo
and Cilium graduated in 2022-2023, Istio in 2023).

Certifications (Linux Foundation): **KCNA** (entry Kubernetes+cloud-native), **KCSA**
(security associate), **CKA** (admin), **CKAD** (app developer), **CKS** (security
specialist, requires CKA), **PCA** (Prometheus). Verify names/exam versions per refresh.

## Pick by problem (the decision map)

| Need | Graduated default | Alternatives / notes |
|---|---|---|
| Orchestration | **Kubernetes** | — |
| Container runtime | **containerd** | CRI-O |
| Package/deploy | **Helm** (templating), **Kustomize** (overlays, in kubectl) | — |
| GitOps CD | **Argo CD** or **Flux** | Argo = UI-first; Flux = controller/CRD-first |
| Progressive delivery | **Argo Rollouts** / Flagger | canary/blue-green |
| Metrics | **Prometheus** (+ Thanos/Mimir for long-term/HA) | — |
| Traces + telemetry SDK | **OpenTelemetry** (vendor-neutral) → Jaeger/Tempo | OTel is the collection standard |
| Logs | **Fluent Bit** / Fluentd → Loki/Elastic | — |
| Service mesh | **Istio** (features) or **Linkerd** (simplicity) or **Cilium** (eBPF, no sidecar) | mesh only when you need mTLS/traffic policy/deep telemetry |
| Network/dataplane | **Cilium** (eBPF CNI + policy) | Calico |
| Policy | **OPA/Gatekeeper** or **Kyverno** (K8s-native YAML) | Kyverno easier for pure-K8s |
| Runtime security | **Falco** (eBPF threat detection) | — |
| Certs | **cert-manager** | — |
| Workload identity | **SPIFFE/SPIRE** | — |
| Registry | **Harbor** | — |
| Serverless / scale-to-zero | **Knative**, **KEDA** (event-driven autoscale) | — |
| Control planes / IaC-in-K8s | **Crossplane** | manage cloud from K8s CRDs |
| Storage | **Rook** (Ceph), **Longhorn** | — |
| Developer portal | **Backstage** | internal developer platform |

## Cloud-native principles (what the stack assumes)

Containerized + immutable, dynamically orchestrated, microservices, **declarative +
GitOps**, observable by default (the three signals), resilient (health, autoscaling,
self-healing). Adopt these before adding tools — tools without the principles create a
distributed monolith with extra YAML.

## Production map — where to go

- **Landscape & maturity** — how to read/bet, categories, graduation criteria →
  `references/cncf-landscape-and-maturity.md`
- **Orchestration, GitOps, Crossplane** — K8s + Argo/Flux + control planes →
  `references/orchestration-gitops-crossplane.md`
- **Observability & OpenTelemetry** — metrics/logs/traces, OTel collector, the stacks →
  `references/observability-opentelemetry.md`
- **Service mesh & networking** — Istio vs Linkerd vs Cilium, Gateway API, when a mesh →
  `references/service-mesh-and-networking.md`
- **Certifications & adoption roadmap** — KCNA→CKS path + a pragmatic team rollout →
  `references/certifications-and-adoption-roadmap.md`

## Pitfalls
- **Adding a service mesh too early** — the operational cost (sidecars, upgrades, debugging)
  only pays off past a real mTLS/traffic-policy/observability need. Start without one.
- **Betting on Sandbox projects for load-bearing infra** — check maturity + maintainer
  diversity + release cadence first.
- **Tool sprawl** — every CNCF tool solves a real problem, but each is operational surface.
  Prefer fewer, Graduated, well-integrated choices.
- **OpenTelemetry signal maturity differs** — traces/metrics are mature; verify the logs
  signal's status before standardizing on it.

## Reference index

| Read this | When |
|---|---|
| `references/cncf-landscape-and-maturity.md` | Evaluating/choosing a project by maturity |
| `references/orchestration-gitops-crossplane.md` | Standing up deploy/GitOps/control-plane |
| `references/observability-opentelemetry.md` | Designing the metrics/logs/traces stack |
| `references/service-mesh-and-networking.md` | Choosing/justifying a mesh or CNI |
| `references/certifications-and-adoption-roadmap.md` | Team learning path + phased adoption |
