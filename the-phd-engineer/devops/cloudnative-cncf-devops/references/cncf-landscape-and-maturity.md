# CNCF landscape & maturity

How to read the CNCF landscape, what "Graduated" vs "Incubating" vs "Sandbox" actually
certifies, and how to bet on a project without re-deriving this from scratch every time.

## Contents
- The maturity ladder — what each tier actually means
- Graduation criteria — what a project must prove
- Current Graduated projects (verified snapshot)
- Current Incubating projects (verified snapshot)
- Reading landscape.cncf.io itself
- How to bet on a project beyond the label

## The maturity ladder — what each tier actually means

CNCF projects move through three formal stages, voted on by the CNCF Technical
Oversight Committee (TOC):

| Tier | What it signals | What it does NOT signal |
|---|---|---|
| **Sandbox** | Early-stage, accepted for visibility and community-building. Minimal bar: a clear scope, a CNCF-compatible license (typically Apache 2.0), no trademark conflicts, and TOC sponsor sign-off. | Production-readiness. Sandbox is a "worth watching," not a "safe to depend on." Many Sandbox projects stall or get archived. |
| **Incubating** | Real production adopters (documented, not just "used internally somewhere"), a healthy multi-org contributor base, a documented security audit, and a demonstrated release process. | Full governance maturity or the broadest possible adoption — Incubating projects can still make breaking changes and are still growing their maintainer bench. |
| **Graduated** | The highest bar: committer diversity across at least two organizations, a public list of production adopters, a completed third-party security audit, explicit adherence to the CNCF Code of Conduct, and a TOC supermajority vote. This is CNCF's "safe default" tier. | Zero risk — Graduated projects still ship breaking changes and deprecate features (see Linkerd's release-model change in `references/service-mesh-and-networking.md`); "Graduated" certifies governance and adoption maturity, not that every version is boring. |

Practically: **default to Graduated** for anything load-bearing (control plane, data
plane, security boundary). Use **Incubating** deliberately, when the problem it solves
has no mature Graduated alternative — go in with eyes open about API churn. Treat
**Sandbox** as "read the code before you trust it in anything but a lab."

## Graduation criteria — what a project must prove

Beyond the table above, the CNCF TOC's actual graduation checklist (see
`contribute.cncf.io/projects/lifecycle`) requires a project to demonstrate, roughly:
- Committers from at least two organizations, with a documented, public governance
  process — not one company's internal roadmap wearing an open-source license.
- Adoption by multiple production users, listed publicly (an `ADOPTERS.md` or
  equivalent). Self-reported "we use it internally somewhere" isn't sufficient without
  named adopters.
- A completed and published third-party security audit.
- Explicit, published processes for security disclosure, releases, and support.
- An OpenSSF Best Practices badge (or equivalent) and CNCF Code of Conduct adoption.
- A TOC supermajority vote after a public review period.

This is why **the count of Graduated projects grows in bursts**, not steadily — a
project can sit "Incubating, applying to graduate" for months while the TOC review
runs. gRPC is in exactly that state as of this writing: Incubating, with a General
Technical Review underway (updated March 2026) as part of its graduation application —
**not yet Graduated**. Verify current status at `cncf.io/projects/grpc` before assuming
it has graduated; plenty of secondary sources still list it as Graduated out of habit.

## Current Graduated projects (verified snapshot)

Verified directly against `cncf.io/projects` — **this list changes every few weeks;
re-check before treating it as ground truth for a real decision review.**

| Category | Graduated projects |
|---|---|
| Orchestration & Scheduling | Kubernetes, Crossplane, KEDA, Knative |
| Container Runtime | containerd, CRI-O |
| Coordination & Service Discovery | etcd, CoreDNS |
| Application Definition & Image Build | Helm, Dapr |
| Container Registry | Harbor, Dragonfly |
| Service Proxy | Envoy |
| Service Mesh | Istio, Linkerd |
| Cloud Native Network | Cilium |
| Observability | Prometheus, OpenTelemetry, Jaeger, Fluentd |
| CI/CD (GitOps) | Argo, Flux |
| Security & Compliance | cert-manager, Falco, Open Policy Agent (OPA), Kyverno, in-toto, The Update Framework (TUF) |
| Key Management | SPIFFE, SPIRE |
| Cloud Native Storage | Rook, CubeFS |
| Database | Vitess, TiKV |
| Streaming & Messaging | CloudEvents |
| Automation & Configuration | KubeEdge |

That's **36 Graduated projects** as of this snapshot. Notable recent graduations worth
knowing the shape of: **Crossplane** (October 28, 2025 — see
`references/orchestration-gitops-crossplane.md`), **OpenTelemetry** and **Kyverno**
(both May 2026 — see `references/observability-opentelemetry.md`), and **Dragonfly**
(January 2026, image/file distribution for large-scale Kubernetes clusters). Both
Kyverno and OPA are now Graduated — worth knowing if you're picking a Kubernetes
policy engine, since neither is the "riskier" choice anymore on maturity grounds alone.

**Flag — reconcile before relying on it:** two projects sometimes assumed Graduated
from memory or older docs are currently **Incubating** per this snapshot: **gRPC**
(graduation application under TOC technical review as of mid-2026, not yet approved)
and **Backstage** (Incubating since March 2022, not yet graduated despite ~100 public
adopters including Netflix and American Airlines). If you're citing either as a "safe
Graduated default," reconfirm at `cncf.io/projects` first — this is exactly the kind of
drift the maturity ladder exists to catch, and different secondary sources disagree.

## Current Incubating projects (verified snapshot)

**38 projects** sit at Incubating as of this snapshot (verified against
`cncf.io/projects`):

| Category | Incubating projects |
|---|---|
| Application Definition & Image Build | Artifact Hub, Backstage, Buildpacks, KubeVela, KubeVirt, Microcks, Operator Framework |
| Scheduling & Orchestration | Fluid, Karmada, Kubeflow, Volcano, wasmCloud, HAMi |
| Observability | Cortex, Thanos |
| Security & Compliance | Confidential Containers, Keycloak, Kubescape, Notary Project, OpenFGA |
| Chaos Engineering | Chaos Mesh, Litmus |
| Automation & Configuration | Cloud Custodian, metal3-io, OpenYurt |
| Cloud Native Network | Container Network Interface (CNI) |
| Service Proxy | Contour |
| API Gateway | Emissary-Ingress |
| Remote Procedure Call | gRPC (graduation application in review) |
| Feature Flagging | OpenFeature |
| CI/CD | OpenKruise, Tekton |
| Continuous Optimization | OpenCost |
| Streaming & Messaging | NATS, Strimzi |
| Container Runtime | Lima |
| Framework | KServe |
| Certified Kubernetes Distribution | Flatcar Container Linux |

Treat any Incubating project as "the working default until something Graduated
replaces it, or the API surface stabilizes enough to hand to a team that doesn't read
changelogs." Thanos and Cortex both sit here — that matters if you're choosing
Prometheus long-term storage (see `references/observability-opentelemetry.md`), since
Grafana Mimir (a Cortex fork, commonly reached for in the same conversation) is **not**
a CNCF project at all.

## Reading landscape.cncf.io itself

`landscape.cncf.io` is broader than the graduation ladder — it lists **every** project
CNCF is aware of in the space (including non-CNCF-hosted commercial and open-source
tools), organized by category, with card/grid views and a maturity filter. Two things
trip people up:
- **"On the landscape" does not mean "a CNCF project."** The landscape includes
  non-CNCF tools (Grafana Loki/Tempo/Mimir, HashiCorp Terraform, and dozens of vendor
  products) for orientation — being listed is not a maturity claim.
- **`cncf.io/projects`** is the authoritative, narrower list of projects CNCF actually
  hosts and governs (Sandbox/Incubating/Graduated). Use `cncf.io/projects` when the
  question is "is this a CNCF project and how mature is it," and `landscape.cncf.io`
  when the question is "what tools exist in this category at all, CNCF or not."

## How to bet on a project beyond the label

The maturity tier is a floor, not the whole decision. Before adopting, check:
- **Release cadence and changelog discipline** — does it ship on a predictable
  schedule with real release notes, or does it go quiet for months at a time?
- **Who's actually committing** — one company's employees only, or a real cross-org
  maintainer bench? Single-vendor Graduated projects can still change their OSS
  strategy under you — see Linkerd's 2024 stable-release-artifact change in
  `references/service-mesh-and-networking.md` for a concrete example of a Graduated,
  Apache-2.0 project changing what "free" gets you.
- **License, precisely.** CNCF projects are OSS, but the adjacent ecosystem tools
  people reach for alongside them are not always CNCF and not always permissively
  licensed — Grafana Loki/Tempo/Mimir are AGPLv3, not CNCF (flagged in
  `references/observability-opentelemetry.md`).
- **Operational surface you're taking on.** A Graduated label doesn't shrink the
  number of moving parts you now operate. Every additional CNCF tool is real
  operational surface — see the main SKILL's "tool sprawl" pitfall.

## Pitfalls
- **Trusting a cached mental model of "who's Graduated."** This snapshot itself will
  drift — projects graduate in bursts (see the criteria section). Re-verify at
  `cncf.io/projects` before a real architecture decision, not from memory or an old doc.
- **Confusing landscape.cncf.io presence with CNCF governance.** Plenty of the
  landscape's most-used tools (Terraform, Grafana's AGPL-licensed stack) aren't CNCF
  projects at all and don't go through this maturity ladder.
- **Treating Incubating as "not ready."** Several category-defining tools (Tekton,
  KubeVirt, Thanos, gRPC) are Incubating and still the right default for their problem
  — maturity tier and "best tool for the job" are correlated, not identical.
- **Assuming graduation is permanent safety.** Graduated projects still deprecate
  features, change release/licensing models (Linkerd), or get superseded in practice —
  `ingress-nginx` is Kubernetes-project-adjacent (not CNCF-governed at all) and was
  formally announced for retirement in November 2025, best-effort maintenance only
  through March 2026 (see `references/service-mesh-and-networking.md`). Maturity and
  "still the forward-looking choice" are different questions.
