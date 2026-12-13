# Container and image scanning

Deep dive on: Trivy, Grype, and Clair for image/layer vulnerability scanning; base
image hygiene (Debian-based distroless vs Chainguard/Wolfi); layer-level CVE
provenance; and where image scanning sits relative to IaC scanning (`references/secrets-and-iac-scanning.md`)
and signing (`references/supply-chain-slsa-sbom-signing.md`).

## Contents
- [What image scanning catches that source scanning can't](#what-image-scanning-catches-that-source-scanning-cant)
- [Trivy image scanning](#trivy-image-scanning)
- [Grype](#grype)
- [Clair](#clair)
- [Layer-level CVE attribution](#layer-level-cve-attribution)
- [Base image hygiene: distroless vs Chainguard/Wolfi](#base-image-hygiene-distroless-vs-chainguardwolfi)
- [Multi-stage builds to shrink the attack surface](#multi-stage-builds-to-shrink-the-attack-surface)
- [Where and when to scan](#where-and-when-to-scan)
- [Failure modes and pitfalls](#failure-modes-and-pitfalls)

## What image scanning catches that source scanning can't

`trivy config`/Checkov reading your Dockerfile catches `USER root` or a missing
`HEALTHCHECK` — structural mistakes visible in the source. Neither catches the
actual CVE sitting in `libssl` inside your base image, because that CVE doesn't
exist in your Dockerfile — it exists in a binary that gets pulled in at build time
and only becomes visible once you inspect the built image's installed package
manifest. This is why "IaC scanning passed" and "image is vulnerability-free" are
two entirely separate claims, both of which you need: scan the Dockerfile for
structure, scan the built image for content.

## Trivy image scanning

```bash
trivy image --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed myapp:1.4.2
```

Key flags for a tuned CI gate:

- `--ignore-unfixed` — drop CVEs with no vendor patch available yet; you cannot act
  on these today, so blocking on them just trains developers to override the gate.
  Track them separately (a scheduled report, not a PR blocker).
- `--vuln-type os,library` — scan both OS packages and language-ecosystem packages
  (npm/pip/gem/etc. baked into the image); the default already does both, but be
  explicit in a pipeline where you've seen either half silently skipped due to a
  missing lockfile inside the image.
- `--list-all-pkgs` — dump every detected package, not just vulnerable ones; useful
  as an input to your own SBOM diffing, though `syft`/`trivy image --format cyclonedx`
  is the more direct path to a real SBOM (see the supply-chain reference).

Build-time scanning as a GitHub Actions step — **pin this action to a commit SHA**,
not a version tag, given the `trivy-action` supply-chain compromise in Feb–Mar 2026
documented in the top-level `SKILL.md`:

```yaml
- name: Build image
  run: docker build -t myapp:${{ github.sha }} .
- name: Scan image
  uses: aquasecurity/trivy-action@0000000000000000000000000000000000000000 # pin to the current verified commit SHA — do not trust a floating tag here
  with:
    image-ref: myapp:${{ github.sha }}
    severity: HIGH,CRITICAL
    exit-code: 1
    ignore-unfixed: true
```

Trivy also scans **running Kubernetes clusters** directly (`trivy kubernetes
cluster`), which is worth knowing about as a periodic drift-detection sweep — a
cluster can accumulate images that were compliant at deploy time but have since had
a CVE disclosed against them.

## Grype

```bash
grype myapp:1.4.2 --fail-on high
```

Grype's SBOM-first workflow is the efficient pattern once you're already generating
SBOMs with syft in the pipeline — generate the SBOM once at build time, then rescan
it as the vulnerability database updates, without re-pulling or re-analyzing the
image:

```bash
syft myapp:1.4.2 -o cyclonedx-json=sbom.json
grype sbom:sbom.json --fail-on high
```

Grype pulls from NVD, GitHub Security Advisories, and distro-specific feeds (Alpine
SecDB, Debian Security Tracker, Red Hat, Ubuntu, Amazon Linux ALAS, Oracle Linux
ELSA), updated daily — for Alpine images specifically, recent Grype versions added
ignore rules for duplicate GHSA-vs-distro-CVE matches on already-fixed packages,
which used to inflate finding counts on Alpine-based images.

Ignore rules for accepted findings (structured, auditable, unlike a code comment):

```yaml
# .grype.yaml
ignore:
  - vulnerability: CVE-2024-XXXXX
    reason: "Not reachable — affected function is in an optional codec we never load"
```

## Clair

Clair is the scanner underneath Red Hat Quay/Quay.io, and the right choice when
you're already running a Quay registry or want a **standalone, self-hosted scanning
service** with its own API rather than a CLI you invoke per-build. Architecture is
split into an **indexer** (extracts package manifests from image layers), a
**matcher** (correlates indexed packages against vulnerability feeds), and a
**notifier** (webhooks on new matches) — this decoupled design is why Clair fits a
"scan every image in the registry continuously" model better than a "run once at
build time" CI-step model, which is where Trivy/Grype are more natural. If you don't
already run Quay, Trivy or Grype as a CI step is the simpler starting point; reach
for Clair when you need registry-wide continuous scanning as an integrated platform
feature.

## Layer-level CVE attribution

A CVE report that only says "myapp:1.4.2 has CVE-2024-XXXXX in openssl" doesn't tell
you whether that came from your own `RUN apt-get install` line or from the base
image you `FROM`. Trivy's default image scan already correlates each finding to a
layer; to see it explicitly:

```bash
trivy image --format json myapp:1.4.2 | jq '.Results[].Vulnerabilities[] | {PkgName, VulnerabilityID, Layer: .Layer.DiffID}'
```

Cross-reference `Layer.DiffID` against `docker history --no-trunc myapp:1.4.2` to
find which Dockerfile instruction produced that layer. In practice the fix is almost
always one of: bump the base image tag, add a targeted `apt-get upgrade
<package>=<fixed-version>` for a base-image CVE you can't wait on, or (better, see
below) switch to a base image that rebuilds fast enough that this manual step
becomes rare.

## Base image hygiene: distroless vs Chainguard/Wolfi

**Distroless** (Google's `gcr.io/distroless/*`) strips the shell, package manager,
and everything except your app and its runtime dependencies — no `apt`, no `bash`,
so there's nothing for an attacker to `curl | sh` with even after code execution.
That property is real and worth having. The gap in 2026 is patch latency: distroless
images build on Debian stable packages, which can carry disclosed, fixed-upstream
CVEs for weeks between Debian point releases — a scanned distroless Python image has
been observed with high-severity CVEs in glibc/OpenSSL sitting present simply
because the base hadn't been rebuilt since the last Debian point release.

**Chainguard Images (built on Wolfi)** take the same distroless philosophy
(minimal, often no shell) but rebuild continuously — typically within hours of an
upstream fix landing — and publish supporting supply-chain metadata natively: an
SBOM per image, cosign signatures, and SLSA Level 3 build attestations, all
generated as part of the build rather than bolted on afterward. The practical
consequence: two images that are both "distroless" by philosophy can differ by
several high-severity CVEs at any given moment purely because of *rebuild cadence*,
not image design. If your base-image CVE count matters to your gate (and it always
eventually does), rebuild frequency is the lever to evaluate, not just "distroless
yes/no."

```dockerfile
# Chainguard base — note the cosign-verifiable, SBOM-attested image
FROM cgr.dev/chainguard/python:latest-dev AS build
# ... install deps, build ...

FROM cgr.dev/chainguard/python:latest
COPY --from=build /app /app
```

Either family is a large step up from a full `python:3.13` / `ubuntu:24.04` base
image carrying a full package manager and shell into production — pick based on
whether your org can operate the faster-moving Chainguard/Wolfi release cadence
(images change more often, which is the point, but means your pin/update discipline
has to keep up) versus the slower, more familiar Debian-release cadence of classic
distroless.

## Multi-stage builds to shrink the attack surface

Regardless of base image choice, never ship build tools (compilers, package
manager caches, dev headers) into the runtime image — they add both CVE surface and
usable-by-an-attacker tooling for zero runtime benefit:

```dockerfile
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM gcr.io/distroless/nodejs22-debian13
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
USER nonroot
CMD ["dist/server.js"]
```

The `node:22-slim` build stage never ships; only its output (`dist/`, pruned
`node_modules`) crosses into the distroless runtime stage. Run `trivy image` /
`grype` against the **final** stage's tag, not the intermediate build stage — scanning
the build stage will show you a wall of dev-dependency CVEs that never actually ship.

## Where and when to scan

- **At build time (CI)**, blocking on new high/critical — this is the cheap point,
  nothing has shipped yet.
- **At push time (registry-native scanning)** if your registry supports it (Quay/Clair,
  most managed registries) — a second, independent check that doesn't depend on the
  CI pipeline having run correctly.
- **On a schedule against everything already deployed** — base-image CVEs get
  disclosed after you shipped a perfectly clean image; a nightly/weekly re-scan of
  running images is how you find out your fleet has drifted from "clean" without
  anyone having changed a line of code.
- **At admission** (policy-as-code gate verifying a signature/attestation that
  proves the image passed the above stages) — see
  `references/policy-as-code-and-ci-gates.md` and
  `references/supply-chain-slsa-sbom-signing.md`. This is what stops a scanned-clean
  image from being swapped for an unscanned one between CI and the cluster.

## Failure modes and pitfalls

- **Scanning the Dockerfile and calling it "container security."** IaC/Dockerfile
  scanning and image scanning catch different things; you need both.
- **Scanning an intermediate build stage instead of the final image.** Inflates
  findings with build-only tooling that never ships, and can mask what's actually in
  the runtime layer if the scan is treated as authoritative.
- **Blocking on every unfixed CVE.** There is no patch to apply today; `--ignore-unfixed`
  (Trivy) or an equivalent filter keeps the gate actionable and stops the
  override-everything reflex.
- **Never re-scanning a deployed image.** A base-image CVE disclosed after deploy
  doesn't retroactively fail your CI job — only a scheduled re-scan of what's
  actually running catches it.
- **Choosing a base image on "distroless" branding alone.** Rebuild cadence, not
  just package minimalism, drives actual CVE exposure over time — check how often
  the specific image you're pulling actually gets rebuilt.
- **Pulling a scanner Action/image by a floating tag.** The same lesson as the
  top-level Trivy incident applies here specifically because this is a container
  scanning step — pin the scanner's own Action/image reference to a digest or SHA.
- **No admission-time verification.** Without a signature/attestation check at
  deploy time, a scanned-and-blocked-clean image in CI provides no guarantee about
  what actually gets pulled by the cluster — someone (or something compromised) can
  push a different tag straight to the registry.
