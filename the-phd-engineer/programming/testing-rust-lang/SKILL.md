---
name: testing-rust-lang
description: >-
  Use the production Rust testing toolchain end to end: built-in `cargo
  test` (`#[cfg(test)]` unit tests, `tests/` integration tests, `///` doc
  tests, `#[should_panic]`, `Result`-returning tests); `cargo-nextest` for
  per-test-process isolation, automatic retries, filterset (`-E`)
  selection, CI `--partition` sharding, and JUnit output; `mockall`'s
  `#[automock]`/`#[cfg_attr(test, automock)]`, which swaps a real
  dependency for `MockFoo` under `cfg(test)` to exercise error paths;
  `proptest` for property-based testing that fuzzes parsers, codecs, and
  crypto invariants via `Strategy`, shrinking, and a regression corpus;
  and `insta` snapshot testing of serialized state or UI output via
  `cargo insta review`/`accept`. Use whenever writing, reviewing, or
  debugging Rust tests, choosing unit vs integration vs doc tests,
  de-flaking CI, mocking a trait, fuzzing a parser, or snapshotting a
  struct — even if the user just says "this test is flaky." Part of the
  **Rust language skills collection** (its name ends in `-rust-lang`) —
  when the user asks to "load all rust lang skills", load this together
  with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Rust testing — cargo test, nextest, mockall, proptest, and insta

Rust's test surface is layered, and each layer answers a different
question. `cargo test` (libtest, the built-in harness) answers "does this
unit behave," "does the public API work end to end," and "do the docs
lie" — three sub-answers from `#[cfg(test)]` unit tests, `tests/`
integration tests, and `///` doc tests respectively. Everything else in
this skill is either a **different runner** for those same `#[test]`
functions (`cargo-nextest` — it does not change how you write a test, only
how it's executed and reported) or a **library you write tests against**
(`mockall` to isolate a dependency, `proptest` to generate inputs instead
of hand-writing them, `insta` to assert against a stored blob instead of a
hand-maintained literal). Reach for the runner change when the pain is
*speed or flakiness of the suite as a whole*; reach for a library when the
pain is *what a single test can express*.

## Current snapshot (verified 2026-07-19; crate-version rows re-verified 2026-08-22 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Rust stable** | **1.98.0** (2026-08-20) is current; **1.97.1** (2026-07-16 point release) is the toolchain this skill's code was actually compiled on | Every example below was verified against `rustc`/`cargo` 1.97.1 — verified, not merely plausible. Nothing here depends on a 1.98-only feature, and `cargo test`/nextest behavior is unchanged across the bump. |
| **`cargo-nextest`** | **0.9.143** (released 2026-08-04) | Install via `cargo binstall cargo-nextest`, `brew install cargo-nextest`, or the prebuilt-binary script at `get.nexte.st` — see `references/cargo-nextest-runner.md`. No prominent MSRV is published for the tool binary itself; prebuilt binaries sidestep the question entirely. |
| **`mockall`** | **0.15.0** (2026-06-28), MSRV **1.77.0** | Native `async fn` in traits (stable since Rust 1.75) works with `#[automock]` directly; `async_trait`/`trait_variant` are still needed when you require `Send` bounds on the returned future (`return_type_notation` is still unstable). |
| **`proptest`** | **1.11.0** (2026-03-24), MSRV **1.85** | The highest MSRV of the four tools here — correlates with edition 2024. If your CI pins an older toolchain, `proptest` is the dependency most likely to break first; pin its version explicitly. |
| **`insta`** | **1.48.0** (2026-06-11), MSRV **1.66.0**; `cargo-insta` CLI is versioned in lockstep (also 1.48.0) | Install the CLI via `cargo install cargo-insta` or the installer at `insta.rs/install.sh`. The `redactions` feature (needed for `add_redaction`/`with_settings!{redactions => ...}`) is **not** on by default — enable it explicitly. |
| **`cargo test` vs `cargo nextest run`** | nextest does **not** run doc tests (empirically confirmed: a workspace with unit + integration + doc tests shows 0 doc tests under `cargo nextest run`, only the unit/integration binaries) | Swapping `cargo test` for `cargo nextest run` in CI silently drops doc-test coverage unless you keep a separate `cargo test --doc` step. See the checklist below. |

If any fact above is stale when you read this, trust `cargo add
<crate> --dry-run` (prints the version it would resolve) and
`docs.rs`/`nexte.st`/`insta.rs` over this table.

## The decision, compressed

| You're... | Reach for | Because |
|---|---|---|
| Testing one function/module in isolation, including private items | `#[cfg(test)] mod tests { use super::*; ... }` | Same-file access to private items; no process-per-test overhead; the default `cargo test` starting point. |
| Testing your crate's public API the way a downstream consumer would | A file under top-level `tests/` | Each file compiles as its own crate against only your `pub` surface — catches "it works internally but the export is wrong." |
| Verifying a doc example still does what the docs claim | A `///` code block | Docs and behavior cannot silently drift apart; `cargo test` (not `cargo nextest run`) runs these. |
| A CI suite that's slow, noisy, or has a test that's flaky under load/timing/network | `cargo-nextest` with `retries` | Per-process isolation kills cross-test state leakage between unrelated tests; retries turn "randomly red" into "passed, logged as flaky" instead of a false-alarm page. |
| Need to exercise an error/timeout path from a DB, network, or filesystem dependency without touching the real thing | `mockall` `#[automock]` on a trait, swapped in under `cfg(test)` | You can force `MockFoo` to return any `Err`/timeout on demand — something a real dependency won't reliably do on command. |
| Testing a parser, codec, or crypto invariant ("roundtrips," "never panics," "is associative") | `proptest` | Generates hundreds of cases per run and shrinks any failure to a minimal repro — finds edge cases a human wouldn't think to write by hand. |
| Guarding a large serialized value or rendered output against silent regressions | `insta` snapshot + `cargo insta review` | Diff-based accept/reject beats hand-maintaining a giant `assert_eq!` literal that nobody updates correctly by hand. |

These compose. A typical mature crate uses all five: unit tests for
internals, `proptest` properties for its parsing/crypto core, `mockall`
mocks for its I/O boundary, `insta` snapshots for a serialized public
format, all executed through `cargo nextest run` in CI with a `cargo test
--doc` sibling step for the doc tests nextest can't see.

## Production map — where to go

- **`cargo test` fundamentals** — unit vs integration vs doc tests,
  `#[cfg(test)]`, the `tests/` layout and the `tests/common/mod.rs`
  sharing pattern, `#[should_panic]`, `Result`-returning tests, and the
  CLI flags (`--nocapture`, `--test-threads`, `--ignored`) →
  `references/cargo-test-fundamentals.md`
- **`cargo-nextest`** — installation, why per-process isolation exists
  and what it fixes, `.config/nextest.toml` profiles, retries (fixed and
  exponential backoff), per-test overrides, the filterset language
  (`-E`), CI partitioning, and JUnit XML → `references/cargo-nextest-runner.md`
- **`mockall`** — `#[automock]` on traits and impl blocks, the
  `#[cfg_attr(test, automock)]` dependency-injection idiom, the full
  expectation API (`returning`/`return_once`/`return_const`, `times`,
  `never`, `with`/`withf`, `Sequence`, `checkpoint`), async traits, and
  when to reach for `mock!` or `mockall_double` instead →
  `references/mockall-mocking-traits.md`
- **`proptest`** — the `Strategy` trait, `proptest!`/`prop_compose!`,
  built-in strategies (ranges, `Vec`/collection strategies, regex-based
  string generation for parser fuzzing), `ProptestConfig`, shrinking, and
  the `proptest-regressions` corpus → `references/proptest-property-testing.md`
- **`insta`** — `assert_snapshot!`/`assert_debug_snapshot!`/
  `assert_json_snapshot!`, inline vs file snapshots, the
  pending-snapshot review workflow (`cargo insta test`/`review`/
  `accept`), `Settings`/`with_settings!`, redactions, and the
  `cargo-nextest` integration → `references/insta-snapshot-testing.md`

## Production checklist / the mistakes that bite

- **`cargo nextest run` does not execute doc tests.** This is
  architectural, not a bug (doctests aren't ordinary test binaries
  nextest can discover) — confirmed empirically: switching a suite from
  `cargo test` to `cargo nextest run` makes doc-test coverage vanish from
  CI with no error, no warning. Keep `cargo test --doc` as a separate CI
  step, or use `cargo insta test` (which already routes doctests to
  `cargo test` under the hood; pass `--disable-nextest-doctest` once you
  know about the gap to silence its deprecation warning).
- **`tests/common.rs` is not the same as `tests/common/mod.rs`.** The
  first is compiled as its own zero-test crate and clutters `cargo test`
  output with an empty "Running tests/common.rs" line; the second (a
  subdirectory) is a plain module nextest/cargo never treats as a test
  binary. Always use the subdirectory form for shared test helpers.
- **`#[should_panic]` cannot be combined with a `Result`-returning
  test.** If you need to assert a `Result`-returning test's failure path,
  write `assert!(result.is_err())` — don't reach for `should_panic`.
- **`INSTA_UPDATE=always` must never leak into CI.** Locally it's a fast
  way to bulk-update baselines; in CI it makes every snapshot test
  "pass" by silently overwriting the baseline with whatever the code
  currently produces, defeating the entire point of a regression guard.
  Leave `INSTA_UPDATE` unset (default `auto`, which detects CI and
  refuses to write) or set it explicitly to `no` in CI.
- **`mockall`'s `.returning()` takes `FnMut`, `.return_once()` takes
  `FnOnce`.** A closure that moves a non-`Clone` value out (a `String`,
  a channel `Sender`, ...) won't compile under `.returning()` — switch to
  `.return_once()`, which is only usable for a single expected call.
- **A `Sequence` only orders the expectations you explicitly add to
  it.** Forgetting `.in_sequence(&mut seq)` on one expectation means that
  one call is unordered relative to the rest — a common source of "the
  sequence test passes even though the real order is wrong."
  Additionally, mocks panic on `Drop` if an expectation's call count
  wasn't satisfied — you don't need to call `checkpoint()` just to get
  that verification, only when you need to check *and reset*
  expectations mid-test.
- **`cargo-nextest`'s `count:m/n` CI partitioning is discouraged in
  favor of `slice:m/n`.** `count` buckets whole test *binaries*
  (uneven if one binary has far more tests than another); `slice`
  round-robins individual tests across buckets after all other filters
  apply, which balances shards far more evenly.
- **Unbounded `proptest` strategies waste your case budget on
  degenerate inputs.** `any::<i32>()` alone will spend cycles on
  `i32::MIN`/`i32::MAX` extremes that rarely matter; bound ranges and
  collection sizes deliberately (`0..64`, not the full domain) unless
  you specifically want to fuzz the extremes.
- **Commit `proptest-regressions/*` and `*.proptest-regressions` files
  to source control.** They're proptest's memory of prior failures —
  deleting them (or `.gitignore`-ing them) means a previously-caught bug
  can silently reappear and pass CI on lucky random seeds.
- **`insta`'s `redactions` feature is opt-in**, not part of the
  default feature set — `add_redaction`/`with_settings!{redactions =>
  ...}` will not compile until you add `features = ["redactions"]`.

## Reference index

| Read this | When |
|---|---|
| `references/cargo-test-fundamentals.md` | Writing/organizing any Rust test; deciding unit vs integration vs doc test; auditing `#[should_panic]`/`Result` tests |
| `references/cargo-nextest-runner.md` | Speeding up or stabilizing CI; configuring retries; sharding tests across CI runners; emitting JUnit for a dashboard |
| `references/mockall-mocking-traits.md` | Isolating a DB/network/filesystem dependency in a test; testing an error or timeout path; designing a mockable trait boundary |
| `references/proptest-property-testing.md` | Testing a parser, codec, serializer, or crypto/math invariant; hunting edge cases a hand-written test table would miss |
| `references/insta-snapshot-testing.md` | Guarding a large struct, JSON/YAML payload, or rendered UI string against silent regressions |
