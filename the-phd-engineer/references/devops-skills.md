# DevOps & cloud expertise — the bundled skill family

25 skills ship inside this package under [`devops/`](../devops/).

## Read this file, then ONE topic — not the family

This is a **router**, and it indexes every skill down to its individual topic files.
Use it that way:

1. Scan the groups below for the skill that matches the problem.
2. Under it, pick the **one topic file** whose line describes what you need.
3. Open that path only — e.g. `devops/<skill>/references/<topic>.md`.
4. Open the skill's own `SKILL.md` only if you need its overall conventions, and read
   a second topic only when the first genuinely didn't cover it.

**Never read the whole family, and don't read a skill end-to-end to find one answer.**
That is the entire reason this index exists: it is a few hundred lines so the ~2 MB
behind it stays unread until one file of it is actually needed.

## How to use them

The PhD Engineer skill decides *how well* you build — these decide *what's idiomatic*
for the stack.

Reach for one whenever the work touches infrastructure rather than guessing from
memory: deploying, containerising, wiring CI/CD, writing Terraform, setting IAM,
defining SLOs, or debugging a cluster. Read the matching skill BEFORE proposing an
approach — cloud defaults change often, and an outdated pattern is the most expensive
kind of wrong answer here.

Pair them with the team's own product notes in [`cloud-resources.md`](cloud-resources.md):
the skill says what's idiomatic, those notes say **when this team uses a product and
when they avoid it**. When the two disagree, the team's notes win — they reflect real
constraints.

If a skill of the same name is also installed on the machine (`~/.claude/skills/<name>`),
prefer that copy: it is refreshed monthly and may be newer than this bundle.

## The family

### Google Cloud platform

#### `gcp-compute-networking-devops`

Provision and operate GCP's Compute Engine and VPC networking in production: immutable VMs self-configuring via startup-script/startup-script-url metadata, custom-mode VPCs with tag- or service-account-scoped firewall rules, the…

_Topics — open only what you need:_
  - `devops/gcp-compute-networking-devops/references/disks-and-storage.md` — **Disks and storage lifecycle**: Two generations coexist. Classic Persistent Disk ties IOPS/throughput to disk
  - `devops/gcp-compute-networking-devops/references/load-balancing.md` — **Load balancing: MIGs, external/internal ALBs, Cloud Armor, Cloud CDN**: Every backend service and forwarding rule carries a --load-balancing-scheme. This
  - `devops/gcp-compute-networking-devops/references/secure-access-iap.md` — **Secure access: IAP TCP forwarding instead of a bastion host**: A public bastion/jump host is itself an internet-facing attack surface that needs
  - `devops/gcp-compute-networking-devops/references/startup-scripts-and-images.md` — **Startup scripts, images, and VM identity**: Immutable infrastructure on Compute Engine rests on two decisions: how a VM configures
  - `devops/gcp-compute-networking-devops/references/vpc-firewall-design.md` — **VPC and firewall design**: Always create custom-mode VPCs in production. Auto-mode networks pre-create one /20

#### `gcp-data-governance-migration-devops`

Govern and migrate analytics data on Google Cloud: Knowledge Catalog — lakes, zones, assets, entries/aspects, glossaries, data-mesh domains, still driven by gcloud dataplex; Auto Data Quality, profiling, and automatic lineage (OpenLineage);…

_Topics — open only what you need:_
  - `devops/gcp-data-governance-migration-devops/references/bigquery-migration-service.md` — **BigQuery Migration Service — assessment, SQL translation, and the MCP server**: Verified 2026-07-18 against docs.cloud.google.com/bigquery/docs/migration-assessment,
  - `devops/gcp-data-governance-migration-devops/references/data-quality-and-lineage.md` — **Auto Data Quality, data profiling, and data lineage**: Verified 2026-07-18 against docs.cloud.google.com/dataplex/docs/auto-data-quality-overview,
  - `devops/gcp-data-governance-migration-devops/references/data-transfer-and-validation.md` — **Moving the data: DTS's Teradata agent, Storage Transfer Service for Hive/HDFS, and the Data Validation Tool**: Verified 2026-07-18 against docs.cloud.google.com/bigquery/docs/migration/teradata,
  - `devops/gcp-data-governance-migration-devops/references/dataplex-catalog-governance.md` — **Dataplex Universal Catalog / Knowledge Catalog — lakes, zones, assets, entries, aspects, governance**: Verified 2026-07-18 against docs.cloud.google.com/dataplex, cloud.google.com/dataplex/docs/iam-roles,
  - `devops/gcp-data-governance-migration-devops/references/orchestration-composer.md` — **Orchestrating the migration: Cloud Composer DAGs + Cloud Run/Eventarc triggers**: Verified 2026-07-18 against docs.cloud.google.com/composer/docs/composer-3/,

#### `gcp-dataflow-streaming-devops`

Design, build, and operate production data pipelines on Cloud Dataflow (managed Apache Beam): the unified batch+streaming model; classic vs Flex Templates (gcloud dataflow flex-template build/run, metadata.json, Artifact Registry, Beam…

_Topics — open only what you need:_
  - `devops/gcp-dataflow-streaming-devops/references/beam-model-windowing.md` — **Apache Beam programming model — PCollections, windowing, triggers, state, side inputs**: Table of contents: [PCollections](#pcollections-bounded-vs-unbounded) · [Windowing](#windowing) · [Watermarks](#watermarks) · [Triggers](#triggers) ·…
  - `devops/gcp-dataflow-streaming-devops/references/ops-autoscaling-reliability.md` — **Production ops — Streaming Engine, Prime, autoscaling, drain/cancel/update, monitoring, cost**: Table of contents: [Streaming Engine](#streaming-engine) · [Dataflow Prime and right fitting](#dataflow-prime-and-right-fitting) · [Horizontal…
  - `devops/gcp-dataflow-streaming-devops/references/streaming-to-bigquery.md` — **Streaming to BigQuery — Storage Write API, CDC, Pub/Sub, and Kafka**: Table of contents: [BigQueryIO write methods](#bigqueryio-write-methods) · [Configuring Storage Write API](#configuring-storage-write-api) · [Two…
  - `devops/gcp-dataflow-streaming-devops/references/templates-classic-vs-flex.md` — **Dataflow templates — classic vs Flex, building, running, and Beam YAML**: Table of contents: [Classic vs Flex](#classic-vs-flex) · [When to use which build path](#when-to-use-which-build-path) · [Building a Flex…
  - `devops/gcp-dataflow-streaming-devops/references/udfs-and-transforms.md` — **UDFs and custom transforms — JavaScript/Python business logic without recompiling**: Table of contents: [Why UDFs](#why-udfs) · [JavaScript UDFs](#javascript-udfs) · [Python UDFs](#python-udfs) · [Error handling and DLQ…

#### `gcp-devsecops-supply-chain-devops`

Secure the GCP build-to-deploy software supply chain: SLSA v1.0 build provenance from Cloud Build, KMS-signed Binary Authorization attestations/attestors with policy gates and continuous validation, Artifact Analysis scanning, Assured OSS…

_Topics — open only what you need:_
  - `devops/gcp-devsecops-supply-chain-devops/references/artifact-scanning-assured-oss.md` — **Artifact scanning and Assured OSS — production deep dive**: Table of contents: [Automatic vs on-demand scanning](#automatic-vs-on-demand-scanning) ·
  - `devops/gcp-devsecops-supply-chain-devops/references/inner-loop-skaffold-workstations.md` — **Cloud Workstations, Skaffold, Jib, Minikube — production deep dive**: Table of contents: [Why the inner loop is in scope](#why-the-inner-loop-is-in-scope-for-devsecops) ·
  - `devops/gcp-devsecops-supply-chain-devops/references/sensitive-data-protection-secrets.md` — **Sensitive Data Protection, Model Armor, Secret Manager, CA Service — production deep dive**: Table of contents: [The rebrand](#the-rebrand-cloud-dlp--sensitive-data-protection) ·
  - `devops/gcp-devsecops-supply-chain-devops/references/slsa-provenance-binary-authorization.md` — **SLSA provenance and Binary Authorization — production deep dive**: Table of contents: [SLSA levels](#slsa-levels-and-what-cloud-build-actually-gives-you) ·
  - `devops/gcp-devsecops-supply-chain-devops/references/vpc-service-controls.md` — **VPC Service Controls — production deep dive**: Table of contents: [Concepts](#concepts) · [Access policies and access levels](#access-policies-and-access-levels) ·

#### `gcp-generative-ai-vertex-devops`

Ship production Gemini inference and MLOps on Vertex AI: drive Gemini 3.x with **thinking_level**, **media_resolution**, and **Thought Signatures** for multi-turn and parallel function calling, via the unified **google-genai** SDK. Covers…

_Topics — open only what you need:_
  - `devops/gcp-generative-ai-vertex-devops/references/agent-analytics-and-safety.md` — **Agent trace analytics, safety, and cost controls on Vertex AI**: Deep dive for references/agent-analytics-and-safety.md. An agent you can't
  - `devops/gcp-generative-ai-vertex-devops/references/gemini-api-params.md` — **Gemini API parameters on Vertex AI — thinking, media, signatures, tools**: Deep dive for references/gemini-api-params.md, referenced from the main
  - `devops/gcp-generative-ai-vertex-devops/references/grounding-and-rag.md` — **Grounding and RAG on Vertex AI — Google Search, Agent Search, RAG Engine**: Deep dive for references/grounding-and-rag.md. Grounding and RAG both
  - `devops/gcp-generative-ai-vertex-devops/references/tuning-sft.md` — **Supervised fine-tuning (SFT) for Gemini on Vertex AI**: Deep dive for references/tuning-sft.md. Tuning changes what the model
  - `devops/gcp-generative-ai-vertex-devops/references/vertex-mlops-pipelines.md` — **Vertex AI MLOps — KFP v2 pipelines, CI/CD, registry, monitoring, Feature Store, Ray**: Deep dive for references/vertex-mlops-pipelines.md. This is the layer that

#### `gcp-gitops-cloudbuild-devops`

Operate GCP's CI/CD and GitOps pipelines: author cloudbuild.yaml, wire triggers via Cloud Build repositories and Developer Connect for GitHub/GitLab/Bitbucket, generate SLSA3 build provenance, and push images to Artifact Registry now that…

_Topics — open only what you need:_
  - `devops/gcp-gitops-cloudbuild-devops/references/artifact-registry-and-builders.md` — **Artifact Registry and cloud-builders — life after Container Registry**: Container Registry is not "being deprecated" — as of this skill's last verification
  - `devops/gcp-gitops-cloudbuild-devops/references/cloud-build-pipelines.md` — **Cloud Build pipelines — cloudbuild.yaml, triggers, private pools, provenance**: Deep dive on the CI half of the pipeline: how a cloudbuild.yaml is structured, how a
  - `devops/gcp-gitops-cloudbuild-devops/references/cloud-deploy-progressive.md` — **Cloud Deploy progressive delivery, and Cluster Toolkit for HPC/AI blueprints**: Cloud Deploy is a promotion orchestrator, not a build or render tool — Skaffold does
  - `devops/gcp-gitops-cloudbuild-devops/references/config-sync-and-argo.md` — **In-cluster GitOps on GKE — Config Sync (RootSync/RepoSync) and Argo CD**: Cloud Build is event-driven: it runs once, on a trigger, then stops watching. Nothing
  - `devops/gcp-gitops-cloudbuild-devops/references/gitops-branch-model.md` — **The GitOps branch model — candidate/production, PR-driven apply, revert-based rollback**: Two Google reference implementations define the pattern this skill is built around:

#### `gcp-gke-kubernetes-devops`

Run production Kubernetes workloads on Google Kubernetes Engine — choosing Autopilot vs Standard, authenticating pods to Google Cloud APIs with Workload Identity Federation for GKE, designing VPC-native networking with the Gateway API and…

_Topics — open only what you need:_
  - `devops/gcp-gke-kubernetes-devops/references/autoscaling.md` — **Autoscaling: HPA, VPA, cluster autoscaler, and Node Auto-Provisioning**: Four layers answer four different questions. Confusing them — especially
  - `devops/gcp-gke-kubernetes-devops/references/cluster-setup-modes.md` — **Cluster setup: Autopilot vs Standard, release channels, private clusters**: You cannot convert a running Standard cluster into Autopilot (or back). Changing
  - `devops/gcp-gke-kubernetes-devops/references/gke-security-and-khi.md` — **GKE security hardening + KHI**: Four independent controls, each gating a different failure mode. Enabling
  - `devops/gcp-gke-kubernetes-devops/references/networking-gateway-ingress.md` — **Networking: VPC-native, Gateway API, Ingress, and NEGs**: A VPC-native cluster uses alias IP ranges: nodes get an IP from the
  - `devops/gcp-gke-kubernetes-devops/references/service-mesh-istio-asm.md` — **Service mesh: Cloud Service Mesh (Anthos Service Mesh) / Istio**: Google has rebranded Anthos Service Mesh (ASM) and Traffic Director
  - `devops/gcp-gke-kubernetes-devops/references/skaffold-and-demo-apps.md` — **Skaffold inner loop + the reference apps (Online Boutique, Bank of Anthos)**: Skaffold is a CLI that closes the build → push → deploy → observe loop so
  - `devops/gcp-gke-kubernetes-devops/references/workload-identity.md` — **Workload Identity Federation for GKE**: Every GKE node runs as some Compute Engine service account (by default, the

#### `gcp-iac-terraform-config-connector-devops`

Provision Google Cloud declaratively and pick the right control loop per layer: **Terraform** versus **Config Connector** (KCC) — a Kubernetes add-on reconciling GCP resources as cnrm.cloud.google.com CRDs in namespaced or cluster mode,…

_Topics — open only what you need:_
  - `devops/gcp-iac-terraform-config-connector-devops/references/config-connector-crds.md` — **Config Connector — install, CRDs, Workload Identity, reconciliation, Direct resources**: Both modes require installing the same Operator first; they differ in how the
  - `devops/gcp-iac-terraform-config-connector-devops/references/foundation-blueprint.md` — **The foundation blueprint — landing zone stages, hub-and-spoke, adoption**: Google publishes the Enterprise Foundations Blueprint as architecture
  - `devops/gcp-iac-terraform-config-connector-devops/references/magic-modules-contributing.md` — **Magic Modules — how the generator works, reading a resource, contributing**: and TPGB — Terraform Provider Google / Terraform Provider Google Beta)
  - `devops/gcp-iac-terraform-config-connector-devops/references/terraform-providers-and-modules.md` — **Terraform providers, auth, state, modules, and policy preflight**: source and released in lockstep (as of this writing both are at 7.40.0,
  - `devops/gcp-iac-terraform-config-connector-devops/references/terraform-vs-kcc.md` — **Terraform vs Config Connector — decision guide, and combining both**: Terraform's model is plan, review, apply, done — a human or a pipeline

#### `gcp-knowledge-catalog-okf-devops`

Structure enterprise knowledge as git-versioned markdown bundles LLM agents ingest natively, using the Open Knowledge Format (OKF) from GoogleCloudPlatform's knowledge-catalog repo: YAML frontmatter plus markdown prose (# Schema, #…

_Topics — open only what you need:_
  - `devops/gcp-knowledge-catalog-okf-devops/references/agent-context-integration.md` — **Wiring OKF bundles into agents and RAG**: Three consumption tiers, ordered by bundle size and query volume. Pick the smallest
  - `devops/gcp-knowledge-catalog-okf-devops/references/building-knowledge-bundles.md` — **Building knowledge bundles — from a real dataset to a real bundle**: Two ways to produce an OKF bundle: run GoogleCloudPlatform/knowledge-catalog's
  - `devops/gcp-knowledge-catalog-okf-devops/references/git-workflow-for-knowledge.md` — **Git workflow for knowledge curation — PRs, review, CODEOWNERS, CI**: any level. The repo's own three sample bundles are just committed as plain files with
  - `devops/gcp-knowledge-catalog-okf-devops/references/okf-format-spec.md` — **OKF format spec — frontmatter, body conventions, links, and a full real bundle**: Source of truth for everything in this file: [okf/SPEC.md](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)

#### `gcp-security-iam-policy-devops`

Harden Google Cloud's identity and policy control plane: enforce IAM least privilege and Org Policy custom constraints, kill long-lived service account JSON keys via Workload Identity Federation, gate Terraform in CI with gcloud beta…

_Topics — open only what you need:_
  - `devops/gcp-security-iam-policy-devops/references/app-hardening-talisman.md` — **App hardening: flask-talisman and defense in depth**: Deep dive on: flask-talisman's HTTP security headers, the force_https local-dev
  - `devops/gcp-security-iam-policy-devops/references/iam-and-workload-identity-federation.md` — **IAM least privilege and Workload Identity Federation**: Deep dive on: IAM roles/conditions/least-privilege, service account best practices,
  - `devops/gcp-security-iam-policy-devops/references/kms-hsm-integrations.md` — **Cloud KMS, Cloud HSM, and legacy crypto stack integrations**: Deep dive on: KMS key hierarchy, CMEK, envelope encryption, key rotation, IAM
  - `devops/gcp-security-iam-policy-devops/references/org-policy-and-policy-as-code.md` — **Org Policy and policy-as-code: from Forseti to terraform vet + Policy Controller**: Deep dive on: managed and custom Org Policy constraints, the policy-library
  - `devops/gcp-security-iam-policy-devops/references/secrets-and-cloudsql-iam.md` — **Secret Manager and Cloud SQL IAM database authentication**: Deep dive on: Secret Manager access control and rotation, Cloud SQL IAM database

#### `gcp-serverless-cloudrun-functions-devops`

Build and operate portable serverless workloads on Google Cloud: the open Functions Framework HTTP/CloudEvent contract that runs one handler unchanged locally, on Cloud Run functions, or on Knative; Cloud Native Buildpacks to containerize…

_Topics — open only what you need:_
  - `devops/gcp-serverless-cloudrun-functions-devops/references/buildpacks-and-cicd.md` — **Buildpacks and CI/CD — containerizing without a Dockerfile**: Cloud Native Buildpacks turn source code into an OCI image without you writing
  - `devops/gcp-serverless-cloudrun-functions-devops/references/cloud-run-mcp-agents.md` — **Agent-driven Cloud Run deploys — cloud-run-mcp and run.googleapis.com/mcp**: "Infrastructure as Prompt" — an AI agent deploying and inspecting Cloud Run
  - `devops/gcp-serverless-cloudrun-functions-devops/references/cloud-run-services-and-jobs.md` — **Cloud Run services, jobs, and worker pools — picking and tuning the primitive**: Cloud Run is one control plane (the Cloud Run Admin API) with three resource
  - `devops/gcp-serverless-cloudrun-functions-devops/references/functions-framework-contract.md` — **Functions Framework — the HTTP + CloudEvent contract**: The Functions Framework is what makes "just write a handler" portable. It is an
  - `devops/gcp-serverless-cloudrun-functions-devops/references/networking-secrets-iam.md` — **Networking, secrets, and invoker IAM for Cloud Run**: Cloud Run's networking model has two independent axes that get conflated

#### `gcp-storage-gcsfuse-benchmarking-devops`

Mount Google Cloud Storage buckets as a filesystem for data-hungry AI/HPC workloads with **GCSFuse**; wire it into GKE with the **gcs-fuse-csi-driver**; and benchmark infrastructure with **PerfKitBenchmarker**. Covers mount flags…

_Topics — open only what you need:_
  - `devops/gcp-storage-gcsfuse-benchmarking-devops/references/gcs-fuse-csi-driver-gke.md` — **gcs-fuse-csi-driver — GKE integration deep dive**: Deep dive for github.com/GoogleCloudPlatform/gcs-fuse-csi-driver (Apache 2.0),
  - `devops/gcp-storage-gcsfuse-benchmarking-devops/references/gcsfuse-mount-and-caching.md` — **GCSFuse — mounting, the cache tiers, and consistency semantics**: Deep dive for github.com/GoogleCloudPlatform/gcsfuse (Apache 2.0). Verified against
  - `devops/gcp-storage-gcsfuse-benchmarking-devops/references/perfkitbenchmarker.md` — **PerfKitBenchmarker — installing, running, and reading results**: Deep dive for github.com/GoogleCloudPlatform/PerfKitBenchmarker (Apache 2.0).
  - `devops/gcp-storage-gcsfuse-benchmarking-devops/references/storage-perf-tuning-ai.md` — **Storage performance tuning for AI/HPC — cache sizing, checkpoints, and picking the right tier**: Synthesizes docs.cloud.google.com/architecture/optimize-ai-ml-workloads-cloud-storage-fuse,

### Kubernetes & cloud-native

#### `cloudnative-cncf-devops`

Navigate and adopt the CNCF cloud-native ecosystem: read the landscape by maturity, pick the right graduated/incubating project per problem, and lay out a team's adoption and certification path. Covers the maturity ladder and how to bet on…

_Topics — open only what you need:_
  - `devops/cloudnative-cncf-devops/references/certifications-and-adoption-roadmap.md` — **Certifications & adoption roadmap**: The KCNA-to-CKS certification path, what each exam actually tests, and a pragmatic
  - `devops/cloudnative-cncf-devops/references/cncf-landscape-and-maturity.md` — **CNCF landscape & maturity**: How to read the CNCF landscape, what "Graduated" vs "Incubating" vs "Sandbox" actually
  - `devops/cloudnative-cncf-devops/references/observability-opentelemetry.md` — **Observability & OpenTelemetry**: Designing the metrics/logs/traces stack: what OpenTelemetry actually standardizes, how
  - `devops/cloudnative-cncf-devops/references/orchestration-gitops-crossplane.md` — **Orchestration, GitOps & Crossplane**: Standing up the deploy pipeline: the orchestration substrate, how config gets from Git
  - `devops/cloudnative-cncf-devops/references/service-mesh-and-networking.md` — **Service mesh & networking**: Choosing (or deliberately not choosing) a service mesh, and the Gateway API layer that

#### `kubernetes-core-devops`

Run production Kubernetes the vendor-neutral way (distinct from the GKE-specific gcp-gke-kubernetes-devops): the core object model and how to operate it safely. Covers workloads, scheduling, networking, storage (PV/PVC/StorageClass, CSI,…

_Topics — open only what you need:_
  - `devops/kubernetes-core-devops/references/autoscaling-and-rollouts.md` — **Autoscaling & rollouts**: Scaling pods to load, and shipping new versions without an outage.
  - `devops/kubernetes-core-devops/references/debugging-and-troubleshooting.md` — **Debugging & troubleshooting**: The systematic path from "something's broken" to root cause, and what each failure state
  - `devops/kubernetes-core-devops/references/helm-kustomize-operators.md` — **Helm, Kustomize & operators**: Packaging Kubernetes manifests, GitOps delivery, and extending the API with your own
  - `devops/kubernetes-core-devops/references/rbac-and-pod-security.md` — **RBAC & pod security**: Who can do what to the API, and what a pod is allowed to do once it's running.
  - `devops/kubernetes-core-devops/references/services-networking-ingress.md` — **Services, networking, Ingress & Gateway**: How traffic reaches pods, how pods find each other, and how to lock the network down.
  - `devops/kubernetes-core-devops/references/storage-and-config.md` — **Storage & config**: How pods get persistent disk and configuration/secrets, safely.
  - `devops/kubernetes-core-devops/references/workloads-and-scheduling.md` — **Workloads & scheduling**: How to pick a workload kind, size pods correctly, and control where they land.

#### `scalability-cloud-native-patterns-devops`

Design and review systems that serve millions of concurrent users — the scalability and cloud-native patterns behind horizontal scaling, caching, queues, sharding, and resilience. Covers the scale cube, statelessness and the 12-factor app,…

_Topics — open only what you need:_
  - `devops/scalability-cloud-native-patterns-devops/references/async-messaging-queues.md` — **Async messaging & queues — semantics, idempotency, outbox, DLQ, backpressure**: A broker decouples producers from consumers in time: the producer returns as
  - `devops/scalability-cloud-native-patterns-devops/references/caching-strategies.md` — **Caching strategies — layers, patterns, invalidation, stampede, Redis/Valkey**: Caching trades freshness and complexity for latency and load relief. The
  - `devops/scalability-cloud-native-patterns-devops/references/database-scaling-sharding.md` — **Database scaling — replicas, pooling, partitioning, sharding**: The database is where scale stops being free. Compute is stateless and clones
  - `devops/scalability-cloud-native-patterns-devops/references/microservices-decomposition-cqrs.md` — **Microservices decomposition & CQRS — bounded contexts, strangler fig, sagas**: Splitting a monolith buys independent deployability and scaling at the price
  - `devops/scalability-cloud-native-patterns-devops/references/resilience-patterns.md` — **Resilience patterns — circuit breaker, bulkhead, retries, rate limiting, timeouts**: Failure at scale is not exceptional — it is the steady state. Networks

### Security & supply chain

#### `devsecops-pipeline-security-devops`

Wire vendor-neutral, shift-left security scanning into CI/CD as pipeline gates: SAST; DAST (OWASP ZAP, Nuclei); SCA (Trivy, Grype, Snyk, OWASP Dependency-Check, Dependabot/Renovate) with transitive-dependency reachability and VEX; secrets…

_Topics — open only what you need:_
  - `devops/devsecops-pipeline-security-devops/references/container-image-scanning.md` — **Container and image scanning**: Deep dive on: Trivy, Grype, and Clair for image/layer vulnerability scanning; base
  - `devops/devsecops-pipeline-security-devops/references/devsecops-program-and-threat-modeling.md` — **DevSecOps program: maturity models, threat modeling, risk-based gating, and security champions**: Deep dive on: choosing between OWASP DSOMM and OWASP SAMM (and where BSIMM fits),
  - `devops/devsecops-pipeline-security-devops/references/policy-as-code-and-ci-gates.md` — **Policy-as-code and CI gate design**: Deep dive on: OPA/Rego and Conftest, Kyverno, admission-time vs CI-time policy
  - `devops/devsecops-pipeline-security-devops/references/sast-dast-sca.md` — **SAST, DAST, and SCA — static code, running app, and dependency scanning**: Deep dive on: Semgrep, CodeQL/GitHub Advanced Security, SonarQube, Bandit, gosec
  - `devops/devsecops-pipeline-security-devops/references/secrets-and-iac-scanning.md` — **Secrets scanning and IaC scanning**: Deep dive on: Gitleaks, TruffleHog, detect-secrets, GitHub push protection, the
  - `devops/devsecops-pipeline-security-devops/references/supply-chain-slsa-sbom-signing.md` — **Software supply-chain integrity — SLSA, Sigstore/cosign, SBOM, and CI-runner hardening**: Deep dive on: SLSA v1.0 build levels and provenance, the Sigstore ecosystem

### Reliability (SRE)

#### `sre-slo-error-budgets-devops`

Turn SRE theory into running practice — define good SLIs, set SLOs, compute and enforce error budgets, and defend them with multi-window multi-burn-rate alerts. Covers the SLI menu per component, request- vs windows-based SLOs over…

_Topics — open only what you need:_
  - `devops/sre-slo-error-budgets-devops/references/burn-rate-alerting.md` — **Burn-rate alerting — multi-window multi-burn-rate, in full**: Raw error-rate alerts and error budgets don't compose: a threshold tuned for detection
  - `devops/sre-slo-error-budgets-devops/references/error-budget-policy.md` — **Error budgets — computing them and enforcing the policy**: An error budget is the maximum unreliability an SLO permits, treated as a resource that
  - `devops/sre-slo-error-budgets-devops/references/sli-slo-design.md` — **SLI & SLO design — choosing indicators, targets, and windows**: Everything downstream (budgets, alerts, policy, dashboards) is computed from the SLI,
  - `devops/sre-slo-error-budgets-devops/references/slo-tooling.md` — **SLO tooling — Prometheus/Sloth/Pyrra, OpenSLO, Nobl9, Grafana, Datadog, Cloud Monitoring**: The math is identical everywhere — good/valid ratio, error budget, multi-window
  - `devops/sre-slo-error-budgets-devops/references/toil-oncall-incident.md` — **Toil, on-call, and incident response — running the human side of SRE**: The error budget is a policy, not a machine — someone has to be paged when it burns fast,

### Automation & tooling

#### `devops-bash-automation-devops`

Write Bash that is safe to run unattended in production CI/CD and on servers — the universal glue that survives even in a declarative IaC world. Covers strict mode, quoting and [[ ]] vs [ ], trap ... EXIT/ERR cleanup, mktemp, structured…

_Topics — open only what you need:_
  - `devops/devops-bash-automation-devops/references/arg-parsing-and-structure.md` — **Arguments & script structure**: Turn a throwaway script into a maintainable CLI: flag parsing, functions, usage, and how
  - `devops/devops-bash-automation-devops/references/ci-glue-and-patterns.md` — **CI glue & production patterns**: The reusable patterns that make shell safe to run unattended in pipelines and on servers:
  - `devops/devops-bash-automation-devops/references/strict-mode-and-safety.md` — **Strict mode, quoting, traps & safety**: The safety model that makes a script fail loudly instead of corrupting state.
  - `devops/devops-bash-automation-devops/references/testing-linting-shellcheck-bats.md` — **Testing & linting — ShellCheck, shfmt, bats-core**: Bash bugs are overwhelmingly caught statically. Treat shell like real code: lint on every
  - `devops/devops-bash-automation-devops/references/text-processing-jq-awk-sed.md` — **Text processing — grep/sed/awk & jq/yq**: Turning command output and files into decisions. Reach for structured tools (jq/yq)

#### `devops-cli-toolbox-devops`

The senior operator's command-line toolbox for diagnosing live production fast — the "secret knowledge" of CLI power tools and one-liners. Covers modern CLI replacements (ripgrep, fd, bat, fzf, eza, jq/yq, delta, btop, ncdu, dust), deep…

_Topics — open only what you need:_
  - `devops/devops-cli-toolbox-devops/references/modern-cli-replacements.md` — **Modern CLI replacements**: Faster, friendlier drop-ins for the classic tools — they speed up interactive debugging.
  - `devops/devops-cli-toolbox-devops/references/network-debugging.md` — **Network debugging**: Answer "can this host reach that service, and if not, where does it break?" — layer by
  - `devops/devops-cli-toolbox-devops/references/oneliners-and-log-analysis.md` — **One-liners & log analysis**: Slicing logs and running safe batch operations — the pipelines you reach for constantly.
  - `devops/devops-cli-toolbox-devops/references/performance-and-ebpf-tracing.md` — **Performance & eBPF tracing**: Root-cause "the box is slow" with the USE method: for each resource (CPU, memory, disk,
  - `devops/devops-cli-toolbox-devops/references/ssh-tmux-productivity.md` — **SSH & tmux**: Reaching hosts through bastions, forwarding ports safely, and keeping long operations alive

### Culture & fundamentals

#### `devops-foundations-culture-devops`

Ground DevOps culture and delivery-performance questions in the canonical models: CALMS; the Three Ways; DORA's five delivery metrics, the reliability construct, and DORA Core Model capabilities; value-stream mapping (Theory of Constraints,…

_Topics — open only what you need:_
  - `devops/devops-foundations-culture-devops/references/culture-calms-three-ways.md` — **Culture — CALMS, the Three Ways, Conway's Law, and blameless practice**: Culture is the part of DevOps that resists a checklist, which is exactly why it needs
  - `devops/devops-foundations-culture-devops/references/dora-metrics-and-accelerate.md` — **DORA metrics and Accelerate — history, current definitions, and how to measure them**: DORA's metric set has changed shape four separate times since the original research
  - `devops/devops-foundations-culture-devops/references/foundational-books-guide.md` — **Foundational DevOps books — what each teaches and when to reach for it**: Eight books cover five genuinely different layers of the same problem: buy-in,
  - `devops/devops-foundations-culture-devops/references/platform-engineering-team-topologies.md` — **Platform engineering and Team Topologies — structuring teams for fast flow**: Team Topologies (Matthew Skelton and Manuel Pais, 2019) is the org-design layer of
  - `devops/devops-foundations-culture-devops/references/technical-fundamentals-map.md` — **Technical fundamentals map — production framing, not interview trivia**: 2,600+ questions and exercises spanning Linux, Jenkins, AWS, SRE, Prometheus,
  - `devops/devops-foundations-culture-devops/references/value-stream-mapping-lean.md` — **Value stream mapping and Lean — running the workshop, the math, and Theory of Constraints**: Value stream mapping (VSM) is how the First Way ("optimize the whole system") stops

### Real-time media bots

#### `google-meet-media-bot-devops`

Build programmatic Google Meet integrations two ways: the async Meet REST API and the real-time Meet Media API, a WebRTC client that peers with Google's SFU for sub-second audio and video. Covers OAuth scopes, Developer Preview enrollment,…

_Topics — open only what you need:_
  - `devops/google-meet-media-bot-devops/references/deployment-density-and-ops.md` — **Deployment density, fleet sizing, and operations**: The reason to endure the Media API's Developer Preview gating and WebRTC engineering
  - `devops/google-meet-media-bot-devops/references/meet-media-api-webrtc.md` — **Meet Media API: the WebRTC client**: The Meet Media API (Developer Preview, https://meet.googleapis.com/v2beta/)
  - `devops/google-meet-media-bot-devops/references/oauth-scopes-and-enrollment.md` — **OAuth scopes, auth model, and Developer Preview enrollment**: Getting Meet integrations into production is as much an authorization and enrollment
  - `devops/google-meet-media-bot-devops/references/rest-api-transcripts.md` — **REST API: transcripts & recordings (the no-bot path)**: The Meet REST API (GA, https://meet.googleapis.com/v2/) never joins the call.
  - `devops/google-meet-media-bot-devops/references/sdp-signaling-and-codecs.md` — **SDP signaling, DTLS-SRTP, and codecs**: The Meet Media API accepts a single SDP offer and returns an SDP answer via

#### `meeting-bot-orchestration-devops`

Operate and scale a fleet of real-time meeting bots as a control plane — the orchestration layer above per-platform join logic. Covers the single-job-per-container execution model, a Redis reliable queue, queue-depth autoscaling via KEDA's…

_Topics — open only what you need:_
  - `devops/meeting-bot-orchestration-devops/references/browser-sidecar-cdp.md` — **Browser sidecar + Chrome DevTools Protocol capture**: For platforms without a media API (Meet, Zoom web, Teams web) the bot drives the
  - `devops/meeting-bot-orchestration-devops/references/multicloud-terraform-deploy.md` — **12-factor multi-cloud Terraform deploy**: The worker image should not know which cloud it's running on. Every fact that
  - `devops/meeting-bot-orchestration-devops/references/redis-queue-and-autoscaling.md` — **Redis reliable queue & queue-depth autoscaling**: The naive queue — producer RPUSH, worker BRPOP — loses jobs. If a worker
  - `devops/meeting-bot-orchestration-devops/references/single-job-worker-model.md` — **Single-job worker model — one meeting per container**: The load-bearing rule of a meeting-bot fleet: a worker processes exactly one
  - `devops/meeting-bot-orchestration-devops/references/webhooks-and-ws-security.md` — **Webhook & realtime WebSocket security**: A bot fleet finishes work outside the request/response cycle that started it —

#### `teams-media-bot-devops`

Design, build, deploy, and cost-manage a Microsoft Teams application-hosted media bot that pulls raw audio/video frames from Teams calls using C#/.NET and the Microsoft.Graph.Communications.Calls.Media SDK. Covers Graph app registration and…

_Topics — open only what you need:_
  - `devops/teams-media-bot-devops/references/architecture-and-constraints.md` — **Architecture and constraints — why this bot looks the way it does**: Every hard requirement in this skill traces back to one sentence in Microsoft's docs:
  - `devops/teams-media-bot-devops/references/azure-hosting-aks-vmss.md` — **Azure hosting: AKS Windows node pools, VMSS, and the TCP 8445 MTLS media port**: This is the networking reference, and it starts with a correction to a claim you may
  - `devops/teams-media-bot-devops/references/codec-cpu-sizing-and-cost.md` — **Codec/CPU sizing and cost — per-core session math, egress mitigation, hybrid offload**: Two facts drive every capacity and cost decision in this stack: codec work is
  - `devops/teams-media-bot-devops/references/dotnet-media-stack.md` — **The .NET media stack — SDK objects, MediaPlatformSettings, raw frames**: Everything here builds on the Microsoft.Graph.Communications.Calls.Media NuGet
  - `devops/teams-media-bot-devops/references/graph-calling-permissions.md` — **Graph registration, permissions, and the compliance-recording policy chain**: A calling/meeting bot is a normal Teams bot plus three extra layers most messaging-bot

#### `zoom-meeting-bot-devops`

Build and operate Zoom meeting bots that capture live audio/video two ways: the headless C++ Meeting SDK for Linux that joins as a participant and receives raw PCM/I420 via onMixedAudioRawDataReceived / onOneWayAudioRawDataReceived, and…

_Topics — open only what you need:_
  - `devops/zoom-meeting-bot-devops/references/auth-obf-zak-oauth.md` — **OAuth, OBF, and ZAK — the full authentication lifecycle**: There are four different tokens in play for a Zoom Meeting SDK bot, and conflating
  - `devops/zoom-meeting-bot-devops/references/error-codes-and-reliability.md` — **Error codes, eviction, and reliability**: Two completely separate error surfaces exist and reading the wrong table for your SDK
  - `devops/zoom-meeting-bot-devops/references/headless-linux-docker.md` — **Headless Linux container — Dockerfile, build, and the virtual A/V stack**: The bot is a real Zoom desktop client compiled for Linux with no display attached. Every
  - `devops/zoom-meeting-bot-devops/references/raw-media-capture-ffmpeg.md` — **Raw media capture — privilege, callbacks, and the FFmpeg muxing pipeline**: Getting raw PCM/I420 out of the SDK is three separate problems stacked on top of each
  - `devops/zoom-meeting-bot-devops/references/rtms-websocket-streaming.md` — **RTMS — webhook, two-phase WebSocket handshake, and the full protocol enums**: RTMS is a two-phase WebSocket protocol: a signaling socket (auth, control,

### Other clouds

#### `utho-sovereign-cloud-devops`

Automate the Utho sovereign cloud — India-based, DPDP/CERT-In-aligned, ~60% cheaper than hyperscalers, 99.99% SLA, NVIDIA H200/H100/A100/L40S GPUs and bare metal — end-to-end. Covers the uthoctl CLI, the utho-go SDK and REST API at…

_Topics — open only what you need:_
  - `devops/utho-sovereign-cloud-devops/references/cli-sdk-pat-auth.md` — **uthoctl CLI, utho-go SDK, PAT auth, and raw REST**: Everything here is anchored to github.com/uthoplatforms/utho-cli and
  - `devops/utho-sovereign-cloud-devops/references/loadbalancer-ingress.md` — **Native LoadBalancer + NGINX Ingress on UKC**: Anchored to github.com/uthoplatforms/examples (README.md,
  - `devops/utho-sovereign-cloud-devops/references/multicloud-integration.md` — **Utho in a multi-cloud AWS/GCP/Utho pipeline**: This file is synthesis, not a single-repo citation dump like the other three — it
  - `devops/utho-sovereign-cloud-devops/references/terraform-provider-utho.md` — **terraform-provider-utho — HCL resources, data sources, state & CI**: Anchored to github.com/uthoplatforms/terraform-provider-utho (docs/, examples/,
  - `devops/utho-sovereign-cloud-devops/references/ukc-kubernetes-openebs.md` — **UKC — provisioning, node pools, and OpenEBS storage classes**: Anchored to github.com/uthoplatforms/utho-go (utho/kubernetes.go),

---

_Generated by `scripts/sync-skills.mjs` on 2026-12-16,
from the folders bundled in this package (`--from-package`). Run it without the flag on a machine that has the skills to refresh them._
