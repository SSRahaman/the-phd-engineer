# Artifact Registry and cloud-builders — life after Container Registry

Container Registry is not "being deprecated" — as of this skill's last verification
date it is **fully shut down**. This reference covers what that actually means in
practice, how Artifact Registry's repository model differs from GCR's, and the official
`cloud-builders` image catalog that most `cloudbuild.yaml` files reference by name.

## Table of contents
- [Container Registry shutdown: exact timeline and what still works](#container-registry-shutdown-exact-timeline-and-what-still-works)
- [What actually changes vs GCR](#what-actually-changes-vs-gcr)
- [Repository modes: standard, remote, virtual](#repository-modes-standard-remote-virtual)
- [Supported formats](#supported-formats)
- [Cleanup policies](#cleanup-policies)
- [IAM for Artifact Registry](#iam-for-artifact-registry)
- [The official cloud-builders images](#the-official-cloud-builders-images)
- [Community builders and writing your own](#community-builders-and-writing-your-own)

## Container Registry shutdown: exact timeline and what still works

| Date | Event |
|---|---|
| 2023-05-15 | Container Registry announced deprecated; Artifact Registry named as successor. |
| 2025-03-18 | **Writes disabled** — pushing new images to Container Registry stops working. |
| 2025-06-03 | **Reads disabled** — pulling existing images from Container Registry stops working. |
| 2025-10-14 | **Images deleted** — any customer repository not migrated by this date is gone. |

All four dates are in the past as of this skill's verification date — there is no
"still time to migrate" scenario left; any `gcr.io/my-project/...` repository not
migrated is simply gone. What **does** still resolve: Google's own publicly hosted
`gcr.io` images — including every `gcr.io/cloud-builders/*` reference in an existing
`cloudbuild.yaml` — because those hostnames are now served by Artifact Registry itself,
which automatically redirects `gcr.io` requests for its own hosted content. You do not
need to rewrite `gcr.io/cloud-builders/docker` to an `*.pkg.dev` path for it to keep
working; that redirect is specifically for **Google-owned** images on legacy `gcr.io`
hosts, not a general amnesty for customer repos.

## What actually changes vs GCR

Beyond "it's a different product," two behavioral differences catch teams migrating
existing pipelines:

- **Regionality is now explicit.** GCR's `gcr.io`/`eu.gcr.io`/`asia.gcr.io` were
  automatically-managed multi-region buckets; every Artifact Registry repository is
  created in **one specific location** you choose (a region or a multi-region like
  `us`), and an image path (`LOCATION-docker.pkg.dev/PROJECT/REPO/IMAGE`) bakes that
  location in. Pulling from a different region than where you push incurs cross-region
  egress you didn't pay under GCR's model.
- **IAM is per-repository, not per-bucket/project.** GCR access control rode on the
  underlying GCS bucket's IAM, which was effectively one blast radius per project.
  Artifact Registry grants (`roles/artifactregistry.reader`/`.writer`/`.repoAdmin`) are
  scoped to one specific repository — a real improvement for least privilege, but it
  means a migration that just "copies the old GCR IAM policy" over doesn't automatically
  give the right team access to the right new repo; audit and re-grant deliberately.

## Repository modes: standard, remote, virtual

| Mode | What it is | Cleanup policies? |
|---|---|---|
| **Standard** | A normal repository you push artifacts to directly. | Yes. |
| **Remote** | A read-only cache in front of an upstream registry (Docker Hub, `npmjs.com`, Maven Central, PyPI, and others per format) — first pull fetches and caches from upstream, subsequent pulls are served from the cache in-region. Eliminates external egress cost and speeds up builds that pull the same base images/packages repeatedly. | Yes. |
| **Virtual** | A single read-only endpoint that fans out to **several** upstream repositories (standard, remote, or other virtual) of the same format — simplifies client configuration to one URL instead of many. | **No** — cleanup policies cannot be applied to a virtual repository at all. |

A repository's mode (and format) is fixed at creation — there's no "convert standard to
virtual later."

## Supported formats

Docker, npm, Maven/Java, Python, Go, Apt, Yum, Helm, generic (arbitrary files), Ruby
gems, and Kubeflow Pipeline (KFP) templates. One format per repository — you don't mix
Docker images and npm packages in the same repo. NuGet is not among the supported
formats as of this verification; confirm current support before depending on it if a
.NET package feed is in scope.

## Cleanup policies

A cleanup policy is a JSON file applied to a **standard or remote** repository (not
virtual — see above):

```json
[
  {
    "name": "delete-old-untagged",
    "action": { "type": "Delete" },
    "condition": {
      "tagState": "untagged",
      "olderThan": "30d"
    }
  },
  {
    "name": "keep-recent-releases",
    "action": { "type": "Keep" },
    "mostRecentVersions": {
      "packageNamePrefixes": ["svc-"],
      "keepCount": 10
    }
  }
]
```

Key rules:
- `condition` supports `tagState` (`tagged`/`untagged`/`any`), `tagPrefixes`,
  `versionNamePrefixes`, `packageNamePrefixes`, `olderThan`, `newerThan` (durations as
  `Ns`/`Nm`/`Nh`/`Nd`).
- `action.type` is `Delete` or `Keep`.
- A **`mostRecentVersions`** block (keep the newest N per package) is a distinct
  mechanism from a conditional `Keep` — **you cannot combine conditional-keep and
  most-recent-versions logic in the same policy entry.**
- Max **10 policies** per repository.
- Immutable (tagged, if the repo has tag immutability on) artifacts cannot be deleted by
  a cleanup policy regardless of what the policy says.
- Policy evaluation runs as a background job — changes take roughly a day to actually
  start deleting anything, they are not instantaneous.

```bash
# Always dry-run first — this tells you what WOULD be deleted without deleting it
gcloud artifacts repositories set-cleanup-policies app \
  --location=us-central1 --policy=cleanup-policy.json --dry-run

gcloud artifacts repositories list-cleanup-policies app --location=us-central1

# Once satisfied:
gcloud artifacts repositories set-cleanup-policies app \
  --location=us-central1 --policy=cleanup-policy.json --no-dry-run
```

## IAM for Artifact Registry

Grant the Cloud Build service account (or whichever pipeline pushes images)
`roles/artifactregistry.writer` scoped to the **specific repository**, not the project:

```bash
gcloud artifacts repositories add-iam-policy-binding app \
  --location=us-central1 \
  --member="serviceAccount:cloudbuild-deployer@$PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/artifactregistry.writer"
```

Readers (a GKE node pool's SA pulling images, or a Cloud Run revision) only need
`roles/artifactregistry.reader` on the same repo — never grant `.writer` to something
that only ever pulls.

## The official cloud-builders images

[`GoogleCloudPlatform/cloud-builders`](https://github.com/GoogleCloudPlatform/cloud-builders)
is the source for Google's maintained builder images, each referenced in a
`cloudbuild.yaml` step as `gcr.io/cloud-builders/NAME` (still resolves post-GCR-shutdown
per the redirect above):

`bazel`, `curl`, `docker`, `dotnet`, `gcloud`, `gcs-fetcher`, `git`, `gke-deploy`, `go`,
`gradle`, `gsutil`, `javac`, `kubectl`, `mvn`, `npm`, `twine`, `wget`, `yarn` — plus
`aactl` (artifact-analysis/attestation tooling). Each has its own `cloudbuild.yaml` in
the repo that builds and pushes that image, so if you need to modify one (pin a tool
version, add a package) you fork the Dockerfile, not the invocation pattern.

`gke-deploy` is worth calling out specifically for this skill's scope: it wraps
`kubectl apply` with GKE-aware defaults (workload identity checks, structured deploy
summaries) and is a common drop-in for the `kubectl` builder in a CD step.

## Community builders and writing your own

[`GoogleCloudPlatform/cloud-builders-community`](https://github.com/GoogleCloudPlatform/cloud-builders-community)
holds community-contributed builders — explicitly **not** official Google images, and
critically, **no prebuilt images are published** for them. Using one means cloning the
Dockerfile, building it yourself, and pushing it to your own Artifact Registry repo
before any `cloudbuild.yaml` can reference it. A PR into that repo requires its own
`cloudbuild.yaml` plus at least one working example, if you're contributing one back.

Writing a fully custom builder is the same shape either way — a `Dockerfile` with an
`ENTRYPOINT` that does the work, built once and pushed to a repo you control:

```dockerfile
FROM alpine:3.20
RUN apk add --no-cache curl jq
ENTRYPOINT ["/bin/sh", "-c"]
```

```bash
gcloud builds submit --tag us-central1-docker.pkg.dev/$PROJECT_ID/builders/curl-jq .
```

```yaml
# referenced in any cloudbuild.yaml thereafter:
steps:
- name: 'us-central1-docker.pkg.dev/$PROJECT_ID/builders/curl-jq'
  args: ['curl -s https://api.example.com | jq .status']
```
