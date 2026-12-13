# Secrets scanning and IaC scanning

Deep dive on: Gitleaks, TruffleHog, detect-secrets, GitHub push protection, the
rotate-then-rewrite runbook for an already-leaked secret; and Checkov, Trivy config
mode, KICS, Kubescape (plus why Terrascan and tfsec are no longer where new work
should go) for Infrastructure-as-Code scanning.

## Contents
- [Why secrets scanning is different from every other category](#why-secrets-scanning-is-different-from-every-other-category)
- [Gitleaks](#gitleaks)
- [TruffleHog](#trufflehog)
- [detect-secrets](#detect-secrets)
- [GitHub push protection](#github-push-protection)
- [The leaked-secret runbook: rotate first](#the-leaked-secret-runbook-rotate-first)
- [IaC scanning: Checkov](#iac-scanning-checkov)
- [IaC scanning: Trivy config mode](#iac-scanning-trivy-config-mode)
- [IaC scanning: KICS](#iac-scanning-kics)
- [IaC scanning: Kubescape](#iac-scanning-kubescape)
- [Terrascan and tfsec: do not adopt for new work](#terrascan-and-tfsec-do-not-adopt-for-new-work)
- [Scanning Terraform plans, not just HCL](#scanning-terraform-plans-not-just-hcl)
- [Failure modes and pitfalls](#failure-modes-and-pitfalls)

## Why secrets scanning is different from every other category

Every other scanner category in this skill has a "fix" that neutralizes the finding
in place — patch the dependency, correct the Terraform, sanitize the input. A leaked
secret does not work that way: **the moment a credential is pushed, it is
compromised**, regardless of whether you notice, regardless of whether you later
delete the line, rewrite history, or force-push. Assume it has been cloned, cached
by a fork, indexed by a bot, or captured in a CI log within minutes. This reframes
the whole category: the scanner's job is speed of detection (so rotation happens in
minutes, not months) and prevention (push protection stops it from landing at all),
not cleanup.

## Gitleaks

```bash
brew install gitleaks
# or: docker run -v $(pwd):/repo zricethezav/gitleaks:latest detect --source=/repo
```

Full-history scan (what you run in CI on a schedule, or once when adopting the tool
on an existing repo):

```bash
gitleaks detect --source=. --report-format=sarif --report-path=gitleaks.sarif
```

Pre-commit mode — scans only staged changes, fast enough to run on every commit
locally:

```bash
gitleaks protect --staged --redact
```

Wire it as an actual pre-commit hook via the framework (not a one-off local alias,
so every clone of the repo gets it):

```yaml
# .pre-commit-config.yaml
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.30.1
    hooks:
      - id: gitleaks
```

Custom rules and allowlisting test fixtures/examples (`.gitleaks.toml`) — extend
rather than replace the default ruleset, and scope allowlists to specific paths, not
globally, or you will blind the scanner to a real secret that happens to live in a
similarly-named file later:

```toml
# .gitleaks.toml
[extend]
useDefault = true

[[rules]]
id = "internal-api-token"
description = "Internal service token format"
regex = '''isvc_[a-zA-Z0-9]{32}'''

[[allowlists]]
paths = ['''tests/fixtures/.*''']
regexes = ['''EXAMPLE_KEY_[A-Z0-9]+''']
```

GitHub Action, wired to fail the PR and produce SARIF for the Security tab:

```yaml
# .github/workflows/gitleaks.yml
name: gitleaks
on: [pull_request]
permissions: { contents: read, security-events: write }
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with: { fetch-depth: 0 }   # gitleaks needs full history, not a shallow clone
      - uses: gitleaks/gitleaks-action@dcedce43c6f43de0b836d1fe38946645c9c638dc # v2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

## TruffleHog

TruffleHog's differentiator is **active verification**: for ~800 credential types it
doesn't just pattern-match, it replays the credential against the real provider API
(a scoped, read-only check like "does this AWS key authenticate") and tells you
whether the secret is still live right now, which is exactly the signal you need to
triage severity:

```bash
trufflehog git file://. --only-verified --fail
```

`--only-verified` collapses the output to credentials TruffleHog confirmed are
currently valid — this is the flag that makes TruffleHog usable as a *blocking* CI
gate instead of a firehose, since unverified/pattern-only hits go into a separate
warn-tier bucket. TruffleHog also scans beyond git: `trufflehog s3 ...`,
`trufflehog gcs ...`, `trufflehog docker --image=...`, Slack, Jenkins, Postman —
useful for a periodic sweep of every place a secret could have landed, not just the
main repo.

## detect-secrets

Yelp's detect-secrets uses a **baseline** workflow rather than an allowlist file —
you snapshot every currently-known finding once, then the CI check only fails on
*new* findings versus that baseline, which is the same diff-aware philosophy that
keeps SAST gates usable on a legacy codebase:

```bash
pip install detect-secrets
detect-secrets scan > .secrets.baseline      # initial snapshot, commit this file
detect-secrets audit .secrets.baseline        # interactively mark each as real/false-positive
```

CI check (fails if a new, un-audited secret shows up versus the committed baseline):

```bash
detect-secrets scan --baseline .secrets.baseline
git diff --exit-code .secrets.baseline   # if the scan updated the baseline, something new appeared
```

As a pre-commit hook:

```yaml
repos:
  - repo: https://github.com/Yelp/detect-secrets
    rev: v1.5.0
    hooks:
      - id: detect-secrets
        args: ['--baseline', '.secrets.baseline']
```

## GitHub push protection

Push protection blocks the `git push` itself, at the server, before the secret ever
becomes a commit other people can pull — the strongest point in the lifecycle to
catch this, strictly earlier than any CI job. It's off by default and enabled per
repository, organization, or enterprise by an owner/security manager:

```bash
gh api -X PATCH /repos/{owner}/{repo} \
  -f security_and_analysis[secret_scanning_push_protection][status]=enabled
```

A growing set of provider-issued token patterns (AWS, GCP, Stripe, Slack, GitHub
tokens themselves, dozens more — the list is expanded via GitHub's changelog most
months) ship **on by default** once secret scanning is enabled; **non-provider
patterns** (generic private keys, custom regex you define) are opt-in and require
GitHub Team/Enterprise Cloud plus explicit enablement, and validity checks (is-this-key-
still-live) aren't available for them the way they are for provider patterns. When a
developer legitimately needs to push something that trips the pattern (a rotated,
already-revoked example key in a test fixture), they get a **bypass** flow that
requires a reason — audit that log; a bypass is either a false positive to allowlist
properly or a real leak that just happened anyway.

## The leaked-secret runbook: rotate first

When a scanner (any of the above) confirms a real, live secret in history:

1. **Rotate the credential immediately**, at the source system (cloud IAM, database,
   SaaS API dashboard) — before anything else. This is the only step that actually
   neutralizes risk; everything after this point is cleanup and hygiene.
2. **Determine blast radius**: what could that credential access, and check
   provider-side audit logs (CloudTrail, GCP Audit Logs) for any usage during the
   exposure window.
3. **Remove the secret from the working tree** (a normal commit) so it stops showing
   up in fresh clones going forward.
4. **Rewrite history only if you have a specific reason to** (compliance requirement,
   the repo is small and the coordination cost is low) — `git filter-repo` is the
   current recommended tool (faster and safer than the older BFG Repo-Cleaner for
   most cases); understand that this force-pushes and every collaborator must
   re-clone or hard-reset, and that it does **not** retroactively un-expose the
   secret from any fork, CI log, or cache that already captured it. Treat step 4 as
   housekeeping, not the fix — step 1 was the fix.
5. **Add the pattern to your scanner's ruleset/allowlist appropriately** and confirm
   push protection or the pre-commit hook would have caught a repeat.

## IaC scanning: Checkov

```bash
pip install checkov
checkov -d . --framework terraform --compact --quiet
```

1,000+ built-in policies including 800+ **graph-based** checks — these reason across
resources (e.g. "this security group is attached to an instance that also has a
public IP," which a single-resource rule can't see) rather than inspecting one
resource block in isolation, which is Checkov's real differentiator versus a purely
per-resource linter.

Suppress a specific, understood finding inline, with a mandatory reason:

```hcl
resource "aws_s3_bucket" "logs" {
  #checkov:skip=CKV_AWS_18:Access logging intentionally disabled for cost; bucket holds only synthetic test data
  bucket = "my-test-bucket"
}
```

Custom policy in Python (for logic beyond what the YAML custom-policy DSL covers) or
YAML:

```yaml
# custom_checks/require_tags.yaml
metadata:
  id: "CKV2_CUSTOM_1"
  name: "Ensure all taggable resources have an Owner tag"
  category: "GENERAL_SECURITY"
definition:
  cond_type: "attribute"
  resource_types: ["aws_instance", "aws_s3_bucket"]
  attribute: "tags.Owner"
  operator: "exists"
```

```bash
checkov -d . --external-checks-dir ./custom_checks
```

## IaC scanning: Trivy config mode

```bash
trivy config --severity HIGH,CRITICAL --exit-code 1 .
```

This is the successor to tfsec (below) and also covers Kubernetes manifests, Helm
charts, CloudFormation, Dockerfiles, and Azure ARM/Bicep in the same command — one
binary, one output format, one place to tune severity thresholds, which is the
practical case for consolidating onto Trivy if you're running Checkov and tfsec
separately today. Every legacy tfsec check ID resolves unchanged (`AVD-AWS-0086` and
friends), so migrating an existing tfsec ignore-comment convention is a search/replace,
not a rewrite:

```hcl
resource "aws_s3_bucket" "logs" {
  # trivy:ignore:AVD-AWS-0086 -- reason required, same convention as tfsec's old #tfsec:ignore
}
```

## IaC scanning: KICS

Checkmarx's KICS covers the widest surface of IaC formats (22+ platforms, 2,400+
queries) — reach for it specifically when Checkov/Trivy don't have coverage for a
less-common format you use (Ansible, Pulumi, OpenAPI, CircleCI/GitHub Actions config
itself):

```bash
docker run -v $(pwd):/path checkmarx/kics:latest scan -p /path -o /path/results
```

## IaC scanning: Kubescape

Kubescape (CNCF Incubating) is the Kubernetes-specialist choice — it scans manifests
*and* running clusters against named compliance frameworks, and as of Kubescape 4.0
adds eBPF-based runtime threat detection inside the cluster, not just static
manifest linting:

```bash
kubescape scan framework nsa ./k8s-manifests/
kubescape scan framework mitre ./k8s-manifests/
kubescape scan --submit   # push results to the Kubescape SaaS dashboard, optional
```

Use Kubescape when the question is "does this cluster/manifest set satisfy CIS
Kubernetes Benchmark / NSA-CISA / MITRE ATT&CK," and Checkov/Trivy config for
general multi-cloud IaC where you want one tool across Terraform, K8s, and
CloudFormation together.

## Terrascan and tfsec: do not adopt for new work

- **Terrascan** — Tenable archived `tenable/terrascan` on 2025-11-20. Final release
  v1.19.9. The binary still runs, but the ruleset is frozen and there will be no CVE
  backports. If it's in an existing pipeline, treat it as tech debt with a migration
  ticket, not a tool to configure further.
- **tfsec** — not archived, but explicitly deprecated: Aqua Security redirected all
  engineering effort to Trivy's `trivy config` mode. The repository stays up and the
  binary keeps working, but no new checks land in tfsec itself; new Terraform
  provider resources released after the migration are only covered by Trivy. Migrate
  now if you haven't — the check-ID compatibility (above) makes it close to a
  find-and-replace on ignore comments.

For any new pipeline, choose **Checkov** (deepest graph-based policy set, best for
multi-resource logic) or **Trivy config** (one binary across IaC + containers +
secrets, best for consolidation) — both actively developed, both free.

## Scanning Terraform plans, not just HCL

Static HCL scanning misses anything that only resolves at `plan` time — a security
group rule built from a variable, a `count`/`for_each` expansion, a value pulled from
a data source. For the highest-fidelity IaC gate, scan the **plan**, not just the
source:

```bash
terraform plan -out=tfplan.binary
terraform show -json tfplan.binary > tfplan.json
checkov -f tfplan.json --framework terraform_plan
# or: trivy config tfplan.json
```

Wire this as a required check on the PR that runs `terraform plan` (Atlantis,
Terraform Cloud run tasks, or a plain CI job) so the scan sees the same resolved
values a human reviewer sees in the plan output — this is the point where a
`--exit-code 1` gate has genuinely zero blast radius, since nothing has been applied
yet.

## Failure modes and pitfalls

- **Believing a `git filter-repo` rewrite "fixed" a leak.** It didn't neutralize the
  credential — only rotation does that. History rewriting is hygiene, done after
  rotation, not instead of it.
- **Shallow clones in CI secrets scanning.** `actions/checkout` defaults to
  `fetch-depth: 1`; Gitleaks/TruffleHog full-history scans need `fetch-depth: 0` or
  they silently only see the latest commit.
- **Allowlisting by broad regex instead of by path.** A permissive
  `EXAMPLE_KEY_.*` allowlist rule with no path scope will swallow a real leaked key
  that happens to start the same way.
- **Treating IaC scanning as HCL-only.** Values resolved at `plan` time (from
  variables, data sources, `for_each`) are invisible to a pure-source scan; add a
  plan-JSON scan for the checks that matter most (public ingress, IAM wildcards).
- **Configuring push protection but no non-provider (generic secret) patterns.**
  Provider-pattern coverage (AWS/GCP/Stripe/etc.) is strong out of the box, but a
  private key or an internal-format token needs a custom non-provider pattern
  explicitly enabled — it is not automatic.
- **Adopting Terrascan today.** It's archived; you are adopting an unpatched tool on
  day one. Use Checkov or Trivy config instead.
- **No SLA on bypassed push-protection events.** A bypass is either a legitimate
  false positive (fix the allowlist) or an active leak (start the rotation runbook)
  — an un-triaged bypass log is a blind spot, not a resolved event.
