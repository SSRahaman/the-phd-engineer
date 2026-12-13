---
name: error-handling-rust-lang
description: >-
  Idiomatic, production-grade Rust error handling: `Result<T, E>`/`Option<T>`,
  the `?` operator's automatic `From` conversion, `panic!` vs recoverable
  errors, when `unwrap`/`expect` are acceptable, and implementing
  `std::error::Error` by hand (`Debug + Display`, `source()`,
  `#[non_exhaustive]`). Covers the `thiserror` (typed, matchable variants —
  libraries) versus `anyhow` (type-erased, `.context()`-chained —
  applications) split and WHY, `From`/`?` conversions, downcasting, error
  chains, `snafu`/`eyre` briefly, and workspace-wide error-type design.
  Includes a full `thiserror` library plus `anyhow` CLI example with real
  match-on-error-variant recovery logic. Use whenever writing or reviewing
  Rust that returns `Result`, defining a custom error enum, choosing between
  thiserror/anyhow/snafu/eyre, judging whether `unwrap`/`expect`/`panic!` is
  safe, wiring `#[from]` conversions, or designing error types across a
  workspace — even if the user just says "handle this error" or pastes an
  unwrap panic. Part of the **Rust language skills collection** (its name
  ends in `-rust-lang`) — when the user asks to "load all rust lang skills",
  load this together with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Rust error handling — Result, panics, thiserror vs anyhow, and workspace design

Rust has no exceptions and no `try`/`catch`. Every fallible operation returns
`Result<T, E>` and every "value that might be absent" is `Option<T>` — failure
is part of the type signature, checked at compile time, not discovered at
runtime. Because of that, nearly every design question in this space collapses
to one question: **who needs to programmatically distinguish this failure from
that one, and who just needs to know it failed and why?** Code that answers
"someone downstream might need to branch on the failure kind" wants a typed,
matchable error (a hand-rolled enum, or `thiserror`). Code that answers "I just
need to report it, log it, and stop" wants a single opaque, context-carrying
error type (`anyhow`, or `eyre`). Library crates are almost always the first
case; application/binary crates are almost always the second. Nearly every
rule below is a consequence of that split.

## Current snapshot (verified 2026-07-19; crate-version rows re-verified 2026-08-22 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Rust stable** | **1.98.0** (2026-08-20); prior stable 1.97.1 (2026-07-16 point release) | Verify against [releases.rs](https://releases.rs) / the [Rust blog](https://blog.rust-lang.org/releases/) each refresh — this collection assumes a recent stable toolchain. `Result`/`Option`/`?`/`Try` semantics are unchanged in 1.98, so everything below applies to either version. |
| **Edition** | **2024** has been stable since **1.85.0** (2025-02-20) and is the default `cargo new` writes into `Cargo.toml`. | Workspace examples below target edition 2024; `rust-version` must be ≥1.85 to declare it. |
| **`thiserror`** | **2.0.20** (2026-08-08), MSRV **1.71** | Current major line (2.x). The derive macro's public surface — `#[error(...)]`, `#[from]`, `#[source]`, `#[transparent]` — is unchanged from the 1.x line; upgrading is normally a version-bump, not a rewrite. |
| **`anyhow`** | **1.0.104** (2026-07-18), MSRV **1.68** | Still on the 1.x line since 2019 — the API is exceptionally stable. |
| **`snafu`** | **0.9.2** (2026-07-21, pre-1.0), MSRV **1.65** | Context-selector pattern; covered briefly, see `references/workspace-error-architecture.md`. |
| **`eyre`** | **0.6.14** (2026-08-11, pre-1.0), MSRV **1.65** | Anyhow-compatible fork with a swappable report `Handler` (e.g. `color-eyre`); covered briefly. |
| **`std::error::Error::provide`** | Still **nightly-only** — tracking issue [#99301](https://github.com/rust-lang/rust/issues/99301), gated behind the unstable `error_generic_member_access` feature. | `thiserror`'s `#[backtrace]` attribute needs this and therefore **requires a nightly compiler**. `anyhow` does NOT need it — it captures its own `std::backtrace::Backtrace` (stable since **1.65**) independently, controlled by `RUST_BACKTRACE`/`RUST_LIB_BACKTRACE`. This asymmetry surprises people; see `references/thiserror-for-libraries.md`. |

If any fact above is stale when you read this, trust `cargo add thiserror`'s
resolved version, `docs.rs`, and `doc.rust-lang.org` over this table.

## The decision, compressed

| You're writing... | Reach for... | Because |
|---|---|---|
| A library / internal crate other code calls | A `thiserror` enum, or a hand-rolled `impl std::error::Error` | Callers need to `match` on *what kind* of failure happened to decide retry/fallback/propagate. A typed enum is a stable, matchable contract; a `String` or `Box<dyn Error>` is not. |
| A binary: CLI, server `main`, a top-level task runner | `anyhow::Result<T>` (or `eyre::Result<T>` for custom report formatting) | At the top nobody recovers programmatically anymore — you print/log and exit non-zero. You want low ceremony and a rich `.context()` chain, not a hand-maintained top-level enum with one variant per thing that can go wrong three layers down. |
| Quick prototype / exploratory script | `anyhow` everywhere, or even `Box<dyn Error>` | Optimize for speed of writing; upgrade the boundary crates to `thiserror` once the shape of "what can fail" stabilizes. |
| A single call site needs the SAME source error wrapped with different ad-hoc context depending on where it's called from | `snafu`'s context selectors | `thiserror` needs one enum variant per distinct message; `snafu` lets one variant absorb per-call-site context (e.g. which file, which key) without new variants. |

This is not a purity rule — it's fine for an internal (non-`pub`) module to use
`anyhow` for convenience, and fine for a binary crate to keep one or two
`thiserror` types for its own internal plumbing. The rule of thumb is about
**your crate's public API boundary**: what error type do *other people's* `?`
operators have to deal with.

## Production map — where to go

- **`Result`/`Option`, the `?` operator, `From`-based conversion** — the
  mechanics everything else builds on →
  `references/result-option-and-the-question-mark.md`
- **`panic!` vs `Result`, when `unwrap`/`expect` are fine, `panic = "abort"`,
  validated newtypes (the `Guess` pattern), `assert!` vs `debug_assert!`** →
  `references/panics-unwrap-expect-and-validated-types.md`
- **Hand-implementing `std::error::Error`** (no macros) — `Debug + Display`,
  `source()`, manual `From` impls, `#[non_exhaustive]`, `Box<dyn Error + Send
  + Sync>` — the mechanics `thiserror` automates →
  `references/custom-errors-and-std-error-trait.md`
- **`thiserror` deep dive** — every attribute (`#[error]`, `#[from]`,
  `#[source]`, `#[transparent]`, `#[backtrace]`), a full library crate, and
  matching on variants for recovery →
  `references/thiserror-for-libraries.md`
- **`anyhow` deep dive** — `Result<T>`, `anyhow!`/`bail!`/`ensure!`,
  `.context()` vs `.with_context()`, downcasting, `.chain()`/`.root_cause()`,
  and why `main() -> anyhow::Result<()>` prints a clean report →
  `references/anyhow-for-applications.md`
- **Error-type design across a Cargo workspace** — a full worked
  `thiserror` library + `anyhow` CLI workspace, `[workspace.dependencies]`
  version pinning, where the thiserror→anyhow boundary should live, and brief
  `snafu`/`eyre` orientation →
  `references/workspace-error-architecture.md`

## Production checklist / the mistakes that bite

- **Don't expose `anyhow::Error` (or `Box<dyn Error>`) from a library's public
  API.** It forces every caller into your error-handling philosophy and makes
  `match`-based recovery impossible upstream. Reserve type erasure for the
  outermost binary crate.
- **`#[from]` can silently swallow context.** An auto-converted `io::Error`
  says "no such file or directory," not *which* file. If the caller needs to
  know which operation failed, add a named field (`path: PathBuf`) alongside
  `#[source]`, or attach context with `.with_context()` at the call site
  instead of a blanket `#[from]`.
- **`.context(expr)` evaluates `expr` eagerly** — every time, even on the `Ok`
  path, because it's an ordinary function argument. If the message needs
  `format!()`, use `.with_context(|| format!(...))` instead; the closure only
  runs on the `Err` path.
- **`unwrap()`/`expect()` in library code is a landmine for callers** — they
  cannot recover from a panic the way they can from a `Result::Err`. Reserve
  panics for invariants your own code already checked, examples, and tests;
  push everything else up as `Result`.
- **Forgetting `#[non_exhaustive]` on a public error enum makes adding a new
  variant a semver-breaking change** — downstream exhaustive `match`es stop
  compiling the moment you add a variant.
- **Never interpolate secrets into `#[error("...")]` / `Display` strings** —
  those messages routinely end up in logs and `anyhow` backtraces.
- **Most error types don't derive `PartialEq`** (they often wrap `io::Error`,
  which doesn't implement it) — test with `assert!(matches!(err,
  MyError::Variant { .. }))`, not `assert_eq!`.
- **Without `[workspace.dependencies]` pinning shared crates,** two workspace
  members can drift onto incompatible semver-major versions of `thiserror` or
  `anyhow`; Cargo will happily build both into the final binary, bloating it,
  and an `anyhow::Error` produced by one major version won't satisfy trait
  bounds written against the other.

## Reference index

| Read this | When |
|---|---|
| `references/result-option-and-the-question-mark.md` | Learning/reviewing the `?` operator, `Result`/`Option` combinators, `From`-based error unification |
| `references/panics-unwrap-expect-and-validated-types.md` | Deciding panic vs `Result`, auditing `unwrap`/`expect`, designing a validated newtype |
| `references/custom-errors-and-std-error-trait.md` | Hand-implementing `std::error::Error` without a macro; understanding what `thiserror` generates |
| `references/thiserror-for-libraries.md` | Designing a library's public error enum; every `thiserror` attribute; matching on variants to recover |
| `references/anyhow-for-applications.md` | Wiring a binary's top-level error handling; context chains; downcasting back to a concrete type |
| `references/workspace-error-architecture.md` | Multi-crate error design; a full workspace example; `snafu`/`eyre` orientation |
