# Helm, Kustomize & operators

Packaging Kubernetes manifests, GitOps delivery, and extending the API with your own
controllers.

## Contents
- Helm: charts, values, templating, release lifecycle
- Kustomize: bases & overlays
- Helm vs Kustomize — when each
- GitOps: Argo CD vs Flux
- CRDs + the operator pattern + reconciliation

## Helm: charts, values, templating, release lifecycle

A **Helm chart** is a templated bundle of manifests (`templates/*.yaml`, Go `text/template`
plus Sprig functions) with a `values.yaml` default config; `helm install` renders the
templates against values and applies the result as a tracked **release**.

```bash
helm repo add bitnami https://charts.bitnami.com/bitnami
helm install web bitnami/nginx -f my-values.yaml --namespace prod --create-namespace
helm upgrade web bitnami/nginx -f my-values.yaml --namespace prod
helm rollback web 1 --namespace prod        # back to revision 1
helm history web -n prod
helm uninstall web -n prod
```

```yaml
# templates/deployment.yaml (excerpt)
spec:
  replicas: {{ .Values.replicaCount }}
  template:
    spec:
      containers:
        - name: {{ .Chart.Name }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
```

- `helm template` renders locally without touching the cluster — use it to review the
  actual generated YAML (especially for third-party charts) before installing.
  `helm install --dry-run` similarly validates against the live API without applying.
- Chart dependencies (`Chart.yaml` → `dependencies:`) let you compose charts, e.g. your
  app chart depending on a `postgresql` subchart.
- **Helm 3** dropped Tiller (no in-cluster component; release state lives in a Secret per
  release, in the release's own namespace) and is still the dominant version in
  production. It's in its final feature-release phase as of 2026, with security patches
  continuing for a while longer — check `helm.sh` for the current end-of-life date before
  pinning a long-lived deployment to it.
- **Helm 4** (released November 2025 — the first new major version in six years) is now
  current alongside Helm 3. Notable changes: **Server-Side Apply by default for new
  installs** (the old three-way client-side merge is gone for fresh releases, changing how
  field-ownership conflicts surface — `--force-conflicts` overrides them; upgrades/
  rollbacks of pre-existing releases keep whatever method they started with), a
  **WebAssembly-based plugin system** (sandboxed, cross-platform, replacing native-binary
  plugins), `kstatus`-based resource-readiness waiting via `helm.sh/readiness-success` /
  `helm.sh/readiness-failure` annotations, and OCI digest-pinning for charts. If you're
  starting fresh, evaluate Helm 4 directly; if you have a large existing Helm 3 estate,
  treat the move as a deliberate migration — verify chart and plugin compatibility against
  `helm.sh`'s migration notes rather than assuming drop-in behavior.
- Inspect release state directly: `helm get values web -n prod`,
  `helm get manifest web -n prod`.

## Kustomize: bases & overlays

**Kustomize** manages environment variants with **no templating language** — you write
plain, valid YAML for a `base`, then an `overlays/<env>/kustomization.yaml` patches it
(strategic merge patch or JSON patch) per dev/staging/prod.

```
base/
  deployment.yaml
  service.yaml
  kustomization.yaml       # resources: [deployment.yaml, service.yaml]
overlays/
  prod/
    kustomization.yaml
    replica-patch.yaml
```

```yaml
# overlays/prod/kustomization.yaml
resources: [../../base]
namePrefix: prod-
commonLabels: { environment: prod }
patches:
  - path: replica-patch.yaml
    target: { kind: Deployment, name: web }
images:
  - name: web
    newTag: "1.4.2"
configMapGenerator:
  - name: app-config
    literals: [LOG_LEVEL=warn]
    options: { disableNameSuffixHash: false }   # hash suffix -> a change forces a rollout
```

```bash
kubectl apply -k overlays/prod        # kubectl's bundled kustomize (version pinned to kubectl's release)
kustomize build overlays/prod | kubectl apply -f -   # standalone binary, usually newer — prefer it for current features
```

- `configMapGenerator`/`secretGenerator` append a content hash to the generated object's
  name, so changing the data changes the name, which changes what the Deployment's
  `envFrom`/`volumes` reference — and because the pod template changed, that **triggers a
  rollout automatically**. This is Kustomize's standard answer to "editing a ConfigMap
  doesn't restart my pods" (see also immutable ConfigMaps in
  `references/storage-and-config.md`).
- The kubectl-bundled `kubectl kustomize` / `kubectl apply -k` lags the standalone
  `kustomize` CLI (`kubernetes-sigs/kustomize`) — for newer Kustomize features, install and
  use the standalone binary rather than assuming kubectl has caught up.

## Helm vs Kustomize — when each

| | Helm | Kustomize |
|---|---|---|
| Config mechanism | Templating (logic lives in templates) | Patching (no logic, plain YAML plus overlays) |
| Best for | Distributing reusable software to others (you don't control their environment) | Managing *your own* app's environment variants |
| Packaging/versioning | Yes — charts are versioned and pushed to a repo/OCI registry | No first-class package concept — it's a build step, not an artifact |
| Learning curve | A template language plus Sprig functions | Lower — if you can read YAML you can read an overlay |

Common pattern, not mutually exclusive: consume **third-party software as Helm charts**
(cert-manager, ingress-nginx, the Prometheus stack) while managing **your own application
manifests with Kustomize** overlays per environment — or `helm template` a chart and feed
its output through Kustomize as a base when you need to patch something the chart's
`values.yaml` doesn't expose.

## GitOps: Argo CD vs Flux

Both are CNCF continuous-delivery controllers that reconcile a Git repo (desired state)
against the cluster (actual state) using a **pull model** — nothing outside the cluster
needs push/`kubectl` credentials; the in-cluster controller pulls and applies.

- **Argo CD** — an `Application` CRD points at a repo path (raw manifests, a Helm chart, or
  a Kustomize overlay); a web UI visualizes sync status and diffs; `ApplicationSet`
  templates many Applications (e.g. one per cluster or tenant). Sync can be automatic or
  require manual approval; supports sync waves/hooks for ordering multi-resource rollouts.
  ```yaml
  apiVersion: argoproj.io/v1alpha1
  kind: Application
  metadata: { name: web, namespace: argocd }
  spec:
    project: default
    source: { repoURL: https://github.com/org/repo, path: overlays/prod, targetRevision: main }
    destination: { server: https://kubernetes.default.svc, namespace: prod }
    syncPolicy: { automated: { prune: true, selfHeal: true } }
  ```
- **Flux** (v2) — a set of composable controllers (`source-controller`,
  `kustomize-controller`, `helm-controller`, `notification-controller`...) driven by CRDs
  (`GitRepository`, `Kustomization`, `HelmRelease`); no bundled UI (pair with a third-party
  dashboard if you want one), and leans more "Kubernetes-native, CLI/CRD-first." Recent
  releases (2.8+) added Helm 4 support, including server-side apply and richer health
  checks for `HelmRelease`.
  ```yaml
  apiVersion: kustomize.toolkit.fluxcd.io/v1
  kind: Kustomization
  metadata: { name: web, namespace: flux-system }
  spec:
    interval: 5m
    path: ./overlays/prod
    sourceRef: { kind: GitRepository, name: repo }
    prune: true
  ```
- Both support `prune`/GC (remove cluster objects deleted from Git) and self-heal (revert
  manual `kubectl edit` drift back to Git's state) — turn both on deliberately, since
  together they make Git the *only* legitimate place to change desired state.

Pick based on team fit more than raw features: Argo CD if you want a UI and
Application-level visualization out of the box; Flux if you want a more Unix-y,
composable-controller, CLI/CRD-first model, or you're already deep in the Flagger/Flux
ecosystem.

## CRDs + the operator pattern + reconciliation

A **CustomResourceDefinition (CRD)** teaches the API server a new resource type
(`apiVersion`/`kind`) with server-side schema validation (OpenAPI v3, via
`apiextensions.k8s.io/v1`). On its own a CRD is just typed storage — nothing *acts* on it
until a **controller** watches it.

```yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: { name: postgresclusters.example.com }
spec:
  group: example.com
  scope: Namespaced
  names: { plural: postgresclusters, singular: postgrescluster, kind: PostgresCluster }
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec: { type: object, properties: { replicas: { type: integer } } }
```

An **operator** = CRD(s) plus a controller encoding operational knowledge for one specific
piece of software (how to fail over, back up, or upgrade this particular database) — the
generalization of "a human running a runbook" into code. Commonly built with
**controller-runtime**/**Kubebuilder** or the **Operator SDK** in Go (or Kopf in Python, or
the Operator SDK's Helm-/Ansible-based modes for simpler cases).

The core loop every controller implements is **reconciliation**:
```
watch(object) -> compute desired state -> compare to observed state -> take the smallest
action that closes the gap -> requeue (on a timer and/or on the next watch event)
```
It's level-triggered, not edge-triggered: a missed event isn't fatal, because the next
reconcile — whether a periodic resync or triggered by any related object changing —
re-derives the full desired state from scratch rather than replaying a diff. This is
exactly why controllers are safe to restart at any point: there's no in-flight transaction
to lose, only a reconcile loop that resumes.

Before writing a custom operator, check **OperatorHub.io** or your vendor — most common
stateful software (Postgres, Kafka, Elasticsearch, cert-manager, Prometheus) already has a
mature community or vendor operator. A hand-rolled operator is a significant, ongoing
maintenance commitment: upgrade paths, reconciliation edge cases, and CRD version
migrations don't stop needing attention once the first version ships.

## Pitfalls
- Hand-editing a Helm-managed or Argo CD/Flux-managed resource with `kubectl edit` — Helm's
  merge logic (or Argo/Flux self-heal) will fight the change or silently revert it on the
  next sync.
- A Kustomize `patches` entry targeting a resource that doesn't exist in the base (a typo
  in `kind`/`name`) can fail silently in some setups and loudly in others — always run
  `kustomize build` locally before applying.
- Treating a CRD's `spec` schema as a mere suggestion — an object can sit `Accepted` by the
  API server yet never reconcile correctly if the controller's real expectations
  (immutable fields, required field combinations) aren't captured in the schema itself.
- Turning on GitOps `prune` + `selfHeal` without carefully scoping the `Application`/
  `Kustomization` source path — an overly broad path can prune cluster resources you never
  intended to manage via GitOps at all.
- Assuming `helm upgrade` behaves identically to `kubectl apply` — Helm's ownership/diffing
  model (three-way merge in v3, Server-Side Apply by default in v4) differs from plain
  `kubectl apply`; mixing management styles on the same object causes field-ownership
  conflicts.
