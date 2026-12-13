# Load balancing: MIGs, external/internal ALBs, Cloud Armor, Cloud CDN

## Table of contents

- [The scheme decides everything](#the-scheme-decides-everything)
- [Instance templates and managed instance groups](#instance-templates-and-managed-instance-groups)
- [MIG autoscaling](#mig-autoscaling)
- [MIG autohealing](#mig-autohealing)
- [Building a global external Application Load Balancer](#building-a-global-external-application-load-balancer)
- [Classic (EXTERNAL) vs modern (EXTERNAL_MANAGED) and migrating](#classic-external-vs-modern-external_managed-and-migrating)
- [Serverless NEGs](#serverless-negs)
- [Cloud Armor](#cloud-armor)
- [Cloud CDN](#cloud-cdn)
- [Internal load balancing](#internal-load-balancing)
- [IAP on the load balancer vs IAP TCP forwarding](#iap-on-the-load-balancer-vs-iap-tcp-forwarding)
- [Gotchas](#gotchas)

## The scheme decides everything

Every backend service and forwarding rule carries a `--load-balancing-scheme`. This
single flag determines which load balancer product you're actually building and which
other flags are even legal. Verified enum (`gcloud compute backend-services create
--help`, SDK 575.0.0):

| Scheme | What it builds |
|---|---|
| `EXTERNAL` | Classic Application Load Balancer, external passthrough Network Load Balancer, or global external proxy Network Load Balancer (GFE-based). Default if you omit the flag. |
| `EXTERNAL_MANAGED` | The modern, **Envoy-based** global **and** regional external Application Load Balancer, and regional external proxy Network Load Balancer. Prefer this for new HTTP(S) builds. |
| `INTERNAL` | Internal passthrough Network Load Balancer. |
| `INTERNAL_MANAGED` | Internal Application Load Balancer / internal proxy Network Load Balancer (Envoy-based, needs a regional proxy-only subnet). |
| `INTERNAL_SELF_MANAGED` | Traffic Director (client-side/service-mesh load balancing). |

The scheme must agree across **every** resource in the chain — health check
region-ness, backend service, URL map, target proxy, forwarding rule. Mismatch (e.g.
an `EXTERNAL` backend service under an `EXTERNAL_MANAGED` forwarding rule) fails at
forwarding-rule creation, not earlier — plan the scheme first, then build the chain.

## Instance templates and managed instance groups

A MIG is defined by an immutable **instance template** (same metadata/service-account/
shielded-VM story as `references/startup-scripts-and-images.md`, just reusable):

```bash
gcloud compute instance-templates create web-tmpl-v3 \
  --machine-type=e2-standard-4 \
  --image-family=web-golden --image-project=my-project \
  --network=prod-vpc --subnet=prod-use1 \
  --service-account=web-vm@my-project.iam.gserviceaccount.com \
  --scopes=cloud-platform \
  --tags=http-server \
  --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
  --no-address

gcloud compute instance-groups managed create web-mig \
  --region=us-east1 \
  --size=3 \
  --template=web-tmpl-v3 \
  --target-distribution-shape=EVEN

gcloud compute instance-groups managed set-named-ports web-mig \
  --region=us-east1 --named-ports=http:80
```

`set-named-ports` is not automatic — a backend service references a MIG by
**named port**, not raw port number, and without this step the backend service has
nowhere defined to send traffic. `--no-address` on the template keeps VMs private
(reach them via IAP, see `references/secure-access-iap.md`); the LB, not the VM, is
the public entry point.

## MIG autoscaling

```bash
gcloud compute instance-groups managed set-autoscaling web-mig \
  --region=us-east1 \
  --min-num-replicas=3 --max-num-replicas=20 \
  --target-cpu-utilization=0.6 \
  --cool-down-period=60
```

Besides `--target-cpu-utilization`, `set-autoscaling` supports
`--scale-based-on-load-balancing` (`--target-load-balancing-utilization`, scales on
the LB's own serving-capacity signal — often a better fit than CPU for I/O-bound web
tiers), `--custom-metric-utilization` (Cloud Monitoring custom/Stackdriver metrics),
and `--set-schedule` (predictive scaling for known traffic patterns, e.g. a daily
batch window). `--mode` can be set to `only-scale-out` during a risky rollout window
to prevent the autoscaler from also scaling in.

## MIG autohealing

Autohealing recreates instances that fail an application-level health check —
independent from, but analogous to, the load balancer's own health check:

```bash
gcloud compute health-checks create http web-autoheal-hc \
  --port=80 --request-path=/healthz \
  --check-interval=10 --timeout=5 \
  --healthy-threshold=2 --unhealthy-threshold=3

gcloud compute instance-groups managed update web-mig \
  --region=us-east1 \
  --health-check=web-autoheal-hc \
  --initial-delay=120 \
  --action-on-vm-failed-health-check=repair
```

`--initial-delay` is the grace period (seconds) during which failed checks are
ignored — set it to comfortably cover your slowest cold start, or a MIG will loop
recreating VMs that just need more boot time. `--action-on-vm-failed-health-check`
defaults to `default-action`; set it to `repair` explicitly for autohealing, or
`do-nothing` to alert without auto-recreating. Remove autohealing with
`--clear-autohealing` on `update`.

## Building a global external Application Load Balancer

Full chain, `EXTERNAL_MANAGED` scheme, HTTP first (HTTPS below):

```bash
# 1. Health check (the LB's own, distinct from the MIG's autohealing check above —
#    they can point at the same endpoint, but are separate resources)
gcloud compute health-checks create http web-lb-hc \
  --port=80 --request-path=/healthz --global

# 2. Backend service
gcloud compute backend-services create web-backend \
  --load-balancing-scheme=EXTERNAL_MANAGED \
  --protocol=HTTP --port-name=http \
  --health-checks=web-lb-hc --global

gcloud compute backend-services add-backend web-backend \
  --instance-group=web-mig --instance-group-region=us-east1 \
  --balancing-mode=UTILIZATION --max-utilization=0.8 --global

# 3. URL map
gcloud compute url-maps create web-urlmap --default-service=web-backend

# 4. Target HTTP proxy
gcloud compute target-http-proxies create web-http-proxy --url-map=web-urlmap

# 5. Reserve a global static IP, then the global forwarding rule
gcloud compute addresses create web-lb-ip --global

gcloud compute forwarding-rules create web-fwd-rule \
  --load-balancing-scheme=EXTERNAL_MANAGED --global \
  --address=web-lb-ip \
  --target-http-proxy=web-http-proxy \
  --ports=80
```

For HTTPS, swap steps 4–5 for a Google-managed certificate and `target-https-proxies`:

```bash
gcloud compute ssl-certificates create web-cert \
  --domains=app.example.com --global

gcloud compute target-https-proxies create web-https-proxy \
  --url-map=web-urlmap --ssl-certificates=web-cert --global

gcloud compute forwarding-rules create web-fwd-rule-https \
  --load-balancing-scheme=EXTERNAL_MANAGED --global \
  --address=web-lb-ip \
  --target-https-proxy=web-https-proxy \
  --ports=443
```

A Google-managed SSL certificate provisions and renews automatically once DNS for the
domain points at the reserved IP — no cert rotation job to run. `--certificate-map`
(Certificate Manager) is the alternative for many-domain/wildcard scenarios.

## Classic (EXTERNAL) vs modern (EXTERNAL_MANAGED) and migrating

The classic Application Load Balancer (`EXTERNAL`) uses Google Front Ends directly;
the modern global/regional external Application Load Balancer (`EXTERNAL_MANAGED`)
runs on **Envoy**, unlocking richer traffic management (weighted traffic splitting,
header-based routing, request mirroring). Migrating an existing classic setup:

```bash
gcloud compute backend-services update web-backend \
  --load-balancing-scheme=EXTERNAL_MANAGED --global
```

Google provides a **90-day rollback window** back to classic infrastructure after
switching the scheme, as a safety net. Expect a possible **increase in backend
connection count / memory use** post-migration, especially over HTTP/1.1 — Envoy's
connection-handling model differs from the classic GFE path — so watch backend memory
after migrating and consider HTTP/2 to the backend if that's a problem. An `EXTERNAL`
backend service cannot attach to an `EXTERNAL_MANAGED` forwarding rule (or vice
versa) — migrate the backend service's scheme before touching the forwarding rule.

## Serverless NEGs

A serverless NEG makes a Cloud Run service, App Engine service, Cloud Run functions
(formerly Cloud Functions), or API Gateway a backend behind the same load balancer
stack — no VMs involved:

```bash
gcloud compute network-endpoint-groups create web-run-neg \
  --region=us-east1 \
  --network-endpoint-type=SERVERLESS \
  --cloud-run-service=web-frontend

gcloud compute backend-services create web-run-backend \
  --load-balancing-scheme=EXTERNAL_MANAGED --global

gcloud compute backend-services add-backend web-run-backend \
  --global --network-endpoint-group=web-run-neg \
  --network-endpoint-group-region=us-east1
```

Cloud Armor and Cloud CDN both attach to a serverless-NEG backend service exactly like
a MIG-backed one. **Cloud CDN and IAP cannot both be enabled on the same backend
service** — if the serverless backend needs IAP-gated access, drop CDN on that
backend or split static vs dynamic paths across two backend services in the URL map.

## Cloud Armor

Three policy types (`gcloud compute security-policies create --type=...`, verified
via `--help`):

| Type | Attaches to | Use for |
|---|---|---|
| `CLOUD_ARMOR` (default) | Backend services (MIG, NEG, serverless NEG) | WAF rules, IP allow/deny, rate limiting on real backend traffic. |
| `CLOUD_ARMOR_EDGE` | Cloud CDN-enabled backend services and Cloud Storage backend buckets | Access control on cached/edge content. |
| `CLOUD_ARMOR_NETWORK` | Network edge (via network firewall policy attachment) | L3/L4 filtering at Google's network edge, before it costs any VM/host resources — for high-volume volumetric abuse. |

```bash
gcloud compute security-policies create waf-policy --type=CLOUD_ARMOR

# Preconfigured WAF rule (OWASP-style rule groups Google curates and updates)
gcloud compute security-policies rules create 1000 \
  --security-policy=waf-policy \
  --expression="evaluatePreconfiguredWaf('sqli-stable')" \
  --action=deny-403 --description="Block SQLi"

# Geo block
gcloud compute security-policies rules create 1100 \
  --security-policy=waf-policy \
  --expression="origin.region_code == 'KP'" \
  --action=deny-403

# Rate limiting
gcloud compute security-policies rules create 1200 \
  --security-policy=waf-policy \
  --src-ip-ranges="*" \
  --action=rate-based-ban \
  --rate-limit-threshold-count=100 --rate-limit-threshold-interval-sec=60 \
  --ban-duration-sec=300 \
  --conform-action=allow --exceed-action=deny-429

# Attach to the backend service
gcloud compute backend-services update web-backend \
  --security-policy=waf-policy --global

# Adaptive Protection — L7 DDoS anomaly detection, ML-based
gcloud compute security-policies update waf-policy \
  --enable-layer7-ddos-defense
```

Preconfigured WAF rule groups (`evaluatePreconfiguredWaf('RULESET-stable')`) cover
common classes (`sqli`, `xss`, `lfi`, `rfi`, `rce`, `scannerdetection`, `protocolattack`,
`sessionfixation`, `php`) — start with these before hand-writing CEL expressions.
`evaluatePreconfiguredExpr` is the older function name for the same idea; prefer
`evaluatePreconfiguredWaf` going forward and confirm current ruleset names against
`docs.cloud.google.com/armor` since Google revises rule signatures over time.

## Cloud CDN

```bash
gcloud compute backend-services update web-backend \
  --enable-cdn --cache-mode=CACHE_ALL_STATIC --global
```

`--cache-mode` options: `CACHE_ALL_STATIC` (cache static content by extension/
content-type heuristics — the common default), `USE_ORIGIN_HEADERS` (respect only
origin `Cache-Control`), `FORCE_CACHE_ALL` (cache everything regardless of headers —
dangerous unless you fully control what's behind this backend). Pair with signed URLs
(`gcloud compute backend-services update --signed-url-key-name=...`) for
access-controlled cached content, and remember the IAP-incompatibility gotcha above.

## Internal load balancing

`INTERNAL` (passthrough NLB, TCP/UDP only, no proxy-only subnet needed) vs
`INTERNAL_MANAGED` (internal Application Load Balancer, HTTP(S)-aware, Envoy-based,
**requires** a `REGIONAL_MANAGED_PROXY` proxy-only subnet in the same region — see
`references/vpc-firewall-design.md`). Reach for `INTERNAL_MANAGED` whenever you need
L7 features (path-based routing, header manipulation) between internal services;
reach for plain `INTERNAL` for a simple internal TCP/UDP VIP in front of a MIG.

## IAP on the load balancer vs IAP TCP forwarding

Easy to conflate — same brand, two different mechanisms:

- **IAP on a backend service** (`--iap=enabled,oauth2-client-id=...,oauth2-client-secret=...`
  on `gcloud compute backend-services create/update`) gates **web requests** through
  the load balancer behind a Google-identity sign-in — it's an authentication front
  door for an HTTP(S) app.
- **IAP TCP forwarding** (`gcloud compute start-iap-tunnel`) tunnels raw **TCP**
  (SSH, RDP, a DB port) directly to a VM's internal IP, with no load balancer
  involved at all.

They share IAM concepts but are configured on entirely different resources. See
`references/secure-access-iap.md` for the TCP-forwarding side.

## Gotchas

- **Scheme mismatch anywhere in the chain.** Decide `EXTERNAL` vs `EXTERNAL_MANAGED`
  before creating anything; retrofitting means updating the backend service's scheme
  first, forwarding rule second.
- **No named port set on the MIG.** Silent "backend has no capacity" style failures —
  always run `set-named-ports` right after MIG creation.
- **Missing health-check firewall rule.** See `references/vpc-firewall-design.md` —
  `35.191.0.0/16,130.211.0.0/22` must be allowed to the backend port.
- **Cloud CDN + IAP on one backend service.** Mutually exclusive; split the backend.
  Cloud CDN + Cloud Armor is fine and common.
- **Ephemeral IP on the forwarding rule.** Reserve a global static IP first
  (`compute addresses create --global`) so DNS and any managed certificate stay
  stable across LB rebuilds.
- **Regional Envoy-based LB with no proxy-only subnet in that region.** Forwarding
  rule creation fails until one exists.
- **Autoscaling on CPU alone for an I/O-bound service.** A web tier that's blocked on
  upstream latency, not CPU, won't trigger CPU-based autoscaling until it's already
  falling over — consider `--scale-based-on-load-balancing` or a custom metric.
- **Autohealing `--initial-delay` too short.** A MIG will loop-recreate VMs whose
  application just needs more time to start; size the delay to your real cold-start
  time, not a guess.

## Sources

- [Application Load Balancer overview](https://docs.cloud.google.com/load-balancing/docs/application-load-balancer)
- [Choose a load balancer](https://docs.cloud.google.com/load-balancing/docs/choosing-load-balancer)
- [Migration overview: classic to global external ALB](https://docs.cloud.google.com/load-balancing/docs/https/migrate-to-global)
- [Serverless network endpoint groups overview](https://docs.cloud.google.com/load-balancing/docs/negs/serverless-neg-concepts)
- [Google Cloud Armor overview](https://docs.cloud.google.com/armor/docs/security-policy-overview)
- [Configure Adaptive Protection](https://docs.cloud.google.com/armor/docs/configure-adaptive-protection)
- [Autoscaling groups of instances](https://docs.cloud.google.com/compute/docs/autoscaler)
- [Set up an application-based health check and autohealing](https://docs.cloud.google.com/compute/docs/instance-groups/autohealing-instances-in-migs)
