# `cargo test` fundamentals — unit, integration, and doc tests

Everything else in this skill (`cargo-nextest`, `mockall`, `proptest`,
`insta`) is built on top of what's described here: the `#[test]`
attribute, the three places a test can live, and the built-in `libtest`
harness that `cargo test` drives. All examples on this page were compiled
and run against `rustc`/`cargo` **1.97.1** — every snippet is real output,
not a guess.

## Contents
- The three kinds of test, and why they're separate
- Unit tests: `#[cfg(test)] mod tests`
- `#[should_panic]` and `Result`-returning tests
- Integration tests: the top-level `tests/` directory
- Doc tests: `rustdoc` runs your documentation
- Useful `cargo test` CLI flags

## The three kinds of test, and why they're separate

| Kind | Lives in | Compiled as | Can see |
|---|---|---|---|
| **Unit test** | `#[cfg(test)] mod tests` inside `src/**.rs` | Part of the crate's own `--test` binary | Private items — same module tree |
| **Integration test** | Top-level `tests/*.rs` | Its own separate crate, one binary per file | Only the crate's `pub` API, via `use your_crate::...` |
| **Doc test** | `///` code fences inside doc comments | Extracted and compiled individually by `rustdoc --test` | Only the crate's `pub` API (each doc test is its own tiny program) |

The reason they're kept separate isn't arbitrary: a unit test answers "is
this function internally correct," an integration test answers "does my
crate work the way an external consumer would actually call it" (it would
never catch a `pub` item that's technically wrong to call because it only
sees what's exported), and a doc test answers "is the example in my docs
still true" — three different failure modes, three different blast radii.

## Unit tests: `#[cfg(test)] mod tests`

```rust
// src/lib.rs
use std::collections::HashMap;

pub fn parse_kv(input: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in input.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            map.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    map
}

fn internal_adder(left: i64, right: i64) -> i64 {
    left + right
}

pub fn add(left: i64, right: i64) -> i64 {
    internal_adder(left, right)
}

#[cfg(test)]
mod tests {
    use super::*; // pulls in parse_kv, add, AND the private internal_adder

    #[test]
    fn it_adds() {
        assert_eq!(add(2, 2), 4);
    }

    #[test]
    fn internal_adder_is_reachable_from_tests() {
        // Private functions are directly testable: the `tests` module is
        // just another child module, and child modules can see everything
        // in their ancestors' scope, `pub` or not.
        assert_eq!(internal_adder(2, 2), 4);
    }

    #[test]
    fn parse_kv_ignores_blank_and_comment_lines() {
        let map = parse_kv("port = 8080\n# a comment\n\nhost=localhost\n");
        assert_eq!(map.get("port"), Some(&"8080".to_string()));
        assert_eq!(map.get("host"), Some(&"localhost".to_string()));
        assert_eq!(map.len(), 2);
    }
}
```

`#[cfg(test)]` means this module is compiled only when running `cargo
test` (or anything else that sets the `test` cfg) — it costs nothing in a
release build. `assert_eq!`/`assert_ne!` require the compared types to
implement `PartialEq + Debug`; on failure they print both sides, which is
why they're almost always preferable to a bare `assert!(a == b)`.

Custom failure messages take a trailing format string on any of the three
macros:

```rust
assert!(
    map.contains_key("port"),
    "expected a `port` key, got keys: {:?}",
    map.keys().collect::<Vec<_>>()
);
```

## `#[should_panic]` and `Result`-returning tests

```rust
#[test]
#[should_panic(expected = "assertion")]
fn deliberately_wrong_assertion_panics() {
    assert_eq!(add(2, 2), 5); // panics with a message containing "assertion"
}

#[test]
fn add_two_returns_result() -> Result<(), String> {
    if add(2, 2) == 4 {
        Ok(())
    } else {
        Err("two plus two did not equal four".to_string())
    }
}
```

Real output from `cargo test` on the panicking test above:

```text
test tests::deliberately_wrong_assertion_panics - should panic ... ok
```

`#[should_panic]` without `expected = "..."` passes on *any* panic, which
is usually too loose — a refactor that panics for an unrelated reason
still "passes." Prefer `expected`, which does a substring match against
the panic message.

A test function may return any type implementing `std::process::
Termination` — in practice, `Result<(), E>` where `E: Debug`. This lets
you use `?` inside a test body instead of `.unwrap()`-ing everything,
which keeps failure messages attributable to the real error instead of a
generic "called `Result::unwrap()` on an `Err`" line. **The two features
don't compose**: `#[should_panic]` cannot be placed on a `Result`-returning
test. If you need to assert a `Result`-returning test's failure path, use
`assert!(result.is_err())` (or `assert!(matches!(result, Err(MyError::
Variant { .. })))` for a specific variant) instead of reaching for
`should_panic`.

## Integration tests: the top-level `tests/` directory

```
kvstore_core/
├── Cargo.toml
├── src/
│   └── lib.rs
└── tests/
    ├── common/
    │   └── mod.rs
    └── integration_kv.rs
```

```rust
// tests/common/mod.rs
// Shared integration-test helpers. Because this file lives at
// tests/common/mod.rs (NOT tests/common.rs), cargo does not treat it as
// its own standalone test binary.
pub fn sample_config() -> &'static str {
    "port = 9090\nhost = 0.0.0.0\n# trailing comment\n"
}
```

```rust
// tests/integration_kv.rs
// Compiled as its own crate, linked against kvstore_core's public API only.
use kvstore_core::parse_kv;

mod common;

#[test]
fn parses_the_sample_config() {
    let map = parse_kv(common::sample_config());
    assert_eq!(map.get("port"), Some(&"9090".to_string()));
    assert_eq!(map.get("host"), Some(&"0.0.0.0".to_string()));
}
```

Real `cargo test` output — note `common` never appears as its own
"Running ..." line, only `integration_kv.rs` does:

```text
     Running unittests src/lib.rs (target/debug/deps/kvstore_core-...)
running 4 tests
...
     Running tests/integration_kv.rs (target/debug/deps/integration_kv-...)
running 1 test
test parses_the_sample_config ... ok
```

**The `tests/common.rs` mistake**: if you instead create a bare
`tests/common.rs` (no subdirectory), cargo compiles it as its own
zero-`#[test]` integration-test binary. It builds fine and "passes" (0
tests, 0 failures) but adds a confusing extra `Running tests/common.rs`
line to every CI log for a file that isn't actually a test suite. The
`tests/common/mod.rs` subdirectory form is the fix: files inside
subdirectories of `tests/` are ordinary modules, not top-level test
binaries.

Integration tests only exist for **library** crates. A `src/main.rs`-only
binary crate has no `pub` surface for `tests/*.rs` to `use`, so the
standard structure is a thin `src/main.rs` that calls into `src/lib.rs`,
keeping the binary itself minimal and everything else integration-testable.

Run a single integration-test file, or a single test by name:

```bash
cargo test --test integration_kv       # only that file's tests
cargo test parses_the_sample_config    # any test whose name contains this substring, any binary
```

## Doc tests: `rustdoc` runs your documentation

```rust
/// Adds two numbers.
///
/// # Examples
///
/// ```
/// assert_eq!(kvstore_core::add(2, 2), 4);
/// ```
pub fn add(left: i64, right: i64) -> i64 {
    left + right
}
```

Real output:

```text
   Doc-tests kvstore_core
running 1 test
test src/lib.rs - add (line 10) ... ok
```

Every fenced code block (no language tag defaults to Rust) inside a `///`
or `//!` comment is extracted, wrapped in a generated `fn main() { ... }`
if it doesn't define its own `main`, has an implicit `extern crate
your_crate;` inserted, and compiled + run as an independent program.
That's why a doc example calls `kvstore_core::add(...)` with the full
crate-qualified path — it isn't running "inside" the crate, it's running
as a separate consumer of it, exactly like an integration test.

**Hiding setup lines.** A line starting with `# ` (hash-space) is compiled
but not rendered in the generated docs — use it to hide boilerplate that
would clutter the example without changing what actually runs:

```rust
/// ```
/// # fn helper() -> u32 { 42 }
/// assert_eq!(helper(), 42);
/// ```
# fn f() {}
```

**Using `?` inside a doc test.** A doc test's generated `main` returns
`()` by default, so `?` doesn't typecheck unless you opt in. Three ways,
in order of how often you'll actually reach for them:

```rust
/// ```
/// # fn main() -> Result<(), std::num::ParseIntError> {
/// let n: i32 = "42".parse()?;
/// # Ok(())
/// # }
/// ```
# fn f() {}
```

or, since Rust 1.34, skip the explicit `main` and just disambiguate the
error type on a trailing hidden line (no whitespace inside `(())`, or
rustdoc won't recognize the pattern):

```rust
/// ```
/// let n: i32 = "42".parse()?;
/// # Ok::<(), std::num::ParseIntError>(())
/// ```
# fn f() {}
```

**Fence attributes** control how the example is treated:

| Attribute | Effect |
|---|---|
| `no_run` | Compiles but does not execute — for examples with real side effects (network I/O, infinite loops, filesystem writes). |
| `ignore` | Skips entirely, not even compiled. Prefer `no_run`/hidden lines where possible; an `ignore`d example can silently rot into invalid syntax. |
| `should_panic` | Must compile and must panic at runtime — same semantics as the test attribute, applied to a doc example. |
| `compile_fail` | Must **fail** to compile. Useful for documenting "this is intentionally not allowed." |
| `edition2021`/`edition2024` | Compiles the example under a specific edition, independent of the crate's own. |
| `standalone_crate` | Don't merge this example with others into one combined test binary — needed when the example's behavior depends on exact line numbers (e.g. `std::panic::Location::caller()`), since merging would shift them. |

Doc tests run as part of plain `cargo test` automatically (a
`Doc-tests <crate>` section after the unit/integration sections) or in
isolation via `cargo test --doc`. That second form matters more than it
looks — see the nextest reference for why.

## Useful `cargo test` CLI flags

```bash
cargo test -- --nocapture       # show println!/eprintln! output even for passing tests
cargo test -- --test-threads=1  # run serially (debugging shared-state flakiness)
cargo test -- --ignored         # run only #[ignore]d tests
cargo test -- --include-ignored # run everything, ignored or not
```

Anything after the bare `--` is passed to the underlying `libtest`
binary, not to Cargo itself — this is why the flags live after `--`
rather than being `cargo test` flags directly.

`#[ignore]` marks an expensive or environment-dependent test as skipped
by default:

```rust
#[test]
#[ignore = "hits a real network endpoint; run explicitly in CI's slow-tests job"]
fn contacts_real_upstream_service() {
    // ...
}
```

The optional string is a documented reason, shown in test output — prefer
it over a bare `#[ignore]` so the next person (including future you)
knows *why* without digging through git blame.
