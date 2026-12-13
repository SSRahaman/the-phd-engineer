# Policy-as-code and CI gate design

Deep dive on: OPA/Rego and Conftest, Kyverno, admission-time vs CI-time policy
enforcement, the warn-vs-block rollout framework, the exception/waiver process,
SARIF as the universal interchange format, and two complete worked pipelines
(GitHub Actions and GitLab CI) wiring multiple scanners from this skill together.

## Contents
- [OPA and Rego fundamentals](#opa-and-rego-fundamentals)
- [Conftest — policy-as-code against any structured file](#conftest-policy-as-code-against-any-structured-file)
- [Kyverno — Kubernetes-native, no new language](#kyverno-kubernetes-native-no-new-language)
- [Admission-time vs CI-time enforcement](#admission-time-vs-ci-time-enforcement)
- [The warn-vs-block decision framework](#the-warn-vs-block-decision-framework)
- [Staged rollout: shadow to block](#staged-rollout-shadow-to-block)
- [The exception/waiver process](#the-exceptionwaiver-process)
- [SARIF: the universal interchange format](#sarif-the-universal-interchange-format)
- [Worked pipeline: GitHub Actions](#worked-pipeline-github-actions)
- [Worked pipeline: GitLab CI](#worked-pipeline-gitlab-ci)
- [Failure modes and pitfalls](#failure-modes-and-pitfalls)

## OPA and Rego fundamentals

Open Policy Agent is a general-purpose policy engine: you feed it structured input
(JSON — a Terraform plan, a Kubernetes manifest, an HTTP request) and a policy
written in **Rego**, a declarative query language, and it returns a decision. OPA
itself is embeddable anywhere (a sidecar, a library, a CLI); **Gatekeeper** is OPA
packaged specifically as a Kubernetes admission webhook, and **Conftest** is OPA
packaged specifically for testing config files in CI.

A minimal Rego policy denying public S3 buckets:

```rego
# policy/s3.rego
package main

deny[msg] {
  input.resource_type == "aws_s3_bucket"
  input.values.acl == "public-read"
  msg := sprintf("S3 bucket %v must not be publicly readable", [input.address])
}
```

Test the policy itself before trusting it in a gate (Rego policies are code; they
need tests like any other code):

```rego
# policy/s3_test.rego
package main

test_public_bucket_denied {
  deny[_] with input as {"resource_type": "aws_s3_bucket", "address": "aws_s3_bucket.test", "values": {"acl": "public-read"}}
}
```

```bash
opa test policy/
```

## Conftest — policy-as-code against any structured file

Conftest evaluates Rego against YAML, JSON, HCL, Dockerfiles, and more — the
natural fit for CI-time gating of Terraform plans, Kubernetes manifests, or CI
config itself, using the same policies (or a subset) you'll later enforce at
admission with Gatekeeper/Kyverno:

```bash
terraform show -json tfplan.binary > tfplan.json
conftest test --policy policy/ tfplan.json
conftest test --policy policy/ k8s/*.yaml
```

The high-leverage pattern: **write the policy once, evaluate it both in CI
(Conftest, pre-merge) and at admission (Gatekeeper, pre-schedule)**. If the two
diverge, a developer gets a clean CI run and then a confusing runtime rejection —
keep them backed by the same policy source (a shared `policy/` directory/OCI bundle
both stages pull from) rather than hand-maintaining two copies.

## Kyverno — Kubernetes-native, no new language

Kyverno's pitch is declarative YAML policies instead of Rego — lower barrier to
entry for a platform team that doesn't want to teach every service team a new
language. A `ClusterPolicy` can validate, mutate, or generate resources:

```yaml
# disallow-latest-tag.yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: disallow-latest-tag
spec:
  validationFailureAction: Enforce   # Audit while proving out, then Enforce
  rules:
    - name: require-image-tag
      match:
        any:
          - resources: { kinds: ["Pod"] }
      validate:
        message: "Images must not use the ':latest' tag or be untagged"
        pattern:
          spec:
            containers:
              - image: "!*:latest"
```

A rule verifying cosign signatures at admission (ties directly into
`references/supply-chain-slsa-sbom-signing.md` — this is the control that stops a
scanned-and-signed-clean image from being swapped for something else between CI and
the cluster):

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: require-image-signature
spec:
  validationFailureAction: Enforce
  rules:
    - name: verify-signature
      match:
        any:
          - resources: { kinds: ["Pod"] }
      verifyImages:
        - imageReferences: ["registry.example.com/myapp:*"]
          attestors:
            - entries:
                - keyless:
                    subject: "https://github.com/my-org/my-repo/.github/workflows/release.yml@refs/tags/*"
                    issuer: "https://token.actions.githubusercontent.com"
```

Run the same policy in CI, pre-merge, via the Kyverno CLI, so a PR fails before a
developer ever gets to the admission rejection:

```bash
kyverno apply disallow-latest-tag.yaml --resource k8s-manifests/deployment.yaml
```

As of **Gatekeeper v3.22** (2026-02), Gatekeeper's `sync-vap-enforcement-scope` flag
defaults to `true`, unifying its enforcement surface with native Kubernetes
**ValidatingAdmissionPolicy** (VAP — CEL-based, no webhook round-trip, lower
latency); Kyverno's parallel move is **1.17** (2026-02) promoting its own CEL policy
engine from beta to v1, aligning with the same upstream VAP/MutatingAdmissionPolicy
model. Both projects are converging on CEL as the underlying evaluation engine while
keeping their higher-level authoring UX (Rego-via-Constraints vs plain YAML) —
factor this into new adoption: CEL-based policies are becoming the portable core
either tool compiles down to.

## Admission-time vs CI-time enforcement

| | CI-time (Conftest/Kyverno CLI/Checkov in a pipeline) | Admission-time (Gatekeeper/Kyverno webhook) |
|---|---|---|
| Catches | Anything that goes through the pipeline | Anything that reaches the API server, regardless of path |
| Misses | `kubectl apply` run by a human bypassing CI, a compromised CI system | Nothing reaching the cluster — but doesn't help IaC/Terraform at all |
| Feedback speed | PR comment, minutes | Immediate `kubectl` rejection, but after the developer already wrote the manifest |
| Blast radius of a bug in the policy | A blocked PR — annoying, reversible | A blocked production deploy or, worse, an outage-causing false negative in an emergency |

Run both, backed by the same policy source. CI-time is the fast-feedback developer
experience; admission-time is the backstop that holds even if CI is skipped,
misconfigured, or compromised — exactly the property you want given that CI systems
are themselves attack targets (see the Trivy case study in
`references/supply-chain-slsa-sbom-signing.md`).

## The warn-vs-block decision framework

Ask four questions per check, per pipeline stage, before deciding its default
posture:

1. **Confidence** — what's the true-positive rate on your actual codebase? A
   taint-analysis SAST finding and a pattern-match hit on the same class of bug do
   not deserve the same posture.
2. **Blast radius if wrong** — a false-positive block on every PR company-wide costs
   more than a false-positive block on one team's deploy pipeline. Roll out new
   blocking checks to one team/repo before org-wide.
3. **Fix cost** — IaC misconfigurations pre-apply cost nothing to block on (nothing
   is running yet); a container CVE with no available patch costs a scanner
   override or a `--ignore-unfixed` skip, not a fix, so blocking on it just teaches
   people to bypass the gate.
4. **Where in the pipeline** — the earlier and cheaper the stage, the more
   aggressively you can block (see the gate-placement table in the top-level
   `SKILL.md`); a 30-minute nightly DAST sweep blocking a deploy already in flight
   is the wrong shape — ticket it instead.

## Staged rollout: shadow to block

The rollout sequence that avoids flooding a team with override requests and getting
the whole program routed around:

1. **Shadow mode** — the check runs, results go to a dashboard/Slack channel, zero
   PR/build impact. Purpose: measure the true-positive rate and finding volume
   against reality before anyone is blocked by it.
2. **Warn on new findings** — PR comment/annotation on anything the diff introduces;
   still doesn't block merge. Purpose: get developers seeing and starting to fix
   findings without a hard stop.
3. **Block new findings only** — the PR fails if it introduces a new high-confidence
   finding; pre-existing findings in touched files are tracked separately, not
   blocking. This is where most checks should live indefinitely for a large legacy
   codebase — "block everything" is often never reached and that's fine.
4. **Block all matching findings** — reserved for small/greenfield repos, or a
   legacy repo that has actually been remediated down to zero for that specific
   check.

Move a check to the next stage only after a defined bake period (1–2 weeks is
typical) with a measured false-positive rate below whatever threshold your team has
agreed is tolerable — don't promote on a hunch.

## The exception/waiver process

A gate with zero exception path forces developers to disable the entire check to
unblock one false positive or one genuinely-accepted risk — which destroys the
gate's signal for everyone else. A gate with an unstructured exception path (a
Slack DM to a security engineer) doesn't scale and leaves no audit trail. The
middle path:

- **Time-boxed** — every waiver has an expiry date, forcing a re-review rather than
  becoming permanent by default.
- **Owner** — a named individual or team, not "the org," is accountable for the
  waiver and gets pinged when it expires.
- **Linked to a tracked issue** — the waiver references a ticket describing either
  the real remediation plan (if it's accepted debt) or the false-positive tuning
  needed (if the check is wrong).
- **Machine-readable, in version control** — a structured waiver file (or the
  `#checkov:skip=CKV_AWS_79:reason`-style inline suppression covered in
  `references/secrets-and-iac-scanning.md`) that the scanner itself reads, not a
  side-channel spreadsheet the pipeline has no knowledge of.
- **Auto-expiring** — the gate should re-fail automatically once the expiry date
  passes, not rely on someone remembering to revisit it.

## SARIF: the universal interchange format

Static Analysis Results Interchange Format (SARIF) is the JSON schema that lets
GitHub (and GitLab, to a large degree) treat findings from Semgrep, CodeQL, Trivy,
Grype, Gitleaks, Checkov, zizmor, and OpenSSF Scorecard as first-class objects in
the same Security/code-scanning UI, with the same PR-annotation and
alert-dismissal workflow — regardless of which scanner produced them:

```yaml
- uses: github/codeql-action/upload-sarif@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
  if: always()   # upload findings even if the scan step itself "failed" (exit-code 1 on findings)
  with:
    sarif_file: results.sarif
    category: trivy   # distinguishes this upload from other scanners' SARIF in the same PR
```

Most tools in this skill support `--format sarif`/`-sarif`/`--sarif` directly
(Trivy, Grype, Semgrep, zizmor, Gitleaks); for ones that don't, a converter
(`checkov --output sarif`, or a small `jq` transform for tools with only JSON
output) is worth writing once and reusing, because a single unified Security tab —
not five separate scanner dashboards — is what actually gets triaged consistently.

## Worked pipeline: GitHub Actions

A representative gate combining several scanners from this skill, SHA-pinned,
least-privilege permissions, SARIF-unified:

```yaml
# .github/workflows/security.yml
name: security
on:
  pull_request:
    branches: [main]
permissions:
  contents: read

jobs:
  sast:
    runs-on: ubuntu-latest
    permissions: { contents: read, security-events: write }
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with: { fetch-depth: 0 }
      - name: Semgrep (diff-aware)
        run: |
          pipx install semgrep
          semgrep scan --config=p/owasp-top-ten --sarif --output=semgrep.sarif \
            --baseline-ref="$(git merge-base origin/main HEAD)"
      - uses: github/codeql-action/upload-sarif@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
        if: always()
        with: { sarif_file: semgrep.sarif, category: semgrep }

  secrets:
    runs-on: ubuntu-latest
    permissions: { contents: read, security-events: write }
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with: { fetch-depth: 0 }
      - uses: gitleaks/gitleaks-action@dcedce43c6f43de0b836d1fe38946645c9c638dc # v2
        env: { GITHUB_TOKEN: "${{ secrets.GITHUB_TOKEN }}" }

  iac:
    runs-on: ubuntu-latest
    permissions: { contents: read, security-events: write }
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - name: Checkov
        uses: bridgecrewio/checkov-action@7b972723c44fb3d256283fac96fae5d7c1894bb7 # v12
        with: { directory: ., framework: terraform, output_format: sarif, output_file_path: checkov.sarif }
      - uses: github/codeql-action/upload-sarif@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
        if: always()
        with: { sarif_file: checkov.sarif, category: checkov }

  sca-and-image:
    runs-on: ubuntu-latest
    permissions: { contents: read, security-events: write, id-token: write }
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - run: docker build -t myapp:${{ github.sha }} .
      - name: Trivy image scan
        uses: aquasecurity/trivy-action@0000000000000000000000000000000000000000 # pin to current verified commit SHA
        with:
          image-ref: myapp:${{ github.sha }}
          format: sarif
          output: trivy.sarif
          severity: HIGH,CRITICAL
          ignore-unfixed: true
      - uses: github/codeql-action/upload-sarif@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
        if: always()
        with: { sarif_file: trivy.sarif, category: trivy }

  policy:
    runs-on: ubuntu-latest
    needs: [iac]
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - run: |
          terraform init && terraform plan -out=tfplan.binary
          terraform show -json tfplan.binary > tfplan.json
      - name: Conftest (run the binary directly rather than a third-party Action)
        run: |
          docker run --rm -v "$PWD:/project" openpolicyagent/conftest:v0.68.2 \
            test --policy /project/policy/ /project/tfplan.json
```

Conftest is a single static binary with an official Docker image
(`openpolicyagent/conftest`) — running it directly (Docker image pinned to a real
tag, or `go install github.com/open-policy-agent/conftest@latest` pinned to a
version) avoids taking on a third-party Actions-marketplace wrapper as an extra
supply-chain dependency for something this simple to invoke yourself. Several
community `conftest-action` wrappers exist on the Marketplace; vet the maintainer
and pin to a verified commit SHA (same discipline as every other Action in this
file) before trusting one, the same way you'd vet any other Action.

Every job requests only the `permissions` it needs; the SCA/image job needs
`id-token: write` because a fuller version of this pipeline would chain into cosign
signing and SLSA provenance generation (`references/supply-chain-slsa-sbom-signing.md`)
using the same OIDC identity.

## Worked pipeline: GitLab CI

GitLab ships built-in Security templates that wrap well-known open-source scanners
under the hood (GitLab's own SAST template runs Semgrep, Secret Detection runs
Gitleaks, Container Scanning runs Trivy, DAST runs a ZAP-based analyzer) — for teams
already on GitLab, including the templates is less setup than wiring each tool by
hand, at the cost of less granular control over flags/rules than calling the CLI
directly:

```yaml
# .gitlab-ci.yml
include:
  - template: Security/SAST.gitlab-ci.yml
  - template: Security/Secret-Detection.gitlab-ci.yml
  - template: Security/Dependency-Scanning.gitlab-ci.yml
  - template: Security/Container-Scanning.gitlab-ci.yml
  - template: Security/DAST.gitlab-ci.yml

variables:
  DAST_TARGET_URL: "https://staging.example.com"

container_scanning:
  variables:
    CS_SEVERITY_THRESHOLD: "HIGH"

dast:
  rules:
    - if: '$CI_PIPELINE_SOURCE == "schedule"'   # run DAST on a schedule against staging, not every MR
```

Free tier gets basic SAST/Secret Detection for common languages; the full suite
(IaC scanning, DAST, the Security Dashboard aggregating everything, merge-request
approval policies gated on scan results) is a GitLab Ultimate feature. Where the
CLI-direct approach (GitHub Actions example above) earns its extra setup cost is
custom rule authoring and cross-referencing findings against your own VEX/waiver
store — the built-in templates are the faster path to "something running," the
direct CLI wiring is the path to a tuned, low-noise gate.

## Failure modes and pitfalls

- **Two policy sources for the same rule (CI and admission drift apart).** A
  developer sees clean CI and then hits an admission rejection — confusing and
  erodes trust in both gates. Share one policy source between them.
- **`validationFailureAction: Enforce` on day one.** Prove the policy in `Audit`
  mode against real traffic first; a Kyverno/Gatekeeper policy enforced blind can
  take down a legitimate deploy in production, a much worse blast radius than a
  blocked CI job.
- **An exception process with no expiry.** A waiver with no re-review date is a
  permanent hole; every waiver needs a forcing function to come back.
- **Blocking everything from day one of a new check.** This is the fastest way to
  get a check disabled entirely by a frustrated team lead with merge rights.
  Shadow-mode first, always.
- **Five different scanner dashboards, no unified view.** If findings don't land in
  one place (SARIF → code-scanning UI, or an equivalent aggregator), triage load
  splits across tools and nothing gets consistently reviewed.
- **CI-only enforcement for Kubernetes with no admission backstop.** Anything that
  reaches `kubectl apply` outside the pipeline — an emergency hotfix, a compromised
  CI credential — bypasses CI-time checks entirely; only an admission webhook is a
  true backstop.
- **Copy-pasting the GitHub Actions example above without re-pinning the SHAs.**
  Every `@sha` in these examples needs to be the *current* verified commit for the
  version you intend to run — treat every pin in this document as a placeholder to
  refresh, not a value to trust blindly forever.
