# The GitOps branch model — candidate/production, PR-driven apply, revert-based rollback

Two Google reference implementations define the pattern this skill is built around:
[`GoogleCloudPlatform/gke-gitops-tutorial-cloudbuild`](https://github.com/GoogleCloudPlatform/gke-gitops-tutorial-cloudbuild)
(two-repo, candidate→production branches, GKE target) and
[`GoogleCloudPlatform/solutions-terraform-cloudbuild-gitops`](https://github.com/GoogleCloudPlatform/solutions-terraform-cloudbuild-gitops)
(single-repo, branch-per-environment, Terraform target). Both encode the same rule:
**the only way infrastructure changes is a merged commit; the only way to undo a change
is another commit.** Nobody fixes production with a local `kubectl`/`terraform` command.

## Table of contents
- [Shape 1: two-repo, candidate→production branches (GKE)](#shape-1-two-repo-candidateproduction-branches-gke)
- [Shape 2: single-repo, branch-per-environment (Terraform)](#shape-2-single-repo-branch-per-environment-terraform)
- [PR-driven plan/apply and the real merge gate](#pr-driven-planapply-and-the-real-merge-gate)
- [Rollback: git-revert vs re-running an old job](#rollback-git-revert-vs-re-running-an-old-job)
- [Environment promotion layouts](#environment-promotion-layouts)
- [Drift detection](#drift-detection)
- [State locking](#state-locking)
- [IAM for the pipeline's service account](#iam-for-the-pipelines-service-account)

## Shape 1: two-repo, candidate→production branches (GKE)

`gke-gitops-tutorial-cloudbuild` splits application code from deployment state into two
repositories:

- **app repo** — application source. A push to `main` triggers CI: run tests, build a
  container image, push it to Artifact Registry.
- **env repo** — Kubernetes manifests only, nothing else. Two branches carry meaning:
  - **`candidate`** — every deploy *attempt*. CI's last step renders the manifest
    template with the new image tag and pushes it here. This branch's history is "what
    we tried to deploy and when."
  - **`production`** — every deploy that *succeeded*. A second trigger watches
    `candidate`, runs `kubectl apply` against the GKE cluster, and — only after that
    apply succeeds — copies the same manifest into `production` and pushes. This
    branch's history is "what's actually running," and it's authoritative: you can
    answer "what's in prod right now" by reading one file on one branch, no cluster
    access required.

```yaml
# cloudbuild.yaml (CI) — abbreviated from the reference repo
steps:
- name: 'python:3.7-slim'
  id: Test
  entrypoint: /bin/sh
  args: ['-c', 'pip install flask && python test_app.py -v']

- name: 'gcr.io/cloud-builders/docker'
  id: Build
  args:
  - 'build'
  - '-t'
  - 'us-central1-docker.pkg.dev/$PROJECT_ID/my-repository/hello-cloudbuild:$SHORT_SHA'
  - '.'

- name: 'gcr.io/cloud-builders/docker'
  id: Push
  args:
  - 'push'
  - 'us-central1-docker.pkg.dev/$PROJECT_ID/my-repository/hello-cloudbuild:$SHORT_SHA'
```

```yaml
# cloudbuild-delivery.yaml (CD) — triggered on push to the env repo's candidate branch
steps:
- name: 'gcr.io/cloud-builders/kubectl'
  args: ['apply', '-f', 'kubernetes.yaml']
  env:
  - 'CLOUDSDK_COMPUTE_REGION=us-central1'
  - 'CLOUDSDK_CONTAINER_CLUSTER=hello-cloudbuild'

- name: 'gcr.io/cloud-builders/git'
  entrypoint: /bin/sh
  args:
  - '-c'
  - |
    git checkout production
    git checkout candidate -- kubernetes.yaml
    git config user.email $(gcloud auth list --filter=status:ACTIVE --format='value(account)')
    git commit -m "Deploy $SHORT_SHA to production" -m "Built from commit $COMMIT_SHA of repo $REPO_NAME" -m "Author: $(git log --format='%an <%ae>' -n 1 HEAD)"
    git push origin production
```

The commit message on `production` is the audit trail: which commit, which repo, which
author — reconstructable from `git log` alone, no external system needed. Rolling back
means either reverting the offending commit on `candidate` and letting the pipeline
re-run, or re-invoking a previous successful Cloud Build job — see
[Rollback](#rollback-git-revert-vs-re-running-an-old-job) for the trade-off.

## Shape 2: single-repo, branch-per-environment (Terraform)

`solutions-terraform-cloudbuild-gitops` uses one repository with a `dev` branch and a
`prod` (or similarly named production) branch, and a directory-per-environment layout
(`environments/dev/`, `environments/prod/`). The same `cloudbuild.yaml` runs on every
branch; it uses `$BRANCH_NAME` to decide which environment directory to act on:

```yaml
# cloudbuild.yaml — real content from the reference repo (dev branch), lightly reformatted
steps:
- id: 'tf init'
  name: 'hashicorp/terraform:1.0.0'
  entrypoint: 'sh'
  args:
  - '-c'
  - |
      if [ -d "environments/$BRANCH_NAME/" ]; then
        cd environments/$BRANCH_NAME
        terraform init
      else
        for dir in environments/*/; do
          cd ${dir}
          env=${dir%*/}; env=${env#*/}
          echo "*** TERRAFORM INIT at environment: ${env} ***"
          terraform init || exit 1
          cd ../../
        done
      fi

- id: 'tf plan'
  name: 'hashicorp/terraform:1.0.0'
  entrypoint: 'sh'
  args:
  - '-c'
  - |
      if [ -d "environments/$BRANCH_NAME/" ]; then
        cd environments/$BRANCH_NAME
        terraform plan
      else
        for dir in environments/*/; do
          cd ${dir}
          env=${dir%*/}; env=${env#*/}
          echo "*** TERRAFORM PLAN at environment: ${env} ***"
          terraform plan || exit 1
          cd ../../
        done
      fi

- id: 'tf apply'
  name: 'hashicorp/terraform:1.0.0'
  entrypoint: 'sh'
  args:
  - '-c'
  - |
      if [ -d "environments/$BRANCH_NAME/" ]; then
        cd environments/$BRANCH_NAME
        terraform apply -auto-approve
      else
        echo "SKIPPING APPLY — '$BRANCH_NAME' is not an official environment."
      fi
```

The `if [ -d "environments/$BRANCH_NAME/" ]` branching is the whole trick: if the
current branch name matches a real environment directory (`dev`, `prod`), Terraform
plans/applies *only that environment*; on any other branch (a feature branch, say) it
falls through to a "plan every environment, but never apply" loop — a cheap way to
validate that a change doesn't break Terraform's plan phase anywhere, without risking
an apply anywhere, before it's even merged.

## PR-driven plan/apply and the real merge gate

Combine both shapes with two triggers per environment:

1. **PR trigger** — `--pull-request-pattern` matching the target branch, build config
   runs `terraform plan`/`kubectl diff` only, posts result as a GitHub Check.
2. **Push trigger** — `--branch-pattern` matching the same branch, runs the real
   `apply`, fires only after merge.

Branch protection rules requiring the PR trigger's check to pass before merge is the
actual gate — Cloud Build has no native concept of "block this merge," it only reports
status that GitHub (or GitLab/Bitbucket) enforces. This is also why `--require-approval`
on the trigger (`references/cloud-build-pipelines.md`) is a *different* gate: it holds a
build itself before it runs, useful for the apply trigger on a sensitive environment
even after merge, as a last human checkpoint distinct from code review.

## Rollback: git-revert vs re-running an old job

Both reference repos support rollback, via two genuinely different mechanisms:

- **`git revert`** (the mechanism this skill leads with): revert the commit that
  introduced the bad change, push, let the normal pipeline run. The source-of-truth
  history stays linear and honest — anyone reading `git log` sees the revert and why.
  Works uniformly whether the target is Terraform state, K8s manifests, or a
  Config-Sync-reconciled repo, because it's just "another normal commit."
- **Re-run a previous successful Cloud Build job** (`gke-gitops-tutorial-cloudbuild`'s
  documented alternative): re-invoke the old build, which re-applies old content. This
  works, but the **production branch must still end up reflecting that rollback** —
  otherwise the next `candidate`→`production` promotion (or the next Config Sync
  reconcile, if one is watching the same repo) silently reintroduces the very state you
  just rolled back from. Treat "re-run the job" as something that still needs a
  corresponding commit on the source-of-truth branch, not a substitute for one.

Prefer `git revert` by default — it's the mechanism that can't accidentally leave git
and reality disagreeing.

## Environment promotion layouts

Three layouts, same idea, different blast radius/friction trade-off:

| Layout | Blast radius if a bad merge lands | Review friction |
|---|---|---|
| **Directory per environment**, one repo, one branch (`environments/dev`, `environments/prod`) | Low — a PR touching `environments/prod/` is visibly a prod change | Low — one PR, diff shows exactly what changes where |
| **Branch per environment**, one repo (`solutions-terraform-cloudbuild-gitops`) | Medium — promotion is a branch merge (`dev`→`prod`), history per branch is clean | Medium — need a deliberate promotion PR/merge step |
| **Repo per environment / two-repo split** (`gke-gitops-tutorial-cloudbuild`'s app/env split) | Lowest — env repo's access control is fully independent of app repo's | Highest — contributors need access to (and understanding of) two repos |

Pick based on team size and who's allowed to touch prod config: a two-repo split earns
its complexity once "anyone who can merge an app PR" and "anyone who can approve a prod
deploy" need to be different sets of people.

## Drift detection

Cloud Build pipelines are event-driven — they run once, on a trigger, then stop. Nothing
here continuously notices if someone changes a resource by hand outside the pipeline
(unlike Config Sync's continuous reconciliation, `references/config-sync-and-argo.md`).
Bridge that gap with a scheduled trigger:

```bash
# Cloud Scheduler -> Pub/Sub -> a Cloud Build trigger on a Pub/Sub topic,
# running on a cron, executing:
terraform plan -detailed-exitcode
# exit 0 = no changes, exit 2 = drift detected, exit 1 = error
```

`-detailed-exitcode` is what makes this useful in a pipeline: a plain `terraform plan`
always exits 0, so a scheduled drift check needs the detailed exit codes to actually
alert (exit 2) instead of silently succeeding every run. Wire the Pub/Sub trigger's
build result into whatever paging/Slack you already use for build failures.

## State locking

`solutions-terraform-cloudbuild-gitops`-style pipelines back Terraform state with a GCS
bucket. The GCS backend supports state locking natively and by default — no `lock =
true` or extra config needed. Terraform writes a `<workspace>.tflock` object alongside
the state file for the duration of any state-modifying operation (`plan`, `apply`,
`destroy`); a concurrent Cloud Build run attempting the same operation sees the lock and
fails fast instead of racing. This is also a reason to keep `terraform apply` steps
serialized per environment (one trigger per branch, Cloud Build doesn't run two builds
from the same trigger concurrently against the same state by default) rather than
fanning environment applies out in parallel `waitFor: ['-']` steps within one build.

## IAM for the pipeline's service account

Whichever shape you use, the build's service account needs write access to whatever it
applies — and this is exactly where the 2024 default-service-account change
(`references/cloud-build-pipelines.md`) bites hardest: a fresh project's default SA has
none of the broad access the old legacy default had. For a Terraform-apply pipeline,
grant a dedicated SA only the roles the actual resources being managed require (e.g.
`roles/compute.admin` on a compute-only environment, not `roles/editor` on the whole
project), plus `roles/storage.objectAdmin` scoped to the state bucket for locking/state
read-write. For a `kubectl apply` pipeline, that's a GKE RBAC binding for the build SA's
identity (via Workload Identity Federation for GitHub-hosted runners, or the SA's own
credentials for Cloud-Build-hosted builds) — scoped to the namespaces that pipeline
actually deploys into, not cluster-admin.
