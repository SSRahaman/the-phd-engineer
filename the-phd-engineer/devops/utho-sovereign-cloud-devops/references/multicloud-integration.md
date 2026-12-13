# Utho in a multi-cloud AWS/GCP/Utho pipeline

This file is synthesis, not a single-repo citation dump like the other three — it
applies the verified facts from SKILL.md and the other references to the specific
question of "where does Utho sit next to AWS/GCP in one pipeline." Where a claim is
economic/positioning rather than a confirmed API/schema fact, it's marked as such;
don't quote this file's cost or region claims as contractual.

## Table of contents
- [Positioning, restated](#positioning-restated)
- [One repo, multiple providers](#one-repo-multiple-providers)
- [Portability boundaries](#portability-boundaries)
- [When Utho fits](#when-utho-fits)
- [When it doesn't](#when-it-doesnt)
- [Egress, cost, and GPU economics](#egress-cost-and-gpu-economics)
- [Cross-cloud networking reality check](#cross-cloud-networking-reality-check)
- [DNS automation across clouds](#dns-automation-across-clouds)
- [CI/CD wiring](#cicd-wiring)
- [A worked hybrid layout](#a-worked-hybrid-layout)
- [Sources](#sources)

## Positioning, restated

Utho is a **cost-, GPU-, or residency-optimized target**, not a hyperscaler-parity
replacement (SKILL.md). The decision to add Utho to a pipeline is almost always one
of: "this workload is expensive on AWS/GCP and doesn't need their managed-PaaS
depth," "this workload needs an India-resident data plane," or "this workload needs
GPU/bare-metal capacity at a better price point than the hyperscalers offer." If none
of those are true for a given workload, there's rarely a reason to add a fourth
provider's operational surface to a pipeline.

## One repo, multiple providers

Terraform doesn't care that one provider is a hyperscaler and another is a niche
sovereign cloud — they coexist in `required_providers` like any other pair:

```hcl
# versions.tf
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
    utho = {
      source  = "uthoplatforms/utho"
      version = "0.6.4"
    }
  }
}

provider "aws" {
  region = "ap-south-1"
}

provider "google" {
  project = var.gcp_project
  region  = "asia-south1"
}

provider "utho" {
  token = var.utho_token   # see references/terraform-provider-utho.md
}
```

Side-by-side resource declaration in the same plan (illustrative — trim to what you
actually need):

```hcl
resource "aws_instance" "control_plane" {
  ami           = var.aws_ami
  instance_type = "t3.large"
  subnet_id     = aws_subnet.core.id
}

resource "google_compute_instance" "data_pipeline" {
  name         = "pipeline-01"
  machine_type = "e2-standard-4"
  zone         = "asia-south1-a"
  boot_disk { initialize_params { image = var.gcp_image } }
  network_interface { network = google_compute_network.core.id }
}

resource "utho_cloud_instance" "gpu_worker" {
  name            = "gpu-01"
  dcslug          = "inmumbaizone2"
  image           = var.utho_gpu_image
  planid          = var.utho_gpu_planid   # GPU plan id — discover via API/console, not hard-coded
  billingcycle    = "hourly"
  vpc_id          = utho_vpc.core.id
  enable_publicip = "true"
  root_password   = var.utho_root_password
}
```

Module boundaries should be drawn **around the cloud**, not around resource type —
see the layout in `references/terraform-provider-utho.md#multi-cloud-module-layout`.
A `modules/network-utho/` that wraps `utho_vpc` + `utho_firewall` is easier to reason
about and test than a "networking" module that branches internally on provider.

## Portability boundaries

What maps roughly 1:1 across AWS/GCP/Utho and is safe to model as parallel modules:

| Concept | AWS | GCP | Utho |
|---|---|---|---|
| Compute instance | `aws_instance` | `google_compute_instance` | `utho_cloud_instance` |
| Load balancer | ALB/NLB | Cloud Load Balancing | `utho_loadbalancer` + `utho_target_group` |
| Firewall/SG | Security Group | Firewall rule | `utho_firewall` |
| Private network | VPC | VPC | `utho_vpc` |
| DNS record | Route 53 record | Cloud DNS record | `utho_dns_record` |

What does **not** map, and where the asymmetry actually bites:

- **Managed Kubernetes as IaC.** EKS and GKE both have first-party Terraform
  resources with full cluster-lifecycle management in HCL. UKC does not — no
  `utho_kubernetes` resource exists in the current provider (see
  `references/terraform-provider-utho.md#the-no-ukc-resource-gap`). If your pipeline
  assumes "cluster lifecycle is a `terraform apply` away" as a design invariant, UKC
  breaks that invariant and needs an explicit out-of-band provisioning step.
- **Managed PaaS depth.** No confirmed Utho equivalent of RDS/Cloud SQL, managed
  Kafka/queues, or hyperscaler-grade serverless/FaaS. Don't design a workload that
  needs those onto Utho — keep stateful managed services on the cloud that has them
  and use Utho for the compute/GPU/K8s layer that talks to them over the network.
  **Verify current Utho service catalog** before assuming a gap is permanent — this
  is the fastest-moving part of a niche cloud's roadmap.
- **Region footprint.** Confirmed `dcslug` values: `innoida`, `inmumbaizone2`,
  `inbangalore` (India), `defra1` (Frankfurt), `uslosangeles` (US). Five zones total,
  two of them outside India. If you need broad global presence, that's still AWS/GCP;
  Utho is not a global-footprint play even though it has non-India zones.

## When Utho fits

- **GPU/bare-metal workloads** where the marketed ~60%-lower-cost-than-hyperscalers
  positioning and NVIDIA H200/H100/A100/L40S availability (SKILL.md's "Current
  snapshot") make a real difference to a training/inference budget — training runs,
  batch inference, render farms. Quote-validate actual GPU pricing/availability for
  your target plan before committing; the "~60%" figure is marketing, corroborated
  via search but not contractual.
- **India-resident workloads** where DPDP Act / CERT-In / IT-Act positioning matters
  — pin an Indian `dcslug` explicitly (`innoida`, `inmumbaizone2`, `inbangalore`) and
  confirm every resource, LB, and node pool actually lands there; `defra1`/
  `uslosangeles` exist and are easy to pick by accident if you're not deliberate.
  This skill doesn't assert DPDP/CERT-In compliance as a verified legal fact — that's
  a claim to validate with Utho directly (compliance docs, DPAs) if it's load-bearing
  for your use case, not something to take on marketing copy alone.
- **Cost-sensitive general compute** that doesn't need managed-PaaS depth — a fleet
  of stateless workers, a K8s cluster for internal tooling, batch jobs.

## When it doesn't

- Anything that leans on a specific hyperscaler managed service with no Utho
  equivalent (managed relational/analytics DBs, managed streaming, serverless
  compute, hyperscaler-specific AI/ML platform APIs).
- Anything requiring Terraform-native Kubernetes cluster lifecycle management —
  UKC's out-of-band provisioning is a process change, not just a provider swap.
- Anything requiring a broad global region footprint or multi-region active-active
  across many geographies — five zones total is not that.
- Teams unwilling to hold "verify against current docs" caveats for a smaller,
  faster-moving provider ecosystem than AWS/GCP's — the tooling (CLI/SDK/provider)
  is genuinely thinner and less battle-tested; budget for reading source when docs
  are ambiguous, which this whole skill collection has had to do repeatedly.

## Egress, cost, and GPU economics

General shape, intentionally not quoting specific numbers this skill didn't verify:

- The common reason to keep a workload off a hyperscaler entirely (rather than just
  bursting to it) is **egress cost** — AWS/GCP charge materially for data leaving
  their network, which compounds for anything that serves large payloads (model
  weights, media, bulk downloads) or does heavy inter-service chatter with an
  external system. Colocating compute and its heaviest data consumer on the
  cheaper/no-egress-fee side of a multi-cloud boundary is the standard mitigation.
  **Verify Utho's actual egress pricing** against current docs before making this the
  basis of a cost model — this skill did not confirm specific rates.
- GPU economics is the sharpest edge of Utho's pitch (H200/H100/A100/L40S + bare
  metal at a marketed discount) — if GPU spend is a meaningful line item, a
  side-by-side quote against your current hyperscaler GPU pricing is worth the hour
  it takes, rather than trusting the headline percentage.
- Design the pipeline so a workload's "home" cloud is a **deliberate placement
  decision** (cost model, data residency, GPU availability), not an accident of
  which provider block happened to be copy-pasted first.

## Cross-cloud networking reality check

No confirmed native cloud-interconnect / VPC-peering product between Utho and
AWS/GCP was found in the sources reviewed for this skill. `utho_vpc` is a
Utho-regional private network (see `references/terraform-provider-utho.md`); nothing
in the reviewed docs describes peering it to an AWS VPC or GCP VPC directly. Practical
options, standard multi-cloud patterns rather than anything Utho-specific:

- **Public endpoints + mTLS/application-layer auth** between services on different
  clouds — simplest, works today, no dependency on an unconfirmed peering feature.
- **A self-managed VPN** (WireGuard, IPsec via something like `strongSwan`, or a
  cloud-provided VPN gateway on the AWS/GCP side terminating to a Utho instance)
  if you need private connectivity and are willing to operate the tunnel yourself.
- **A message queue or event bus reachable from all three clouds** (self-hosted, or
  a SaaS one) as the integration point, sidestepping direct network reachability
  entirely for anything that doesn't need synchronous calls.

If Utho has since shipped a peering/interconnect product, treat that as new
information to verify against current docs — this skill's source review did not find
one.

## DNS automation across clouds

For a single DNS provider fronting multi-cloud services, `uthoplatforms` publishes an
**ExternalDNS webhook provider**:
`github.com/uthoplatforms/external-dns-utho-webhook` — lets the standard Kubernetes
`ExternalDNS` add-on manage `utho_domain`/DNS records for you from in-cluster
`Ingress`/`Service` objects, authenticating with the same Utho API token pattern used
everywhere else in this skill. At review time this repo showed low activity (single
digits of commits, no tagged releases) — treat it as early-stage, read its source
before depending on it in production, and prefer the Terraform `utho_dns_record`
resource (mature, documented) or the `UthoDNS` CRD installed by `utho-app-operator-helm`
(see `references/loadbalancer-ingress.md`) if you need something more battle-tested
today.

## CI/CD wiring

- **One pipeline, per-provider secrets.** AWS via OIDC role assumption, GCP via
  Workload Identity Federation, Utho via a masked `TF_VAR_utho_token` — don't
  downgrade your AWS/GCP auth posture to match Utho's simpler PAT model; keep each
  provider's best-available auth method. AWS/GCP short-lived credentials rotate
  automatically each time CI assumes a role; Utho's PAT is comparatively static, so
  its secret hygiene (masking, rotation on leak) is what carries the weight, per
  `references/cli-sdk-pat-auth.md`.
- **Sequence around the UKC gap.** If a stage needs a UKC cluster's ID/VPC/LB IP as
  input, that stage runs *after* the out-of-band `uthoctl`/SDK provisioning step, not
  as part of the same `terraform apply` — model it as an explicit pipeline
  dependency (a prior job's output var), not an implicit resource reference.
  `references/terraform-provider-utho.md#the-no-ukc-resource-gap` shows the variable
  hand-off pattern.
- **Plan across clouds, apply per-environment.** There's no reason a single
  `terraform plan` can't span all three providers for a given environment; keep the
  environment (not the cloud) as your CI matrix dimension so a prod apply touches
  AWS, GCP, and Utho resources for that environment together, with one review.
- **Drift monitoring needs a Utho-specific addition.** Because UKC clusters aren't
  Terraform resources, standard `terraform plan`-based drift detection won't see a
  manually resized/deleted cluster — add a separate scheduled check
  (`uthoctl kubernetes list` / SDK `List`) if that class of drift matters to you,
  same note as in the Terraform reference.

## A worked hybrid layout

A plausible shape for "AWS/GCP for control plane and managed services, Utho for GPU
inference" — illustrative, adapt to your actual architecture:

```
infra/
├── environments/prod/
│   ├── main.tf
│   │   # module "api" { source = "../../modules/api-aws" }              -> RDS, ALB, ECS
│   │   # module "data_lake" { source = "../../modules/lake-gcp" }        -> BigQuery, GCS
│   │   # module "gpu_inference" { source = "../../modules/gpu-utho" }    -> utho_cloud_instance (GPU), utho_loadbalancer
│   └── terraform.tfvars
└── modules/
    ├── api-aws/
    ├── lake-gcp/
    └── gpu-utho/
        # utho_vpc, utho_firewall, utho_cloud_instance (GPU plan), utho_loadbalancer + utho_target_group
        # fronting a model-serving endpoint the AWS API layer calls over the public
        # internet with mTLS (see "Cross-cloud networking reality check" above)
```

The API layer (AWS) calls the GPU inference endpoint (Utho) as just another upstream
HTTP dependency — no special multi-cloud primitive required, which is the point: keep
the integration boundary at the application layer where you have the most control and
the fewest unverified platform assumptions.

## Sources

- Positioning and fact table: this skill's `SKILL.md` ("Current snapshot", "The five
  things to get right")
- DNS webhook: https://github.com/uthoplatforms/external-dns-utho-webhook
- Everything else in this file is synthesis from `references/terraform-provider-utho.md`,
  `references/ukc-kubernetes-openebs.md`, and `references/loadbalancer-ingress.md` in
  this same skill — re-read those for the underlying citations.
