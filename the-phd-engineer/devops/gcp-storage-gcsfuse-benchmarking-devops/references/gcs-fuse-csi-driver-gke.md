# gcs-fuse-csi-driver — GKE integration deep dive

Deep dive for `github.com/GoogleCloudPlatform/gcs-fuse-csi-driver` (Apache 2.0),
CSI driver name `gcsfuse.csi.storage.gke.io`. Verified against
`docs.cloud.google.com/kubernetes-engine/docs/*` and the driver's GitHub docs on
2026-07-18. The driver ships many concurrently-supported release branches keyed to
GKE version skew (recent tags observed in the same week: v1.23.30, v1.22.25, v1.8.11,
v1.5.8) — don't pin to a GitHub tag as "the" version; check what's actually running
on your cluster with the `gcloud` command below.

## Table of contents
1. [Enabling the driver](#enabling-the-driver)
2. [Architecture — the sidecar model](#architecture--the-sidecar-model)
3. [Ephemeral inline volumes](#ephemeral-inline-volumes)
4. [Static PersistentVolumes](#static-persistentvolumes)
5. [No dynamic provisioning — and the profiles feature](#no-dynamic-provisioning--and-the-profiles-feature)
6. [Volume attributes reference](#volume-attributes-reference)
7. [Sidecar resource tuning](#sidecar-resource-tuning)
8. [Workload Identity and IAM](#workload-identity-and-iam)
9. [Hierarchical Namespace buckets on GKE](#hierarchical-namespace-buckets-on-gke)
10. [Troubleshooting](#troubleshooting)

## Enabling the driver

**Autopilot clusters have the driver enabled by default.** Standard clusters need
GKE **≥1.24** and an explicit addon:

```bash
# New Standard cluster
gcloud container clusters create CLUSTER_NAME \
  --addons GcsFuseCsiDriver \
  --cluster-version=VERSION \
  --location=LOCATION \
  --workload-pool=PROJECT_ID.svc.id.goog

# Existing Standard cluster
gcloud container clusters update CLUSTER_NAME \
  --update-addons GcsFuseCsiDriver=ENABLED \
  --location=LOCATION

# Verify what's actually enabled/running
gcloud container clusters describe CLUSTER_NAME \
  --location=LOCATION --project=PROJECT_ID \
  --format="value(addonsConfig.gcsFuseCsiDriverConfig.enabled)"

# Confirm the node-level driver Pods are up (DaemonSet name: gcsfusecsi-node, in kube-system)
kubectl get daemonset gcsfusecsi-node -n kube-system
kubectl get pods -n kube-system | grep gcsfusecsi-node
```

Give the driver Pods a few minutes after any cluster mutation before mounting — a
"driver name gcsfuse.csi.storage.gke.io not found in the list of registered CSI
drivers" error right after enabling the addon is usually just the node plugin not
finished rolling out yet, not a real misconfiguration.

## Architecture — the sidecar model

Any Pod that wants a Cloud Storage volume must carry:

```yaml
metadata:
  annotations:
    gke-gcsfuse/volumes: "true"
```

That annotation triggers injection of a **`gke-gcsfuse-sidecar`** container into the
Pod using Kubernetes' native sidecar containers mechanism (`restartPolicy: Always`
init container, per KEP-753) — it starts before your app container and keeps
running alongside it for the Pod's whole lifetime, rather than exiting like a
normal init container. This matters operationally: set
`terminationGracePeriodSeconds` generously enough that in-flight GCSFuse writes can
flush and the sidecar can unmount cleanly before Kubernetes SIGKILLs it. A second,
optional sidecar — **`gke-gcsfuse-metadata-prefetch`** — runs only if you've turned
on `gcsfuseMetadataPrefetchOnMount`.

Access modes on the volume are `ReadWriteMany`, `ReadOnlyMany`, and `ReadWriteOnce`
— all of these are **synthetic**, enforced by Kubernetes' scheduling contract only.
GCS itself has no concept of an exclusive writer lock, so `ReadWriteOnce` does not
give you the write-exclusivity guarantee it would on block storage; the underlying
consistency caveats in `references/gcsfuse-mount-and-caching.md` still apply
regardless of which access mode you declare.

## Ephemeral inline volumes

Declared directly on the Pod spec, no separate Kubernetes object — the simplest
option, good for one-off training/batch jobs:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: gcs-fuse-csi-example-ephemeral
  annotations:
    gke-gcsfuse/volumes: "true"
    gke-gcsfuse/ephemeral-storage-limit: "50Gi"
spec:
  serviceAccountName: gcs-fuse-ksa
  terminationGracePeriodSeconds: 60
  containers:
  - name: app
    image: my-training-image
    volumeMounts:
    - name: gcs-fuse-csi-ephemeral
      mountPath: /data
      readOnly: false
    resources:
      requests: {cpu: 100m, memory: 128Mi}
      limits: {cpu: 500m, memory: 512Mi}
  volumes:
  - name: gcs-fuse-csi-ephemeral
    csi:
      driver: gcsfuse.csi.storage.gke.io
      readOnly: false
      volumeAttributes:
        bucketName: my-training-bucket
        mountOptions: "implicit-dirs,file-cache:max-size-mb:-1,file-cache:enable-parallel-downloads:true"
```

Note the **mount-options syntax for ephemeral volumes**: one comma-separated
string, no spaces, key:value pairs joined with a colon
(`file-cache:max-size-mb:-1`) — this is different from the static-PV syntax below.

## Static PersistentVolumes

Better fit when a platform team pre-provisions bucket access, or several Pods need
to share one claim through the normal PVC lifecycle:

```yaml
apiVersion: v1
kind: PersistentVolume
metadata:
  name: gcs-fuse-csi-pv
spec:
  accessModes: [ReadWriteMany]
  capacity: {storage: 5Gi}          # arbitrary — GCS buckets have no fixed capacity, K8s requires a number
  storageClassName: example-storage-class
  mountOptions:                     # YAML LIST here, not a comma-string
    - implicit-dirs
    - file-cache:max-size-mb:-1
    - file-cache:enable-parallel-downloads:true
  csi:
    driver: gcsfuse.csi.storage.gke.io
    volumeHandle: my-training-bucket   # bucket name; or BUCKET:SUFFIX for multiple PVs on one bucket (GKE >=1.33.0); or "_" to allow the KSA's full bucket access
  claimRef:
    name: gcs-fuse-csi-static-pvc
    namespace: NAMESPACE
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: gcs-fuse-csi-static-pvc
  namespace: NAMESPACE
spec:
  accessModes: [ReadWriteMany]
  resources: {requests: {storage: 5Gi}}
  storageClassName: example-storage-class   # must match the PV; does not need to reference a real StorageClass object
---
apiVersion: v1
kind: Pod
metadata:
  name: gcs-fuse-csi-example-static-pvc
  namespace: NAMESPACE
  annotations: {gke-gcsfuse/volumes: "true"}
spec:
  serviceAccountName: KSA_NAME
  containers:
  - name: app
    image: my-training-image
    volumeMounts:
    - {name: gcs-fuse-csi-static, mountPath: /data, readOnly: true}
  volumes:
  - name: gcs-fuse-csi-static
    persistentVolumeClaim: {claimName: gcs-fuse-csi-static-pvc, readOnly: true}
```

`storageClassName` here is purely a **binding label** between the PV and PVC — it
does not have to reference a real `StorageClass` object, *unless* you're using it to
bind a performance profile (next section).

## No dynamic provisioning — and the profiles feature

The driver **does not support classic StorageClass-based dynamic provisioning** —
there is no "create me a new bucket on claim" flow the way there is for a disk. Your
two supported shapes are the ephemeral inline volume and the static PV above. If you
need genuine dynamic provisioning against GCS specifically, that's a third-party
CSI driver (`gcs.csi.ofek.dev`, not a Google-maintained project) — out of scope here
and not something to reach for without evaluating it independently.

What GKE *does* offer, and it's new: **Cloud Storage FUSE profiles** — three
pre-tuned `StorageClass` objects (`gcsfusecsi-training`, `gcsfusecsi-checkpointing`,
`gcsfusecsi-serving`) that the driver reads to auto-calculate cache sizing and mount
options from the node's actual resources, instead of you hand-picking
`fileCacheCapacity`/`metadataStatCacheCapacity`/etc. Bind one on a static PV:

```yaml
spec:
  storageClassName: gcsfusecsi-training
  csi:
    driver: gcsfuse.csi.storage.gke.io
    volumeHandle: my-training-bucket
```

Requires GKE **≥1.35.1-gke.1616000**. This is the lowest-effort path to a
reasonably-tuned mount if your workload cleanly matches one of the three named
shapes; fall back to hand-tuned `mountOptions`/volume attributes for anything more
specific.

## Volume attributes reference

Set these via `volumeAttributes` (ephemeral) or `csi.volumeAttributes` (static PV).
All values are strings, including booleans and numbers — that's a CSI convention,
not a typo.

| Attribute | Default | Purpose |
|---|---|---|
| `fileCacheCapacity` | `"0"` (disabled) | Max size the file cache may use. `"-1"` = use the full capacity of the backing volume (the `emptyDir` under the sidecar). |
| `fileCacheForRangeRead` | `"false"` | Whether a non-zero-offset (random) read triggers an async full-object download into cache. |
| `metadataStatCacheCapacity` | `"32Mi"` | Max size of the in-memory stat cache. |
| `metadataTypeCacheCapacity` | `"4Mi"` | Max size **per directory** of the type cache. |
| `metadataCacheTTLSeconds` | `"60"` | TTL for cached metadata entries; `"-1"` = unlimited. |
| `gcsfuseLoggingSeverity` | `"info"` | One of `trace`, `debug`, `info`, `warning`, `error`. |
| `gcsfuseMetadataPrefetchOnMount` | `"false"` | Enables the extra metadata-prefetch sidecar at mount time. Requires GKE ≥1.32.1-gke.1357001; incompatible with the `_` (mount-all-accessible-buckets) `volumeHandle`. |
| `skipCSIBucketAccessCheck` | `"false"` | Skips a redundant IAM access-check call, cutting STS token-exchange quota use roughly in half. **Must** be `"true"` for hostNetwork Pods. |
| `disableMetrics` | version-dependent | `"false"` on GKE before 1.33.0-gke.2248000, `"true"` after — check which side of that line your cluster is on before assuming metrics are (or aren't) flowing. |
| `hostNetworkPodKSA` | `"false"` | Lets a hostNetwork Pod use its own KSA identity for auth (GKE ≥1.33.3). |
| `identityProvider` | none | Workload Identity issuer URL, needed alongside `hostNetworkPodKSA` (GKE ≥1.33.3). |
| `enableCloudProfilerForSidecar` | `"false"` | Continuous CPU/memory profiling of the sidecar via Cloud Profiler (GKE ≥1.36.0-gke.2403000). |

`mountOptions` (raw `gcsfuse` flags, see `references/gcsfuse-mount-and-caching.md`
for the full flag catalog) is set alongside these, not part of this table, and uses
the comma-string-vs-YAML-list distinction called out above.

## Sidecar resource tuning

Defaults with **no** annotations set:

| Container | CPU request | Memory request | Ephemeral-storage request | CPU/mem/storage limit |
|---|---|---|---|---|
| `gke-gcsfuse-sidecar` | 250m | 256Mi | 5Gi | Uncapped on GKE ≥1.29.1-gke.1670000; **equal to the request** (250m/256Mi/5Gi) on older GKE |
| `gke-gcsfuse-metadata-prefetch` | 10m | 10Mi | 10Mi | 50m / 250Mi / uncapped |

Override with Pod annotations (`"0"` removes the constraint entirely):

`gke-gcsfuse/cpu-request`, `gke-gcsfuse/cpu-limit`, `gke-gcsfuse/memory-request`,
`gke-gcsfuse/memory-limit`, `gke-gcsfuse/ephemeral-storage-request`,
`gke-gcsfuse/ephemeral-storage-limit`, and the `metadata-prefetch-*` equivalents
(`gke-gcsfuse/metadata-prefetch-cpu-limit`, etc., GKE ≥1.32.3 for the CPU variant).

Two sizing rules that aren't obvious from the schema:

1. **On pre-1.29.1-gke.1670000 GKE, the default limit equals the default request**
   (250m/256Mi/5Gi) — real training/inference workloads blow past this and the
   sidecar OOM-kills, surfacing to the app container as `transport endpoint is not
   connected`. Set explicit, generous `cpu-limit`/`memory-limit` annotations (or
   `"0"` to uncap) rather than trusting the out-of-the-box default on older clusters.
2. **`ephemeral-storage-limit` must exceed `fileCacheCapacity`, not just match it.**
   The file cache lives on the `emptyDir` backing the sidecar's ephemeral storage;
   if the limit is at or below the cache capacity you configured, you'll hit "no
   space left on device" for the cache mid-job even though the Pod otherwise looks healthy.

## Workload Identity and IAM

The Pod's Kubernetes Service Account needs a Workload Identity Federation for GKE
binding to a Google Service Account carrying bucket access:

```bash
# 1. KSA (namespace + name only — no special annotation needed on modern
#    Workload Identity Federation for GKE setups; older guides show an extra
#    iam.gke.io/gcp-service-account annotation step, now simplified — verify
#    against current setup docs for your GKE version)
kubectl create serviceaccount gcs-fuse-ksa -n NAMESPACE

# 2. Bind the KSA to a GSA
gcloud iam service-accounts add-iam-policy-binding GSA_EMAIL \
  --role roles/iam.workloadIdentityUser \
  --member "serviceAccount:PROJECT_ID.svc.id.goog[NAMESPACE/gcs-fuse-ksa]"

# 3. Grant the GSA bucket access
gcloud storage buckets add-iam-policy-binding gs://my-training-bucket \
  --member="serviceAccount:GSA_EMAIL" \
  --role="roles/storage.objectAdmin"      # or roles/storage.objectViewer for read-only
```

If any Pod using this bucket needs to **write**, enable Uniform Bucket-Level Access
on the bucket — mixed IAM/ACL buckets are a documented source of unexplained
"permission denied" errors under Workload Identity Federation writes:

```bash
gcloud storage buckets update gs://my-training-bucket --uniform-bucket-level-access
```

## Hierarchical Namespace buckets on GKE

HNS buckets give **8x higher initial QPS** (40,000 read / 8,000 write requests per
second vs. 5,000 / 1,000 on a flat-namespace bucket) and a true atomic,
metadata-only `RenameFolder` operation instead of GCSFuse's simulated (non-atomic,
potentially very expensive) directory rename on flat buckets. This is now Google's
default recommendation for checkpoint buckets specifically because checkpoint
frameworks lean on atomic rename-into-place. Real numbers: AssemblyAI reported
**>10x GCS throughput and 15x training-speed improvement** after moving to HNS +
GCSFuse; Google's own benchmarking reports up to **20x faster checkpoint writes** on
HNS vs. flat. See `references/storage-perf-tuning-ai.md` for the checkpoint-strategy
writeup.

## Troubleshooting

Real error strings and fixes, most-common first:

- **`context deadline exceeded` / `failed to reserve container name`.** Kubelet
  enforces a ~2-minute container-creation timeout; a FUSE mount that hangs past
  that window gets cancelled by kubelet while the container runtime is still
  blocked on it, holding the name reservation. Usually self-resolves once the
  underlying hung mount finishes or times out at the FUSE layer — if it doesn't,
  look at network egress and IAM first, not the driver.
- **`transport endpoint is not connected`.** The GCSFuse process inside the sidecar
  died — almost always OOM. There is no self-healing mid-Pod-lifetime; the only fix
  is a Pod restart. Raise sidecar CPU/memory limits (see above) to prevent recurrence.
- **`Permission denied` / "does not have storage.objects.list access to the ...
  bucket".** Check the Security Context `runAsUser`/`fsGroup` against the
  `uid`/`gid` mount options, and re-verify the Workload Identity Federation binding
  and bucket IAM role — this error means the *auth*, not the *mount*, failed.
- **`mkdir /gcsfuse-cache/.volumes: permission denied`.** Set
  `securityContext.fsGroup` on the Pod so the sidecar can write into the cache
  volume, then restart the workload.
- **`no space left on device` for the file cache.** `ephemeral-storage-limit`
  annotation is at or below `fileCacheCapacity` — raise the limit above the capacity.
- **STS `quota_exceeded` / token-exchange throttling.** Set
  `skipCSIBucketAccessCheck: "true"` (cuts STS quota consumption roughly in half) or
  raise your project's STS quota. **Required** `"true"` for hostNetwork Pods.
- **`driver name gcsfuse.csi.storage.gke.io not found in the list of registered CSI
  drivers`.** The addon isn't finished enabling, or isn't enabled at all — verify
  with the `gcloud container clusters describe` command above and check for
  `gcsfusecsi-node-*` Pods on each node.
- **Metadata server timeout**: `Failed to fetch identity pool and identity provider
  details...dial tcp 169.254.169.254:80: i/o timeout` on GKE versions older than
  1.34.8-gke.1218000 / 1.35.3-gke.2347000 / 1.36.0-gke.1266000. Upgrade past the fix,
  or use a private sidecar image as a workaround.
- **In-place sidecar container restart fails to recover cleanly.** Delete and
  recreate the Pod rather than expecting the sidecar to self-heal in place.
