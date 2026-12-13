# The foundation blueprint — landing zone stages, hub-and-spoke, adoption

## Contents
- What "the foundation blueprint" is and which repo implements it
- Stage-by-stage: `terraform-example-foundation` (`0-bootstrap` → `5-app-infra`)
- Shared VPC vs hub-and-spoke fork at stage 3
- Bootstrap SA + Cloud Build mechanics
- The app layer: the deprecated 0→7 repo and its current replacement
- Adopting/forking it
- Pitfalls

## What it is

Google publishes the **Enterprise Foundations Blueprint** as architecture
guidance (Cloud Architecture Center); the runnable reference implementation of
that guidance in Terraform is
[`terraform-google-modules/terraform-example-foundation`](https://github.com/terraform-google-modules/terraform-example-foundation).
It shows how the CFT modules referenced in
`references/terraform-providers-and-modules.md` compose into an actual
org-level landing zone: folders, org policy, Shared VPC or hub-and-spoke
networking, KMS, centralized logging, and a CI/CD pipeline that deploys each
layer on top of the last.

Treat it as a **reference to fork and adapt**, not a library to depend on
directly — you're expected to copy it into your own repo(s), rename resources
to match your naming convention, and fill in your own org ID, billing account,
and folder structure.

## Stage-by-stage (`terraform-example-foundation`, current repo)

| Stage | Purpose | Run by |
|---|---|---|
| `0-bootstrap` | Bootstraps an existing GCP **organization**: seed project, the Terraform CI/CD service account(s), a GCS state bucket per later stage, and the CI/CD pipeline (Cloud Build by default) that will run every subsequent stage. | **Manual, once** — this is the only stage a human runs directly. |
| `1-org` | Common and network **folders**; org-level logging sink; org-level KMS "secrets" project; baseline org policies (constraints applied at the org/folder level). | CI (plan on PR, apply on merge) |
| `2-environments` | Per-environment folders (`development`, `nonproduction`, `production`) each with their own KMS and secrets projects. | CI |
| `3-networks-svpc` **or** `3-networks-hub-and-spoke` | Networking per environment — see the comparison below. Firewall policies (hierarchical), Cloud NAT, DNS hub/peering. | CI |
| `4-projects` | Service projects attached to the Shared VPC, organized by business unit and environment; scaffolds each service project's own app-infra CI/CD pipeline. | CI |
| `5-app-infra` | A sample application (Compute Engine instances) deployed through the pipeline stage 4 built, to prove the whole chain end to end. | CI |

Every non-bootstrap stage is its own Terraform root module with its **own**
state bucket and its **own** Cloud Build trigger, wired so a merge to that
stage's branch/repo runs `plan` on the PR and `apply` on merge — the same
pattern you'd want for any multi-stage platform pipeline, foundation or not.
The repo ships alternate setup docs for other CI/CD backends (GitLab,
HCP Terraform/Terraform Cloud) alongside the Cloud Build default — check the
repo's `README-*.md` variants for the one matching your CI/CD choice before
assuming Cloud Build is mandatory.

### Shared VPC vs hub-and-spoke (stage 3 fork)

| | `3-networks-svpc` (Shared VPC) | `3-networks-hub-and-spoke` |
|---|---|---|
| Topology | One host project's VPC shared into service projects | A central transit VPC (hub) peered/connected to spoke VPCs |
| Good default when | You want the simplest working setup and a single routing domain is fine | You need independently administered spokes, are modeling an on-prem-style network topology, or need to fan out multiple interconnects/spokes from a central transit point |
| Operational model | One network team owns the host project; service teams get subnets | Each spoke can be owned more independently; hub owns transit/firewall/NVA concerns |

Pick Shared VPC unless you have a specific reason (multiple network domains,
an existing hub-and-spoke on-prem topology you're extending, per-spoke
administrative boundaries) to reach for hub-and-spoke — it's more moving
parts for the same end capability in most orgs.

### Bootstrap SA and Cloud Build mechanics

Stage `0-bootstrap` creates a Terraform service account with **org-broad**
permissions (it has to — it's what creates the folders, sets org policy, and
provisions every later stage's CI SA). That breadth is exactly why it should
be used **interactively, once**, to stand up the pipeline, then handed off:
every later stage runs under its **own**, narrower CI service account scoped
to only what that stage manages (e.g. the `3-networks-*` stage's SA doesn't
need IAM-at-org permissions). Guard the bootstrap SA's key/impersonation
rights accordingly — treat it like a root credential, because functionally it
is one during the bootstrap window.

Each stage's Cloud Build trigger typically looks like:

```yaml
# cloudbuild-tf-plan.yaml (illustrative — the real repo's triggers are more complete)
steps:
  - id: 'tf-init'
    name: 'hashicorp/terraform:1.15'
    args: ['init']
  - id: 'tf-plan'
    name: 'hashicorp/terraform:1.15'
    args: ['plan', '-input=false', '-out=tfplan.binary']
  - id: 'tf-show'
    name: 'hashicorp/terraform:1.15'
    args: ['show', '-json', 'tfplan.binary']
    # piped to tfplan.json, then gcloud beta terraform vet against
    # this stage's policy-library, per references/terraform-providers-and-modules.md
```

apply-on-merge triggers follow the same shape with `terraform apply` gated
behind the PR being merged, not re-planned blind.

## Adopting/forking it

1. **Fork, don't clone-and-push-upstream.** You'll be committing your own
   org ID, folder IDs, and naming convention — this needs to live in a repo
   you own.
2. Fill in each stage's `terraform.tfvars` (org ID, billing account, folder
   display names, environment list) before running anything.
3. Run `0-bootstrap` by hand, once, from a workstation with sufficiently
   broad org-level permissions (Organization Admin during bootstrap only —
   drop that role afterward).
4. Everything from `1-org` onward runs through the CI/CD pipeline stage 0
   created. Don't hand-apply later stages "just this once" — that's exactly
   the drift the pipeline exists to prevent.
5. Extend the shipped `policy-library/` with your own constraints rather than
   disabling the `gcloud beta terraform vet` gate when a new resource type
   trips it.

## The app layer: a deprecated repo and its replacement

The commonly-cited "0-bootstrap → 7-app-build-deploy" staging — the exact
phrase behind a lot of tutorials and internal wikis — comes from
**`terraform-example-foundation-app`**, which deploys the Bank of Anthos demo
on top of the foundation. **That repo is now deprecated.** Its historical
stage list, for context if you land on an old tutorial referencing it:

| Stage | Purpose |
|---|---|
| `0-bootstrap` → `2-environments` | Shared with the foundation repo directly |
| `3-networks-extension` | Adds Bank-of-Anthos-specific subnets, secondary ranges, firewall rules |
| `4-projects` | Service projects + CI/CD pipeline infrastructure for the app |
| `5-infrastructure` | GKE clusters, Cloud SQL, KMS, and supporting resources |
| `6-anthos-install` | Anthos Config Management + Service Mesh install (manual step) |
| `7-app-build-deploy` | Cloud Build pipelines with security scanning + attestation, deploying Bank of Anthos |

The current replacement is
**[`terraform-google-enterprise-application`](https://github.com/GoogleCloudPlatform/terraform-google-enterprise-application)**,
which explicitly adopts the practices of the Enterprise Foundation blueprint
and is meant to be deployed **after** `terraform-example-foundation`'s
`0-bootstrap` → `2-environments` stages are in place:

| Stage | Purpose |
|---|---|
| `1-bootstrap` | Establishes the app blueprint's three initial pipelines (multitenant, application-factory, fleet-scope) in a single project |
| `2-multitenant` | Per-environment multitenant resources across development/nonproduction/production folders |
| `3-fleet-scope` | Per-environment GKE **Fleet** resources; manages cluster namespaces via team scopes |
| `4-app-factory` | Application-specific projects in common and per-environment folders |
| `5-appinfra` | Application infrastructure: databases, Cloud Build triggers, CI/CD pipelines |
| `6-appsource` | Application source repos with sample configuration and deployments |

Important precision: **`terraform-google-enterprise-application` is not built
on Config Connector.** It uses GKE Fleets, Config Sync, Cloud Service Mesh,
Policy Controller, and Cloud Deploy. If you want app-adjacent GCP resources
(a topic, a database) reconciled by KCC alongside this blueprint's app
manifests, that's an integration you add — see
`references/terraform-vs-kcc.md` for the pattern.

## Pitfalls

- **Scaffolding new work from `terraform-example-foundation-app`.** It's
  archived. Start from `terraform-google-enterprise-application` instead.
- **Treating the bootstrap SA as a normal CI identity.** It's org-broad by
  necessity; use it interactively for stage 0, then rely on the narrower
  per-stage SAs it provisions for everything after.
- **Skipping stages or reordering them.** Each stage's Terraform assumes the
  prior stage's outputs (folder IDs, network self-links, KMS key rings)
  already exist — this isn't a "pick and choose" catalog, it's a dependency
  chain.
- **Assuming hub-and-spoke is "more enterprise" and therefore correct.**
  Shared VPC is the simpler default; only fork to hub-and-spoke for a
  concrete topological reason.
- **Bypassing the shipped `policy-library/`** instead of extending it when a
  legitimate new resource trips `gcloud beta terraform vet` — the gate is
  there on purpose; see `references/terraform-providers-and-modules.md`.
