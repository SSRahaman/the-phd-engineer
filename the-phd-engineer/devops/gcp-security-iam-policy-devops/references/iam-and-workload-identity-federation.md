# IAM least privilege and Workload Identity Federation

Deep dive on: IAM roles/conditions/least-privilege, service account best practices,
Workload Identity Federation for CI/CD (GitHub Actions, GitLab, AWS) and for GKE, and
WWAuth for Windows/AD-Kerberos workloads. Killing long-lived service account JSON keys
is the thread that ties all of this together.

## Contents
- [IAM fundamentals: grants, Conditions, Deny policies](#iam-fundamentals-grants-conditions-deny-policies)
- [Service account hygiene](#service-account-hygiene)
- [Killing keys with an org policy](#killing-keys-with-an-org-policy)
- [Workload Identity Federation — core concepts](#workload-identity-federation--core-concepts)
- [WIF for GitHub Actions](#wif-for-github-actions)
- [WIF for AWS](#wif-for-aws)
- [Workload Identity Federation for GKE](#workload-identity-federation-for-gke)
- [WWAuth — Workload Authenticator for Windows](#wwauth--workload-authenticator-for-windows)
- [Local testing and troubleshooting](#local-testing-and-troubleshooting)
- [Failure modes and pitfalls](#failure-modes-and-pitfalls)

## IAM fundamentals: grants, Conditions, Deny policies

An IAM allow policy binds `member → role` on a resource, and effective permission is
the union of every binding on that resource and everything it inherits from (folder,
org). Three ways to narrow that beyond "pick a smaller role":

- **Predefined roles over basic roles.** Never grant `roles/owner`, `roles/editor`, or
  `roles/viewer` to a workload identity in production — they bundle hundreds of
  permissions across every service. Predefined roles (`roles/storage.objectViewer`,
  `roles/cloudsql.client`, …) are curated per-service and updated by Google as APIs
  change; custom roles are a maintenance burden you should reserve for gaps predefined
  roles don't cover.
- **IAM Conditions** attach a CEL expression to a single binding so it only applies
  under specific circumstances — most commonly a resource-name prefix or an expiry
  timestamp for a temporary grant:

  ```bash
  gcloud projects add-iam-policy-binding my-project \
    --member="user:alice@example.com" \
    --role="roles/storage.objectViewer" \
    --condition='expression=resource.name.startsWith("projects/_/buckets/my-project-logs"),title=logs-bucket-only'
  ```

- **IAM Deny policies** are evaluated *before* allow policies and can't be overridden
  by any allow grant, including Owner — use them for org-wide guardrails independent
  of grant hygiene (e.g., deny `iam.serviceAccountKeys.create` org-wide as a backstop
  even if the org policy constraint below is somehow not inherited on a resource):

  ```bash
  gcloud iam policies create deny-sa-key-creation \
    --attachment-point="cloudresourcemanager.googleapis.com/organizations/ORG_ID" \
    --kind=denypolicies --policy-file=deny-policy.yaml
  ```

  (Verified against the installed SDK: the command group is `gcloud iam policies`,
  not a separate `deny-policies` group — `--kind=denypolicies` is what selects deny
  semantics.) A deny policy file is JSON/YAML shaped as `{"displayName": ...,
  "rules": [{"denyRule": {"deniedPrincipals": [...], "deniedPermissions": [...],
  "exceptionPrincipals": [...]}}]}` — see `docs.cloud.google.com/iam/docs/deny-access`
  for the full schema before authoring one, since it's easy to get subtly wrong from
  memory and there's no client-side schema validation to catch a typo'd field name.

## Service account hygiene

- One service account per workload/service, never the Compute Engine or App Engine
  **default** service account (it's `roles/editor` on the project by default in older
  projects, and even where that's been tightened it's still a shared blast-radius
  across every workload that didn't get its own SA).
- Prefer **impersonation** over keys for anything that needs to *act as* a service
  account from a human's own credentials (e.g., a break-glass debugging session):

  ```bash
  gcloud auth print-access-token --impersonate-service-account=sa-name@project.iam.gserviceaccount.com
  ```

  This requires `roles/iam.serviceAccountTokenCreator` on the SA, produces a token
  that expires in about an hour, and — critically — is fully audit-logged against the
  impersonating human identity, unlike a shared key file.
- If a workload runs on GCP compute (GCE, GKE, Cloud Run, Cloud Functions), it never
  needs a key at all — attach the service account directly and let the metadata
  server hand out short-lived tokens. If it runs off GCP (GitHub Actions, AWS, on-prem,
  another cloud), use Workload Identity Federation, not a downloaded key.

## Killing keys with an org policy

Two boolean managed constraints make key-based auth structurally unavailable:

```bash
gcloud resource-manager org-policies enable-enforce iam.disableServiceAccountKeyCreation --organization=ORG_ID
gcloud resource-manager org-policies enable-enforce iam.disableServiceAccountKeyUpload --organization=ORG_ID
```

(`enable-enforce`/`disable-enforce` live under the older `gcloud resource-manager
org-policies` command group, verified against the installed SDK — they are shorthand
for a boolean constraint's `spec`. The newer `gcloud org-policies` group, used above
for custom constraints, has no `enable-enforce` shorthand; for anything beyond a
simple boolean toggle, or to stay on one command group consistently, use the full
`gcloud org-policies set-policy POLICY_PATH --update-mask=spec` form instead — see
`references/org-policy-and-policy-as-code.md`.) With key *creation* disabled,
`gcloud iam service-accounts keys create` fails with `FAILED_PRECONDITION: Key
creation is not allowed on this service account`. Carve out a narrow, time-boxed
exception for a legacy integration that genuinely cannot federate yet by disabling
enforcement on that one project:

```bash
gcloud resource-manager org-policies disable-enforce iam.disableServiceAccountKeyCreation --project=legacy-integration-project
```

Track every such exception as tech debt — it's the one hole left in an otherwise
keyless org.

## Workload Identity Federation — core concepts

A **workload identity pool** is a container for external identities; a **provider**
inside it tells Google how to validate tokens from one external IdP (OIDC issuer URL,
or AWS account ID for the AWS provider type). An **attribute mapping** turns claims in
the external token into Google STS attributes (`google.subject`, and any
`attribute.*` you define); an **attribute condition** is a CEL expression evaluated
against those claims that must return `true` or the exchange is rejected outright.

The attribute condition is the security boundary, not a nice-to-have: GitHub Actions
and GitLab.com both issue OIDC tokens from **one shared issuer URL across every
customer of that SaaS**. A provider created without `--attribute-condition` will
happily exchange a token from *any* GitHub Actions workflow on the internet — not
just yours — for credentials to the roles you bound. Always scope the condition to at
minimum your org (`assertion.repository_owner=='my-org'`), and to a specific
repo/branch/environment wherever the granted role is sensitive.

Once a provider exists, IAM bindings reference external identities as principals, in
one of two shapes:

- `principal://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/subject/SUBJECT` — one specific external identity.
- `principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/attribute.ATTRIBUTE_NAME/VALUE` — every external identity matching an attribute value (the common case: "every workflow in this repo").

Use the **numeric** `PROJECT_NUMBER` in these strings, not the project ID — Google's
own guidance calls this out specifically to protect against project-ID cybersquatting
(someone registering a deleted project's old ID and impersonating principals from it).

## WIF for GitHub Actions

```bash
gcloud iam workload-identity-pools create github-pool \
  --location=global --display-name="GitHub Actions"

gcloud iam workload-identity-pools providers create-oidc github-provider \
  --location=global --workload-identity-pool=github-pool \
  --issuer-uri="https://token.actions.githubusercontent.com/" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository_owner=='my-org'"
```

**Option A — Direct Workload Identity Federation (preferred, per
`google-github-actions/auth@v3`).** No Google service account exists at all; IAM
roles are bound straight to the principalSet:

```bash
gcloud projects add-iam-policy-binding my-project \
  --member="principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/attribute.repository/my-org/my-repo" \
  --role="roles/storage.objectAdmin"
```

```yaml
# .github/workflows/deploy.yml
permissions:
  id-token: write   # required — this is what lets GitHub mint the OIDC token
  contents: read
steps:
  - uses: google-github-actions/auth@v3
    with:
      project_id: 'my-project'
      workload_identity_provider: 'projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/providers/github-provider'
```

**Option B — impersonation (the older, still-supported pattern)**, needed when a
downstream tool wants a concrete service-account email rather than a bare federated
principal:

```bash
gcloud iam service-accounts add-iam-policy-binding deployer@my-project.iam.gserviceaccount.com \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/attribute.repository/my-org/my-repo"
```

```yaml
  - uses: google-github-actions/auth@v3
    with:
      workload_identity_provider: 'projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/providers/github-provider'
      service_account: 'deployer@my-project.iam.gserviceaccount.com'
```

Prefer A for new pipelines — one fewer resource to manage and audit, and no SA to
accidentally over-grant. Reach for B only when something in the chain (a Terraform
backend, a client library that expects `GOOGLE_APPLICATION_CREDENTIALS`-style service
account semantics) doesn't understand bare principals yet.

## WIF for AWS

```bash
gcloud iam workload-identity-pools providers create-aws aws-provider \
  --location=global --workload-identity-pool=aws-pool \
  --account-id="123456789012" \
  --attribute-mapping="google.subject=assertion.arn,attribute.aws_role=assertion.arn.extract('assumed-role/{role}/'),attribute.aws_account=assertion.account" \
  --attribute-condition="assertion.arn.startsWith('arn:aws:sts::123456789012:assumed-role/ci-deploy-role/')"
```

Under the hood this validates the caller by re-signing a `GetCallerIdentity` STS
request with the AWS credentials the workload already has (instance profile, ECS task
role, Lambda execution role) — nothing needs to be pre-registered on the AWS side
beyond the IAM role itself. Scope the attribute condition to the specific AWS role
ARN prefix your CI/workload actually assumes, not just the account ID — an
account-only condition trusts every principal in that AWS account.

## Workload Identity Federation for GKE

Enable on the cluster (Standard; Autopilot has it on unconditionally):

```bash
gcloud container clusters update my-cluster --location=us-central1 \
  --workload-pool=my-project.svc.id.goog
```

Every project with this enabled gets an implicit pool named `PROJECT_ID.svc.id.goog`,
and every Kubernetes ServiceAccount in every cluster in the project is automatically a
federated principal in it — no per-namespace registration step.

**Modern direct-reference approach** — bind IAM straight to the Kubernetes
ServiceAccount, no Google service account at all:

```bash
gcloud projects add-iam-policy-binding my-project \
  --role="roles/storage.objectViewer" \
  --member="principal://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/my-project.svc.id.goog/subject/ns/my-namespace/sa/my-ksa"
```

A pod using ServiceAccount `my-ksa` in namespace `my-namespace` now has that role,
full stop — no annotation, no separate Google SA to create, rotate, or leak.

**Legacy impersonation approach** (still the default in a lot of existing
Terraform/documentation, and still fine — just one extra resource to manage):

```bash
gcloud iam service-accounts add-iam-policy-binding gsa-name@my-project.iam.gserviceaccount.com \
  --role="roles/iam.workloadIdentityUser" \
  --member="serviceAccount:my-project.svc.id.goog[my-namespace/my-ksa]"

kubectl annotate serviceaccount my-ksa --namespace my-namespace \
  iam.gke.io/gcp-service-account=gsa-name@my-project.iam.gserviceaccount.com
```

Either way, the mechanism is transparent to application code: GKE runs a metadata
server on each node that intercepts calls to the VM metadata endpoint, and a
correctly-configured pod gets short-lived OAuth2 tokens back exactly as if it were
calling the real Compute Engine metadata server — no client library changes.

## WWAuth — Workload Authenticator for Windows

`GoogleCloudPlatform/iam-federation-tools` ships **WWAuth**, which lets a Windows
application authenticate to Google Cloud using nothing but the Active Directory
Kerberos ticket it already has, via this chain:

1. A Google Cloud client library (gcloud, Terraform, or any app using ADC) needs a
   credential and reads a **credential configuration file** pointed to by
   `GOOGLE_APPLICATION_CREDENTIALS` — this is Google's standard "executable-sourced
   credentials" mechanism, not anything WWAuth-specific.
2. That config tells the client library to invoke `wwauth.exe` whenever a credential
   is needed.
3. WWAuth uses the calling application's existing Kerberos credentials (Integrated
   Windows Authentication) to authenticate to an **Active Directory Federation
   Services (AD FS)** instance your AD team has configured as a relying party.
4. AD FS returns an OAuth token or SAML assertion.
5. The client library exchanges that assertion for short-lived Google credentials via
   Workload Identity Federation, exactly like the GitHub/AWS flows above — AD FS is
   just another OIDC/SAML provider from WIF's point of view.

No code changes in the application, and nothing durable to leak — WWAuth is a
zero-secrets plugin, not a credential store. WWAuth ships a built-in UI for
generating and testing the credential-configuration file, which is worth using before
wiring it into a production scheduled task, since a misconfigured AD FS relying-party
trust fails in ways that are hard to diagnose from the Google Cloud side alone.
Reference: `googlecloudplatform.github.io/iam-federation-tools/wwauth/`.

## Local testing and troubleshooting

- `gcloud iam workload-identity-pools create-cred-config` generates a credential
  configuration file for local testing of a WIF setup without needing the real
  external IdP available on your laptop (it can point at a locally-hosted OIDC token
  file for dry runs).
- `PERMISSION_DENIED` / `UNAUTHENTICATED` on an otherwise-correct exchange is almost
  always one of: attribute condition evaluated to `false`, wrong `audience` in the
  provider config vs what the calling library sends, or the IAM binding's
  `principal(Set)://` string using the project ID instead of the project *number*.
- Deleting or disabling a workload identity pool is an outage for every consumer at
  once — unlike a key you can quietly revoke one caller at a time, a pool is shared
  infrastructure. Treat pool/provider deletion with the same caution as deleting a
  production DNS zone.

## Failure modes and pitfalls

- **No attribute condition on a multi-tenant IdP provider.** The single biggest WIF
  misconfiguration; treat it as a required field, not an optional hardening step.
- **Binding by project ID instead of project number** in `principal(Set)://` strings —
  works today, becomes a silent security hole if the project is ever deleted and the
  ID recycled by an unrelated party.
- **Reusable, mutable attributes in the condition** (e.g., a GitHub Actions `actor`
  claim, which is just a username anyone in the org could trigger a workflow as) —
  prefer immutable, non-reusable attributes like `repository` and `ref` per Google's
  own best-practices guidance.
- **Granting `roles/iam.workloadIdentityUser` at the project level** instead of on
  the specific service account — that grants impersonation rights over *every*
  service account in the project to anything matching the principal set.
- **Forgetting `permissions: id-token: write`** in a GitHub Actions workflow — without
  it GitHub never mints the OIDC token in the first place, and the auth step fails
  before it even reaches Google.
