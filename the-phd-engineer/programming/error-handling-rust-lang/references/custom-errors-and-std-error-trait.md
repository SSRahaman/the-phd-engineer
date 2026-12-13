# Hand-implementing `std::error::Error`

Source: [`std::error::Error`](https://doc.rust-lang.org/std/error/trait.Error.html),
verified against current stable `doc.rust-lang.org` (2026-07-19). Read this
before `references/thiserror-for-libraries.md` — `thiserror` generates
exactly the code shown here; understanding it by hand makes the derive
attributes obvious instead of magic.

## The trait, verbatim

```rust
pub trait Error: Debug + Display {
    fn source(&self) -> Option<&(dyn Error + 'static)> { ... }

    // Deprecated since 1.42.0 — use Display / to_string() instead
    fn description(&self) -> &str { ... }
    // Deprecated since 1.33.0 — superseded by source()
    fn cause(&self) -> Option<&dyn Error> { ... }

    // Nightly-only, tracking issue #99301 (error_generic_member_access) —
    // do not rely on this being callable on stable Rust today.
    fn provide<'a>(&'a self, request: &mut Request<'a>) { ... }
}
```

Everything required is two supertraits: **`Debug` and `Display`**. That's the
entire contract — `#[derive(Debug)]` plus a hand-written `Display` impl plus
an empty `impl Error for YourType {}` is a complete, valid error type. The
`source()` method is the only piece of real behavior most error types need to
provide themselves.

### `provide()` is not usable on stable Rust today

`provide()` exists to let a `dyn Error` trait object expose typed data (like
a `Backtrace`) to a caller holding only the trait object, without a
downcast. It's gated behind the unstable `error_generic_member_access`
feature and has been since it landed — confirmed against the live stable
docs as of this writing. This is exactly why `thiserror`'s `#[backtrace]`
attribute needs a nightly compiler (see
`references/thiserror-for-libraries.md`): it implements `provide()` to wire
the backtrace through. If you need a backtrace field today on stable, store
it as a plain field and expose it with your own method — don't reach for
`provide()`.

## Error message style (from the std docs)

> Error messages are typically concise lowercase sentences without trailing
> punctuation.

Example given: `"invalid digit found in string"`. Follow this even in
hand-rolled `Display` impls — it keeps your errors composable when something
else wraps them in a sentence (`anyhow`'s `.context()` chain, log lines,
etc.), and it matches every error message you'll see from `std` itself.

## A complete hand-rolled error type

This is the manual equivalent of the `KvError` enum built with `thiserror` in
`references/thiserror-for-libraries.md` — same shape, no macro, so you can
see every piece `#[derive(Error)]` writes for you:

```rust
use std::fmt;
use std::error::Error;
use std::io;

#[derive(Debug)]
pub enum ConfigError {
    Io(io::Error),
    MissingKey { key: String },
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::Io(_) => write!(f, "could not read config file"),
            ConfigError::MissingKey { key } => write!(f, "missing required key `{key}`"),
        }
    }
}

impl Error for ConfigError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            ConfigError::Io(source) => Some(source),
            ConfigError::MissingKey { .. } => None,
        }
    }
}

impl From<io::Error> for ConfigError {
    fn from(source: io::Error) -> Self {
        ConfigError::Io(source)
    }
}
```

Four pieces, each doing one job:

1. `#[derive(Debug)]` — required by the `Error` supertrait bound.
2. `impl Display` — the human-readable message; deliberately does **not**
   also print the `io::Error`'s message (see the wrapping rule below).
3. `impl Error { fn source(...) }` — exposes the underlying cause so callers
   (and `anyhow`'s `.chain()`) can walk the full error chain.
4. `impl From<io::Error>` — lets `?` convert an `io::Error` into a
   `ConfigError` automatically. This is the single method `#[from]`
   generates.

### The wrapping rule

From the std docs: when an error type wraps an underlying error, that
underlying error should be surfaced through **either** `source()` **or**
`Display` — not both. `ConfigError::Io`'s `Display` impl says only "could not
read config file" and leaves the `io::Error`'s own message (e.g. "No such
file or directory (os error 2)") to be surfaced via `source()`. Something
consuming the chain (a logger, `anyhow`'s report printer) prints both levels;
duplicating the inner message inside the outer `Display` makes every log line
redundant.

## `#[non_exhaustive]` on public error enums

```rust
#[non_exhaustive]
#[derive(Debug)]
pub enum ConfigError {
    Io(io::Error),
    MissingKey { key: String },
}
```

Without `#[non_exhaustive]`, adding a new variant to a public enum is a
semver-breaking change — every downstream exhaustive `match` stops compiling.
With it, downstream code can still name and construct existing variants and
match on them individually, but the compiler *requires* a wildcard `_` arm,
so a new variant you add later doesn't break anyone. Put this on essentially
every public error enum you intend to evolve — including one built with
`#[derive(thiserror::Error)]`, where it composes fine with the derive.

## `Box<dyn Error>` — and why `+ Send + Sync + 'static` matters

`Box<dyn Error>` is the simplest possible "any error" type, useful for
`fn main() -> Result<(), Box<dyn Error>>` and quick scripts. In library code
that might cross a thread boundary, prefer:

```rust
pub type BoxError = Box<dyn Error + Send + Sync + 'static>;
```

Plain `Box<dyn Error>` is not required to be `Send`/`Sync`, so it can't be
stored in a `std::sync::Mutex`, sent across a `std::thread::spawn` boundary,
or converted into an `anyhow::Error` (which requires `Send + Sync + 'static`
on anything it wraps — see `references/anyhow-for-applications.md`). Adding
the bounds up front avoids a painful type-signature change later when the
error needs to travel across threads.

```toml
# Cargo.toml — no dependencies, std only
[package]
name = "custom-error-demo"
version = "0.1.0"
edition = "2024"
```

## Gotcha

`impl Error for ConfigError {}` (empty body) is valid — `source()` defaults
to `None` — but silently dropping the `source()` override is exactly how
error chains go missing. If your enum wraps another error, always override
`source()`; don't rely on the default.
