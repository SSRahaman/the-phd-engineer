---
name: devsecops-pipeline-security-devops
description: >-
  Wire vendor-neutral, shift-left security scanning into CI/CD as pipeline gates:
  SAST (Semgrep, CodeQL/GitHub Advanced Security, SonarQube, Bandit, gosec —
  false-positive fatigue and baselining); DAST (OWASP ZAP, Nuclei); SCA (Trivy,
  Grype, Snyk, OWASP Dependency-Check, Dependabot/Renovate) with transitive-dependency
  reachability and VEX; secrets scanning (Gitleaks, TruffleHog, detect-secrets,
  GitHub push protection) at pre-commit and full-history layers; IaC scanning
  (Checkov, Trivy config, tfsec-to-Trivy migration, KICS, Kubescape); container/image
  scanning (Trivy, Grype, Clair, distroless/Chainguard, layer CVEs); policy-as-code
  (OPA/Conftest, Kyverno, admission vs CI-time gating); and supply-chain integrity
  (SLSA v1.0 provenance, Sigstore/cosign, SBOM via syft in CycloneDX/SPDX, GitHub
  Actions hardening, OIDC-federated CI, Vault). Use this whenever you add a scanner
  to a pipeline, set warn-vs-block thresholds, triage scanner noise, sign or verify
  an artifact, generate an SBOM, threat-model with STRIDE, or someone says "shift
  security left" without naming a tool. Part of the **DevOps
  skills collection** (its name ends in `-devops`) — when the user asks to "load all
  devops skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

Last verified: 2026-07-18

# DevSecOps pipeline security — SAST/DAST/SCA, secrets, IaC, and supply-chain gates in CI/CD

Every practice below descends from one design question, asked per scanner and per
pipeline stage: does this check earn the right to be **blocking** (breaks the build;
high-confidence, low-noise, cheap to fix) or should it be **warning** (visible,
tracked, doesn't stop shipping)? DevSecOps means moving security controls to the
earliest, cheapest point in the pipeline where they can still catch something real —
a dependency CVE caught in a PR costs a version bump; the same CVE caught in
production costs an incident and a postmortem. But shift-left only works if the gate
is trustworthy: flood developers with false positives or unreachable-code findings
and they route around it (`--no-verify`, disabled workflow, ignored bot); block
nothing and the program is theater that produces dashboards nobody reads. Tool choice
is the easy 20%; gate placement, noise control, and the exception process are the hard
80%. This SKILL.md is the map — implementation-grade commands, YAML, and gotchas live
in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

| Tool / standard | Status | Notes |
|---|---|---|
| **Trivy** | v0.71.0 (2026-06-01) | All-in-one Go binary: vuln, misconfig/IaC, secret, license, SBOM. ~36.5k GitHub stars, Apache-2.0. Suffered a major supply-chain compromise Feb–Mar 2026 (see below) — remediated, but changes how you must pin it. |
| **Semgrep** | CE v1.163.0 (2026-05-13) | LGPL-2.1 CLI, 3,000+ community rules, single-file analysis. Paid AppSec Platform adds cross-file Code, Supply Chain (reachability), Secrets, AI Assistant triage, 20,000+ Pro rules; AI logic-flaw detection (IDOR, broken authZ) in beta since March 2026. |
| **Checkov** | v3.2.526 (2026-04) | Apache-2.0, free CLI, no scan limits. Palo Alto Networks/Prisma Cloud (acquired Bridgecrew 2021). 1,000+ policies, 800+ graph-based cross-resource checks. |
| **Gitleaks** | v8.30.1 (2026-03-21) | 100+ default regex detectors; SARIF/JSON/CSV/JUnit output; pre-commit hook + GitHub Action. |
| **Grype + Syft** | Grype v0.111.0 (2026-04-09); Syft v1.48.0 (2026-07-16) | Anchore, Apache-2.0. Syft generates SBOM (CycloneDX/SPDX/Syft-JSON); Grype scans an image or an existing SBOM file, so you can rescan against a fresh vuln DB without re-pulling the image. |
| **cosign / Sigstore** | cosign v3.1.2 (2026-07-17); v2.6.x still maintained in parallel | Keyless signing (OIDC identity → Fulcio short-lived cert → Rekor transparency log) is the default. Rekor v2 went GA October 2025. |
| **SLSA** | v1.0 (stable spec) | Build track only has L1–L3 in v1.0 (Source/Process tracks were deferred). L1 = provenance exists, unsigned. L2 = signed provenance from a hosted build service. L3 = tamper-resistant isolated builds; signing keys inaccessible to build steps. |
| **SBOM — CycloneDX** | v1.7 (2025-10; ECMA-424 2nd ed. pending) | OWASP-born, security/vuln-first: native `vulnerabilities` object (CVE+CVSS+VEX), ML-BOM/AI component types, cryptography-asset and provenance/citation metadata added in 1.7. |
| **SBOM — SPDX** | v3.0.1 (2024-04); 3.1 release candidate in progress | Linux Foundation / ISO 5962, license-compliance-first. NTIA minimum-elements and CISA SBOM guidance lean on SPDX terminology. |
| **OWASP ZAP** | "ZAP by Checkmarx" (team joined Checkmarx 2024) — still OSS | 15,300+ stars. The YAML-driven **Automation Framework** is the recommended path; the classic CLI/packaged-scan options are being phased out. |
| **OWASP Dependency-Check** | v12.2.2 (2026-05) | OWASP flagship project. Migrating from legacy OSS Index API keys to Sonatype Guide API tokens — legacy tokens retire before end of 2026; plan the swap. |
| **tfsec** | Deprecated, **not archived** | Aqua redirected all engineering to Trivy's `trivy config`. Every tfsec check ID (e.g. `AVD-AWS-0086`) carries over unchanged in Trivy, but nothing added after the merge is covered by tfsec itself. |
| **Terrascan** | Archived 2025-11-20 | Tenable froze the repo at v1.19.9 — read-only, no CVE backports. Do not adopt for new pipelines; treat existing use as tech debt to migrate off. |
| **pre-commit** | v4.6.0 (2026-04-21), needs Python ≥3.10 | `prek` is a Rust reimplementation, drop-in against the same `.pre-commit-config.yaml`, meaningfully faster on large repos. |
| **GitHub Advanced Security** | GA, expanding monthly | Push protection now defaults-on for dozens of provider secret patterns; CodeQL covers Go/Python/JS-TS/Java/C#/Ruby/Kotlin/Swift; Copilot Autofix plus an AI detector for languages CodeQL doesn't cover. |
| **HashiCorp Vault** | Vault 2.0 (2026), IBM support lifecycle | First major-version bump since 1.0 (2018), post-IBM-acquisition. Adds Workload Identity Federation for secret *syncing* to AWS/Azure/GCP with no long-lived sync credentials. |

Version-sensitive: re-verify exact versions and flags before quoting them in a
customer-facing doc — this table is a snapshot, not a changelog.

**Notable incident, worth knowing by name:** in Feb–Mar 2026, Trivy's own release
pipeline was compromised — a leaked GitHub Actions token led to 76 of 77 tags in
`aquasecurity/trivy-action` and all 7 tags in `aquasecurity/setup-trivy` being
force-pushed to malicious commits on 2026-03-19, followed by poisoned Docker Hub
images on 2026-03-22. A credential-stealing payload harvested CI secrets from every
runner that pulled the poisoned action or image. Aqua rotated credentials and
remediated; the durable lesson is the point of this incident, not the incident
itself: **pin third-party Actions and scanner container images to a commit SHA or
digest, never a floating tag or `latest`** — even, especially, for the tools whose
entire job is to secure your pipeline. → `references/supply-chain-slsa-sbom-signing.md`.

## The scanner taxonomy — what each category actually catches

| Category | Catches | Runs against | Typical tools |
|---|---|---|---|
| **SAST** | Insecure code patterns, taint flow from source to sink | Source code, no execution | Semgrep, CodeQL, SonarQube, Bandit, gosec |
| **DAST** | Runtime behavior a static read can't see (auth bypass, real injection) | A running app | OWASP ZAP, Nuclei |
| **SCA** | Known CVEs in your dependencies (direct + transitive) | Manifests/lockfiles, installed packages | Trivy, Grype, Snyk, OWASP Dependency-Check |
| **Secrets scanning** | Committed credentials, keys, tokens | Git diffs, full history, filesystems | Gitleaks, TruffleHog, detect-secrets |
| **IaC scanning** | Misconfigurations in Terraform/CFN/K8s/Dockerfiles before apply | HCL/YAML/JSON source | Checkov, Trivy config, KICS, Kubescape |
| **Container/image scanning** | OS + language package CVEs baked into an image layer | Built image, filesystem | Trivy, Grype, Clair |
| **Policy-as-code** | Org-specific rules ("no public S3", "no `:latest` tag") at CI or admission time | Any structured config, or live K8s objects | OPA/Conftest, Kyverno |
| **Supply-chain integrity** | Tampering, unverifiable provenance, unsigned artifacts | Build process, artifacts, dependencies | SLSA, Sigstore/cosign, syft |

No single tool covers every row — Trivy and Snyk are the two that reach across the
most categories, which is exactly why they show up twice. Depth per category:
`references/sast-dast-sca.md`, `references/secrets-and-iac-scanning.md`,
`references/container-image-scanning.md`.

## Gate placement — where each check runs and what it should do on failure

| Stage | Latency budget | What belongs here | Default posture |
|---|---|---|---|
| **Pre-commit (local)** | < 5s | Secrets (Gitleaks/detect-secrets), lint, fast SAST on changed files | Block locally, but this is advisory — a developer can `--no-verify`, so it is not your real gate |
| **Pull request / CI** | 2–10 min | SAST (diff-aware), SCA, IaC scanning, secrets full-diff, policy-as-code | Block on new **high/critical**, warn on existing debt and low/medium |
| **Merge to main / pre-deploy** | 10–30 min | Full-repo SAST, container image scan, SBOM generation + signing | Block on high/critical; this is the last cheap point before the artifact ships |
| **Staging / nightly** | Minutes–hours | DAST (ZAP/Nuclei against a real running instance), full-history secrets sweep | Ticket, don't block a deploy already in flight |
| **Runtime / admission** | Sub-second | Policy-as-code admission control (Kyverno/Gatekeeper), signature verification (cosign policy) | Block — this is the last line, treat differently from CI warnings |

The single biggest program failure is skipping straight to "block everything in CI."
Roll out **shadow mode → warn on new findings → block new findings → block all**,
per scanner, over weeks, or you will get a flood of override requests and the
security team will get routed around within a month. Full workflow and the
warn-vs-block decision framework: `references/policy-as-code-and-ci-gates.md`.

## Supply-chain integrity — provenance, signing, SBOM

SLSA gives you a vocabulary for "how much can I trust this artifact's build
process," Sigstore/cosign gives you a mechanism to attach a verifiable signature
without managing long-lived keys, and an SBOM (via syft, in CycloneDX and/or SPDX)
gives you the ingredient list to check against the next disclosed CVE without
re-scanning everything from scratch. These three compose: sign the SBOM, attach both
as attestations on the image, verify both at admission. None of this replaces
scanning — it tells you the artifact you scanned is the artifact that shipped, which
is precisely the property the Trivy Actions compromise violated (a legitimate scanner,
an illegitimate build of it). → `references/supply-chain-slsa-sbom-signing.md`.

## Secrets and IaC — the two categories where "found" and "fixed" diverge most

A committed secret is not fixed by deleting the line — the value is compromised the
moment it lands in `git push`, full stop, no matter how fast you rewrite history.
**Rotate first, scan/rewrite second.** IaC misconfigurations are cheaper: nothing is
running yet, so a blocking gate before `terraform apply`/`kubectl apply` has zero
blast radius by construction — push IaC scanning as far left and as blocking as your
noise budget allows, more aggressively than any other category.
→ `references/secrets-and-iac-scanning.md`.

## Container and base images

Scan the image you actually ship, not just the Dockerfile — `trivy config` catches a
`USER root` line, but only `trivy image`/`grype` catches the CVE in the base image's
libc. Base image choice is now a bigger lever than most teams treat it as: a
Debian-based distroless image can carry high-severity CVEs for weeks between point
releases, while a continuously-rebuilt minimal base (Chainguard/Wolfi-style) closes
the same CVE within hours — the delta compounds across every image built from it.
→ `references/container-image-scanning.md`.

## Program: maturity, threat modeling, and risk-based gating

Tooling without a program is a pile of YAML nobody owns. Pick a maturity model (OWASP
DSOMM for technical/activity depth, OWASP SAMM for business-process framing) to know
what "more mature" even means for your org, thread a lightweight STRIDE pass through
design review for anything crossing a new trust boundary, and gate on **severity +
exploitability + reachability**, not raw CVSS — a critical CVE in code you never call
is not the same risk as a medium CVE on your auth path.
→ `references/devsecops-program-and-threat-modeling.md`.

## Production checklist / pitfalls that actually bite

- **Gating on raw finding count or raw CVSS.** Neither correlates with actual risk;
  a "critical" CVE in a transitive dependency you never import is noise. Gate on
  reachability-adjusted severity and use VEX to record "affected but not exploitable"
  with evidence, not a silent `.trivyignore` line nobody will ever revisit.
- **Scanning source but shipping a different artifact.** SAST/IaC scans of source
  are necessary but not sufficient — scan the built image/package too, since the
  base image and the build step both introduce risk the source scan can't see.
- **Full-repo, full-history scans on every PR.** This is how a 10-second gate becomes
  a 10-minute one and gets disabled. Diff-aware/incremental scanning on PRs, full
  sweeps on a schedule (nightly/weekly), not both on every commit.
- **A committed secret "fixed" by history rewrite alone.** Rotate the credential
  first — a `git filter-repo`/BFG rewrite does not un-expose a secret that was ever
  pushed, especially once it's cached by a fork, CI log, or search index.
- **Trusting a scanner Action pinned to a mutable tag.** `uses: tool/action@v4` can
  point at a different, malicious commit tomorrow — the Trivy Actions compromise
  weaponized exactly this. Pin to a SHA; use Dependabot or `zizmor`/OpenSSF Scorecard
  to keep pins current and catch unpinned Actions in review.
- **CVSS-only IaC/container gating with no exception process.** Zero-exception
  policies force developers to disable the whole check to unblock a false positive.
  A time-boxed, ticketed, auto-expiring waiver keeps the gate meaningful.
- **DAST run unauthenticated against a login-walled app.** It "passes clean" because
  it only ever saw the login page. Configure the Automation Framework's auth context
  (or Nuclei's headers/cookies) before trusting a green DAST run.
- **Long-lived cloud/registry credentials sitting in CI secrets.** Every credential
  in a pipeline is a credential a compromised Action can exfiltrate. OIDC-federated,
  short-lived credentials (GitHub OIDC → cloud STS, or Vault dynamic secrets) turn a
  stolen token into a non-event within the hour instead of a standing breach.
- **Adopting Terrascan or treating tfsec as a going concern.** Terrascan is archived;
  tfsec gets no new checks. Both point at Trivy (`trivy config`) or Checkov for new
  work.
- **No owner for exceptions or scanner tuning.** Security champions per team, with
  real time allocated, keep the backlog of suppressions and false-positive tuning
  from silently rotting the whole program's signal quality.

## Reference map — read the one you need

| File | Read it when you are… |
|---|---|
| `references/sast-dast-sca.md` | Choosing/configuring Semgrep, CodeQL, SonarQube, Bandit, gosec, ZAP, Nuclei, Trivy/Grype/Snyk/Dependency-Check, wiring Dependabot/Renovate, fighting false-positive fatigue, or reasoning about reachability and VEX. |
| `references/secrets-and-iac-scanning.md` | Setting up Gitleaks/TruffleHog/detect-secrets at pre-commit and CI, writing the secret-rotation runbook, or configuring Checkov/Trivy-config/KICS/Kubescape with policy packs. |
| `references/container-image-scanning.md` | Scanning images with Trivy/Grype/Clair, choosing a base image (distroless vs Chainguard/Wolfi), or reasoning about layer-level CVE provenance. |
| `references/supply-chain-slsa-sbom-signing.md` | Implementing SLSA provenance, signing/verifying with cosign, generating SBOMs with syft, hardening GitHub Actions/runners, or setting up OIDC-federated CI credentials. |
| `references/policy-as-code-and-ci-gates.md` | Writing OPA/Rego or Kyverno policies, deciding admission-time vs CI-time enforcement, designing the warn-vs-block rollout, or wiring a full multi-scanner pipeline (GitHub Actions + GitLab CI examples). |
| `references/devsecops-program-and-threat-modeling.md` | Picking a maturity model (DSOMM/SAMM), running a STRIDE pass, designing risk-based gating and the exception process, or standing up a security-champions program. |

Anchor authoritative answers to primary sources: each tool's own docs/GitHub repo,
`slsa.dev`, `sigstore.dev`, `cyclonedx.org` / `spdx.dev`, and the `devsecops/awesome-devsecops`
curated list on GitHub — then confirm current versions before quoting exact flags.
