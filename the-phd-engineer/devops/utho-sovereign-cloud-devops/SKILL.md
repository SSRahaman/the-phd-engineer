---
name: utho-sovereign-cloud-devops
description: >-
  Automate the Utho sovereign cloud — India-based, DPDP/CERT-In-aligned, ~60%
  cheaper than hyperscalers, 99.99% SLA, NVIDIA H200/H100/A100/L40S GPUs and bare
  metal — end-to-end. Covers the uthoctl CLI (PAT auth stored in
  ~/.config/uthoctl.yaml; instance, loadbalancer, firewall, domain/dns, vpc,
  kubernetes subcommands), the utho-go SDK and REST API at https://api.utho.com/v2/
  using Authorization: Bearer, the terraform-provider-utho (registry
  uthoplatforms/utho, token arg; utho_cloud_instance, utho_loadbalancer,
  utho_firewall, utho_vpc, utho_dns_record) for declarative HCL, Utho managed
  Kubernetes (UKC) with OpenEBS storage classes (openebs, openebs-hostpath,
  openebs-nfs) plus PVCs, and native LoadBalancer/NGINX Ingress via the
  utho-cloud-controller-manager UthoApplication CRD. Use this whenever provisioning
  or scripting Utho, slotting it into a multi-cloud AWS/GCP/Utho pipeline as the
  cost- or GPU/India-residency target, debugging uthoctl or PAT auth, writing Utho
  Terraform, or deploying stateful/ingress workloads on UKC — even when the user
  only says 'uthoctl', 'utho-go', or 'Utho Kubernetes'. Part of the **DevOps skills
  collection** (its name ends in `-devops`) — when the user asks to "load all devops
  skills", load this together with every other `~/.claude/skills/*-devops` skill.
---

# Utho sovereign cloud — CLI/SDK, Terraform, managed Kubernetes (UKC), OpenEBS

Utho is a niche, India-headquartered sovereign cloud that competes on **price
(~60% under the hyperscalers), GPU/bare-metal availability, and data residency**
(workloads stay in Indian data centres; positioned against DPDP Act / CERT-In /
IT-Act requirements). It is not feature-for-feature parity with AWS/GCP — treat it
as a **cost-optimized or GPU/residency-optimized target** you bolt onto an existing
multi-cloud pipeline, not a drop-in replacement for a hyperscaler's full PaaS menu.

Everything Utho exposes goes through **one REST surface** (`https://api.utho.com/v2/`)
authenticated with a **Personal Access Token (PAT)** in an `Authorization: Bearer`
header. The three official clients — the `uthoctl` CLI, the `utho-go` SDK, and the
`terraform-provider-utho` — are all thin wrappers over that surface. Learn the token
model once and every tool follows. This SKILL.md is the map; depth lives in
`references/` — open the one that matches the task.

## Current snapshot (verified 2026-07-17 — refresh monthly)

Verified against the `uthoplatforms/*` GitHub repos and the Terraform Registry API.
Marketing figures corroborated via web search but not contractual — quote-validate
against utho.com before you rely on them.

| Fact | Value | Confidence |
|---|---|---|
| REST base URL | `https://api.utho.com/v2/` | Verified — `const BaseUrl` in `utho-go/utho/utho.go` |
| Auth | `Authorization: Bearer <PAT>` | Verified — `req.Header.Set` in utho-go; PAT is the *only* auth method |
| CLI binary | `uthoctl` (Go/Cobra); token saved to `~/.config/uthoctl.yaml` | Verified — `utho-cli` repo `cmd/`, `helper/helper.go` |
| Go SDK | `go get github.com/uthoplatforms/utho-go`; `utho.NewClient(token)` | Verified — `utho-go` README + source |
| Terraform provider | `uthoplatforms/utho` **v0.6.4** (published 2025-05-25), Plugin Framework | Verified — Terraform Registry API |
| Provider auth arg | `token` (String, Sensitive) — **not** `api_token` | Verified — `docs/index.md`, `examples/provider/provider.tf` |
| UKC storage classes | `openebs-hostpath` (RWO local), `openebs-nfs` (RWX-capable) | Verified — `uthoplatforms/examples` PVC YAML |
| Default storage class | example omits `storageClassName` (uses cluster default; source calls it `openebs`) | Unconfirmed name — run `kubectl get sc`; verify against current Utho docs |
| K8s LB integration | `utho-cloud-controller-manager` / `utho-app-operator` Helm chart + `UthoApplication` CRD (`apps.utho.com/v1alpha1`) | Verified — examples repo `utho-kubernetes-controller-lb.md` |
| DC slugs | `innoida`, `inmumbaizone2`, `inbangalore`, `defra1`, `uslosangeles` | Verified — controller doc + example HCL |
| SLA / cost / GPU | 99.99% uptime SLA; ~60% lower cost; NVIDIA H200/H100/A100/L40S + bare metal | Marketing — corroborated via search; **RTX Pro 6000 not corroborated** |

Version-sensitive gotchas to re-check monthly: the Terraform provider is **0.x**
(breaking changes between minors — pin it), the `utho-app-operator` Helm chart pins
`--version 0.1.5 --set image.tag=0.1.4` in the current doc (confirm latest before
installing), and there is **no `utho_kubernetes` Terraform resource in 0.6.4** —
clusters are provisioned via CLI/SDK/API/panel, not HCL.

Naming note: the brief and older docs call the product **UKC (Utho Kubernetes
Cluster)**; Utho marketing also brands it **Utho Kubernetes Engine (UKE)**. The CLI
verb is `uthoctl kubernetes` regardless. Use whichever name the current console shows.

## The five things to get right

1. **PAT is the whole security model — treat it like a root credential.** One token
   grants full account access over `Authorization: Bearer`. Generate it in the
   control panel (console.utho.com/api), store it as a CI secret / Terraform
   sensitive variable, never commit it, and rotate on exposure. `uthoctl auth`
   writes it *plaintext* to `~/.config/uthoctl.yaml` — fine on a laptop, wrong for
   shared CI (use an env-injected token instead). → `references/cli-sdk-pat-auth.md`.
2. **Pick the client by job, not by habit.** Interactive/one-off ops → `uthoctl`.
   Custom Go automation or a control loop → `utho-go`. Reproducible, reviewable,
   multi-cloud infra → `terraform-provider-utho`. They share the token and the API,
   so mixing is fine — but let Terraform own anything it can model (instances, LB,
   firewall, DNS, VPC) so state stays authoritative.
3. **Terraform covers IaaS, not the cluster.** `utho_cloud_instance`,
   `utho_loadbalancer`, `utho_firewall`, `utho_vpc`, `utho_dns_record`,
   `utho_domain`, `utho_target_group`, `utho_auto_scaling` are real resources; UKC is
   not. Provision the cluster out-of-band, then let Terraform manage the surrounding
   network/LB/DNS. → `references/terraform-provider-utho.md`.
4. **On UKC, storage class = access mode.** `openebs-hostpath` is node-local
   ReadWriteOnce and **dies with its node** — single-node or pinned workloads only.
   `openebs-nfs` is the ReadWriteMany shared-filesystem class for multi-pod/multi-node
   writers. The default (unnamed) dynamic block class is ReadWriteOnce — good for
   single-replica stateful pods. → `references/ukc-kubernetes-openebs.md`.
5. **External traffic comes from the Utho cloud-controller-manager, not from k8s
   alone.** A `Service type: LoadBalancer` (or an `UthoApplication` CRD) makes the
   operator provision a Utho LB and write its external IP back onto the Service.
   NGINX Ingress works by putting its controller behind exactly one such LoadBalancer
   Service. → `references/loadbalancer-ingress.md`.

## Fast path — provision, then wire up

```bash
# 1. Install + authenticate the CLI (token from console.utho.com/api)
uthoctl auth                       # prompts "Enter your api token:" → ~/.config/uthoctl.yaml
uthoctl account get                # sanity check the token works

# 2. One-off compute (dcslug + image + planid are required; discover valid ids via API/panel)
uthoctl instance create web-01 \
  --dcslug inmumbaizone2 --image ubuntu-22.04-x86_64 \
  --planid 10045 --billingcycle hourly

# 3. Or declare it in Terraform (see references/terraform-provider-utho.md)
#    provider "utho" { token = var.utho_token }  → terraform apply

# 4. Managed Kubernetes (nodepools are richer via API/SDK — see the reference)
uthoctl kubernetes create prod-cluster \
  --dcslug inmumbaizone2 --cluster_version <ver> --cluster_label prod --vpc <vpc-id>
uthoctl kubernetes list
```

Discover valid `--image`, `--planid`, `--cluster_version`, and `dcslug` values from
the API / control panel or the `utho_images` data source — do not hard-code plan IDs
across accounts/regions, they are not stable. `ubuntu-18.10-x86_64` appears in the
upstream README example but is EOL; use a current LTS image.

## Production checklist & pitfalls

- **Token hygiene.** Never commit `~/.config/uthoctl.yaml` or `TF_VAR_utho_token`.
  In CI, inject the PAT as a masked secret and prefer a short-lived, least-scope
  token if the panel offers scoping (verify current scoping options). Rotate on any
  leak — a single PAT is full account access.
- **Pin the provider.** It is `0.x`; `version = "0.6.4"` (or your tested minor) in
  `required_providers`, and review the changelog before bumping. Two registry
  namespaces exist — use **`uthoplatforms/utho`** (official, current); the older
  `uthoterraform/utho` (0.2.0, 2024) is stale.
- **hostpath data loss.** `openebs-hostpath` (and `hostPath`/`emptyDir`/`local` PVs)
  are lost when a node is removed or replaced — Utho documents this explicitly.
  Never put durable data on hostpath in a multi-node cluster; use the default block
  class (RWO) or `openebs-nfs` (RWX).
- **`ReadWriteMany` needs `openebs-nfs`.** The default and `openebs-hostpath` classes
  are RWO — a second pod mounting the same PVC will fail to schedule. Switch the
  class, don't fight the scheduler.
- **LB external IP is asynchronous.** After a `Service type: LoadBalancer` or
  `UthoApplication`, the `EXTERNAL-IP` / `LOAD-BALANCER-IP` is empty until the Utho
  LB finishes provisioning; `kubectl describe` the object to read the operator's
  event stream if it never populates.
- **Regions are limited and not all in India.** `defra1` (Frankfurt) and
  `uslosangeles` exist alongside the Indian zones — if data residency is the reason
  you chose Utho, pin an Indian `dcslug` explicitly and confirm the region of every
  resource, LB, and node pool.
- **Feature gaps vs hyperscalers.** No broad managed-PaaS parity (managed Postgres,
  serverless, etc. are limited or absent). Design the app to lean on Utho for
  IaaS/GPU/K8s and keep provider-specific managed services on the cloud that has
  them. → `references/multicloud-integration.md`.
- **Delete is destructive and interactive.** `uthoctl … delete` prompts `y/n`;
  cluster deletion requires a confirm string. In automation, expect the prompt and
  drive deletes through Terraform or the SDK where intent is explicit.

## Reference map — read the one you need

| File | Covers |
|---|---|
| `references/cli-sdk-pat-auth.md` | `uthoctl` install/auth, PAT creation + `~/.config/uthoctl.yaml`, full command tree (instance/loadbalancer/firewall/domain/dns/vpc/kubernetes), `utho-go` client init + service methods + create-param structs, raw REST with `curl` + Bearer, CI token handling. |
| `references/terraform-provider-utho.md` | `required_providers` (`uthoplatforms/utho`), `provider "utho" { token }`, every resource + data source with real HCL (instance, LB, firewall, DNS, domain, VPC, target group, autoscaling), variable/secret patterns, state/CI, multi-cloud module layout, the no-UKC-resource gap. |
| `references/ukc-kubernetes-openebs.md` | Provisioning UKC (CLI/SDK/API), node pools + autoscale params, the three OpenEBS classes with exact YAML, RWO vs RWX, StatefulSet example, hostpath single-node caveat + data-loss warning, kubeconfig retrieval. |
| `references/loadbalancer-ingress.md` | `utho-cloud-controller-manager`/`utho-app-operator` Helm install, `Service type: LoadBalancer` + `loadBalancerIP`, the `UthoApplication` CRD (network + application LBs, target groups, ACLs, health checks), NGINX Ingress on top, TLS options, external-IP troubleshooting. |
| `references/multicloud-integration.md` | Utho as the cost/GPU/residency target beside AWS/GCP, one Terraform repo with multiple providers, portability boundaries, when Utho fits and when it doesn't, egress/cost/GPU economics, CI/CD wiring. |

Each reference links the exact `github.com/uthoplatforms/*` repo files and Utho docs
URLs it draws from — cite those for authoritative answers, and re-verify anything
version-sensitive (provider version, chart/image tags, storage-class names) against
the live repo/console before you commit to it.
