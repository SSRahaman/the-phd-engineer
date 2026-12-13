# VPC Service Controls — production deep dive

Table of contents: [Concepts](#concepts) · [Access policies and access levels](#access-policies-and-access-levels) ·
[Service perimeters](#service-perimeters) · [Ingress and egress rules](#ingress-and-egress-rules) ·
[Dry-run mode](#dry-run-mode) · [The dry-run-first workflow](#the-dry-run-first-workflow) ·
[Finding violations in logs](#finding-violations-in-logs) · [Gotchas](#gotchas)

## Concepts

VPC Service Controls (VPC-SC) is a **resource-based** perimeter, orthogonal to IAM.
IAM answers "is this caller authorized"; VPC-SC additionally asks "is this caller
making the request from an allowed location, to a service inside or outside an allowed
boundary" — a fully-authenticated, correctly-scoped IAM principal can still be denied by
VPC-SC if the request crosses a perimeter boundary the wrong way. This is specifically
the control that stops data **exfiltration by a compromised or over-privileged
identity**, which IAM alone cannot stop (IAM only asks whether the identity is allowed
to call the API at all, not where the response is allowed to go).

The hierarchy, top to bottom:

```
Access Policy  (org- or folder/project-scoped container)
  └─ Access Levels   (conditions: IP range, device policy, membership)
  └─ Service Perimeters   (regular: resource membership + restricted services
                            bridge: cross-perimeter sharing, no restricted-service list)
       └─ Ingress / Egress Rules   (exceptions that let specific traffic cross the boundary)
```

## Access policies and access levels

An access policy is the outermost container — one per organization typically, though
folder- or project-scoped policies are supported for narrower authority:

```bash
gcloud access-context-manager policies create \
  --organization=organizations/123456789012 --title="Corp Access Policy"

# Optionally scope a policy to one folder or project instead of the whole org:
gcloud access-context-manager policies create \
  --organization=organizations/123456789012 --scopes=folders/345 --title="Folder Policy"
```

Access levels express **who/where** is trusted enough to cross a perimeter boundary.
Basic levels are declarative YAML conditions (default-`AND`ed, or `OR` via
`--combine-function`); custom levels are a single CEL expression:

```bash
# Basic level from a YAML condition file
cat > office-spec.yaml <<'EOF'
- ipSubnetworks:
  - 203.0.113.0/24
  devicePolicy:
    requireScreenlock: true
    osConstraints:
    - osType: DESKTOP_CHROME_OS
      requireVerifiedChromeOs: true
EOF

gcloud access-context-manager levels create office-network \
  --title="Office Network" --basic-level-spec=office-spec.yaml \
  --combine-function=AND --policy=POLICY_ID

# Custom level: raw CEL
echo 'expression: "origin.region_code in [\"US\", \"CA\"]"' > region.yaml
gcloud access-context-manager levels create north-america \
  --title="North America" --custom-level-spec=region.yaml --policy=POLICY_ID
```

## Service perimeters

```bash
gcloud access-context-manager perimeters create prod-perimeter \
  --policy=POLICY_ID --title="Production Data" \
  --resources=projects/12345,projects/67890 \
  --restricted-services=storage.googleapis.com,bigquery.googleapis.com \
  --access-levels=office-network \
  --ingress-policies=ingress.yaml --egress-policies=egress.yaml \
  --enable-vpc-accessible-services --vpc-allowed-services=RESTRICTED-SERVICES
```

Key flags:

| Flag | Meaning |
|---|---|
| `--perimeter-type` | `regular` (default) — a project belongs to **at most one** regular perimeter. `bridge` — allows import/export between regular perimeters; both restricted-services and access-level lists **must be empty** for a bridge. |
| `--resources` | Comma-separated `projects/NUMBER` list — VPC-SC scopes by project number, not project ID. |
| `--restricted-services` | Services the perimeter boundary actually applies to (e.g. `storage.googleapis.com`). Calls to services *not* listed aren't restricted by this perimeter at all. |
| `--access-levels` | Which access levels satisfy an *intra-perimeter* request — this is about who's trusted to be inside, distinct from ingress rules for crossing in from outside. |
| `--enable-vpc-accessible-services` / `--vpc-allowed-services` | Further restricts which APIs are reachable *from inside the VPC* within the perimeter — this is what you tune for Cloud Workstations to keep `storage.googleapis.com`/`artifactregistry.googleapis.com` reachable (see `references/inner-loop-skaffold-workstations.md`). |

## Ingress and egress rules

Ingress = a client **outside** the perimeter reaching a resource **inside** it. Egress =
a client/resource **inside** the perimeter reaching something **outside**. Both are
YAML lists applied via `--ingress-policies=FILE.yaml` / `--egress-policies=FILE.yaml`.

```yaml
# ingress.yaml
- ingressFrom:
    identityType: ANY_SERVICE_ACCOUNT     # or ANY_IDENTITY, ANY_USER_ACCOUNT, or explicit `identities:`
    sources:
      - accessLevel: office-network        # or `resource: projects/NUMBER`
  ingressTo:
    operations:
      - serviceName: storage.googleapis.com
        methodSelectors:
          - method: google.storage.objects.get
    resources:
      - projects/12345
  title: "Allow reads from the office network"
```

```yaml
# egress.yaml
- egressFrom:
    identityType: ANY_SERVICE_ACCOUNT
    sourceRestriction: SOURCE_RESTRICTION_ENABLED
  egressTo:
    operations:
      - serviceName: bigquery.googleapis.com
        methodSelectors:
          - method: "*"
    resources:
      - projects/99999          # a specific external project, not the whole internet
  title: "Allow BigQuery access to the analytics project"
```

`methodSelectors` accepts either `method:` (a specific RPC) or `permission:` (an IAM
permission string) — use whichever the target service's supported-methods list
documents; not every service supports method-level granularity, in which case use
`roles:` instead of `operations:` to allow entire IAM roles' worth of calls across the
boundary. `externalResources:` on an egress rule is how you allow egress to a resource
outside Google Cloud entirely (an on-prem system, another cloud).

## Dry-run mode

Dry-run is not a separate perimeter — it's a **second config carried on the same
perimeter resource**, evaluated in parallel with (but never blocking traffic on behalf
of) the enforced config:

```bash
gcloud access-context-manager perimeters dry-run create prod-perimeter \
  --perimeter-title="Production Data" --perimeter-type=regular \
  --perimeter-resources=projects/12345,projects/67890 \
  --perimeter-restricted-services=storage.googleapis.com,bigquery.googleapis.com \
  --policy=POLICY_ID

gcloud access-context-manager perimeters dry-run describe prod-perimeter --policy=POLICY_ID
gcloud access-context-manager perimeters dry-run update prod-perimeter \
  --add-restricted-services=pubsub.googleapis.com --policy=POLICY_ID
gcloud access-context-manager perimeters dry-run update prod-perimeter \
  --add-resources=projects/55555 --policy=POLICY_ID

# Promote: makes the dry-run config the real, enforced config
gcloud access-context-manager perimeters dry-run enforce prod-perimeter --policy=POLICY_ID
gcloud access-context-manager perimeters dry-run enforce-all --policy=POLICY_ID   # all perimeters at once

# Discard the dry-run config without promoting it
gcloud access-context-manager perimeters dry-run drop prod-perimeter --policy=POLICY_ID

gcloud access-context-manager perimeters dry-run list --policy=POLICY_ID   # effective dry-run config, all perimeters
```

## The dry-run-first workflow

Never hand-author ingress/egress policy from a guess about what your workloads call —
the documented, correct sequence is:

1. Create the perimeter in dry-run mode with **restricted services set but no
   ingress/egress policies** (`perimeters dry-run create`, no `--perimeter-ingress-policies`).
2. Let real traffic run against it for a representative period. Nothing is blocked —
   violations are only logged.
3. Mine the audit log (see below) for every method that *would* have been denied — that
   list is your draft ingress/egress policy.
4. Write ingress/egress YAML from what you actually observed, `dry-run update` the
   perimeter with it, and let it run again to confirm the policy now produces zero
   unexpected violations.
5. `dry-run enforce` to promote — only now does the perimeter actually block anything.

## Finding violations in logs

```bash
gcloud logging read \
  'log_id("cloudaudit.googleapis.com/policy") AND severity="error" AND protoPayload.metadata.dryRun="true"'
```

Alternate filter form, keyed off the audit metadata type directly:

```
@type="type.googleapis.com/google.cloud.audit.VpcServiceControlAuditMetadata" AND protoPayload.metadata.dryRun=true
```

`protoPayload.metadata.dryRun` is `true` for dry-run-only violations and `false` for
violations that were actually enforced (blocked) — filter on `dryRun="false"` once a
perimeter is live to see what's *actually* being denied, as distinct from what a
still-in-dry-run companion policy would deny. `protoPayload.metadata.violationReason`
categorizes the violation type for triage.

## Gotchas

- **A project can belong to at most one regular perimeter.** Need to share across two
  perimeters? That's what **bridge** perimeters are for — they have no restricted-
  service or access-level list of their own by design.
- **`--access-levels` on the perimeter and `sources: - accessLevel:` in an ingress rule
  are different mechanisms answering different questions** — the former is "who's
  trusted to be treated as inside," the latter is "what's allowed to cross in from
  outside." Confusing the two produces perimeters that are either far more permissive
  or far more restrictive than intended.
- **VPC-accessible-services is a separate restriction layer from restricted-services.**
  Restricting a service at the perimeter level and forgetting to also VPC-allow it (when
  `--enable-vpc-accessible-services` is on) blocks traffic *from resources inside your
  own VPC*, which is a different and easy-to-miss failure mode from an external-caller
  ingress denial.
- **`--resources` takes project *numbers*, not project IDs.** A perimeter config with a
  project ID silently doesn't do what you expect — resolve to the number first
  (`gcloud projects describe PROJECT_ID --format='value(projectNumber)')`.
- **Dry-run and enforced are the same resource, not two resources.** `dry-run describe`
  and a plain `perimeters describe` return different configs for the same perimeter name
  — don't assume you're looking at the live policy when you queried the dry-run one, or
  vice versa.
- **VPC-SC failures often look like unrelated product bugs.** A GKE image pull failing,
  a Cloud Workstation that won't start, a BigQuery job erroring with a generic
  permission-denied — all can actually be a VPC-SC boundary, not an IAM problem. Check
  the audit log filter above before spending time re-auditing IAM bindings.

## Primary sources

- [Overview of VPC Service Controls](https://docs.cloud.google.com/vpc-service-controls/docs/overview)
- [Service perimeter details and configuration](https://docs.cloud.google.com/vpc-service-controls/docs/service-perimeters)
- [Ingress and egress rules](https://docs.cloud.google.com/vpc-service-controls/docs/ingress-egress-rules)
- [Dry run mode for service perimeters](https://docs.cloud.google.com/vpc-service-controls/docs/dry-run-mode)
- [Manage dry run configurations](https://docs.cloud.google.com/vpc-service-controls/docs/manage-dry-run-configurations)
- [Create a service perimeter](https://docs.cloud.google.com/vpc-service-controls/docs/create-service-perimeters)
- [Retrieve VPC Service Controls errors from audit logs](https://docs.cloud.google.com/vpc-service-controls/docs/retrieve-troubleshoot-errors)
- [gcloud access-context-manager reference](https://docs.cloud.google.com/sdk/gcloud/reference/access-context-manager)
