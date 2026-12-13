# Autoscaling: HPA, VPA, cluster autoscaler, and Node Auto-Provisioning

Four layers answer four different questions. Confusing them — especially
running HPA and VPA against the same metric on the same workload — produces
autoscaling that fights itself.

| Layer | Question it answers | Scope |
|---|---|---|
| HPA (Horizontal Pod Autoscaler) | How many replicas of this workload? | Pod count |
| VPA (Vertical Pod Autoscaler) | How big should each replica's requests be? | Pod resource shape |
| Cluster Autoscaler | How many nodes in this pool? | Nodes within an existing pool |
| Node Auto-Provisioning (NAP) | Should a *new kind* of node pool even exist? | Node pool creation/deletion |

Autopilot collapses Cluster Autoscaler and NAP into something you never
configure directly — GKE fits capacity to whatever's scheduled. HPA and VPA
still apply and are still yours to configure on Autopilot.

## Horizontal Pod Autoscaler (HPA)

Standard `autoscaling/v2` HPA on CPU:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: frontend-hpa
  namespace: online-boutique
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: frontend
  minReplicas: 3
  maxReplicas: 30
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 60
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 300   # avoid flapping on brief dips
```

### Custom and external metrics

Two supported paths as of mid-2026:

**1. Google Cloud Managed Service for Prometheus (GMP) as the metrics
source**, via the `external.metrics.k8s.io` API — the established,
production-proven path. GKE runs GMP for you (no self-hosted Prometheus
server to operate); your app exposes Prometheus-format metrics, GMP scrapes
and stores them, and HPA queries them as `external` metrics.

**2. A native `autoscaling.gke.io/v1beta1` `AutoscalingMetric` CRD** —
**beta, recently introduced; confirm current GA status against the docs
before depending on it for a critical workload.** It removes the external
adapter entirely: define which Pod-exposed metric HPA should read, and
reference it directly from the HPA spec without any Stackdriver/Prometheus
adapter, IAM bindings, or Workload Identity plumbing in between.

```yaml
apiVersion: autoscaling.gke.io/v1beta1
kind: AutoscalingMetric
metadata:
  name: checkout-queue-depth
  namespace: online-boutique
spec:
  metrics:
  - pod:
      selector:
        matchLabels:
          app: checkoutservice
      containers:
      - endpoint:
          port: metrics
          path: /metrics
        metrics:
        - gauge:
            name: queue_depth
            prometheusMetricName: checkout_queue_depth
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: checkout-hpa
  namespace: online-boutique
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: checkoutservice
  minReplicas: 2
  maxReplicas: 20
  metrics:
  - type: Pods
    pods:
      metric:
        name: autoscaling.gke.io|checkout-queue-depth|queue_depth
      target:
        type: AverageValue
        averageValue: "50"
```

Prefer GMP for anything you already run through Cloud Monitoring dashboards
and alerting — one metrics pipeline, not two. Reach for the native
`AutoscalingMetric` CRD for a self-contained workload where standing up GMP
scraping is overhead you don't otherwise need, keeping in mind its beta
status.

## Vertical Pod Autoscaler (VPA)

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: recommendationservice-vpa
  namespace: online-boutique
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: recommendationservice
  updatePolicy:
    updateMode: "Auto"   # Off | Initial | Recreate | Auto
  resourcePolicy:
    containerPolicies:
    - containerName: '*'
      minAllowed:
        cpu: 100m
        memory: 128Mi
      maxAllowed:
        cpu: 2
        memory: 2Gi
```

- `Off`: only emits recommendations (`kubectl describe vpa`), changes
  nothing — the safe way to see what VPA *would* do before trusting it.
- `Initial`: sets requests only at pod creation, never touches a running pod.
- `Recreate`: evicts and recreates a pod with new requests when its actual
  usage drifts meaningfully from its current requests — causes a brief
  restart.
- `Auto`: currently behaves like `Recreate` on GKE.
- An `InPlaceOrRecreate` mode (resizing a running pod's requests without a
  restart, built on Kubernetes' in-place pod resize feature) exists in the
  broader VPA project roadmap — **verify current availability/maturity on
  GKE specifically before relying on it**; in-place resize support is newer
  and rolling out gradually across the ecosystem.

**Do not run HPA and VPA on the same metric for the same workload.** VPA
resizing a pod's CPU request changes the value HPA's CPU-utilization target
is measured against, and HPA changing replica count changes per-pod load
VPA is trying to right-size for — the two chase each other. The supported
combination is VPA managing CPU/memory while HPA scales on an unrelated
custom/external metric (queue depth, request rate, GMP-sourced business
metric).

## Cluster Autoscaler (Standard only)

Per-node-pool, reacts to **unschedulable pods** (scale up) and sustained
underutilization (scale down) within that pool's configured node count
range:

```bash
gcloud container node-pools update my-pool \
  --cluster=prod-standard \
  --region=us-central1 \
  --enable-autoscaling \
  --min-nodes=1 \
  --max-nodes=10 \
  --location-policy=BALANCED
```

```bash
gcloud container clusters update prod-standard \
  --region=us-central1 \
  --autoscaling-profile=optimize-utilization   # default is "balanced"
```

`balanced` favors keeping some slack for scheduling latency;
`optimize-utilization` scales down more aggressively for cost, at the cost
of more frequent pod rescheduling — pick it for batch/non-latency-sensitive
pools, not for a pool backing user-facing p99 latency SLOs.

Cluster Autoscaler respects `PodDisruptionBudget`s when scaling down and
won't remove a node hosting a pod it can't safely evict — a workload with an
overly strict PDB (e.g. `minAvailable` equal to `replicas`) can pin nodes
indefinitely and block scale-down. It also won't evict pods that block
eviction via `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"` — use
that annotation deliberately (e.g. for local-storage-backed pods), not by
copy-paste default.

## Node Auto-Provisioning (NAP, Standard only)

NAP goes one level beyond Cluster Autoscaler: instead of just adding nodes to
an *existing* pool, it creates and later deletes **entire node pools**,
choosing a machine shape to fit whatever's currently unschedulable.

```bash
gcloud container clusters update prod-standard \
  --region=us-central1 \
  --enable-autoprovisioning \
  --autoprovisioning-locations=us-central1-a,us-central1-b,us-central1-c \
  --min-cpu=4 --max-cpu=200 \
  --min-memory=16 --max-memory=2000
```

Or with a full resource-limits config file for finer control (including
accelerators):

```yaml
# nap-config.yaml
resourceLimits:
  - resourceType: cpu
    minimum: 4
    maximum: 200
  - resourceType: memory
    minimum: 16
    maximum: 2000
  - resourceType: nvidia-tesla-t4
    minimum: 0
    maximum: 8
```

```bash
gcloud container clusters update prod-standard \
  --region=us-central1 \
  --enable-autoprovisioning \
  --autoprovisioning-config-file=nap-config.yaml
```

**NAP triggers on unschedulable pod resource *requests*, not on CPU/memory
utilization metrics.** A pod stuck in `Pending` because nothing in any
existing pool matches its requested shape (too much memory, a GPU type no
current pool has, an anti-affinity rule no current node satisfies) is what
creates a new pool. A pod that schedules fine but is CPU-throttled under load
will never trigger NAP — that's Cluster Autoscaler (more nodes in the
existing pool) or HPA (more replicas) territory instead.

Related: **custom compute classes** (`ComputeClass`) let you define a
priority-ordered fallback list of machine shapes/Spot-vs-on-demand for NAP
and Autopilot to try in order — useful for "prefer Spot T4s, fall back to
on-demand T4s, fall back to L4" style policies. This is a newer GKE surface;
confirm the current CRD schema against the docs before authoring one, this
skill hasn't independently deep-verified its exact fields.

## Autopilot's autoscaling model

There's nothing to configure at the node/pool layer — no Cluster Autoscaler
flags, no NAP flags, no node pools to create. GKE bin-packs and provisions
nodes to fit whatever's scheduled, automatically, always. What you still
control:

- HPA and VPA, exactly as above — both fully supported.
- Pod resource **requests** — these are what you're billed on and what
  drives Autopilot's provisioning decisions, so right-sizing them matters
  more on Autopilot than anywhere else (over-requesting isn't "safe slack,"
  it's a direct cost line item).
- Autopilot enforces per-pod minimum resource floors (there's a minimum
  billable vCPU/memory per pod, varying by compute class/workload type) —
  verify the current exact minimums against
  `docs.cloud.google.com/kubernetes-engine/docs/concepts/autopilot-resource-requests`
  for the workload type you're sizing, rather than assuming a number from
  memory; these have changed as Autopilot added more compute classes (Spot,
  GPU, `Performance`, etc.).

## Reference

- [About autoscaling workloads based on metrics](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/custom-and-external-metrics)
- [Horizontal pod autoscaling with Managed Service for Prometheus](https://docs.cloud.google.com/stackdriver/docs/managed-prometheus/hpa)
- [About node auto-provisioning](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/node-auto-provisioning)
- [Configure node pool auto-creation](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/node-auto-provisioning)
