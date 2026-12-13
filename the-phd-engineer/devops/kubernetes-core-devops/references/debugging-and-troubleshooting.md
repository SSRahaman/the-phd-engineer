# Debugging & troubleshooting

The systematic path from "something's broken" to root cause, and what each failure state
actually means.

## Contents
- The diagnosis order
- CrashLoopBackOff
- OOMKilled
- ImagePullBackOff / ErrImagePull
- Pending / unschedulable
- Evicted
- Init container failures & CreateContainerConfigError
- kubectl debug — ephemeral containers
- kubectl events, logs --previous, port-forward, exec

## The diagnosis order

Walk the reconciliation chain in order — don't jump straight to `logs`; the *reason* a pod
never got healthy is often visible before the app ever produced output:

```bash
kubectl get pods -n <ns> -o wide                    # 1. status, restarts, node, IP at a glance
kubectl describe pod <pod> -n <ns>                   # 2. conditions, container statuses, EVENTS at the bottom
kubectl get events -n <ns> --sort-by=.lastTimestamp  # 3. cluster-level events, newest last
kubectl logs <pod> -n <ns> [-c <container>] [--previous]   # 4. what the app actually said
kubectl describe node <node>                         # 5. only if it looks capacity/scheduling-shaped
```

- Start with `kubectl get pods -o wide`: the `STATUS` and `RESTARTS` columns tell you which
  failure bucket you're in before digging further.
- `kubectl describe pod` is the single highest-value command — its `Events:` section
  narrates exactly what the scheduler and kubelet tried and why it failed (image pull
  errors, scheduling failures, probe failures, OOM kills all show up here, timestamped).
- `kubectl get events` shows cluster-wide events, not just one pod's — use it when the pod
  description alone doesn't explain things (e.g. an admission webhook rejected an object
  before a pod ever existed).
- Only move to `describe node` once you suspect a node-capacity, taint, or affinity issue —
  jumping there first for what's actually an app-level crash wastes a step.

## CrashLoopBackOff

**This is a symptom, not a cause** — the container keeps exiting, and Kubernetes is backing
off restart attempts (exponential, capped at 5 minutes). The real cause is in the logs or
the exit code.

```bash
kubectl logs <pod> -c <container> --previous     # logs from the last (crashed) instance —
                                                  # plain `kubectl logs` shows the CURRENT
                                                  # (freshly restarted, likely near-empty) one
kubectl describe pod <pod> | grep -A5 "Last State"   # exit code + reason
```

- Exit code `0` with CrashLoopBackOff — the process exits cleanly, but Kubernetes expected
  it to keep running (a script that finishes instead of a long-running server, or a
  misconfigured `command`/entrypoint).
- Exit code `1` (or another app-specific code) — check the app's own error output; usually
  a config or startup failure (bad env var, unreachable dependency, failed migration).
- Exit code `137` — `SIGKILL`. If the container was OOMKilled (next section), `describe
  pod` shows `Reason: OOMKilled` alongside it; if not, something external killed it — check
  events for a failed liveness probe.
- Exit code `143` — `SIGTERM`, usually a graceful-shutdown path completing. Confirm this
  isn't firing prematurely (a liveness probe triggering too early during a slow start —
  see `startupProbe` in `references/autoscaling-and-rollouts.md`).

## OOMKilled

Memory is **incompressible** — a container that exceeds its memory `limit` is killed
immediately (`SIGKILL`, exit code 137), with no throttling grace period the way CPU gets.

```bash
kubectl describe pod <pod> | grep -B2 -A5 OOMKilled
kubectl top pod <pod> --containers     # current usage vs requests/limits (needs metrics-server)
```

- Distinguish **container OOM** (this container exceeded its *own* `limits.memory`; shows
  as `OOMKilled` on that container) from **node-level memory-pressure eviction** (the
  *node* ran low on memory across all pods; shows as pod `Status: Evicted`, not
  `OOMKilled` — see below). Same underlying pressure, different mechanism, different fix.
- The fix is one of: raise the memory `limit` if the workload legitimately needs more, fix
  a leak if usage grows unboundedly over time (compare `kubectl top` samples across hours,
  not one snapshot), or set `requests == limits` (Guaranteed QoS) if the pod is being
  OOMKilled due to *node* pressure despite staying under its own container limit.
- JVM-specific trap: without `-XX:MaxRAMPercentage` (or with an old JDK that ignores
  cgroup limits entirely), the JVM sizes its heap off node memory, not the container's
  `limit` — a guaranteed eventual OOMKill under real load. The same class of bug shows up
  in other runtimes with their own heap/GC sizing (Node.js `--max-old-space-size`, etc).

## ImagePullBackOff / ErrImagePull

The kubelet can't pull the container image. `kubectl describe pod` events show the
underlying reason:

| Cause | Fix |
|---|---|
| Typo in image name/tag | Fix the manifest |
| Image genuinely doesn't exist at that tag | Check the registry directly (`docker pull` / `crane` from your own machine) |
| Private registry, missing or expired credentials | `imagePullSecrets` on the pod (or ServiceAccount); verify the secret is still valid |
| Registry rate limiting (e.g. anonymous Docker Hub pulls) | Authenticate, or mirror through a pull-through cache |
| Node can't reach the registry (network policy, firewall, private subnet with no NAT) | Check the node's network path, not the pod |

```bash
kubectl create secret docker-registry regcred \
  --docker-server=<registry> --docker-username=<u> --docker-password=<p>
# then reference it: spec.imagePullSecrets: [{ name: regcred }]
```

`ErrImagePull` is the immediate failure; `ImagePullBackOff` is Kubernetes backing off
retries after repeated `ErrImagePull` — same root cause, different points on the retry
timeline.

## Pending / unschedulable

A `Pending` pod hasn't been bound to a node yet. `kubectl describe pod` events show the
scheduler's reason under `FailedScheduling`:

```bash
kubectl describe pod <pod> | grep -A10 Events
# "0/12 nodes are available: 4 Insufficient cpu, 3 node(s) had taint {...} that the pod
#  didn't tolerate, 5 node(s) didn't match Pod's node affinity/selector."
```

Common causes, roughly in frequency order:
- **Insufficient resources** — no node has enough allocatable CPU/memory left for the
  pod's `requests`. Check `kubectl describe nodes | grep -A5 Allocated`, and whether
  Cluster Autoscaler should be adding capacity and isn't (see
  `references/autoscaling-and-rollouts.md`).
- **Taints without matching tolerations** — the pod doesn't tolerate a taint on the only
  candidate nodes (dedicated node pools, spot-instance taints, the control-plane taint).
- **Node/pod affinity or topology spread that can't be satisfied** — for example
  `topologySpreadConstraints` with `whenUnsatisfiable: DoNotSchedule` and not enough
  zones/nodes to actually spread evenly (see `references/workloads-and-scheduling.md`).
- **An unbound PVC** — a pod requiring a PVC stuck `Pending` (e.g. `WaitForFirstConsumer`
  plus a zone mismatch, or a down StorageClass provisioner) blocks the pod the same way;
  check `kubectl get pvc` alongside the pod.
- **No node matches `nodeSelector`** — usually a typo'd or non-existent label.

## Evicted

The **kubelet** (not the scheduler) evicted the pod, almost always because of node-level
**pressure** — memory, disk, or PID pressure crossing a threshold — reclaiming resources by
killing pods, preferring `BestEffort` then `Burstable` over `Guaranteed` QoS.

```bash
kubectl get pods -n <ns> --field-selector=status.phase=Failed
kubectl describe pod <pod> | grep -A3 "Status:\|Reason:"   # e.g. "The node was low on resource: ephemeral-storage."
kubectl describe node <node> | grep -A10 Conditions          # MemoryPressure/DiskPressure/PIDPressure True?
```

- **DiskPressure** is a common surprise cause — container logs or an unbounded `emptyDir`
  filling up the node's ephemeral storage, unrelated to the app's declared memory/CPU.
- Evicted pods are **not automatically recreated** by the kubelet — a Deployment/ReplicaSet
  will schedule a replacement elsewhere, but a bare Pod stays dead. Clean up terminal
  evicted pods (`kubectl delete pod --field-selector=status.phase=Failed -n <ns>`) — they
  linger and clutter `kubectl get pods` output otherwise.
- Fix at the QoS level (`requests == limits` for anything that must survive pressure) or
  the capacity level (the node pool is genuinely oversubscribed — check Cluster Autoscaler
  sizing/configuration).

## Init container failures & CreateContainerConfigError

- **`Init:CrashLoopBackOff` / `Init:Error`** — an `initContainer` is failing before the app
  container ever starts. `kubectl logs <pod> -c <init-container-name>` (init containers
  need `-c` explicitly; `kubectl logs` doesn't default to them). Nothing about the app
  container is relevant yet — the problem is entirely in the init step (migration script,
  dependency wait, config fetch).
- **`CreateContainerConfigError`** — the container spec references a ConfigMap/Secret key
  (via `envFrom`, `valueFrom.configMapKeyRef`/`secretKeyRef`) that doesn't exist, or the
  ConfigMap/Secret itself is missing. `describe pod` names the missing key or object
  directly — this one is almost always a fast fix once you read the event message instead
  of guessing.
- **`CreateContainerError`** — a broader container-runtime-level failure (an invalid
  `securityContext` combination the runtime rejects, a bad volume mount path).

## kubectl debug — ephemeral containers

**Ephemeral containers are GA since 1.25** (no feature gate needed). `kubectl debug`
attaches a new, temporary container to a *running* pod's namespaces without restarting it —
essential for distroless/minimal images that have no shell to `kubectl exec` into.

```bash
# attach a debug container sharing the target's process namespace
kubectl debug -it <pod> --image=nicolaka/netshoot --target=<container> -- sh

# copy the pod, swap the image, keep the rest — for a broken image you can't even exec into
kubectl debug <pod> -it --image=busybox --copy-to=<pod>-debug --container=<container>

# debug a node directly (runs a privileged pod in the node's namespaces, chroots to its filesystem)
kubectl debug node/<node> -it --image=ubuntu -- chroot /host bash
```

- `--target=<container>` shares that container's **process namespace** (you can see and
  signal its PID 1 from the ephemeral container) — critical for a distroless app container,
  where `kubectl exec` fails outright with a "no such file or directory" /
  "executable file not found" error trying to launch a shell that isn't in the image.
- `--copy-to` is for a container crash-looping too fast to attach to live — it makes a copy
  of the pod spec with an interactive image swapped in (often combined with overriding the
  command) so you get a shell in an equivalent environment instead.
- Ephemeral containers can't be removed once added (by design — they're meant to be
  short-lived, with the pod recreated normally afterward), and they can't have ports,
  probes, or resource requests the way regular containers can.

## kubectl events, logs --previous, port-forward, exec

```bash
kubectl events -n <ns> --for pod/<pod>            # events subcommand (1.23+), sorts/watches
                                                   # better than `kubectl get events`
kubectl events -n <ns> --watch                    # live tail of new events

kubectl logs <pod> -c <container> --previous      # last crashed instance's logs
kubectl logs <pod> -c <container> -f --tail=100   # live tail
kubectl logs -l app=web -n <ns> --prefix --max-log-requests=10   # multi-pod tail by label

kubectl port-forward pod/<pod> 8080:8080          # or svc/<name>, deploy/<name>
kubectl exec -it <pod> -c <container> -- sh       # only works if a shell exists in the image
```

- `kubectl logs --previous` only works while the previous terminated container instance is
  still known to the kubelet — it's gone once the pod itself is deleted/recreated, so grab
  it promptly after a crash if there's no log aggregator in place.
- `kubectl port-forward` is a debugging tool, not a production traffic path — it holds open
  one connection through the API server per invocation and dies with your terminal session;
  use a Service/Ingress for anything real.
- Prefer `kubectl exec` when a shell exists in the image; reach for `kubectl debug`
  (ephemeral containers) the moment it doesn't, rather than rebuilding the image with debug
  tooling baked in just to investigate a single incident.
- For a full incident, correlate all of these: events tell you *what Kubernetes did*, logs
  tell you *what the app did*, `top`/`describe node` tell you *what resources looked like*
  — any single source rarely tells the whole story on its own.

## Pitfalls
- Reading `kubectl logs` (the current instance) instead of `--previous` on a
  CrashLoopBackOff pod — the current instance is usually seconds old and hasn't logged the
  failure yet.
- Treating `Evicted` as the same thing as `OOMKilled` — one is node-level kubelet pressure
  eviction, the other is a per-container memory-limit kill; the fix differs.
- Trying `kubectl exec -- sh` on a distroless image and concluding the pod is unreachable —
  use `kubectl debug --target` instead.
- Chasing an app-level bug for a `Pending` pod — `Pending` is pre-scheduling, the app
  hasn't run yet, so app logs will never explain it. Go straight to `describe pod` events.
- Not cleaning up `Evicted`/`Failed` pods — they don't self-delete and pollute `get pods`
  output and dashboards indefinitely.
