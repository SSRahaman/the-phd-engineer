# Org Policy and policy-as-code: from Forseti to terraform vet + Policy Controller

Deep dive on: managed and custom Org Policy constraints, the `policy-library`
Constraint Framework bundles (public-IAM-member, world-open-firewall,
SQL-world-readable, CMEK-rotation), `gcloud beta terraform vet` as a CI/CD preflight
gate, and Policy Controller for live Kubernetes/Config-Connector admission control.

## Contents
- [Two layers, two threat models](#two-layers-two-threat-models)
- [Managed Org Policy constraints](#managed-org-policy-constraints)
- [Custom Org Policy constraints](#custom-org-policy-constraints)
- [Forseti's retirement and what replaced it](#forsetis-retirement-and-what-replaced-it)
- [The policy-library constraint bundles](#the-policy-library-constraint-bundles)
- [gcloud beta terraform vet — CI/CD preflight](#gcloud-beta-terraform-vet--cicd-preflight)
- [Policy Controller — live admission control](#policy-controller--live-admission-control)
- [Which tool for which job](#which-tool-for-which-job)
- [Pitfalls](#pitfalls)

## Two layers, two threat models

**Org Policy** is evaluated by Resource Manager itself, inline with the resource
API call, before the underlying service ever sees the request. A `DENY` org policy
constraint cannot be bypassed by any IAM role short of `orgpolicy.policyAdmin` (the
permission to change the *policy itself*) — not Owner, not Editor. It is the right
tool for "this must be structurally impossible," and it costs nothing beyond the
policy definition — no pipeline to maintain, no cluster to run.

**Policy-as-code** (the Constraint Framework / Rego lineage that includes
`policy-library`, `gcloud beta terraform vet`, and Policy Controller) is enforced by
tooling *you* wired in. Skip the CI step, or don't install the admission webhook on a
cluster, and nothing stops the change — a console click or a raw `gcloud`/`kubectl`
call sails through. Its advantage over Org Policy is expressiveness: Rego constraints
can encode business logic Org Policy's CEL can't (cross-resource checks, bundle-wide
compliance scoring, checks against resources Org Policy doesn't model at all), and
`terraform vet` catches problems at plan-time, before `apply`, which Org Policy
cannot do (Org Policy only sees the actual API call).

Use both. Org Policy for the non-negotiables; policy-as-code for the much longer tail
of "should be caught before it merges" and "should be visible on a live cluster."

## Managed Org Policy constraints

Google ships several hundred predefined constraints across services. List what's
enforceable and what's currently set:

```bash
gcloud org-policies list --organization=ORG_ID --show-unset   # currently-set policies + every available constraint
gcloud org-policies describe iam.disableServiceAccountKeyCreation --organization=ORG_ID
```

(`--show-unset` matters — without it, `list` only shows constraints that already have
a policy set on that resource, not the full catalog of what's available.)

Security-relevant ones worth knowing by name (verify current behavior against
`docs.cloud.google.com/organization-policy/reference/org-policy-constraints` before
enforcing at the org root — some are boolean, some are list-based `allow`/`deny`, and
getting that wrong org-wide is a bad day):

| Constraint | What it blocks |
|---|---|
| `iam.disableServiceAccountKeyCreation` | New SA JSON keys anywhere in scope |
| `iam.disableServiceAccountKeyUpload` | Uploading a user-supplied public key onto an SA |
| `iam.allowedPolicyMemberDomains` | Granting IAM to identities outside listed domains (blocks `allUsers`/`allAuthenticatedUsers` and personal Gmail accounts as a side effect) |
| `sql.restrictPublicIp` | Cloud SQL instances with a public IP |
| `compute.vmExternalIpAccess` | VMs with external IPs (allowlist model) |
| `storage.publicAccessPrevention` | Public ACLs/IAM on Cloud Storage buckets |
| `iam.automaticIamGrantsForDefaultServiceAccounts` | The legacy auto-grant of `roles/editor` to new default SAs |

Boolean constraints have an `enable-enforce`/`disable-enforce` shorthand, but — verified
against the installed SDK — that shorthand lives under the older
`gcloud resource-manager org-policies` command group, not the newer `gcloud
org-policies` group used elsewhere on this page; mixing the two groups works but reads
inconsistently, so most teams standardize on the full YAML + `set-policy` form for
everything. All constraints support `dryRunSpec` —
**dry-run only writes to a violations log, it does not block anything** — verify
you've flipped to the enforcing `spec` (not left it in `dryRunSpec`) before assuming a
constraint is live:

```bash
gcloud org-policies set-policy policy.yaml --update-mask=dryRunSpec   # observe only
gcloud org-policies set-policy policy.yaml --update-mask=spec         # actually enforce
```

## Custom Org Policy constraints

When a managed constraint doesn't cover your case, define one in CEL against a
specific resource's `CREATE`/`UPDATE` methods (custom constraints do **not** support
`DELETE` — plan around that):

```yaml
name: organizations/ORGANIZATION_ID/customConstraints/custom.disableGkeAutoUpgrade
resourceTypes: container.googleapis.com/NodePool
methodTypes:
  - CREATE
  - UPDATE
condition: "resource.management.autoUpgrade == false"
actionType: ALLOW
displayName: Disable GKE auto upgrade
description: "Only allow NodePool resources with AutoUpgrade disabled."
```

```bash
gcloud org-policies set-custom-constraint customconstraint.yaml
gcloud org-policies set-policy policy.yaml --update-mask=spec   # enforce it
gcloud org-policies list-custom-constraints --organization=ORG_ID
gcloud org-policies delete-custom-constraint custom.disableGkeAutoUpgrade --organization=ORG_ID
```

Field limits worth knowing before you author one: `condition` is capped at 1000
characters of CEL (complex multi-clause logic often won't fit — fall back to Policy
Controller/Rego for those), `displayName` at 200 characters, `description` at 2000.
**Not every resource/method supports custom constraints** — the set of
`resourceTypes` you can target is service-specific and growing; check the
per-service custom-constraints doc (e.g.
`docs.cloud.google.com/iam/docs/org-policy-custom-constraints` for IAM-specific
resources) before assuming a resource type works — don't guess a `resourceTypes`
string from a REST API name and expect it to be supported.

## Forseti's retirement and what replaced it

`forseti-security/forseti-security` was archived by Google in January 2025 (confirmed
via the GitHub API: `archived: true`) — read-only, no further updates, no Google
support. Google's stated rationale was that native GCP security features had closed
most of the gaps Forseti's Scanner/Enforcer modules used to fill.

What didn't die is Forseti's **Constraint Framework** — the Rego-based
"constraint template + constraint" model for expressing a policy once and evaluating
it against many resources. That model now lives in two independently-maintained
tools that both consume the same shape of constraint:

- `gcloud beta terraform vet` — evaluates a **Terraform plan** before `apply`.
- **Policy Controller** — evaluates **live Kubernetes/Config-Connector objects** at
  admission time (and Kubernetes objects only — see below).

Both can be fed constraints sourced from the `GoogleCloudPlatform/policy-library`
repository.

## The policy-library constraint bundles

**Important accuracy note, verified this session via the GitHub API:**
`GoogleCloudPlatform/policy-library` itself shows `archived: true` (last functional
commit mid-2024) — it is *frozen*, not actively maintained, even though the
*current* official `docs.cloud.google.com/docs/terraform/policy-validation` pages
still instruct you to `git clone` it as the constraint source for `terraform vet`.
Treat the clone as a starting point you fork into a repo your org owns and patches
itself — don't expect upstream security fixes to the Rego.

Repo layout: `policies/templates/` holds constraint *template* definitions (the
reusable Rego logic + a `ConstraintTemplate`-shaped YAML), `policies/constraints/`
holds the actual deployed constraints per bundle, `samples/` has example constraints
for every template. Initialize a local copy with `kpt`:

```bash
export BUNDLE=cis-v1.1   # or forseti-security, cft-scorecard, gke-hardening, healthcare-baseline
kpt pkg get https://github.com/GoogleCloudPlatform/policy-library.git ./policy-library
kpt fn source policy-library/samples/ | \
  kpt fn eval - --image gcr.io/config-validator/get-policy-bundle:latest -- bundle=$BUNDLE | \
  kpt fn sink policy-library/policies/constraints/$BUNDLE
```

**Exact constraint template names, verified against the live repo** — these are more
specific than generic descriptions you may see elsewhere, so use these exact names
when authoring or looking up a constraint:

| Concern | Template file | Constraint kind | Sample constraint |
|---|---|---|---|
| Public IAM members (deny `allUsers`/`allAuthenticatedUsers`) | `gcp_iam_allowed_bindings.yaml` | `GCPIAMAllowedBindingsConstraintV3` | `iam_deny_public.yaml`, `deny_allusers.yaml` |
| World-open firewall rules | `gcp_restricted_firewall_rules_v1.yaml` | `GCPRestrictedFirewallRulesConstraintV1` | `restrict_fw_rules_world_open.yaml`, `restrict_fw_rules_ssh_world_open.yaml`, `restrict_fw_rules_rdp_world_open.yaml` |
| SQL instances readable from the world | `gcp_sql_world_readable_v1.yaml` | `GCPSQLWorldReadableConstraintV1` | `sql_world_readable.yaml` |
| SQL instances with a public IP | `gcp_sql_public_ip_v1.yaml` | `GCPSQLPublicIpConstraintV1` | `sql_public_ip.yaml` |
| CMEK rotation period | `gcp_cmek_rotation_v1.yaml` | `GCPCMEKRotationConstraintV1` | `cmek_rotation.yaml`, `cmek_rotation_100_days.yaml` |

If you've seen these referred to elsewhere by paraphrased names like
`denylist_public_users`, `restrict-firewall-rule-world-open`, `sql-world-readable`, or
`cmek_rotation_one_hundred_days` — those are descriptive shorthand, not the actual
file/kind names in the current repo; use the table above when writing config that
has to actually resolve.

The firewall template supports a **denylist mode**: instead of allowlisting safe
configurations, it flags any rule that *matches* the parameters you pass (e.g., "flag
anything with `0.0.0.0/0` in `sourceRanges`"), which is usually the more tractable way
to express "nothing world-open" across a large, varied firewall rule set.

## gcloud beta terraform vet — CI/CD preflight

Replaces the now-archived standalone `terraform-validator` Go binary (also confirmed
`archived: true` via the GitHub API); ships under the `beta` component
(`gcloud components install beta`) and is documented as **Preview / Pre-GA**, so
pin the `gcloud` SDK version in CI rather than tracking `latest` blindly.

```bash
terraform plan -out=tfplan.tfplan
terraform show -json ./tfplan.tfplan > ./tfplan.json

gcloud beta terraform vet ./tfplan.json \
  --policy-library=./policy-library \
  --project=my-project \
  --format=json
```

Exit codes are the integration point: `0` = no violations, `2` = violations found.
Wire it as a Cloud Build step that gates `terraform apply`:

```yaml
steps:
  - id: plan
    name: hashicorp/terraform
    args: ['plan', '-out=tfplan.tfplan']
  - id: show
    name: hashicorp/terraform
    entrypoint: sh
    args: ['-c', 'terraform show -json tfplan.tfplan > tfplan.json']
  - id: vet
    name: gcr.io/google.com/cloudsdktool/cloud-sdk
    entrypoint: bash
    args:
      - -c
      - |
        gcloud beta terraform vet tfplan.json --policy-library=policy-library --format=json
        if [ $? -eq 2 ]; then echo "Policy violations found"; exit 1; fi
  - id: apply
    name: hashicorp/terraform
    args: ['apply', 'tfplan.tfplan']
    waitFor: ['vet']
```

Constraints can be **Terraform-based** (evaluate the plan's resource-change data
directly) or **CAI-based** (the plan is first converted to Cloud Asset Inventory
asset shape via `terraform-google-conversion`, then evaluated) — the
`policy-library` bundles above are written against the CAI shape, which is why
`terraform vet` needs project context (`--project`) to build accurate resource
ancestry even for a plan that hasn't been applied yet.

## Policy Controller — live admission control

Policy Controller is Google's packaging of the open-source **OPA Gatekeeper**
project, fully integrated with GKE fleets. As of a September 2025 Anthos-to-GKE
consolidation (corroborated by multiple current sources — reconfirm against the live
GKE pricing page before budgeting), Policy Controller, Config Sync, Fleet APIs, and
Connect Gateway moved into **standard GKE at no extra license cost** — you no longer
need a separate GKE Enterprise/Anthos subscription just to run it.

```bash
gcloud container fleet policycontroller enable --memberships=my-cluster
gcloud container fleet policycontroller describe --memberships=my-cluster
```

A healthy install reports `policycontroller: state: ACTIVE` in the describe output.
Apply a pre-built policy bundle (e.g., a CIS Kubernetes Benchmark bundle):

```bash
gcloud container fleet policycontroller content bundles set cis-k8s-v1.5.1 \
  --exempted-namespaces=kube-system,gatekeeper-system
```

Or drive it declaratively via a fleet-default member config:

```yaml
# fleet-default.yaml
policyControllerHubConfig:
  installSpec: INSTALL_SPEC_ENABLED
  policyContent:
    bundles:
      cis-k8s-v1.5.1:
        exemptedNamespaces:
          - kube-system
```
```bash
gcloud container fleet policycontroller enable --fleet-default-member-config=fleet-default.yaml
```

...or in Terraform, via `google_gke_hub_feature_membership`:

```hcl
resource "google_gke_hub_feature_membership" "policy_controller" {
  membership = google_gke_hub_membership.membership.membership_id
  feature    = "policycontroller"
  location   = "global"
  policycontroller {
    policy_controller_hub_config {
      install_spec = "INSTALL_SPEC_ENABLED"
      policy_content {
        bundles {
          bundle = "pss-baseline-v2022"
        }
        template_library {
          installation = "ALL"
        }
      }
    }
  }
}
```

Pick **one** method (console, gcloud, Terraform) and stick with it per cluster —
mixing methods to apply bundles is documented as a source of configuration errors.

Policy Controller runs in two modes: **audit** (report violations of existing
objects on a timer, visible via `kubectl get constraints` or the fleet dashboard) and
**admission control** (the Gatekeeper validating webhook rejects a non-compliant
`kubectl apply`/`create` synchronously).

**What it does and doesn't see.** Policy Controller natively evaluates Kubernetes API
objects. If you manage GCP resources as Kubernetes custom resources via **Config
Connector**, Policy Controller's webhook sees them like any other K8s object and can
block a non-compliant one at admission time. A GCP resource created directly (a
`gcloud storage buckets create`, a console click, a plain Terraform apply with the
`google` provider instead of Config Connector) is invisible to the live admission
webhook — to audit *those* against the same constraints you export them via **Cloud
Asset Inventory** and run an offline validation pass with the `gatekeeper` KRM
function, which is a batch/CI-time check, not live enforcement.

## Which tool for which job

| Need | Tool |
|---|---|
| A rule that must be impossible to violate, period, regardless of tooling | Org Policy (managed or custom constraint) |
| Catch a Terraform-authored misconfiguration before `apply` | `gcloud beta terraform vet` + `policy-library` |
| Live, continuously-enforced guardrails on a Kubernetes/Config-Connector cluster | Policy Controller |
| Audit pre-existing GCP resources not managed via Config Connector against Rego constraints | Cloud Asset Inventory export + offline `gatekeeper` KRM function |
| Business logic too complex for CEL's 1000-character custom-constraint condition | Policy Controller / Rego, not a custom Org Policy constraint |

## Pitfalls

- **Assuming policy-as-code is enforced everywhere Org Policy is.** It isn't — it
  only covers what you wired a pipeline or cluster into. A console click bypasses
  both `terraform vet` and Policy Controller equally.
- **Leaving a constraint in `dryRunSpec`.** It logs, it doesn't block. This is the
  most common "why didn't this get caught" root cause.
- **Expecting `policy-library` to receive upstream fixes.** It's archived. Fork it.
- **Reaching for a custom Org Policy constraint on `DELETE`.** Not supported — method
  types are `CREATE`/`UPDATE` only.
- **Mixing bundle-application methods on the same Policy Controller install**
  (console + gcloud + Terraform) — documented to cause drift/errors.
- **Treating Policy Controller as a general GCP resource guardrail.** It only sees
  what's expressed as a Kubernetes object (native K8s resources, or GCP resources
  via Config Connector) at admission time — plain `gcloud`/console-created GCP
  resources need the CAI-export path or `terraform vet` instead.
