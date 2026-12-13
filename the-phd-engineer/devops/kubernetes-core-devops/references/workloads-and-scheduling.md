# Workloads & scheduling

How to pick a workload kind, size pods correctly, and control where they land.

## Contents
- Workload kinds (which one)
- Init containers & native sidecars
- Requests, limits & QoS
- Affinity, taints, topology spread
- PriorityClass & preemption
- PodDisruptionBudget

## Workload kinds — which one

| Kind | Use for | Key property |
|---|---|---|
| **Deployment** | Stateless apps (web, API) | Manages a ReplicaSet; rolling updates; interchangeable pods |
| **StatefulSet** | Stateful apps needing stable identity (databases, Kafka, Zookeeper) | Stable `pod-N` names, ordered create/delete, one PVC per pod via `volumeClaimTemplates`, a **headless Service** for stable DNS |
| **DaemonSet** | One pod per node (log/metrics agents, CNI, node exporters) | Scheduled to every (matching) node, incl. new nodes |
| **Job** | Run-to-completion batch | `completions`/`parallelism`; retries via `backoffLimit`; `ttlSecondsAfterFinished` to auto-clean |
| **CronJob** | Scheduled Jobs | `schedule` (cron), `concurrencyPolicy: Forbid/Allow/Replace`, `startingDeadlineSeconds` |

Rule of thumb: **default to Deployment**. Reach for StatefulSet only when a pod's identity
or its disk must survive rescheduling. Don't use a StatefulSet just because you have a DB
client — you need it when the *pod itself* is the stateful member.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata: { name: web }
spec:
  replicas: 3
  selector: { matchLabels: { app: web } }
  template:
    metadata: { labels: { app: web } }
    spec:
      containers:
        - name: web
          image: registry.example.com/web@sha256:...   # pin by digest
          ports: [{ containerPort: 8080 }]
          resources:
            requests: { cpu: "250m", memory: "256Mi" }
            limits:   { memory: "256Mi" }               # memory limit==request => Guaranteed
```

## Init containers & native sidecars

- **initContainers** run to completion, in order, *before* app containers — use for schema
  migrations, waiting on a dependency, fetching config.
- **Native sidecars** = an initContainer with `restartPolicy: Always` (beta 1.29+). It
  starts before the app container and keeps running alongside it, and — crucially — does
  **not** block Job completion the way a plain sidecar container does. Use for proxies,
  log shippers, secret agents.

```yaml
spec:
  initContainers:
    - name: log-shipper
      image: fluent-bit:latest
      restartPolicy: Always      # <- makes it a native sidecar
```

## Requests, limits & QoS

The scheduler places pods using **requests** (guaranteed floor); **limits** cap usage.

- **CPU** is compressible: exceeding the limit → throttling (not death). Requests set the
  CFS share.
- **Memory** is incompressible: exceeding the limit → **OOMKilled**. Exceeding a node's
  capacity when you only set requests → the kubelet **evicts** pods by QoS.

**QoS classes** (derived, not set directly):
- **Guaranteed** — every container has `requests == limits` for both CPU and memory. Last
  to be evicted. Use for latency-critical / stateful pods.
- **Burstable** — has requests < limits (or only some set). Evicted after BestEffort.
- **BestEffort** — no requests/limits. First evicted. Avoid in production.

Practical: set memory `request == limit` on critical services; set a CPU request but often
**omit the CPU limit** (limits cause throttling that hurts tail latency) unless you need
hard multi-tenant isolation.

## Affinity, taints & topology spread

- **nodeSelector** — simplest: schedule only on nodes with a label.
- **nodeAffinity** — `required...`/`preferred...` expressions on node labels.
- **podAffinity / podAntiAffinity** — co-locate or spread relative to other pods
  (`topologyKey: kubernetes.io/hostname` or `topology.kubernetes.io/zone`).
- **Taints & tolerations** — a taint on a node repels pods unless they tolerate it (used
  for dedicated/GPU nodes, control-plane isolation). `NoSchedule` / `PreferNoSchedule` /
  `NoExecute`.
- **topologySpreadConstraints** — the modern way to spread replicas evenly across zones/
  nodes; prefer it over hand-rolled anti-affinity:

```yaml
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector: { matchLabels: { app: web } }
```

## PriorityClass & preemption

Higher-priority pods can **preempt** (evict) lower-priority pods when the cluster is full.
Define a `PriorityClass` and reference it via `priorityClassName`. Use for critical system
workloads vs best-effort batch. Beware: preemption can cascade — keep a small number of
tiers.

## PodDisruptionBudget (PDB)

A PDB limits how many pods of an app can be **voluntarily** disrupted at once (node drains,
autoscaler scale-down, upgrades). It does **not** protect against involuntary disruption
(node crash).

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: web-pdb }
spec:
  minAvailable: 2            # or maxUnavailable: 1
  selector: { matchLabels: { app: web } }
```

Without a PDB, `kubectl drain` during a rolling node upgrade can evict every replica
simultaneously → outage. Always pair replicated services with a PDB + spread across zones.

## Pitfalls
- No requests → node OOM/eviction storms. Always set them.
- `maxUnavailable` in a Deployment rollout vs a PDB can conflict — the stricter wins and
  can stall a rollout; keep them consistent.
- CronJob `concurrencyPolicy: Allow` (default) can stack slow jobs — usually you want
  `Forbid`.
