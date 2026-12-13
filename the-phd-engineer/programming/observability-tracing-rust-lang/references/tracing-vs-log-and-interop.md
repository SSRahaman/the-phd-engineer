# `tracing` vs. plain `log`, and bidirectional interop

Contents: [Why `log` can't represent a trace](#why-log-cant-represent-a-trace) ·
[API compatibility, model incompatibility](#api-compatibility-model-incompatibility) ·
[Emitting: `tracing`'s `log`/`log-always` features](#emitting-tracings-loglog-always-features) ·
[Consuming: `tracing-log`'s `LogTracer`](#consuming-tracing-logs-logtracer) ·
[The infinite-recursion trap](#the-infinite-recursion-trap) ·
[When plain `log` is still the right call](#when-plain-log-is-still-the-right-call) ·
[Migration path for an existing `log`-based crate](#migration-path-for-an-existing-log-based-crate) ·
[Pitfalls](#pitfalls)

## Why `log` can't represent a trace

`log` (the `log` crate) models exactly one thing: a flat event with a level, a target,
and a formatted message. There is no concept of duration, no concept of nesting, and no
built-in way to know *which request* (or which nested operation within a request) an
individual line belongs to under concurrency — the classic workaround is manually
formatting a `request_id` into every message by hand, or reaching for thread-locals, both
of which fall apart the moment work is `.await`ed across threads on an async runtime.
`tracing` was built specifically to fix this: a **span** is duration-bearing and
nestable, an **event** happens inside whichever spans are open, and a `Subscriber` can
walk that structure to answer "what was going on when this happened" — which is exactly
the shape a distributed trace (see
`references/opentelemetry-otlp-distributed-tracing.md`) needs, and `log` structurally
cannot provide no matter how it's configured.

## API compatibility, model incompatibility

`tracing` deliberately ships `trace!`/`debug!`/`info!`/`warn!`/`error!` macros that look
almost identical to `log`'s — call-site migration is often close to mechanical. What
doesn't come for free is restructuring flat log statements into spans that actually
capture the request/operation boundaries you care about; a search-and-replace from
`log::info!` to `tracing::info!` gets you `tracing`'s (slightly richer) event model but
none of the span/context value until you actually add `#[instrument]` or `span!` calls
around the operations that matter. Treat the macro swap as step one of two, not the whole
migration.

## Emitting: `tracing`'s `log`/`log-always` features

For a **library** that wants its diagnostics visible to consumers regardless of which
ecosystem they've standardized on, `tracing` provides two Cargo features:

- **`log`** — if no `tracing` `Subscriber` is currently active, invoking an event macro
  (or creating a span with fields) also emits a `log` record, so a consumer who only set
  up `env_logger`/`log`-based logging still sees your library's output.
- **`log-always`** — emits the `log` record unconditionally, even when a `tracing`
  `Subscriber` *is* active (normally redundant, since the subscriber already saw it).

```toml
[dependencies]
tracing = { version = "0.1.44", features = ["log"] }
```

This is a library-authoring concern — an application binary that already installs a
`tracing` subscriber generally doesn't need either feature.

## Consuming: `tracing-log`'s `LogTracer`

For the opposite direction — your application uses `tracing`, but a dependency (or three)
still calls into plain `log` — `tracing-log`'s `LogTracer` installs itself as a `log`
`Logger` implementation that converts every `log::Record` into a `tracing::Event`, so it
flows through your `tracing` subscriber (and, if attached, `tracing-opentelemetry`'s
`OpenTelemetryLayer`) like any other event:

```rust
tracing_log::LogTracer::init().expect("failed to install LogTracer");
```

Call this once, early in `main`, before installing your `tracing` subscriber. From that
point on, a dependency's `log::warn!("...")` shows up as a `tracing` event with the
dependency's module path as its target — filterable via `EnvFilter` exactly like your own
`tracing` events (`RUST_LOG=some_c_dependency=warn`). `LogTracer::init_with_filter(level)`
exists for capping the volume of bridged `log` records independent of your `EnvFilter`
setup — most dependencies emitting `log` records at `trace`/`debug` verbosity are not
information you want by default.

## The infinite-recursion trap

`tracing-log`'s own documentation calls this out explicitly: **don't enable `tracing`'s
`log` feature in the same process where `LogTracer` is also bridging `log` → `tracing`.**
`log` → `tracing` (via `LogTracer`) and `tracing` → `log` (via the `log` feature) pointed
at each other is exactly the setup for an event to bounce back and forth between the two
systems. In practice almost every application wants exactly one direction:
`LogTracer::init()` to pull `log`-based dependencies into a `tracing` pipeline, with
`tracing`'s own `log`/`log-always` features left off.

## When plain `log` is still the right call

This skill exists because production services benefit from spans, structured context,
and OTLP export — but that doesn't make `log` wrong for everything. A small, single-purpose
CLI tool with no concurrency, no nested operations worth naming, and no plan to ever
export a trace gets little from `tracing` beyond a slightly different macro name and a
mandatory subscriber-init call. Reach for `tracing` when at least one of these is true:
the program is concurrent/async and you need to know which task an event belongs to; you
want structured fields (queryable in a log platform) rather than a formatted string; or
distributed tracing is on the roadmap at all, even if not wired up yet — retrofitting
spans onto an already-shipped `log`-based codebase is real work, so if there's any chance
you'll want OTLP export later, start with `tracing`.

## Migration path for an existing `log`-based crate

1. Add `tracing` alongside `log` (they coexist fine); don't rip `log` out yet.
2. Bridge existing `log` output through `LogTracer::init()` so nothing regresses while
   migrating incrementally.
3. Convert call sites crate-by-crate: `log::info!` → `tracing::info!` is mechanical; while
   you're touching each call site, look for the enclosing function/operation that should
   become a `#[instrument]`d span instead of leaving every event flat.
4. Once a module is fully converted, remove its `log` dependency; keep `LogTracer` running
   as long as *any* dependency still emits plain `log` records.
5. Only then decide whether `tracing`'s `log`/`log-always` features are needed at all
   (usually: no, for an application; possibly yes, if you're migrating a *library* whose
   own downstream consumers might still be on plain `log`).

## Pitfalls

- **Don't combine `LogTracer` with `tracing`'s `log`/`log-always` features carelessly** —
  see [the infinite-recursion trap](#the-infinite-recursion-trap) above.
- **A mechanical `log::` → `tracing::` macro swap captures none of `tracing`'s actual
  value.** The event model is richer (structured fields vs. a formatted string) but the
  big win — spans, context, OTLP export — only shows up once you add real `#[instrument]`
  boundaries; budget for that as separate follow-up work, not something the macro rename
  gives you automatically.
- **`LogTracer::init()` must run before your `tracing` subscriber starts caring about
  the volume of bridged records** — a noisy dependency at `log::Level::Trace` can flood
  an unfiltered pipeline; prefer `init_with_filter` or scope it via `EnvFilter` targets
  rather than discovering the noise in production.
- **Neither direction is free.** Bridging has real per-record overhead (allocating a
  `tracing::Event` for every `log::Record`, or vice versa) — for a genuinely hot path
  inside a dependency you don't control, this is a reason to prefer a
  `tracing`-native alternative crate if one exists, not a reason to avoid bridging
  everywhere else.
