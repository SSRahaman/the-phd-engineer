# `anyhow` — type-erased, contextual errors for application crates

Version **1.0.103**, MSRV **1.68** (verified via `crates.io`/`docs.rs`,
2026-07-19). Install:

```bash
cargo add anyhow
```

```toml
[dependencies]
anyhow = "1.0"
```

## Why an application wants this instead of `thiserror`

At the top of a call stack — a `main()`, an HTTP handler, a scheduled job —
nobody is going to `match` on the specific failure kind anymore; the only
things left to do are log it, print it, and exit non-zero or return a 500.
Hand-maintaining a `thiserror` enum with one variant for every distinct
failure three layers of dependencies down is pure ceremony at that point.
`anyhow` gives you one error type, `.context()` for a readable causal chain,
and near-zero boilerplate — while still letting you propagate any
`std::error::Error`-implementing type (including every `thiserror` type in
your dependency tree) through `?` unchanged.

## The core type

```rust
pub type Result<T, E = Error> = core::result::Result<T, E>;
```

`anyhow::Result<T>` is `Result<T, anyhow::Error>`. `anyhow::Error` is "a trait
object based error type" — internally a boxed `dyn std::error::Error + Send +
Sync + 'static` plus a captured backtrace — that any error satisfying that
bound converts into automatically via `?`:

```rust
use anyhow::Result;

fn get_cluster_info() -> Result<ClusterMap> {
    let config = std::fs::read_to_string("cluster.json")?;
    let map: ClusterMap = serde_json::from_str(&config)?;
    Ok(map)
}
```

(Verbatim shape from the `anyhow` docs — two totally unrelated error types,
`io::Error` and a `serde_json::Error`, both propagate through the same `?`
with zero glue code, because `anyhow::Error: From<E> for any E: Error + Send
+ Sync + 'static`.)

## Constructing errors: `anyhow!`, `bail!`, `ensure!`

```rust
use anyhow::{anyhow, bail, ensure, Result};

fn check(n: i32) -> Result<()> {
    if n < 0 {
        bail!("n must not be negative, got {n}"); // return Err(...) early
    }
    ensure!(n != 13, "13 is not an allowed value"); // bail! if the condition is false
    if n > 1000 {
        return Err(anyhow!("n = {n} is suspiciously large"));
    }
    Ok(())
}
```

`anyhow!(...)` builds an ad-hoc `anyhow::Error` from a format string (or
wraps an existing non-`anyhow` error value). `bail!(...)` is `return
Err(anyhow!(...))`. `ensure!(cond, ...)` is `if !cond { bail!(...) }`. Reach
for these for the "this shouldn't happen and I have no reusable error type
for it" case — a `thiserror` variant is still the better choice if the same
failure needs to be produced (and matched) from more than one place.

## `.context()` vs `.with_context()` — and why the distinction matters

```rust
use anyhow::{Context, Result};

fn read_instrs(path: &str) -> Result<Vec<Instruction>> {
    let content = std::fs::read(path)
        .with_context(|| format!("Failed to read instrs from {path}"))?;
    // ...
}
```

Output on failure (this exact chain is anyhow's documented example):

```text
Error: Failed to read instrs from ./path/to/instrs.json

Caused by:
    No such file or directory (os error 2)
```

Both methods come from the `Context` trait and both return
`Result<T, anyhow::Error>`:

```rust
fn context<C>(self, context: C) -> Result<T, Error>
where
    C: Display + Send + Sync + 'static;

fn with_context<C, F>(self, f: F) -> Result<T, Error>
where
    C: Display + Send + Sync + 'static,
    F: FnOnce() -> C;
```

**`context(...)` takes its argument eagerly** — it's an ordinary function
argument, evaluated every time the line runs, `Ok` or `Err`. `with_context(||
...)` takes a closure that only runs on the `Err` path. Rule of thumb: use
`.context("a static string literal")` freely (cheap either way), but always
use `.with_context(|| format!(...))` the moment the message needs
allocation or computation — otherwise you pay for a `format!()` call on every
single success too.

## Downcasting back to a concrete type

`anyhow::Error` is type-erased, but it doesn't forget what's actually inside
it — you can recover the original concrete error when a caller genuinely
needs to branch on it (for example, to pick a process exit code):

```rust
match root_cause.downcast_ref::<DataStoreError>() {
    Some(DataStoreError::Censored(_)) => Ok(Poll::Ready(REDACTED_CONTENT)),
    None => Err(error),
}
```

Full method surface on `anyhow::Error` (confirmed against `docs.rs`):

| Method | Signature | Use |
|---|---|---|
| `.downcast::<E>()` | `fn downcast<E>(self) -> Result<E, Self> where E: Display + Debug + Send + Sync + 'static` | Consume the `Error`, get the concrete `E` back (or the `Error` back if it wasn't an `E`) |
| `.downcast_ref::<E>()` | `fn downcast_ref<E>(&self) -> Option<&E>` | Borrow-check without consuming — the common case |
| `.downcast_mut::<E>()` | `fn downcast_mut<E>(&mut self) -> Option<&mut E>` | Mutable access to the concrete error |
| `.is::<E>()` | `fn is<E>(&self) -> bool` | Just check the kind, no extraction |
| `.chain()` | `fn chain(&self) -> Chain<'_>` | Iterate this error and every `source()` beneath it — for custom logging/printing |
| `.root_cause()` | `fn root_cause(&self) -> &(dyn StdError + 'static)` | The deepest error in the chain |
| `.backtrace()` | `fn backtrace(&self) -> &Backtrace` | The captured backtrace (see below) |

## Backtraces work on stable — no nightly feature required

This is the sharpest contrast with `thiserror` (whose `#[backtrace]`
attribute needs nightly, see `references/thiserror-for-libraries.md`):
`anyhow` captures its own `std::backtrace::Backtrace` (stable since Rust
1.65) directly, independent of the still-unstable `Error::provide`. Control
it the same way you'd control a panic backtrace:

```bash
RUST_BACKTRACE=1 cargo run        # backtraces for panics AND anyhow errors
RUST_LIB_BACKTRACE=1 cargo run    # backtraces for anyhow errors only
```

If neither variable is set, capture is a no-op (cheap) — anyhow follows the
same convention as `std::backtrace::Backtrace::capture()` itself.

## `main() -> anyhow::Result<()>`

```rust
use std::path::Path;

use anyhow::{Context, Result};

fn main() -> Result<()> {
    let config = kvstore_core::load(Path::new("kvctl.conf"))
        .context("failed to load config")?;
    println!("{config:?}");
    Ok(())
}
```

When `main` returns `Err`, the Rust runtime prints it with `{:?}` (`Debug`),
and `anyhow::Error`'s `Debug` impl is specifically written to render the full
context chain (the "Caused by:" block shown above) instead of a raw struct
dump — this is why applications almost always prefer `anyhow::Result<()>`
over `Result<(), Box<dyn Error>>` for `main`: the default `Box<dyn Error>`
`Debug` output has no such chain formatting.

## `no_std` support

```toml
[dependencies]
anyhow = { version = "1.0", default-features = false }
```

Requires a global allocator; on `no_std` you sometimes need
`.map_err(anyhow::Error::msg)` for error types that don't implement the full
`std::error::Error` bound anyhow otherwise relies on.

```toml
# kvctl/Cargo.toml — full example continues in
# references/workspace-error-architecture.md
[package]
name = "kvctl"
version = "0.1.0"
edition = "2024"

[dependencies]
anyhow = "1.0"
kvstore-core = { path = "../kvstore-core" }
```

## Gotchas

- **Don't put `anyhow::Error` in a library's public function signature.**
  Every caller is then forced to depend on `anyhow` and loses the ability to
  `match` on your failure modes. `anyhow` belongs at application boundaries,
  not inside reusable crates — see `references/workspace-error-architecture.md`
  for exactly where to draw that line in a multi-crate workspace.
- **`downcast::<E>()` needs the exact concrete `E`**, not a trait object or a
  supertype — if the error was wrapped an extra layer deeper than you expect
  (e.g. inside another `anyhow::Error` via `.context()`, which does NOT
  itself introduce a new concrete type — `.context()` wraps the message, not
  the type), double check what's actually stored before assuming a downcast
  will fail.
- **`ensure!`/`bail!` build a fresh ad-hoc error with no `source()`.** If the
  failure has an underlying cause you already have in hand, prefer wrapping
  it with `?`/`.context()` over re-describing it from scratch with `bail!`.
