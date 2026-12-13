# Terraform providers, auth, state, modules, and policy preflight

## Contents
- Provider setup: `google` vs `google-beta`, version pinning
- Authentication: ADC, impersonation, Workload Identity Federation for external CI
- State: GCS backend, native locking, bucket hardening
- Modules: `for_each`, versioning, CFT modules
- Workspaces: what they're for, why the foundation blueprint avoids them
- Policy preflight: `gcloud beta terraform vet` end to end
- Pitfalls

## Provider setup

`google` and `google-beta` are both generated from the same Magic Modules
source and released **in lockstep** (as of this writing both are at `7.40.0`,
current major line v7). Pin both to the same constraint — mismatched
constraints between the two is a self-inflicted schema-drift bug waiting to
happen on any resource that exists in both.

```hcl
terraform {
  required_version = "~> 1.15"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.40"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 7.40"
    }
  }

  backend "gcs" {
    bucket = "acme-prod-tfstate"
    prefix = "networking/shared-vpc"
  }
}

provider "google" {
  project = var.project_id
  region  = "us-central1"
}

# Only needed where a resource or field hasn't graduated to the GA provider yet.
provider "google-beta" {
  project = var.project_id
  region  = "us-central1"
}
```

Use `google-beta` deliberately, not by default: alias it explicitly on the
handful of resources/fields that need it —

```hcl
resource "google_compute_security_policy" "edge" {
  provider = google-beta
  name     = "edge-policy"
  # ... a field that only exists on the beta resource
}
```

— because every `google-beta`-only field is, by definition, still moving. Read
`references/magic-modules-contributing.md` if you need to check whether a
field has since graduated to GA.

## Authentication — no long-lived keys, in this order of preference

1. **Local dev — Application Default Credentials (ADC).**
   ```bash
   gcloud auth application-default login
   ```
   The provider picks this up automatically; nothing in HCL required.

2. **CI or GCP compute — an attached service account.** Cloud Build's default
   SA, a GKE pod under Workload Identity Federation for GKE, or a Compute
   Engine instance's attached SA all produce ADC with no file on disk and no
   secret to rotate. This is the default for anything running *inside* GCP.

3. **Least-privilege local/CI runs — impersonation.** The caller's own
   identity needs `roles/iam.serviceAccountTokenCreator` on the target SA; no
   key material for the target SA ever exists.
   ```hcl
   provider "google" {
     alias                        = "deployer"
     impersonate_service_account  = "terraform-deployer@my-project.iam.gserviceaccount.com"
   }
   ```
   Or via environment variable, no HCL change needed:
   ```bash
   export GOOGLE_IMPERSONATE_SERVICE_ACCOUNT=terraform-deployer@my-project.iam.gserviceaccount.com
   ```

4. **External CI (GitHub Actions, GitLab, etc.) — Workload Identity
   Federation.** Trade a CI-native OIDC token for short-lived GCP credentials.
   Provision the pool once with Terraform:
   ```hcl
   resource "google_iam_workload_identity_pool" "github" {
     workload_identity_pool_id = "github-pool"
     display_name              = "GitHub Actions pool"
   }

   resource "google_iam_workload_identity_pool_provider" "github" {
     workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
     workload_identity_pool_provider_id = "github-provider"
     display_name                       = "GitHub OIDC"
     attribute_mapping = {
       "google.subject"       = "assertion.sub"
       "attribute.repository" = "assertion.repository"
     }
     # Scope this down further with attribute_condition in production, e.g.
     # assertion.repository == "my-org/my-repo"
     oidc {
       issuer_uri = "https://token.actions.githubusercontent.com"
     }
   }

   resource "google_service_account" "deployer" {
     account_id = "terraform-deployer"
   }

   resource "google_service_account_iam_member" "wif_binding" {
     service_account_id = google_service_account.deployer.name
     role                = "roles/iam.workloadIdentityUser"
     member              = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/my-org/my-repo"
   }
   ```
   Then in the GitHub Actions workflow — no `credentials_json` secret, ever:
   ```yaml
   - id: auth
     uses: google-github-actions/auth@v2
     with:
       workload_identity_provider: projects/123456789/locations/global/workloadIdentityPools/github-pool/providers/github-provider
       service_account: terraform-deployer@my-project.iam.gserviceaccount.com
   - uses: hashicorp/setup-terraform@v3
   - run: terraform init && terraform apply -auto-approve
   ```
   Short-lived credentials expire automatically (typically within the hour) —
   nothing to rotate, nothing to revoke if a runner log leaks.

**Never** put a downloaded JSON service-account key in a repo, CI secret
store, or `GOOGLE_CREDENTIALS` env var if any of the above is available. Keys
are the thing WIF and impersonation both exist to eliminate.

## State — GCS backend, native locking, bucket hardening

The backend block from above is enough to get state into GCS. Two things to
get right beyond that:

**Locking is native and on by default** — no extra flag, no side table (unlike
the historical DynamoDB-table pattern some teams still expect from the AWS S3
backend). Terraform writes a `<prefix>/<workspace>.tflock` object using HTTP
conditional-write preconditions; a concurrent run fails fast:

```
Error acquiring the state lock: writing 'gs://acme-prod-tfstate/networking/shared-vpc/default.tflock' failed:
googleapi: Error 412: At least one of the pre-conditions you specified did not hold., conditionNotMet
```

If a run dies mid-apply and leaves a stale lock, confirm nothing is actually
running (check the CI job, not just your terminal) before
`terraform force-unlock LOCK_ID`.

**Harden the bucket** — it holds every managed resource's full attribute set
in plaintext, including generated secrets (initial DB passwords, private
keys):

```hcl
resource "google_storage_bucket" "tfstate" {
  name                        = "acme-prod-tfstate"
  location                    = "US"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  versioning {
    enabled = true
  }

  soft_delete_policy {
    retention_duration_seconds = 604800 # 7 days — undo an accidental overwrite
  }
}
```

**Per-environment state** via partial backend config rather than workspaces
(see below):

```bash
terraform init \
  -backend-config="bucket=acme-${ENV}-tfstate" \
  -backend-config="prefix=networking/shared-vpc"
```

## Modules — `for_each`, versioning, CFT

Prefer `for_each` over `count` for any set of near-identical resources. With
`count`, removing an element shifts every subsequent index and forces a
cascade of destroy/recreate; with `for_each` over a map, only the removed key
is touched.

```hcl
variable "subnets" {
  type = map(object({
    cidr   = string
    region = string
  }))
}

resource "google_compute_subnetwork" "this" {
  for_each      = var.subnets
  name          = each.key
  ip_cidr_range = each.value.cidr
  region        = each.value.region
  network       = google_compute_network.this.id
}
```

The map key becomes part of each resource's identity — renaming a key is a
destroy/recreate, not an in-place rename, because Terraform has no way to know
`"prod-subnet"` and `"prod-subnet-v2"` are "the same" resource under a new
name. `moved` blocks exist for exactly this case if you need a rename without
recreation.

**Pin module sources.** Registry modules take a version constraint; git
sources need an explicit `?ref=`:

```hcl
module "network" {
  source  = "terraform-google-modules/network/google"
  version = "~> 9.0"
  # ...
}

module "internal" {
  source = "git::https://github.com/my-org/tf-modules.git//network?ref=v1.4.2"
}
```

Never track a branch (`?ref=main`) — a module update becomes an invisible
drift source the next time anyone runs `init -upgrade`.

**Cloud Foundation Toolkit (CFT) modules** — the `terraform-google-modules`
GitHub org (project-factory, network, org-policy, kms, and more) — are the
building blocks the foundation blueprint itself is assembled from. Prefer them
over hand-rolled equivalents for common landing-zone patterns; they carry
Google-maintained upgrade guides and are what `terraform-example-foundation`
already pins.

## Workspaces — and why the foundation blueprint doesn't use them

`terraform workspace new/select` multiplexes one configuration across N named
state files. It's a reasonable fit for short-lived, disposable, per-PR or
per-developer sandboxes built from identical config. It's a poor fit for
prod/staging/dev separation, because every workspace shares the same backend
config, the same provider config, and the same `.tf` files — the only thing
that differs is which state file gets read, selected by a command that's one
typo (`terraform workspace select prod` fat-fingered as `terraform apply`
without checking `terraform workspace show` first) away from applying into the
wrong environment.

`terraform-example-foundation` uses **directory-per-stage** plus explicit
`-backend-config`/`.tfvars` per environment instead — the separation is
visible in the file path and the CI pipeline configuration, not hidden behind
implicit workspace state. Prefer that pattern for anything where "applied to
the wrong environment" is a bad day.

## Policy preflight — `gcloud beta terraform vet`

`gcloud beta terraform vet` is a **client-side, free** policy-as-code gate:
it validates a Terraform plan against a policy library *before* `apply` runs,
using the same `terraform-google-conversion` library (a Magic Modules
downstream repo — see `references/magic-modules-contributing.md`) that
converts a plan's resource changes into Cloud Asset Inventory (CAI) format.
The predecessor tool, `terraform-validator`, is now archived in favor of this
`gcloud` command; both wrap the same underlying conversion library.

**Install:**
```bash
gcloud components install terraform-tools
# Debian/Ubuntu apt-managed gcloud installs use the package instead:
# sudo apt-get install google-cloud-sdk-terraform-tools
```

**Generate the plan JSON:**
```bash
terraform init
terraform plan -out=tfplan.binary
terraform show -json tfplan.binary > tfplan.json
```

**Validate against a policy library** (a directory following the
`GoogleCloudPlatform/policy-library` layout — `policies/` for Terraform-based
and CAI-based constraints, `lib/` for the constraint framework):
```bash
gcloud beta terraform vet tfplan.json --policy-library=./policy-library --format=json
```

- **Exit code 0** — no violations.
- **Exit code 2** — one or more violations found; the JSON/text output lists
  each violated constraint and the offending resource address.
- Any other non-zero exit is a tool error (bad policy library, auth failure),
  not a policy violation — don't treat it as "pass."

The command calls live GCP APIs to resolve project ancestry and IAM policy as
part of CAI conversion, so the identity running it needs at minimum
`resourcemanager.projects.get` and `resourcemanager.projects.getIamPolicy` —
budget for that even though it feels like "just a linter."

**Wire it into CI before `apply`**, e.g. as a Cloud Build step:
```yaml
steps:
  - id: plan
    name: hashicorp/terraform:1.15
    script: |
      terraform init
      terraform plan -out=tfplan.binary
      terraform show -json tfplan.binary > tfplan.json

  - id: vet
    name: gcr.io/google.com/cloudsdktool/cloud-sdk:slim
    entrypoint: bash
    args:
      - -c
      - |
        gcloud components install terraform-tools --quiet
        gcloud beta terraform vet tfplan.json --policy-library=./policy-library
        # non-zero exit here fails the build before apply ever runs
```

`terraform-example-foundation` ships with a `policy-library/` directory
already wired into its own Cloud Build pipelines this way — extend that
library rather than bypassing the check when a new resource type trips it.

## Pitfalls

- **State bucket without hardening is a secrets leak waiting to happen.**
  `uniform_bucket_level_access` + `public_access_prevention = "enforced"` are
  not optional.
- **Mismatched `google`/`google-beta` version constraints.** Pin them
  together; they're generated from the same commit.
- **`google-beta`-only resources with no `provider = google-beta` alias**
  simply fail to apply — confusing the first time you hit it, obvious once you
  know to check.
- **Treating `terraform vet`'s non-zero-but-not-2 exit as a pass.** Only exit
  0 is clean; anything else needs a human look.
- **Renaming a `for_each` map key expecting an in-place rename.** It's a
  destroy/recreate unless you add a `moved` block.
- **Tracking a module branch instead of a tag.** `?ref=main` turns
  `terraform init -upgrade` into an unreviewed change.
