---
name: gcp-devsecops-supply-chain-devops
description: >-
  Secure the GCP build-to-deploy software supply chain: SLSA v1.0 build provenance from
  Cloud Build, KMS-signed Binary Authorization attestations/attestors with policy gates
  and continuous validation (simple-signing, Sigstore checks), Artifact Analysis scanning
  (automatic and on-demand `gcloud artifacts docker images scan`), Assured OSS
  dependencies, a secured inner loop (Cloud Workstations, Skaffold/Jib/Minikube), VPC
  Service Controls perimeters (ingress/egress rules, dry-run mode), and PII redaction for
  LLM prompts via Sensitive Data Protection (the Cloud DLP rebrand) and Model Armor, plus
  Secret Manager, Cloud KMS, and Certificate Authority Service. Use this whenever a task
  touches supply-chain security, SLSA, Binary Authorization, container/artifact
  scanning, VPC-SC perimeters, or scrubbing PII before it reaches an LLM —
  even phrased casually as "block unsigned images from deploying," "scan this image
  before it ships," or "lock down this project so data can't leak out." Part of the
  **DevOps skills collection** (its name ends in `-devops`) — when the user asks to
  "load all devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# GCP DevSecOps & software supply chain — SLSA, Binary Authorization, VPC-SC, DLP

Google's supply-chain security story is evidence-based, not vibes-based: every stage
produces a signed artifact that the next stage checks before it trusts anything.
**Provenance** (SLSA, from Cloud Build) answers "how was this built and from what."
**Attestation** (Binary Authorization, KMS- or Sigstore-signed) answers "who or what
process vouches for this specific digest." **Scan results** (Artifact Analysis, Assured
OSS) answer "what's actually inside it, and is any of that known-bad." None of these
three signals substitutes for the others — a provenance record proves the build was
honest, not that the code is safe; a scan proves the code is clean today, not that it
was built honestly. Binary Authorization is the one chokepoint that reads attestations
(and, indirectly, whatever process required before an attestation was signed) and turns
them into a hard gate at deploy time — everything else in this skill either produces
evidence Binary Authorization can check, or narrows the blast radius (VPC-SC, DLP,
Workstations) if a bad actor gets past the gate anyway. Google's own umbrella term for
this bundle is **Software Delivery Shield**: dev environment (Cloud Workstations) →
software supply (Assured OSS, Artifact Registry, Artifact Analysis) → CI/CD (Cloud
Build, Cloud Deploy, SLSA) → production (GKE, Cloud Run) — four pillars tied together by
Binary Authorization as the enforcement thread running through all of them. This
SKILL.md is the map; depth lives in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

Commands below were cross-checked against the installed `gcloud` SDK (**575.0.0**, core
**2026.06.26**) via `--help`, and against `docs.cloud.google.com`. Re-verify anything
version-sensitive before relying on it — flag syntax shifts release to release, and two
items below (marked) had inconsistent alpha/beta docs at verification time.

| Thing | State | Notes |
|---|---|---|
| **Cloud Build SLSA provenance** | Opt-in, not automatic | Requires `options.requestedVerifyOption: VERIFIED` in the build config, **and** the image must be pushed via the top-level `images:` field so Cloud Build itself does the push to Artifact Registry — a bare `docker push` build step does not generate provenance. SLSA v0.1 and v1.0 both supported; Cloud Build reaches **SLSA Build Level 3**. `references/slsa-provenance-binary-authorization.md` |
| **Binary Authorization attestation creation** | GA path vs BETA shortcut | `gcloud container binauthz attestations create` (manual: payload → KMS-sign → attach) is stable/GA and CI-agnostic. `gcloud beta container binauthz attestations sign-and-create` (one-shot sign+attach) exists in **both** the `alpha` and `beta` tracks per Google's own SDK reference pages — treat it as pre-GA and confirm against your installed SDK before scripting it. `references/slsa-provenance-binary-authorization.md` |
| **Continuous validation (CV)** | Detective, not preventive | CV re-checks images on **already-running** Pods on a schedule and only **logs** `NON_CONFORMANT` to Cloud Logging (`checkType`, verdict) — it never blocks or evicts. Two check types: simple-signing attestation check (uses Artifact Analysis notes) and Sigstore signature check (Artifact Registry only, signatures stored with the image, no notes involved). `references/slsa-provenance-binary-authorization.md` |
| **Artifact Analysis scan freshness** | Time-boxed | Automatic scans fire once per image **digest** on push (re-tagging doesn't rescan). Vulnerability metadata keeps updating only while the image is pulled at least once every **30 days**; after **90 days** with no pulls, metadata stops updating entirely and needs a manual rescan. Automatic language coverage (Go, Java, Node.js, Python) is narrower than on-demand coverage (adds PHP, Ruby, Rust, .NET). `references/artifact-scanning-assured-oss.md` |
| **Assured OSS tiers** | Free + Premium | Free tier: Java/Go/Python, 1,000+ packages, manual virtual-repo setup, Google-managed project. Premium (requires Security Command Center Premium/Enterprise): adds JavaScript, automated provisioning into your own project, Google-signed universal package metadata. Both tiers ship SPDX SBOMs and CycloneDX VEX statements. `references/artifact-scanning-assured-oss.md` |
| **Sensitive Data Protection / Model Armor** | Cloud DLP rebrand + new LLM-specific layer | "Cloud DLP" is now branded **Sensitive Data Protection**; the API name and endpoint (`dlp.googleapis.com`, DLP API) are unchanged. **Model Armor** is a separate, newer, stateless service purpose-built for LLM prompt/response screening (RAI, prompt-injection/jailbreak, malicious URLs) that calls into Sensitive Data Protection for the PII-redaction piece — reach for Model Armor first for an LLM request/response pipeline, drop to the raw DLP API when you need custom infoTypes, reversible tokenization, or batch/at-rest scanning. `references/sensitive-data-protection-secrets.md` |
| **VPC Service Controls dry-run** | A parallel config on the same perimeter object | `gcloud access-context-manager perimeters dry-run {create,update,describe,enforce,enforce-all,list,drop}` — dry-run and enforced policy live on the same perimeter resource as two separate configs; `enforce`/`enforce-all` promotes dry-run to the real, blocking policy. `references/vpc-service-controls.md` |
| **Cloud Workstations** | GA, ephemeral-compute model | Workstations run on ephemeral Compute Engine VMs with a persistent disk for state; cluster/config/workstation is a three-level hierarchy; supports VPC-SC, fully private ingress/egress, and ships Gemini Code Assist. `references/inner-loop-skaffold-workstations.md` |
| **Certificate Authority Service tiers** | Fixed at pool creation | `gcloud privateca pools create --tier=devops\|enterprise` (default `enterprise`). DevOps tier: up to 25 issuances/sec, **no revocation tracking** — short-lived certs only. Enterprise tier: full lifecycle (list/describe/revoke). Tier cannot be changed after pool creation. `references/sensitive-data-protection-secrets.md` |
| **Software Delivery Shield** | Google's umbrella framing, not a separate product to enable | Four pillars: dev environment (Cloud Workstations) → software supply (Assured OSS, Artifact Registry, Artifact Analysis) → CI/CD (Cloud Build, Cloud Deploy, SLSA L3) → production (GKE, Cloud Run) — Binary Authorization is the policy thread running through all four. Useful as a map of "what counts as in-scope," not a thing you turn on. |

## The mental models that drive everything

1. **Trust is evidence, not vibes.** Provenance, attestation, and scan results are three
   independent signals answering three different questions (how was it built / who
   vouches for it / what's inside it). Binary Authorization policy is where they get
   combined into a single deploy-time decision. → `references/slsa-provenance-binary-authorization.md`
2. **The deploy-time gate and continuous validation are different policies with
   different failure modes.** The deploy-time policy blocks (or, in dry-run/"Audit Log
   Only" mode, just logs) at admission. Continuous validation policy runs against a
   *separate* platform policy and only ever writes a log entry for Pods that are already
   running — treat CV findings as an alert queue, not a firewall. → `references/slsa-provenance-binary-authorization.md`
3. **Scan results have an expiry clock.** A clean scan from four months ago on an image
   nobody has pulled since is not evidence the image is safe today — Artifact Analysis
   stops refreshing metadata after 30 days of no pulls and archives it after 90.
   Assured OSS and CVE-gated pipeline steps only cover what they scanned, when they
   scanned it. → `references/artifact-scanning-assured-oss.md`
4. **The inner loop is attack surface too.** A laptop holding cloned source and live
   cloud credentials is now the soft target — Cloud Workstations moves that loop inside
   the VPC (VPC-SC, private ingress/egress, ephemeral compute, no source on local
   disks), and Skaffold + Jib + Minikube keep the edit-build-deploy cycle fast without a
   Dockerfile, a local Docker daemon, or a laptop-resident registry credential doing
   more than it needs to. → `references/inner-loop-skaffold-workstations.md`
5. **A service perimeter is a second, orthogonal trust boundary.** IAM answers "who";
   VPC-SC answers "from where, to which service, and does this request cross a
   boundary" — regardless of how well-authenticated the caller is. Dry-run mode is not
   a toy: enable it with an empty policy first, mine the audit log for the methods your
   workloads actually call, then write ingress/egress rules from what you observed,
   never from a guess. → `references/vpc-service-controls.md`
6. **Redacting an LLM prompt is a data-flow decision, not a filter toggle.** Decide
   up front whether you need pass/fail (block) or transform-and-continue (de-identify),
   and whether the redaction must be reversible (KMS-backed crypto token, re-identifiable
   later by the same key) or one-way (redact/hash, gone for good). Model Armor packages
   the common LLM case; the DLP API underneath it is where the reversibility and
   custom-infoType decisions actually get made. → `references/sensitive-data-protection-secrets.md`

## SLSA provenance and Binary Authorization — evidence in, gate out

Turn on provenance generation explicitly — it is not a background freebie:

```yaml
# cloudbuild.yaml
steps:
  - name: gcr.io/cloud-builders/docker
    args: ['build', '-t', '$_IMAGE', '.']
images: ['$_IMAGE']          # required: Cloud Build must do the push itself
options:
  requestedVerifyOption: VERIFIED   # build FAILS if provenance can't be generated
```

Retrieve and validate it with `gcloud artifacts docker images describe IMAGE
--show-provenance --format=json`, or the `slsa-verifier` CLI
(`go install github.com/slsa-framework/slsa-verifier/v2/cli/slsa-verifier@latest`)
against `SOURCE_URI` and `BUILDER_ID`. Binary Authorization then turns a KMS-signed
attestation into a deploy-time gate: create a Cloud KMS asymmetric-signing key
(`ec-sign-p256-sha256`), an Artifact Analysis note, an attestor bound to that note and
key, a policy rule requiring the attestor, and grant `roles/binaryauthorization.attestorsVerifier`
to whatever deploys. Full attestor/note/policy setup, the three signing paths (GA manual,
Cloud-Build-native community builder, BETA one-shot), continuous validation, and
breakglass syntax for both GKE and Cloud Run → `references/slsa-provenance-binary-authorization.md`.

## Artifact scanning and Assured OSS — know what's inside, before and after

Automatic scanning is push-triggered and digest-scoped; on-demand scanning is yours to
schedule and covers more ecosystems:

```bash
gcloud artifacts docker images scan IMAGE_URI --remote --location=us
gcloud artifacts docker images list-vulnerabilities SCAN_RESOURCE --location=us
```

Wire a severity gate into a Cloud Build pipeline by piping `list-vulnerabilities` output
through a `grep -Exq` check against a `_SEVERITY` substitution ('"CRITICAL|HIGH"') and
`exit 1` on a match — full four-step (build → scan → gate → push) `cloudbuild.yaml`,
Assured OSS virtual-repository setup (`--upstream-policy-file` pointing at
`projects/cloud-aoss/locations/us/repositories/cloud-aoss-{java,python}`), and the
free-vs-premium tier boundary → `references/artifact-scanning-assured-oss.md`.

## Cloud Workstations, Skaffold, Jib, Minikube — move the inner loop inside the perimeter

`gcloud workstations clusters create` → `gcloud workstations configs create` →
`gcloud workstations create` is the hierarchy; developers then connect via the
browser IDE, Cloud Code (VS Code/JetBrains), or `gcloud workstations ssh`. Put the
cluster inside a VPC-SC perimeter and keep `storage.googleapis.com` and
`artifactregistry.googleapis.com` VPC-accessible, or image pulls into the workstation
break. Skaffold drives the watch-build-push-deploy loop; Jib containerizes Java without
a Dockerfile or a local Docker daemon (wired into Skaffold via `build.artifacts[].jib:
{}`); Minikube is the default local single-node target when you're not deploying
straight to a remote GKE/Workstations context. Full command reference, VPC-SC egress
gotchas, and a worked `skaffold.yaml` → `references/inner-loop-skaffold-workstations.md`.

## VPC Service Controls — the perimeter around your data

Access policy (org- or folder/project-scoped container) → access levels (CEL or basic
IP/device conditions) → service perimeters (`regular`, one project membership max, or
`bridge`, empty restricted-service/access-level lists) → ingress/egress rules for
anything that must legitimately cross the boundary:

```bash
gcloud access-context-manager perimeters create PERIMETER --policy=POLICY_ID \
  --title="Prod Data" --resources=projects/12345 \
  --restricted-services=storage.googleapis.com,bigquery.googleapis.com \
  --ingress-policies=ingress.yaml --egress-policies=egress.yaml
```

Never hand-write ingress/egress policy from a guess — put an empty-policy perimeter into
dry-run first (`gcloud access-context-manager perimeters dry-run create`), mine
`protoPayload.metadata.dryRun="true"` entries out of the policy audit log for the methods
actually being called, write the rules from that, then `... dry-run enforce`. Full YAML
schema for ingress/egress policies, the six-stage setup sequence, and the log filters →
`references/vpc-service-controls.md`.

## Sensitive Data Protection, Model Armor, and secrets — redact, encrypt, rotate

For an LLM request/response pipeline, put **Model Armor** in front of it (inspect-only or
inspect-and-block, per-filter confidence thresholds, project-wide floor settings) rather
than calling DLP directly — it already wraps Sensitive Data Protection for the PII piece
and adds prompt-injection/jailbreak/malicious-URL/RAI screening. Model Armor is stateless
by default and only persists anything if you explicitly turn on Cloud Logging. When you
need custom infoTypes, reversible tokenization, or to de-identify data at rest (GCS,
BigQuery) rather than in an LLM request, call the DLP API directly — `redactConfig`,
`replaceConfig`, `characterMaskConfig`, `cryptoHashConfig`, `dateShiftConfig`, and
`cryptoReplaceFfxFpeConfig` (format-preserving encryption, the only reversible one, and
only if backed by a real — not transient — Cloud KMS key) are the primitive transforms.
Secret Manager replication policy (`automatic` + global CMEK via `--kms-key-name`, or
`user-managed` + regional CMEK via `--regional-kms-key-name`) is immutable after
creation — plan it before you create secrets, not after. Full DLP transform reference
with JSON, Model Armor filter categories, Secret Manager rotation wiring, and
Certificate Authority Service tier tradeoffs → `references/sensitive-data-protection-secrets.md`.

## Production checklist / pitfalls that actually bite

- **Assuming provenance is automatic.** It is not — no `requestedVerifyOption: VERIFIED`
  plus top-level `images:` field, no provenance, and Binary Authorization has nothing
  to check even if you wired a provenance-requiring rule.
- **Treating continuous validation as a firewall.** It only logs. If you need a running
  Pod actually stopped for a policy violation, that has to come from somewhere else
  (an alert-driven eviction, a separate enforcement loop) — CV alone will not do it.
- **Trusting an old scan.** No re-pull in 30 days means stale vulnerability metadata; no
  re-pull in 90 means no metadata updates at all. Rescan on a schedule for anything
  long-lived, don't rely on the scan from when the image was built.
- **Note/attestor IAM mismatches.** The signer needs `containeranalysis.notes.attacher`
  on the note; the *verifier* (whoever deploys) needs
  `roles/binaryauthorization.attestorsVerifier` on the attestor, potentially cross-project
  if the attestor lives in a different project than the deployer.
- **Cloud Run only supports the default Binary Authorization rule** — no per-service
  rules the way GKE supports per-cluster/namespace/service-account rules. Design the
  policy accordingly.
- **Breakglass is audit-logged regardless of outcome**, and it is a blunt instrument —
  Cloud Run's `--breakglass=JUSTIFICATION` or the annotation form bypasses enforcement
  for *all subsequent deployments* until removed, not just the one deploy you meant to
  unblock.
- **Mixing a project into more than one regular VPC-SC perimeter.** Not allowed — a
  project belongs to at most one regular perimeter (bridge perimeters are the mechanism
  for cross-perimeter sharing).
- **Forgetting VPC-accessible services for Cloud Workstations.** Restrict
  `workstations.googleapis.com` without restricting `compute.googleapis.com` alongside
  it, or without VPC-allowing `storage.googleapis.com`/`artifactregistry.googleapis.com`,
  and workstation creation or image pulls fail in confusing ways.
- **Secret Manager replication policy is immutable.** Picking `automatic` and later
  needing regional CMEK (or vice versa) means creating a new secret, copying versions,
  and deleting the old one — there is no in-place migration.
- **Secret Manager rotation notifications are not rotation.** `--rotation-period` +
  `--topics` fires a Pub/Sub notification on schedule; something still has to actually
  create the new secret version and update the consumer.
- **CA Service DevOps tier cannot revoke certificates.** It's optimized for high-volume
  short-lived issuance and doesn't track issued certs for revocation at all — pick
  Enterprise tier up front if you'll ever need to revoke, because the tier is fixed at
  pool creation.
- **Assured OSS Premium and Assured Workloads IL4 both gate on other subscriptions** —
  Premium AOSS needs Security Command Center Premium/Enterprise; IL4 Premium is a +20%
  charge on top of Assured Workloads and routes support to US-Persons-only staff. Budget
  for these before promising them in a design doc.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/slsa-provenance-binary-authorization.md` | Turning on Cloud Build provenance, standing up an attestor and Cloud KMS signing key, writing a Binary Authorization policy, configuring continuous validation, or using breakglass. |
| `references/artifact-scanning-assured-oss.md` | Wiring CVE-severity gating into a Cloud Build pipeline, choosing automatic vs on-demand scanning, or setting up Assured OSS as a dependency source. |
| `references/inner-loop-skaffold-workstations.md` | Standing up Cloud Workstations, wiring Skaffold + Jib for a Dockerfile-less Java inner loop, or targeting Minikube locally vs GKE/Cloud Workstations remotely. |
| `references/vpc-service-controls.md` | Designing an access policy/access-level/perimeter hierarchy, writing ingress/egress rules, or running a perimeter through dry-run before enforcing it. |
| `references/sensitive-data-protection-secrets.md` | Redacting or de-identifying PII (including LLM prompts/responses with Model Armor), choosing a DLP transform, configuring Secret Manager replication/CMEK/rotation, or picking a Certificate Authority Service tier. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com`
(Binary Authorization, Artifact Analysis, Assured Open Source Software, VPC Service
Controls, Sensitive Data Protection, Model Armor, Secret Manager, Certificate Authority
Service sections) and `gcloud <command> --help` against the operator's actual installed
SDK version — several commands in this domain (Binary Authorization's `sign-and-create`
in particular) are still pre-GA and shift release to release.
