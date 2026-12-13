# terraform-provider-utho — HCL resources, data sources, state & CI

Anchored to `github.com/uthoplatforms/terraform-provider-utho` (`docs/`, `examples/`,
source read 2026-07-18) and the Terraform Registry page for **`uthoplatforms/utho`**
(latest published **v0.6.4**, 2025-05-25, built on the Terraform Plugin Framework).
Two registry namespaces exist for a "utho" provider — use **`uthoplatforms/utho`**
(official, current, this document); `uthoterraform/utho` (0.2.0, 2024) is a stale,
unmaintained namespace and should not be used for new work.

## Table of contents
- [Provider block](#provider-block)
- [Token as a sensitive variable](#token-as-a-sensitive-variable)
- [Resources at a glance](#resources-at-a-glance)
- [utho_domain + utho_dns_record](#utho_domain--utho_dns_record)
- [utho_vpc](#utho_vpc)
- [utho_firewall](#utho_firewall)
- [utho_cloud_instance](#utho_cloud_instance)
- [utho_loadbalancer](#utho_loadbalancer)
- [utho_target_group](#utho_target_group)
- [utho_auto_scaling](#utho_auto_scaling)
- [Data sources](#data-sources)
- [The no-UKC-resource gap](#the-no-ukc-resource-gap)
- [Multi-cloud module layout](#multi-cloud-module-layout)
- [State & CI](#state--ci)
- [Sources](#sources)

## Provider block

```hcl
# versions.tf
terraform {
  required_version = ">= 1.5.0"

  required_providers {
    utho = {
      source  = "uthoplatforms/utho"
      version = "0.6.4"   # pin a tested minor — provider is 0.x, breaking changes happen between minors
    }
  }
}

# provider.tf
provider "utho" {
  token = var.utho_token
}
```

The provider takes exactly **one** argument — from `docs/index.md`:

> `token` (String, Sensitive) Utho token

There is no `api_token` argument (older mental models from other providers get this
wrong), no region/endpoint override, and no alternate auth method — it is the same
PAT described in `references/cli-sdk-pat-auth.md`, generated at
**console.utho.com/api**.

## Token as a sensitive variable

```hcl
# variables.tf
variable "utho_token" {
  description = "Utho Personal Access Token (console.utho.com/api)"
  type        = string
  sensitive   = true
}
```

```bash
# Never write the token into a committed .tfvars file.
export TF_VAR_utho_token="$UTHO_PAT"
terraform plan
```

In CI, inject `TF_VAR_utho_token` from a masked/secret pipeline variable. Because the
PAT is full-account access (see `cli-sdk-pat-auth.md`), treat the CI secret with the
same care as a cloud root key, and remember Terraform still writes the value into
state — use a remote backend with encryption/access control, not local `.tfstate`
committed to git.

## Resources at a glance

Verified resource set for v0.6.4 (`docs/resources/*.md`) — eight resources, all
IaaS/networking, none of them a Kubernetes cluster:

| Resource | Purpose |
|---|---|
| `utho_cloud_instance` | Compute instance (server) |
| `utho_loadbalancer` | Application or network load balancer |
| `utho_firewall` | Firewall (rule management is separate/out of scope of this doc — verify current rule resource/attribute) |
| `utho_vpc` | VPC network |
| `utho_domain` | DNS zone |
| `utho_dns_record` | Record inside a `utho_domain` |
| `utho_target_group` | LB target group + health check |
| `utho_auto_scaling` | Compute autoscaling group |

## utho_domain + utho_dns_record

```hcl
resource "utho_domain" "primary" {
  domain = "example.com"
}

resource "utho_dns_record" "app" {
  domain   = utho_domain.primary.domain
  type     = "A"
  hostname = "app.${utho_domain.primary.domain}"
  value    = "1.1.1.1"
  ttl      = "65444"
  porttype = "TCP"   # present in every record per the docs example; verify if it's ignored for non-SRV types
  port     = "5060"  # SRV only — null/omit otherwise, verify accepted zero-value
  priority = "10"    # MX/SRV priority — null otherwise
  weight   = "100"   # SRV only, records with equal priority
}
```

`type` accepts `A`, `AAAA`, `CAA`, `CNAME`, `MX`, `TXT`, `SRV`, or `NS`. `utho_domain`
exposes one read-only attribute, `nspoint` (the nameserver pointer info for the zone)
— read it to find what to set at your registrar.

## utho_vpc

```hcl
resource "utho_vpc" "core" {
  dcslug  = "innoida"
  name    = "vpc1"
  network = "10.210.100.0"
  size    = "24"
  planid  = "1008"
}
```

Read-only: `id`, `available` (k8s-related capacity — exact semantics unconfirmed,
**verify against current docs**), `total`. The upstream docs table has the
`network`/`planid` example values transposed against their own field names in at
least one rendering — the HCL above follows the field **names** (`network` = CIDR
base, `planid` = the network/plan identifier) rather than that table, but
double-check both against `terraform plan`'s resolved schema before relying on it.

## utho_firewall

```hcl
resource "utho_firewall" "web" {
  name = "web-firewall"
}
```

`name` is the only argument. Read-only: `id`, `created_at`, `rulecount`,
`serverscount`. Rule management (ingress/egress port rules) is not shown in this
top-level resource doc — **verify against current docs** whether rules are a nested
block, a separate resource, or CLI/API-only (the `uthoctl firewall` command tree in
`cli-sdk-pat-auth.md` implies rule subcommands exist at the CLI/API layer at least).

## utho_cloud_instance

```hcl
resource "utho_cloud_instance" "web" {
  name            = "web-01"
  dcslug          = "inmumbaizone2"
  image           = "ubuntu-22.04-x86_64"
  planid          = "10045"          # discover valid plan ids per account/region — see below
  billingcycle    = "hourly"         # hourly | monthly | 3month | 6month | 12month
  enablebackup    = "false"
  firewall        = utho_firewall.web.id
  vpc_id          = utho_vpc.core.id
  cpumodel        = "amd"
  enable_publicip = "true"
  root_password   = var.instance_root_password   # or use sshkeys instead
}
```

Key read-only attributes: `id`, `ip`, `status`, `powerstatus`, `bandwidth_used`,
`hourlycost`, `public_network`, `private_network`. `root_password` is a required
credential input (mark it `sensitive` on the variable, as above) — the docs example
also shows `sshkeys` as an alternative auth path, matching the CLI's `--auth` /
`--root_password` either/or noted in `cli-sdk-pat-auth.md`.

Plan IDs (`planid`), images, and `dcslug` values are **not stable across
accounts/regions** — discover them via the `utho_images` data source (below), the
REST API, or the control panel; never hard-code a `planid` into a shared module.

## utho_loadbalancer

```hcl
resource "utho_loadbalancer" "edge" {
  dcslug = "inmumbaizone2"
  name   = "edge-lb"
  type   = "application"   # application | network
}
```

That three-argument form is the literal upstream example. Some renderings of the
schema also list `vpc_id` as required and `cpu_model` / `enable_publicip` / `firewall`
as optional — since the working example omits `vpc_id` entirely, treat its
requiredness as unconfirmed and **verify against `terraform plan`'s schema** for your
provider version rather than assuming. Computed attributes after creation:
`algorithm`, `backendcount`, `cc`, `city`, `cookie`, `cookiename`, `country`,
`created_at`, `id`, `ip`, `redirecthttps`, `status`, `userid`.

This resource creates the load balancer object itself; wiring backends/health checks
to it is `utho_target_group` (below) for IaaS targets, or the `UthoApplication` CRD
for Kubernetes Service backends — see `references/loadbalancer-ingress.md`.

## utho_target_group

```hcl
resource "utho_target_group" "web_tg" {
  name     = "web-tg"
  protocol = "HTTP"      # HTTP | HTTPS | TCP | UDP
  port     = 80

  health_check_protocol  = "HTTP"
  health_check_path      = "/healthz"
  health_check_interval  = 30
  health_check_timeout   = 5
  healthy_threshold      = 3
  unhealthy_threshold    = 2

  targets {
    ip               = utho_cloud_instance.web.ip
    backend_port     = 80
    backend_protocol = "HTTP"
  }
}
```

Nine required top-level arguments (name, protocol, port, and the five
`health_check_*`/threshold fields), plus an optional `targets` block list. Each
target additionally exposes read-only `cloudid`, `frontend_id`, `lbid`,
`scaling_groupid`, `status`, `kubernetes_clusterid` — the last one implies target
groups are also how a Kubernetes-backed target surfaces in this resource's state,
consistent with the `TargetGroup` shape used by the `UthoApplication` CRD (same field
names: `health_check_path`, `health_check_protocol`, etc. — see
`references/loadbalancer-ingress.md`).

## utho_auto_scaling

```hcl
resource "utho_auto_scaling" "web_asg" {
  name                = "web-autoscale"
  dcslug              = "inmumbaizone2"
  planid              = "10045"
  planname            = "10045"     # verify exact expected value/format vs planid
  instance_templateid = var.web_instance_template_id
  stackid             = var.web_stackid
  stackimage          = var.web_stackimage
  os_disk_size        = 25
  minsize             = 1
  desiredsize          = 2
  maxsize             = 5
  public_ip_enabled   = true
  vpc_id              = utho_vpc.core.id

  target_groups_id   = [utho_target_group.web_tg.id]
  loadbalancers_id   = [utho_loadbalancer.edge.id]
  security_group_id  = utho_firewall.web.id   # verify: firewall id accepted here, not a separate "security group" resource

  policies {
    name      = "scale-out-on-cpu"
    type      = "cpu"          # verify accepted enum values
    adjust    = 1
    compare   = ">"
    value     = 80
    period    = 300
    cooldown  = 300
  }
}
```

Thirteen required arguments and four optional ones (`loadbalancers_id`, `policies`,
`security_group_id`, `target_groups_id`) per the docs; 23 computed attributes track
instance/LB/security-group state and lifecycle timestamps. This is the richest
resource and the least documented in prose — **verify every field's exact
type/enum/format against `terraform plan`'s schema** before using it in production;
the `instance_templateid`/`stackid`/`stackimage` split in particular is not
self-explanatory from the docs alone.

## Data sources

```hcl
data "utho_images" "all" {}

# use it instead of hard-coding an image string:
resource "utho_cloud_instance" "app" {
  image = [for i in data.utho_images.all.images : i.image if i.distro == "ubuntu"][0]
  # ...
}

data "utho_account" "me" {}      # account/profile info, credit balance, resource limits (k8s_limit, cloudlimit)
data "utho_object_storage_plan" "plans" {}   # object-storage plan catalog + pricing
```

`utho_images` returns a list of `images`, each with `cost`, `distribution`, `distro`,
`image`, `version` — use it to pick a current, non-EOL image instead of hard-coding
one (the upstream CLI/SDK README examples still show `ubuntu-18.10-x86_64`, which is
EOL — don't copy it).

## The no-UKC-resource gap

There is **no `utho_kubernetes` resource in v0.6.4**. UKC clusters and their node
pools are provisioned out-of-band — CLI (`uthoctl kubernetes create`), SDK
(`client.Kubernetes().Create(...)`), raw REST, or the console — never via
`terraform apply`. See `references/ukc-kubernetes-openebs.md` for that path.

The practical pattern:

```hcl
# Terraform owns the network the cluster will live in...
resource "utho_vpc" "cluster_net" {
  dcslug  = "inmumbaizone2"
  name    = "ukc-net"
  network = "10.220.0.0"
  size    = "20"
  planid  = "1008"
}

# ...cluster itself is created out-of-band (uthoctl/SDK/console) referencing that VPC id...
variable "ukc_cluster_id" {
  description = "Cluster ID from `uthoctl kubernetes create --vpc ${utho_vpc.cluster_net.id} ...`, pasted back in"
  type        = string
}

# ...and Terraform resumes ownership for anything downstream that IS modeled,
# e.g. a target group pointing at a node pool's worker IPs, or DNS for the cluster's ingress.
resource "utho_dns_record" "cluster_ingress" {
  domain   = utho_domain.primary.domain
  type     = "A"
  hostname = "k8s.${utho_domain.primary.domain}"
  value    = var.ukc_ingress_lb_ip   # from `kubectl get UthoApplication` / Service external IP
  ttl      = "3600"
  porttype = "TCP"
}
```

Treat the cluster ID/VPC/LB IP as **data that flows across the boundary via
variables**, not as something `terraform plan` can see drift on. If cluster state
matters to your pipeline, script a `uthoctl kubernetes get` (or SDK `Read`) check as
a separate CI step rather than expecting Terraform to catch it.

## Multi-cloud module layout

```
infra/
├── versions.tf              # required_providers: aws, google, utho
├── providers.tf             # provider "aws" {}, provider "google" {}, provider "utho" { token = var.utho_token }
├── variables.tf
├── environments/
│   └── prod/
│       ├── main.tf           # module "aws_edge" {...}  module "utho_gpu_pool" {...}
│       └── terraform.tfvars  # non-secret values only
└── modules/
    ├── network-aws/
    ├── network-utho/         # wraps utho_vpc + utho_firewall
    ├── compute-utho-gpu/     # wraps utho_cloud_instance (GPU plan) + utho_loadbalancer + utho_target_group
    └── dns/                  # utho_domain/utho_dns_record alongside aws_route53_record, etc.
```

One state (or one per environment, per your usual convention), multiple
`required_providers` entries, module boundaries drawn around **cloud**, not around
resource type — see `references/multicloud-integration.md` for the reasoning and a
worked example combining `aws_instance` / `google_compute_instance` /
`utho_cloud_instance` side by side.

## State & CI

- **Remote backend.** Don't rely on local state for anything with a live PAT flowing
  through it — use the same remote backend (S3+DynamoDB, GCS, Terraform Cloud, etc.)
  you already use for AWS/GCP, with encryption at rest and access-controlled state.
- **`terraform plan` in CI needs the token too.** Inject `TF_VAR_utho_token` from the
  same secret store as your other cloud credentials; never echo it in logs.
- **Pin, don't float, the provider version.** `version = "0.6.4"` (or your tested
  minor) in `required_providers`; bump deliberately and re-read the changelog — this
  is a 0.x provider, and minor bumps can carry breaking schema changes.
- **UKC won't show as drift.** Because the cluster isn't a Terraform resource, a
  manually-deleted or manually-resized cluster will not appear in `terraform plan` —
  budget for a separate `uthoctl kubernetes list`/SDK reconciliation check if that
  matters to you.
- **Destructive applies are still just `terraform apply`.** Unlike `uthoctl`'s
  interactive `y/n` delete prompts, Terraform-managed deletes (e.g. removing a
  `utho_cloud_instance` block) go through the normal plan/apply review — that's a
  reason to prefer Terraform for anything where an accidental interactive "yes" would
  hurt.

## Sources

- Provider repo: https://github.com/uthoplatforms/terraform-provider-utho (`docs/index.md`, `docs/resources/*.md`, `docs/data-sources/*.md`, `examples/provider/provider.tf`)
- Registry: https://registry.terraform.io/providers/uthoplatforms/utho/latest
- Data confirmed: `docs/resources/{cloud_instance,loadbalancer,firewall,vpc,domain,dns_record,target_group,auto_scaling}.md`, `docs/data-sources/{images,account,object_storage_plan}.md`
