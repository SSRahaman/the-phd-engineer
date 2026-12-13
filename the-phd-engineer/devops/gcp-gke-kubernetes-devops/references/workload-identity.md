# Workload Identity Federation for GKE

## Why this exists

Every GKE node runs as some Compute Engine service account (by default, the
**Compute Engine default service account** — historically over-provisioned
with `roles/editor`-adjacent breadth on many projects). Before Workload
Identity existed, a pod that needed a Google Cloud API had exactly two bad
options: inherit the node's service account wholesale (every pod on that node
gets those permissions — a lateral-movement gift to anyone who compromises one
container), or have a JSON service-account key minted, stored in a Kubernetes
Secret, and mounted into the pod (a long-lived, exportable credential that
outlives rotation policy and shows up in `git log` more often than anyone
wants to admit).

**Workload Identity Federation for GKE** replaces both. It lets a Kubernetes
ServiceAccount (KSA) — a Kubernetes-native, namespace-scoped identity — act as
an IAM principal, either directly or by impersonating a Google service account
(GSA). No keys are minted, nothing is downloaded, and permissions are scoped
to exactly the KSA (and therefore, in practice, exactly the workload) that
needs them.

This is a rename: the feature used to be called plain "Workload Identity."
The mechanics didn't fork — it's the same feature under a name that better
matches the underlying GCP-wide Workload Identity Federation product (which
also federates AWS, Azure, and generic OIDC/SAML identities). If you find
older docs, blog posts, or Terraform modules calling it "Workload Identity,"
they're describing the same thing.

## Enabling it on the cluster

Autopilot: **always on**, cannot be disabled, no setup step.

Standard: off by default, enable at creation or on an existing cluster —

```bash
# At creation
gcloud container clusters create prod-standard \
  --region=us-central1 \
  --workload-pool=PROJECT_ID.svc.id.goog

# On an existing cluster
gcloud container clusters update prod-standard \
  --region=us-central1 \
  --workload-pool=PROJECT_ID.svc.id.goog
```

The workload identity **pool** is always `PROJECT_ID.svc.id.goog` — one pool
per project, not per cluster. Enabling it cluster-wide doesn't retroactively
touch existing node pools; **new** node pools default to using it, but
existing ones need an explicit update:

```bash
gcloud container node-pools update my-pool \
  --cluster=prod-standard \
  --region=us-central1 \
  --workload-metadata=GKE_METADATA
```

`--workload-metadata=GKE_METADATA` is what actually turns on the per-node
metadata-server proxy that intercepts pod calls to `169.254.169.254` and
answers with federated, KSA-scoped credentials instead of the raw node
identity — this is the mechanism, not just a label. Without it on a given
node pool, pods scheduled there fall back to seeing the node's own identity
at the metadata endpoint, silently defeating the whole point.

## Binding a Kubernetes ServiceAccount to IAM

There are two supported methods. Use the direct method where the target API
supports it; fall back to the GSA method everywhere else.

### Method A — direct principal grant (fewer moving parts)

Grant an IAM role straight to the KSA's principal identifier. No Google
service account is created at all.

```bash
kubectl create serviceaccount my-ksa --namespace my-ns

gcloud projects add-iam-policy-binding projects/PROJECT_ID \
  --role="roles/storage.objectViewer" \
  --member="principal://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/PROJECT_ID.svc.id.goog/subject/ns/my-ns/sa/my-ksa" \
  --condition=None
```

Note the identifier uses the numeric **PROJECT_NUMBER** (not the project ID)
in the `projects/` path, but the project **ID** in the pool name
(`PROJECT_ID.svc.id.goog`) — mixing these up is the single most common typo
when hand-writing this string. Get the number with:

```bash
gcloud projects describe PROJECT_ID --format="value(projectNumber)"
```

You can also grant to every KSA in a namespace (a `principalSet://` with
`/subject/ns/my-ns/*` in place of a specific SA) — useful for a namespace
dedicated to one team/workload family, risky for a shared namespace since it
grants the role to *every* KSA there, present and future.

This method eliminates the GSA-creation step, the annotation step, and the
`workloadIdentityUser` impersonation-binding step — Google's own materials
describe it as cutting setup from six steps to three. The tradeoff: **not
every Google Cloud API accepts a `principal://` identifier as a policy member
yet.** Check the target API's IAM documentation before committing to this
path for a new integration; if it's unsupported, use Method B.

### Method B — Google service account impersonation (universal compatibility)

```bash
# 1. Create the GSA
gcloud iam service-accounts create my-gsa \
  --project=PROJECT_ID \
  --display-name="my-workload"

# 2. Grant the GSA whatever GCP permissions the workload actually needs
gcloud projects add-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:my-gsa@PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/storage.objectViewer"

# 3. Allow the KSA to impersonate the GSA
gcloud iam service-accounts add-iam-policy-binding \
  my-gsa@PROJECT_ID.iam.gserviceaccount.com \
  --role="roles/iam.workloadIdentityUser" \
  --member="serviceAccount:PROJECT_ID.svc.id.goog[my-ns/my-ksa]"

# 4. Link the KSA to the GSA
kubectl annotate serviceaccount my-ksa \
  --namespace my-ns \
  iam.gke.io/gcp-service-account=my-gsa@PROJECT_ID.iam.gserviceaccount.com
```

Point the pod at the KSA explicitly — it is not automatically the `default`
KSA of the namespace:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: my-app
  namespace: my-ns
spec:
  serviceAccountName: my-ksa   # required — omitting this uses "default", unbound
  containers:
  - name: app
    image: us-central1-docker.pkg.dev/PROJECT_ID/my-repo/my-app:v1
```

Client libraries (Google Cloud SDKs for Go/Python/Java/Node/etc.) using
Application Default Credentials pick this up with zero code changes — no
`GOOGLE_APPLICATION_CREDENTIALS` env var, no key file path, nothing to
configure inside the container.

## Verifying it actually works

```bash
kubectl run -it --rm debug \
  --image=google/cloud-sdk:slim \
  --serviceaccount=my-ksa \
  --namespace=my-ns \
  -- gcloud auth list
```

The output should show the GSA (Method B) or a federated identity (Method A)
as the active/only account — **not** the node's Compute Engine default
service account. If you see the node's service account or
`compute@developer.gserviceaccount.com`-style identity, the KSA isn't bound,
the annotation is missing/misspelled, or the node pool doesn't have
`--workload-metadata=GKE_METADATA`.

## Getting off node service-account keys and over-broad node SAs

1. Enable Workload Identity Federation for GKE cluster-wide (above).
2. Bind every workload that calls a GCP API to its own least-privilege KSA
   using Method A or B — don't share one KSA across unrelated workloads
   "for convenience."
3. Shrink the **node** service account to the bare minimum any node needs
   regardless of workload — typically just
   `roles/logging.logWriter` + `roles/monitoring.metricWriter` +
   `roles/monitoring.viewer` (or `roles/artifactregistry.reader` if nodes
   pull images directly rather than through a separate pull path). Do not
   leave nodes on the Compute Engine default service account in a
   multi-tenant or production cluster — Google's own docs call this out
   explicitly as violating least privilege.
4. Find and delete any service-account JSON keys that predate this
   migration:
   ```bash
   gcloud iam service-accounts keys list \
     --iam-account=my-gsa@PROJECT_ID.iam.gserviceaccount.com
   gcloud iam service-accounts keys delete KEY_ID \
     --iam-account=my-gsa@PROJECT_ID.iam.gserviceaccount.com
   ```
   Delete only after confirming nothing still reads that key from a
   Secret/volume — check running pods and CI pipelines, not just Kubernetes
   manifests in source control, since a stale Secret can outlive the
   manifest that created it.

## Gotchas

- **The `default` KSA in a namespace is not bound to anything by default,
  and shouldn't be.** Explicitly create and bind a dedicated KSA per
  workload identity boundary; binding `default` couples every unlabeled pod
  in the namespace to that identity.
- **IAM binding propagation takes a few minutes**, occasionally longer.
  A pod that fails auth immediately after you run the binding command isn't
  necessarily misconfigured — retry before debugging further.
- **Cross-project binding is supported** (KSA in project A, GSA in project
  B) — the `serviceAccount:PROJECT_ID.svc.id.goog[ns/ksa]` member string
  uses *project A's* pool regardless of which project the GSA lives in; the
  `add-iam-policy-binding` in step 3 of Method B runs against the GSA's own
  project.
- **This is IAM identity, not network identity.** Workload Identity
  Federation answers "can this pod call this Google Cloud API"; it says
  nothing about whether Pod A should be able to call Pod B inside the
  cluster. That's `references/service-mesh-istio-asm.md` (mTLS) and
  `references/gke-security-and-khi.md` (NetworkPolicy) territory.
- **Metadata concealment is superseded, not layered on top.** Older guidance
  described a separate "metadata concealment" proxy to hide node metadata
  from pods before Workload Identity existed properly; Workload Identity
  Federation for GKE replaces that need entirely. You shouldn't be running
  both a legacy concealment configuration and WIF at once — if you inherited
  a cluster with old concealment flags, plan their removal as part of
  adopting WIF, not alongside it indefinitely.

## Reference

- [About Workload Identity Federation for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity)
- [Authenticate to Google Cloud APIs from GKE workloads](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/workload-identity)
