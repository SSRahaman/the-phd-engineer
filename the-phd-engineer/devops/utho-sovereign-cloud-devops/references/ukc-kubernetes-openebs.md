# UKC — provisioning, node pools, and OpenEBS storage classes

Anchored to `github.com/uthoplatforms/utho-go` (`utho/kubernetes.go`),
`github.com/uthoplatforms/utho-cli` (`cmd/kubernetes.go`), and
`github.com/uthoplatforms/examples` (`README.md`,
`pod-with-{default,hostpath,nfs}-sc-pvc.yaml`), source read 2026-07-18. UKC = Utho
Kubernetes Cluster; Utho marketing also calls it Utho Kubernetes Engine (UKE) — same
product, the CLI verb is `uthoctl kubernetes` either way.

## Table of contents
- [There is no Terraform resource for this](#there-is-no-terraform-resource-for-this)
- [Provisioning a cluster](#provisioning-a-cluster)
- [Node pools](#node-pools)
- [Autoscaling a node pool](#autoscaling-a-node-pool)
- [Kubeconfig retrieval](#kubeconfig-retrieval)
- [The three OpenEBS storage classes](#the-three-openebs-storage-classes)
- [RWO vs RWX in practice](#rwo-vs-rwx-in-practice)
- [StatefulSet example](#statefulset-example)
- [hostpath data-loss warning](#hostpath-data-loss-warning)
- [Sources](#sources)

## There is no Terraform resource for this

Per `references/terraform-provider-utho.md`: `terraform-provider-utho` v0.6.4 has no
`utho_kubernetes` resource. Everything in this file is CLI/SDK/API/console
provisioning — Terraform only re-enters the picture for the network/LB/DNS resources
you point *at* the cluster afterward.

## Provisioning a cluster

CLI:

```bash
uthoctl kubernetes create prod-cluster \
  --dcslug inmumbaizone2 --cluster_version <ver> --cluster_label prod \
  --auth <auth> --vpc <vpc-id> --security_groups <sg-id>
uthoctl kubernetes list
uthoctl kubernetes get <cluster-id>
```

**Caveat (repeated from `cli-sdk-pat-auth.md` because it matters here most):** the
CLI's `kubernetes create` path builds `CreateKubernetesParams` with an **empty
node-pool slice** — worker pool topology is not fully expressible through CLI flags
as of the reviewed source. Use the CLI for lifecycle (`list`/`get`/`delete`) and drive
node-pool shape through the SDK, raw API, or the console. **Verify** against your
installed `uthoctl` version before relying on this changing.

SDK — cluster + first node pool in one call:

```go
k8s, err := client.Kubernetes().Create(utho.CreateKubernetesParams{
	Dcslug:         "inmumbaizone2",
	ClusterLabel:   "prod",
	ClusterVersion: "<ver>",
	Vpc:            "<vpc-id>",
	SecurityGroups: "<sg-id>",
	Nodepools: []utho.CreateNodepoolsParams{{
		Label:    "pool-1",
		Size:     "<plan-id>",
		PoolType: "<type>",
		Count:    "3",
	}},
})
```

Raw REST (see `cli-sdk-pat-auth.md` for the Bearer/curl pattern) hits the same
underlying endpoint the SDK wraps — read `utho-go/utho/kubernetes.go` for the exact
path/payload if you need to bypass both clients, or use the API portal
(**utho.com/api-docs**) as the source of truth.

Discover `--cluster_version` and `dcslug` the same way as instance `--image`/`--planid`
— API/panel, not hard-coded (see the fast path in SKILL.md).

## Node pools

The SDK exposes node-pool lifecycle as **separate methods from cluster create**,
confirmed in `utho-go/utho/kubernetes.go`:

```go
client.Kubernetes().CreateNodePool(ctx, utho.CreateKubernetesNodePoolParams{ /* ... */ })
client.Kubernetes().ReadNodePool(ctx, clusterId, nodePoolId)
client.Kubernetes().ListNodePools(ctx, clusterId)
client.Kubernetes().UpdateStaticNodepool(ctx, utho.UpdateKubernetesStaticNodepool{ /* resize a fixed-size pool */ })
client.Kubernetes().DeleteNode(ctx, utho.DeleteNodeParams{ /* remove one node from a pool */ })
```

Use `CreateNodePool` to add a second (e.g. GPU) pool to an existing cluster rather
than trying to express multiple pools through `kubernetes create` — that path is
confirmed richer than the CLI's create flow. Exact required fields on
`CreateKubernetesNodePoolParams` weren't fully enumerated in the reviewed source —
**verify** the struct against your SDK version (`go doc` locally, or the repo) before
scripting against it; `Label`, `Size` (a plan id), `PoolType`, and `Count` are
confirmed from the inline cluster-create example above and should carry over.

## Autoscaling a node pool

`UpdateNodePool` takes `UpdateKubernetesAutoscaleNodepool`, confirmed fields:

```go
_, err = client.Kubernetes().UpdateNodePool(ctx, utho.UpdateKubernetesAutoscaleNodepool{
	// ClusterId / NodePoolId — verify exact field names against your SDK version
	MinNodes: 2,
	MaxNodes: 6,
	Policies: []utho.CreateKubernetesPoliciesParams{{
		Name:     "scale-out-cpu",
		Type:     "cpu",   // verify accepted enum values against API docs
		Compare:  ">",
		Value:    80,
		Adjust:   1,
		Period:   300,
		Cooldown: 300,
	}},
})
```

The `CreateKubernetesPoliciesParams` struct also carries `Product`, `Maxsize`,
`Minsize` fields alongside `MinNodes`/`MaxNodes` on the parent struct — there is
visible overlap between pool-level min/max and policy-level `Minsize`/`Maxsize` that
isn't self-explanatory from field names alone. **Verify the exact semantics (which
field wins, what "Product" scopes) against the REST API docs or by testing against a
non-production pool** before depending on this for real autoscaling — this skill
confirms the fields exist, not their precise interaction.

No confirmed open-source `cluster-autoscaler` cloud-provider implementation was found
for Utho as of this check — the `uthoplatforms/cluster-autoscaler` and
`uthoplatforms/autoscaler` repos exist in the org but were empty/unpopulated at
review time. If you need standard Kubernetes `cluster-autoscaler` integration (as
opposed to Utho's own pool-level autoscale policies above), **verify current
availability** rather than assuming it exists.

## Kubeconfig retrieval

No dedicated `kubeconfig` verb was found in either `utho-cli/cmd/` (13 files:
account, action, auth, autoscaling, domain, firewall, instance, kubernetes,
loadbalancer, objectstorage, root, targetgroup, vpc — no `kubeconfig.go`) or
`utho-go/utho/kubernetes.go`'s method set. Practical options, in order of confidence:

1. **Control panel** — download the kubeconfig from the cluster's detail page in
   console.utho.com. This is the confirmed, documented path for the Helm-based
   operator install (`utho-app-operator-helm`'s README assumes you already have
   cluster access via `kubectl`, sourced this way).
2. `uthoctl kubernetes get <cluster-id>` / the SDK's `Kubernetes().Read(...)` — the
   response may embed a kubeconfig field even without a dedicated verb; **verify** by
   inspecting actual output, since this skill did not confirm the response schema.
3. The raw REST cluster-detail endpoint, same caveat.

Don't assume a `uthoctl kubernetes kubeconfig` command exists — script defensively
(try it, fall back to the console) until you've verified your CLI version.

## The three OpenEBS storage classes

Verified names and behavior, from the examples repo's `README.md` and the three
`pod-with-*-sc-pvc.yaml` files (deployable as-is with `kubectl apply -f <raw-url>`):

| Class | Access | When to use | Confirmed from |
|---|---|---|---|
| *(unnamed / default)* — docs call it `openebs` | ReadWriteOnce | Default when a PVC omits `storageClassName`; single-replica stateful pods | `README.md`: "providing read-write once access... If the application does not specify a storage class... this storage class will be automatically assigned" |
| `openebs-hostpath` | ReadWriteOnce, **node-local** | "worker node count is always one" — single-node clusters or pinned single-replica workloads only | `README.md` + `pod-with-hostpath-sc-pvc.yaml` |
| `openebs-nfs` | Shared / RWX-**capable** | Applications that "need to use shared storage" — multi-pod, multi-node writers | `README.md` + `pod-with-nfs-sc-pvc.yaml` |

Default class, PVC + Deployment (from `pod-with-default-sc-pvc.yaml` — no
`storageClassName` set at all):

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: default-sc-pvc
  namespace: default
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: deployment-with-default-sc-pvc
spec:
  replicas: 1
  selector:
    matchLabels: { app: nginx }
  template:
    metadata:
      labels: { app: nginx }
    spec:
      volumes:
        - name: volume
          persistentVolumeClaim: { claimName: default-sc-pvc }
      containers:
        - name: utho
          image: nginx
          volumeMounts:
            - mountPath: /data
              name: volume
```

hostpath class — the only difference is an explicit `storageClassName`:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: hostpath-sc-pvc
  namespace: default
spec:
  storageClassName: openebs-hostpath
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
```

nfs class:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: nfs-sc-pvc
  namespace: default
spec:
  storageClassName: openebs-nfs
  accessModes:
    - ReadWriteOnce   # see below — the upstream example itself uses RWO
  resources:
    requests:
      storage: 1Gi
```

## RWO vs RWX in practice

**Important nuance the upstream example glosses over:** Utho's own
`pod-with-nfs-sc-pvc.yaml` requests `accessModes: [ReadWriteOnce]` even though
`openebs-nfs` is the shared-storage class. The class being NFS-backed makes
`ReadWriteMany` *available*; it does not force it — a PVC against `openebs-nfs` still
defaults to RWO unless you ask for RWX explicitly:

```yaml
spec:
  storageClassName: openebs-nfs
  accessModes:
    - ReadWriteMany   # required if more than one pod/node will mount this PVC concurrently
  resources:
    requests:
      storage: 1Gi
```

If you mount an RWO PVC (default class or `openebs-hostpath`) from a second pod on a
different node, the second pod will fail to schedule (volume affinity conflict) — the
fix is switching `storageClassName` to `openebs-nfs` **and** the accessMode to
`ReadWriteMany`, not fighting the scheduler with anti-affinity rules.

## StatefulSet example

Not sourced from Utho's docs (their examples only show a single Deployment+PVC per
class) — this is a standard Kubernetes `StatefulSet` + `volumeClaimTemplates` pattern
applied to the confirmed class names, for the common case of one durable volume per
replica:

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: queue
spec:
  serviceName: queue
  replicas: 3
  selector:
    matchLabels: { app: queue }
  template:
    metadata:
      labels: { app: queue }
    spec:
      containers:
        - name: queue
          image: your-registry/queue:latest
          volumeMounts:
            - name: data
              mountPath: /var/lib/queue
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        # omit storageClassName to use the default (openebs) block class — each
        # replica gets its own RWO volume, which is what StatefulSet semantics want
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 10Gi
```

Each StatefulSet replica gets its own PVC (`data-queue-0`, `data-queue-1`, ...) — RWO
is correct here precisely because each pod owns its volume exclusively; reach for
`openebs-nfs` + RWX only when multiple pods must share **one** volume concurrently
(e.g. a shared upload/scratch directory), which is a different shape than the
per-replica StatefulSet pattern.

## hostpath data-loss warning

Utho's own docs are explicit that `openebs-hostpath` is "suitable when the worker
node count is always one" — it is a **local PV**, physically tied to the node it was
provisioned on. In a multi-node cluster:

- If the node is removed, drained-and-replaced, or the pod is rescheduled to a
  different node, the data does not follow it — it is gone.
- Kubernetes' own `hostPath`/`emptyDir`/`local` volume types have the identical
  failure mode; this is not Utho-specific, but it's easy to reach for `hostpath`
  because the name sounds like "the fast local option" without registering the
  durability trade-off.
- Never use `openebs-hostpath` for anything you'd be upset to lose — databases, queue
  state, uploaded files. Use the default block class (RWO, but not node-pinned) or
  `openebs-nfs` (RWX) instead.

## Sources

- SDK: https://github.com/uthoplatforms/utho-go (`utho/kubernetes.go`)
- CLI: https://github.com/uthoplatforms/utho-cli (`cmd/kubernetes.go`, full `cmd/` listing)
- Examples: https://github.com/uthoplatforms/examples (`README.md` — "UKC Storage Classes" + "UKC Service Expose to Loadbalancer" sections, `pod-with-default-sc-pvc.yaml`, `pod-with-hostpath-sc-pvc.yaml`, `pod-with-nfs-sc-pvc.yaml`)
- Operator prerequisite note (cluster must be a real UKC, not generic k8s): https://github.com/uthoplatforms/utho-app-operator-helm
