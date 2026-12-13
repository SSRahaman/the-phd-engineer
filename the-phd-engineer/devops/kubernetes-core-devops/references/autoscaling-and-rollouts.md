# Autoscaling & rollouts

Scaling pods to load, and shipping new versions without an outage.

## Contents
- HPA (autoscaling/v2, multi-metric)
- VPA
- Cluster Autoscaler
- KEDA (event-driven, scale-to-zero)
- Rolling vs Recreate; maxSurge/maxUnavailable
- Blue-green & canary (Argo Rollouts / Flagger)
- Probes: liveness, readiness, startup
- Graceful termination

## HPA — autoscaling/v2, multi-metric

The **HorizontalPodAutoscaler** changes `replicas` on a Deployment/StatefulSet based on
observed metrics. The `autoscaling/v2` API (GA since 1.23 — `v2beta2` is gone, plain `v1`
is CPU-only and legacy) supports multiple metrics and metric types in one object.

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: web }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: web }
  minReplicas: 3
  maxReplicas: 20
  metrics:
    - type: Resource
      resource: { name: cpu, target: { type: Utilization, averageUtilization: 70 } }
    - type: Resource
      resource: { name: memory, target: { type: Utilization, averageUtilization: 80 } }
    - type: Pods                      # custom metric via a custom.metrics.k8s.io adapter
      pods:
        metric: { name: http_requests_per_second }
        target: { type: AverageValue, averageValue: "500" }
  behavior:
    scaleDown: { stabilizationWindowSeconds: 300 }   # slow to scale down, fast to scale up
```

- **Resource** metrics (cpu/memory) need `requests` set on the container — HPA computes
  utilization as a percentage of the request, not the limit.
- **Pods**/**Object**/**External** metric types need a metrics adapter (Prometheus Adapter,
  KEDA — below, or a cloud-specific adapter) implementing `custom.metrics.k8s.io` or
  `external.metrics.k8s.io`; the HPA controller doesn't query Prometheus directly.
- With multiple metrics, HPA computes a desired replica count **per metric** and scales to
  the **max** of them — any single metric can drive scale-up.
- `behavior.scaleDown.stabilizationWindowSeconds` prevents flapping — without it, HPA can
  thrash replica counts as load hovers near the threshold.
- Needs `metrics-server` in-cluster for basic CPU/memory metrics — not bundled by default
  on plain kubeadm/kind; if `kubectl top pods` fails, that's the first thing to check.

## VPA — Vertical Pod Autoscaler

VPA (a separate install — the `vertical-pod-autoscaler` component of
`kubernetes/autoscaler`; unlike HPA it is **not** in-tree) adjusts a container's
`requests`/`limits` instead of replica count, based on historical usage.

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata: { name: web-vpa }
spec:
  targetRef: { apiVersion: apps/v1, kind: Deployment, name: web }
  updatePolicy: { updateMode: "InPlaceOrRecreate" }
```

Update modes:
- **Off** — recommendation only (`kubectl describe vpa` shows suggested values); safe to
  run everywhere purely to gather sizing data.
- **Initial** — sets resources at pod creation, never touches a running pod.
- **Recreate** — evicts and recreates the pod to apply new resources (disruptive, respects
  PDBs).
- **InPlaceOrRecreate** (VPA 1.2+) — tries Kubernetes' in-place resize API first (GA since
  1.35: a `/resize` subresource, no restart needed for most CPU/memory changes) and only
  falls back to eviction when an in-place resize isn't possible. `Auto` mode is deprecated
  since VPA 1.4.0 (kept only as an alias for `Recreate`).

**Don't run HPA and VPA on the same resource dimension for the same workload** — they can
fight (HPA adds pods to handle load; VPA resizes those same pods, changing the
per-pod load HPA is measuring, which changes HPA's decision). If you want both, point VPA
at a dimension HPA doesn't scale on, or run VPA in `Off` mode purely for recommendations
you apply by hand.

## Cluster Autoscaler

Scales **nodes**, not pods — watches for `Pending` pods that don't fit anywhere and adds
nodes (from a cloud-specific node group/ASG/MIG), and removes nodes that are underutilized
and whose pods could be rescheduled elsewhere. Runs as an in-cluster Deployment, one
cloud-provider-specific build per cloud (`--cloud-provider=aws|gce|azure|...`).

Key behaviors:
- Won't remove a node hosting a pod with no PDB slack, a pod using storage it can't safely
  relocate, or a pod annotated `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"`.
- Scale-up latency is bounded by cloud instance boot time (tens of seconds to a couple of
  minutes) — pods sit `Pending` until then; that's expected, not a scheduler bug.
- **Karpenter** is worth knowing as an alternative: it provisions right-sized nodes
  directly instead of scaling predefined node groups. It's production-ready on AWS (EKS
  Auto Mode uses it as the managed default). Azure's provider (AKS Node Auto Provisioning)
  and GCP's provider both reached GA in Q1 2026, but with real gaps — Azure NAP is
  currently Cilium-overlay-networking-plus-Linux-nodes only, and GCP's provider doesn't yet
  support GPU or Windows nodes. For genuinely multi-cloud fleets, or GPU/Windows workloads
  outside AWS, Cluster Autoscaler remains the safer default until non-AWS Karpenter
  coverage matures further — verify current provider status before committing.

## KEDA — event-driven autoscaling, scale-to-zero

**KEDA** extends HPA with dozens of scalers (queue depth, Kafka consumer lag, cron
schedule, Prometheus query, cloud queue length...) and, uniquely, can scale a Deployment
**to zero** replicas when idle — something HPA alone cannot do (HPA's floor is
`minReplicas: 1`).

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: worker }
spec:
  scaleTargetRef: { name: worker }
  minReplicaCount: 0
  maxReplicaCount: 30
  cooldownPeriod: 60
  triggers:
    - type: aws-sqs-queue
      metadata: { queueURL: https://sqs.../worker-queue, queueLength: "5" }
```

Under the hood KEDA installs and manages an HPA plus a metrics adapter for you — it's
additive to HPA, not a replacement. Use HPA alone for CPU/RPS-shaped scaling; reach for
KEDA when the scaling signal is external (queue depth, cron, custom event) or you need
scale-to-zero for cost on bursty batch/worker workloads.

## Rolling vs Recreate; maxSurge/maxUnavailable

Deployment `strategy.type`:
- **RollingUpdate** (default) — replaces pods gradually, controlled by:
  - `maxSurge` — how many *extra* pods above `replicas` are allowed during rollout (a
    percentage or absolute number). Higher means a faster rollout at the cost of more
    resource headroom.
  - `maxUnavailable` — how many pods below `replicas` are tolerated during rollout. `0`
    means zero drop in available replica count, at the cost of a slower rollout (must
    fully surge before terminating an old pod).
- **Recreate** — kills all old pods before creating new ones. Guarantees no two versions
  ever run simultaneously (needed when old/new can't coexist — a shared single-writer
  resource, an incompatible schema) at the cost of downtime during the switch.

```yaml
spec:
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxSurge: 25%, maxUnavailable: 0 }
  minReadySeconds: 10   # a new pod must stay Ready this long before counting as available
```

A rolling update only protects you as much as your **readiness probe is accurate** — the
rollout treats a pod as "up" the instant it turns Ready, so a probe that returns 200 before
the app can truly serve traffic defeats the entire mechanism.

## Blue-green & canary — Argo Rollouts / Flagger

Plain Deployments only give you rolling/recreate. **Canary** (shift a small percentage of
traffic, watch metrics, ramp or abort) and **blue-green** (full parallel environments,
flip traffic atomically) need a progressive-delivery controller. Both of the following
remain actively maintained CNCF-ecosystem projects in 2026:

- **Argo Rollouts** — replaces `Deployment` with a `Rollout` CRD using an explicit,
  step-based strategy; integrates with Argo CD, and drives traffic via Ingress, the
  Gateway API, or a service mesh, plus a metrics provider (Prometheus, Datadog...) for
  automated analysis.
  ```yaml
  apiVersion: argoproj.io/v1alpha1
  kind: Rollout
  metadata: { name: web }
  spec:
    replicas: 10
    strategy:
      canary:
        steps:
          - setWeight: 10
          - pause: { duration: 5m }
          - analysis: { templates: [{ templateName: success-rate }] }
          - setWeight: 50
          - pause: { duration: 5m }
          - setWeight: 100
  ```
- **Flagger** — zero manifest changes to the workload itself (keeps a normal Deployment); a
  separate `Canary` CRD wraps it, and Flagger drives traffic shifting plus automated
  promotion/rollback through a mesh (Linkerd, Istio) or ingress controller. Rough rule of
  thumb: Flux users tend to reach for Flagger, Argo CD users for Argo Rollouts — but
  neither is hard-locked to the other's GitOps tool.

Both need a traffic-splitting mechanism underneath (service mesh, Gateway API weighted
`backendRefs`, or an ingress controller's canary annotations — see
`references/services-networking-ingress.md`) — the CRD decides *when* and *whether* to
keep shifting weight, not the L7 mechanics themselves.

## Probes: liveness, readiness, startup

| Probe | A failure means | Effect |
|---|---|---|
| **livenessProbe** | "this process is stuck/deadlocked" | kubelet **restarts** the container |
| **readinessProbe** | "not ready for traffic right now" | pod removed from Service **endpoints**, not restarted |
| **startupProbe** | "still starting" | suppresses liveness/readiness checks until it passes, then hands off to them |

```yaml
containers:
  - name: web
    startupProbe:
      httpGet: { path: /healthz, port: 8080 }
      failureThreshold: 30
      periodSeconds: 2            # up to ~60s to start before liveness takes over
    livenessProbe:
      httpGet: { path: /healthz, port: 8080 }
      periodSeconds: 10
      failureThreshold: 3
    readinessProbe:
      httpGet: { path: /ready, port: 8080 }
      periodSeconds: 5
      failureThreshold: 2
```

- **Readiness is not liveness — don't wire both to the same handler with the same
  thresholds.** A downstream dependency being briefly unavailable should fail readiness
  (pull from traffic, keep the process alive to recover on its own) not liveness (a
  restart doesn't fix an external dependency, and just adds restart-storm risk on top).
- Use `startupProbe` for anything with a slow or variable cold start (JVM warm-up, cache
  preload). Without one you're forced to set liveness' own `initialDelaySeconds`
  pessimistically high, which then also slows down catching a *real* post-startup
  deadlock.
- Prefer a readiness endpoint that checks real dependencies (DB reachable, cache warm) over
  a static 200 — but don't make liveness deep-check downstream systems, or one downstream
  outage restarts every pod that depends on it, simultaneously, cluster-wide.

## Graceful termination

On pod delete/rollout/scale-down, the kubelet does not `SIGKILL` immediately:

1. The pod is marked `Terminating` and removed from Service endpoints — this races with,
   rather than strictly precedes, step 2, so in-flight connections can still briefly land.
2. The `preStop` hook runs (if defined), then `SIGTERM` is sent to the container's main
   process.
3. The kubelet waits up to `terminationGracePeriodSeconds` (default 30s) for the process
   to exit on its own.
4. If it's still running at the deadline, `SIGKILL`.

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: web
      lifecycle:
        preStop:
          exec: { command: ["sh", "-c", "sleep 5"] }   # outlast the endpoint-removal race
```

- The **endpoint-removal-vs-SIGTERM race** is why a short `preStop` sleep (2-5s is typical)
  is standard practice: it gives kube-proxy/CNI/load balancers time to converge on the
  pod's removal before the app actually stops accepting connections, avoiding a burst of
  connection-refused errors on every rollout.
- App code should catch `SIGTERM` and: stop accepting new connections, finish in-flight
  requests, close DB pools/connections cleanly, then exit. Exiting immediately on `SIGTERM`
  is functionally equivalent to a hard kill for any request in flight at that instant.
- Set `terminationGracePeriodSeconds` to comfortably exceed your longest legitimate
  in-flight request or job duration — too short truncates real work; too long slows down
  every rollout and node drain.

## Pitfalls
- HPA target using `averageUtilization` with no `requests` set on the container — there's
  nothing to compute a percentage against, so the metric is simply unavailable.
- Running HPA and VPA on the same resource dimension for the same workload — fighting
  controllers, oscillating replica counts and resource requests.
- `maxUnavailable: 0` with no spare cluster capacity — the rollout stalls waiting to surge.
- A liveness probe that's actually a deep dependency check — turns one flaky downstream
  into a cluster-wide restart storm.
- Skipping `preStop`/grace-period tuning, then blaming the load balancer for rollout-time
  502s — it's almost always the endpoint-removal race, not the LB.
- Assuming Flagger/Argo Rollouts perform the traffic split themselves — they orchestrate a
  mesh, the Gateway API, or an ingress controller that actually supports weighted routing;
  without one of those underneath, there's nothing for the CRD to drive.
