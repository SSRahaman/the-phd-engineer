# Certifications & adoption roadmap

The KCNA-to-CKS certification path, what each exam actually tests, and a pragmatic
phased rollout for a team adopting the cloud-native stack instead of bolting on every
tool from `references/cncf-landscape-and-maturity.md` at once.

## Contents
- The certification ladder
- Each certification in depth
- Suggested learning order
- Kubestronaut & Golden Kubestronaut
- A phased team adoption roadmap
- Pitfalls

## The certification ladder

All are Linux Foundation / CNCF joint certifications, split into two families by
format:

| Cert | Full name | Format | Level | Prerequisite |
|---|---|---|---|---|
| **KCNA** | Kubernetes and Cloud Native Associate | Multiple-choice | Entry / pre-professional | None |
| **KCSA** | Kubernetes and Cloud Native Security Associate | Multiple-choice | Entry / pre-professional | None |
| **PCA** | Prometheus Certified Associate | Multiple-choice | Entry / pre-professional | None |
| **CKA** | Certified Kubernetes Administrator | Performance-based (live terminal) | Professional | None |
| **CKAD** | Certified Kubernetes Application Developer | Performance-based (live terminal) | Professional | None |
| **CKS** | Certified Kubernetes Security Specialist | Performance-based (live terminal) | Professional | **Active CKA required** |

The format split matters more than the "associate vs professional" label: the
multiple-choice associate exams test breadth of concepts (can you name and reason
about the pieces), while CKA/CKAD/CKS drop you into a live cluster and time-box you
solving real tasks (can you actually do it under pressure, `kubectl` and all). Study
plans for the two families look different — flashcards work for associate exams, timed
hands-on labs are non-negotiable for the professional ones.

## Each certification in depth

**KCNA** — the broadest entry point: Kubernetes fundamentals, container orchestration
basics, cloud-native architecture, observability, and application delivery concepts.
60 questions, 90 minutes, 75% to pass, one exam-only price point (currently around
$250). Domain weighting shifts between curriculum versions and reported breakdowns
vary by source (Kubernetes Fundamentals is consistently the largest single domain, in
the mid-40-percent range, with Container Orchestration second) — **verify the current
exact blueprint at `training.linuxfoundation.org`** rather than studying to a specific
percentage found on a third-party prep site.

**KCSA** — the security-focused sibling to KCNA, no prerequisites. Reported as six
domains as of this writing: Kubernetes Cluster Component Security (22%), Kubernetes
Security Fundamentals (22%), Kubernetes Threat Model (16%), Platform Security (16%),
Overview of Cloud Native Security (14%), and Compliance and Security Frameworks (10%).
90 minutes, 75% to pass, valid 2 years, one free retake included, roughly $250. **This
domain breakdown is sourced from third-party exam-prep aggregation, not fetched
directly from the Linux Foundation's own blueprint page — confirm the current weights
at `training.linuxfoundation.org` before building a study plan around the exact
percentages.** It's explicitly positioned as an on-ramp toward CKS.

**PCA** — observability/monitoring-focused: PromQL, metric types, exposition format,
Alertmanager, service discovery, and Prometheus architecture. Useful signal for anyone
owning the metrics stack in `references/observability-opentelemetry.md`, independent
of whether they also hold a Kubernetes cert.

**CKA** — the flagship hands-on exam: cluster installation/configuration/upgrade,
workload troubleshooting, networking, storage, and security-adjacent RBAC — live in a
real cluster, no multiple choice. The exam environment tracks a recent Kubernetes
minor version, which the Linux Foundation updates within roughly a few weeks of each
upstream K8s release. **Do not assume a specific Kubernetes minor version for the
exam** — one source found during this review claimed a specific current minor that
conflicts with this collection's own verified Kubernetes release-cadence snapshot (see
the `kubernetes-core-devops` skill), which is a good illustration of why: verify the
exam's current version at exam-registration time, not from any static doc, since it
changes on a cadence faster than this skill refreshes.

**CKAD** — same performance-based format as CKA, narrower scope: designing, building,
and running applications on Kubernetes (Pod design, config, observability,
troubleshooting from the app-developer's seat rather than the cluster-admin's).

**CKS** — requires an **active, unexpired CKA** to sit. Covers securing the build
pipeline, supply chain, runtime, and cluster hardening — the most operationally deep
of the three performance exams, and the natural pairing with the security/policy tools
in the main SKILL (OPA/Kyverno, Falco, cert-manager, SPIFFE/SPIRE).

## Suggested learning order

For a team with no existing Kubernetes certification coverage, a defensible order:

1. **KCNA** first, regardless of role — the cheapest way to get everyone speaking the
   same vocabulary before deeper, role-specific study.
2. **KCSA** next for anyone security-adjacent, or defer it and go straight to **CKA**
   for anyone operations-focused — both build on KCNA's vocabulary.
3. **CKA** for platform/SRE roles; **CKAD** for application-developer roles. These can
   run in parallel across a team rather than sequentially per person.
4. **CKS**, only after CKA is in hand and only for the subset of the team actually
   owning cluster/supply-chain security — it's the deepest and narrowest of the six.
5. **PCA** whenever observability ownership needs a formal knowledge check — it
   doesn't depend on the Kubernetes-specific ladder at all and can slot in anywhere.

## Kubestronaut & Golden Kubestronaut

Two CNCF/Linux Foundation recognition programs sit on top of the individual exams,
worth knowing about when planning team incentives:
- **Kubestronaut** — awarded for holding all five Kubernetes-focused certifications
  (**KCNA, KCSA, CKA, CKAD, CKS**) simultaneously **active** (none expired).
- **Golden Kubestronaut** — awarded for holding *every* current CNCF/Linux Foundation
  certification (the full list has grown well beyond the original five as CNCF has
  added associate-level certs for individual ecosystem projects — Prometheus,
  OpenTelemetry, Istio, Cilium, GitOps, and others) plus the **Linux Foundation
  Certified System Administrator (LFCS)**. Once earned, the title is kept for life even
  if individual underlying certifications later lapse — unlike plain Kubestronaut
  status, which requires all five to stay active.

The exact current cert list required for Golden Kubestronaut changes as CNCF adds new
associate certifications — **verify the current full list at
`cncf.io/training/kubestronaut`** before using it as a team goal; don't rely on a fixed
list from any static document, including this one.

## A phased team adoption roadmap

Tying back to `references/cncf-landscape-and-maturity.md`'s "prefer fewer, Graduated,
well-integrated choices" and the main SKILL's tool-sprawl pitfall — a phased rollout
beats adopting the whole landscape at once:

| Phase | Add | Why this order |
|---|---|---|
| **0 — Principles** | Containerize, write declarative manifests, put them in Git | Nothing else in this table pays off without this first; see "Cloud-native principles" in the main SKILL |
| **1 — Orchestration + GitOps** | Kubernetes, Helm/Kustomize, Argo CD or Flux (`references/orchestration-gitops-crossplane.md`) | You need a reconciled, auditable baseline before layering observability or policy on top of it |
| **2 — Observability** | Prometheus + OpenTelemetry instrumentation (`references/observability-opentelemetry.md`) | You can't safely operate what you can't see — do this before autoscaling or a mesh, not after an incident forces it |
| **3 — Policy & security baseline** | NetworkPolicy default-deny, OPA/Kyverno, cert-manager, image scanning | Cheaper to bake in before workload count grows than to retrofit across dozens of existing services |
| **4 — Mesh, only if needed** | Istio/Linkerd/Cilium mesh features (`references/service-mesh-and-networking.md`) | Add only once you have a concrete mTLS/L7-policy/uniform-observability need — see that reference's "do you need a mesh" section |
| **Ongoing** | Certifications alongside each phase | KCNA/CKA during Phase 1, PCA during Phase 2, KCSA/CKS during Phase 3 — pair the learning path to the phase the team is actually living in, not all at once |

## Pitfalls
- **Studying to a memorized domain-weight percentage.** Curriculum blueprints get
  revised, and third-party prep sites disagree with each other in the meantime —
  always confirm current weights and the current Kubernetes minor version at
  `training.linuxfoundation.org` shortly before scheduling an exam.
- **Attempting CKS before CKA is active.** It's a hard prerequisite, not a suggestion —
  exam registration will block it.
- **Treating the associate exams as "not real" prep for the professional ones.**
  KCNA/KCSA's vocabulary and conceptual grounding measurably speeds up CKA/CKAD/CKS
  study — skipping straight to performance-based exams from zero background is a
  harder, slower path, not a shortcut.
- **Adopting every tool in the landscape at once "to be thorough."** The phased
  roadmap above exists because policy/mesh/advanced observability tooling adopted
  before the team has Phase 0-1 solid just adds operational surface without the
  payoff — revisit the main SKILL's tool-sprawl pitfall.
- **Assuming Golden Kubestronaut's required cert list is fixed.** It grows as CNCF
  adds certifications; a stale list undercounts what's actually required today.
