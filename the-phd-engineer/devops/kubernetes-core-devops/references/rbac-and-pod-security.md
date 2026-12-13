# RBAC & pod security

Who can do what to the API, and what a pod is allowed to do once it's running.

## Contents
- RBAC: Role/ClusterRole + bindings
- ServiceAccounts & token projection
- Pod Security Admission (PSP is gone)
- securityContext hardening
- ValidatingAdmissionPolicy (CEL)
- OPA Gatekeeper vs Kyverno

## RBAC: Role/ClusterRole + bindings

Kubernetes RBAC has four objects across two scopes:

| Object | Scope | Binds via |
|---|---|---|
| **Role** | Namespaced — verbs on resources in one namespace | RoleBinding |
| **ClusterRole** | Cluster-wide — verbs on cluster-scoped resources (nodes, PVs, non-resource URLs like `/healthz`), or a reusable namespaced-resource role you bind per-namespace | RoleBinding (namespaced use) or ClusterRoleBinding (cluster-wide use) |

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { namespace: prod, name: pod-reader }
rules:
  - apiGroups: [""]
    resources: [pods, pods/log]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { namespace: prod, name: read-pods }
subjects:
  - { kind: ServiceAccount, name: ci-bot, namespace: prod }
roleRef: { kind: Role, name: pod-reader, apiGroup: rbac.authorization.k8s.io }
```

A **ClusterRole bound via a (namespaced) RoleBinding** — not a ClusterRoleBinding — is the
standard way to scope a cluster-wide-defined role (including the built-in
`view`/`edit`/`admin` ClusterRoles) down to one namespace: reuse the ClusterRole
definition, keep the actual grant namespaced.

Rules of thumb:
- Never grant `resources: ["*"]` / `verbs: ["*"]` outside a break-glass cluster-admin
  binding.
- `get`/`list`/`watch` on `secrets` is a high-privilege grant — it's effectively plaintext
  access to every Secret value in scope (see `references/storage-and-config.md`).
- `create` on `pods` (or on a controller resource like `deployments`/`jobs`) combined with
  permissive `serviceAccountName` choices is a privilege-escalation path — a Pod/Job runs
  as whatever ServiceAccount it names, so "can create pods in this namespace" can imply
  "can act as any ServiceAccount in this namespace whose token that pod would mount."
- Audit a subject's effective permissions with:
  `kubectl auth can-i --list --as=system:serviceaccount:prod:ci-bot -n prod`.

## ServiceAccounts & token projection

Every pod runs as a **ServiceAccount** (default: `default`, in the pod's own namespace,
unless `serviceAccountName` overrides it). The kubelet mounts a **projected, bound,
audience-scoped, time-limited** token — not the old long-lived Secret-backed SA token
(that mechanism is legacy; bound tokens have been GA since 1.22).

```yaml
spec:
  serviceAccountName: web-sa
  automountServiceAccountToken: false   # this pod never calls the Kubernetes API — don't mount a token
```

Under the hood it's a `projected` volume (see `references/storage-and-config.md`):
```yaml
volumes:
  - name: kube-api-access
    projected:
      sources:
        - serviceAccountToken: { path: token, expirationSeconds: 3600, audience: api }
        - configMap: { name: kube-root-ca.crt, items: [{ key: ca.crt, path: ca.crt }] }
        - downwardAPI: { items: [{ path: namespace, fieldRef: { fieldPath: metadata.namespace } }] }
```

- Default token TTL is 3600s (minimum 600s); the kubelet auto-rotates it once it's past
  roughly 80% of its TTL, or if it's older than 24h — short-lived by design, so a leaked
  token has a much smaller blast radius than the old non-expiring Secret-backed tokens.
- **Set `automountServiceAccountToken: false`** on the ServiceAccount or Pod spec for any
  workload that never calls the Kubernetes API — an unused, mounted token sitting in a pod
  is one of the most common unnecessary attack surfaces found in real clusters.
- Audience-scoped tokens (`audience: vault`, `audience: sts.amazonaws.com`, ...) are the
  basis of workload-identity federation (IRSA, GKE Workload Identity, Vault's Kubernetes
  auth method) — the token is only valid to whichever audience requested it, not to the
  Kubernetes API itself.

## Pod Security Admission (PSP is gone)

**PodSecurityPolicy was removed in 1.25.** Its replacement is a built-in admission
controller, **Pod Security Admission (PSA)**, driven entirely by **namespace labels** — no
CRDs, no separate policy objects to manage.

```bash
kubectl label ns prod \
  pod-security.kubernetes.io/enforce=restricted \
  pod-security.kubernetes.io/enforce-version=latest \
  pod-security.kubernetes.io/audit=restricted \
  pod-security.kubernetes.io/warn=restricted
```

| Level | Meaning |
|---|---|
| **privileged** | Unrestricted — reserve for system namespaces (`kube-system`). |
| **baseline** | Blocks known privilege-escalation vectors (host namespaces, privileged containers, most Linux capabilities) while staying broadly compatible with existing workloads. |
| **restricted** | Heavily hardened: `runAsNonRoot` required, no privilege escalation, seccomp `RuntimeDefault`, capabilities dropped, and more — the target for ordinary application namespaces. |

Three independent modes per namespace: `enforce` (rejects non-conforming pods), `audit`
(allows, logs to the audit trail), `warn` (allows, returns a client-visible warning).
Common migration pattern: start with `enforce=baseline` (won't break much) plus
`warn=restricted` + `audit=restricted`, fix what the warnings surface, then flip `enforce`
to `restricted` once clean.

PSA only validates the **shape of the pod spec** — it can't express "image must come from
this registry" or anything needing data outside the object. For policy beyond that, add
ValidatingAdmissionPolicy or a full policy engine (both below).

## securityContext hardening

Two levels: pod-level (`spec.securityContext`, applies to every container) and
container-level (`spec.containers[].securityContext`, overrides pod-level per container).

```yaml
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    fsGroup: 10001
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: web
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: [ALL] }
        privileged: false
      volumeMounts:
        - { name: tmp, mountPath: /tmp }     # writable scratch space now that rootfs is read-only
  volumes:
    - { name: tmp, emptyDir: {} }
```

This block is what it takes to pass `restricted` PSA. Each field closes a real escape path:
- `runAsNonRoot` + `runAsUser` — a container-breakout bug is far less useful without root
  inside the container to begin with.
- `allowPrivilegeEscalation: false` — blocks setuid binaries or `sudo` from gaining more
  privilege than the parent process already had.
- `capabilities: { drop: [ALL] }`, then add back only what's needed (e.g.
  `add: [NET_BIND_SERVICE]` to bind port 80/443 as non-root) — least privilege at the Linux
  capability level, not just the root-vs-non-root binary.
- `readOnlyRootFilesystem: true` — an RCE can't persist a payload to the container's own
  filesystem; give it an explicit `emptyDir` for whatever paths it legitimately writes to.
- `seccompProfile: RuntimeDefault` — narrows the syscall surface to the container runtime's
  vetted default list.

## ValidatingAdmissionPolicy (CEL)

**GA since 1.30** (alpha 1.26, beta 1.28). An in-tree, in-process admission mechanism using
**CEL (Common Expression Language)** — no webhook, no extra pod, evaluated directly inside
`kube-apiserver`, so it's lower-latency than a webhook and has no webhook-availability
failure mode.

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: { name: require-non-root }
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  validations:
    - expression: "object.spec.securityContext.runAsNonRoot == true"
      message: "pods must set securityContext.runAsNonRoot: true"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata: { name: require-non-root-binding }
spec:
  policyName: require-non-root
  validationActions: [Deny]        # or Warn / Audit
  matchResources:
    namespaceSelector: { matchLabels: { environment: prod } }
```

Reach for it when policy is expressible as one or a few CEL expressions over the object —
image-registry allow-lists, required labels, resource-request requirements. On its own it
doesn't give you Kyverno/Gatekeeper's mutation, resource generation, or curated policy
libraries, and CEL has no general external-data lookup — for that, use a full policy
engine.

## OPA Gatekeeper vs Kyverno

Both are CNCF admission-control projects that add what ValidatingAdmissionPolicy doesn't:
mutation, resource generation, curated policy libraries, and (Gatekeeper specifically) a
policy language usable outside Kubernetes too.

| | **Kyverno** | **OPA Gatekeeper** |
|---|---|---|
| Policy language | Plain YAML (native-feeling Kubernetes resources) | **Rego** — a separate DSL you have to learn |
| Validate + mutate + generate | All three, in one `ClusterPolicy`/`Policy` object; mutation and generation are both mature/GA | Validation is the primary use case; mutation exists but is less central |
| Best fit | Kubernetes-only shops that want fast onboarding and no new language | Teams that want one policy language spanning Kubernetes and non-Kubernetes systems, or need Rego's expressiveness |
| Delivery | Validating/mutating webhook | Webhook, via a constraint-template + constraint CRD model |

As of early 2026 both remain actively developed CNCF projects (Kyverno around the 1.13
line, Gatekeeper around 3.18) — neither has been deprecated in favor of
ValidatingAdmissionPolicy; VAP covers the cheap/fast/in-process cases, these cover the
rest. A common production layout pairs a handful of hot-path VAP checks with
Kyverno/Gatekeeper for the full policy suite and any mutation/generation needs.

## Pitfalls
- Binding a ClusterRole with wildcard verbs/resources via ClusterRoleBinding "just to get
  CI working," then never tightening it — the single most common RBAC finding in audits.
- Leaving `automountServiceAccountToken` at its default (`true`) on pods that never call
  the API — a free-standing credential sitting around for no benefit.
- Setting PSA `enforce=restricted` on a namespace without first running `audit`/`warn` —
  you find out about broken pods at deploy time in prod instead of in a report.
- `readOnlyRootFilesystem: true` with no `emptyDir` for the app's actual scratch/tmp path —
  breaks on first write, not at deploy time, and looks like an app bug.
- Assuming ValidatingAdmissionPolicy replaces Kyverno/Gatekeeper outright — it doesn't
  mutate or generate resources, and CEL has no general external HTTP/data lookup by
  default (there's a `paramRef` mechanism for in-cluster parameters, not arbitrary calls).
