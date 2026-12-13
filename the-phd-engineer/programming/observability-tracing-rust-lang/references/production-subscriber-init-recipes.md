# Production `main()` recipes: dev vs. prod, panic hook, graceful shutdown

Contents: [Full `Cargo.toml`](#full-cargotoml) ·
[Complete `main.rs`](#complete-mainrs) ·
[Walking through it](#walking-through-it) ·
[Dev vs. prod switching](#dev-vs-prod-switching) ·
[A panic hook that logs through `tracing`](#a-panic-hook-that-logs-through-tracing) ·
[Shutdown ordering](#shutdown-ordering) ·
[Pitfalls](#pitfalls)

The full program below was compiled as one crate (`cargo check`, zero errors/warnings)
against the exact dependency versions in the `Cargo.toml`, on Rust 1.97.1. It is meant to
be copy-pasted and trimmed, not read as prose-only guidance — every piece here is real.

## Full `Cargo.toml`

```toml
[package]
name = "my-service"
version = "0.1.0"
edition = "2024"

[dependencies]
tracing = "0.1.44"
tracing-subscriber = { version = "0.3.23", features = ["env-filter", "json", "registry", "fmt"] }
tracing-appender = "0.2.5"
tracing-log = "0.2.0"
tracing-opentelemetry = "0.33.0"
opentelemetry = { version = "0.32.0", features = ["trace"] }
opentelemetry_sdk = { version = "0.32.1", features = ["trace"] }
opentelemetry-otlp = { version = "0.32.0", features = ["grpc-tonic", "trace"] }
opentelemetry-semantic-conventions = "0.32.1"
tokio = { version = "1", features = ["full"] }
```

## Complete `main.rs`

```rust
use std::time::Duration;

use opentelemetry::global;
use opentelemetry::trace::TracerProvider as _;
use opentelemetry_otlp::WithExportConfig;
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::trace::{RandomIdGenerator, Sampler, SdkTracerProvider};
use tracing_subscriber::{
    EnvFilter, Layer, Registry, filter::LevelFilter, layer::SubscriberExt,
    util::SubscriberInitExt,
};

/// Held for the lifetime of the process; dropping it flushes and shuts down
/// every telemetry sink in the right order.
struct TelemetryGuards {
    tracer_provider: Option<SdkTracerProvider>,
    _appender_guard: Option<tracing_appender::non_blocking::WorkerGuard>,
}

impl Drop for TelemetryGuards {
    fn drop(&mut self) {
        // Shut the tracer provider down FIRST: this flushes the batch
        // exporter's remaining spans over the network. The appender guard
        // (which flushes local file output) can drop after — local disk
        // flush doesn't depend on network I/O succeeding.
        if let Some(provider) = self.tracer_provider.take() {
            if let Err(err) = provider.shutdown() {
                eprintln!("tracer shutdown error: {err}");
            }
        }
    }
}

fn build_resource(service_name: &'static str) -> Resource {
    Resource::builder()
        .with_service_name(service_name)
        .with_attribute(opentelemetry::KeyValue::new(
            opentelemetry_semantic_conventions::resource::SERVICE_VERSION,
            env!("CARGO_PKG_VERSION"),
        ))
        .build()
}

fn build_tracer_provider(service_name: &'static str, otlp_endpoint: &str) -> SdkTracerProvider {
    let exporter = opentelemetry_otlp::SpanExporter::builder()
        .with_tonic()
        .with_endpoint(otlp_endpoint)
        .with_timeout(Duration::from_secs(3))
        .build()
        .expect("failed to build OTLP span exporter");

    SdkTracerProvider::builder()
        .with_batch_exporter(exporter)
        .with_sampler(Sampler::ParentBased(Box::new(Sampler::TraceIdRatioBased(1.0))))
        .with_id_generator(RandomIdGenerator::default())
        .with_resource(build_resource(service_name))
        .build()
}

/// Bridge dependency `log` records into `tracing`, then install a layered
/// subscriber. Dev builds get pretty ANSI console output and skip OTLP
/// unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set; anything else gets JSON +
/// (if the endpoint env var is present) OTLP export.
fn init_telemetry(service_name: &'static str) -> TelemetryGuards {
    tracing_log::LogTracer::init().expect("failed to install LogTracer");

    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    let is_dev = cfg!(debug_assertions) && std::env::var("APP_ENV").as_deref() != Ok("prod");
    let otlp_endpoint = std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT").ok();

    // File output goes through a non-blocking writer regardless of dev/prod
    // so instrumented code never blocks on disk I/O.
    let file_appender = tracing_appender::rolling::daily("./logs", format!("{service_name}.log"));
    let (non_blocking_file, appender_guard) = tracing_appender::non_blocking(file_appender);

    let console_layer = if is_dev {
        tracing_subscriber::fmt::layer()
            .pretty()
            .with_ansi(true)
            .boxed()
    } else {
        tracing_subscriber::fmt::layer()
            .json()
            .with_current_span(true)
            .with_span_list(true)
            .with_ansi(false)
            .boxed()
    };

    let file_layer = tracing_subscriber::fmt::layer()
        .json()
        .with_ansi(false)
        .with_writer(non_blocking_file);

    let tracer_provider = otlp_endpoint
        .as_deref()
        .map(|endpoint| build_tracer_provider(service_name, endpoint));

    let otel_layer = tracer_provider.as_ref().map(|provider| {
        global::set_tracer_provider(provider.clone());
        let tracer = provider.tracer(service_name);
        tracing_opentelemetry::layer()
            .with_tracer(tracer)
            .with_filter(LevelFilter::INFO) // export INFO+ regardless of local console verbosity
            .boxed()
    });

    Registry::default()
        .with(env_filter)
        .with(console_layer)
        .with(file_layer)
        .with(otel_layer)
        .init();

    install_panic_hook();

    TelemetryGuards {
        tracer_provider,
        _appender_guard: Some(appender_guard),
    }
}

/// Route panics through `tracing` (so they land in the same JSON logs / OTLP
/// export as everything else) while still preserving the default panic
/// printer's backtrace output.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic_info| {
        let location = panic_info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = panic_info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| panic_info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "<non-string panic payload>".to_string());

        // NOTE: `target: "..."` combined with a *dotted* field name in the
        // same event! call hits a real macro-parsing ambiguity in tracing
        // 0.1.44 ("local ambiguity ... built-in NTs tt ('field')"). Wrapping
        // the field list in `{ }` resolves it — see Pitfalls below.
        tracing::error!(
            target: "panic",
            { panic.location = %location, panic.message = %payload },
            "process panicked"
        );

        previous(panic_info);
    }));
}

#[tokio::main]
async fn main() {
    let _guards = init_telemetry("my-service"); // must outlive every instrumented call

    tracing::info!("service starting");
    // ... run the actual application ...

} // `_guards` drops here: tracer provider shuts down (flushing OTLP), then
  // the file appender's worker guard drops (flushing the local log file).
```

## Walking through it

- **`TelemetryGuards`** bundles everything that needs an orderly shutdown into one `Drop`
  impl instead of scattering `.shutdown()`/guard-drop calls through `main`. The tracer
  provider is `Option<SdkTracerProvider>` because OTLP export is conditional (only wired
  up if an endpoint env var is present) — dev-without-a-collector-running shouldn't fail
  to start.
- **`LogTracer::init()` runs before the subscriber is installed** — see
  `references/tracing-vs-log-and-interop.md` for why dependency `log` records need this
  to reach the same pipeline as your own `tracing` calls.
- **Every layer is independently optional/boxed** (`.boxed()`) — `console_layer` and
  `otel_layer` have different concrete types in the dev vs. prod branches, and
  `otel_layer` is `Option<_>`; `Box<dyn Layer<Registry> + Send + Sync>` is what lets them
  compose through one `.with()` chain despite that. `Option<L>` itself implements `Layer`
  when `L: Layer` (a `None` layer is a no-op), which is what makes
  `.with(otel_layer)` valid even when OTLP isn't configured.
- **The OTel layer gets its own `LevelFilter::INFO`**, independent of whatever
  `EnvFilter`/console verbosity is active — see
  `references/tracing-subscriber-layers-and-filtering.md#per-layer-filtering-with-with_filter`
  for why local debug noise and exported trace volume usually shouldn't be the same
  knob.

## Dev vs. prod switching

The example switches on `cfg!(debug_assertions)` (true for `cargo build`/`cargo run`
without `--release`) combined with an `APP_ENV` escape hatch, so a debug binary can still
be forced into "prod" output shape for testing the JSON path locally, and a release binary
always gets prod behavior. Pick whatever signal matches how your deployment actually
distinguishes environments — an explicit `APP_ENV`/`ENVIRONMENT` variable read once at
startup is usually more reliable in practice than `debug_assertions` alone, since a
`cargo build --release` binary run locally for debugging is still "release" by that
signal but might want dev-shaped console output.

## A panic hook that logs through `tracing`

Rust's default panic behavior writes to stderr, invisible to whatever's aggregating your
structured logs unless stderr happens to be captured too. `std::panic::take_hook()` +
`std::panic::set_hook(...)` lets you route the panic message and location through
`tracing::error!` — so it shows up in the same JSON log stream and, if the panic happens
inside a span, attributed to that span's context — while still chaining to the *previous*
hook (`previous(panic_info)`) so the normal backtrace-on-`RUST_BACKTRACE=1` behavior isn't
lost. This does not change unwind/abort behavior at all; it only adds a log line before
whatever would have happened anyway.

## Shutdown ordering

1. **`SdkTracerProvider::shutdown()` first.** This flushes the `BatchSpanProcessor`'s
   remaining in-memory spans to the OTLP endpoint — network I/O that can block or fail,
   which is exactly why it should happen while the process is still fully alive and
   before anything else tears down.
2. **The `tracing-appender` `WorkerGuard` drops after.** Flushing to local disk doesn't
   depend on the network, so ordering it after the OTLP flush (rather than before, or
   concurrently) is not strictly required for correctness here, but keeping a single,
   deliberate order in one `Drop` impl (rather than relying on incidental field-drop
   order) makes the intent legible to the next person reading the code.
3. **`#[tokio::main]`'s runtime shuts down after `main` returns**, which is after
   `_guards` drops (it's a local in `main`, dropped at the end of the function body,
   before the generated wrapper tears down the runtime). This ordering is safe precisely
   *because* the SDK's batch processor runs its own dedicated OS thread rather than
   relying on the Tokio runtime (see the note on `rt-tokio` in
   `references/opentelemetry-otlp-distributed-tracing.md`) — the flush isn't racing
   against runtime shutdown.

## Pitfalls

- **`target: "..."` combined with a dotted field name in the same `event!`/`error!` call
  is a real macro-parsing ambiguity** in `tracing` 0.1.44 — confirmed by a real
  `cargo check` failure (`error: local ambiguity when calling macro 'error': multiple
  parsing options`). Wrap the field list in `{ }` (`tracing::error!(target: "panic", {
  a.b = 1, c.d = 2 }, "msg")`) to resolve it, or avoid the dotted names when also
  overriding `target`.
- **Don't bind the guard to `_`.** `let _guards = init_telemetry(...)` keeps the value
  alive until the end of `main`; `let _ = init_telemetry(...)` drops it immediately —
  shutting down tracing before your application does anything. This is the single most
  common way teams "lose" their traces and can't figure out why.
- **A `None` OTel layer must still type-check into the `.with()` chain.** Boxing every
  variant (`.boxed()`) and relying on `Option<L: Layer<S>>: Layer<S>` is the
  straightforward way to keep dev-without-a-collector and prod-with-a-collector as one
  code path instead of two separate `init_telemetry` functions that can drift apart.
- **`tracing_appender::rolling::daily("./logs", ...)` needs `./logs` to exist (or a path
  the process can create/write to).** Fine for a container with a writable filesystem;
  double-check permissions/paths before assuming this "just works" in whatever
  deployment environment you're targeting.
- **The panic hook logs, but does not stop the panic from unwinding/aborting.** If your
  service is meant to keep serving other requests after one task panics (typical for a
  Tokio-per-connection-task server), that's a `catch_unwind`/task-isolation concern
  separate from this hook — the hook only makes sure the panic is *visible* in your
  telemetry, it doesn't change process/task survival semantics.
- **`OTEL_EXPORTER_OTLP_ENDPOINT` here is read manually** (via `std::env::var`) to decide
  *whether* to build a provider at all. The OTLP exporter builders also read a family of
  standard `OTEL_*` environment variables themselves once you do build them (endpoint,
  headers, timeout, protocol) — if you set both the env var and call `.with_endpoint(...)`
  explicitly, the explicit builder call wins; know which one you're actually relying on
  rather than assuming.
