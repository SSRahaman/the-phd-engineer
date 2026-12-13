# Deployment & security

## Client modes (same API everywhere)

- **CloudClient** — managed Chroma Cloud (AWS/GCP), SOC 2 Type II; auth via the
  `x-chroma-token` header.
- **HttpClient** — talk to a remote self-hosted server (`host`, `port`).
- **PersistentClient** — embedded, on-disk (SQLite + HNSW under a path).
- **EphemeralClient** — in-memory, non-durable (tests, notebooks).

## Security: built-in auth was REMOVED (v1.0.0) → zero-trust at the network layer

Pre-v1.0 Chroma had a brittle app-level auth system (nested Python providers via
`CHROMA_SERVER_AUTHN_PROVIDER` etc.). **v1.0.0 deprecated and removed built-in
auth/authz from the open-source server.** OSS Chroma therefore has **no application
authentication** — you must secure it at the infrastructure layer:

- **Reverse proxy / API gateway** (NGINX, HAProxy, cloud gateways) in front, doing
  **JWT validation, rate limiting, and basic auth** before forwarding sanitized
  traffic to Chroma's HTTP port.
- **Network isolation** — deploy into a private **VPC**; restrict with security
  groups / VPN / VPC peering; **no public ingress**.
- **mTLS** — internal CA + trust-all TLS certs to give microservices↔cluster
  cryptographic identity.
- **Chroma Cloud** enforces this natively (`x-chroma-token`, SOC 2). Manage
  credentials with the **Chroma CLI**: `chroma login` (browser OAuth → profile in
  `~/.chroma/credentials`); switch contexts with `chroma profile use` in CI/CD.

**Never** expose a raw Chroma port to the internet with no proxy.

## S3 Sync (bucket-driven ingestion, Cloud)

Automated ingestion from Amazon S3:
- **Direct Mode** — S3 Event Notifications (`s3:ObjectCreated:*`) → SQS → every
  uploaded file triggers immediate ingestion + indexing.
- **Metadata Mode** — indexing fires only when a `.meta.json` sidecar is uploaded,
  giving control over document ids, chunking strategy, and custom metadata before
  embedding.
- **Multi-tenant buckets** — `path_prefix` routing (`/tenant-a/` vs `/tenant-b/`)
  safely maps one org bucket to isolated collections without cross-contamination.

## Infrastructure as Code

- **Docker (single node):** map `/data` to the host so SQLite + HNSW survive
  restarts.
  ```bash
  docker run -v ./chroma-data:/data -p 8000:8000 chromadb/chroma
  ```
- **Observability:** run alongside an **OpenTelemetry Collector** + Zipkin/Honeycomb;
  set `CHROMA_OPEN_TELEMETRY__ENDPOINT` and `CHROMA_OPEN_TELEMETRY__SERVICE_NAME` to
  trace gRPC/HTTP requests and find bottlenecked vector calculations.
- **Cloud VMs (validated templates):**
  | Cloud | Tool | Min sizing | Network |
  |---|---|---|---|
  | AWS | CloudFormation | `t3.small`, 24 GB EBS, Amazon Linux 2 | Security Group: ports 22 (SSH) + 8000 (HTTP) |
  | GCP | Terraform | `e2-medium` (free `e2-micro` lacks RAM) | service account w/ Compute+Storage Admin, `GOOGLE_APPLICATION_CREDENTIALS` |
  | Azure | Terraform | `Standard_B1s` | dedicated Resource Group, VNet `10.0.0.0/16`, subnet |
- **HA / distributed:** Kubernetes via Helm (`amikos-tech/chromadb-chart`), across
  multiple AZs, with PVCs for persistence.

## Topic-wise official reference URLs

- Server environment variables — https://docs.trychroma.com/reference/server-env-vars
- Migration (v1.0.0 + auth overhaul) — https://docs.trychroma.com/docs/overview/migration
- Docker deploy — https://docs.trychroma.com/guides/deploy/docker
- AWS / GCP / Azure — https://docs.trychroma.com/guides/deploy/aws · /gcp · /azure
- Kubernetes Helm chart — https://github.com/amikos-tech/chromadb-chart
- S3 Sync — https://docs.trychroma.com/cloud/sync/s3
- CLI login / profiles — https://docs.trychroma.com/docs/cli/login · https://docs.trychroma.com/docs/cli/profile
