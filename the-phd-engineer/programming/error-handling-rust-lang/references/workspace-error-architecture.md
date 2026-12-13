# Error-type design across a Cargo workspace

Syntax verified against [`doc.rust-lang.org/cargo/reference/workspaces.html`](https://doc.rust-lang.org/cargo/reference/workspaces.html)
and [ch. 14.3 of the Book](https://doc.rust-lang.org/book/ch14-03-cargo-workspaces.html),
2026-07-19.

## Table of contents

1. [The design principle](#the-design-principle)
2. [Full worked example: a workspace](#full-worked-example-a-workspace)
3. [Pinning shared error-handling crates with `workspace.dependencies`](#pinning-shared-error-handling-crates-with-workspacedependencies)
4. [Where to draw the thiserror → anyhow line in a bigger workspace](#where-to-draw-the-thiserror--anyhow-line-in-a-bigger-workspace)
5. [Testing errors across crate boundaries](#testing-errors-across-crate-boundaries)
6. [`snafu`, briefly](#snafu-briefly)
7. [`eyre`, briefly](#eyre-briefly)
8. [Decision table](#decision-table)

## The design principle

Errors should get **more concrete as you go down** the dependency graph and
**more opaque as you go up**. A leaf library crate that reads a file or talks
to a socket should expose a specific, matchable `thiserror` enum — it's close
to the actual failure and callers need to react to it precisely. The
outermost binary crate should collapse everything into one `anyhow::Result`
— by the time execution reaches `main`, "what specifically failed" has
usually already been decided by whoever was in a position to recover from it;
what's left is reporting.

The two crates below make this concrete: `kvstore-core` (a library) exposes
`KvError`, a `thiserror` enum whose variants callers can match on.
`kvctl` (a binary) consumes it, recovers from the one variant it has a
sensible default for, and lets `anyhow::Context` carry everything else to the
top with a readable message chain.

## Full worked example: a workspace

```text
kv-workspace/
├── Cargo.toml              # virtual workspace root — no [package]
├── kvstore-core/
│   ├── Cargo.toml
│   └── src/
│       └── lib.rs
└── kvctl/
    ├── Cargo.toml
    └── src/
        └── main.rs
```

```toml
# Cargo.toml (workspace root)
[workspace]
resolver = "3"
members = ["kvstore-core", "kvctl"]

[workspace.package]
edition = "2024"
rust-version = "1.85"     # floor set by edition 2024, not by thiserror/anyhow's own MSRV (1.68)

[workspace.dependencies]
thiserror = "2.0"
anyhow = "1.0"
kvstore-core = { path = "kvstore-core" }
```

A virtual workspace (no `[package]` at the root — just `[workspace]`) does
not infer a resolver version from any member's edition, so set `resolver =
"3"` explicitly; otherwise Cargo falls back to the old resolver and you can
get subtly different feature unification than what each member's own
edition 2024 would imply.

```toml
# kvstore-core/Cargo.toml
[package]
name = "kvstore-core"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
thiserror.workspace = true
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

```toml
# kvctl/Cargo.toml
[package]
name = "kvctl"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
anyhow.workspace = true
kvstore-core.workspace = true
```

```rust
// kvctl/src/main.rs
use std::path::PathBuf;

use anyhow::{Context, Result};
use kvstore_core::KvError;

fn main() -> Result<()> {
    let path = PathBuf::from("kvctl.conf");

    let config = kvstore_core::load(&path)
        .with_context(|| format!("failed to load config from {}", path.display()))?;

    let port = match kvstore_core::get_int(&config, "port") {
        Ok(p) => p,
        Err(KvError::MissingKey { .. }) => {
            eprintln!("no `port` key found in {}, defaulting to 8080", path.display());
            8080
        }
        Err(e) => Err(e).context("reading `port` from config")?,
    };

    println!("listening on port {port}");
    Ok(())
}
```

Run it against a missing file and the anyhow report reads like this
(illustrative — actual OS error text varies by platform). Note the chain has
**three** levels, not two: the `.with_context()` frame, then `KvError::Io`'s
own `#[error("...")]` message, then the wrapped `io::Error`'s message —
`.with_context()` adds a new top frame, it doesn't replace the message the
`thiserror` variant already carries:

```text
Error: failed to load config from kvctl.conf

Caused by:
    could not read config file

Caused by:
    No such file or directory (os error 2)
```

Run it against a config with `port = abc` and the same three-level shape
appears again — the top-level message names the exact operation that failed,
`KvError::InvalidValue`'s own message is the middle frame, and the
`ParseIntError` is chained beneath it:

```text
Error: reading `port` from config

Caused by:
    key `port` is not a valid integer

Caused by:
    invalid digit found in string
```

That two-level "Caused by" chain is `KvError::InvalidValue`'s own message
followed by the wrapped `ParseIntError`'s message — exactly the `source()`
chain built in `references/custom-errors-and-std-error-trait.md`, surfaced
automatically by `anyhow`'s report printer.

## Pinning shared error-handling crates with `workspace.dependencies`

`[workspace.dependencies]` plus `thiserror.workspace = true` /
`anyhow.workspace = true` in every member guarantees the whole workspace
resolves to one version of each. This isn't just tidiness: `anyhow::Error`
only accepts sources implementing `std::error::Error + Send + Sync +
'static` — if two workspace crates independently pinned incompatible
semver-major versions of `thiserror` (say `1.x` in one, `2.x` in another),
Cargo can and will build **both** into the final binary, and a `thiserror`
`1.x`-derived error from one crate is a different concrete type than the
`2.x` version, even though the source looks identical — trait bounds written
against one won't be satisfied by the other. Centralizing the version in
`[workspace.dependencies]` prevents this class of bug outright, on top of the
more obvious win of a smaller, faster-to-compile binary.

## Where to draw the thiserror → anyhow line in a bigger workspace

With more than two crates, the boundary isn't always "library vs. the one
binary." A common, larger shape:

```text
storage-core/   (thiserror — leaf, talks to the filesystem/DB)
auth-core/      (thiserror — leaf, talks to a token service)
app-service/    (thiserror OR anyhow — see below)
cli/            (anyhow — binary, top of the stack)
```

`app-service` (an internal crate that composes `storage-core` and
`auth-core`) is the judgment call. If `app-service` is consumed by more than
one binary/service that each need to react differently to "storage failed"
vs. "auth failed," keep it typed — either its own `thiserror` enum with
`#[from]` variants wrapping `storage_core::Error` and `auth_core::Error`, or
`#[error(transparent)]` variants that pass each inner error through
unedited. If `app-service` is only ever consumed by `cli` and nothing
downstream needs to match on its failures, it's reasonable for it to use
`anyhow` internally too and just push context up. The test is always the
same one from `SKILL.md`: **does anything calling this crate need to `match`
on what went wrong?**

## Testing errors across crate boundaries

Error types usually can't derive `PartialEq` (an `io::Error` or
`ParseIntError` field blocks it), so don't reach for `assert_eq!` on them.
Use `matches!`:

```rust
#[test]
fn missing_port_is_missing_key_variant() {
    let config = std::collections::HashMap::new();
    let err = kvstore_core::get_int(&config, "port").unwrap_err();
    assert!(matches!(err, kvstore_core::KvError::MissingKey { key } if key == "port"));
}
```

Once the error has crossed into `anyhow::Error` (e.g. testing `kvctl`'s
`main` logic pulled into a testable function returning `anyhow::Result<T>`),
downcast before asserting:

```rust
let report = run().unwrap_err();
let kv_err = report
    .downcast_ref::<kvstore_core::KvError>()
    .expect("expected a KvError in the chain");
assert!(matches!(kv_err, kvstore_core::KvError::MissingKey { .. }));
```

`anyhow::Error::downcast_ref` searches the whole chain — it isn't limited to
the outermost wrapped value — as long as the target type is the exact
concrete type that was originally wrapped in.

## `snafu`, briefly

**0.9.1** (pre-1.0), MSRV **1.65** (verified via `crates.io`, 2026-07-19).
`snafu` targets the same "typed library errors" niche as `thiserror`, with
one different strength: **context selectors**. Where `thiserror` needs a
distinct enum variant per distinct failure message, `snafu` lets one variant
absorb different ad-hoc context depending on the call site:

```rust
use snafu::prelude::*;

#[derive(Debug, Snafu)]
enum Error {
    #[snafu(display("Could not read file {path}"))]
    ConfigFile {
        source: std::io::Error,
        path: String,
    },
}

fn read_config_file(path: &str) -> Result<String, Error> {
    std::fs::read_to_string(path).context(ConfigFileSnafu { path })
}
```

(Reproduced from `docs.rs/snafu`; this collection's primary focus is the
`thiserror`/`anyhow` split, so treat this as orientation rather than a full
tutorial — check `docs.rs/snafu`'s `guide` module for the complete
context-selector and `Whatever`-variant semantics before adopting it.)
`#[derive(Snafu)]` generates a `<Variant>Snafu` context-selector struct per
variant; `.context(...)` builds the final error from whatever `Result::Err`
you already have. It also ships a `Whatever` error type for "I don't want to
design an enum yet" prototyping, similar in spirit to `anyhow::Error` but
still usable from library code.

## `eyre`, briefly

**0.6.12** (pre-1.0), MSRV **1.65** (verified via `crates.io`, 2026-07-19).
`eyre` is an explicit fork of `anyhow` — "a trait object based error
handling type for easy idiomatic error handling and reporting," aiming to be
close to a drop-in replacement (it re-exports anyhow-compatible names). The
one real functional difference: `eyre::Report`'s formatting is driven by a
swappable `EyreHandler` trait, where `anyhow::Error`'s formatting is fixed.
That hook is the entire reason to reach for it — most commonly via
`color-eyre`, which installs a handler that adds colorized output and
`tracing`-span context to the same report shape shown above. If you're happy
with anyhow's default report format, there's no reason to switch; if you
want a customized/colorized terminal report, `eyre` (usually via
`color-eyre`) is the mechanism.

## Decision table

| Situation | Choice |
|---|---|
| A `pub` library function, callers need to branch on failure kind | `thiserror` enum, `#[non_exhaustive]` |
| Same source error, different context per call site, still want a typed enum | `snafu` context selectors |
| An application `main`, or any internal "just propagate and report" boundary | `anyhow::Result<T>` |
| Same as above, but you want a customizable/colorized report | `eyre::Result<T>` (+ `color-eyre`) |
| A quick script, no crate boundary to protect | `anyhow` everywhere, or even `Box<dyn Error>` |
| Teaching/understanding what the macros generate | Hand-rolled `impl std::error::Error` (see `references/custom-errors-and-std-error-trait.md`) |
