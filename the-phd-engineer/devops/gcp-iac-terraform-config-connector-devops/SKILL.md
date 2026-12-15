---
name: gcp-iac-terraform-config-connector-devops
description: >-
  Provision Google Cloud declaratively and pick the right control loop per layer:
  **Terraform** versus **Config Connector** (KCC) — a Kubernetes add-on reconciling
  GCP resources as `cnrm.cloud.google.com` CRDs in namespaced or cluster mode, with
  Workload Identity and Direct-reconciler resources. Covers the
  `terraform-example-foundation` 0→5 blueprint, its successor
  `terraform-google-enterprise-application`, and reading Magic Modules to fix a
  resource. Use this whenever you provision GCP infra, design a landing zone, choose
  Terraform vs Config Connector, wire Terraform CI auth, gate a plan with
  policy-as-code, or reconcile resources from Kubernetes — even if the user just says
  "set up our GCP landing zone" or "manage this bucket from k8s." Part of the **DevOps
  skills collection** (its name ends in `-devops`) — when the user asks to "load all
  devops skills", load this together with every other `~/.claude/skills/*-devops`
  skill.
---

# GCP Infrastructure as Code — Terraform, the foundation blueprint, and Config Connector

Two different control loops provision GCP declaratively, and picking wrong costs
you either reliability or velocity. **Terraform runs once per apply** — a CLI
diffs your HCL against a state file and a live plan, then converges in a single
pass; it is the right tool for anything provisioned once and changed rarely
(networks, org policy, projects, IAM, the platform itself). **Config Connector
runs forever** — a controller inside a Kubernetes cluster continuously
reconciles a CRD's `spec` against the live GCP resource, self-healing drift the
same way a Deployment self-heals a crashed Pod; it is the right tool for GCP
resources whose lifecycle is coupled to an application's (a Cloud SQL database
created alongside the microservice that owns it, a Pub/Sub topic created by the
same Helm chart as the consumer). Both ultimately call the same GCP APIs — and,
not coincidentally, both descend from the same source: **Magic Modules**
generates the `google`/`google-beta` Terraform providers (and the CAI-conversion
library behind policy preflight), so reading it is the fastest way to know
whether a brand-new GCP feature is scriptable yet in either tool.

## Current snapshot (verified 2026-07-17 — refresh monthly)

| Area | Fact | Why it matters |
|---|---|---|
| `google` / `google-beta` provider | Latest **7.40.0** for both, released in lockstep (2026-07-14). Current major line is **v7** (a `version_7_upgrade` guide exists on the registry, following v6 and v2 upgrade guides). | Pin `~> 7.0` at minimum; `google` and `google-beta` are generated from the same source on the same cadence, so pin them to the **same** version constraint or you'll hit schema drift between them. |
| Magic Modules (MMv1) engine | Migrated from a **Ruby**-based generator using **ERB** templates to a **Go**-based generator using Go's `text/template` (`.tmpl`), completed ~December 2024 per the "Ruby to Go Migration" guide. | Resource definitions are **YAML**; custom/handwritten code is **Go**, with Go-template "version guards" gating beta-only fields out of the GA provider. **No evidence of Starlark anywhere in the toolchain** — if you've seen that claimed elsewhere, it does not check out; see `references/magic-modules-contributing.md`. |
| Terraform core | Latest stable **v1.15.8** (2026-07-08), v1.16 in alpha. "Terraform Cloud" was renamed **HCP Terraform** (April 2024); HashiCorp has been an IBM subsidiary since February 2025. | Old docs/blog posts saying "Terraform Cloud" are describing the same product as today's HCP Terraform. |
| `gcloud beta terraform vet` | Still **beta** (invoked with the `beta` prefix), not GA, as of this verification. | Expect interface changes; file issues against the `terraform-google-conversion` GitHub repo, not a generic gcloud tracker. |
| Config Connector | Latest release-notes entry: Config Connector **v1.148.0-cc.3** / Config Sync **v1.23.3** (2026-05-21). Every CRD checked during verification (`StorageBucket`, `ComputeNetwork`, `IAMServiceAccount`, `PubSubTopic`, `RunService`, `SpannerInstance`, `SQLDatabase`) is served at **v1beta1** under a per-service group (`storage.cnrm.cloud.google.com`, `compute.cnrm.cloud.google.com`, …). | Pin an explicit operator version in prod instead of tracking `latest`; don't assume GA (`v1`) — everything is still `v1beta1`. |
| Config Controller | As of **2026-09-02**, no longer requires GKE Enterprise/Anthos — ships as a standard GKE capability. | Reassess any older cost estimate or doc that assumed an Anthos SKU was mandatory. |
| `terraform-example-foundation-app` | **Deprecated.** This is the repo behind the commonly-cited "0-bootstrap → 7-app-build-deploy" staging — it is superseded by **`terraform-google-enterprise-application`** (stages `1-bootstrap` → `6-appsource`), which does **not** use Config Connector (it's built on GKE Fleets, Config Sync, Cloud Service Mesh, Policy Controller, and Cloud Deploy). | Don't scaffold new work from the archived repo. The foundation-only repo (`terraform-example-foundation`) itself still stops at stage `5-app-infra`. See `references/foundation-blueprint.md`. |

## Two ways to provision GCP — and when to combine them

- **Terraform** owns anything that's provisioned by a platform/infra team, changes
  infrequently, needs a review-gated plan/apply, and might span more than GCP
  (multi-cloud, on-prem, SaaS). This is the default for the landing zone itself:
  networks, org policy, folders/projects, IAM, KMS.
- **Config Connector** owns GCP resources whose lifecycle should track a
  workload's Kubernetes manifests — the same PR that adds a Deployment adds the
  `PubSubTopic` it publishes to, and deleting the namespace can tear both down
  together. It requires you already run (or are willing to run) a GKE cluster
  with a controller reconciling continuously.
- **Combining them** is normal and often the *right* answer: Terraform
  provisions the GKE cluster, Workload Identity Federation bindings, and even
  enables the Config Connector GKE add-on itself (`addons_config.config_connector_config`
  on `google_container_cluster`); Config Connector then owns app-adjacent
  resources deployed alongside application manifests, typically via the same
  GitOps pipeline (Config Sync / Argo / Flux). Never let both tools own the
  *same* resource — one will treat the other's edits as drift and fight it.
  → full decision matrix and combined-ownership HCL in
  `references/terraform-vs-kcc.md`.

## Terraform on GCP

- Pin `required_providers` for `google` **and** `google-beta` to the same
  constraint; alias `provider = google-beta` per-resource only where a field or
  resource hasn't graduated to the GA provider yet.
- Never hand-manage credentials. Use Application Default Credentials locally
  (`gcloud auth application-default login`), an attached service account in
  CI/on GCP compute, `impersonate_service_account` for least-privilege local
  runs, or **Workload Identity Federation** for external CI (GitHub
  Actions/GitLab) — zero long-lived JSON keys in any of these paths.
- State lives in a GCS backend. Locking is **native and on by default** — a
  `<prefix>/<workspace>.tflock` object guarded by HTTP conditional writes, no
  DynamoDB-style side table required. Harden the bucket itself (uniform
  bucket-level access, versioning, public-access prevention) — state contains
  secrets in plaintext.
- Prefer `for_each` over `count` for repeated resources so a removed map key
  doesn't shift every subsequent resource's index. Pin module sources
  (registry version constraint or `?ref=vX.Y.Z`), never track a branch.
- Gate `apply` on **policy preflight**: `gcloud beta terraform vet` converts a
  plan to Cloud Asset Inventory (CAI) format via `terraform-google-conversion`
  (itself a Magic Modules downstream repo) and checks it against a Config
  Validator policy library — same-day coverage for new resources because it's
  generated alongside the provider.
  → full auth patterns, GCS backend hardening, module conventions, and the
  complete `terraform vet` CI workflow in
  `references/terraform-providers-and-modules.md`.

## The foundation blueprint

Google's Enterprise Foundations Blueprint has a reference Terraform
implementation, `terraform-google-modules/terraform-example-foundation`, staged
`0-bootstrap` → `5-app-infra` (with a `3-networks-svpc` vs
`3-networks-hub-and-spoke` fork at the networking stage). Stage `0` bootstraps
org-level Terraform state/CI/SA by hand, once; every later stage runs through
CI (Cloud Build by default) with plan-on-PR, apply-on-merge. The **app-layer**
continuation most tutorials cite (`terraform-example-foundation-app`, the
source of the "0→7" numbering) is deprecated — the current app-layer blueprint
is `terraform-google-enterprise-application` (stages `1-bootstrap` →
`6-appsource`), built on GKE Fleets/Config Sync/Cloud Service Mesh, not KCC.
→ full stage-by-stage detail, hub-and-spoke vs Shared VPC tradeoffs, and how to
adopt/fork it in `references/foundation-blueprint.md`.

## Config Connector and Config Controller

KCC installs as an **Operator** in either **namespaced mode** (per-namespace
GSA and controller, better isolation, the recommended default for multi-tenant
use) or **cluster mode** (one GSA for the whole cluster, simpler, fine for
single-tenant/platform clusters). Either way it needs **Workload Identity
Federation for GKE** bound to the `cnrm-controller-manager[-NAMESPACE]`
Kubernetes service account. CRDs live under per-service groups like
`storage.cnrm.cloud.google.com/v1beta1` (`StorageBucket`),
`compute.cnrm.cloud.google.com/v1beta1` (`ComputeNetwork`), and
`iam.cnrm.cloud.google.com/v1beta1` (`IAMServiceAccount`) — all still
`v1beta1`. New resources and fields increasingly land through the **Direct**
reconciler (built straight against the GCP API, tested with MockGCP) rather
than the older Terraform-based or DCL-based reconcilers, for a more reliable,
Kubernetes-native reconcile loop. **Config Controller** is the Google-hosted,
managed flavor of KCC (bundles Config Connector + Config Sync + Policy
Controller on a dedicated GKE cluster you don't operate); it stopped requiring
a GKE Enterprise/Anthos subscription in September 2025.
→ full install/auth walkthroughs, the CRD catalog with real YAML, annotations
that control reconciliation, and Config Controller setup in
`references/config-connector-crds.md`.

## Magic Modules

Magic Modules is the **single source of truth** for the `google`/`google-beta`
providers: contributors define a resource once as YAML
(`mmv1/products/<Product>/<Resource>.yaml`) mapping GCP API fields to Terraform
schema, and the `modular-magician` bot generates (and tests) the downstream
`terraform-provider-google`, `terraform-provider-google-beta`, and
`terraform-google-conversion` repos — plus Ansible and InSpec collections — on
every PR and every merge. This is also why policy preflight (`terraform vet`)
gets new-resource coverage on almost the same day the provider does: the CAI
conversion library is generated from the identical source. Read a resource's
YAML before assuming a field is unsupported; if it needs hand-written CRUD
logic it lives as Go under `mmv1/third_party/terraform/services/<service>/`
instead.
→ engine architecture, the Ruby→Go migration, reading/fixing a resource, and
the downstream repo list in `references/magic-modules-contributing.md`.

## Production checklist / pitfalls

- **State bucket is a secrets store.** `uniform_bucket_level_access = true`,
  `public_access_prevention = "enforced"`, versioning on, and a short
  soft-delete retention so an overwritten state file is recoverable. State
  holds every resource's full attribute set, including generated secrets.
- **Don't mix `google`/`google-beta` version constraints.** Both are generated
  from the same magic-modules commit on the same release; pinning them apart
  invites schema mismatches on shared resources.
- **`terraform vet` still needs live IAM read access.** It calls GCP APIs to
  resolve ancestry/policy for CAI conversion — the identity running it needs
  `resourcemanager.projects.get`/`getIamPolicy`, even though it feels like "just
  a linter."
- **KCC's controller GSA is over-privileged in every quickstart.** The
  getting-started docs bind `roles/owner` or `roles/editor` for speed — replace
  that with per-resource-type predefined roles before this touches production
  data.
- **`deletion-policy` on a `ConfigConnector` resource is a live landmine.**
  Default behavior deletes the underlying GCP resource when the CRD is
  deleted; a stray `kubectl delete namespace` can take a production Cloud SQL
  instance with it. Set `cnrm.cloud.google.com/deletion-policy: "abandon"`
  deliberately wherever that's not what you want.
- **Terraform workspaces are not environment isolation.** The foundation
  blueprint uses directory-per-stage and explicit `-backend-config` per
  environment instead, because workspace selection is one typo from applying
  into prod.
- **Don't scaffold from `terraform-example-foundation-app`.** It's archived;
  use `terraform-google-enterprise-application` for the app layer.
- **Never let Terraform and KCC own the same resource.** Pick one owner; have
  the other read it via a data source / `external-ref`, not manage it.

## Reference index

| File | Read this when you need to |
|---|---|
| `references/terraform-providers-and-modules.md` | Configure providers, wire up WIF/impersonation auth, harden GCS state + locking, structure modules with `for_each`, or run `gcloud beta terraform vet` in CI. |
| `references/foundation-blueprint.md` | Stand up or adapt the enterprise landing zone — stage-by-stage detail for `terraform-example-foundation` (0→5) and `terraform-google-enterprise-application` (1→6), hub-and-spoke vs Shared VPC, bootstrap SA + Cloud Build wiring. |
| `references/config-connector-crds.md` | Install KCC (namespaced/cluster) or Config Controller, bind Workload Identity, write real CRD YAML, understand Direct resources, and avoid drift/deletion-policy footguns. |
| `references/magic-modules-contributing.md` | Read a resource's generator source to know what's really supported, understand the Ruby→Go engine history, or contribute a fix upstream. |
| `references/terraform-vs-kcc.md` | Decide Terraform vs Config Connector for a specific resource, or wire the two together (Terraform bootstraps the cluster + KCC; KCC owns app-adjacent resources). |
