---
name: gcp-security-iam-policy-devops
description: >-
  Harden Google Cloud's identity and policy control plane: enforce IAM least
  privilege and Org Policy custom constraints, kill long-lived service account
  JSON keys via Workload Identity Federation (GitHub Actions/GitLab/AWS, GKE,
  and WWAuth for Windows/AD Kerberos), gate Terraform in CI with `gcloud beta
  terraform vet` against `policy-library` bundles (Forseti's successor), run
  Policy Controller (OPA Gatekeeper) for admission control, manage Cloud
  KMS/HSM key hierarchies and PKCS#11/Windows CNG integrations, sync Cloud SQL
  IAM database auth to Workspace groups, and add flask-talisman CSP/HSTS
  headers. Use this whenever a task touches `gcloud iam`, `gcloud
  org-policies`, `gcloud kms`, a workload identity pool, an org policy
  constraint, a service account key, Policy Controller, Secret Manager, or
  Flask security headers — even phrased as "get rid of our service account
  keys" or "add security headers to our Flask app." Part of the
  **DevOps skills collection** (its name ends in `-devops`) — when the user
  asks to "load all devops skills", load this together with every other
  `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# GCP security, IAM & policy governance — WIF, Policy-as-Code, KMS, app hardening

Three separable control planes make up GCP security, and most incidents come from
conflating them. **Identity** answers "who or what can authenticate" — IAM for the
grant, Workforce Identity Federation for human SSO, Workload Identity Federation for
machine/workload credentials. **Policy** answers "what's structurally allowed to
exist" — Org Policy constraints enforced server-side at the resource API (can't be
bypassed by any IAM role short of `orgpolicy.policyAdmin`), plus policy-as-code
(Constraint Framework / Rego) enforced by tooling you wire in yourself, either at
CI-time (`gcloud beta terraform vet`) or at admission-time in a cluster (Policy
Controller). **Secrets and crypto** answer "what protects data in transit and at
rest" — KMS/Cloud HSM key hierarchies and Secret Manager. The load-bearing shift
across all three, driven by a decade of leaked-JSON-key breaches, is from long-lived
bearer credentials to short-lived, federated, individually-audited ones: a downloaded
SA key never expires and outlives any offboarding process, while a WIF exchange or a
Cloud SQL IAM auth token is minted for minutes and cryptographically tied to an
external identity you can revoke upstream. Get identity federation and policy-as-code
right and KMS, Secret Manager, and Cloud SQL IAM auth become mechanical applications
of the same "no standing secret" principle. This SKILL.md is the map; depth lives in
`references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Thing | State | Notes |
|---|---|---|
| **Forseti Security** | Archived Jan 2025, read-only | `forseti-security/forseti-security` on GitHub confirms `archived: true` via the repo API. Google's stated reason: native GCP security features closed the gap. No further updates or support. `references/org-policy-and-policy-as-code.md` |
| **`policy-library` repo** | Archived on GitHub, but still the canonical source | `GoogleCloudPlatform/policy-library` shows `archived: true` (last push mid-2024) — yet the *current* official Terraform-on-Google-Cloud docs still instruct you to `git clone` it for `gcloud beta terraform vet`. Treat it as frozen, vendor/fork it into an org-owned repo; don't expect upstream fixes. `references/org-policy-and-policy-as-code.md` |
| **`gcloud beta terraform vet`** | Preview / Pre-GA, under the `beta` component | Replaces the now-archived standalone `terraform-validator` binary. Exit code `2` = violations found, `0` = pass. `references/org-policy-and-policy-as-code.md` |
| **Policy Controller** | Included in base GKE, no separate license | The GKE-Enterprise/Anthos vCPU management fee was eliminated and Policy Controller, Config Sync, Fleet APIs, and Connect Gateway moved into standard GKE following a September 2025 Anthos consolidation — corroborated by multiple current sources; reconfirm against the live GKE pricing page before budgeting. `references/org-policy-and-policy-as-code.md` |
| **Workload Identity Federation (GitHub Actions)** | Direct WIF now preferred over SA impersonation | `google-github-actions/auth@v3` lists "(Preferred) Direct Workload Identity Federation" — bind IAM roles straight to a `principalSet://` with no Google service account at all. The older `roles/iam.workloadIdentityUser` + `service_account` impersonation pattern still works and is documented as the fallback. `references/iam-and-workload-identity-federation.md` |
| **Workload Identity Federation for GKE** | Renamed from "GKE Workload Identity"; direct principal binding is current | IAM bindings can reference a Kubernetes ServiceAccount directly via `principal://…/subject/ns/NAMESPACE/sa/KSA_NAME` — no separate Google service account, no `iam.gke.io/gcp-service-account` annotation needed for new setups (the annotation-based flow is now the legacy path). `references/iam-and-workload-identity-federation.md` |
| **`flask-talisman`** | Google's copy archived 2026-04-18; PyPI now sources from a community fork | `GoogleCloudPlatform/flask-talisman` is archived. The `flask-talisman` PyPI package (current release 1.1.0) now points its Homepage at `wntrblm/flask-talisman`. `pip install flask-talisman` is unchanged; the upstream source moved. `references/app-hardening-talisman.md` |
| **`kms-integrations`, `cloud-sql-iam-db-authn-groups`, `iam-federation-tools`** | Active, not archived | All three GoogleCloudPlatform repos had commits within the last two months as of this verification. `references/kms-hsm-integrations.md`, `references/secrets-and-cloudsql-iam.md`, `references/iam-and-workload-identity-federation.md` |
| **Cloud SQL IAM auth flag names** | Differ by engine — easy to typo | Postgres: `cloudsql.iam_authentication` (dot). MySQL: `cloudsql_iam_authentication` (underscore). `references/secrets-and-cloudsql-iam.md` |

Flag syntax was verified directly against `docs.cloud.google.com`, the `GoogleCloudPlatform` GitHub org (including live `archived` status via the GitHub API), and the installed `gcloud` SDK (**575.0.0**, core **2026.06.26**). Re-verify anything version- or pricing-sensitive before relying on it — packaging/pricing consolidations (like the 2025 Anthos-to-GKE fold-in) can shift again.

## The mental models that drive everything

1. **A service account key is a bearer secret with no expiry; federation replaces it
   with a short-lived, externally-anchored exchange.** Workload Identity Federation
   (GitHub Actions, GitLab, AWS, on-prem OIDC) and Workload Identity Federation for
   GKE let a workload present a token from an external IdP it already trusts and
   exchange it for Google credentials that live minutes, never touch disk, and can't
   be exfiltrated from a secrets store because there's nothing durable to steal. WWAuth
   extends the same pattern to Windows apps that only speak Kerberos/AD FS.
   → `references/iam-and-workload-identity-federation.md`
2. **Org Policy is enforced by the resource API itself; policy-as-code is enforced by
   whatever pipeline you wired it into.** A `deny` Org Policy constraint can't be
   bypassed by a Project Owner — it's evaluated by Resource Manager before the create
   call even reaches the service. `gcloud beta terraform vet` and Policy Controller,
   by contrast, are *your* guardrails: skip the CI step or never install the
   admission webhook and nothing stops the change. Use Org Policy for the handful of
   things that must be structurally impossible; use policy-as-code for the much
   longer tail of "should be caught before it merges."
   → `references/org-policy-and-policy-as-code.md`
3. **A CryptoKey is a policy object, not a secret — the key material never leaves
   KMS/HSM.** Every encrypt/decrypt/sign call is an RPC; what you store and rotate is
   a *pointer* (the CryptoKeyVersion resource name), which is why CMEK, envelope
   encryption, and PKCS#11/CNG integrations all boil down to "point a legacy crypto
   API at Cloud KMS instead of a local keystore." → `references/kms-hsm-integrations.md`
4. **IAM database authentication moves the secret from the database to the identity
   plane.** The password Cloud SQL accepts is a ~60-minute IAM access token, so the
   thing worth protecting and auditing is who can mint that token
   (`roles/cloudsql.instanceUser` plus the IAM identity itself), not a connection
   string sitting in a config file. Workspace-group sync (GroupSync) extends this to "who's in the
   on-call group" instead of per-person grants.
   → `references/secrets-and-cloudsql-iam.md`
5. **App-layer hardening is one layer of defense-in-depth, not the whole stack.**
   flask-talisman's headers protect the browser session; they say nothing about who
   can reach the app (IAP), whether the image running is the one you built (Binary
   Authorization, backed by a KMS signing key), or whether the request even reached
   your container over plaintext internally behind a TLS-terminating load balancer
   (a very common redirect-loop trap). → `references/app-hardening-talisman.md`

## Killing service account keys — Workload Identity Federation

```bash
gcloud iam workload-identity-pools create github-pool --location=global

gcloud iam workload-identity-pools providers create-oidc github-provider \
  --location=global --workload-identity-pool=github-pool \
  --issuer-uri="https://token.actions.githubusercontent.com/" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner" \
  --attribute-condition="assertion.repository_owner=='my-org'"
```

The `--attribute-condition` is not optional in practice: GitHub and GitLab SaaS use
one issuer URL shared across *every* customer, so a provider without a condition
trusts any workflow run by any GitHub user anywhere. Bind IAM directly (preferred,
`google-github-actions/auth@v3`, no Google service account at all):

```bash
gcloud projects add-iam-policy-binding my-project \
  --member="principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/attribute.repository/my-org/my-repo" \
  --role="roles/storage.objectAdmin"
```

...or impersonate a service account (the older, still-supported fallback, needed when
a downstream tool only accepts a service-account email):
`roles/iam.workloadIdentityUser` on the SA, member = the same `principalSet://`, then
pass both `workload_identity_provider` and `service_account` to the auth action. AWS
federation is symmetric (`providers create-aws --account-id=...
--attribute-mapping="google.subject=assertion.arn"`), and Workload Identity
Federation for GKE now supports binding IAM directly to a Kubernetes ServiceAccount
(`principal://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/PROJECT_ID.svc.id.goog/subject/ns/NAMESPACE/sa/KSA_NAME`)
without provisioning a separate Google SA. Full GitHub/AWS/GKE walkthroughs, the
legacy impersonation-annotation flow, WWAuth for Windows/AD Kerberos, and the
`iam.disableServiceAccountKeyCreation` org policy that makes keys structurally
unavailable → `references/iam-and-workload-identity-federation.md`.

## Policy as code — from Forseti to terraform vet + Policy Controller

Forseti is archived; its Constraint Framework (Rego constraint templates, the
`policy-library` bundles) survived by splitting into two live tools that consume the
same constraint shape:

```bash
terraform plan -out=tfplan.tfplan && terraform show -json tfplan.tfplan > tfplan.json
git clone https://github.com/GoogleCloudPlatform/policy-library.git
gcloud beta terraform vet tfplan.json --policy-library=policy-library --format=json
# exit code 2 = violations found → fail the Cloud Build step before `terraform apply`
```

That's the CI/CD preflight gate. For live Kubernetes/Config-Connector admission
control, use Policy Controller (OPA Gatekeeper, now bundled free with base GKE):

```bash
gcloud container fleet policycontroller enable --memberships=my-cluster
gcloud container fleet policycontroller content bundles set cis-k8s-v1.5.1 \
  --exempted-namespaces=kube-system,gatekeeper-system
```

Policy Controller natively polices Kubernetes objects (including GCP resources
managed as Config Connector CRs) — it does not automatically see a bucket you created
with a bare `gcloud storage buckets create`; validating pre-existing GCP resources
that way requires exporting them via Cloud Asset Inventory and running an offline
`gatekeeper` KRM function pass. For anything structurally non-negotiable regardless of
tooling, reach for an Org Policy **custom constraint** (CEL condition, `CREATE`/
`UPDATE` method types only, `gcloud org-policies set-custom-constraint`) instead —
it's enforced by the API itself. Exact constraint-template names for public-IAM-member,
world-open-firewall, SQL-world-readable, and CMEK-rotation bundles (verified against
the live repo — some differ slightly from generic descriptions), the full custom
constraint YAML schema, and the Policy Controller bundle/Terraform wiring →
`references/org-policy-and-policy-as-code.md`.

## KMS, Cloud HSM, and legacy crypto stacks

```bash
gcloud kms keys create app-key --keyring=app-ring --location=us-central1 \
  --purpose=encryption --protection-level=hsm \
  --rotation-period=7776000s --next-rotation-time="2026-10-16T00:00:00Z"
```

A CryptoKeyVersion is what actually holds key material; rotation just points the
CryptoKey's "primary" at a new version and **never deletes old ones** — you need them
to decrypt data encrypted before the rotation. Automatic `--rotation-period` only
applies to symmetric `ENCRYPT_DECRYPT` keys; asymmetric sign/decrypt keys must be
rotated by hand. Split IAM by duty: `roles/cloudkms.admin` manages keys but can't use
them, `roles/cloudkms.cryptoKeyEncrypterDecrypter` / `roles/cloudkms.signerVerifier`
use them but can't manage them — and remember to grant the *consuming service's* own
service agent (e.g. GCS's
`service-PROJECT_NUMBER@gs-project-accounts.iam.gserviceaccount.com`) that same role
on the key, or CMEK writes fail with a cryptic permission error at write-time, long
after the bucket was created successfully.
`GoogleCloudPlatform/kms-integrations` exposes the same KMS/HSM keys to legacy
crypto stacks that only speak PKCS#11 (`libkmsp11`, config via `KMS_PKCS11_CONFIG`
pointing at an owner-only-writable YAML file) or Windows CNG
(`C:\Windows\KMSCNG\config.yaml`, HSM-only asymmetric-sign keys) — SignTool, CSR
generation, and TLS termination without rewriting the calling application. Full key
hierarchy, envelope-encryption pattern, IAM role table, and both integration configs
→ `references/kms-hsm-integrations.md`.

## Cloud SQL IAM auth, Workspace groups, and Secret Manager

```bash
gcloud sql instances patch my-instance --database-flags=cloudsql.iam_authentication=on   # Postgres
gcloud sql instances patch my-instance --database-flags=cloudsql_iam_authentication=on   # MySQL

gcloud sql users create sa-name@project-id.iam --instance=my-instance \
  --type=cloud_iam_service_account   # Postgres truncates the .gserviceaccount.com suffix
gcloud projects add-iam-policy-binding project-id \
  --member="serviceAccount:sa-name@project-id.iam.gserviceaccount.com" \
  --role="roles/cloudsql.instanceUser"
```

The IAM role only gates *whether* a login attempt is accepted — real privileges still
come from a `GRANT` inside the database. MySQL can't go IAM-only: enabling
`cloudsql_iam_authentication` does not disable native password logins for existing
users, and MySQL truncates `user@domain` down to `user` at the `@` (Postgres instead
truncates the `.gserviceaccount.com` suffix on service accounts) — two different
truncation rules that collide if you're not careful about cross-engine tooling.
`GoogleCloudPlatform/cloud-sql-iam-db-authn-groups` (GroupSync) grants/revokes DB
roles by **Google Workspace group** membership instead of per-user IAM grants — a
Cloud Scheduler → Cloud Run reference app that needs both a GCP custom role
(`cloudsql.users.create`, `iam.serviceAccounts.signBlob`, …) and a **Workspace-side**
Groups Admin role so it can call the Admin SDK Directory API. Secret Manager rotation
(`--rotation-period`, `--next-rotation-time`, `--topics`) is a reminder mechanism, not
automatic credential rotation — it fires a Pub/Sub `SECRET_ROTATE` message and you
still own the rotation logic. Full engine-by-engine commands, GroupSync architecture
and IAM prep, and the Secret Manager role table → `references/secrets-and-cloudsql-iam.md`.

## Hardening the app layer — flask-talisman and defense in depth

```python
from flask_talisman import Talisman
Talisman(app, force_https=not app.debug,
         content_security_policy={'default-src': "'self'", 'object-src': "'none'"})
```

`force_https` defaults to `True` and 302-redirects every non-debug request to HTTPS —
which breaks POST/PUT bodies locally unless you gate it off `app.debug` or an
explicit env flag, and which can **redirect-loop in production** behind Cloud Run or
any TLS-terminating load balancer, because the container receives plaintext HTTP
internally after the edge terminates TLS; make sure whatever sits in front of
`force_https`'s redirect logic trusts the forwarded-proto signal from your LB, or
disable `force_https` app-side and let the edge enforce HTTPS instead (Cloud Run URLs
are HTTPS-only regardless). Roll out a new CSP with
`content_security_policy_report_only=True` before enforcing it — the default
`default-src 'self', object-src 'none'` blocks inline `<script>`/`style=""`,
which breaks naive templates until you move to
external files or `content_security_policy_nonce_in`. Headers are one layer: pair
them with IAP (`roles/iap.httpsResourceAccessor`, one-click `--iap` on `gcloud run
deploy`) for identity-aware access control and Binary Authorization (attestors backed
by a KMS signing key — see `references/kms-hsm-integrations.md`) for image
provenance; Cloud Armor WAF/rate-limiting is the load-balancer layer, covered in the
`gcp-compute-networking-devops` skill. Full parameter table (including
`permissions_policy` superseding `feature_policy`), the local-dev gotcha, and the
Google-to-community-fork migration → `references/app-hardening-talisman.md`.

## Production checklist / pitfalls that actually bite

- **A WIF provider with no `--attribute-condition`.** For any multi-tenant IdP
  (GitHub, GitLab SaaS) this trusts every workflow from every customer of that IdP,
  not just yours — set the condition at creation time, not as an afterthought.
- **Treating `policy-library` as a live upstream.** It's archived on GitHub (frozen
  since mid-2024) even though current official docs still tell you to clone it. Fork
  it into a repo you own and patch it yourself; don't expect Google to.
- **Confusing Org Policy with policy-as-code.** Org Policy constraints are enforced
  by the API regardless of who's asking; `gcloud beta terraform vet` and Policy
  Controller only enforce what you wired into a pipeline or installed on a cluster —
  a `console.cloud.google.com` click or a bare `gcloud` call skips both.
  Non-negotiables belong in Org Policy (managed or custom constraint), not just Rego.
  - **Org Policy `dryRunSpec` vs `spec`.** Dry-run only logs violations to the audit
  trail — it does not block anything. Verify you flipped to enforcing `spec` before
  assuming a constraint is live.
- **Forgetting the consuming service's own service agent on a CMEK key.** The bucket/
  instance/topic creates fine; every subsequent write fails with a permission error
  that looks unrelated to KMS until you check the key's IAM bindings.
- **Auto-rotating a symmetric key and then deleting old CryptoKeyVersions.** Rotation
  creates a new primary version for new encrypts; old versions must stay `ENABLED` to
  decrypt data written before the rotation. Destroying one is a mandatory 24-hour
  `DESTROY_SCHEDULED` delay and then cryptographically permanent data loss.
- **Assuming Cloud SQL IAM auth means no more passwords, full stop.** MySQL cannot be
  forced IAM-only — native password users keep working unless you separately revoke
  them. Postgres and MySQL also truncate usernames differently; a script that works
  against one engine will silently create the wrong username on the other.
  - **Secret Manager "rotation" is a Pub/Sub reminder, not automatic credential
  rotation.** `--rotation-period` fires a `SECRET_ROTATE` notification; nothing
  rotates the actual credential unless something is subscribed and acts on it.
- **`force_https=True` behind a TLS-terminating load balancer.** Redirect-loops in
  production because the app only ever sees plaintext HTTP internally — test the
  actual deployed path, not just `flask run` locally.
- **Vendoring GoogleCloudPlatform/flask-talisman by exact URL.** Google archived it
  2026-04-18; keep using the `flask-talisman` PyPI package (unchanged name) but point
  internal references at the `wntrblm/flask-talisman` fork it now ships from.
- **Custom Org Policy constraints only support `CREATE`/`UPDATE` method types**, and
  the CEL condition is capped at 1000 characters — logic that needs `DELETE`
  coverage or more complex expressions belongs in Policy Controller/Rego instead.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/iam-and-workload-identity-federation.md` | Killing service account keys, wiring WIF for GitHub Actions/GitLab/AWS or Workload Identity Federation for GKE, setting up WWAuth for Windows/AD Kerberos workloads, or designing least-privilege IAM (custom roles, Conditions, Deny policies). |
| `references/org-policy-and-policy-as-code.md` | Choosing between Org Policy (managed or custom constraints) and policy-as-code, wiring `gcloud beta terraform vet` into CI, installing/configuring Policy Controller and its bundles, or looking up an exact `policy-library` constraint template. |
| `references/kms-hsm-integrations.md` | Designing a KMS key hierarchy, setting up CMEK on a GCP service, rotating keys, or integrating Cloud HSM with a legacy PKCS#11 or Windows CNG crypto stack. |
| `references/secrets-and-cloudsql-iam.md` | Enabling Cloud SQL IAM database authentication on Postgres or MySQL, syncing DB roles to Workspace groups with GroupSync, or managing Secret Manager access/rotation. |
| `references/app-hardening-talisman.md` | Adding flask-talisman security headers, rolling out a CSP safely, debugging a local-dev or load-balancer HTTPS redirect issue, or layering IAP/Binary Authorization/Cloud Armor around a Flask app. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com`
(IAM, Organization Policy, KMS, Cloud SQL, Secret Manager, Policy Controller
sections), the `GoogleCloudPlatform` GitHub org for the named repos, and `gcloud
<command> --help` against the operator's actual installed SDK version — check each
repo's `archived` state before treating it as a live upstream, not just its docs.
