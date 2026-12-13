# Networking, secrets, and invoker IAM for Cloud Run

Cloud Run's networking model has two independent axes that get conflated
constantly: **ingress** (where inbound traffic is allowed to originate from)
and **IAM** (which identities are allowed to call, once traffic arrives).
Egress is a third, separate axis (how outbound calls from your container reach
a VPC). Get all three right independently — they don't imply each other.

## Table of contents

- [Direct VPC egress vs Serverless VPC Access connector](#direct-vpc-egress-vs-serverless-vpc-access-connector)
- [Ingress controls](#ingress-controls)
- [Invoker IAM — service-to-service auth](#invoker-iam--service-to-service-auth)
- [Secret Manager — env vars vs mounted volumes](#secret-manager--env-vars-vs-mounted-volumes)
- [Cloud SQL connections](#cloud-sql-connections)
- [Custom domains](#custom-domains)
- [Gotchas](#gotchas)
- [Sources](#sources)

## Direct VPC egress vs Serverless VPC Access connector

Both mechanisms answer the same question — "how does my Cloud Run
container reach resources inside a VPC (a private Cloud SQL IP, an internal
load balancer, an on-prem host over VPN/Interconnect)?" — with very different
operational characteristics:

| | Direct VPC egress | Serverless VPC Access connector |
|---|---|---|
| Extra hop | None — the revision attaches straight to the subnet | Yes — traffic proxies through connector VMs |
| Throughput | ~2x the connector, up to 1 GB/s per instance | Lower, extra-hop-limited |
| Compute cost | None — network egress billing only, scales to zero | Yes — connector instances bill as Compute Engine VMs even when idle |
| IP consumption | Higher — each instance can consume subnet IPs, especially during rapid burst scaling | Lower — shared pool of pre-warmed connector VMs |
| Firewall/network-tag granularity | Per-revision network tags | Shared connector identity — less granular |
| Flow Logs / Firewall Rules Logging | Included | Included (shows the connector's own instance name) |
| Cloud NAT | Supported | Supported |
| Launch stage | GA | GA (still fully supported, not deprecated) |
| Current recommendation | **Default choice for new work** | Reach for it when you specifically need its IP/scaling tradeoffs |

```bash
# Direct VPC egress — Cloud Run services
gcloud run deploy api --image=IMAGE \
  --network=default --subnet=default \
  --vpc-egress=private-ranges-only   # or all-traffic

# Direct VPC egress — Cloud Run jobs (identical flag surface)
gcloud run jobs deploy nightly-etl --image=IMAGE \
  --network=default --subnet=default --vpc-egress=all-traffic

# Serverless VPC Access connector — the older/alternate path
gcloud run deploy api --image=IMAGE \
  --vpc-connector=my-connector --vpc-egress=private-ranges-only
```

`--vpc-egress` values (as reported by the installed CLI, `gcloud run deploy
--help`):

- **`private-ranges-only`** (default) — only traffic to RFC 1918 private
  ranges and Private Google Access ranges goes through the VPC path; public
  internet traffic still exits directly. This is the common choice — it keeps
  your default internet egress path (and its throughput) intact while still
  reaching internal resources.
- **`all-traffic`** — every outbound packet, public or private, routes through
  the VPC. Use this when you need all egress to cross your VPC firewall rules,
  or when you want a stable, NAT-assigned static egress IP for allowlisting on
  a third-party API.
- **`all`** — a deprecated alias for `all-traffic`; the CLI still accepts it
  but flags it as deprecated. Use `all-traffic` in new code.

**Cloud Run functions use a differently-named flag** on `gcloud functions
deploy`: `--direct-vpc-egress=private-ranges-only|all` (note: no
`all-traffic` alias documented on this specific command as of the verified
CLI) plus `--egress-settings=EGRESS_SETTINGS` (default `private-ranges-only`)
for the connector-based path via `--vpc-connector`. Don't assume flag-name
parity between `gcloud run deploy` and `gcloud functions deploy` just because
they configure the same underlying behavior — verify per-command with
`--help` before scripting either.

Shared VPC (a host project owning the VPC, service projects attaching to it)
works with both mechanisms — reference the host project's network/subnet by
its full path (`projects/HOST_PROJECT/global/networks/NETWORK`) rather than a
bare name when the VPC lives outside the deploying project.

## Ingress controls

```bash
gcloud run deploy api --image=IMAGE --ingress=internal-and-cloud-load-balancing
```

| `--ingress` value | Meaning |
|---|---|
| `all` (default) | Every inbound source is allowed — the public internet reaches `*.run.app` directly. |
| `internal` | Only VPC networks in the same project or the same VPC Service Controls perimeter, plus Pub/Sub subscriptions and Eventarc events from the same project/perimeter. Everything else is rejected. |
| `internal-and-cloud-load-balancing` | Adds one more allowed path on top of `internal`: requests arriving via Google Cloud Load Balancing. Direct requests to the `*.run.app` URL are still blocked — only traffic that actually passed through your external Application Load Balancer (and therefore through Cloud Armor, your SSL cert, your URL map) gets through. |

Ingress is **orthogonal** to `--allow-unauthenticated`/`--no-allow-unauthenticated`:
ingress decides *where a request is allowed to originate*, the
allow-unauthenticated flag decides *whether IAM identity is checked once it
arrives*. A service can be `--ingress=all --no-allow-unauthenticated` (publicly
reachable network-wise, but every caller still needs a valid IAM-backed ID
token) just as easily as `--ingress=internal --allow-unauthenticated`
(network-restricted, but no per-caller identity check within that restricted
network). Cloud Run also supports **IAP** directly on a service (`--iap` /
`--no-iap`) as a third option: a managed OAuth-backed sign-in gate in front of
the service, distinct from both ingress and invoker IAM.

Without `internal-and-cloud-load-balancing`, anyone who discovers or guesses
your `*.run.app` default URL can bypass your external load balancer entirely —
along with whatever Cloud Armor WAF rules, custom SSL certs, and URL-map-based
routing you thought were in front of the service.

## Invoker IAM — service-to-service auth

```bash
# Grant the calling service's identity permission to invoke the target
gcloud run services add-iam-policy-binding backend \
  --region=us-central1 \
  --member="serviceAccount:frontend-sa@PROJECT.iam.gserviceaccount.com" \
  --role="roles/run.invoker"

# Jobs use the same role on a different resource type
gcloud run jobs add-iam-policy-binding nightly-etl \
  --member="serviceAccount:scheduler-sa@PROJECT.iam.gserviceaccount.com" \
  --role="roles/run.invoker"
```

`roles/run.invoker` is the single permission that governs "can this identity
call this service/job." The caller needs a Google-signed OIDC **ID token**
(not an OAuth access token) with an `aud` (audience) claim matching the target
service's URL:

```bash
# Fetch an ID token from the metadata server (works inside any GCP compute product
# running as a service account — Cloud Run, GCE, GKE)
curl -H "Metadata-Flavor: Google" \
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=https://backend-HASH.run.app"
```

```python
# Or via a client library — google-auth handles token fetch/refresh for you
import google.auth.transport.requests
import google.oauth2.id_token

audience = "https://backend-HASH.run.app"
auth_req = google.auth.transport.requests.Request()
id_token = google.oauth2.id_token.fetch_id_token(auth_req, audience)

headers = {"Authorization": f"Bearer {id_token}"}
```

Send the token as `Authorization: Bearer ID_TOKEN`, or as
`X-Serverless-Authorization: Bearer ID_TOKEN` if `Authorization` is already
occupied by something else in the request path (e.g., a downstream API's own
bearer scheme). **If both headers are present, only
`X-Serverless-Authorization` is checked** — a common source of confusing
403s when a service sits behind IAP or another authenticating proxy that
already injects its own `Authorization` header. Custom domains are **not**
currently supported as the `aud` value — the audience must be the service's
own `*.run.app` URL (or a configured custom audience via
`--add-custom-audiences`), even if you only ever call it through a mapped
domain.

## Secret Manager — env vars vs mounted volumes

```bash
# Env var, pinned to a specific version — recommended for env vars specifically
gcloud run deploy api --image=IMAGE \
  --set-secrets=DB_PASSWORD=db-password:2

# Mounted volume, pointing at "latest" — fine here, because volumes DO live-refresh
gcloud run deploy api --image=IMAGE \
  --set-secrets=/etc/secrets/api-key=api-key:latest

# Update one secret without touching any others already configured
gcloud run services update api --update-secrets=DB_PASSWORD=db-password:3
```

The env-var form (`ENV_VAR=SECRET:VERSION`) and the volume form
(`/mount/path=SECRET:VERSION`, path must start with `/`) are distinguished
purely by whether the left-hand side looks like an env var name or an absolute
path — combine both in one comma-separated `--set-secrets` invocation freely.

- **IAM**: the revision's runtime service account needs
  `roles/secretmanager.secretAccessor` on the secret (scope to the specific
  secret in production, not the whole project).
- **Versioning matters differently per delivery mechanism.** An env-var secret
  is resolved **once, at instance startup** — pointing it at `:latest` doesn't
  mean "always fresh," it means "whatever was latest when this instance
  booted," which silently diverges across instances started at different
  times and never updates without a new revision. Pin env vars to an explicit
  numeric version and roll the version forward deliberately via a new
  revision. A **volume-mounted** secret at `:latest`, by contrast, is
  periodically refreshed on disk without requiring a new revision — appropriate
  when you actually want live rotation.
- **Startup-failure vs runtime-failure.** If an env-var secret can't be
  resolved, the instance fails to start at all — a loud, visible failure. If a
  volume-mounted secret reference is bad, there's no startup-time check; the
  failure only surfaces the first time the container tries to open the file —
  a quieter, deferred failure mode worth testing for explicitly rather than
  assuming "it deployed, so the secret must be fine."
- Any change to secret configuration (add, remove, version bump) creates a new
  revision automatically.

## Cloud SQL connections

```bash
gcloud run deploy api --image=IMAGE \
  --add-cloudsql-instances=PROJECT:REGION:INSTANCE \
  --set-env-vars=DB_SOCKET=/cloudsql/PROJECT:REGION:INSTANCE
```

Cloud Run mounts the Cloud SQL Auth Proxy socket automatically at
`/cloudsql/INSTANCE_CONNECTION_NAME` when `--add-cloudsql-instances` is set —
connect over that Unix socket rather than a TCP host/port, and grant the
runtime service account `roles/cloudsql.client`. This path works independently
of Direct VPC egress/VPC connector configuration (it's a separate, dedicated
mechanism), though Direct VPC egress is also a valid way to reach a Cloud SQL
private IP directly if you'd rather not use the proxy socket.

## Custom domains

```bash
gcloud beta run domain-mappings create --service=api --domain=api.example.com --region=us-central1
```

Domain mappings are still `gcloud beta` as of this verification — confirm
current launch stage before depending on them for anything that can't tolerate
a beta-surface API change. For most production setups fronting Cloud Run with
a full-featured external Application Load Balancer (custom SSL policies, Cloud
Armor, multiple backends) is the more common pattern than a direct domain
mapping; pair that with `--ingress=internal-and-cloud-load-balancing` so the
`*.run.app` URL can't be used to route around the load balancer.

## Gotchas

- **`--ingress=all` plus a load balancer in front, without
  `internal-and-cloud-load-balancing`.** The default `*.run.app` URL remains
  fully public and bypasses every protection the load balancer was supposed to
  provide (Cloud Armor, custom certs, URL-map routing) — set ingress to
  `internal-and-cloud-load-balancing` the moment a load balancer is meant to be
  the *only* path in.
- **Assuming `--allow-unauthenticated` and `--ingress=all` are the same
  setting.** They're independent; a service can (and often should) be
  network-open but identity-gated, or network-restricted but identity-open,
  depending on the requirement.
- **`Authorization` header collision behind a proxy.** If something upstream
  (IAP, an API gateway) already sets `Authorization`, your own
  service-to-service ID token needs to go in `X-Serverless-Authorization`
  instead — Cloud Run only checks the latter when both are present.
  Non-obvious until you've hit the resulting 403 once.
- **Pointing an env-var secret at `:latest`.** Silent staleness across
  instances, and no visible signal that rotation "worked" — pin env-var secret
  versions and bump them via deploy; use volume mounts for anything that
  genuinely needs live rotation.
- **Direct VPC egress IP exhaustion on a small subnet under burst scaling.**
  Because each instance can consume subnet IP space (more so than the
  connector's fixed VM pool), a service that scales aggressively from zero on
  a narrow `/28`-class subnet can hit IP exhaustion in a way a connector-based
  setup wouldn't — size the subnet for your real burst concurrency, not just
  steady-state instance count.
- **Custom domains as the `aud` claim.** Not supported for invoker-IAM ID
  tokens — always target the `*.run.app` URL (or a registered custom audience)
  as the audience, never the mapped domain, or token verification fails with a
  confusing audience-mismatch error.

## Sources

- [Compare Direct VPC egress and VPC connectors](https://docs.cloud.google.com/run/docs/configuring/connecting-vpc)
- [Direct VPC with a VPC network](https://docs.cloud.google.com/run/docs/configuring/vpc-direct-vpc)
- [Direct VPC egress with a Shared VPC network](https://docs.cloud.google.com/run/docs/configuring/shared-vpc-direct-vpc)
- [Configure Direct VPC egress for 2nd gen functions](https://docs.cloud.google.com/functions/docs/running/direct-vpc)
- [Restrict network ingress for Cloud Run services](https://docs.cloud.google.com/run/docs/securing/ingress)
- [Service-to-service authentication](https://docs.cloud.google.com/run/docs/authenticating/service-to-service)
- [Using secrets](https://docs.cloud.google.com/run/docs/configuring/services/secrets)
- [Connect to Cloud SQL](https://docs.cloud.google.com/sql/docs/mysql/connect-run)
- `gcloud run deploy --help`, `gcloud functions deploy --help` — verified against installed SDK 575.0.0
