# Cluster setup: Autopilot vs Standard, release channels, private clusters

## Decide the mode first — it's expensive to reverse

You cannot convert a running Standard cluster into Autopilot (or back). Changing
mode means standing up a new cluster and migrating workloads. Decide this
deliberately, not by default.

| | Autopilot | Standard |
|---|---|---|
| Who manages nodes | Google (no node access, no SSH) | You (node pools, OS, upgrades unless auto-upgrade is on) |
| Billing | Per-pod resource **requests** (vCPU, memory, ephemeral storage) + $0.10/hr cluster fee | Per-VM (machine type, disk) + $0.10/hr cluster fee |
| Autoscaling | Implicit — GKE provisions capacity to fit scheduled pods, no cluster autoscaler/NAP flags to set | You configure cluster autoscaler and/or Node Auto-Provisioning per node pool |
| Privileged containers | Blocked by default (allowlist exceptions for verified partner workloads) | Allowed |
| `hostNetwork`, `hostPID`, `hostPort` | Blocked | Allowed |
| Custom machine types, local SSD, sole-tenant nodes | Not available | Available |
| GPUs / TPUs | Supported, but scheduled as pod requests, not raw node access | Supported with full node control |
| DaemonSets needing host access (node-level agents, some CNI/security tooling) | Often incompatible | Fine |
| Workload Identity Federation for GKE | Always on, cannot be disabled | Off by default, you enable it |
| GKE Sandbox (gVisor) | On by default, every node | Opt-in per node pool |
| Pod Security | Baseline-equivalent enforced automatically | You configure Pod Security Admission yourself |

Google's current guidance: **start with Autopilot** unless you have a concrete,
named reason to need Standard (one of the rows above). Re-evaluate only if you
hit a real Autopilot constraint — don't pre-optimize into Standard "for
flexibility" you won't use.

## Creating clusters

Autopilot (all Autopilot clusters are regional):

```bash
gcloud container clusters create-auto prod-autopilot \
  --region=us-central1 \
  --release-channel=regular \
  --network=my-vpc \
  --subnetwork=my-subnet
```

Standard:

```bash
gcloud container clusters create prod-standard \
  --region=us-central1 \
  --release-channel=regular \
  --workload-pool=PROJECT_ID.svc.id.goog \
  --enable-dataplane-v2 \
  --network=my-vpc \
  --subnetwork=my-subnet \
  --enable-ip-alias \
  --num-nodes=2 \
  --machine-type=e2-standard-4
```

`--workload-pool` and `--enable-ip-alias` (VPC-native) are not optional in any
cluster you intend to run production traffic on — see
`references/workload-identity.md` and `references/networking-gateway-ingress.md`.
`--enable-dataplane-v2` is the recommended networking plugin for Standard
(mandatory and implicit on Autopilot) — see `references/gke-security-and-khi.md`
for what it buys you.

## Release channels

GKE has four channels: **Rapid**, **Regular** (default), **Stable**, and
**Extended**.

| Channel | Who it's for | Auto-upgrade notice | Support window |
|---|---|---|---|
| Rapid | Early adopters, dev/canary clusters that want new K8s features fastest | ≥4 weeks before a version becomes an auto-upgrade target | Shortest — versions move fast |
| Regular | Most production workloads (the default) | ≥8 weeks | 14 months of support once a minor GAs into this channel |
| Stable | Production where an unplanned upgrade is riskier than an older patch | ≥8 weeks | 14 months, same cadence as Regular but promoted later/more conservatively |
| Extended | Long-lived clusters that need to sit on one minor version longer | Same as Stable | Up to ~24 months total for **eligible** minors/configurations — the extra ~10 months is a security-patch-only tail, not full feature support |

```bash
# Set/change channel on an existing cluster
gcloud container clusters update my-cluster \
  --region=us-central1 \
  --release-channel=stable

# Check what versions/channels are actually available right now —
# never hardcode a version string from documentation or memory
gcloud container get-server-config --region=us-central1
```

Patch builds inside a channel roll weekly; always confirm the current default
with `get-server-config` rather than quoting a version you read somewhere,
including in this skill's own snapshot table.

## Private clusters

```bash
gcloud container clusters create-auto prod-private \
  --region=us-central1 \
  --enable-private-nodes \
  --master-ipv4-cidr=172.16.0.32/28 \
  --enable-master-authorized-networks \
  --master-authorized-networks=203.0.113.0/24
```

- `--enable-private-nodes`: nodes get only internal IPs. Pods reach the
  internet (for pulling public images, calling external APIs) through Cloud
  NAT, which you must provision separately — it is not automatic.
- `--master-ipv4-cidr`: a `/28` dedicated to the control plane's internal
  endpoint; must not overlap any other range in the VPC.
- `--enable-master-authorized-networks` + `--master-authorized-networks`:
  restrict which CIDRs can reach the control-plane API endpoint at all (your
  office/VPN range, your CI runners' egress IP, or better, nothing public and
  administer via Identity-Aware Proxy / a bastion in-VPC).
- For fully private control-plane access (no public endpoint at all), add
  `--enable-private-endpoint` — but then `kubectl`/`gcloud` must run from
  inside the VPC (or via IAP tunnel), including CI/CD runners.

## Node pools, taints, and node lifecycle (Standard only)

```bash
gcloud container node-pools create gpu-pool \
  --cluster=prod-standard \
  --region=us-central1 \
  --machine-type=n1-standard-8 \
  --accelerator=type=nvidia-tesla-t4,count=1 \
  --node-taints=nvidia.com/gpu=present:NoSchedule \
  --enable-autoscaling --min-nodes=0 --max-nodes=5 \
  --enable-autorepair --enable-autoupgrade
```

- Taint specialized pools (GPU, high-memory, spot) and pair with a matching
  `tolerations` block in the workload — this stops ordinary pods from
  landing on expensive/specialized nodes by accident.
- `--enable-autorepair` and `--enable-autoupgrade` are per-node-pool flags;
  leaving autoupgrade off means *you* own patching that node pool's OS and
  kubelet version, which drifts from the control plane's version over time
  and eventually blocks control-plane upgrades entirely.
- Spot node pools (`--spot`) cut cost substantially for interruption-tolerant
  workloads (batch, some stateless serving with good pod disruption budgets)
  — GKE reclaims Spot nodes with only a 30-second termination notice
  (`SIGTERM`), so anything scheduled there needs a fast, safe shutdown path.

## Maintenance windows and exclusions

```bash
gcloud container clusters update my-cluster \
  --region=us-central1 \
  --maintenance-window-start=2026-07-20T09:00:00Z \
  --maintenance-window-end=2026-07-20T17:00:00Z \
  --maintenance-window-recurrence="FREQ=WEEKLY;BYDAY=SU"

# Freeze upgrades across a known-risky period (e.g. a launch week)
gcloud container clusters update my-cluster \
  --region=us-central1 \
  --add-maintenance-exclusion-name=launch-freeze \
  --add-maintenance-exclusion-start=2026-08-01T00:00:00Z \
  --add-maintenance-exclusion-end=2026-08-08T00:00:00Z \
  --add-maintenance-exclusion-scope=no-minor-or-node-upgrades
```

Maintenance windows constrain *when* GKE performs node/control-plane
maintenance; exclusions carve out periods where even in-window maintenance
is deferred. Neither stops a **security** patch that Google deems urgent —
plan for that reality rather than assuming a frozen window means zero
disruption risk.

## Cost model, precisely

- A flat **$0.10/hour per cluster** management fee applies to *both*
  Standard and Autopilot — this isn't an Autopilot-only cost.
- Each Google Cloud **billing account** gets a **$74.40/month credit**,
  which fully offsets one zonal Standard cluster or one Autopilot cluster's
  fee. It does not roll over unused, and it only partially offsets a
  regional (multi-zone control-plane) cluster's higher fee if you're running
  more than one cluster or the credit is otherwise consumed.
- Autopilot compute cost is metered on **pod resource requests**, not node
  utilization — right-sizing requests (not over-requesting "to be safe")
  directly controls Autopilot spend the way instance selection controls
  Standard spend.
- Standard compute cost is the underlying Compute Engine VM price for
  whatever machine types your node pools use, independent of how densely
  pods are packed onto them — this is exactly where Standard wins on cost
  once utilization is consistently high (roughly >60–70%), because you stop
  paying for headroom Autopilot would otherwise bill you for implicitly via
  request-based pricing on underused pods.

## Decision checklist

- [ ] Do you need raw node SSH, custom kernel params, or a machine
      type/local-SSD/sole-tenancy combination Autopilot doesn't expose? →
      Standard.
- [ ] Do you run DaemonSets that need `hostNetwork`/`hostPID` (some security
      agents, some CNI add-ons)? → Standard, or find an Autopilot-compatible
      alternative first.
- [ ] Is sustained utilization realistically going to be high (>60–70%) and
      is squeezing node cost worth the ops burden of managing pools/upgrades
      yourself? → Standard may be cheaper; verify with real numbers, not
      intuition.
- [ ] Otherwise → Autopilot, and reserve Standard for the specific cluster(s)
      that actually need it rather than defaulting your whole fleet to it.
- [ ] Picked a release channel matching how much upgrade lag you can
      tolerate — not just left it on the Regular default without thinking
      about it?
- [ ] Private nodes + Cloud NAT + master-authorized-networks configured
      before this cluster carries anything sensitive?
