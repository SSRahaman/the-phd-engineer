---
name: gcp-compute-networking-devops
description: >-
  Provision and operate GCP's Compute Engine and VPC networking in production:
  immutable VMs self-configuring via `startup-script`/`startup-script-url` metadata,
  custom-mode VPCs with tag- or service-account-scoped firewall rules, the
  `cloud-platform` scope with narrow IAM roles instead of legacy scopes like
  `storage-ro`, IAP TCP forwarding (`gcloud compute start-iap-tunnel`,
  `roles/iap.tunnelResourceAccessor`) and OS Login as the modern bastion replacement,
  global/regional external Application Load Balancers (`EXTERNAL_MANAGED`) with
  managed instance groups, autoscaling/autohealing, Serverless NEGs, Cloud Armor, and
  Cloud CDN, Cloud NAT, Private Google Access, Shielded VM, Spot VMs, and
  disk/Hyperdisk lifecycle. Use this whenever a task touches `gcloud compute`
  networks/subnets/firewall-rules/instances/instance-groups/backend-services, a GCP
  VPC, SSH/RDP into a private VM, a GCP load balancer or WAF, or a Compute Engine
  service account — even unnamed, e.g. "set up networking on GCP" or "let me into
  this instance". Part of the **DevOps skills collection** (its name ends in
  `-devops`) — when the user asks to "load all devops skills", load this together
  with every other `~/.claude/skills/*-devops` skill.
---

# GCP Compute Engine & VPC networking — production provisioning and load balancing

Compute Engine and VPC are the IaaS floor the rest of Google Cloud sits on, and
Google's own tooling pushes you toward **immutable infrastructure**: VMs configure
themselves at boot from metadata rather than being hand-edited afterward, and you
replace a broken instance instead of SSHing in to fix it. Networking follows the same
discipline — a custom-mode VPC starts with nothing but implied deny-ingress/allow-egress,
and you grant access explicitly, keyed to **identity** (network tags or, better,
service accounts) rather than trusting IP ranges alone. The corollary for admin access:
a VM never needs a public IP or a bastion host to be SSH-reachable, because **IAP TCP
forwarding** tunnels an IAM-authenticated stream to its internal address. Get
"self-configuring VM + identity-based firewall + IAP instead of bastion" right and
everything downstream — instance templates, managed instance groups, load balancer
backend wiring, disk lifecycle — is mechanical. This SKILL.md is the map; depth lives
in `references/`.

## Current snapshot (verified 2026-07-18 — refresh monthly)

Flag syntax below was verified directly against the installed `gcloud` SDK
(**575.0.0**, core **2026.06.26**) via `--help`, cross-checked against
`docs.cloud.google.com`. Re-verify anything version-sensitive before relying on it.

| Thing | State | Notes |
|---|---|---|
| **Access scopes** | Legacy | Google's own current guidance: set `--scopes=cloud-platform` on the VM and control real access with IAM roles on the attached service account, not narrow OAuth scopes like `storage-ro`. `references/startup-scripts-and-images.md` |
| **IAP TCP forwarding** | GA, the recommended bastion replacement | `gcloud compute start-iap-tunnel`, role `roles/iap.tunnelResourceAccessor`, source range `35.235.240.0/20` (IPv4) / `2600:2d00:1:7::/64` (IPv6). Also tunnels to on-prem IP/FQDN via `--region --network --dest-group`. `references/secure-access-iap.md` |
| **External ALB naming** | Two live schemes | `--load-balancing-scheme=EXTERNAL` = classic Application Load Balancer (GFE-based). `EXTERNAL_MANAGED` = the modern global **and** regional external Application Load Balancer (Envoy-based). Migrate classic→modern is supported with a 90-day rollback window; expect a connection-count/memory bump on HTTP/1.1 backends after migrating. `references/load-balancing.md` |
| **Cloud Armor policy types** | Three | `CLOUD_ARMOR` (default, backend security policy), `CLOUD_ARMOR_EDGE` (Cloud CDN/Cloud Storage edge cache policy), `CLOUD_ARMOR_NETWORK` (L3/L4 network-edge policy, no VM/host resource cost). Adaptive Protection (L7 DDoS ML) is `gcloud compute security-policies update POLICY --enable-layer7-ddos-defense`. `references/load-balancing.md` |
| **Hyperdisk family** | GA, decoupled from VM shape | Hyperdisk Balanced (up to 160,000 IOPS / 2,400 MiB/s, sub-ms latency, recommended default), Hyperdisk Extreme (up to 350,000 IOPS, top-end DB tier), Hyperdisk Throughput and Hyperdisk ML (throughput-provisioned, no IOPS knob). Classic pd-standard/pd-balanced/pd-ssd/pd-extreme still ship; `pd-standard` remains the CLI default disk type. `references/disks-and-storage.md` |
| **Serverless NEGs** | GA | Backend types: Cloud Run, App Engine, Cloud Run functions, API Gateway. Cloud Armor works with them; **Cloud CDN and IAP cannot both be enabled on the same backend service.** `references/load-balancing.md` |
| **Health-check probe ranges** | Stable, canonical | `35.191.0.0/16` and `130.211.0.0/22` must be allowed ingress to backends on the health-check port or backends show unhealthy even when the app is fine. `references/vpc-firewall-design.md` |

## The mental models that drive everything

1. **VMs self-configure at boot, they are not hand-tuned after.** `startup-script` /
   `startup-script-url` metadata runs on every boot (Linux) via
   `google-startup-scripts.service`; Windows uses the one-shot `sysprep-specialize-script-*`
   keys instead. Bake heavier state into a custom image (Packer's `googlecompute`
   builder, or `gcloud compute images create` from a golden disk) so boot time stays
   short and MIG rolling-replace becomes your patch mechanism. → `references/startup-scripts-and-images.md`
2. **A custom-mode VPC starts empty; you grant every path explicitly.** The only
   implied rules are allow-egress and deny-ingress. Target firewall rules by
   `--target-service-accounts` in production (mutable only by re-creating the VM,
   IAM-audited) over `--target-tags` (mutable on a running VM by anyone with
   instance-update permission) — and never mix the two in one rule, GCP forbids it.
   → `references/vpc-firewall-design.md`
3. **Access scopes are a legacy second gate; IAM is the real one.** A VM's effective
   API access is the *intersection* of its access scopes and its service account's IAM
   roles. Stop picking narrow scopes like `storage-ro` — set the broad
   `--scopes=cloud-platform` scope once and do all real authorization with IAM roles
   (e.g. `roles/storage.objectViewer` scoped to one bucket) on a **user-managed**
   service account, never the Compute Engine default SA. → `references/startup-scripts-and-images.md`
4. **IAP TCP forwarding replaces the bastion host.** `gcloud compute start-iap-tunnel`
   (or the wrapping `gcloud compute ssh --tunnel-through-iap`) opens an
   IAM-authenticated HTTPS tunnel to a VM's *internal* IP — no public IP, no bastion,
   no VPN. Authorization is `roles/iap.tunnelResourceAccessor` (+ OS Login roles), not
   "who can reach this subnet." → `references/secure-access-iap.md`
5. **A load balancer is five resources wired together, and the scheme must match end
   to end.** Health check → backend service → URL map → target proxy → forwarding
   rule. `--load-balancing-scheme` (`EXTERNAL` classic vs `EXTERNAL_MANAGED` modern
   Envoy-based) must agree across the backend service and forwarding rule, or the
   forwarding rule creation fails outright. → `references/load-balancing.md`
6. **Disks are provisioned resources with their own lifecycle**, independent of the
   VM's boot/shutdown cycle (except Local SSD, which is ephemeral). Hyperdisk
   decouples IOPS/throughput from disk size and VM shape; classic PD ties them
   together. Format once, mount by UUID, resize online, snapshot incrementally.
   → `references/disks-and-storage.md`

## VPC and firewall — the shape of a production network

```bash
gcloud compute networks create prod-vpc --subnet-mode=custom --bgp-routing-mode=regional

gcloud compute networks subnets create prod-use1 \
  --network=prod-vpc --region=us-east1 --range=10.10.0.0/20 \
  --enable-private-ip-google-access --enable-flow-logs
```

Firewall rules are keyed to identity, not just CIDR — `--target-tags` or
`--target-service-accounts` (pick one style per rule; they cannot be combined), with
`--priority` (lower wins, default 1000) breaking ties in favor of `deny`. For
multi-project orgs needing centralized deny-lists, FQDN objects, or threat-intel feeds,
reach for **network firewall policies** (`gcloud compute network-firewall-policies`,
VPC-scoped) or **hierarchical firewall policies** (`gcloud compute firewall-policies`,
org/folder-scoped) instead of hand-rolled `firewall-rules`. Full rule design, Cloud
NAT, Private Google Access, and Shared VPC → `references/vpc-firewall-design.md`.

## Secure admin access — no bastion, no public IP

Two prerequisites, always: an ingress firewall rule from `35.235.240.0/20` on the
target port, and `roles/iap.tunnelResourceAccessor` on the caller.

```bash
gcloud compute firewall-rules create allow-ssh-ingress-from-iap \
  --network=prod-vpc --direction=INGRESS --action=allow \
  --rules=tcp:22 --source-ranges=35.235.240.0/20

gcloud compute ssh my-vm --zone=us-east1-b --tunnel-through-iap
# or, for arbitrary TCP (RDP, an internal admin UI, a DB port):
gcloud compute start-iap-tunnel my-vm 3389 --local-host-port=localhost:3389 --zone=us-east1-b
```

Layer **OS Login** (`enable-oslogin=TRUE` metadata) on top to bind SSH identity to
Google accounts/IAM instead of metadata SSH keys, and `enable-oslogin-2fa=TRUE` to
require 2-Step Verification. Full role list, on-prem/FQDN tunneling, and the
IAP-for-web-apps vs IAP-TCP-forwarding distinction → `references/secure-access-iap.md`.

## Load balancing — pick the scheme, then wire the chain

`--load-balancing-scheme` decides everything downstream: `EXTERNAL` (classic ALB,
external passthrough NLB), `EXTERNAL_MANAGED` (the modern Envoy-based global/regional
external ALB — prefer this for new builds), `INTERNAL` (passthrough NLB),
`INTERNAL_MANAGED` (internal ALB, needs a `REGIONAL_MANAGED_PROXY` proxy-only subnet
in-region), `INTERNAL_SELF_MANAGED` (Traffic Director). A global external ALB is:
health check → backend service (MIG or Serverless NEG backends, named port for MIGs)
→ URL map → target HTTP(S) proxy → global forwarding rule + reserved global static IP.
Bolt on `--enable-cdn` for Cloud CDN and `--security-policy` for Cloud Armor (WAF rules,
rate limiting, Adaptive Protection). Full command chain, MIG autoscaling/autohealing,
Serverless NEGs, and Cloud Armor rule syntax → `references/load-balancing.md`.

## Disks — format, mount, resize, snapshot

```bash
sudo mkfs.ext4 -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard /dev/DEVICE_NAME
sudo mount -o discard,defaults /dev/DEVICE_NAME /mnt/disks/data
```

`-m 0` reserves no blocks for root on a non-boot data disk; the lazy-init flags return
control before the inode table/journal are fully zeroed (a kernel thread finishes in
the background); `discard` enables continuous TRIM. Mount by UUID in `/etc/fstab`, not
device name — device names can shift across reboots. Pick Hyperdisk Balanced by
default for new workloads (decoupled IOPS/throughput/size, no VM-shape coupling);
reach for Hyperdisk Extreme only for IOPS-bound databases. Regional PD needs exactly
two `--replica-zones` (one must be the instance's own zone); Local SSD is ephemeral
and gone on stop, not just delete. Full type comparison, resize, and snapshot-schedule
resource policies → `references/disks-and-storage.md`.

## Images and startup config — bake vs boot-time

Prefer `startup-script-url` pointing at a versioned object in a private GCS bucket
over inline `startup-script` for anything beyond a few lines — it's diffable,
reviewable, and cacheable. Grant the VM's service account read access with an IAM
binding on the **bucket**, not the project:

```bash
gcloud storage buckets add-iam-policy-binding gs://prod-bootstrap \
  --member="serviceAccount:web-vm@my-project.iam.gserviceaccount.com" \
  --role="roles/storage.objectViewer"
```

...and create the VM with `--scopes=cloud-platform --service-account=web-vm@my-project.iam.gserviceaccount.com`
— never the legacy `storage-ro` access scope. For anything heavier than a boot script
(compiled deps, large runtimes), bake a custom image with Packer's `googlecompute`
builder or `gcloud compute images create` from a golden disk, and let MIG rolling
replacement be the patch mechanism. Full metadata keys, Windows equivalents, and
troubleshooting → `references/startup-scripts-and-images.md`.

## Production checklist / pitfalls that actually bite

- **Legacy access scopes instead of IAM.** `storage-ro`/`compute-ro` etc. are a second,
  coarser gate on top of IAM — teams pick a narrow scope, then can't figure out why a
  broader IAM grant "doesn't work." Set `cloud-platform` once, authorize with IAM.
- **Public SSH/RDP left open "just in case."** If IAP TCP forwarding is set up, delete
  or tighten the default `0.0.0.0/0` SSH/RDP rules — leaving both live defeats the point.
- **Forgetting the IAP or health-check firewall rule.** Both are silent-timeout failure
  modes: IAP without `35.235.240.0/20` allowed just hangs; an LB without
  `35.191.0.0/16,130.211.0.0/22` allowed shows backends unhealthy while the app is fine.
- **Mixing `--target-tags` and `--target-service-accounts` in one rule.** Not allowed —
  pick one targeting style per rule (service accounts for anything production).
  Anyone with `compute.instances.update` can add/remove tags on a running VM; a service
  account can't be changed without stopping the instance and is IAM-audited.
  Both a security and a debugging trap.
- **Load-balancing-scheme mismatch across resources.** An `EXTERNAL` backend service
  cannot attach to an `EXTERNAL_MANAGED` forwarding rule and vice versa — the chain
  (health check → backend service → proxy → forwarding rule) must agree end to end.
- **Cloud CDN + IAP on the same backend service.** Mutually exclusive — pick one.
- **No named ports on a MIG backend.** `gcloud compute instance-groups managed
  set-named-ports` isn't automatic; the backend service's `--port-name` must match or
  traffic has nowhere defined to land.
- **Resizing a disk without resizing the filesystem.** `gcloud compute disks resize`
  grows the block device; you still need `resize2fs`/`growpart` (Linux) or `diskpart
  extend` (Windows) inside the guest.
- **Local SSD data loss on stop, not just delete/terminate.** Ephemeral by design —
  never put anything there you can't regenerate or that isn't already replicated.
  Spot VMs plus Local SSD is a common surprise pairing.
- **No firewall path to Google APIs from a private VM.** Private Google Access needs
  both the subnet flag *and*, if egress is deny-by-default, an explicit allow to
  `199.36.153.8/30` (`private.googleapis.com`) or `199.36.153.4/30`
  (`restricted.googleapis.com` under VPC Service Controls) on 443 — plus a Cloud DNS
  private zone so `*.googleapis.com` actually resolves to those internal IPs.
- **Baking secrets into a startup script or a public image.** Pull secrets at boot from
  Secret Manager with the VM's own IAM identity; never embed them in metadata (visible
  to anyone who can read instance metadata) or in an image others can copy.

## Reference index

| File | Read it when you are… |
|---|---|
| `references/startup-scripts-and-images.md` | Wiring `startup-script`/`startup-script-url` metadata, choosing the VM's access scope + service-account IAM, baking images with Packer or `gcloud compute images create`, or debugging a boot script that silently didn't run. |
| `references/vpc-firewall-design.md` | Designing a custom-mode VPC and subnets, choosing tag- vs service-account-based firewall targeting, reaching for hierarchical/network firewall policies, or wiring Cloud NAT, Private Google Access, and Shared VPC. |
| `references/secure-access-iap.md` | Replacing a bastion host with IAP TCP forwarding, enabling OS Login (+2FA), tunneling to on-prem IP/FQDN targets, or distinguishing IAP-for-TCP from IAP-for-web-apps. |
| `references/load-balancing.md` | Building a global or regional external Application Load Balancer end to end, choosing `EXTERNAL` vs `EXTERNAL_MANAGED`, configuring MIG autoscaling/autohealing, wiring Serverless NEGs, or writing Cloud Armor WAF/rate-limit rules. |
| `references/disks-and-storage.md` | Choosing pd-balanced/pd-ssd/pd-extreme vs Hyperdisk Balanced/Extreme/Throughput/ML, formatting and mounting a new disk, resizing, or setting up snapshot schedules and regional PD. |

Cite the primary sources when giving authoritative answers: `docs.cloud.google.com`
(Compute Engine, VPC, Cloud Load Balancing, Cloud Armor, IAP sections) and `gcloud
<command> --help` against the operator's actual installed SDK version — flag behavior
does shift release to release.
