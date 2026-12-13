# `tracing-subscriber`: `Layer`/`Registry` composition, `fmt`, `EnvFilter`, JSON

Contents: [The composition model](#the-composition-model) ·
[Building a subscriber](#building-a-subscriber) ·
[The `fmt` layer: text output](#the-fmt-layer-text-output) ·
[JSON output](#json-output) ·
[`EnvFilter` and `RUST_LOG`](#envfilter-and-rust_log) ·
[Per-layer filtering with `.with_filter()`](#per-layer-filtering-with-with_filter) ·
[Non-blocking and file output via `tracing-appender`](#non-blocking-and-file-output-via-tracing-appender) ·
[Runtime-adjustable level with `reload`](#runtime-adjustable-level-with-reload) ·
[Pitfalls](#pitfalls)

All code below was compiled (`cargo check`, zero errors/warnings) against
`tracing-subscriber` 0.3.23 (features `env-filter`, `json`, `registry`, `fmt`) and
`tracing-appender` 0.2.5 on Rust 1.97.1.

## The composition model

`tracing` itself only defines the `Subscriber` trait (the thing that receives spans and
events) — it ships no implementation. `tracing-subscriber` provides the pieces almost
every real program actually uses:

- **`Registry`** — a `Subscriber` implementation whose only job is bookkeeping: it
  assigns span IDs and stores each span's data (via a lock-free sharded slab) in a tree
  that mirrors the actual open-span nesting. `Registry` also implements `LookupSpan`,
  which is what lets other components read that tree back out.
- **`Layer`** — a trait for something that *observes* a `Registry` (or another `Layer`)
  without owning the storage. Multiple `Layer`s can wrap the same `Registry`
  simultaneously, each doing something different with the same stream of spans/events:
  one formats to a terminal, one writes JSON to a file, one exports to OTLP. This is the
  entire reason `tracing-opentelemetry` can bolt distributed tracing onto an
  already-`tracing`-instrumented codebase as *one more `Layer`* instead of a rewrite.
- **`SubscriberExt::with()`** — the method that stacks a `Layer` onto a `Registry` (or
  onto an already-layered stack), building up a `Layered<A, Layered<B, Registry>>` type
  one call at a time.
- **`SubscriberInitExt::init()`/`.try_init()`** — installs the finished stack as the
  process-global default subscriber. `init()` panics if a global default is already set
  (e.g. called twice, or in a test harness that already installed one); `try_init()`
  returns a `Result` instead.

```rust
use tracing_subscriber::{Registry, layer::SubscriberExt, util::SubscriberInitExt};

Registry::default()
    .with(tracing_subscriber::EnvFilter::new("info"))
    .with(tracing_subscriber::fmt::layer())
    .init();
```

## Building a subscriber

Order matters for `Layer`s that filter (like `EnvFilter`): `Layer`s are visited in the
order they were added via `.with()`, and a `Layer`'s own filtering (whether via a
[per-layer `Filter`](#per-layer-filtering-with-with_filter) or a bare `EnvFilter` layer)
determines whether *later* layers in the stack even see that span/event. Putting a broad
`EnvFilter` first, before `fmt`/OTel layers, is the normal shape — it acts as the global
gate, and per-layer filters (next section) narrow further from there.

`tracing_subscriber::fmt()` (the free function, not `fmt::layer()`) is a separate
convenience path that builds a single all-in-one `Subscriber` without `Registry`/`Layer`
composition at all — fine for a quick CLI tool, but it can't be combined with
`tracing-opentelemetry`'s `Layer`. Anything that needs OTLP export needs the
`Registry` + `.with()` shape shown throughout this skill.

## The `fmt` layer: text output

`tracing_subscriber::fmt::layer()` returns a builder (`fmt::Layer`) with the same
configuration surface as the `fmt()` convenience subscriber. Verified builder methods:

| Method | Effect |
|---|---|
| `.with_target(bool)` | Show/hide the event's target (module path) in output. |
| `.with_thread_ids(bool)` / `.with_thread_names(bool)` | Show the OS thread ID / name. |
| `.with_file(bool)` / `.with_line_number(bool)` | Show the source file/line of the event call site. |
| `.with_ansi(bool)` | Emit ANSI color escapes (auto-detects a terminal by default; force off for log files). |
| `.with_writer(make_writer)` | Where output goes — `std::io::stdout`, `std::io::stderr`, or a `tracing-appender` writer (below). |
| `.with_max_level(filter)` | A hard ceiling independent of `EnvFilter` — rarely needed since `EnvFilter` (or a per-layer `Filter`) normally does this job. |
| `.with_env_filter(filter)` | (feature `env-filter`) Attaches an `EnvFilter` directly to this layer instead of layering it separately. |
| `.compact()` / `.pretty()` | Alternate human-readable formats — `.compact()` is denser (good for high-volume local dev logs), `.pretty()` is multi-line and easier to read for one-off debugging. |

```rust
let fmt_layer = tracing_subscriber::fmt::layer()
    .with_target(true)
    .with_thread_ids(true)
    .with_ansi(std::io::IsTerminal::is_terminal(&std::io::stdout()));
```

## JSON output

Add the `json` feature and call `.json()` to switch the formatter — everything else
above still applies (writer, target, thread info):

```rust
let json_layer = tracing_subscriber::fmt::layer()
    .json()
    .with_current_span(true)   // include the immediately-enclosing span's fields
    .with_span_list(true)      // include every open ancestor span, root to leaf
    .with_target(true);
```

`.with_current_span(bool)` and `.with_span_list(bool)` are JSON-only (feature-gated on
`json`) and control exactly how much of the ancestor chain described in
`references/spans-events-and-instrument.md#how-context-inheritance-actually-works` gets
materialized into each JSON line. `.flatten_event(bool)` puts the event's own fields at
the top level of the JSON object instead of nested under a `"fields"` key — useful when a
downstream log pipeline (e.g. one built around plain JSON field extraction) expects flat
keys. A representative line with both `with_current_span` and `with_span_list` on looks
like:

```json
{
  "timestamp": "2026-07-19T10:22:31.442Z",
  "level": "INFO",
  "fields": { "message": "validating" },
  "target": "crypto",
  "span": { "hardware_id": "HW-1234", "name": "validate_license" },
  "spans": [{ "request_id": 42, "name": "handle_request" }, { "hardware_id": "HW-1234", "name": "validate_license" }]
}
```

This is what most log platforms (Datadog, Elastic, an OTel Collector's filelog receiver)
expect to ingest — structured JSON with the span context already flattened in, no
regex log parsing required on the receiving end.

## `EnvFilter` and `RUST_LOG`

`EnvFilter` reads directives from an environment variable (`RUST_LOG` by default) or a
literal string. Directive grammar:

```
target[span{field=value}]=level
```

Every part except `level` is optional, and directives are comma-separated, evaluated
left to right with **more specific directives overriding less specific ones** for the
same scope:

```bash
# global default: warn and above
RUST_LOG=warn

# global warn, but this crate's crypto module at debug
RUST_LOG=warn,my_app::crypto=debug

# only inside spans named `validate_license`, everything is trace-level
RUST_LOG=warn,[validate_license]=trace

# only inside `validate_license` spans where the `hardware_id` field equals a value
RUST_LOG='warn,[validate_license{hardware_id="HW-1234"}]=trace'
```

Constructors:

```rust
use tracing_subscriber::EnvFilter;

EnvFilter::new("info");                        // lossy — invalid directives are ignored
EnvFilter::try_new("info")?;                    // strict — returns Err on invalid syntax
EnvFilter::from_default_env();                  // reads RUST_LOG, lossy
EnvFilter::try_from_default_env();               // reads RUST_LOG, strict, Err if unset/invalid
EnvFilter::from_env("MY_APP_LOG");               // reads a custom var name
EnvFilter::try_from_env("MY_APP_LOG");

// builder form, for setting a default when the env var is absent:
EnvFilter::builder()
    .with_default_directive(tracing_subscriber::filter::LevelFilter::INFO.into())
    .with_env_var("MY_APP_LOG")
    .parse_lossy(std::env::var("MY_APP_LOG").unwrap_or_default());
```

The idiom used throughout this skill —
`EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"))` — reads
`RUST_LOG` if set and valid, and falls back to a sane `info` default in dev/prod
environments where the operator hasn't set anything.

## Per-layer filtering with `.with_filter()`

Every `Layer` can carry its *own* independent `Filter` via `.with_filter(...)`, separate
from any global `EnvFilter` layered elsewhere in the stack. This matters because your
local console and your OTLP export usually want different verbosity — e.g. `debug` on the
terminal while developing, but only `info`-and-above shipped to a trace backend to control
cost/cardinality:

```rust
use tracing_subscriber::{Layer, filter::LevelFilter};

let otel_layer = tracing_opentelemetry::layer()
    .with_tracer(tracer)
    .with_filter(LevelFilter::INFO); // independent of whatever the console gets
```

This compiled and is the recommended shape any time the export layer and the local
formatter shouldn't share one verbosity.

## Non-blocking and file output via `tracing-appender`

Formatting and writing on the same thread that's doing application work adds latency to
every instrumented call — `tracing-appender` moves the actual I/O to a dedicated worker
thread over a channel:

```rust
let file_appender = tracing_appender::rolling::daily("/var/log/myapp", "myapp.log");
let (non_blocking, _guard) = tracing_appender::non_blocking(file_appender);

let file_layer = tracing_subscriber::fmt::layer()
    .json()
    .with_writer(non_blocking);
```

`rolling::daily`/`hourly`/`minutely`/`never` all return a `RollingFileAppender` that
implements `std::io::Write` directly (usable as a blocking writer on its own) or wrapped
via `non_blocking(...)` for the async-write version. `non_blocking()` returns
`(NonBlocking, WorkerGuard)` — **the `WorkerGuard` must be kept alive for the life of the
program** (store it next to your OTel shutdown guard, per
`references/production-subscriber-init-recipes.md`); when it drops, it flushes and stops
the worker thread. Dropping it too early (e.g. at the end of an `init()` function instead
of returning it to `main`) silently truncates your logs on shutdown — the single most
common `tracing-appender` bug.

## Runtime-adjustable level with `reload`

`tracing_subscriber::reload::Layer` wraps a filter (or any `Layer`) so it can be swapped
out after the subscriber is already installed — the shape you want behind an admin
endpoint or a signal handler that bumps verbosity without a restart:

```rust
use tracing_subscriber::{filter::LevelFilter, reload, layer::SubscriberExt, util::SubscriberInitExt};

let (filter, reload_handle) = reload::Layer::new(LevelFilter::WARN);

tracing_subscriber::registry()
    .with(filter)
    .with(tracing_subscriber::fmt::layer())
    .init();

tracing::info!("ignored — filter is WARN");

// later, e.g. from an admin HTTP handler:
reload_handle.modify(|f| *f = LevelFilter::INFO);

tracing::info!("now recorded");
```

`reload::Layer::new(inner)` returns `(wrapped_layer, Handle<Inner, S>)`; `Handle::modify`
takes a closure over `&mut Inner`. This adds a small amount of overhead (an `RwLock` read
per event) versus a static filter — only reach for it where runtime reconfiguration is a
real requirement, not by default everywhere.

## Pitfalls

- **`tracing_subscriber::fmt()` (the convenience subscriber) and `fmt::layer()` (the
  composable `Layer`) look similar but aren't interchangeable** — only the `Layer` form
  can sit next to `tracing-opentelemetry`'s `OpenTelemetryLayer` on a shared `Registry`.
  If OTLP export is anywhere on the roadmap, start with `Registry` + `.with()` even for a
  console-only MVP, so adding the OTel layer later is additive.
- **`init()` panics if a global default subscriber is already set.** This bites test
  suites (each test module trying to `init()` its own) and any code path that could run
  twice — use `try_init()` and ignore/log the `Err` in anything that isn't guaranteed to
  run exactly once, or install a subscriber once in a `#[ctor]`/`once_cell`-guarded
  helper shared by tests.
- **A broad `EnvFilter` directive with no target (e.g. `RUST_LOG=debug`) applies to every
  dependency in the binary**, not just your crate — this is frequently far noisier and
  slower than intended. Scope directives (`my_crate=debug,warn`) rather than reaching for
  a bare level.
- **Dropping a `tracing-appender` `WorkerGuard` early silently drops buffered log
  lines.** It must live at least as long as the last line you want flushed — return it
  from your init function all the way to a binding in `main` that isn't dropped until
  shutdown.
- **`.with_ansi(true)` unconditionally, in a context that isn't a real terminal** (piped
  to a file, captured by a log collector, running under `systemd`), litters output with
  escape codes. Gate it on `IsTerminal::is_terminal(&stdout())` or an explicit
  `NO_COLOR`/env check, and always disable it for JSON output regardless.
- **Two `Layer`s each filtering independently can both be right and still surprise you**
  — a per-layer `.with_filter()` on the OTel layer plus a separate global `EnvFilter`
  earlier in the stack means an event has to pass *both* gates to reach OTLP. That's
  usually what you want (cheap local debug logging, expensive/sampled export) but is
  worth being deliberate about rather than debugging "why isn't this span exported"
  without remembering the second filter exists.
