# Cloud Workstations, Skaffold, Jib, Minikube — production deep dive

Table of contents: [Why the inner loop is in scope](#why-the-inner-loop-is-in-scope-for-devsecops) ·
[Cloud Workstations architecture](#cloud-workstations-architecture) ·
[Cloud Workstations commands](#cloud-workstations-commands) ·
[Hardening Cloud Workstations](#hardening-cloud-workstations) ·
[Skaffold](#skaffold) ·
[Jib](#jib-dockerfile-less-java-containers) ·
[Minikube](#minikube-local-target) ·
[A worked skaffold.yaml](#a-worked-skaffoldyaml) ·
[Gotchas](#gotchas)

## Why the inner loop is in scope for DevSecOps

The classic supply-chain security story starts at "code is pushed to a repo." The
GCP-Architecture-Guides framing starts earlier: a developer laptop holding cloned source
and live cloud credentials is itself a soft target, and "shift security left" means
moving the edit-build-deploy loop *inside* the same perimeter, IAM, and audit-logging
controls production already has — not just scanning what comes out the other end. Cloud
Workstations is the environment; Skaffold, Jib, and Minikube are the toolchain that keeps
that environment's edit-build-deploy loop fast enough that developers don't route around
it.

## Cloud Workstations architecture

Three-level resource hierarchy:

```
workstation cluster  →  workstation config  →  workstation
(the control plane,      (image, machine type,   (an individual dev's
 VPC/subnet binding)      persistent disk size,    running environment)
                          idle/running timeouts)
```

- Workstations run on **ephemeral Compute Engine VMs** — the VM itself is disposable;
  only the **attached persistent disk** carries state between sessions (uncommitted
  work, local config, caches).
- Access is via a **browser-based IDE**, a **local IDE** through Cloud Code (VS Code,
  JetBrains IDEs including IntelliJ IDEA Ultimate and PyCharm Professional), or plain
  **SSH**.
- **Gemini Code Assist** is available inside the workstation for completion, generation,
  and chat.
- Administrators set an **idle timeout** and/or **running timeout** per config so
  forgotten workstations don't run (and bill) indefinitely.

## Cloud Workstations commands

```bash
# Cluster: the control-plane + network binding
gcloud workstations clusters create my-cluster \
  --region=us-east1 --network=projects/PROJECT/global/networks/prod-vpc \
  --subnetwork=projects/PROJECT/regions/us-east1/subnetworks/workstations-subnet

# Config: image, machine shape, disk, timeouts — the reusable template
gcloud workstations configs create my-config \
  --cluster=my-cluster --region=us-east1 \
  --machine-type=e2-standard-4 \
  --pd-disk-size=200 --pd-disk-type=pd-ssd \
  --idle-timeout=1200s --running-timeout=43200s \
  --container-predefined-image=codeoss

# Workstation: one per developer, created from a config
gcloud workstations create dev-alice \
  --cluster=my-cluster --config=my-config --region=us-east1

gcloud workstations start dev-alice --cluster=my-cluster --config=my-config --region=us-east1
gcloud workstations ssh dev-alice --cluster=my-cluster --config=my-config --region=us-east1

# Tunnel an arbitrary TCP port (e.g. a locally-running debugger) through to a workstation
gcloud workstations start-tcp-tunnel dev-alice 5005 \
  --cluster=my-cluster --config=my-config --region=us-east1 --local-host-port=localhost:5005

gcloud workstations stop dev-alice --cluster=my-cluster --config=my-config --region=us-east1
```

`gcloud workstations configs create` also accepts `--container-custom-image` in place of
`--container-predefined-image` to bake your own toolchain (language runtimes,
internal CLIs, pre-cloned repos) into the environment instead of installing at every
session start.

## Hardening Cloud Workstations

- **VPC Service Controls.** Wrap the workstations cluster's project in a perimeter the
  same way you would any other sensitive workload
  (`references/vpc-service-controls.md`). Two things specific to Workstations:
  - You must restrict `compute.googleapis.com` **whenever** you restrict
    `workstations.googleapis.com` — Workstations rides on Compute Engine underneath, and
    restricting one without the other leaves a gap.
  - `storage.googleapis.com` and `artifactregistry.googleapis.com` must stay **VPC
    accessible** inside the perimeter, or the workstation cannot pull its own container
    image.
- **Private clusters.** Configure the workstation cluster as private and its control
  plane only has an **internal IP address** — clients on the public internet cannot
  reach workstations belonging to that cluster at all, full stop.
- **Custom base images behind VPC-SC.** If the cluster is inside a perimeter and you use
  a custom container image, add an **egress rule** allowing the workstation's service
  account to reach the Container File System API on whatever project hosts that image.
  If instead you use a Google-preconfigured IDE image, allowlist the
  `cloud-workstations-images` project (**project number 662288601415**) so the perimeter
  doesn't block pulling Google's own base image.
- **"No source code on local devices."** Because the IDE runs in-browser or streams from
  the workstation, this is an enforceable posture, not just a policy document — pair it
  with disabling local file sync/download in the IDE config if that's the actual
  requirement.
- **Cloud Audit Logs + granular IAM** on the workstation resources themselves (who can
  `start`/`ssh`/`start-tcp-tunnel` into which workstation) — treat workstation access
  grants with the same care as production SSH access, because a live workstation often
  *has* production-adjacent credentials mounted.

## Skaffold

Skaffold orchestrates the watch → build → push → deploy loop so a developer edits a file
and sees the change running in a cluster without manually re-running each step. It's a
CLI + YAML config, not a service — no server-side component to secure beyond whatever
registry/cluster credentials it's handed.

```bash
skaffold dev      # watch mode: rebuild + redeploy on file change, streams logs back
skaffold run      # one-shot build + deploy, no watch
skaffold debug    # like run, but wires up language-specific debuggers in the containers
skaffold delete   # tear down what `run`/`dev` deployed
```

`skaffold.yaml` ties together a **build** config (which builder per artifact — Docker,
Jib, Buildpacks, Bazel, custom script), a **deploy** config (kubectl, Helm, Kustomize),
and named **profiles** that swap builder/deploy targets per environment (local Minikube
vs. a remote GKE cluster reached from inside a Cloud Workstation) without maintaining
two separate configs.

## Jib (Dockerfile-less Java containers)

Jib is Google's open-source Java containerizer. It builds an OCI/Docker image directly
from a Maven or Gradle build — **no Dockerfile, no local Docker daemon** — by assembling
layers itself and pushing (or loading) the result.

- Integrates as a Maven/Gradle plugin directly, independent of Skaffold, if you just want
  `mvn compile jib:build` in CI.
- Layers deliberately separate **dependencies**, **resources**, and **application
  classes** into different image layers, so a code-only change only invalidates the
  thin classes layer — dependency layers stay cached across builds.
- Defaults to a **distroless** base image, cutting attack surface (no shell, no package
  manager) compared to a hand-rolled `FROM openjdk` Dockerfile.
- Skaffold drives it via the artifact's `jib` builder:

```yaml
build:
  artifacts:
    - image: us-docker.pkg.dev/my-project/my-repo/my-service
      jib: {}   # Skaffold auto-detects Maven vs Gradle from the project
```

Because there's no daemon involved, Jib-built images work unmodified whether Skaffold is
running on a developer's Cloud Workstation, in Cloud Build, or on a laptop — the same
build path is portable by construction, which is exactly the property you want for
supply-chain consistency between "what a developer tested" and "what actually deploys."

## Minikube (local target)

Minikube runs a single-node Kubernetes cluster inside a VM (or container, depending on
driver) on the development machine — the default target when you're iterating locally
rather than deploying straight to a remote cluster.

```bash
minikube start --driver=docker
kubectl config current-context   # skaffold targets whatever kube-context is active
```

Skaffold picks up whatever `kube-context` is currently active, so a `local` profile
pointed at Minikube and a `remote` profile pointed at a GKE cluster can coexist in one
`skaffold.yaml`, selected with `skaffold dev -p local` / `skaffold dev -p remote`.

## A worked skaffold.yaml

Wires a Jib-built Java service, a Minikube local profile, and a GKE/Cloud Workstations
remote profile:

```yaml
apiVersion: skaffold/v4beta9
kind: Config
metadata:
  name: my-service
build:
  artifacts:
    - image: my-service
      jib: {}
deploy:
  kubectl:
    manifests:
      - k8s/*.yaml
profiles:
  - name: local
    activation:
      - kubeContext: minikube
    build:
      local:
        push: false          # Minikube's own Docker env, no registry round-trip needed
  - name: remote
    activation:
      - kubeContext: gke_my-project_us-east1_prod-cluster
    build:
      googleCloudBuild:
        projectId: my-project  # offload the build to Cloud Build instead of local Docker
    deploy:
      kubectl:
        defaultNamespace: staging
```

`build.local.push: false` in the `local` profile keeps images inside Minikube's own
image store instead of round-tripping through Artifact Registry — see the gotcha below
about *which* Docker environment Minikube actually reads from.

## Gotchas

- **Skaffold's maintenance status is a live point of confusion.** Community commentary
  (including some Google-adjacent sources) has described Skaffold as being in
  "maintenance mode" with reduced staffing; release history at verification time showed
  active tagged releases. Pin an explicit Skaffold version in CI and re-verify its
  release cadence yourself before betting a pipeline's reliability on it — don't assume
  either "abandoned" or "actively developed" without checking
  [github.com/GoogleContainerTools/skaffold/releases](https://github.com/GoogleContainerTools/skaffold/releases).
- **Minikube image visibility is not automatic.** An image built by your host Docker (or
  inside a Cloud Workstation's own container) is not automatically visible inside
  Minikube's Kubernetes nodes. Either point your shell at Minikube's own Docker daemon
  (`eval $(minikube docker-env)` before building) or explicitly `minikube image load` the
  built image — Skaffold's `local` builder with the right driver handles this for you,
  but a manual `docker build` + `kubectl apply` workflow will silently fail to find the
  image (`ImagePullBackOff`) if you skip this.
- **Jib needs no Docker daemon, but still needs registry credentials.** Application
  Default Credentials (via the Workstation's or Cloud Build's service account) must
  still be able to push to Artifact Registry — Jib removes the Dockerfile/daemon
  dependency, not the auth dependency.
- **VPC-SC + Workstations is an easy silent breakage.** Restricting
  `workstations.googleapis.com` without restricting `compute.googleapis.com` alongside
  it, or without VPC-allowing `storage.googleapis.com` /
  `artifactregistry.googleapis.com`, produces confusing failures at workstation
  creation or image-pull time rather than a clear permission-denied error pointing at
  the perimeter.
- **A private workstation cluster has no path back for public-internet developers.** If
  contractors or off-VPN developers need access, that has to be solved with a VPN/IAP
  path into the VPC before "make the cluster private" is viable — it's not a toggle you
  can flip without a connectivity story already in place.

## Primary sources

- [Cloud Workstations overview](https://docs.cloud.google.com/workstations/docs/overview)
- [Cloud Workstations architecture](https://docs.cloud.google.com/workstations/docs/architecture)
- [Configure VPC Service Controls and private clusters](https://docs.cloud.google.com/workstations/docs/configure-vpc-service-controls-private-clusters)
- [gcloud workstations reference](https://docs.cloud.google.com/sdk/gcloud/reference/workstations)
- [Skaffold documentation](https://skaffold.dev/) · [Understanding Skaffold (codelab)](https://codelabs.developers.google.com/understanding-skaffold)
- [Jib](https://github.com/GoogleContainerTools/jib)
- [InnerLoop Development using Cloud Workstations (Python codelab)](https://codelabs.developers.google.com/innerloop-dev-cloud-workstations-python)
