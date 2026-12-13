# `mockall` — trait-based mocking for dependency injection

Version **0.15.0** (2026-06-28), MSRV **1.77.0**, verified via `crates.io`
and compiled locally against `rustc` 1.97.1. `mockall` generates a mock
implementation of a trait so a test can control exactly what a dependency
returns — including errors, timeouts, and sequences a real dependency
won't reliably produce on demand.

## Contents
- The idiom: `#[cfg_attr(test, automock)]` on a trait boundary
- Testing the happy path, an error path, and a missing-key path
- `#[automock]` beyond plain traits
- The expectation API
- `Sequence`: ordering across expectations
- Async traits
- Mocking a concrete struct without a trait: `mockall_double`

## The idiom: `#[cfg_attr(test, automock)]` on a trait boundary

The pattern used throughout this reference — and the one to reach for
first in real code — is: define your dependency as a trait, generate its
mock only in test builds, and have your production code depend on the
trait (as a generic parameter or a trait object), never on a concrete
type directly.

```rust
use std::collections::HashMap;
use std::fmt;

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum ConfigError {
    NotFound(String),
    Backend(String),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::NotFound(key) => write!(f, "missing required key `{key}`"),
            ConfigError::Backend(msg) => write!(f, "config backend error: {msg}"),
        }
    }
}
impl std::error::Error for ConfigError {}

/// Anything that can load raw config text from somewhere (disk, network, ...).
/// `#[cfg_attr(test, automock)]` generates `MockConfigLoader` only when
/// compiling tests, so production builds never pull `mockall` in at all —
/// no `#[cfg(test)]`-only dependency leaks into your release binary.
#[cfg_attr(test, mockall::automock)]
pub trait ConfigLoader {
    fn load(&self, path: &str) -> Result<String, ConfigError>;
}

fn parse_kv(input: &str) -> HashMap<String, String> {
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

/// Loads `path` through `loader`, parses it, and extracts `port` as a `u16`.
/// Depends on `ConfigLoader` as a trait object so tests can swap in
/// `MockConfigLoader` instead of touching a real filesystem or network.
pub fn load_port(loader: &dyn ConfigLoader, path: &str) -> Result<u16, ConfigError> {
    let text = loader.load(path)?;
    let map = parse_kv(&text);
    let raw = map
        .get("port")
        .ok_or_else(|| ConfigError::NotFound("port".to_string()))?;
    raw.parse::<u16>()
        .map_err(|e| ConfigError::Backend(e.to_string()))
}
```

Note the exact form: `#[cfg_attr(test, mockall::automock)]`, using
`mockall`'s fully-qualified path directly inside the attribute. That
means you need **no top-level `use mockall::automock;`** in the
non-test build — the crate only needs to exist as a `dev-dependency`
(never a regular `dependency`), and the attribute simply doesn't apply
outside `cfg(test)` compilation.

```toml
[dev-dependencies]
mockall = "0.15"
```

## Testing the happy path, an error path, and a missing-key path

All three of these tests were compiled and run for real; all pass.

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use mockall::predicate::*;

    #[test]
    fn load_port_happy_path() {
        let mut mock = MockConfigLoader::new();
        mock.expect_load()
            .with(eq("app.conf"))
            .times(1)
            .returning(|_| Ok("port=8080\n".to_string()));

        let port = load_port(&mock, "app.conf").unwrap();
        assert_eq!(port, 8080);
    }

    #[test]
    fn load_port_propagates_backend_error() {
        let mut mock = MockConfigLoader::new();
        // No .with()/.times() constraint here — matches any call, any number
        // of times ≥ the implicit minimum of 1 unless further constrained.
        mock.expect_load()
            .returning(|_| Err(ConfigError::Backend("disk on fire".to_string())));

        let err = load_port(&mock, "app.conf").unwrap_err();
        assert_eq!(err, ConfigError::Backend("disk on fire".to_string()));
    }

    #[test]
    fn load_port_reports_missing_key() {
        let mut mock = MockConfigLoader::new();
        mock.expect_load().returning(|_| Ok("host=localhost\n".to_string()));

        let err = load_port(&mock, "app.conf").unwrap_err();
        assert_eq!(err, ConfigError::NotFound("port".to_string()));
    }
}
```

This is the entire value proposition in one example: `load_port`'s error
paths (`ConfigError::Backend`, `ConfigError::NotFound`) are exercised
*deterministically*, on every test run, without a real disk or network
call ever needing to fail on cue.

## `#[automock]` beyond plain traits

Per the current `docs.rs` reference for `attr.automock.html`:

```rust
// On an inherent impl block:
struct Foo {}
#[automock]
impl Foo {
    fn foo(&self) -> u32 { /* ... */ 0 }
}
// generates MockFoo with the same inherent methods

// On a trait impl for a concrete struct:
pub trait Foo { fn foo(&self, key: i16); }
struct Bar {}
#[automock]
impl Foo for Bar {
    fn foo(&self, key: i16) { /* ... */ }
}
// generates MockBar: Foo

// Associated types need an explicit metaitem:
#[automock(type Item = u32;)]
trait Container {
    type Item;
    fn get(&self) -> Self::Item;
}

// Whole modules / extern "C" FFI blocks: mock fns are prefixed `mock_`
#[automock]
mod ffi {
    extern "C" {
        pub fn native_lookup() -> u32;
    }
}
```

**Known limitations** (use the lower-level `mock! { ... }` macro instead
when you hit these): a struct with multiple `impl` blocks or multiple
trait implementations, mocking a struct/trait defined in an external
crate you don't own, traits with supertrait bounds, or needing a mock
struct name other than the automatic `Mock<TypeName>`.

## The expectation API

| Method | Meaning |
|---|---|
| `mock.expect_foo()` | Begin declaring an expectation for method `foo`. Each call creates a new expectation; multiple expectations on the same method are tried as alternatives. |
| `.with(predicate::eq(x))` / `.withf(\|arg\| ...)` | Constrain which argument values this expectation matches. `with` takes `Predicate` impls from `mockall::predicate` (`eq`, `ne`, `gt`, `lt`, `function`, `str::contains`, `always`, ...); `withf` takes a closure receiving arguments by reference. |
| `.times(n)` / `.times(1..3)` | Exact call count, or a range. Omitted entirely, mockall still expects **at least one** call and panics on `Drop` if it never happened. |
| `.never()` | Assert the method is **not** called at all — useful for proving a short-circuit path skips an expensive dependency. |
| `.returning(\|args\| ...)` | An `FnMut` closure — callable any number of times matching `.times()`. Cannot move a non-`Clone` value out, since it may run more than once. |
| `.return_once(\|args\| ...)` | An `FnOnce` closure — for exactly one call, and the only option when the return value isn't `Clone` (e.g. moving out a owned `String`, a `Sender`, ...). |
| `.return_const(value)` | Shorthand for a constant return, requires `value: Clone`. |
| `.in_sequence(&mut seq)` | Ties this expectation into a `Sequence` for cross-expectation (even cross-mock-object) ordering — see below. |
| `mock.checkpoint()` | Verifies every expectation set so far has been satisfied (panics if not), then **clears** them so you can set up a fresh batch of expectations for the next phase of a multi-step test. Mocks already panic on `Drop` if expectations weren't met — you only need `checkpoint()` when you specifically need to check-and-reset mid-test. |

```rust
// .times(range) — this call must happen at least once, at most twice
mock.expect_foo().times(1..3).returning(|| 42);

// .never() — assert a fallback path never touches the "expensive" dependency
mock.expect_expensive_call().never();

// .return_once — required because String isn't free to hand out twice
let owned = String::from("only once");
mock.expect_take_ownership().return_once(move || owned);
```

### `Sequence`: ordering across expectations (and across mock objects)

```rust
use mockall::Sequence;

let mut seq = Sequence::new();
let mut mock1 = MockFoo::new();
let mut mock2 = MockFoo::new();

mock1.expect_foo().times(1).in_sequence(&mut seq).returning(|| ());
mock2.expect_foo().times(1).in_sequence(&mut seq).returning(|| ());

// Calling mock2.foo() before mock1.foo() panics — a Sequence enforces a
// single global FIFO order across every expectation added to it,
// regardless of which mock object owns the expectation.
```

**Gotcha**: a `Sequence` only orders the expectations you explicitly call
`.in_sequence(&mut seq)` on. An expectation you forget to add is simply
unordered relative to the rest — this is a common way for an
ordering-sensitive test to pass when the real call order is actually
wrong, because the one call that mattered was never added to the sequence.

## Async traits

```rust
#[cfg_attr(test, mockall::automock)]
#[async_trait::async_trait]
pub trait AsyncLoader {
    async fn load(&self, path: &str) -> Result<String, ConfigError>;
}
```

`#[automock]` must appear **before** `#[async_trait]` (or
`#[trait_variant::make]`) in the attribute order shown above. As of
current stable Rust, native `async fn` in traits (stable since 1.75) is
supported directly, but `async_trait`/`trait_variant` are still commonly
needed on top when the trait must be object-safe (`dyn AsyncLoader`) or
needs a `Send` bound on the returned future — the compiler-native
`return_type_notation` feature that would make this fully unnecessary is
still unstable. If you're writing a `dyn`-safe async trait boundary
today, keep using `async_trait` rather than assuming native support
covers your case; verify against current `async-trait`/`mockall` docs if
this is load-bearing for your project.

## Mocking a concrete struct without introducing a trait: `mockall_double`

If you don't want to introduce a trait purely to make something
mockable — e.g. a small internal struct wrapping an S3 client — the
`mockall_double` crate lets you swap a concrete type for its mock behind
a `#[double]` attribute instead:

```rust
use mockall_double::double;

mod thing {
    use mockall::automock;
    pub struct Thing {}
    #[automock]
    impl Thing {
        pub fn foo(&self) -> u32 { 42 }
    }
}

#[double]
use thing::Thing; // becomes `thing::MockThing` under `cfg(test)`, `thing::Thing` otherwise

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_foo() {
        let mut mock = Thing::default();
        mock.expect_foo().returning(|| 42);
        assert_eq!(mock.foo(), 42);
    }
}
```

Reach for the trait + `#[cfg_attr(test, automock)]` idiom by default —
it keeps the seam explicit in the type system and composes with generics
(`fn run<L: ConfigLoader>(loader: &L)`) as well as trait objects.
Reach for `mockall_double` specifically when introducing a trait purely
for testability would be pure ceremony around a struct nothing else ever
needs to abstract over.

## Gotchas

- **`.returning()` needs `FnMut`; a value you can only hand out once
  needs `.return_once()`.** Trying to move a non-`Clone` value out of a
  `.returning()` closure fails to compile with an opaque
  closure-trait-bound error — reach for `.return_once()` instead.
  `.return_const()` is the shortest form when the value is `Clone`.
- **Forgetting `#[cfg_attr(test, automock)]` guards `mockall` out of
  release builds** — if you instead write a bare top-level `use
  mockall::automock;`, you've made `mockall` a real (non-dev) dependency
  of your production binary. Keep the crate in `[dev-dependencies]` and
  reference it as `mockall::automock` inline, exactly as shown above.
- **An expectation with no `.times()` still requires at least one
  call** — mocks panic on `Drop` if a declared expectation was never
  invoked. This is usually what you want (it catches "this code path
  never actually ran"), but it surprises people writing a "just in case"
  expectation that's meant to be optional; use `.times(0..)` for a truly
  optional call.
- **Two mocks in the same `Sequence` enforce order globally**, not
  just within each mock — useful for asserting cross-object interaction
  order (e.g. "the cache is checked before the network call"), but easy
  to over-apply to unrelated calls that don't actually need ordering,
  producing brittle tests.
