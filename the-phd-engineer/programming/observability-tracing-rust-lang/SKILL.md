---
name: observability-tracing-rust-lang
description: >-
  Instrument production Rust with the `tracing` ecosystem instead of unstructured
  `println!`/`log` lines: structured, contextual spans and events that compose into real
  distributed traces. Covers span-vs-event, `#[instrument]` (`skip`, `skip_all`,
  `fields`, `err`, `ret`, `level`, `target`), structured fields via `%`/`?` sigils and
  `field::Empty` + `Span::record`, and context inheritance via `tracing-subscriber`'s
  `Registry`. Plus `tracing-subscriber`'s `Layer`/`Registry` composition, the `fmt`
  layer, `EnvFilter`/`RUST_LOG`, and JSON output; wiring `tracing-opentelemetry` +
  `opentelemetry-otlp` (`SdkTracerProvider`, `Resource`, OTLP over gRPC/tonic or
  HTTP+protobuf) to export distributed traces (e.g. GUI-render vs crypto-validation time
  in one waterfall); `tracing` vs plain `log`; and performance via compile-time
  `max_level_*`/`release_max_level_*` filtering. Use whenever instrumenting Rust with
  spans/events, debugging subscriber/OTLP wiring, choosing `tracing` vs `log`, or
  exporting traces to an OTel Collector, Jaeger, Tempo, or Datadog — even if the user
  just says "add logging" or "add tracing."
  Part of the **Rust language skills collection** (its name ends in
  `-rust-lang`) — when the user asks to "load all rust lang skills", load this together
  with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Observability with `tracing` — structured spans, events, and OpenTelemetry distributed tracing

`tracing`'s central idea is that diagnostics are structured and *contextual*, not flat
strings: a **span** models a period of execution with a start and an end (a function
call, an HTTP request, one GUI frame), and an **event** models a single point in time
(what `log::info!` would have been) that is emitted *inside* whichever spans are
currently open. The cost of tracking "which spans are currently open" is paid once, by a
`Subscriber` built on `tracing-subscriber`'s `Registry` — a lock-free tree of active spans
— so any event anywhere in a call graph, sync or async, automatically knows its own
ancestry without threading a `request_id` through every function signature by hand.
`tracing-subscriber`'s `Layer` trait lets many independent observers watch that same span
tree at once: an `EnvFilter` decides what's interesting, an `fmt::Layer` prints it to a
terminal or as JSON, and `tracing-opentelemetry`'s `OpenTelemetryLayer` turns the exact
same spans into OTLP-exported distributed traces — so adding distributed tracing to an
already-instrumented service means stacking one more `Layer`, not re-instrumenting
anything. That's the concrete advantage over the `log` crate: `log` gives you an event
stream with a level and a target; `tracing` gives you a *tree* with duration and
causality, which is exactly the shape a trace waterfall needs — `gui::render [40ms]`
sitting next to `crypto::validate_license [3ms]` as sibling spans under one request.

## Current snapshot (verified 2026-07-19; Rust-version row re-verified 2026-08-21 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Rust compiler** | Latest stable is **1.98.0** (2026-08-20). Every example below was compiled locally against **1.97.1** (2026-07-16, patch for an LLVM miscompilation), confirmed via `rustc --version` — that line is compile provenance for this skill, not a claim about which release is current. | Verify the exact current patch at [releases.rs](https://releases.rs/) before citing a version. The `tracing`/OpenTelemetry stack below is unaffected by the 1.97→1.98 bump. |
| **`tracing`** | **0.1.44** (2026-06-14). | `span!`, `event!`, `#[instrument]`, level macros (`trace!..error!`), `span_enabled!`/`event_enabled!`. |
| **`tracing-subscriber`** | **0.3.23** (2026-06-29). | `fmt`, `EnvFilter`, `Layer`, `Registry` — all used below. |
| **`tracing-opentelemetry`** | **0.33.0** (2026-07-16), pins `opentelemetry ^0.32`. | This bridge crate is the fastest-churning piece of the stack — its version is coupled to a specific `opentelemetry` major/minor, so bump them together. |
| **`opentelemetry`** | **0.32.0** (2026-07-12). | Core API + `global::*`. |
| **`opentelemetry_sdk`** | **0.32.1** (2026-05-26). | `SdkTracerProvider`, `Resource`, `Sampler`. |
| **`opentelemetry-otlp`** | **0.32.0** (2026-07-12). **Default transport is HTTP+protobuf (`http-proto`), not gRPC.** `grpc-tonic` was removed from the crate's default features back in 0.28.0 (Feb 2025) to align with the OTel spec's recommended default. | Tutorials/blog posts predating early 2025 assume gRPC-by-default — following them verbatim on current versions either silently builds an HTTP exporter or fails to compile if you call `.with_tonic()` without adding the `grpc-tonic` feature yourself. |
| **`opentelemetry-semantic-conventions`** | **0.32.1** (2026-06-26). | `resource::SERVICE_NAME`, `resource::SERVICE_VERSION`, etc. — confirmed present at this path by a real compile (see below). |
| **`opentelemetry::global::shutdown_tracer_provider`** | **Does not exist in the current API.** Confirmed absent from `opentelemetry::global` by direct docs inspection. | You must keep your own `SdkTracerProvider` handle and call `.shutdown()` on it yourself before the process exits — see `references/opentelemetry-otlp-distributed-tracing.md`. |
| **`opentelemetry_sdk`'s batch processor** | `with_batch_exporter(...)` no longer requires an `rt-tokio`/`rt-async-std` SDK feature — confirmed by compiling without it. The batch worker now runs on its own dedicated OS thread. | Older guides adding `features = ["rt-tokio"]` to `opentelemetry_sdk` are doing unnecessary work on current versions; harmless if left in, but not required. |
| **`tracing-appender`** | **0.2.5** (2026-07-09). | `non_blocking()` → `(NonBlocking, WorkerGuard)`; `rolling::daily/hourly/minutely`. |
| **`tracing-log`** | **0.2.0** (2026-06-04). | `LogTracer::init()` bridges the `log` crate *into* `tracing`. |

Every code snippet in this skill's references was compiled against these exact versions
on Rust 1.97.1 (`cargo check`, zero errors/warnings) before being written down — not
copied from memory. If any fact above is stale when you read this, trust `docs.rs` (crate
docs) and `releases.rs` (Rust version) over this table, and re-verify before pinning new
`Cargo.toml` versions.

## Production map — where to go

- **Spans, events, `#[instrument]`, and structured fields** — the span-vs-event
  distinction, every `#[instrument]` argument (`name`, `level`, `target`, `skip`,
  `skip_all`, `fields`, `err`, `ret`), the `%`/`?` sigils, `field::Empty` +
  `Span::record` for fields not known until mid-function, how field/context
  *inheritance* actually works (the `Registry`'s span-scope walk, not literal copying),
  and the async `.instrument()` pitfall → `references/spans-events-and-instrument.md`
- **`tracing-subscriber`: `Layer`/`Registry`, `fmt`, `EnvFilter`, JSON** — the
  composition model (`Registry` as storage, `Layer`s as independent observers),
  `EnvFilter` directive syntax and `RUST_LOG`, the `fmt` layer's text vs JSON output and
  its span-context options, per-layer filtering with `.with_filter()`, non-blocking file
  output via `tracing-appender` → `references/tracing-subscriber-layers-and-filtering.md`
- **`tracing-opentelemetry` + OTLP: real distributed traces** — full `main()` wiring for
  `SdkTracerProvider` + `Resource` + an OTLP `SpanExporter` (gRPC/tonic *and* the
  now-default HTTP+protobuf path), attaching `OpenTelemetryLayer` alongside `fmt` +
  `EnvFilter` on one `Registry`, sampling (`Sampler::ParentBased`/`TraceIdRatioBased`),
  the shutdown-guard pattern, and a worked GUI-render-vs-crypto-validation trace example
  → `references/opentelemetry-otlp-distributed-tracing.md`
- **`tracing` vs plain `log`, and bidirectional interop** — why `log` can't represent a
  trace waterfall, `tracing`'s `log`/`log-always` features (emit `log` records when no
  `tracing` subscriber is active), `tracing-log`'s `LogTracer` (consume `log` records as
  `tracing` events), the infinite-recursion trap of combining both directions, and a
  migration path for an existing `log`-based crate → `references/tracing-vs-log-and-interop.md`
- **Performance and compile-time filtering** — the "no subscriber interested → nothing
  constructed" runtime check, the `max_level_*`/`release_max_level_*` Cargo features and
  why libraries should generally not set them, cost of fields/formatting, guarding
  expensive field computation with `event_enabled!`/`span_enabled!`, span overhead in hot
  loops → `references/performance-and-compile-time-filtering.md`
- **Production `main()` recipes** — complete, compiling subscriber-init patterns: dev
  (pretty console) vs prod (JSON + OTLP), a panic hook that logs through `tracing`,
  graceful shutdown ordering, and the full `Cargo.toml` → `references/production-subscriber-init-recipes.md`

## Quickstart: the shape of a real `main()`

This is the condensed skeleton — full version with dev/prod switching, panic hooks, and
non-blocking file output is in `references/production-subscriber-init-recipes.md`. Every
line here compiled clean against the versions in the snapshot table above.

```rust
use opentelemetry::global;
use opentelemetry::trace::TracerProvider as _;
use opentelemetry_otlp::WithExportConfig;
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::trace::SdkTracerProvider;
use tracing_subscriber::{EnvFilter, Layer, Registry, layer::SubscriberExt, util::SubscriberInitExt};

struct OtelGuard(SdkTracerProvider);

impl Drop for OtelGuard {
    fn drop(&mut self) {
        // opentelemetry::global::shutdown_tracer_provider() does NOT exist any more —
        // this is the only way remaining spans get flushed before exit.
        if let Err(e) = self.0.shutdown() {
            eprintln!("tracer shutdown error: {e}");
        }
    }
}

fn init_telemetry() -> OtelGuard {
    let exporter = opentelemetry_otlp::SpanExporter::builder()
        .with_tonic() // requires the `grpc-tonic` feature; omit for the default HTTP+protobuf path
        .with_endpoint("http://localhost:4317")
        .build()
        .expect("failed to build OTLP exporter");

    let resource = Resource::builder().with_service_name("my-service").build();

    let provider = SdkTracerProvider::builder()
        .with_batch_exporter(exporter)
        .with_resource(resource)
        .build();

    global::set_tracer_provider(provider.clone());
    let otel_layer = tracing_opentelemetry::layer().with_tracer(provider.tracer("my-service"));

    let fmt_layer = tracing_subscriber::fmt::layer().json();
    let env_filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    Registry::default()
        .with(env_filter)
        .with(fmt_layer)
        .with(otel_layer.with_filter(tracing_subscriber::filter::LevelFilter::INFO))
        .init();

    OtelGuard(provider)
}

fn main() {
    let _guard = init_telemetry(); // flushes traces on Drop when main() returns
    // ... run the app; `_guard` must outlive every `#[instrument]`d call ...
}
```

Two calls out of that snippet are the ones worth remembering: `.with_tonic()` needs the
`grpc-tonic` Cargo feature explicitly enabled (it's no longer a default), and its config
methods (`.with_endpoint()` etc.) only resolve if `opentelemetry_otlp::WithExportConfig`
is in scope — a real, currently-reproducible compiler error (`E0599`) if you forget the
`use`.

## The GUI-render vs. crypto-validation waterfall

The brief this skill collection is built around is a licensed desktop app (egui GUI +
Ed25519 license/crypto core — see the sibling `offline-licensing-ed25519-rust-lang` and
`hardware-fingerprinting-rust-lang` skills). Splitting "where did the frame budget go"
between rendering and validation is exactly what nested spans plus OTLP export are for:

```rust
#[tracing::instrument(target = "gui", skip_all)]
fn render_frame(ctx: &egui::Context) {
    // ... immediate-mode UI calls ...
}

#[tracing::instrument(target = "crypto", skip(secret_key), fields(hardware_id = %hw_id))]
fn validate_license(hw_id: &str, secret_key: &[u8]) -> Result<(), LicenseError> {
    // ... Ed25519 verify_strict, etc ...
    Ok(())
}
```

With `OpenTelemetryLayer` attached, every call to either function becomes a span in the
same trace, and a backend (Jaeger, Tempo, Datadog, an OTel Collector) renders them as
sibling or nested bars on one waterfall — instantly showing whether a slow frame is a GUI
problem or a crypto problem, which `println!` timing never gives you for free. See
`references/opentelemetry-otlp-distributed-tracing.md` for the full wiring.

## Production checklist / the mistakes that bite

- **There is no `global::shutdown_tracer_provider()` any more.** If you don't hold your
  `SdkTracerProvider` and call `.shutdown()` (or at least `.force_flush()`) before exit,
  the `BatchSpanProcessor`'s in-memory buffer — anything not yet flushed on its interval —
  is silently lost on normal process exit, and entirely lost on a crash/`SIGKILL`.
- **`opentelemetry-otlp`'s default transport is HTTP+protobuf, not gRPC**, since 0.28.0.
  If your collector only speaks gRPC (many Jaeger/Tempo setups default to :4317 gRPC),
  you must explicitly add the `grpc-tonic` feature and call `.with_tonic()` — the crate
  will not silently do this for you, and mismatched port/protocol is a top cause of
  "traces just don't show up" with no error.
- **`#[instrument]` records every function argument as a span field by default** (via its
  `Debug` impl) unless you `skip`/`skip_all` — this can leak secrets (keys, tokens,
  license payloads) into your trace backend, or blow up span size on a large struct.
  Default to `skip_all` and opt fields back in via `fields(...)`, rather than the reverse.
  See `references/spans-events-and-instrument.md`.
- **Don't hold a `span.enter()` guard across an `.await`.** On a multi-threaded runtime a
  future can resume on a different OS thread, and a thread-local "current span" guard
  doesn't travel with it — use `#[instrument]` on the `async fn` (handles this correctly)
  or the `Instrument` trait's `.instrument(span)` combinator when manually spawning a
  future, never a manual `.enter()` held open across an await point.
- **`EnvFilter` directives match by module-path prefix**, so a broad directive like
  `debug` (with no target) turns on debug-level tracing for every dependency in the
  binary, not just your crate — this is a common, expensive accident. Scope directives
  per target (`my_crate=debug,warn`) in anything you'd call production.
- **A library crate should generally not set `release_max_level_*`.** These Cargo
  features are additive across the whole dependency graph, so a library capping the
  level at `warn` silently caps what every downstream binary can ever see, even if that
  binary's own `Cargo.toml` asks for `trace`. Leave the ceiling decision to the final
  binary.
- **Combining `tracing`'s `log` feature with `tracing-log`'s `LogTracer` in the same
  process, without care, causes infinite recursion** (the `tracing`→`log` direction
  re-enters the `log`→`tracing` direction). Pick one direction per process — normally
  `LogTracer::init()` to pull dependency `log` records into your `tracing` pipeline, and
  leave `tracing`'s own `log`/`log-always` features off.
- **`Resource::builder()` runs default detectors** (`EnvResourceDetector`,
  `SdkProvidedResourceDetector`, `TelemetryResourceDetector`), which read
  `OTEL_RESOURCE_ATTRIBUTES`/`OTEL_SERVICE_NAME` from the environment and merge them into
  your resource automatically. Know this before you spend time debugging an unexpected
  attribute — it likely came from the environment, not your code.
- **Keep sampling decisions at the root span.** `Sampler::ParentBased(inner)` defers to
  whatever the parent/root already decided; scattering independent `TraceIdRatioBased`
  samplers deeper in the tree produces incomplete, broken-looking traces where children
  are sampled but the parent isn't (or vice versa).
- **High-cardinality values belong in fields, not in span names.** Trace backends
  frequently use the span name as a low-cardinality grouping/aggregation key — a user ID
  or request body baked into the name defeats that; pass it as a field instead
  (`fields(user_id = %id)`), keep the name static (`"handle_request"`).

## Reference index

| Read this | When |
|---|---|
| `references/spans-events-and-instrument.md` | Writing `#[instrument]`, choosing span vs event, structured fields, `%`/`?`, `field::Empty`, understanding how context inheritance actually works |
| `references/tracing-subscriber-layers-and-filtering.md` | Wiring `Layer`s onto a `Registry`, `EnvFilter`/`RUST_LOG` syntax, JSON output, per-layer filters, non-blocking file writers |
| `references/opentelemetry-otlp-distributed-tracing.md` | Exporting real distributed traces via OTLP, `SdkTracerProvider`/`Resource`/`Sampler`, gRPC vs HTTP transport, shutdown, context propagation |
| `references/tracing-vs-log-and-interop.md` | Deciding `tracing` vs `log`, bridging a `log`-based dependency, migrating a crate off `log` |
| `references/performance-and-compile-time-filtering.md` | Justifying instrumentation's runtime cost, compile-time level stripping, hot-path/loop instrumentation |
| `references/production-subscriber-init-recipes.md` | Copy-paste a full, real `main()` — dev vs prod subscriber, panic hook, graceful shutdown, `Cargo.toml` |
