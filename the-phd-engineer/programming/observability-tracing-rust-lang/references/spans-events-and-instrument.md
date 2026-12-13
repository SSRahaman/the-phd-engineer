# Spans, events, `#[instrument]`, and structured fields

Contents: [Spans vs events](#spans-vs-events) ·
[Creating spans by hand](#creating-spans-by-hand) ·
[`#[instrument]`: the full argument reference](#instrument-the-full-argument-reference) ·
[Structured fields: sigils, `Empty`, and `record`](#structured-fields-sigils-empty-and-record) ·
[Levels and targets](#levels-and-targets) ·
[How context "inheritance" actually works](#how-context-inheritance-actually-works) ·
[Async: `#[instrument]` vs `.instrument()` vs manual `.enter()`](#async-instrument-vs-instrument-vs-manual-enter) ·
[Pitfalls](#pitfalls)

All code below was compiled (`cargo check`, zero errors/warnings) against `tracing`
0.1.44 / `tracing-subscriber` 0.3.23 on Rust 1.97.1 before being written down.

## Spans vs events

A **span** represents a *period* of time with a beginning and an end — a function call,
an HTTP request, one GUI frame, one license-validation pass. A **span** can contain other
spans (nesting = causality) and can have events happen inside it. An **event**
represents a single *point* in time — the thing a `log::info!` call used to be. Events
don't nest; they happen *inside* whatever span (or spans) are currently open, and that's
how an event acquires context without you passing it explicitly:

```rust
use tracing::{info, info_span};

fn handle_request(request_id: u64) {
    let span = info_span!("handle_request", request_id);
    let _guard = span.enter(); // span is now "current" on this thread

    info!("started"); // this event is recorded as happening inside `handle_request`
    do_work();
    // `_guard` drops at end of scope, span exits
}

fn do_work() {
    // still inside `handle_request` even though this function never saw `request_id`
    info!("doing work");
}
```

Both `handle_request`'s "started"/"doing work" events show up attributed to
`request_id`'s span in any subscriber that cares to look — see
[How context "inheritance" actually works](#how-context-inheritance-actually-works). This
is the entire value proposition over `log`: a flat log line has no idea which request (or
which nested operation within that request) it belongs to under concurrency; a `tracing`
event always knows, because the span stack is tracked for you.

## Creating spans by hand

`span!(Level::INFO, "name", field = value, ...)` is the general form; `info_span!`,
`debug_span!`, `warn_span!`, `error_span!`, `trace_span!` are shorthand for a fixed level.
A span created but never entered records nothing — `.enter()` returns an RAII guard
(`Entered<'_>`) that marks the span "current" on **this thread** until dropped:

```rust
use tracing::info_span;

let span = info_span!("license_check", hardware_id = "HW-1234");
{
    let _guard = span.enter();
    // ... synchronous work only — see the async section below for why ...
} // span exits here
```

Prefer `#[instrument]` (next section) for whole functions — it's less error-prone than
manual `span!`/`.enter()` because the macro ties the guard's lifetime to the function body
for you and (critically) handles `async fn` correctly, which manual `.enter()` does not.

## `#[instrument]`: the full argument reference

`#[tracing::instrument]` wraps a function body in a span named after the function by
default, and records every argument as a field (via `Debug`) unless told not to. Every
argument below is real and was exercised in the compiled verification project:

| Argument | Meaning |
|---|---|
| `name = "..."` | Overrides the span's name (defaults to the function's name). |
| `level = "..."` | Sets the span's level — a `Level` constant, a string (`"trace"`..`"error"`), or `1`-`5`. Defaults to `INFO`. |
| `target = "..."` | Overrides the span's target metadata (defaults to the current module path). Useful for grouping — e.g. giving every crypto function `target = "crypto"` so `EnvFilter` can address them as a unit. |
| `skip(a, b, ...)` | Excludes the named arguments from being recorded as fields (they're still passed to the function normally — only the *recording* is skipped). |
| `skip_all` | Excludes every argument. Combine with `fields(...)` to opt specific ones back in. |
| `fields(key = value, ...)` | Adds extra fields beyond the function's arguments, or overrides how an argument is recorded (e.g. `fields(id = %id)` to force `Display` instead of the default `Debug`). Can declare a field as `tracing::field::Empty` to fill in later via `Span::current().record(...)`. |
| `err` | On `Result<T, E>` return, emits an `ERROR`-level event containing the `Err` value (via `Display` by default; `err(Debug)` for `Debug`) when the function returns `Err`. |
| `ret` | Emits an event containing the return value when the function returns (any type; add `ret(Debug)` to force `Debug` over the default). |
| `parent` | Explicitly sets the new span's parent (by another `Span` or `Id`) instead of inferring it from the current context — for cases like a background job that should attach to a specific request's trace rather than whatever happens to be "current" when it's spawned. |
| `follows_from` | Records a causal-but-not-parental relationship to another span (e.g. "this retry follows from that earlier attempt") without nesting it. |

```rust
#[tracing::instrument(
    level = "info",
    target = "crypto",
    skip(secret_key),                       // never record the key material
    fields(hardware_id = %hw_id, license_tier = tracing::field::Empty),
    err
)]
fn validate_license(hw_id: &str, secret_key: &[u8]) -> Result<(), std::io::Error> {
    let span = tracing::Span::current();
    span.record("license_tier", "pro"); // filled in once we know it

    if secret_key.is_empty() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "empty key"));
    }
    Ok(())
}

#[tracing::instrument(skip_all, ret)]
fn render_frame(frame_id: u64) -> u64 {
    frame_id + 1
}
```

`validate_license` records `hardware_id` (via `Display`, from the `%` sigil) up front and
`license_tier` once it's known partway through; on `Err` it also emits an `ERROR` event
with the error's `Display` output — all without a single manual `event!`/`log::error!`
call. `secret_key` never gets recorded anywhere because it's `skip`ped.

## Structured fields: sigils, `Empty`, and `record`

Field values must implement `tracing::Value` (implemented for primitives, `&str`, and
via the `field::debug()`/`field::display()` wrappers). The `?` and `%` sigils are shorthand
for those wrappers:

```rust
#[derive(Debug)]
struct LicensePayload { customer_id: u64 }

let payload = LicensePayload { customer_id: 42 };

// `?` records via fmt::Debug — equivalent to tracing::field::debug(&payload)
tracing::event!(tracing::Level::DEBUG, payload = ?payload);

// `%` records via fmt::Display — equivalent to tracing::field::display(&payload.customer_id)
tracing::event!(tracing::Level::DEBUG, customer_id = %payload.customer_id);
```

If a field's value isn't known when the span is created but will be known later, declare
it as `tracing::field::Empty` and fill it in with `Span::record`:

```rust
use tracing::{field, trace_span};

let span = trace_span!("my_span", greeting = "hello world", parting = field::Empty);
// ... later, once we know the value ...
span.record("parting", "goodbye world!");
```

`Span::record`'s real signature (confirmed against 0.1.44):

```rust
pub fn record<Q: field::AsField + ?Sized, V: field::Value>(&self, field: &Q, value: V) -> &Self
```

**All fields a span might ever record must be declared at span-creation time** (as a
real value or as `field::Empty`). Calling `.record()` with a field name that wasn't
declared up front silently does nothing — there is no error, the value is just dropped.
This is the single most common `#[instrument]`/`field::Empty` mistake: adding a
`span.record("new_field", ...)` call somewhere without also adding `new_field =
field::Empty` to the `fields(...)` list (or the function's own arguments) at the top.

## Levels and targets

`tracing::Level` has five variants, most-to-least verbose: `TRACE`, `DEBUG`, `INFO`,
`WARN`, `ERROR` (the opposite visual order from how they're usually listed — `TRACE` is
the *most* output, `ERROR` the least). Every span and event also carries a **target**, a
free-form string that defaults to the enclosing module path
(`your_crate::module::submodule`) and is what `EnvFilter` directives match against — see
`references/tracing-subscriber-layers-and-filtering.md`. Setting an explicit `target` (on
`#[instrument]` or `event!`) lets you group related spans/events under one filterable name
independent of where the code physically lives.

The convenience macros mirror `log`'s: `trace!`, `debug!`, `info!`, `warn!`, `error!` are
`event!(Level::X, ...)` shorthand, and `trace_span!` .. `error_span!` are the `span!`
equivalents. `event_enabled!(Level::DEBUG)` / `span_enabled!(...)` let you cheaply check
whether anything would even record a given level/target before doing expensive work to
compute a field — see `references/performance-and-compile-time-filtering.md`.

## How context "inheritance" actually works

It's tempting to imagine a child span or event literally *copies* its parent's fields.
It doesn't. What actually happens: `tracing-subscriber`'s `Registry` stores the full,
currently-open span stack per thread (a lock-free tree, each node holding that span's own
recorded fields in an `Extensions` map). When an event fires, a `Layer` that cares about
context — `fmt::Layer` printing `with_current_span`/`with_span_list`, or
`tracing-opentelemetry`'s `OpenTelemetryLayer` setting a trace's parent-child span links —
walks that stack from the event's span up through every ancestor (`SpanRef::scope()`,
leaf-to-root) and pulls in whatever fields each ancestor recorded. So:

- The **event itself** only ever contains the fields you explicitly gave it.
- **Any `Layer` that wants ancestry** (formatter, exporter) can reconstruct the full
  chain of open spans and their fields at the moment the event fired, because the
  `Registry` kept that tree — this is what makes a JSON log line's `"spans": [...]` array
  or an OTel trace's parent/child span links possible without you doing anything extra.
- This is also *why* `tracing-opentelemetry` "just works" as another `Layer` on the same
  `Registry` your `fmt` layer uses: both are reading the same span tree, they just render
  it differently (one to text/JSON, one to OTLP spans).

## Async: `#[instrument]` vs `.instrument()` vs manual `.enter()`

`#[instrument]` on an `async fn` does the right thing automatically — it wraps the
generated `Future` so the span is entered only while that future is actually being
polled, and exited (not dropped, just deactivated) whenever the future is suspended at an
`.await`. This compiled and behaves correctly:

```rust
#[tracing::instrument(skip_all)]
async fn fetch_entitlements(customer_id: u64) -> u64 {
    tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    tracing::info!(customer_id, "fetched");
    customer_id
}
```

When you can't use the attribute macro — e.g. attaching a span to a future you're about
to hand to `tokio::spawn` — use the `Instrument` trait's `.instrument(span)` combinator,
which does the same enter-only-while-polled wrapping manually:

```rust
use tracing::Instrument;

let span = tracing::info_span!("background_fetch");
tokio::spawn(fetch_entitlements(42).instrument(span)).await.unwrap();
```

## Pitfalls

- **Never hold a `span.enter()` guard across an `.await`.** `Entered<'_>` is a
  thread-local marker with no awareness of the async runtime; if the future is suspended
  and later resumed on a *different* OS thread (routine on a multi-threaded Tokio
  runtime), the guard's "current span" bookkeeping is now wrong for both threads. Use
  `#[instrument]` on the `async fn`, or `.instrument()` on the future — never manual
  `.enter()` spanning an `.await` point. (`tracing`'s own docs and clippy's
  `clippy::await_holding_span_guard` lint both call this out — if you see that lint,
  believe it.)
- **`#[instrument]` records every argument by default.** Anything `Debug` gets recorded
  automatically, including secrets, large buffers, or types with an expensive `Debug`
  impl. Default to `skip_all` on anything touching sensitive data and add fields back
  explicitly, rather than remembering to `skip` every sensitive parameter by name.
- **`record()` on an undeclared field is a silent no-op**, not an error — see above.
  If a value you expect to see isn't showing up, check that it was declared as
  `field::Empty` (or a real value) at span creation.
- **`target` is a plain string, not validated against real module paths** — a typo in an
  explicit `target = "..."` just means your `EnvFilter` directives silently never match
  it. Keep target strings consistent (a small enum of constants, or just the module path)
  rather than inventing new ones per call site.
- **A span with no subscriber interested in it is nearly free, but not literally free.**
  Constructing the `Span` still touches metadata; the expensive part (field formatting,
  allocation, export) only happens if something is listening — see
  `references/performance-and-compile-time-filtering.md` for the exact mechanism.
