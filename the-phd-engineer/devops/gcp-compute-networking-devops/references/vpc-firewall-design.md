# VPC and firewall design

## Custom-mode VPC and subnets

Always create custom-mode VPCs in production. Auto-mode networks pre-create one `/20`
subnet per region — convenient for a sandbox, a CIDR-planning liability once you need
VPC Peering, Shared VPC, or a hybrid interconnect where ranges must not overlap.

```bash
gcloud compute networks create prod-vpc \
  --subnet-mode=custom \
  --bgp-routing-mode=regional \
  --mtu=1460

gcloud compute networks subnets create prod-use1 \
  --network=prod-vpc \
  --region=us-east1 \
  --range=10.10.0.0/20 \
  --enable-private-ip-google-access \
  --enable-flow-logs
```

Key subnet flags (verified against `gcloud compute networks subnets create --help`,
SDK 575.0.0):

| Flag | Purpose |
|---|---|
| `--range` | Primary IPv4 CIDR. Immutable after creation except by expanding it in place (`gcloud compute networks subnets expand-ip-range`) — you cannot shrink it. |
| `--secondary-range=NAME=CIDR` | Additional ranges for the same subnet (classic use: GKE pod/service ranges). Repeatable. |
| `--enable-private-ip-google-access` | Lets VMs with **no external IP** reach Google APIs over Google's network. Per-subnet; toggle later with `gcloud compute networks subnets update SUBNET --region=REGION --enable-private-ip-google-access`. |
| `--enable-flow-logs` | VPC Flow Logs for this subnet — turn on for anything security-relevant; tune `--logging-flow-sampling`/`--logging-aggregation-interval` to control log volume/cost. |
| `--purpose` / `--role` | Marks the subnet as something other than an ordinary `PRIVATE` subnet — see proxy-only subnets below. |
| `--stack-type` / `--ipv6-access-type` | Dual-stack (`IPV4_IPV6`) or IPv6-only subnets. |

### Proxy-only subnets for Envoy-based load balancers

Regional **Envoy-based** load balancers — the regional external Application Load
Balancer, the internal Application Load Balancer, and regional proxy Network Load
Balancers — need a dedicated **proxy-only subnet** in the same region, used only by
Google's managed Envoy proxies (you never put VMs in it):

```bash
gcloud compute networks subnets create proxy-only-use1 \
  --network=prod-vpc --region=us-east1 --range=10.10.16.0/23 \
  --purpose=REGIONAL_MANAGED_PROXY --role=ACTIVE
```

`--purpose=REGIONAL_MANAGED_PROXY --role=ACTIVE` is the standard pairing; one
proxy-only subnet per region covers every regional Envoy-based LB in that region and
VPC. Global external Application Load Balancers (`EXTERNAL_MANAGED`, unregionalized)
do **not** need this — it's a regional-LB-only requirement. Confirm the exact
`--purpose` enum value against current docs if you're on an older `gcloud` — this
subnet type has been renamed before (it was previously surfaced as
`INTERNAL_HTTPS_LOAD_BALANCER`).

## Firewall rules — identity first, then ports

A freshly created custom-mode VPC has exactly two implied rules and nothing else:
**implied allow-egress** and **implied deny-ingress**, both at the lowest possible
priority (65535). Every allowed path is something you add.

```bash
gcloud compute firewall-rules create allow-internal \
  --network=prod-vpc --direction=INGRESS --action=ALLOW \
  --rules=tcp:0-65535,udp:0-65535,icmp \
  --source-ranges=10.10.0.0/16 \
  --priority=1000

gcloud compute firewall-rules create allow-health-checks \
  --network=prod-vpc --direction=INGRESS --action=ALLOW \
  --rules=tcp \
  --source-ranges=35.191.0.0/16,130.211.0.0/22 \
  --target-tags=allow-health-check \
  --priority=1000
```

Verified flag set (`gcloud compute firewall-rules create --help`): `--action`,
`--rules` (or the older `--allow` spelling), `--direction` (default `INGRESS`),
`--priority` (default `1000`, lower number = higher precedence), `--network`
(default `default`), `--source-ranges`, `--source-tags`, `--source-service-accounts`,
`--destination-ranges`, `--target-tags`, `--target-service-accounts`,
`--enable-logging`, `--disabled`.

The **35.191.0.0/16** and **130.211.0.0/22** ranges above are Google's canonical
health-check probe source ranges — omit this rule and every load-balanced backend
shows unhealthy while the application itself is fine. This is one of the most common
"why is my LB serving 502s" support cases.

### Network tags vs service accounts — pick one, prefer the latter in production

`--target-tags` and `--target-service-accounts` cannot both be set on the same rule —
GCP rejects it. The two differ in a security-relevant way:

- **Network tags** are plain strings on a VM's metadata. Anyone holding
  `compute.instances.update` on that VM (a fairly common permission) can add or remove
  a tag on a *running* instance without restarting it — so tag-based targeting can be
  quietly widened by someone who was never granted a firewall-editing role.
- **Service accounts** are fixed at VM creation. Changing the SA a running VM uses
  requires **stopping the instance** first, and granting a principal the ability to
  attach a given SA to a VM is itself an IAM grant (`roles/iam.serviceAccountUser`
  on that SA) that shows up in Cloud Audit Logs. Firewall scope tied to a service
  account is materially harder to widen by accident or in secret.

```bash
gcloud compute firewall-rules create allow-app-to-db \
  --network=prod-vpc --direction=INGRESS --action=ALLOW \
  --rules=tcp:5432 \
  --source-service-accounts=app-tier@my-project.iam.gserviceaccount.com \
  --target-service-accounts=db-tier@my-project.iam.gserviceaccount.com
```

Default to service-account targeting for anything production. Tags remain fine for
fast-moving dev/test environments where the extra rigidity of SA-based rules slows
people down more than it protects them.

### Priority and tie-breaking

Lower `--priority` number evaluates first; the first rule (by priority) whose match
criteria fit the packet wins and evaluation for that direction stops. At **equal**
priority: if one matching rule is `allow` and another is `deny`, **deny wins**. If two
matching rules at equal priority have the *same* action, which one is treated as "the"
match is officially indeterminate — harmless for the traffic decision, but it makes
firewall logging non-deterministic. Give rules you care about logging in a defined
order unique priorities.

## Beyond VPC firewall rules: firewall policies

For a single simple VPC, `gcloud compute firewall-rules` is enough. At org/multi-project
scale, or when you need objects VPC firewall rules can't express (FQDNs, geo, threat
intelligence feeds, TLS inspection), reach for one of two **firewall policy** systems
instead — both are enforced in addition to, not instead of, plain firewall rules,
and Google Cloud defines a strict cross-tier evaluation order:

1. Hierarchical firewall policies (organization, then folders, top-down)
2. Regional system firewall policies
3. VPC firewall rules — or network firewall policies, depending on
   `AFTER_CLASSIC_FIREWALL` (default) vs `BEFORE_CLASSIC_FIREWALL` enforcement order
4. Global network firewall policies
5. Regional network firewall policies
6. Implied deny-ingress / allow-egress

A `deny`/`allow`/`apply_security_profile_group` rule is **terminal** — it stops all
further evaluation the instant it matches. A `goto_next` rule (or no match at that
tier) falls through to the next tier. This means an org-level hierarchical policy can
hard-block traffic before a project's own VPC firewall rules are even consulted —
useful for a security team's non-negotiable deny-lists, dangerous if you forget it's
there while debugging "why is this obviously-allowed traffic still blocked."

```bash
# Hierarchical (org/folder-scoped) — gcloud compute firewall-policies
gcloud compute firewall-policies create --organization=ORG_ID --short-name=org-baseline
gcloud compute firewall-policies rules create 100 \
  --firewall-policy=POLICY_ID --action=deny --direction=INGRESS \
  --src-ip-ranges=0.0.0.0/0 --layer4-configs=tcp:23

# Network firewall policy (VPC-scoped, global or regional) — richer rule language
gcloud compute network-firewall-policies create prod-net-policy --global
gcloud compute network-firewall-policies rules create 1000 \
  --firewall-policy=prod-net-policy --global-firewall-policy \
  --action=allow --direction=INGRESS \
  --src-ip-ranges=10.10.0.0/16 --layer4-configs=tcp:22 \
  --target-service-accounts=bastion-alt@my-project.iam.gserviceaccount.com
```

Network firewall policies additionally support `--src-fqdns`/`--dest-fqdns`,
`--src-region-codes`, `--src-threat-intelligence` (Google-curated threat feeds),
`--security-profile-group`, and `--tls-inspect` — capabilities plain
`firewall-rules` simply doesn't have. Reach for them when the requirement is "block
by domain name" or "block known-malicious IPs from a managed feed," not for ordinary
app-to-app segmentation, where plain firewall rules keyed to service accounts stay
simpler to reason about.

## Cloud NAT — outbound internet for VMs with no external IP

Cloud NAT is a regional resource attached to a Cloud Router; it solves **general
outbound internet**, distinct from Private Google Access (which only covers Google
APIs — see below). The two are independent and commonly both enabled on the same
subnet.

```bash
gcloud compute routers create prod-router \
  --network=prod-vpc --region=us-east1

gcloud compute routers nats create prod-nat \
  --router=prod-router --region=us-east1 \
  --nat-all-subnet-ip-ranges \
  --auto-allocate-nat-external-ips \
  --enable-logging
```

`--nat-all-subnet-ip-ranges` covers every subnet in the region automatically (use
`--nat-custom-subnet-ip-ranges` to scope it); `--auto-allocate-nat-external-ips` lets
Google manage the NAT IP pool (use `--nat-external-ip-pool` to pin specific reserved
addresses if downstream allowlisting needs a stable egress IP). Tune
`--min-ports-per-vm` upward if you see **port exhaustion** (SNAT errors) under high
outbound connection concurrency — the default port allocation is conservative and a
NAT gateway serving many chatty VMs will need more.

## Private Google Access — VMs reaching Google APIs, not the internet

`--enable-private-ip-google-access` on the subnet is necessary but sometimes not
sufficient: if the VPC also has a deny-by-default egress posture (a custom low-priority
`deny all egress` rule, common in hardened environments), you additionally need an
explicit egress allow to Google's dedicated API ranges, and DNS that actually resolves
`*.googleapis.com` to them instead of a public IP:

```bash
gcloud compute firewall-rules create allow-private-google-access \
  --network=prod-vpc --direction=EGRESS --action=ALLOW \
  --rules=tcp:443 \
  --destination-ranges=199.36.153.8/30
```

- `private.googleapis.com` → **199.36.153.8/30** (all Google APIs; use when you are
  not using VPC Service Controls).
- `restricted.googleapis.com` → **199.36.153.4/30** (VPC-SC-compatible; traffic
  through this range cannot bypass a service perimeter).

Then a Cloud DNS **private zone** for `googleapis.com` pointing the relevant hostnames
at whichever range you chose — without it, the VM still resolves API hostnames to
public IPs it can't reach without an external address or NAT. This DNS step is the
part teams forget most often when Private Google Access "isn't working."

## Shared VPC — brief pointer

For multi-project orgs where networking should be centrally owned but compute
distributed, Shared VPC lets a **host project** own the VPC/subnets and **service
projects** attach and provision resources (VMs, GKE clusters) into those shared
subnets, with IAM (`roles/compute.networkUser`) controlling who can use which subnet.
This is an org-design decision beyond this file's scope — see
`docs.cloud.google.com/vpc/docs/shared-vpc` when the requirement is "one network,
many projects/teams."

## Gotchas

- **Overlapping CIDRs across VPCs you'll ever peer or interconnect.** VPC Peering and
  Cloud VPN/Interconnect both fail (or silently blackhole routes) on overlapping
  ranges. Plan the full address space up front, even for VPCs you don't need to
  connect yet.
- **Forgetting the health-check firewall rule.** Covered above — the single most
  common "load balancer backends are unhealthy" root cause.
- **Assuming Private Google Access alone is enough under a deny-by-default egress
  policy.** It isn't — you need the explicit `199.36.153.x/30` egress allow too, plus
  DNS.
- **Mixing `--target-tags` and `--target-service-accounts`.** Rejected outright by the
  API — decide per rule.
- **Not knowing a hierarchical or network firewall policy is silently deny-terminating
  traffic** before your project's own firewall rules are ever consulted. If a rule
  that should clearly match isn't working, check `gcloud compute firewall-policies
  list` / `gcloud compute network-firewall-policies list` at the org and VPC level,
  not just `gcloud compute firewall-rules list`.
- **Skipping the proxy-only subnet for a regional Envoy-based LB.** The forwarding
  rule creation will fail with a routing/subnet error until one exists in-region.

## Sources

- [VPC firewall rules | Cloud Next Generation Firewall](https://docs.cloud.google.com/firewall/docs/firewalls)
- [Evaluation order for firewall policies and rules](https://docs.cloud.google.com/firewall/docs/firewall-policies-rule-eval-order)
- [Quickstart: Create and manage VPC networks](https://docs.cloud.google.com/vpc/docs/create-modify-vpc-networks)
- [Cloud NAT overview](https://docs.cloud.google.com/nat/docs/overview)
- [Configure Private Google Access](https://docs.cloud.google.com/vpc/docs/configure-private-google-access)
