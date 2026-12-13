# GKE security hardening + KHI

Four independent controls, each gating a different failure mode. Enabling
one doesn't substitute for the others.

| Control | Gates |
|---|---|
| Binary Authorization | *What image* is allowed to run |
| Pod Security Admission | *What a pod is allowed to request* (privilege, host access) |
| Dataplane V2 NetworkPolicy | *Who a pod can talk to* |
| GKE Sandbox (gVisor) | *Blast radius if a container is compromised anyway* |

## Binary Authorization

Gates deploy-time image provenance: GKE refuses to run an image unless it
carries required **attestations** (signed statements from a build system
and/or a vulnerability scanner, e.g. "this image passed CI" or "this image
has no critical CVEs").

```bash
gcloud services enable binaryauthorization.googleapis.com containeranalysis.googleapis.com
```

**1. Create a Container Analysis Note** — the attestation "kind" an attestor
will sign against:

```bash
cat > note.json << 'EOF'
{
  "attestation": {
    "hint": { "human_readable_name": "Built by trusted CI" }
  }
}
EOF

curl -X POST \
  "https://containeranalysis.googleapis.com/v1/projects/PROJECT_ID/notes/?noteId=ci-built" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "Content-Type: application/json" \
  -d @note.json
```

**2. Create the attestor and attach a public key:**

```bash
gcloud container binauthz attestors create ci-attestor \
  --attestation-authority-note=ci-built \
  --attestation-authority-note-project=PROJECT_ID

gcloud container binauthz attestors public-keys add \
  --attestor=ci-attestor \
  --pgp-public-key-file=ci-signer.pub
```

**3. Write the policy** — this is the step that actually enforces anything;
enabling the API and creating an attestor with no policy requirement changes
nothing:

```yaml
# policy.yaml
defaultAdmissionRule:
  evaluationMode: REQUIRE_ATTESTATION
  enforcementMode: ENFORCED_BLOCK_AND_AUDIT_LOG
  requireAttestationsBy:
  - projects/PROJECT_ID/attestors/ci-attestor
admissionWhitelistPatterns:
- namePattern: gke.gcr.io/*          # exempt GKE's own system images
- namePattern: gcr.io/gke-release/*
clusterAdmissionRules:
  us-central1.staging-cluster:
    evaluationMode: ALWAYS_ALLOW      # looser policy for a staging cluster
    enforcementMode: DRYRUN_AUDIT_LOG_ONLY
```

```bash
gcloud container binauthz policy import policy.yaml
```

`evaluationMode` is one of `ALWAYS_ALLOW`, `ALWAYS_DENY`, or
`REQUIRE_ATTESTATION`. `enforcementMode` is either
`ENFORCED_BLOCK_AND_AUDIT_LOG` (actually blocks) or
`DRYRUN_AUDIT_LOG_ONLY` (logs what *would* have been blocked — use this to
validate a new policy against real deploy traffic before flipping it to
enforced). `clusterAdmissionRules` lets different clusters run different
policies from one project-level document — put staging on dry-run,
production on enforced, rather than a single evaluation mode for every
cluster in the project.

**4. Turn on enforcement at the cluster:**

```bash
gcloud container clusters update prod-standard \
  --region=us-central1 \
  --binauthz-evaluation-mode=PROJECT_SINGLETON_POLICY_ENFORCE
```

This flag (replacing an older simple `--enable-binauthz` boolean) is what
makes the *cluster* actually consult the project policy at all — a cluster
without this set will run any image regardless of how strict the policy
document looks. **Enabling the API, writing a strict policy, and forgetting
this flag is a real, common gap** — the deployment "looks protected" in the
console but nothing is actually being checked at that cluster.

Binary Authorization also supports a **Continuous Validation** monitoring
mode that re-checks already-running workloads against the current policy
(catching drift — an image that was compliant at deploy time but whose
attestation/vulnerability status changed since) rather than only gating at
admission time.

## Pod Security Admission

`PodSecurityPolicy` (PSP) is gone — deprecated at Kubernetes 1.21, and GKE
**automatically deleted every remaining PSP object** (including ones GKE or
Policy Controller had added) when a cluster crossed 1.25. If you're staring
at old Terraform/YAML referencing PSPs, it's dead code on any current
cluster.

The replacement is the built-in **PodSecurity admission controller**,
configured per-namespace via labels rather than a cluster-scoped resource:

```bash
kubectl label --overwrite namespace online-boutique \
  pod-security.kubernetes.io/enforce=baseline \
  pod-security.kubernetes.io/audit=restricted \
  pod-security.kubernetes.io/warn=restricted
```

Three Pod Security Standards levels: `privileged` (no restrictions),
`baseline` (blocks known privilege-escalation paths — no privileged
containers, no host namespaces), `restricted` (baseline plus a hardened
default: mandatory non-root, dropped capabilities, seccomp). Use
`enforce` for the level you actually require, and `audit`/`warn` at a
stricter level to surface what *would* break before you ratchet `enforce`
up — the same dry-run-before-enforce pattern as Binary Authorization above.

**Autopilot enforces Baseline-equivalent restrictions automatically at the
platform level**, independent of whether you've labeled namespaces yourself
— privileged containers, `hostNetwork`, `hostPID`, and `hostPath` are
blocked outright rather than merely warned-about. Standard clusters get none
of this for free; you own configuring PodSecurity admission yourself.

## NetworkPolicy on Dataplane V2

Dataplane V2 is GKE's eBPF/Cilium-based networking data plane — the default
and only option for Autopilot, and the Google-recommended plugin for
Standard too.

```bash
# Standard: enable at creation (recommended for all new clusters)
gcloud container clusters create prod-standard \
  --region=us-central1 \
  --enable-dataplane-v2
```

NetworkPolicy enforcement is **built into Dataplane V2** — no separate
Calico controller/DaemonSet to install or keep patched. Calico remains
available as an explicit option on Standard clusters only, for shops with
existing Calico Enterprise investment or policy features Dataplane V2
doesn't cover; it isn't deprecated, just no longer the default path.

```yaml
# Default-deny all ingress in a namespace, then explicitly allow from within it
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
  namespace: online-boutique
spec:
  podSelector: {}
  policyTypes: ["Ingress"]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-within-namespace
  namespace: online-boutique
spec:
  podSelector: {}
  policyTypes: ["Ingress"]
  ingress:
  - from:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: online-boutique
```

**The gotcha that catches almost everyone at least once:** under Dataplane
V2, **Pod traffic never matches an `ipBlock` CIDR rule — not even
`0.0.0.0/0`.** `ipBlock` in GKE Dataplane V2 is scoped to genuinely external
(non-Pod) traffic. A policy author who writes:

```yaml
  ingress:
  - from:
    - ipBlock:
        cidr: 0.0.0.0/0    # intended to mean "allow everyone, including pods"
```

...expecting this to allow pod-to-pod traffic will find it silently doesn't
— and the inverse mistake (a "deny-all-except-this-CIDR" policy built only
from `ipBlock` exceptions) will unexpectedly **allow all pod-to-pod traffic
through**, because none of it was ever subject to the `ipBlock` restriction
in the first place. Use `podSelector`/`namespaceSelector` for anything
pod-to-pod; reserve `ipBlock` for rules about actual external IP ranges.

## GKE Sandbox (gVisor)

gVisor is a user-space kernel that intercepts a sandboxed container's
syscalls instead of letting them hit the host kernel directly — a defense-in-depth
boundary for untrusted or multi-tenant workloads, so a container-escape bug
in the runtime doesn't hand an attacker the real host kernel.

- **Autopilot**: gVisor sandboxing is available on all nodes by default.
  Opt a specific pod in with:
  ```yaml
  spec:
    runtimeClassName: gvisor
  ```
- **Standard**: requires a node pool explicitly created with GKE Sandbox
  enabled — it cannot be toggled on an existing node pool:
  ```bash
  gcloud container node-pools create sandboxed-pool \
    --cluster=prod-standard \
    --region=us-central1 \
    --sandbox=type=gvisor
  ```
  GKE auto-creates a `gvisor` `RuntimeClass` once the pool exists; pods then
  opt in the same way, with `runtimeClassName: gvisor`, and the scheduler
  places them only on sandbox-enabled nodes.

**Known limitations to validate before assuming a drop-in flag flip:** some
syscalls are unsupported or behave differently under gVisor's interception
layer, certain device/hardware access patterns don't work, and GPU/TPU
access has historically been restricted or unsupported in sandboxed pods
(this has been an active area of change — confirm current GPU-under-gVisor
support against the docs for your workload rather than assuming either way).
Test a representative workload on a sandboxed pool before committing a
whole service family to it, especially anything doing unusual syscalls
(raw sockets, certain `ptrace` usage, some JIT runtimes).

## KHI — Kubernetes History Inspector

`GoogleCloudPlatform/khi` is an **agentless** log-visualization tool: point
it at a cluster's Cloud Logging (audit logs, container logs, node logs), and
it reconstructs an **interactive timeline** of resource state changes plus a
**relationship diagram** derived purely from kube-apiserver audit logs — no
in-cluster collector, sidecar, or ongoing agent to install or maintain.
Public since roughly March 2025 — it's a young project; check the repo's
current release/CLI flags before scripting against it rather than trusting
flag names from an older blog post.

```bash
# Run locally — it starts a local web UI, doesn't install anything into the cluster
git clone https://github.com/GoogleCloudPlatform/khi
cd khi
go run ./cmd/kubernetes-history-inspector    # confirm current entrypoint in the repo README
```

Reach for KHI over raw `kubectl get events`/Cloud Logging queries when the
question is genuinely chronological and cross-resource — "what sequence of
events led this Deployment's pods to start crash-looping at 03:14," "did
this NetworkPolicy change correlate with the connectivity drop," "what did
the node look like right before it went `NotReady`" — the kind of
incident-timeline reconstruction that's technically possible from raw audit
logs but tedious and error-prone to do by hand.

## Reference

- [Set up for GKE (Binary Authorization)](https://docs.cloud.google.com/binary-authorization/docs/setting-up)
- [Binary Authorization concepts](https://docs.cloud.google.com/binary-authorization/docs/key-concepts)
- [Migrate from PodSecurityPolicy to PodSecurity admission](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/migrate-podsecuritypolicy)
- [GKE Dataplane V2](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/dataplane-v2)
- [Control communication between Pods using network policies](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/network-policy)
- [Harden workload isolation with GKE Sandbox](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/sandbox-pods)
- [GoogleCloudPlatform/khi](https://github.com/GoogleCloudPlatform/khi)
