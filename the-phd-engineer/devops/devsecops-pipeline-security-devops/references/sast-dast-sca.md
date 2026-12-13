# SAST, DAST, and SCA — static code, running app, and dependency scanning

Deep dive on: Semgrep, CodeQL/GitHub Advanced Security, SonarQube, Bandit, gosec
(SAST); OWASP ZAP and Nuclei (DAST); Trivy, Grype, Snyk, OWASP Dependency-Check,
Dependabot/Renovate (SCA); reachability analysis and VEX; and the false-positive
fatigue problem that kills more security programs than any missed vulnerability.

## Contents
- [SAST: how it actually works](#sast-how-it-actually-works)
- [Semgrep](#semgrep)
- [CodeQL / GitHub Advanced Security](#codeql-github-advanced-security)
- [SonarQube](#sonarqube)
- [Bandit (Python) and gosec (Go)](#bandit-python-and-gosec-go)
- [Fighting false-positive fatigue](#fighting-false-positive-fatigue)
- [DAST: OWASP ZAP](#dast-owasp-zap)
- [DAST: Nuclei](#dast-nuclei)
- [SCA: Trivy, Grype, Snyk, OWASP Dependency-Check](#sca-trivy-grype-snyk-owasp-dependency-check)
- [Dependabot vs Renovate](#dependabot-vs-renovate)
- [Reachability analysis and VEX](#reachability-analysis-and-vex)
- [Failure modes and pitfalls](#failure-modes-and-pitfalls)

## SAST: how it actually works

Static analysis tools sit on a spectrum of sophistication, and knowing where a tool
sits tells you what it will and won't catch:

- **Pattern/AST matchers** (Semgrep in its default mode) parse code into an abstract
  syntax tree and match structural patterns that look like known-bad code shapes.
  Fast, easy to write custom rules for, but blind to data flow across functions
  unless you pay for cross-file analysis.
- **Taint/dataflow analysis** (CodeQL, Semgrep Pro/Code, SonarQube's Advanced SAST
  engine, gosec's SSA-based checks) tracks untrusted input from a **source** (HTTP
  param, env var) through the call graph to a **sink** (SQL query, `exec`, template
  render) and flags only paths where taint actually reaches a dangerous sink. Far
  fewer false positives than pattern matching alone, much more expensive to run.
- **Linters with security rules bolted on** (Bandit, gosec's non-taint checks) are
  single-file, single-function pattern checks — fast, cheap, language-specific, but
  they will flag `subprocess.call(user_input)` whether or not `user_input` is
  actually attacker-controlled.

Pick pattern matching for fast PR-time feedback and taint analysis for the
higher-confidence gate you're willing to block on. Running both is normal: pattern
matcher on every PR, taint analysis nightly or on merge-to-main where the extra
minutes don't block a developer.

## Semgrep

Install and run the free Community Edition:

```bash
python3 -m pip install semgrep
# or: brew install semgrep

semgrep scan --config=auto .
```

`--config=auto` pulls a curated rule set from the Semgrep Registry based on the
languages it detects in your repo. For a pinned, reproducible rule set (recommended
for CI — `auto` can change what it pulls over time), point at specific rulesets
instead:

```bash
semgrep scan --config=p/owasp-top-ten --config=p/secrets --config=p/ci .
```

**Diff-aware scanning** is the single highest-leverage flag for keeping a PR gate
fast and quiet — it only reports findings introduced by the diff, not pre-existing
debt in files the PR happens to touch:

```bash
semgrep scan --config=auto --baseline-ref="$(git merge-base origin/main HEAD)"
```

GitHub Actions wiring (SARIF upload so findings show up as PR annotations and in the
Security tab):

```yaml
# .github/workflows/semgrep.yml
name: semgrep
on: [pull_request]
permissions:
  contents: read
  security-events: write
jobs:
  semgrep:
    runs-on: ubuntu-latest
    container: semgrep/semgrep@sha256:REPLACE_WITH_DIGEST
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - run: semgrep scan --config=auto --sarif --output=semgrep.sarif
      - uses: github/codeql-action/upload-sarif@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
        if: always()
        with:
          sarif_file: semgrep.sarif
```

Writing a custom rule (YAML, no new language to learn beyond Semgrep's pattern
syntax with `$METAVARIABLES`):

```yaml
# .semgrep/no-raw-sql-format.yml
rules:
  - id: no-raw-sql-string-format
    languages: [python]
    severity: ERROR
    message: >-
      Building SQL with an f-string/%-format/.format() is a SQL injection risk.
      Use a parameterized query instead.
    patterns:
      - pattern-either:
          - pattern: $CURSOR.execute(f"...")
          - pattern: $CURSOR.execute("..." % ...)
          - pattern: $CURSOR.execute("...".format(...))
```

The **AppSec Platform** (paid) adds Semgrep Code (cross-file/taint analysis),
Semgrep Supply Chain (SCA with reachability — see below), Semgrep Secrets (semantic
credential detection, lower false-positive rate than pure regex), and Assistant (AI
triage that pre-labels findings as likely true/false positive). The free CLI with
Registry rules is enough to start; upgrade when triage load, not detection gaps,
becomes the bottleneck.

## CodeQL / GitHub Advanced Security

CodeQL treats source code as a queryable relational database — you write (or reuse)
QL queries that express a taint-flow question, and the engine executes them against
the compiled/interpreted representation of your code. Supported languages: Go,
Python, JavaScript/TypeScript, Java/Kotlin, C#, Ruby, Swift, and C/C++.

Minimal workflow (this is what GitHub scaffolds via **Settings → Code security →
Set up → Default**, which auto-configures languages and schedule — prefer Default
setup unless you need custom queries or a monorepo build step):

```yaml
# .github/workflows/codeql.yml
name: "CodeQL"
on:
  push: { branches: [main] }
  pull_request: { branches: [main] }
  schedule:
    - cron: '30 1 * * 0'
permissions:
  contents: read
  security-events: write
  packages: read
jobs:
  analyze:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        language: [ 'javascript-typescript', 'python' ]
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - uses: github/codeql-action/init@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
        with:
          languages: ${{ matrix.language }}
          queries: security-extended  # default is security-and-quality; -extended adds lower-precision/higher-recall queries
      - uses: github/codeql-action/autobuild@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
      - uses: github/codeql-action/analyze@ddf5ce7296213f5548c91e2dd19df2d77d2b2d66 # v3
```

Compiled languages (Java, C#, C/C++, Go) need a real build to generate the database;
`autobuild` guesses the build command and fails on anything non-standard (multi-module
Gradle, Bazel) — replace it with your actual build steps between `init` and
`analyze` rather than fighting the guesser.

**Copilot Autofix** generates a suggested patch directly on a code-scanning alert;
review it like any AI-suggested diff — it is a starting point for the fix, not an
auto-merge. GHAS also runs an **AI-powered detection** pass (separate from CodeQL)
during PR review to catch issues in languages/frameworks CodeQL's fixed query set
doesn't cover — treat its findings with the same "verify before blocking" posture you'd
give any LLM-generated result, since it is heuristic rather than a proof of a taint
path.

## SonarQube

Self-hosted quick start:

```bash
docker run -d --name sonarqube -p 9000:9000 sonarqube:community
# default login admin/admin, forces a password change on first login
```

Scan a project (Community Edition covers SAST for most mainstream languages; the
paid Advanced Security add-on adds taint-tracking across a large library surface,
e.g. out-of-the-box tainted-dataflow tracking across the top 1,000 Python libraries):

```bash
sonar-scanner \
  -Dsonar.projectKey=my-service \
  -Dsonar.sources=. \
  -Dsonar.host.url=http://localhost:9000 \
  -Dsonar.login="$SONAR_TOKEN"
```

The organizing concept is the **Quality Gate**: a named set of conditions ("0 new
blocker/critical issues," "coverage on new code ≥ 80%") evaluated only against **new
code** (the "Clean as You Code" model), not your entire legacy codebase. This is the
single best design in SonarQube for avoiding the "10,000 pre-existing findings, gate
never turns green" trap — configure the gate to fail the CI build (`sonar-scanner`
exits non-zero on a failed Quality Gate when you poll it), and it becomes a real
block, not a dashboard.

## Bandit (Python) and gosec (Go)

Bandit parses Python into an AST and runs ~47 checks across categories (injection,
hardcoded passwords, weak crypto, `eval`/`exec`, insecure YAML/pickle deserialization,
etc.):

```bash
pip install bandit
bandit -r ./src -ll -iii   # -ll: only medium+ severity, -iii: only high+ confidence
```

Configure in `pyproject.toml` to skip noisy checks with a documented reason rather
than sprinkling `# nosec` everywhere uncontrolled:

```toml
[tool.bandit]
exclude_dirs = ["tests", ".venv"]
skips = ["B101"]  # assert_used — acceptable in this codebase's internal tooling
```

gosec scans Go source (AST + SSA, which gives it real taint tracking for SQL/command
injection, path traversal, SSRF, and unsafe deserialization, not just pattern
matching):

```bash
go install github.com/securego/gosec/v2/cmd/gosec@latest
gosec -fmt=sarif -out=gosec.sarif ./...
```

Suppress a specific finding inline with a required reason, never blanket-disable a
rule repo-wide without a tracked justification:

```go
// #nosec G104 -- error is logged by the caller's wrapped context, safe to ignore here
resp.Body.Close()
```

## Fighting false-positive fatigue

This is the actual failure mode that kills SAST programs, not "the tool missed
something." Concrete mitigations, roughly in order of leverage:

1. **Diff-aware/incremental scanning on PRs** (`--baseline-ref` in Semgrep, "new
   code" Quality Gates in SonarQube). Nobody will triage 4,000 legacy findings to
   find the 2 new ones a PR introduced.
2. **Start every new rule/ruleset in audit/warn mode**, measure its true-positive
   rate against your codebase for 1–2 weeks, then promote it to blocking. A rule
   that is 90% noise on your specific stack should never have shipped as a blocker.
3. **Require a reason on every suppression**, checked into version control next to
   the code (`# nosec G104 -- reason`, `#checkov:skip=CKV_AWS_79:reason`), not a
   suppression list maintained out-of-band that nobody remembers the "why" for.
4. **Prefer taint/dataflow tools for blocking gates**, pattern matchers for
   warn-tier fast feedback — pattern matchers have structurally higher false-positive
   rates and belong earlier/softer in the pipeline.
5. **Track and report the true/false-positive ratio per rule**, not just finding
   counts. A rule with a 20% true-positive rate is actively harming trust in the
   whole gate and should be tuned or removed, regardless of how "important" the
   vulnerability class sounds.

## DAST: OWASP ZAP

ZAP (rebranded "ZAP by Checkmarx" after the core team joined Checkmarx in 2024;
still fully open source) is moving its whole workflow onto the **Automation
Framework** — a YAML file that declares target, context (auth), scan jobs, and
report format in one place, replacing the older CLI baseline/full-scan wrapper
scripts:

```yaml
# zap-automation.yaml
env:
  contexts:
    - name: "my-app"
      urls: ["https://staging.example.com"]
      authentication:
        method: "browser"          # form/browser/json/script — pick what matches your login flow
        parameters:
          loginPageUrl: "https://staging.example.com/login"
          loginPageWait: 5
        verification:
          method: "response"
          loggedInRegex: "Sign out"
      users:
        - name: "test-user"
          credentials:
            username: "zap-test@example.com"
            password: "${ZAP_TEST_PASSWORD}"   # from CI secret, never hardcoded
  parameters:
    failOnError: true
    progressToStdout: true
jobs:
  - type: spider
    parameters: { context: "my-app", user: "test-user", maxDuration: 10 }
  - type: spiderAjax
    parameters: { context: "my-app", user: "test-user", maxDuration: 10 }
  - type: activeScan
    parameters: { context: "my-app", user: "test-user" }
    policyDefinition:
      defaultStrength: "medium"
  - type: report
    parameters: { template: "sarif-json", reportFile: "zap-report.sarif" }
```

```bash
docker run -v $(pwd):/zap/wrk/:rw -t zaproxy/zap-stable \
  zap.sh -cmd -autorun /zap/wrk/zap-automation.yaml
```

Run active scans against **staging/ephemeral environments seeded with test data**,
never production — an active scanner sends real payloads (including things that can
trigger destructive actions if a "delete" endpoint isn't idempotent-safe against
fuzzing). A **baseline scan** (spider + passive rules only, no active attack traffic)
is the one ZAP mode that is reasonably safe to point at a live low-traffic
environment if staging isn't available.

## DAST: Nuclei

Nuclei is a YAML-templated scanner — 12,000+ community templates covering CVEs
(with real KEV/actively-exploited coverage), misconfigurations, exposed panels, and
generic vulnerability classes:

```bash
go install github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest
nuclei -update-templates

nuclei -u https://staging.example.com \
  -severity critical,high \
  -etags dos,intrusive \
  -rate-limit 50
```

Templates tagged for exploitation (SQLi/RCE proof, not just detection) require the
explicit `-dast` flag and are excluded from default scans on purpose — treat `-dast`
runs with the same "staging only, never prod" rule as ZAP's active scan:

```bash
nuclei -u https://staging.example.com -dast -tags sqli,rce
```

Nuclei is better suited to broad, fast, CVE/misconfiguration sweeps (including
non-HTTP protocols, DNS, cloud config); ZAP is better suited to a deep, auth-aware
crawl of a single application's own custom business logic. Most programs run both:
Nuclei on every external-facing asset on a schedule, ZAP wired into the pipeline of
the specific app it's modeling.

## SCA: Trivy, Grype, Snyk, OWASP Dependency-Check

**Trivy** — filesystem/lockfile scan (no build needed) and image scan (installed
packages):

```bash
trivy fs --severity HIGH,CRITICAL --exit-code 1 .
trivy image --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed myapp:latest
```

`--ignore-unfixed` is the single most useful noise-reduction flag for a blocking
gate — it drops CVEs with no available patch, which you cannot action today anyway;
track those separately (dashboard, not a build-breaker) rather than blocking on them.

**Grype** — scans an image directly or, more efficiently in a pipeline that already
generates SBOMs with syft, rescans the SBOM file without re-pulling/re-analyzing the
image every time the vulnerability DB updates:

```bash
grype myapp:latest --fail-on high
syft myapp:latest -o cyclonedx-json=sbom.json && grype sbom:sbom.json --fail-on high
```

**Snyk** — `snyk test` for SCA, `snyk container test` for images, `snyk code test`
for SAST, `snyk iac test` for IaC, all under one CLI/account; free tier caps at 200
OSS tests / 100 container tests / 300 IaC tests per month, which is enough for a
small team but budget for a paid seat once you're gating every PR across multiple
repos.

**OWASP Dependency-Check** — the oldest tool in this list, NVD-driven, strong Java
(Maven/Gradle) and .NET (NuGet) coverage:

```bash
dependency-check --project my-service --scan . --format SARIF --out report/ \
  --nvdApiKey "$NVD_API_KEY"
```

Get an NVD API key (free) before wiring this into CI — the unauthenticated NVD rate
limit makes cold-cache runs painfully slow and prone to CI timeouts. Dependency-Check
is also mid-migration from legacy OSS Index API keys to Sonatype Guide API tokens;
if `--nvdApiKey`/OSS Index auth suddenly starts failing later in 2026, that migration
is the first thing to check.

## Dependabot vs Renovate

Both are free; the real decision is ecosystem breadth and control granularity, not
price.

```yaml
# .github/dependabot.yml — zero-config, GitHub-native, security-alert integration
version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule: { interval: "weekly" }
    groups:
      minor-and-patch:
        update-types: ["minor", "patch"]
```

```json5
// renovate.json — 90+ managers, Dependency Dashboard on by default, works on GitLab/Bitbucket/Azure too
{
  "extends": ["config:recommended"],
  "packageRules": [
    { "matchUpdateTypes": ["minor", "patch"], "automerge": true },
    { "matchDepTypes": ["devDependencies"], "minimumReleaseAge": "3 days" }
  ]
}
```

`minimumReleaseAge` (Renovate) — hold a newly published version for N days before
proposing it — is a real supply-chain control, not just a stability nicety: it gives
the ecosystem time to catch and yank a maliciously published version (typosquat,
compromised maintainer account) before it ever reaches your lockfile. There is no
exact Dependabot equivalent as of this writing; Renovate is the stronger choice
specifically when this "cooldown" control matters to your threat model.

## Reachability analysis and VEX

The complaint every SCA program eventually hears: *"why am I blocked on a critical
CVE in a function I never call?"* Two complementary answers:

- **Reachability analysis** (Semgrep Supply Chain, Snyk's reachable-vulnerability
  flag, similar features in commercial SCA) does call-graph analysis from your
  actual code into the vulnerable function inside the dependency, and only flags
  (or only blocks on) CVEs that are provably reachable from code you execute. This
  is a scanner capability — turn it on rather than gating on presence-in-manifest
  alone.
- **VEX (Vulnerability Exploitability eXchange)** is how you *record and share* the
  human/tool judgment that a given CVE, while present, is not exploitable in your
  specific build — status one of `not_affected` / `affected` / `fixed` /
  `under_investigation`, with a justification. Three formats exist: standalone
  **CSAF VEX** (OASIS; Red Hat publishes one per CVE per product), **OpenVEX** (a
  minimal, tool-friendly JSON format), and **VEX embedded directly in a CycloneDX
  SBOM's `vulnerabilities` array**. Pick one you can actually generate from your
  reachability tool's output and attach it as an attestation next to the SBOM
  (`cosign attest`, see `references/supply-chain-slsa-sbom-signing.md`) rather than
  a scanner-specific ignore file — a `.trivyignore` line is invisible to every other
  tool in the pipeline; a VEX statement is portable.

## Failure modes and pitfalls

- **Treating `auto`/default rule configs as stable.** `semgrep --config=auto` can
  pull different rules over time as the Registry changes; pin explicit rulesets
  (`p/owasp-top-ten`, a specific ruleset commit) for a reproducible CI gate.
- **Running `autobuild` on a non-trivial compiled-language monorepo and accepting
  silent partial coverage.** CodeQL only analyzes what it successfully builds;
  a failed/partial build means a false sense of "scanned clean." Verify the CodeQL
  build log, don't just check the job's exit code.
- **NVD-only SCA with no API key.** Both Dependency-Check and any NVD-backed tool
  will crawl painfully slowly and hit rate limits without an API key — get one
  before the first CI timeout, not after.
- **DAST against production, or against staging with no seeded test data.** Active
  scanning sends real attack payloads; run it where a false "success" (an SQLi
  payload that actually deletes rows) is contained.
- **Gating on CVSS base score alone.** Ignoring reachability turns your SCA gate
  into a noise generator that blocks on dependencies you never call while missing
  that the real risk is in a directly-imported package with a "medium" score but a
  public exploit.
