# Skaffold inner loop + the reference apps (Online Boutique, Bank of Anthos)

## Skaffold: what it actually automates

Skaffold is a CLI that closes the build → push → deploy → observe loop so
you don't hand-run `docker build && docker push && kubectl apply` on every
save. It's a Google project (`GoogleContainerTools/skaffold`), actively
maintained and production-grade (recent release cadence has it at v2.23.0-ish
as of mid-2026 — confirm the current tag with `skaffold version` /
the GitHub releases page before pinning CI to a specific version), also used
under the hood by Google Cloud Deploy for its release pipelines.

```yaml
# skaffold.yaml
apiVersion: skaffold/v4beta11
kind: Config
metadata:
  name: online-boutique
build:
  artifacts:
  - image: us-central1-docker.pkg.dev/PROJECT_ID/online-boutique/frontend
    context: src/frontend
  - image: us-central1-docker.pkg.dev/PROJECT_ID/online-boutique/checkoutservice
    context: src/checkoutservice
  local:
    push: true          # push to Artifact Registry after each build
    concurrency: 4
deploy:
  kubectl:
    manifests:
    - kubernetes-manifests/*.yaml
portForward:
- resourceType: service
  resourceName: frontend
  port: 80
  localPort: 8080
profiles:
- name: prod
  build:
    googleCloudBuild: {}   # build in Cloud Build instead of locally
  deploy:
    kubectl:
      manifests:
      - release/kubernetes-manifests.yaml
```

Check `apiVersion` against `skaffold version` on your machine — Skaffold's
config schema is versioned and `skaffold fix` migrates an old file forward,
but a mismatched version in source control is a common "works on my machine"
bug.

```bash
# Authenticate Docker to Artifact Registry once per registry host
gcloud auth configure-docker us-central1-docker.pkg.dev

# Inner loop: watch, build, push, deploy, tail logs, port-forward — repeat on save
skaffold dev

# One-shot build+deploy, no watch (CI)
skaffold run --default-repo=us-central1-docker.pkg.dev/PROJECT_ID/online-boutique

# Build+deploy+attach a debugger (language servers auto-configured per artifact)
skaffold debug

# Named profile (e.g. cluster-side Cloud Build instead of local Docker)
skaffold run -p prod
```

Two build paths matter for GKE specifically: **local** builds (your laptop's
Docker daemon, then `docker push`) need `gcloud auth configure-docker` for
whatever Artifact Registry host you're pushing to, or pushes fail with an
auth error that looks like a permissions problem but is actually a missing
credential helper registration. **Cluster-side** builds (Cloud Build or
kaniko-in-cluster) instead need a service account with Artifact Registry
write *and* whatever permissions the deploy step needs — don't assume your
local `gcloud auth login` identity carries over to a Cloud Build job.

## Online Boutique (`GoogleCloudPlatform/microservices-demo`)

Demonstrates: polyglot **gRPC** microservices, container-native GKE
deployment, and mesh traffic management (Istio/Cloud Service Mesh) on a
realistic multi-language service graph.

The current README describes **11 microservices** (the GitHub repository's
short description metadata still says "10 microservices" — that's a stale,
unrefreshed tagline; the README body and service table are the source of
truth):

| Service | Language | Role |
|---|---|---|
| `frontend` | Go | Web UI, serves HTTP, calls every other service over gRPC |
| `cartservice` | C# | Stores cart contents (Redis-backed) |
| `productcatalogservice` | Go | Product listing/search |
| `currencyservice` | Node.js | Currency conversion |
| `paymentservice` | Node.js | Mock payment processing |
| `shippingservice` | Go | Shipping cost quotes |
| `emailservice` | Python | Mock order-confirmation email |
| `checkoutservice` | Go | Orchestrates cart → payment → shipping → email for an order |
| `recommendationservice` | Python | Product recommendations |
| `adservice` | Java | Contextual ads |
| `loadgenerator` | Python/Locust | Synthetic traffic generator, not part of the serving path |

An optional **`shopping-assistant`** service (Gemini-powered, suggests
products from an uploaded image) ships as a Kustomize component under
`kustomize/components/shopping-assistant/` rather than the core deployment —
it's additive, not part of the 11-service baseline.

Images are published to **Artifact Registry**, not Container Registry —
Container Registry is fully shut down (see `SKILL.md`'s snapshot table) and
any manifest still pointing at `gcr.io/google-samples/...` is stale:

```
us-central1-docker.pkg.dev/online-boutique-ci/microservices-demo/frontend:v0.10.6
us-central1-docker.pkg.dev/online-boutique-ci/microservices-demo/checkoutservice:v0.10.6
```

Deploy the published images directly (no build step):

```bash
git clone --branch v0 https://github.com/GoogleCloudPlatform/microservices-demo
cd microservices-demo
kubectl apply -f ./release/kubernetes-manifests.yaml
kubectl get service frontend-external   # LoadBalancer IP once provisioned
```

Or drive the inner loop against your own fork/registry with
`skaffold dev`/`skaffold run` using the repo's own `skaffold.yaml`, pointing
`--default-repo` at your Artifact Registry path.

Deploying with Istio/Cloud Service Mesh instead of the plain
`frontend-external` LoadBalancer Service is a documented alternative in the
repo (`docs/service-mesh.md`-style guidance) — swap the frontend's exposure
for a mesh ingress gateway or GKE Gateway API resource and apply
`PeerAuthentication`/`VirtualService` per `references/service-mesh-istio-asm.md`
to actually exercise mTLS and traffic splitting against a realistic
multi-service graph instead of a toy two-service example.

## Bank of Anthos (`GoogleCloudPlatform/bank-of-anthos`)

Demonstrates: **CQRS** (Command Query Responsibility Segregation) against an
ACID relational ledger, JWT-based service-to-service auth, and multi-cluster
config distribution.

| Service | Language | Role |
|---|---|---|
| `frontend` | Python | Web UI — login, signup, home/transaction views |
| `user-service` | Python | Manages accounts/auth, **signs the JWTs** other services trust |
| `contacts` | Python | Per-user list of other accounts (for transfers) |
| `ledger-writer` | Java | Validates and **writes** transactions — the command/write side |
| `balance-reader` | Java | Serves cached balance reads from `ledger-db` — a query/read side |
| `transaction-history` | Java | Serves cached transaction-history reads from `ledger-db` — the other query/read side |
| `loadgenerator` | Python/Locust | Synthetic transaction traffic |
| `ledger-db` | PostgreSQL | The transaction ledger of record |
| `accounts-db` | PostgreSQL | User accounts |

**The CQRS split, concretely:** `ledger-writer` is the only service allowed
to append to `ledger-db` — it validates a transaction (balance sufficiency,
account existence) before committing. `balance-reader` and
`transaction-history` never write; they maintain fast, cache-backed read
views derived from the same ledger, so read-heavy traffic (checking your
balance) doesn't contend with write-path validation logic or the ACID
guarantees `ledger-writer` needs. This is the pattern to point to when
explaining *why* someone would split reads from writes instead of one CRUD
service — PostgreSQL's ACID transaction log is what makes `ledger-writer`
trustworthy as a source of truth in the first place (see the `postgresql`
skill for the underlying WAL/MVCC mechanics).

**Auth:** `user-service` signs JWTs on login; `frontend`, `ledger-writer`,
`balance-reader`, and `transaction-history` verify the same token rather
than each service owning its own session/credential store — a shared
verification key distributed as a Kubernetes Secret across the services that
need it (check the repo's `extras/jwt/` setup manifests for the exact
current Secret name/format before scripting against it, rather than
assuming a name here).

**Multi-cluster / fleet-wide config:** the repo documents deploying across
multiple GKE clusters with **Anthos Config Management (ACM)** for
consistent policy and manifest sync — the GitOps-style config-distribution
component of what Google now markets under the broader **GKE Enterprise**
umbrella (ACM's sync engine is often referred to as **Config Sync** in
current docs). If you're citing exact current product boundaries between
"Anthos Config Management" and "Config Sync," verify against
`docs.cloud.google.com/kubernetes-engine/enterprise` — the branding has
shifted more than once and this skill hasn't independently pinned the
current exact scope split.

**Cymbal Bank** is a re-skinned/branded deployment of the same Bank of
Anthos codebase used in some Google demos and workshops — same services,
different theming, not a different architecture.

```bash
git clone https://github.com/GoogleCloudPlatform/bank-of-anthos
cd bank-of-anthos
kubectl apply -f ./extras/jwt/jwt-secret.yaml
kubectl apply -f ./kubernetes-manifests
kubectl get service frontend   # LoadBalancer IP once provisioned
```

## What each app is for, side by side

| | Online Boutique | Bank of Anthos |
|---|---|---|
| Primary lesson | Polyglot gRPC + service mesh traffic management | CQRS + ACID ledger + JWT auth |
| Data layer | In-memory/Redis cart state, no durable ledger | PostgreSQL (`ledger-db`, `accounts-db`), ACID-critical |
| Good for demoing | Gateway API/Ingress, HPA, mesh mTLS/canary, gRPC load balancing | Multi-cluster config sync, read/write service separation, auth patterns |
| Registry | Artifact Registry (`online-boutique-ci` project) | Build your own / GitHub Container Registry per repo instructions — verify current registry path in the repo before assuming Artifact Registry parity with Online Boutique |

Use Online Boutique when the thing you're actually trying to exercise is
networking/mesh/scaling behavior across many small services. Use Bank of
Anthos when it's data-consistency, auth, or multi-cluster config
distribution you want a realistic, runnable example of — don't reach for
Online Boutique's toy `paymentservice`/`emailservice` mocks as a data-model
example; that's not what it's built to teach.

## Reference

- [Skaffold documentation](https://skaffold.dev/docs/)
- [GoogleCloudPlatform/microservices-demo](https://github.com/GoogleCloudPlatform/microservices-demo)
- [GoogleCloudPlatform/bank-of-anthos](https://github.com/GoogleCloudPlatform/bank-of-anthos)
