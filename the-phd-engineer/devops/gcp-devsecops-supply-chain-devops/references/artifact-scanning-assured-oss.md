# Artifact scanning and Assured OSS — production deep dive

Table of contents: [Automatic vs on-demand scanning](#automatic-vs-on-demand-scanning) ·
[On-demand scanning commands](#on-demand-scanning-commands) ·
[CVE gating in a Cloud Build pipeline](#cve-gating-in-a-cloud-build-pipeline) ·
[Scan freshness and expiry](#scan-freshness-and-expiry) ·
[Assured OSS](#assured-oss) ·
[Setting up Assured OSS access](#setting-up-assured-oss-access) ·
[Signing your own artifacts](#signing-your-own-artifacts-cosignsigstore) ·
[Gotchas](#gotchas)

## Automatic vs on-demand scanning

Artifact Analysis (the current name — Google's docs no longer use "Container Analysis"
for this product surface, though the underlying Container Analysis API/notes/occurrences
model is still what powers Binary Authorization attestations) offers two scanning
engines with different triggers and different coverage:

| | Automatic scanning | On-demand scanning |
|---|---|---|
| Trigger | Every push to Artifact Registry, once per image **digest** | You, via `gcloud` or API, on your own schedule |
| Re-tag behavior | Adding/moving a tag does **not** trigger a new scan (scans are digest-scoped) | Rescan any digest whenever you want |
| OS packages | Alpine, Debian, Ubuntu, RHEL, CentOS, Rocky Linux, others | Same OS coverage |
| Language packages | Go, Java, Node.js, Python | Go, Java, Node.js, Python, **plus** PHP, Ruby, Rust, .NET |
| Where it runs | Registry-side, no local tooling | Local machine, CI runner, or against a remote registry image |
| Price | $0.26 per scan | $0.26 per scanned image |

Enable/disable the automatic engine per project with the Artifact Analysis API toggle
(`gcloud services enable containerscanning.googleapis.com` to turn it on; disabling is a
project-level setting in the console/API, not a single `gcloud` flag at the time of
writing — verify current toggle mechanics against
[Enable or disable automatic scanning](https://docs.cloud.google.com/artifact-analysis/docs/enable-automatic-scanning)
before relying on a specific command).

## On-demand scanning commands

```bash
# Kick off a scan — works on a registry image (Artifact Registry or Container Registry)
# or a local image. --remote scans an image that's already pushed; omit it for local.
gcloud artifacts docker images scan \
  us-west1-docker.pkg.dev/my-project/my-repo/my-image@sha256:abcdef \
  --remote --location=us-west1

# The scan command prints a scan resource name; use it to list findings once complete
gcloud artifacts docker images list-vulnerabilities \
  projects/my-project/locations/us-west1/scans/SCAN_ID \
  --location=us-west1

# Long-running scans (e.g. large images) can be polled as an operation
gcloud artifacts docker images get-operation OPERATION_ID
```

`--location` defaults to the `us` multi-region if omitted; pin it to match where you
want the analysis performed (data residency, latency to your pipeline). Local scans
(`gcloud artifacts docker images scan ubuntu:latest --location=asia`, no `--remote`)
scan an image that exists only on the machine running the command — handy for
pre-push gating without ever touching the registry.

## CVE gating in a Cloud Build pipeline

A four-step pattern: build, scan, evaluate severity, push only if clean.

```yaml
# cloudbuild.yaml
steps:
  - id: build
    name: gcr.io/cloud-builders/docker
    args: ['build', '-t', '${_IMAGE}', '.']

  - id: scan
    name: gcr.io/google.com/cloudsdktool/cloud-sdk
    entrypoint: bash
    args:
      - -c
      - |
        gcloud artifacts docker images scan ${_IMAGE} --location=us --format='value(response.scan)' \
          > /workspace/scan_id.txt

  - id: check-severity
    name: gcr.io/google.com/cloudsdktool/cloud-sdk
    entrypoint: bash
    args:
      - -c
      - |
        gcloud artifacts docker images list-vulnerabilities $(cat /workspace/scan_id.txt) \
          --format='value(vulnerability.effectiveSeverity)' \
        | if grep -Exq "${_SEVERITY}"; then
            echo "Blocking: found vulnerabilities matching ${_SEVERITY}"; exit 1;
          else
            exit 0;
          fi

  - id: push
    name: gcr.io/cloud-builders/docker
    args: ['push', '${_IMAGE}']

substitutions:
  _IMAGE: us-docker.pkg.dev/${PROJECT_ID}/my-repo/my-image:${SHORT_SHA}
  _SEVERITY: '"CRITICAL|HIGH"'
```

```bash
gcloud builds submit --substitutions=_SEVERITY='"CRITICAL|HIGH"'
```

This pipeline only blocks on severities you explicitly list in `_SEVERITY` — anything
not matched by the regex (e.g. `MEDIUM`/`LOW` if you only listed `CRITICAL|HIGH`) is
allowed through silently. Widen the regex deliberately, don't assume "scanned" means
"nothing below the bar got through."

## Scan freshness and expiry

Vulnerability databases change daily; a scan result is a snapshot. Artifact Analysis
keeps metadata current only under specific conditions:

- New/updated vulnerability data from upstream sources is ingested **multiple times a
  day**, and previously-scanned images are automatically re-evaluated against it — but
  **only if the image has been pulled within the last 30 days.**
- After **30 days** with no pull, metadata stops updating.
- After **90 days** with no pull, metadata is archived entirely — a fresh manual rescan
  is required to get current results again.

Practical implication: a long-lived base image that's rarely re-pulled (an old batch job
image, a rarely-deployed DR image) can look "clean" in the console while actually
carrying months-stale vulnerability data. Rescan on a schedule for anything long-lived,
independent of whether it's being pulled.

## Assured OSS

Assured OSS republishes over 1,000 of the most popular Java, Go, and Python packages
(TensorFlow, Pandas, Scikit-learn, and similar high-traffic ML/data packages included)
after Google's own security team has scanned, fixed, and continuously monitored them.
What you get beyond the raw package:

- **Assured SBOMs** in SPDX format — real dependency manifests, not just a version pin.
- **VEX statements** in CycloneDX format — machine-readable "this CVE does/doesn't
  actually affect this package as shipped" exploitability context.
- **Signed, tamper-evident provenance** — the same trust chain concept as SLSA, applied
  to the dependency instead of your own build.
- **Active remediation** — Google finds and fixes new vulnerabilities in the curated set
  on an ongoing basis, not a one-time scan at publish time.

| | Free tier | Premium tier |
|---|---|---|
| Cost | No cost | Requires Security Command Center Premium or Enterprise |
| Ecosystems | Java, Go, Python | Java, Go, Python, **+ JavaScript** |
| Setup | Manual (you configure the virtual/remote repo) | Automated provisioning |
| Repository ownership | Google-managed project | Provisioned into your own project |
| Package metadata | Standard | Universal, Google-signed metadata |

## Setting up Assured OSS access

**Prerequisite (both tiers):** submit your Artifact Registry Service Agent's identity
through the Assured OSS Customer Enablement process so Google can grant it read access
to the Google-managed Assured OSS repository.

**Recommended: virtual repository** (single access point, Assured-OSS-type repos
perform server-side security checks on top of just proxying):

```bash
gcloud artifacts repositories create my-aoss-proxy \
  --repository-format=maven --location=us \
  --mode=virtual-repository \
  --upstream-policy-file=policies.json
```

`policies.json` (repeat per ecosystem, one virtual repo per format — Maven and Python
need separate virtual repositories since Artifact Registry virtual repos are
single-format):

```json
[
  { "id": "AOSS Java", "repository": "projects/cloud-aoss/locations/us/repositories/cloud-aoss-java", "priority": 100 }
]
```

```json
[
  { "id": "AOSS Python", "repository": "projects/cloud-aoss/locations/us/repositories/cloud-aoss-python", "priority": 100 }
]
```

The virtual repository must live in the **same Google Cloud region** as the Assured OSS
repository it proxies. Virtual-repository access is a **free-tier-only** mechanism —
Premium tier provisions repositories into your project automatically instead.

**Alternative: direct URL, primary-with-fallback.** Point your build tool straight at
the Assured OSS-backed endpoint, which serves Assured packages first and falls back to
the public upstream:

```
Maven:  https://us-maven.pkg.dev/cloud-aoss/java
Python: https://us-python.pkg.dev/cloud-aoss/python
```

**Alternative: remote repository proxy**, if you're standardizing through a broader
artifact manager (JFrog Artifactory, Sonatype Nexus) rather than Artifact Registry
directly — same underlying service-agent grant, configured as a remote upstream in that
tool instead of a native Artifact Registry virtual repo.

## Signing your own artifacts (cosign/Sigstore)

Assured OSS covers *dependencies you consume*; for artifacts *you produce*, sign with
`cosign` backed by a Cloud KMS key so the private key material never leaves KMS:

```bash
cosign sign --key gcpkms://projects/PROJECT/locations/us-east1/keyRings/RING/cryptoKeys/KEY \
  us-docker.pkg.dev/PROJECT/REPO/IMAGE@sha256:DIGEST

cosign verify --key gcpkms://projects/PROJECT/locations/us-east1/keyRings/RING/cryptoKeys/KEY \
  us-docker.pkg.dev/PROJECT/REPO/IMAGE@sha256:DIGEST
```

This is a **different trust mechanism** from Binary Authorization's native attestation
flow (`references/slsa-provenance-binary-authorization.md`) even though both can use the
same underlying Cloud KMS key: cosign signatures live with the image in the registry;
Binary Authorization's simple-signing attestations live in an Artifact Analysis note.
Binary Authorization's **Sigstore signature check** (a continuous-validation check type)
is what reads cosign-style signatures for policy purposes — it supports Artifact
Registry only and, unlike the simple-signing check, needs no note or attestor IAM setup
at all, since it verifies whatever signature is already attached to the image.

## Gotchas

- **Automatic scanning is digest-scoped, not tag-scoped.** Pushing `myimage:latest`
  pointing at an already-scanned digest does not trigger a rescan — if you need a fresh
  scan on re-tag, trigger an on-demand scan explicitly.
- **Automatic and on-demand cover different language ecosystems.** If you ship PHP,
  Ruby, Rust, or .NET packages, automatic scanning silently doesn't cover them — you
  need on-demand scanning in the pipeline for those.
- **A "clean" scan expires.** See freshness section above — don't treat an old clean
  scan as current evidence for a long-lived, rarely-pulled image.
- **The severity gate only blocks what you list.** `_SEVERITY='"CRITICAL|HIGH"'` doesn't
  block `MEDIUM` — decide your bar deliberately, and revisit it; default GCP samples
  ship with `CRITICAL|HIGH` as an example threshold, not a mandate.
- **Assured OSS virtual repositories are Maven/Python-format-specific.** One virtual
  repo per package format — don't expect a single virtual repo to proxy both Java and
  Python upstreams.
- **Assured OSS Premium is gated behind Security Command Center Premium/Enterprise.**
  Confirm that dependency (and its cost) is in scope before promising Premium-tier
  features like JavaScript coverage or automated provisioning in a design doc.

## Primary sources

- [Artifact analysis and vulnerability scanning](https://docs.cloud.google.com/artifact-registry/docs/analysis)
- [Container scanning overview](https://docs.cloud.google.com/artifact-analysis/docs/container-scanning-overview)
- [Types of scanning](https://docs.cloud.google.com/artifact-analysis/docs/scanning-types)
- [Use On-Demand Scanning in your Cloud Build pipeline](https://docs.cloud.google.com/artifact-analysis/docs/ods-cloudbuild)
- [Overview of Assured Open Source Software](https://docs.cloud.google.com/assured-open-source-software/docs/overview)
- [Access Assured OSS packages using a virtual repository](https://docs.cloud.google.com/assured-open-source-software/docs/virtual-repository-access)
- [Artifact Analysis pricing](https://cloud.google.com/artifact-analysis/pricing)
