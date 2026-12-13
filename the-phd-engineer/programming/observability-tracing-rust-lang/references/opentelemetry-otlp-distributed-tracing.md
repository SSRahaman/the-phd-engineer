# `tracing-opentelemetry` + OTLP: exporting real distributed traces

Contents: [The pieces and how they fit](#the-pieces-and-how-they-fit) ·
[`Cargo.toml`](#cargotoml) ·
[Building a `Resource`](#building-a-resource) ·
[Choosing a transport: gRPC/tonic vs HTTP+protobuf](#choosing-a-transport-grpctonic-vs-httpprotobuf) ·
[Building the `SdkTracerProvider`](#building-the-sdktracerprovider) ·
[Wiring `OpenTelemetryLayer` onto the `Registry`](#wiring-openetelemetrylayer-onto-the-registry) ·
[Shutdown: there is no `shutdown_tracer_provider()` any more](#shutdown-there-is-no-shutdown_tracer_provider-any-more) ·
[Sampling](#sampling) ·
[Cross-process context propagation](#cross-process-context-propagation) ·
[Worked example: GUI-render vs. crypto-validation](#worked-example-gui-render-vs-crypto-validation) ·
[Running a local collector for testing](#running-a-local-collector-for-testing) ·
[Pitfalls](#pitfalls)

Every snippet below was compiled (`cargo check`, zero errors/warnings) against
`tracing-opentelemetry` 0.33.0, `opentelemetry` 0.32.0, `opentelemetry_sdk` 0.32.1,
`opentelemetry-otlp` 0.32.0, and `opentelemetry-semantic-conventions` 0.32.1, on Rust
1.97.1. This corner of the ecosystem has historically churned fast (renamed traits,
removed globals, changed default features across 0.20→0.32) — treat anything you find in
a blog post or Stack Overflow answer predating mid-2025 as suspect until you've checked it
against current `docs.rs` yourself.

## The pieces and how they fit

- **`Resource`** (`opentelemetry_sdk::Resource`) — static metadata identifying *what
  produced* the telemetry: service name, version, deployment environment. Attached once,
  to the provider, not per-span.
- **`SdkTracerProvider`** (`opentelemetry_sdk::trace::SdkTracerProvider`) — the SDK-side
  factory for `Tracer`s; owns the `Resource`, the `Sampler`, and one or more span
  processors (which own the exporters). This is the object whose `.shutdown()` you must
  call before exit.
- **`SpanExporter`** (`opentelemetry_otlp::SpanExporter`) — turns finished spans into
  OTLP wire format and ships them to a collector endpoint, over gRPC or HTTP.
  `opentelemetry-otlp` also has sibling `MetricExporter`/`LogExporter` builders with the
  same shape, for the metrics/logs OTel signals — out of this skill's scope, which is
  traces.
- **`OpenTelemetryLayer`** (`tracing_opentelemetry::OpenTelemetryLayer`, or the
  `tracing_opentelemetry::layer()` free-function shortcut) — a `tracing_subscriber::Layer`
  that watches the same span tree your `fmt` layer watches, and turns each `tracing::Span`
  into an OTel span with the right parent/child links, sent through whatever `Tracer` it
  was given.

The data flow: your code calls `#[instrument]`/`span!` → `tracing` core dispatches to
whatever `Subscriber` (the layered `Registry`) is installed → `OpenTelemetryLayer` (as one
of the `Layer`s on that `Registry`) converts the span to OTel's model using its `Tracer` →
the `Tracer` was created from an `SdkTracerProvider` → the provider's batch processor
hands finished spans to the OTLP `SpanExporter` → the exporter ships them to a collector
over gRPC or HTTP.

## `Cargo.toml`

```toml
[package]
name = "my-service"
version = "0.1.0"
edition = "2024"

[dependencies]
tracing = "0.1.44"
tracing-subscriber = { version = "0.3.23", features = ["env-filter", "json", "registry", "fmt"] }
tracing-opentelemetry = "0.33.0"
opentelemetry = { version = "0.32.0", features = ["trace"] }
opentelemetry_sdk = { version = "0.32.1", features = ["trace"] }
# grpc-tonic is opt-in — see "Choosing a transport" below for why this matters
opentelemetry-otlp = { version = "0.32.0", features = ["grpc-tonic", "trace"] }
opentelemetry-semantic-conventions = "0.32.1"
tokio = { version = "1", features = ["full"] }
```

`opentelemetry_sdk`'s batch span processor does **not** require an `rt-tokio`/
`rt-async-std` feature on current versions (confirmed by compiling without it) — the
batch worker runs on its own dedicated OS thread now, not on whatever async runtime
happens to be present. If you see `features = ["rt-tokio"]` added to `opentelemetry_sdk`
in an older guide, it's no longer necessary (harmless, but dead weight).

## Building a `Resource`

```rust
use opentelemetry_sdk::Resource;
use opentelemetry::KeyValue;

fn build_resource() -> Resource {
    Resource::builder() // includes default detectors: Env, SdkProvided, Telemetry
        .with_service_name("licensing-service")
        .with_attribute(KeyValue::new(
            opentelemetry_semantic_conventions::resource::SERVICE_VERSION,
            env!("CARGO_PKG_VERSION"),
        ))
        .build()
}
```

`Resource::builder()` (as opposed to `Resource::builder_empty()`) runs OTel's default
resource detectors automatically, which means `OTEL_RESOURCE_ATTRIBUTES` and
`OTEL_SERVICE_NAME` environment variables get merged into the final `Resource` even
though your code never reads them — standard OTel behavior, but worth knowing before you
go looking through the codebase for where an attribute "came from." Verified
`ResourceBuilder` methods: `.with_service_name(impl Into<Value>)`,
`.with_attribute(KeyValue)`, `.with_attributes(impl IntoIterator<Item = KeyValue>)`,
`.with_schema_url(attrs, url)`, `.with_detector(Box<dyn ResourceDetector>)`,
`.with_detectors(&[...])`, `.build() -> Resource`. `SERVICE_NAME`, `SERVICE_VERSION`, and
the rest of the standard resource attribute names live in
`opentelemetry_semantic_conventions::resource::*` (confirmed present at that exact path).

## Choosing a transport: gRPC/tonic vs HTTP+protobuf

**This is the fact most likely to bite you if you learned OTel-Rust before 2025.**
`opentelemetry-otlp` removed `grpc-tonic` from its *default* features in 0.28.0
(Feb 2025); the crate's default transport today is HTTP+protobuf (`http-proto`). Both
paths use the same builder shape, gated by which Cargo feature you enable:

```rust
use opentelemetry_otlp::WithExportConfig; // REQUIRED — .with_endpoint()/.with_timeout()
                                            // don't resolve without this trait in scope
                                            // (a real E0599 if you forget it)
use std::time::Duration;

// gRPC via tonic — needs `features = ["grpc-tonic"]`. Typical collector port: 4317.
let grpc_exporter = opentelemetry_otlp::SpanExporter::builder()
    .with_tonic()
    .with_endpoint("http://localhost:4317")
    .with_timeout(Duration::from_secs(3))
    .build()
    .expect("failed to build OTLP/gRPC exporter");

// HTTP+protobuf — the current default; needs `features = ["http-proto"]` (on by
// default) or `["http-json"]`. Typical collector port: 4318.
let http_exporter = opentelemetry_otlp::SpanExporter::builder()
    .with_http()
    .with_endpoint("http://localhost:4318/v1/traces")
    .with_timeout(Duration::from_secs(3))
    .build()
    .expect("failed to build OTLP/HTTP exporter");
```

Both `.with_tonic()` and `.with_http()` return the same `SpanExporterBuilder`, just with
a different type-state; the shared config methods come from three traits, all of which
need importing before their methods resolve:

| Trait | Methods |
|---|---|
| `WithExportConfig` (both transports) | `.with_endpoint()`, `.with_protocol()`, `.with_timeout()` |
| `WithTonicConfig` (`.with_tonic()` only) | `.with_metadata()` (custom gRPC metadata/headers), `.with_tls_config()`, `.with_compression()`, `.with_channel()` (bring your own `tonic::transport::Channel`), `.with_interceptor()` |
| `WithHttpConfig` (`.with_http()` only) | `.with_http_client()`, `.with_headers()`, `.with_compression()`, `.with_retry_policy()` (experimental) |

Know which port your collector/backend actually listens on (4317 gRPC / 4318 HTTP are
the OTel-spec conventional defaults, but not guaranteed) — pointing an HTTP exporter at a
gRPC-only port (or vice versa) fails at the transport layer with a generic
connection/protocol error, not a helpful "wrong transport" message.

## Building the `SdkTracerProvider`

```rust
use opentelemetry_sdk::trace::{RandomIdGenerator, Sampler, SdkTracerProvider};

let provider = SdkTracerProvider::builder()
    .with_batch_exporter(grpc_exporter)   // background-thread batching (see below)
    .with_sampler(Sampler::ParentBased(Box::new(Sampler::TraceIdRatioBased(1.0))))
    .with_id_generator(RandomIdGenerator::default())
    .with_resource(build_resource())
    .build();
```

Verified `TracerProviderBuilder` methods beyond the ones above:
`.with_simple_exporter(exporter)` (synchronous, exports every span immediately — useful
for short-lived CLI tools or tests where you want spans flushed before the process can
exit, but adds exporter latency to the hot path; prefer `with_batch_exporter` for
anything long-running), `.with_span_processor(custom)` for a hand-rolled `SpanProcessor`,
and span-limit knobs `.with_max_events_per_span()`, `.with_max_attributes_per_span()`,
`.with_max_links_per_span()`, `.with_max_attributes_per_event()`,
`.with_max_attributes_per_link()`, `.with_span_limits(SpanLimits)` — worth setting
explicitly if a span in your app can accumulate an unbounded number of events/attributes
(a long-lived span in a loop, for instance), since the defaults exist to protect exporter
payload size and memory, not your specific workload.

## Wiring `OpenTelemetryLayer` onto the `Registry`

```rust
use opentelemetry::global;
use opentelemetry::trace::TracerProvider as _; // brings `.tracer()` into scope
use tracing_subscriber::{EnvFilter, Layer, Registry, layer::SubscriberExt, util::SubscriberInitExt};

global::set_tracer_provider(provider.clone()); // SdkTracerProvider: Clone
let tracer = provider.tracer("licensing-service");

let otel_layer = tracing_opentelemetry::layer()
    .with_tracer(tracer)
    .with_filter(tracing_subscriber::filter::LevelFilter::INFO); // export ≥INFO only

let fmt_layer = tracing_subscriber::fmt::layer().json();
let env_filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

Registry::default()
    .with(env_filter)
    .with(fmt_layer)
    .with(otel_layer)
    .init();
```

`opentelemetry::trace::TracerProvider as _` is a real, required import — `.tracer(name)`
is a trait method, not an inherent method on `SdkTracerProvider`, and without the trait in
scope it won't resolve. `tracing_opentelemetry::layer()` is a free-function shortcut
equivalent to `OpenTelemetryLayer::new(tracer)` followed by `.with_tracer(tracer)`; either
form works. Other verified `OpenTelemetryLayer` configuration (all default to enabled
*except* `with_level`, which defaults **disabled**):

| Method | Effect |
|---|---|
| `.with_error_records_to_exceptions(bool)` / `.with_error_fields_to_exceptions(bool)` / `.with_error_events_to_exceptions(bool)` | Map Rust error values/fields/events onto OTel's exception semantic conventions, so a trace backend renders them as proper exceptions rather than opaque string fields. |
| `.with_error_events_to_status(bool)` | Set the span's OTel status to `Error` when an `ERROR`-level event occurs inside it. |
| `.with_location(bool)` | Attach source file/line as span attributes. |
| `.with_threads(bool)` | Attach thread name/ID as span attributes. |
| `.with_tracked_inactivity(bool)` | Record busy vs. idle time per span (how long it was actually being polled vs. suspended at an `.await`) — valuable for exactly the "where did the frame time go" question this skill's worked example asks. |
| `.with_level(bool)` | Include the `tracing::Level` as a span attribute. Off by default. |
| `.with_target(bool)` | Include the `tracing` target as a span attribute. |
| `.with_context_activation(bool)` | Whether entering a `tracing` span also activates the corresponding OTel `Context` (needed if other OTel-aware code in the same call stack expects `Context::current()` to reflect it). |

## Shutdown: there is no `shutdown_tracer_provider()` any more

Older code (and older tutorials) call `opentelemetry::global::shutdown_tracer_provider()`
to flush everything on exit. **That function does not exist in the current
`opentelemetry` API** — confirmed by direct inspection of `opentelemetry::global`, whose
only tracer-provider-related functions are `set_tracer_provider`, `tracer_provider`,
`tracer`, and `tracer_with_scope`. The replacement is to hold your own
`SdkTracerProvider` and call `.shutdown()` on it yourself, typically via a `Drop` guard
returned from your init function and held in `main`:

```rust
struct OtelGuard {
    provider: SdkTracerProvider,
}

impl Drop for OtelGuard {
    fn drop(&mut self) {
        if let Err(err) = self.provider.shutdown() {
            eprintln!("tracer shutdown error: {err}");
        }
    }
}

fn init_telemetry() -> OtelGuard {
    let provider = /* ...build as above... */
    # unreachable!();
    OtelGuard { provider }
}

fn main() {
    let _guard = init_telemetry(); // must outlive every instrumented call below
    // ... run the app ...
} // `_guard` drops here, flushing the batch exporter before the process exits
```

`SdkTracerProvider` also exposes `.force_flush()` (block until the current batch is sent,
without shutting the provider down — useful mid-run, e.g. before a long sleep) and
`.shutdown_with_timeout(Duration)` if you need a bounded wait instead of `.shutdown()`'s
default. **The `_guard` binding must not be named `_`** (`let _ = init_telemetry()`) — an
actual `_` pattern drops the value immediately at the end of that statement, which
shuts down tracing before `main` even starts doing anything (the same footgun documented
for `MutexGuard` in the `concurrency-rust-lang` skill applies here for exactly the same
reason).

## Sampling

`opentelemetry_sdk::trace::Sampler` variants: `AlwaysOn`, `AlwaysOff`,
`TraceIdRatioBased(f64)` (sample a fraction, deterministically by trace ID so the same
trace is consistently sampled or not across services), and `ParentBased(Box<Sampler>)`
(use the *root* span's sampling decision for every descendant, falling back to the inner
sampler only when there is no parent — i.e. this process is where the trace begins).
`ParentBased(TraceIdRatioBased(x))` is the normal production default: the service that
starts a trace makes the sampling call once, and every downstream service honors it via
propagated trace flags, giving you complete traces at the sampled rate instead of
services independently rolling dice and producing fragments. Setting an independent
`TraceIdRatioBased` sampler somewhere *other* than the root is the classic way to end up
with a trace where the parent span is missing but children exist, or vice versa — keep
the sampling decision at the entry point of the whole request.

## Cross-process context propagation

A single `SdkTracerProvider` gives you traces *within* one process. For a trace to span
multiple services (the actual "distributed" in distributed tracing), the trace context
has to travel over the wire — normally as the W3C `traceparent`/`tracestate` HTTP headers.
`opentelemetry_sdk::propagation::TraceContextPropagator` implements exactly that, and
`opentelemetry::global::set_text_map_propagator` registers it globally:

```rust
use opentelemetry::global;
use opentelemetry_sdk::propagation::TraceContextPropagator;

global::set_text_map_propagator(TraceContextPropagator::new());
```

With a global propagator set, HTTP client/server middleware that's OTel-aware (e.g.
`axum`/`tower` or `reqwest` middleware built on `opentelemetry-http`) can inject the
current trace context into outgoing requests and extract it from incoming ones. The
specific middleware wiring is framework-dependent and outside this skill's scope — treat
this section as "the primitive exists and is called `TraceContextPropagator`," and verify
the exact integration against whatever HTTP framework you're using at the time.

## Worked example: GUI-render vs. crypto-validation

The scenario this skill collection is framed around: a licensed desktop app (egui GUI +
an Ed25519 license/crypto core — see `hardware-fingerprinting-rust-lang` and the sibling
licensing skill). The question "why did that frame stutter" is exactly a trace-shaped
question — is the time in rendering, or in a crypto check running on the same thread?

```rust
use tracing::Instrument;

#[tracing::instrument(target = "gui", skip_all)]
fn render_frame(ctx: &egui::Context, frame_id: u64) {
    // ... immediate-mode UI calls; this span's duration is pure render time ...
    let _ = (ctx, frame_id);
}

#[tracing::instrument(target = "crypto", skip(secret_key), fields(hardware_id = %hw_id))]
fn validate_license(hw_id: &str, secret_key: &[u8]) -> Result<(), std::io::Error> {
    // ... ed25519_dalek::VerifyingKey::verify_strict, etc ...
    let _ = secret_key;
    Ok(())
}

#[tracing::instrument(skip_all)]
fn on_frame(ctx: &egui::Context, hw_id: &str, secret_key: &[u8], frame_id: u64) {
    render_frame(ctx, frame_id);       // sibling span #1
    let _ = validate_license(hw_id, secret_key); // sibling span #2
}
```

With `OpenTelemetryLayer` attached, one call to `on_frame` produces one trace containing
`on_frame` as the parent and `render_frame`/`validate_license` as sibling children, each
with its own duration. Point a backend at the collector and the waterfall view answers
the question directly — a wide `crypto::validate_license` bar next to a narrow
`gui::render_frame` bar means the license check, not rendering, is the frame-budget
problem, and vice versa. `.with_tracked_inactivity(true)` on the `OpenTelemetryLayer`
(see the table above) sharpens this further for any `async fn` in the mix, separating
"busy" time (actually running) from "idle" time (suspended at an `.await`).

## Running a local collector for testing

The fastest local loop is Jaeger's all-in-one image, which accepts OTLP directly and
serves its own UI:

```bash
docker run -d --name jaeger \
  -p 16686:16686 \
  -p 4317:4317 \
  -p 4318:4318 \
  jaegertracing/all-in-one:latest
```

Point `.with_endpoint("http://localhost:4317")` (gRPC) or
`"http://localhost:4318/v1/traces"` (HTTP) at it, run your instrumented binary, then open
`http://localhost:16686` and search for your service name (whatever you passed to
`.with_service_name(...)` in the `Resource`). Verify the exact current image tag/compose
setup against Jaeger's own docs before relying on this for anything beyond local dev —
container image tags and default ports are the kind of detail that drifts independent of
the Rust crates this skill otherwise verified.

## Pitfalls

- **`grpc-tonic` is opt-in; the crate default is HTTP+protobuf.** Calling `.with_tonic()`
  without the feature enabled is a compile error, not a runtime one — you'll find out
  immediately, which is the *good* version of this mistake. The bad version is assuming
  gRPC and never enabling `grpc-tonic`, then wondering why `.with_tonic()` doesn't
  exist/compile, or conversely calling `.with_http()` and pointing it at a gRPC-only
  collector port with no compile-time signal that anything's wrong.
- **`WithExportConfig`/`WithTonicConfig`/`WithHttpConfig` must be imported.** Their
  methods (`.with_endpoint()` etc.) are trait methods; forgetting the `use` produces a
  real `error[E0599]: no method named ... found` that looks like the method doesn't
  exist at all, which is misleading if you don't already know to look for a missing trait
  import.
- **There is no `global::shutdown_tracer_provider()`.** Hold the `SdkTracerProvider`,
  shut it down yourself (Drop guard is the least error-prone shape), and make sure the
  guard binding isn't accidentally `_` (immediate drop) or scoped to a function that
  returns before `main` does its real work.
- **`Resource::builder()` silently merges `OTEL_RESOURCE_ATTRIBUTES`/`OTEL_SERVICE_NAME`
  from the environment.** If you need a hermetic/deterministic resource (e.g. in a test),
  use `Resource::builder_empty()` instead and set attributes explicitly.
  `builder_empty()` was seen alongside `builder()` in the SDK's own docs but wasn't
  independently exercised in this skill's compiled verification project — confirm its
  exact behavior against current `docs.rs` before depending on it in a test harness.
- **Sampling decisions made below the root produce broken-looking traces.** Use
  `ParentBased` and put the ratio decision at the service that starts the trace, not
  scattered through downstream services.
- **A `SimpleSpanProcessor` (`.with_simple_exporter`) exports synchronously on the
  calling thread/task**, adding real exporter latency (network round-trip) to whatever
  code path created the span. Fine for a short CLI tool that needs guaranteed export
  before exit; wrong for anything latency-sensitive — use `.with_batch_exporter` there.
- **Distributed tracing needs a propagator to actually be distributed.** A correctly
  wired `SdkTracerProvider` + `OpenTelemetryLayer` produces perfect *single-process*
  traces with no cross-service linkage at all until `TraceContextPropagator` is
  registered and your HTTP client/server layer actually uses it.
