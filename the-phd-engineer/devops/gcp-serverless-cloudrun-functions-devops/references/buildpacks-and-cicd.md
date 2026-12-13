# Buildpacks and CI/CD — containerizing without a Dockerfile

Cloud Native Buildpacks turn source code into an OCI image without you writing
or maintaining a Dockerfile — Google's builder auto-detects your language,
picks matching buildpacks, and assembles a runnable, standard container image
that runs anywhere OCI images run, not just on Cloud Run. This file covers the
buildpacks mechanics; for `cloudbuild.yaml` step/trigger authoring, SLSA
provenance, and Cloud Deploy pipeline design in depth, see the sibling
`gcp-gitops-cloudbuild-devops` skill — this file focuses on what's specific to
the buildpacks path.

## Table of contents

- [Builder images](#builder-images)
- [`gcloud run deploy --source`](#gcloud-run-deploy---source)
- [`pack build` directly](#pack-build-directly)
- [Cloud Build's native buildpacks support](#cloud-builds-native-buildpacks-support)
- [Automatic base image updates](#automatic-base-image-updates)
- [IAM for source deploys](#iam-for-source-deploys)
- [Pipeline shape: source → build → deploy](#pipeline-shape-source--build--deploy)
- [Gotchas](#gotchas)
- [Sources](#sources)

## Builder images

| Tag | Base OS | Status |
|---|---|---|
| `gcr.io/buildpacks/builder:latest` | Currently resolves to `google-24` | Default, recommended for new work |
| `gcr.io/buildpacks/builder:google-24` | Ubuntu 24 LTS | Current |
| `gcr.io/buildpacks/builder:google-22` | Ubuntu 22 LTS | Still supported, pin explicitly if you need it |
| `gcr.io/buildpacks/builder:v1` | Ubuntu 18 | Legacy — still resolves, don't start new projects on it |

Pin an explicit tag (`google-24`, not `latest`) in anything reproducible —
build pipelines, `pack build --builder` invocations checked into source — so a
future Google-side default bump doesn't silently change your base OS out from
under a pinned pipeline. `latest` is fine for ad hoc local iteration where you
want current-and-patched by definition.

## `gcloud run deploy --source`

```bash
gcloud run deploy my-service --source=. --region=us-central1
```

Resolution order: if a `Dockerfile` exists in the source root, it's used,
full stop — buildpacks are skipped entirely, silently. Otherwise, Google Cloud
buildpacks auto-detect your language/runtime and build. Either way, the actual
build runs as a **real Cloud Build job**, not a local build — `--source`
uploads your directory (respecting `.gcloudignore`, or `.gitignore` if no
`.gcloudignore` exists, or whatever `--ignore-file` you specify) to a staging
location and triggers Cloud Build server-side.

A first source deploy in a region auto-creates an Artifact Registry Docker
repository named `cloud-run-source-deploy` if one doesn't already exist there.

```bash
# Deploying a Cloud Run function via the same --source path — --function
# tells buildpacks/Cloud Run "this is a function, not a generic app"
gcloud run deploy hello-http --source=. --function=helloHttp --region=us-central1
```

Useful adjacent flags on `gcloud run deploy` (verified against installed SDK
575.0.0):

- `--build-env-vars-file=FILE` / `--set-build-env-vars=KEY=VALUE` — env vars
  visible **only during the build** (e.g., a private package registry token),
  distinct from `--set-env-vars` which configures the running container.
- `--build-service-account=SERVICE_ACCOUNT` — run the Cloud Build job under a
  specific, scoped identity rather than the project's default Cloud Build
  service account.
- `--build-worker-pool=BUILD_WORKER_POOL` — build inside a private Cloud Build
  worker pool (`projects/P/locations/L/workerPools/W`) when the build itself
  needs VPC access (an internal artifact mirror, an internal package index).

## `pack build` directly

For building a buildpacks image outside of `gcloud run deploy` — local
iteration, a non-Cloud-Build CI system, or testing a builder upgrade before
rolling it into a pipeline:

```bash
# Install: https://buildpacks.io/docs/tools/pack/
pack build my-service --builder gcr.io/buildpacks/builder:google-24
pack build my-service --builder gcr.io/buildpacks/builder:google-24 \
  --env GOOGLE_ENTRYPOINT="node server.js" \
  --path ./services/api
docker push us-docker.pkg.dev/PROJECT/repo/my-service
```

`pack build` runs entirely locally (needs a local Docker daemon) — it's the
same buildpacks logic `gcloud run deploy --source` invokes server-side, useful
for verifying a build works, or debugging a buildpacks detection failure,
without burning a Cloud Build invocation per iteration.

## Cloud Build's native buildpacks support

Cloud Build has first-class buildpacks support via `--pack`, independent of
both `pack build` and `gcloud run deploy --source` — useful when buildpacks
need to be one step in a larger `cloudbuild.yaml` pipeline rather than the
entire deploy:

```bash
gcloud builds submit --pack=image=us-docker.pkg.dev/PROJECT/repo/my-service,builder=gcr.io/buildpacks/builder:google-24
```

`--pack=[builder=BUILDER],[env=ENV],[image=IMAGE]` — `image` is required and
must be in the `gcr.io` or `pkg.dev` namespace; `builder` defaults to
`gcr.io/buildpacks/builder` (the untagged reference) if omitted — pin it
explicitly for reproducibility, same reasoning as above. For full
`cloudbuild.yaml` step authoring around this (multi-step pipelines, `waitFor`
DAGs, SLSA3 provenance via `requestedVerifyOption: VERIFIED`), see
`gcp-gitops-cloudbuild-devops`.

## Automatic base image updates

Buildpacks images separate your app code from the underlying OS/language
runtime layers ("base image") — Google can patch the base image layer for
security fixes without you rebuilding, if you opt in:

```bash
# Standard Cloud Run services — explicit opt-in required
gcloud run deploy my-service --source=. \
  --base-image=nodejs24 --automatic-updates
```

For a Cloud Run **function** deployed via `--function` (or via `gcloud
functions deploy`), automatic base image security updates are **enabled by
default** — no separate opt-in flag needed, a real behavioral difference from
plain services worth knowing before you go looking for a flag that doesn't
apply to functions.

The tradeoff: a base-image rollout does **not** create a new revision. That
means no rollback point if a patched base image breaks your app in some subtle
way — you can't `gcloud run services update-traffic --to-revisions` your way
back to "before the patch," because there was never a new revision in the
first place. Weigh that against the benefit (OS/runtime CVEs patched without
you lifting a finger) per service — it's a reasonable default for most
services, a real risk to evaluate for anything where an unreviewable,
un-rollback-able runtime change is unacceptable.

## IAM for source deploys

| Identity | Role | Why |
|---|---|---|
| The deployer (person or CI service account running `gcloud run deploy --source`) | `roles/run.sourceDeveloper` | Permission to trigger a source-based deploy |
| Same deployer | `roles/serviceusage.serviceUsageConsumer` | Permission to consume the project's enabled APIs during the build |
| Same deployer | `roles/iam.serviceAccountUser` | Permission to act as the Cloud Build / Cloud Run runtime service accounts involved |
| The Cloud Build service account | `roles/run.builder` | Permission for the build itself to push the resulting image and hand off to Cloud Run |

Required APIs: Cloud Run Admin API (`run.googleapis.com`) and Cloud Build API
(`cloudbuild.googleapis.com`) both need to be enabled on the project before the
first source deploy will succeed.

## Pipeline shape: source → build → deploy

For anything beyond `gcloud run deploy --source` run ad hoc, wire buildpacks
into a real pipeline: a Cloud Build trigger (Cloud Build repositories 2nd-gen,
or Developer Connect for GitHub/GitLab/Bitbucket) fires on push, runs a
`cloudbuild.yaml` step using `--pack` (or `pack build` inside a custom step) to
produce the image, pushes to Artifact Registry, then hands off to Cloud Deploy
for progressive rollout:

```yaml
# skaffold.yaml — the deploy stanza for a Cloud Run target is intentionally
# left empty; Cloud Deploy populates it at render time from the target definition.
apiVersion: skaffold/v4beta7
kind: Config
manifests:
  rawYaml:
    - service.yaml   # your google_cloud_run_v2_service-equivalent manifest
deploy:
  cloudrun: {}
```

Cloud Deploy then drives promotion (candidate → production, canary
percentages, manual approval gates) across Cloud Run targets the same way it
does for GKE — see `gcp-gitops-cloudbuild-devops` for the full
pipeline/target/`Automation`-rule authoring story; this skill's scope stops at
"here's how the image gets built."

## Gotchas

- **A stray Dockerfile silently wins over buildpacks.** No warning, no error —
  `gcloud run deploy --source` just uses it. If a build looks different than
  expected, check for a forgotten or vestigial `Dockerfile` in the source root
  before debugging buildpacks detection logic that was never actually invoked.
- **`latest` builder tag drifting a pipeline's base OS out from under it.** A
  Google-side bump of what `latest` resolves to (e.g., `google-22` →
  `google-24`) changes your build's base OS on the next run with zero commit
  in your own repo — pin an explicit tag anywhere reproducibility matters.
- **Base image auto-updates with no new revision, no rollback.** If
  `--automatic-updates` is enabled and a patched base image breaks something,
  there's no revision to roll back to for that specific change — you'd need to
  force a fresh deploy (which will just pick up the same patched base again)
  or temporarily disable automatic updates and pin a known-good base image
  explicitly.
- **Assuming `--set-env-vars` affects the build.** It doesn't — that's runtime
  configuration. Build-time-only values (private registry auth, build flags)
  need `--set-build-env-vars`/`--build-env-vars-file` instead; mixing the two
  up means a build-time secret leaks into the running container's environment,
  or a runtime config value silently never reaches the build.
- **Forgetting `roles/run.builder` on the Cloud Build service account** when
  it's a custom (non-default) service account — the build itself will
  succeed, but the handoff to Cloud Run fails with a permissions error that
  doesn't obviously point back at "check the Cloud Build SA's roles."
- **Buildpacks can't express everything a Dockerfile can.** Unusual system
  dependencies, multi-stage build tricks, or non-standard entrypoints are
  legitimate reasons to drop in a Dockerfile — buildpacks are the default
  because most services don't need that, not because Dockerfiles are wrong.

## Sources

- [GoogleCloudPlatform/buildpacks](https://github.com/GoogleCloudPlatform/buildpacks)
- [Builders | Buildpacks](https://docs.cloud.google.com/docs/buildpacks/builders)
- [Deploying from source code](https://docs.cloud.google.com/run/docs/deploying-source-code)
- [Configure automatic base image updates](https://docs.cloud.google.com/run/docs/configuring/services/automatic-base-image-updates)
- [buildpacks.io](https://buildpacks.io/docs/tools/pack/) — the `pack` CLI
- [Use Skaffold with Cloud Deploy](https://docs.cloud.google.com/deploy/docs/using-skaffold)
- `gcloud run deploy --help`, `gcloud builds submit --help` — verified against installed SDK 575.0.0
