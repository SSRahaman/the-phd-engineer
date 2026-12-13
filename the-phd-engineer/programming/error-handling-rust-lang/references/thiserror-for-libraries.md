# `thiserror` — typed, matchable errors for library crates

Version **2.0.18**, MSRV **1.68** (verified via `crates.io`/`docs.rs`,
2026-07-19). Install:

```bash
cargo add thiserror
```

```toml
[dependencies]
thiserror = "2.0"
```

## Why a library wants this instead of `anyhow`

A library's error type is part of its public API. If you return
`anyhow::Error` or `Box<dyn Error>` from a public function, every caller that
needs to react differently to "the config file is missing" versus "the port
number wasn't a valid integer" is stuck parsing your `Display` string. A
`thiserror` enum keeps each failure mode as a distinct, `match`-able variant
— callers get a stable, typed contract, and you get `#[derive(Error)]`
generating the `Display` + `std::error::Error` boilerplate shown by hand in
`references/custom-errors-and-std-error-trait.md`.

`thiserror`'s own pitch, confirmed from its docs: it's "a convenient derive
macro for the standard library's `std::error::Error` trait" whose generated
code does not appear in your public API — you can freely swap a
`#[derive(Error)]` variant for a hand-written `impl Error` later (or vice
versa) without it being a breaking change for your callers.

## The full attribute set

```rust
use thiserror::Error;

#[derive(Error, Debug)]
pub enum DataStoreError {
    #[error("data store disconnected")]
    Disconnect(#[from] io::Error),
    #[error("the data for key `{0}` is not available")]
    Redaction(String),
    #[error("unknown data store error")]
    Unknown,
}
```

(Verbatim from the `thiserror` README — the canonical shape.)

| Attribute | Meaning |
|---|---|
| `#[error("...")]` | Generates the `Display` impl. Supports named-field interpolation (`{var}`), positional tuple-field interpolation (`{0}`), `Debug`-formatted interpolation (`{var:?}`, `{0:?}`), and arbitrary extra expressions: `#[error("invalid frames {0} (expected < {max})", max = i32::MAX)]`. |
| `#[from]` | Generates `impl From<FieldType> for YourEnum` targeting this variant — this is what makes `?` auto-convert into it. **The variant must not contain any field besides the source error itself** (plus, optionally, a `Backtrace`-typed field — see below); the generated `From` impl only receives one value, so it has nowhere to put anything else. `#[from]` implies `#[source]`. |
| `#[source]` | Marks a field (of any name, not just `source`) as the error returned by `source()`. Use this instead of `#[from]` when you need to attach *additional* context fields alongside the underlying error (see `InvalidValue` below) — `#[from]` alone can't do that. |
| `#[transparent]` | Forwards both `Display` and `source()` straight through to the single inner field, adding no message of its own. Useful for a "pass-through" variant that unifies another crate's error type into yours without editorializing. |
| `#[backtrace]` | Marks a `Backtrace`-typed field to be populated automatically. **Requires a nightly compiler** — it relies on `std::error::Error::provide`, which is still gated behind the unstable `error_generic_member_access` feature (tracking issue [#99301](https://github.com/rust-lang/rust/issues/99301)) as of current stable Rust. On stable, skip this attribute; capture a backtrace manually with `std::backtrace::Backtrace::capture()` (stable since 1.65) into a plain field instead. |

Works on enums, structs with named fields, tuple structs, and unit structs —
not just enums.

## A complete library error type

This is the `kvstore-core` error type used throughout this collection's
workspace example (`references/workspace-error-architecture.md`):

```rust
use std::num::ParseIntError;

use thiserror::Error;

#[derive(Error, Debug)]
#[non_exhaustive]
pub enum KvError {
    #[error("could not read config file")]
    Io(#[from] std::io::Error),

    #[error("missing required key `{key}`")]
    MissingKey { key: String },

    #[error("key `{key}` is not a valid integer")]
    InvalidValue {
        key: String,
        #[source]
        source: ParseIntError,
    },
}
```

Note the difference between `Io` and `InvalidValue`: `Io` uses `#[from]`
because an `io::Error` alone is all the context needed to build the variant.
`InvalidValue` uses `#[source]` instead, because it needs to carry the `key`
name *alongside* the `ParseIntError` — something `#[from]`'s single-field
constraint can't express. You build `InvalidValue` explicitly:

```rust
raw.trim()
    .parse::<i64>()
    .map_err(|source| KvError::InvalidValue {
        key: key.to_string(),
        source,
    })?
```

while `Io` is built implicitly, just by `?`:

```rust
let text = std::fs::read_to_string(path)?; // io::Error -> KvError::Io, automatically
```

## Matching on variants for recovery

This is the entire point of a typed library error — the caller gets to
*decide* what each failure mode means for it, rather than treating every
error identically. Sketch of the shape (the complete, compiling version — an
`anyhow`-based `main` that calls this — is built out in
`references/workspace-error-architecture.md`):

```rust
let port = match kvstore_core::get_int(&config, "port") {
    Ok(p) => p,
    Err(KvError::MissingKey { .. }) => {
        eprintln!("no `port` key found, defaulting to 8080");
        8080
    }
    Err(e) => /* MissingValue and Io both fall here: propagate, don't guess */ return Err(e.into()),
};
```

`MissingKey` is recoverable — the caller has a sensible default. `InvalidValue`
and `Io` are not — a malformed or unreadable config isn't something to paper
over with a default, so they propagate. Because `#[non_exhaustive]` is set on
`KvError`, this `match` needs (and has) a catch-all arm — the crate author can
add a new variant later without breaking this call site.

```toml
# kvstore-core/Cargo.toml
[package]
name = "kvstore-core"
version = "0.1.0"
edition = "2024"

[dependencies]
thiserror = "2.0"
```

```rust
// kvstore-core/src/lib.rs
use std::collections::HashMap;
use std::fs;
use std::num::ParseIntError;
use std::path::Path;

use thiserror::Error;

#[derive(Error, Debug)]
#[non_exhaustive]
pub enum KvError {
    #[error("could not read config file")]
    Io(#[from] std::io::Error),

    #[error("missing required key `{key}`")]
    MissingKey { key: String },

    #[error("key `{key}` is not a valid integer")]
    InvalidValue {
        key: String,
        #[source]
        source: ParseIntError,
    },
}

pub fn load(path: &Path) -> Result<HashMap<String, String>, KvError> {
    let text = fs::read_to_string(path)?;
    let mut map = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            map.insert(key.trim().to_string(), value.trim().to_string());
        }
    }
    Ok(map)
}

pub fn get_int(map: &HashMap<String, String>, key: &str) -> Result<i64, KvError> {
    let raw = map.get(key).ok_or_else(|| KvError::MissingKey {
        key: key.to_string(),
    })?;
    raw.trim()
        .parse::<i64>()
        .map_err(|source| KvError::InvalidValue {
            key: key.to_string(),
            source,
        })
}
```

## Gotchas

- **`#[from]` + extra fields doesn't compile.** If you get "this variant has
  extra fields" or similar from the derive, switch that field to `#[source]`
  and build the variant explicitly (as `InvalidValue` does above) instead of
  relying on `?`'s auto-conversion.
- **Two `#[from]` variants for the same source type is ambiguous** — `?`
  wouldn't know which variant to build. If a library genuinely needs to wrap
  the same source error two different ways, use `#[source]` + explicit
  construction for at least one of them.
- **Don't put secrets in `#[error("...")]` strings.** The generated
  `Display`/`Debug` output is exactly what ends up in logs, panic messages,
  and `anyhow` reports built on top of your error.
- **`#[backtrace]` will not compile on stable.** If you see confusing errors
  about `Request`/`provide` when adding a `Backtrace` field, that's why —
  either build with `+nightly`, or drop the attribute and capture the
  backtrace manually.
