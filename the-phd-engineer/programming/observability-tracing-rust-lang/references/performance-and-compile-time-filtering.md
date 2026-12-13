# Performance: the interest check, lazy fields, and compile-time filtering

Contents: [The claim, and why it's usually true](#the-claim-and-why-its-usually-true) ·
[Ground truth from the macro source](#ground-truth-from-the-macro-source) ·
[The `log` feature's effect on that guarantee](#the-log-features-effect-on-that-guarantee) ·
[Compile-time filtering: `max_level_*`/`release_max_level_*`](#compile-time-filtering-max_level_release_max_level_) ·
[Runtime interest caching](#runtime-interest-caching) ·
[Guarding expensive field computation explicitly](#guarding-expensive-field-computation-explicitly) ·
[Span overhead in hot loops](#span-overhead-in-hot-loops) ·
[Pitfalls](#pitfalls)

Unlike the rest of this skill, this file's claims about *macro-internal* behavior are
verified by reading the actual `tracing` 0.1.44 source
(`~/.cargo/registry/.../tracing-0.1.44/src/macros.rs` and `src/level_filters.rs` after a
real `cargo check` pulled it down) rather than docs.rs summaries — stated explicitly
because this is exactly the kind of "how it actually works under the hood" claim that
gets oversimplified in blog posts.

## The claim, and why it's usually true

The commonly repeated claim is: "if nothing is listening, a `tracing` span/event's field
arguments are never evaluated — no allocation, no `Debug`/`Display` formatting, nothing."
This is **true by default**, and it's the concrete reason `tracing!` calls are considered
safe to leave in hot paths at `debug`/`trace` verbosity, unlike naively formatting a
string with `format!(...)` before checking whether anything will use it. But the claim
has one real precondition — see [The `log` feature's effect on that
guarantee](#the-log-features-effect-on-that-guarantee) below — worth knowing precisely
rather than trusting blindly.

## Ground truth from the macro source

`event!`'s expansion (simplified from the real macro in `macros.rs`) is structurally:

```rust
let enabled = /* compile-time check */ level_enabled!(LVL)
    && /* runtime check */ {
        let interest = __CALLSITE.interest();
        !interest.is_never() && __is_enabled(__CALLSITE.metadata(), interest)
    };

if enabled {
    // Field values are only constructed HERE — inside the `if enabled` branch.
    let value_set = valueset_all!(/* your field expressions */);
    Event::dispatch(/* ... */, &value_set);
} else {
    // The `log`-crate bridge path — see below.
    __tracing_log!(LVL, __CALLSITE, &valueset_all!(/* your field expressions */));
}
```

The critical detail is that `field = expensive_computation()` expressions are only
evaluated inside the `if enabled` branch. If `enabled` is `false`, that branch's code —
including every field-value expression in it — is simply never reached at runtime, and
if `enabled` is a **compile-time constant** `false` (next section), the whole branch is
dead code the compiler can remove entirely, so the expressions aren't even present in the
binary.

## The `log` feature's effect on that guarantee

`tracing`'s own source doc comment (`level_filters.rs`) states this precisely: *"if the
`log` feature is in use, some code may be generated for `log` records emitted by disabled
`tracing` events."* Confirmed by reading `__tracing_log!`'s two definitions:

```rust
// compiled when the "log" Cargo feature is OFF (the common default):
macro_rules! __tracing_log {
    ($level:expr, $callsite:expr, $value_set:expr) => {}; // — expands to nothing.
}

// compiled when the "log" Cargo feature is ON:
macro_rules! __tracing_log {
    ($level:expr, $callsite:expr, $value_set:expr) => {
        $crate::if_log_enabled! { $level, {
            // ... checks log::max_level() / logger.enabled(...), and only
            // THEN uses $value_set to build/emit a `log::Record` ...
        }}
    };
}
```

So: **with `tracing`'s `log` feature off** (typical for a service that doesn't need
`log`-crate bridging — see `references/tracing-vs-log-and-interop.md`), a disabled
event's `else` branch expands to nothing at all, and the "zero cost when disabled" claim
holds exactly as advertised. **With the `log` feature on**, the `else` branch's
`valueset_all!(...)` call *does* run for every disabled event — constructing the
`ValueSet` (evaluating your field-value expressions) so it can be handed to `log`'s own
gating (`log::max_level()`, `logger.enabled(...)`), which only *then* decides whether to
actually format/emit anything. In other words: turning on `log` interop trades away part
of the zero-cost-when-disabled guarantee, in exchange for dependency-`log` compatibility.
This is a deliberate, documented tradeoff, not a bug — just one worth knowing about if
you've enabled `log` interop *and* have expensive field expressions on a hot path.

## Compile-time filtering: `max_level_*`/`release_max_level_*`

`level_enabled!(LVL)` (the compile-time half of the `enabled` check above) expands to:

```rust
LVL <= tracing::level_filters::STATIC_MAX_LEVEL && LVL <= LevelFilter::current()
```

`STATIC_MAX_LEVEL` is a `const`, set by whichever of these Cargo features is enabled on
the `tracing` dependency (verified feature list, from the crate source doc comment):

```
max_level_off / max_level_error / max_level_warn / max_level_info / max_level_debug / max_level_trace
release_max_level_off / release_max_level_error / release_max_level_warn / release_max_level_info / release_max_level_debug / release_max_level_trace
```

The `max_level_*` set applies to debug builds, `release_max_level_*` to release builds
(`cfg(debug_assertions)` distinguishes them internally) — configured independently so you
can keep `trace`-level detail in dev while stripping it from what you ship:

```toml
[dependencies]
tracing = { version = "0.1.44", features = ["max_level_debug", "release_max_level_warn"] }
```

Because `LVL <= STATIC_MAX_LEVEL` becomes a compile-time-constant `false` for any level
above the configured ceiling, `enabled` in the macro expansion above becomes a
constant-`false` expression for that level, which makes the entire `if enabled { ... }`
branch **dead code** — eligible for full removal by the compiler, field expressions and
all. This is a real, verified compile-time strip, not just a fast runtime skip.

**These features are additive across the whole dependency graph** — Cargo features are
unified project-wide, so if *any* crate in the build (including a transitive dependency)
requests `release_max_level_debug`, every crate gets at least that ceiling in release
builds; if two crates request different ceilings, the least restrictive (highest max
level) wins, per normal Cargo feature-unification rules. The practical consequence: a
**library** crate setting `release_max_level_warn` on itself would cap what its own
instrumentation can ever show a downstream binary, even if that binary's own
`Cargo.toml` wants `trace`. Leave `max_level_*`/`release_max_level_*` decisions to the
final binary crate, not to libraries — a library that wants to suggest a sane default can
document the recommendation, but hard-coding the feature itself takes the choice away
from every consumer.

## Runtime interest caching

The other half of `enabled` — `__CALLSITE.interest()` — isn't a fresh poll of every
subscriber on every call. Each `event!`/`span!` call site is backed by a `static
Callsite`, and `Subscriber::register_callsite()` returns an `Interest` (`never()`,
`sometimes()`, or `always()`) that's cached at that callsite: if every active subscriber
says `never()`, the callsite is disabled outright until a new subscriber registers; if any
says `always()`, it's enabled outright; only `sometimes()` (used by filters whose
decision can depend on the specific span's fields, like `EnvFilter`'s
`target[span{field=value}]` directives) causes a real per-call filter evaluation. This is
what keeps a hot, frequently-hit call site cheap after the first hit, without you doing
anything — the caching is automatic and intrinsic to how `Callsite` works, not an opt-in.

## Guarding expensive field computation explicitly

The lazy-field-construction guarantee above covers ordinary `field = expr` arguments to
`event!`/`span!`/`#[instrument]`. It does **not** cover work you do yourself *before*
calling the macro — e.g. building a struct specifically to hand it to a field, or
serializing something to a `String` first "to make it easier to pass in":

```rust
// BAD: `expensive_summary()` runs unconditionally, tracing enabled or not —
// it's not inside the macro's own field-expression position at all.
let summary = expensive_summary(&state);
tracing::debug!(summary = %summary, "state snapshot");

// GOOD: the call is the field expression itself, so it's only evaluated
// inside the macro's own `if enabled` branch.
tracing::debug!(summary = %expensive_summary(&state), "state snapshot");
```

For cases where even that isn't enough — computing the argument requires several
statements, not one expression — check first with `event_enabled!`/`span_enabled!`:

```rust
if tracing::event_enabled!(tracing::Level::DEBUG) {
    let summary = expensive_multi_step_summary(&state);
    tracing::debug!(summary = %summary, "state snapshot");
}
```

`event_enabled!(LVL)` / `event_enabled!(target: "...", LVL)` and `span_enabled!(...)`
perform the same compile-time-plus-callsite-interest check the macros use internally,
letting you gate arbitrary surrounding code, not just a single field expression.

## Span overhead in hot loops

A span that's actually entered (not just constructed-and-dropped) does real,
non-negligible work when something is recording it: registering with the `Registry`,
allocating slab storage for its fields, and — if `OpenTelemetryLayer` is attached —
building an OTel span object. For a tight loop (thousands of iterations per frame, per
request), instrumenting every iteration individually usually costs more than it's worth;
prefer a span around the whole loop with aggregate fields (count, total duration) and
individual `event!` calls only for iterations that are actually interesting (an error, an
outlier duration), rather than a `#[instrument]`d span per iteration.

## Pitfalls

- **Don't assume "disabled means free" once `tracing`'s `log` feature is on.** Re-check
  [the section above](#the-log-features-effect-on-that-guarantee) — it changes the cost
  model for every disabled event in the process, not just the ones you care about
  bridging.
- **Doing expensive work *before* the macro call defeats the laziness entirely.** The
  guarantee is about expressions written directly as field values inside the macro
  invocation, not about code that happens to run near a tracing call.
- **A library setting its own `release_max_level_*` silently caps downstream
  visibility.** If you're debugging "why can't I see `trace`-level output from this
  dependency no matter what I set `RUST_LOG` to," check whether the dependency itself
  pinned a `max_level_*`/`release_max_level_*` feature — `RUST_LOG`/`EnvFilter` is a
  *runtime* filter and can't undo a *compile-time* ceiling.
- **Compile-time filtering is a blunt, whole-crate-graph instrument**, not a per-module
  scalpel — it can't express "strip `trace` from this one noisy dependency but keep it
  elsewhere." Use `EnvFilter` targets for that; reach for `max_level_*` only when you
  want a hard ceiling everywhere, usually only in `release_max_level_*` form to shrink a
  shipped binary.
- **Interest caching means a *new* subscriber attaching later (e.g. via `reload`, see
  `references/tracing-subscriber-layers-and-filtering.md`) correctly re-evaluates
  previously `never()`-cached callsites** — this is handled by the crate (registering a
  new subscriber invalidates the cache), not something you need to manage, but worth
  knowing if you're debugging why a `reload`'d filter seems to affect old call sites
  correctly.
