# Observability & OpenTelemetry

Designing the metrics/logs/traces stack: what OpenTelemetry actually standardizes, how
mature each signal is right now, and which Graduated/Incubating backend to pair it
with.

## Contents
- The signals model
- OpenTelemetry: what it standardizes and why
- Signal maturity — verify before you standardize
- The Collector: architecture and a working config
- Metrics stack: Prometheus + long-term storage
- Traces stack: Jaeger v2
- Logs stack: Fluentd/Fluent Bit vs the Collector
- Licensing: the Grafana stack is not CNCF
- Profiling: the emerging fourth signal
- Pitfalls

## The signals model

Observability rests on three data types, historically built and shipped by separate
tools with separate instrumentation: **traces** (a request's path through distributed
services), **metrics** (aggregated numeric time series), and **logs** (discrete
timestamped events). **OpenTelemetry (OTel)** — Graduated CNCF as of **May 2026** — is
the project that unifies how all three get *generated and transported*, so you
instrument once and choose your backend(s) later instead of being locked into one
vendor's SDK.

## OpenTelemetry: what it standardizes and why

OTel ships four layers, and it's worth being precise about which one you're actually
touching:
- **API** — the language-level interface your code calls (`tracer.start_span(...)`).
  Stable and rarely changes.
- **SDK** — the language-level implementation behind that API (sampling, batching,
  exporting). This is what has per-language, per-signal maturity levels (below).
- **OTLP** (OpenTelemetry Protocol) — the wire format, gRPC or HTTP/protobuf, that
  every OTel-speaking tool sends/receives. This is the real interoperability contract:
  a backend that speaks OTLP can receive from any OTel SDK or Collector, full stop.
- **Collector** — a standalone agent/gateway process that receives, processes, and
  exports telemetry, decoupling your application from any specific backend (see
  below).

The point of all four together: instrument your code once against the OTel API, and
swap backends (or run several at once, or migrate vendors) by changing Collector
config, not application code.

## Signal maturity — verify before you standardize

Maturity is **per-language, per-signal**, not one global "OTel is ready" answer. As of
this writing (verify current status at `opentelemetry.io/status/` — it changes often
and is the authoritative source):

| Signal | Where it stands |
|---|---|
| **Traces** | The most mature signal — Stable across nearly all major SDKs (Go, Java, Python, JS/Node, .NET, C++, PHP, Ruby, Swift, Erlang/Elixir); a couple of newer/smaller SDKs trail at Beta. Safe to standardize on. |
| **Metrics** | Also broadly Stable (C++, .NET, Go, Java, JavaScript, PHP confirmed Stable); a few SDKs still at Development. Safe to standardize on for the major languages; verify your specific SDK. |
| **Logs** | **Mixed** — Stable for some SDKs (C++, .NET, PHP), Beta for others (Go), still in Development for several (Python, JavaScript, Ruby, Swift), experimental for a few. This is the signal the main SKILL's pitfalls call out explicitly: don't assume OTel logs are production-ready for *your* language without checking. |
| **Profiles** | **New, public Alpha** as of 2026 — see below. Not production-standardize-worthy yet. |

Practical read: **traces and metrics are safe defaults for any major language today.
Logs need a per-SDK check.** Where OTel logs aren't yet Stable for your stack, keep
your existing log shipper (Fluent Bit/Fluentd, below) rather than blocking on OTel
parity.

## The Collector: architecture and a working config

The **OpenTelemetry Collector** is a vendor-agnostic pipeline: **receivers** (OTLP,
Prometheus scrape, Jaeger, Fluent Forward, host/k8s metrics...) flow through
**processors** (batch, filter, resource/attribute transforms, tail sampling) into
**exporters** (OTLP to any backend, Prometheus remote-write, Jaeger, a logging
exporter for debugging). Deploy it either as an **agent** (DaemonSet, one per node,
close to the workload) or a **gateway** (central Deployment, does heavier processing
like tail-based sampling that needs to see all spans of a trace together) — most
production setups run both, agent feeding gateway.

```yaml
# otel-collector-config.yaml (excerpt)
receivers:
  otlp:
    protocols: { grpc: {}, http: {} }
  prometheus:
    config: { scrape_configs: [{ job_name: self, static_configs: [{ targets: ["localhost:8888"] }] }] }

processors:
  batch: {}
  memory_limiter: { check_interval: 1s, limit_percentage: 80 }
  k8sattributes: {}          # enrich telemetry with pod/namespace/node labels

exporters:
  otlp/tempo: { endpoint: "tempo:4317", tls: { insecure: true } }
  prometheusremotewrite: { endpoint: "http://prometheus:9090/api/v1/write" }

service:
  pipelines:
    traces: { receivers: [otlp], processors: [k8sattributes, batch], exporters: [otlp/tempo] }
    metrics: { receivers: [otlp, prometheus], processors: [batch], exporters: [prometheusremotewrite] }
```

The **OpenTelemetry Operator** (Kubernetes-native) manages Collector deployments as
CRDs and can auto-inject language SDKs into pods via annotations — worth using over
hand-rolled DaemonSets/Deployments once you have more than a couple of Collector
instances to manage.

## Metrics stack: Prometheus + long-term storage

**Prometheus** (Graduated) is the metrics default: pull-based scraping, PromQL, and
the OpenMetrics exposition format most tools now emit natively. Prometheus alone
doesn't do long-term, highly-available, multi-cluster storage — for that, pair it
with:
- **Thanos** (Incubating) or **Cortex** (Incubating) — both CNCF projects, both add
  global query, long-term object-storage-backed retention, and HA to Prometheus.
- **Grafana Mimir** — a Cortex fork, **not a CNCF project**, and licensed AGPLv3 (see
  the licensing section below) — a common alternative, but a different governance and
  license posture than Thanos/Cortex.

## Traces stack: Jaeger v2

**Jaeger** (Graduated) went through a major rearchitecture in v2 (November 2024): it's
no longer a bespoke set of agent/collector/query components — **Jaeger v2 is itself
distributed as an OpenTelemetry Collector build**, natively speaking OTLP with no
translation layer, deployed as a single Collector-shaped binary with Jaeger's storage
and UI wired in as extensions. Recent releases (2.19.x as of mid-2026) continue
extending this toward tracing AI-agent/autonomous-system workloads specifically —
verify the current minor at `jaegertracing.io` if that use case matters to you. The
practical implication: if you're already running an OTel Collector, adding Jaeger as a
trace backend is now an exporter config change, not a second telemetry pipeline.

**Grafana Tempo** is the common alternative trace backend, tightly integrated with
Grafana's UI — also AGPLv3, not CNCF (see below).

## Logs stack: Fluentd/Fluent Bit vs the Collector

The CNCF Graduated logging project is **Fluentd**; **Fluent Bit** is the lightweight
C-based sibling in the same Fluent project family, typically the one actually deployed
as a node-level DaemonSet log shipper (Fluentd more often runs as an aggregator behind
it). Both predate OTel's logs signal and remain a solid, mature default.

The architectural shift worth knowing about: now that **logs are a first-class OTel
signal**, the OTel Collector itself can do log collection (via the `filelog` receiver
and friends) and forward via OTLP alongside your traces/metrics — one agent, one
pipeline, one config format, instead of running Fluent Bit *and* an OTel Collector side
by side. Whether that consolidation is worth it today depends entirely on the "logs
signal maturity" table above for your language/use case — for pure infrastructure/
container-stdout log collection (not app-emitted structured logs via an SDK), the OTel
Collector's `filelog` receiver is generally usable regardless of SDK maturity, since it
doesn't depend on an in-process logs SDK at all.

## Licensing: the Grafana stack is not CNCF

**Loki** (logs), **Tempo** (traces), and **Mimir** (metrics) are Grafana Labs
projects, not CNCF projects, and all three were **relicensed from Apache 2.0 to
AGPLv3 in April 2021** (alongside Grafana itself). This is a genuine adoption-decision
input, not trivia — some organizations' legal/procurement policies exclude AGPL
software, and "the Grafana stack" is frequently reached for as if it were part of the
CNCF-governed observability path. It sits *next to* CNCF's
Prometheus/Thanos/Jaeger/OpenTelemetry, not inside the maturity ladder in
`references/cncf-landscape-and-maturity.md`. Verify your organization's license policy
before standardizing on Loki/Tempo/Mimir.

## Profiling: the emerging fourth signal

**Profiles** reached **public Alpha** in the OTel spec in 2026 — continuous profiling
(which line/function is burning CPU, right now, in production) as a first-class OTel
signal alongside traces/metrics/logs. Elastic donated its eBPF-based continuous
profiling agent (`opentelemetry-ebpf-profiler`) as the reference implementation; it
runs as an OTel Collector receiver, giving whole-system profiling across languages and
the kernel with minimal overhead and no per-language instrumentation required. **Treat
this as genuinely early**: the spec is under active development with breaking changes
still possible — don't standardize production tooling on it yet the way you would
traces or metrics. Worth prototyping, not worth committing to.

## Pitfalls
- **Assuming "OpenTelemetry" means uniformly production-ready.** It means a spec and a
  set of SDKs at *different* maturity levels per signal per language — always check
  `opentelemetry.io/status/` for your actual stack before an OTel-logs (or profiles)
  migration.
- **Standing up Fluent Bit and an OTel Collector as two unrelated pipelines.** If
  you're already running a Collector for traces/metrics, evaluate consolidating log
  collection into it before adding a second agent with its own config language.
- **Reaching for "the Grafana stack" as if it were CNCF-governed.** Loki/Tempo/Mimir
  are Grafana Labs, AGPLv3, and outside the CNCF maturity ladder — a different vendor
  and license conversation than Prometheus/Thanos/Jaeger.
- **Skipping `memory_limiter` in Collector pipelines.** A Collector under load without
  a memory limiter processor can OOM and take telemetry down with the very incident
  you needed it for.
- **Building on OTel Profiles for anything load-bearing today.** It's Alpha; breaking
  changes are expected, not hypothetical.
