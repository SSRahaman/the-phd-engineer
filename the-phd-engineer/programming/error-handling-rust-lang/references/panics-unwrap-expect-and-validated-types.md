# `panic!` vs `Result`, `unwrap`/`expect`, and validated newtypes

Source: [The Rust Programming Language, ch. 9.1 and 9.3](https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html),
verified against the current stable Book (2026-07-19).

## The rule

**`Result` is the default for any function that can fail.** `panic!` is for
when the program has entered a state your code did not anticipate and cannot
safely continue from — a broken invariant, not an expected failure mode.
Concretely, reach for `panic!` when:

- You're writing an example, a prototype, or a test — `unwrap`/`expect` are
  the correct shorthand there; a panic *is* a test failure.
- Continuing would be unsafe or could corrupt state (an out-of-bounds index,
  a security invariant that's been violated).
- External code returned a state that's genuinely invalid and you have no
  way to communicate that back through your own return type.
- You've already proven — with information the compiler doesn't have — that
  failure here is impossible.

Reach for `Result` whenever failure is *expected*: a parser fed malformed
input, a network call that might time out, a file that might not exist, an
HTTP client rate-limited by the server. Those are normal operating conditions
for the *caller* to decide how to handle, not bugs in your code.

## `unwrap()` vs `expect()`

```rust
use std::fs::File;

fn main() {
    // unwrap: panics with a generic message
    let greeting_file = File::open("hello.txt").unwrap();

    // expect: panics with YOUR message, explaining the assumption
    let greeting_file = File::open("hello.txt")
        .expect("hello.txt should be included in this project");
}
```

Both extract the `Ok`/`Some` value or panic. The only difference is the
panic message. **Always prefer `expect` over `unwrap` in anything beyond a
one-off script**, and write the message as the *reason you believe this can't
fail*, not a restatement of what failed:

```rust
let home: std::net::IpAddr = "127.0.0.1"
    .parse()
    .expect("hardcoded IP address should be valid");
```

When this panics six months from now because someone changed the literal, the
message tells the next engineer exactly which assumption broke.

## `assert!` vs `debug_assert!`

Both panic on a false condition; they differ in what ships:

```rust
assert!(index < len, "index {index} out of bounds for length {len}");
debug_assert!(cache.len() <= CACHE_CAP, "cache invariant violated");
```

`assert!` is compiled into every build, debug and release — use it for
invariants that must hold in production. `debug_assert!` is compiled out
entirely when `debug-assertions = false` (the default for `[profile.release]`
unless overridden) — use it for expensive checks you want during development
and testing but can't afford to pay for on every production request.

## `panic = "unwind"` vs `panic = "abort"`

Cargo's default is `panic = "unwind"`: a panic unwinds the stack, running
`Drop` for every value in scope, and can be caught with
`std::panic::catch_unwind` (this is how a web server keeps serving other
requests after one handler panics — each request typically runs on its own
task/thread boundary that catches the unwind). The alternative:

```toml
[profile.release]
panic = "abort"
strip = true
lto = true
```

`panic = "abort"` terminates the process immediately on panic — no unwinding,
no `Drop` cleanup, no `catch_unwind`. In exchange you get a smaller binary
(no unwind tables) and slightly faster panicking code paths. This is a real
tradeoff, not a free optimization: don't set it for a long-running server
that relies on `catch_unwind` to isolate request handlers, but it's a
reasonable default for a short-lived CLI tool where "panic = crash the whole
process" is already the intended behavior.

## Validated newtypes instead of scattered checks

Rather than re-validating a value everywhere it's used, make an invalid value
impossible to construct. The Book's canonical example:

```rust
pub struct Guess {
    value: i32,
}

impl Guess {
    pub fn new(value: i32) -> Guess {
        if value < 1 || value > 100 {
            panic!("Guess value must be between 1 and 100, got {value}.");
        }

        Guess { value }
    }

    pub fn value(&self) -> i32 {
        self.value
    }
}
```

`value` is private, so the only way to get a `Guess` is through `new`, and
`new` panics on an invalid value — meaning every function that takes a
`Guess` parameter can trust it's in range without re-checking. This is the
right shape when an invalid value truly means "caller bug" (e.g. an internal
constructor fed a hardcoded, already-validated constant).

When the invalid value is *expected* to happen at runtime (user input, a
network payload), don't panic in the constructor — return `Result` instead,
typically via `TryFrom`:

```rust
impl TryFrom<i32> for Guess {
    // Swap `String` for a real error type in production code —
    // see references/thiserror-for-libraries.md.
    type Error = String;

    fn try_from(value: i32) -> Result<Self, Self::Error> {
        if value < 1 || value > 100 {
            return Err(format!("Guess value must be between 1 and 100, got {value}."));
        }
        Ok(Guess { value })
    }
}
```

`TryFrom`/`TryInto` are in the prelude (no `use` needed since edition 2021),
stable since Rust 1.34. Prefer `TryFrom` over a bespoke `fn new() ->
Result<...>` when the conversion is conceptually "turn this cheap value into
a validated one" — it plugs into any code generic over `TryInto`.

```toml
# Cargo.toml — no dependencies, std only
[package]
name = "guess-demo"
version = "0.1.0"
edition = "2024"
```

## Gotcha: `unwrap`/`expect` in library code is a landmine for callers

A panic propagating out of a library function is not something the caller's
`Result`-based error handling can intercept — it unwinds straight through
unless the caller wraps the call in `catch_unwind` (rare, and not a substitute
for proper error propagation across an `unwrap`-safe boundary). If you're
writing code other crates depend on, treat every `unwrap`/`expect` in a
reachable code path as something you'd have to justify in review: either it's
provably unreachable (and the `expect` message says why), or it should be a
`Result`.
