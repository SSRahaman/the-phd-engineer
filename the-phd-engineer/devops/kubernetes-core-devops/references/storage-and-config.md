# Storage & config

How pods get persistent disk and configuration/secrets, safely.

## Contents
- Volumes vs PV/PVC/StorageClass
- Dynamic provisioning & CSI
- Access modes
- Reclaim policy
- StatefulSet storage (volumeClaimTemplates)
- VolumeSnapshots
- ConfigMap & Secret
- Base64 is not encryption — encryption-at-rest
- External secrets operators
- Immutable ConfigMaps & projected volumes

## Volumes vs PV/PVC/StorageClass

- A `volumes:` entry embedded directly in a Pod spec (`emptyDir`, `hostPath`, `configMap`,
  `secret`, `projected`, generic ephemeral volumes...) is ephemeral — its lifecycle is tied
  to the pod, not independently persistent.
- For disk that must outlive a pod, use the PV/PVC/StorageClass trio:
  - **PersistentVolume (PV)** — a piece of cluster-scoped storage, either hand-provisioned
    ahead of time (static) or created on demand (dynamic, the norm today).
  - **PersistentVolumeClaim (PVC)** — a namespaced *request* for storage ("give me 10Gi
    ReadWriteOnce"). A pod mounts the PVC, never the PV directly — the indirection is what
    lets the same pod spec work whether storage is static or dynamically provisioned.
  - **StorageClass** — a provisioner template (which CSI driver, what params, reclaim
    policy, binding mode) that PVCs reference to trigger dynamic provisioning.

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: data }
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: fast-ssd
  resources: { requests: { storage: 10Gi } }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: web }
spec:
  template:
    spec:
      containers:
        - name: web
          volumeMounts: [{ name: data, mountPath: /var/lib/data }]
      volumes:
        - name: data
          persistentVolumeClaim: { claimName: data }
```

## Dynamic provisioning & CSI

Nearly every cluster provisions storage dynamically: a PVC references a StorageClass, the
StorageClass's **CSI (Container Storage Interface)** driver provisions a backing volume
(EBS, PD, Azure Disk, Ceph RBD, Portworx...) and binds a PV automatically — no admin
pre-creates PVs. In-tree volume plugins are gone; everything goes through CSI now.

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata: { name: fast-ssd }
provisioner: ebs.csi.aws.com          # the CSI driver name
parameters: { type: gp3, iops: "3000" }
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer   # delay binding until a pod is scheduled
allowVolumeExpansion: true
```

- `volumeBindingMode: WaitForFirstConsumer` matters for zonal disks: the default
  `Immediate` binds (and provisions) the moment the PVC is created, which can land the
  volume in a zone with no room for the pod's other constraints, stranding it. Prefer
  `WaitForFirstConsumer` unless you have a specific reason not to.
- `allowVolumeExpansion: true` lets you grow `resources.requests.storage` later
  (`kubectl edit pvc` or `kubectl patch`); most CSI drivers support online expansion, some
  filesystems still need the consuming pod restarted to see the new size.
- List installed drivers with `kubectl get csidrivers`; list what's currently provisioned
  with `kubectl get pv,pvc -A`.

## Access modes

| Mode | Meaning |
|---|---|
| **ReadWriteOnce (RWO)** | Read-write by **one node** at a time — but multiple pods *on that node* can still mount it simultaneously. Most block storage (EBS, PD, Azure Disk). |
| **ReadOnlyMany (ROX)** | Read-only, many nodes. |
| **ReadWriteMany (RWX)** | Read-write, many nodes. Needs a network filesystem (NFS, EFS, Filestore, CephFS) — most block CSI drivers don't implement it. |
| **ReadWriteOncePod (RWOP)** | Read-write by exactly **one pod** cluster-wide (GA since 1.29, CSI-only). Closes the "one node, many pods" loophole in RWO — use it when two pods double-mounting the same volume would corrupt data (single-writer databases, some clustered storage engines). |

## Reclaim policy

What happens to the backing storage when its PVC is deleted:
- **Delete** (default for dynamically provisioned volumes) — the CSI driver deletes the
  backing disk. Fast cleanup, unforgiving of an accidental `kubectl delete pvc`.
- **Retain** — the PV and its backing disk survive PVC deletion; the PV moves to
  `Released` and needs manual intervention before reuse. Use for anything you can't
  regenerate (databases) unless you trust an external backup more than the disk itself.
- **Recycle** — deprecated; don't use it.

Set `reclaimPolicy` on the StorageClass, or patch an individual PV directly.

## StatefulSet storage — volumeClaimTemplates

A StatefulSet's `volumeClaimTemplates` provisions **one PVC per replica**, named
`<template>-<statefulset>-<ordinal>`, that survives pod rescheduling — a replacement
`web-1` remounts the same `data-web-1` disk, not a fresh one.

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata: { name: web }
spec:
  serviceName: web            # headless Service, required
  replicas: 3
  persistentVolumeClaimRetentionPolicy:
    whenDeleted: Retain       # default — survives StatefulSet deletion
    whenScaled: Delete        # opt in: scale-down removes the now-orphaned PVC too
  volumeClaimTemplates:
    - metadata: { name: data }
      spec:
        accessModes: [ReadWriteOnce]
        storageClassName: fast-ssd
        resources: { requests: { storage: 20Gi } }
```

- **Deleting a StatefulSet does not delete its PVCs** by default (intentional — protects
  data), and scaling down also leaves the departed replicas' PVCs behind unless you opt in.
  `persistentVolumeClaimRetentionPolicy` (GA since 1.32; both `whenDeleted`/`whenScaled`
  default to `Retain` for backward compatibility) lets you opt into automatic cleanup —
  set `Delete` deliberately, not by default, since it's a one-way door for that replica's
  data.

## VolumeSnapshots

`VolumeSnapshot`/`VolumeSnapshotClass` (`snapshot.storage.k8s.io/v1`, GA since 1.20) are
the CSI-native way to snapshot a PVC — a point-in-time backup, or a fast path to clone a
volume for a restore or staging copy.

```yaml
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata: { name: data-snap }
spec:
  volumeSnapshotClassName: csi-snapclass
  source: { persistentVolumeClaimName: data-web-0 }
```

Restore by creating a new PVC with a `dataSource`:
```yaml
spec:
  dataSource: { name: data-snap, kind: VolumeSnapshot, apiGroup: snapshot.storage.k8s.io }
```

Not a substitute for off-cluster backups — where the CSI driver stores the actual snapshot
data (often the same cloud account/region as the source) determines whether it survives a
cluster-level disaster.

## ConfigMap & Secret

Both hold key-value config; the mechanical differences are that `Secret` values are
base64-encoded and the kubelet mounts Secret volumes as `tmpfs` (memory-backed, never
written to the node's disk).

```yaml
apiVersion: v1
kind: ConfigMap
metadata: { name: app-config }
data:
  LOG_LEVEL: info
  config.yaml: |
    feature_x: true
---
apiVersion: v1
kind: Secret
metadata: { name: app-secret }
type: Opaque
stringData:              # plaintext here; the API server base64-encodes it into .data for you
  DB_PASSWORD: "hunter2"
```

Consume as env vars (`envFrom.configMapRef` / `secretRef`) or mounted files
(`volumes.configMap` / `volumes.secret`) — see projected volumes below for combining
several sources into one mount.

## Base64 is not encryption — encryption-at-rest

**`Secret` data is base64, not encrypted.** Anyone with `get`/`list` RBAC on `secrets`, or
read access to raw etcd data/snapshots, can trivially decode it. Treat that RBAC grant as
high-privilege (see `references/rbac-and-pod-security.md`).

To actually protect Secrets at rest, layer on:

1. **Encryption at rest** — configure the API server's `EncryptionConfiguration` with a
   **KMS v2** provider (GA since 1.29; KMS v1 is deprecated since 1.28 and disabled by
   default since 1.29 — don't stand up new clusters on it). KMS v2 does envelope
   encryption: each Secret gets a per-object data-encryption key (DEK), and the DEK is
   wrapped by a key-encryption key (KEK) held in your cloud KMS (AWS KMS, GCP Cloud KMS,
   Azure Key Vault, Vault) — etcd only ever stores the wrapped DEK plus ciphertext, so a
   raw etcd snapshot is useless without access to the KMS.
   ```yaml
   # referenced by kube-apiserver via --encryption-provider-config=<path>
   apiVersion: apiserver.config.k8s.io/v1
   kind: EncryptionConfiguration
   resources:
     - resources: [secrets]
       providers:
         - kms: { name: my-kms, endpoint: unix:///var/run/kmsplugin/socket.sock, timeout: 3s }
         - identity: {}          # fallback for reading not-yet-rotated old data
   ```
   Managed clusters (EKS, GKE, AKS) typically expose this as a one-line "enable secrets
   encryption" setting wired to their native KMS — prefer that over hand-rolling it.
2. **RBAC** — least-privilege `get`/`list`/`watch` on `secrets`; no wildcard-resource roles.
3. **External secrets** — see below, so etcd isn't the source of truth for the value at all.

## External secrets operators

Plaintext secret material in Git (even as `stringData`) is a common audit finding. Two
common patterns:

- **External Secrets Operator (ESO)** — a CNCF Sandbox controller that syncs values *from*
  an external store (AWS Secrets Manager, GCP Secret Manager, Vault, Azure Key Vault, 40+
  providers) *into* a native `Secret` at runtime, and re-syncs on rotation. You commit an
  `ExternalSecret` reference (safe — no secret material), never the value. The project had
  a maintainer/release slowdown in 2025 but resumed a regular cadence by mid-2026 — check
  current release activity before betting a critical path on it.
  ```yaml
  apiVersion: external-secrets.io/v1
  kind: ExternalSecret
  metadata: { name: app-secret }
  spec:
    secretStoreRef: { name: aws-sm, kind: ClusterSecretStore }
    target: { name: app-secret }
    data:
      - secretKey: DB_PASSWORD
        remoteRef: { key: prod/db, property: password }
  ```
  Best fit when a cloud secrets manager is already your source of truth.
- **Sealed Secrets** — client-side asymmetric encryption: `kubeseal` encrypts a Secret into
  a `SealedSecret` CRD using a public key; only the in-cluster controller (holding the
  private key) can decrypt it. Safe to commit to a public repo, no external store needed.
  Trade-off: cluster lock-in (only that cluster's controller can decrypt it) and rotation
  is manual.
- Both beat plaintext-in-Git. Pick ESO if a cloud secrets manager is already the source of
  truth; pick Sealed Secrets for a Git-only workflow with zero external dependencies.

## Immutable ConfigMaps & projected volumes

- **`immutable: true`** on a ConfigMap/Secret makes the API server reject further edits —
  the kubelet then stops watching it for changes (real win at scale: fewer watches on the
  API server and every node). Roll out changes by creating a new object (often with a
  content-hash suffix — see Kustomize's `configMapGenerator` in
  `references/helm-kustomize-operators.md`) and updating the pod template to reference it,
  which triggers a normal rollout. Good default for config meant to change via redeploy,
  not live edit.
- **`projected` volumes** combine multiple sources (ConfigMap, Secret, `downwardAPI`,
  `serviceAccountToken`) into a single mount — the modern way to avoid several separate
  volume mounts:
  ```yaml
  volumes:
    - name: all-config
      projected:
        sources:
          - configMap: { name: app-config }
          - secret: { name: app-secret }
          - downwardAPI: { items: [{ path: "pod-name", fieldRef: { fieldPath: metadata.name } }] }
          - serviceAccountToken: { path: token, expirationSeconds: 3600, audience: vault }
  ```
  This is also the mechanism behind modern bound ServiceAccount tokens — one primitive,
  many uses (see `references/rbac-and-pod-security.md`).

## Pitfalls
- Editing a live ConfigMap mounted as a volume propagates to running pods (eventually, via
  kubelet sync) **without a rollout** — surprising for apps that only read config at
  startup. Env-var-sourced config never updates live at all (env vars are fixed at
  container start) — the two behave differently and that mismatch trips people up.
- `ReadWriteOnce` does not mean "one pod" — it means one *node*. Don't rely on it for
  single-writer correctness; use `ReadWriteOncePod` where two pods double-mounting would
  corrupt data.
- Forgetting `reclaimPolicy: Retain` (or an independent backup strategy) on stateful
  workloads — the default `Delete` makes a bad `kubectl delete pvc` unrecoverable.
- StatefulSet PVCs outlive the StatefulSet and survive scale-down by default — budget for
  orphaned disk cost, or opt into `persistentVolumeClaimRetentionPolicy: Delete`
  deliberately.
- `stringData` still lands as base64 in etcd — that is not "encrypted." Enable KMS v2
  encryption-at-rest for actual protection, and don't treat base64 as a security boundary.
