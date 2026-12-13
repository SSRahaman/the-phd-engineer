# Sensitive Data Protection, Model Armor, Secret Manager, CA Service — production deep dive

Table of contents: [The rebrand](#the-rebrand-cloud-dlp--sensitive-data-protection) ·
[InfoTypes and inspection](#infotypes-and-inspection) ·
[De-identification transforms](#de-identification-transforms) ·
[A complete Python sample](#a-complete-python-sample) ·
[Model Armor for LLM prompts](#model-armor-for-llm-prompts) ·
[Model Armor vs raw DLP API](#model-armor-vs-raw-dlp-api) ·
[Secret Manager](#secret-manager) ·
[Certificate Authority Service](#certificate-authority-service) ·
[Gotchas](#gotchas)

## The rebrand: Cloud DLP → Sensitive Data Protection

"Cloud DLP" is now marketed as **Sensitive Data Protection** — a family covering data
discovery, inspection, de-identification, and data-risk analysis. The underlying API is
unchanged: it is still the **Cloud Data Loss Prevention API** (`dlp.googleapis.com`),
still uses the `google-cloud-dlp` client libraries, and still uses the same request/
response shapes (`inspectConfig`, `deidentifyConfig`, `content.deidentify`). Nothing
about the wire protocol changed — only the marketing name and the docs URL prefix
(`docs.cloud.google.com/sensitive-data-protection/...`) moved.

## InfoTypes and inspection

Sensitive Data Protection ships **150+ built-in infoTypes** (`PERSON_NAME`,
`EMAIL_ADDRESS`, `PHONE_NUMBER`, `CREDIT_CARD_NUMBER`, `US_SOCIAL_SECURITY_NUMBER`,
`US_DRIVERS_LICENSE_NUMBER`, and many country/domain-specific detectors). Inspection
returns, per match: the **infoType**, a **likelihood** score (confidence), and the
**offset** in the source content. You are not limited to the built-ins — define **custom
infoTypes** via regex, a dictionary word-list, or a "hotword" proximity rule (e.g. only
flag a number as an account ID if it appears near the word "account").

```python
inspect_config = {
    "info_types": [{"name": t} for t in ["PERSON_NAME", "EMAIL_ADDRESS", "PHONE_NUMBER"]],
    "min_likelihood": "POSSIBLE",
    "include_quote": True,
}
```

## De-identification transforms

All transforms are `primitiveTransformation` entries inside an `infoTypeTransformations`
list in a `deidentifyConfig`. Pick based on whether you need the result to be
**reversible**:

| Transform | Config field | Reversible? | What it does |
|---|---|---|---|
| Redaction | `redactConfig: {}` | No | Deletes the matched value entirely. |
| Replacement (static) | `replaceConfig: { newValue: { stringValue: "..." } }` | No | Swaps the match for a fixed string. |
| Replace with infoType | `replaceWithInfoTypeConfig: {}` | No | Swaps the match for its own infoType label, e.g. `Jason` → `[PERSON_NAME]`. |
| Character mask | `characterMaskConfig: { maskingCharacter: "#", numberToMask: 5 }` | No | Partially/fully obscures characters. |
| Crypto hash | `cryptoHashConfig: { cryptoKey: {...} }` | No (one-way) | SHA-256 based pseudonymized surrogate — same input always hashes the same, useful for joins without revealing the value. |
| Date shift | `dateShiftConfig: { lowerBoundDays, upperBoundDays }` | No | Randomly shifts dates within a range, preserving relative ordering/intervals. |
| Format-preserving encryption | `cryptoReplaceFfxFpeConfig: { cryptoKey, commonAlphabet, surrogateInfoType }` | **Yes** | FFX-mode FPE — output has the same shape/length as the input (a 16-digit card number stays a 16-digit-shaped token) and can be reversed with `content.reidentify` using the same key. |
| Bucketing | `bucketingConfig: { buckets: [...] }` | No | Generalizes precise values into ranges (e.g. exact age → age bracket) — trades precision for statistical utility. |

The only reversible option is FPE, and only if `cryptoKey` wraps a **real, persistent
Cloud KMS key** (`kmsWrapped: { wrappedKey, cryptoKeyName }`) — a `transient` key
generates a one-off surrogate that cannot be re-identified later because the key itself
is never persisted. Choose deliberately: transient FPE for "I need a consistent-shaped
placeholder within this one request," KMS-wrapped FPE for "I need to be able to reverse
this later with proper authorization."

`surrogateInfoType` matters when you need to **re-identify**: the de-identified output
is tagged as `INFO_TYPE_NAME(N):surrogate` so a later `content.reidentify` call knows
which transform to reverse.

## A complete Python sample

Verified against current Google Cloud documentation samples (replace-with-infoType
variant — swap `deidentify_config` for any transform from the table above to change
behavior):

```python
from typing import List
import google.cloud.dlp_v2

def deidentify_with_replace_infotype(project: str, item: str, info_types: List[str]) -> None:
    dlp = google.cloud.dlp_v2.DlpServiceClient()
    parent = f"projects/{project}/locations/global"

    inspect_config = {"info_types": [{"name": t} for t in info_types]}

    deidentify_config = {
        "info_type_transformations": {
            "transformations": [
                {"primitive_transformation": {"replace_with_info_type_config": {}}}
            ]
        }
    }

    response = dlp.deidentify_content(
        request={
            "parent": parent,
            "deidentify_config": deidentify_config,
            "inspect_config": inspect_config,
            "item": {"value": item},
        }
    )
    print(response.item.value)
```

## Model Armor for LLM prompts

Model Armor is a **separate, newer service** purpose-built for the LLM request/response
path, not just a UI over the DLP API. It is **stateless** — content is processed in
memory and nothing is persisted unless you explicitly turn on Cloud Logging for it,
which matters both for privacy (nothing lingers by default) and for audit (don't assume
a trail exists if you haven't turned logging on).

Filter categories, evaluated per request/response:

- **Responsible AI safety** — hate speech, harassment, dangerous content, sexually
  explicit content, CSAM. Applied **by default and cannot be turned off**.
- **Prompt injection & jailbreak detection** — flags attempts to manipulate the model via
  crafted input.
- **Sensitive Data Protection integration** — attach an SDP **inspect template** to find
  regulated data (PII, financial identifiers, credentials) in the prompt/response, or a
  **de-identify template** to have Model Armor return the sanitized text with that data
  redacted/replaced rather than just a pass/fail verdict.
- **Malicious URL detection** — phishing/malware-distribution links.
- **Document / image screening** — PDFs, Word, Excel; image screening (OCR + visual
  content analysis) was in preview at verification time — confirm current GA status
  before depending on it for a production gate.

Two operating modes: **Inspect only** (log findings, let the request through) and
**Inspect and block** (reject on a match). Confidence thresholds (Low/Medium/High) are
set per filter inside a **Model Armor template**; a project-wide **floor setting**
establishes the minimum protection every template in the project must meet, so an
individual template can't be configured *weaker* than the org's baseline.

Model Armor sits directly in the request path:

```
user prompt → Model Armor (inspect) → LLM → Model Armor (inspect) → response to user
```

It integrates with Vertex AI Agent Platform / Gemini Enterprise, Apigee, and LangChain
via templates and enforcement policies, and supports multi-language detection (8+
languages at verification time).

## Model Armor vs raw DLP API

| | Model Armor | Raw DLP API |
|---|---|---|
| Best for | LLM request/response pipeline, policy templates, RAI + injection screening bundled in | Custom infoTypes, reversible tokenization (FPE), batch/at-rest scanning (GCS, BigQuery), anything not shaped like an LLM call |
| Statefulness | Stateless by default | Whatever you build around it |
| Setup unit | Template + floor setting | `inspectConfig` / `deidentifyConfig` per call, or reusable `inspectTemplates`/`deidentifyTemplates` resources |
| Reversibility | Delegates to an attached SDP de-identify template if you need it | Full control — you choose the transform |

Reach for Model Armor first for "scrub PII before it hits the LLM" because it bundles
the LLM-specific threats (injection, jailbreak, RAI) you'd otherwise have to build
yourself; drop to the DLP API directly the moment you need a custom infoType, a
reversible token, or to de-identify something that isn't an LLM call at all (a support
ticket queue, a data warehouse export).

## Secret Manager

Replication policy is chosen at secret creation and is **immutable** — there is no
in-place migration between automatic and user-managed, or between regions:

```bash
# Automatic replication (global), optionally CMEK-encrypted with a global-scope key
gcloud secrets create my-secret --data-file=/tmp/secret --kms-key-name=KMS_KEY_RESOURCE_NAME

# User-managed replication, pinned to specific regions
gcloud secrets create my-secret --data-file=/tmp/secret \
  --replication-policy=user-managed --locations=us-central1,us-east1

# Regional secret (single-region resource, not multi-region replication) with a regional CMEK key
gcloud secrets create my-secret --location=us-central1 --data-file=/tmp/secret \
  --regional-kms-key-name=KMS_KEY_RESOURCE_NAME
```

Rules that bite:

- `--kms-key-name` (global CMEK) is only valid with **automatic** replication.
  `--regional-kms-key-name` is only valid for **regional** secrets, and the KMS key's
  location must exactly match the secret's location.
- **CMEK cannot be added after the fact.** A secret created without CMEK stays that way;
  switching requires creating a new secret with CMEK configured and copying versions
  over.
- Secret Manager works with **Cloud KMS Autokey** — let Autokey provision
  correctly-configured keys (protection level, rotation, separation of duties) rather
  than hand-rolling key hierarchy decisions.

Rotation:

```bash
gcloud secrets create my-secret \
  --next-rotation-time="2026-08-01T00:00:00-05:00" \
  --rotation-period="2592000s" \
  --topics=projects/my-project/topics/secret-rotation
```

`--rotation-period` + `--topics` **only sends a Pub/Sub notification on schedule** — it
does not itself generate a new secret value. Something downstream (a Cloud Function, a
Cloud Run job subscribed to that topic) has to actually create the new version and
update whatever consumes the secret; treat this as a rotation *reminder* mechanism, not
automatic rotation.

## Certificate Authority Service

Two workload-optimized tiers, fixed **at CA pool creation** and shared by every CA in
that pool — cannot be changed later:

```bash
gcloud privateca pools create my-pool --location=us-west1 --tier=devops    # or --tier=enterprise (default)
```

| | DevOps tier | Enterprise tier |
|---|---|---|
| Throughput | Up to 25 issuances/sec per CA | Lower volume |
| Certificate tracking | **None** — issued certs aren't stored; only traceable via Cloud Audit Logs if enabled | Full lifecycle: list, describe, **revoke** |
| Best for | Short-lived certs that never need revocation — microservices, containers, session certs, non-persistent VMs | Long-lived certs for devices/user identity where revocation is a real requirement |

```bash
gcloud privateca roots create prod-root --location=us-west1 --pool=my-pool \
  --kms-key-version="projects/pki-project/locations/us-west1/keyRings/kr1/cryptoKeys/k1/cryptoKeyVersions/1" \
  --subject="CN=Example Production Root CA, O=Example Corp" --max-chain-length=1

gcloud privateca subordinates create server-tls-1 --location=us-west1 --pool=my-pool \
  --issuer-pool=my-pool --issuer-location=us-west1 \
  --subject="CN=Example TLS Subordinate CA, O=Example Corp"
```

A subordinate CA's **region can differ from its root's region**, and its signer can be
another CA Service CA or an external CA (`--create-csr` to hand the CSR to an external
issuer instead of `--issuer-pool`).

## Gotchas

- **Model Armor's RAI filter is not optional.** Unlike every other filter category, it
  cannot be disabled — plan for it rather than discovering it mid-integration.
- **Model Armor is stateless by default.** Don't assume a compliance audit trail exists
  for prompt/response screening unless you explicitly enabled Cloud Logging for it.
- **Transient FPE keys are not reversible, ever.** If a future re-identification need is
  even plausible, use a KMS-wrapped key from the start — you cannot retrofit
  reversibility onto data already de-identified with a transient key.
- **Secret Manager replication policy is a one-way door.** Get automatic-vs-user-managed
  and the region list right at creation, or plan on a create-copy-delete migration.
  There is no `gcloud secrets update --replication-policy=...`.
- **Rotation notification is not rotation.** A `--rotation-period` alone doesn't rotate
  anything — verify the Pub/Sub subscriber that's supposed to act on the notification
  actually exists and actually creates a new version.
- **CA Service DevOps tier genuinely cannot revoke.** If there's any chance you'll need
  to revoke a cert issued from a pool, that pool needs to be Enterprise tier from the
  start — this is not a per-certificate choice, it's fixed at pool creation.
- **DLP infoType `min_likelihood` defaults matter.** A too-low threshold
  (`VERY_UNLIKELY`) floods results with false positives; a too-high one
  (`VERY_LIKELY`) silently misses real matches. `POSSIBLE` is a reasonable starting
  point for redaction pipelines where over-redacting is the safer failure mode.

## Primary sources

- [Sensitive Data Protection documentation](https://docs.cloud.google.com/sensitive-data-protection/docs)
- [De-identifying sensitive data](https://docs.cloud.google.com/sensitive-data-protection/docs/deidentify-sensitive-data)
- [Custom infoType detectors](https://docs.cloud.google.com/sensitive-data-protection/docs/creating-custom-infotypes)
- [Format-preserving encryption (FPE) samples](https://cloud.google.com/sensitive-data-protection/docs/samples/dlp-deidentify-fpe)
- [How Sensitive Data Protection can help secure generative AI workloads](https://cloud.google.com/blog/products/identity-security/how-sensitive-data-protection-can-help-secure-generative-ai-workloads)
- [Model Armor overview](https://docs.cloud.google.com/model-armor/overview)
- [Secret Manager overview](https://docs.cloud.google.com/secret-manager/docs/overview) ·
  [Enable CMEK for Secret Manager](https://docs.cloud.google.com/secret-manager/docs/cmek)
- [Certificate Authority Service overview](https://docs.cloud.google.com/certificate-authority-service/docs/ca-service-overview) ·
  [Select the operation tiers](https://docs.cloud.google.com/certificate-authority-service/docs/tiers)
