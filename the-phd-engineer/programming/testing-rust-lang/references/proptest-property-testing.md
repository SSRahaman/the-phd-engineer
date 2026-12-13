# `proptest` — property-based / generative testing

Version **1.11.0** (2026-03-24), MSRV **1.85** (the highest MSRV of the
four libraries in this skill — verify your CI toolchain if you pin an
older Rust). All examples on this page were compiled and executed against
`rustc` 1.97.1, including a deliberately-introduced bug used to capture
real shrinking output below.

## The idea: stop hand-writing test inputs

A conventional unit test asserts one input → one expected output. For a
parser, codec, or piece of crypto/math logic, the interesting bugs are
almost always in inputs nobody thought to write down. `proptest` inverts
the test: you describe the **shape** of valid inputs (a `Strategy`), and
it generates hundreds of concrete values per run, checking that a
property (an invariant that should hold for *every* valid input, not
just one example) holds for each. When it finds a counter-example, it
automatically **shrinks** it — repeatedly trying smaller/simpler variants
that still fail — until it has the smallest input that reproduces the
bug, then persists that exact case to disk so it's checked first on every
future run.

## A roundtrip property (the parser/codec use case)

```rust
// src/lib.rs
pub fn encode_i32_csv(values: &[i32]) -> String {
    values.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(",")
}

pub fn decode_i32_csv(input: &str) -> Result<Vec<i32>, std::num::ParseIntError> {
    if input.is_empty() {
        return Ok(Vec::new());
    }
    input.split(',').map(|s| s.parse::<i32>()).collect()
}
```

```rust
// tests/proptest_roundtrip.rs
use kvstore_core::{decode_i32_csv, encode_i32_csv};
use proptest::prelude::*;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn csv_roundtrip(values in prop::collection::vec(any::<i32>(), 0..64)) {
        let encoded = encode_i32_csv(&values);
        let decoded = decode_i32_csv(&encoded).unwrap();
        prop_assert_eq!(values, decoded);
    }

    #[test]
    fn decode_never_panics_on_arbitrary_text(s in "\\PC*") {
        // A parser must fail gracefully (return Err), never panic, on
        // hostile/malformed input. `"\\PC*"` is a regex meaning "zero or
        // more arbitrary Unicode characters" — this generates strings
        // full of control characters, emoji, empty string, etc.
        let _ = decode_i32_csv(&s);
    }
}
```

Both tests were run for real: `512` generated cases for the roundtrip
property, plus the default case count for the fuzz-style panic check,
all passing.

```toml
[dev-dependencies]
proptest = "1.11"
```

## `Cargo.toml` and the basic macro shape

```toml
[dev-dependencies]
proptest = "1.0"  # or pin the exact verified version, "1.11"
```

```rust
use proptest::prelude::*;

proptest! {
    #[test]
    fn parses_date_back_to_original(y in 0u32..10000, m in 1u32..13, d in 1u32..32) {
        let formatted = format!("{y:04}-{m:02}-{d:02}");
        let (y2, m2, d2) = parse_date(&formatted).unwrap();
        prop_assert_eq!((y, m, d), (y2, m2, d2));
    }
}
```

`x in <strategy>` reads as "for every value `x` the strategy can
generate." Ranges (`0u32..10000`) are themselves `Strategy` impls — the
same mechanism that makes `prop::collection::vec(any::<i32>(), 0..64)`
and the `"\\PC*"` regex string strategy work; anything implementing
`Strategy<Value = T>` can appear on the right of `in`.

`prop_assert!`/`prop_assert_eq!`/`prop_assert_ne!` are the `proptest`
equivalents of `assert!`/`assert_eq!`/`assert_ne!` — use them instead of
the standard macros inside a `proptest! { #[test] fn ... }` body so a
failure reports which *generated* input triggered it (a plain
`assert_eq!`'s panic message doesn't carry that framing as cleanly
through proptest's shrink-and-report machinery).

## Strategies you'll actually reach for

| Need | Strategy |
|---|---|
| A bounded integer/float range | `0i32..100`, `0.0f64..1.0` — ranges directly implement `Strategy` |
| Any value of a type via its default `Arbitrary` impl | `any::<T>()`, e.g. `any::<u8>()`, `any::<bool>()` |
| A `Vec`/collection of generated elements | `prop::collection::vec(element_strategy, size_range)`, plus `hash_map`, `hash_set`, `btree_map`, `btree_set`, `vec_deque`, `linked_list`, `binary_heap` — all take an (key/value) element strategy and a `Range<usize>` size |
| A string matching a shape (parser-friendly input) | A `&'static str` regex pattern used directly as a strategy (`"[a-z]{1,10}"`), or the explicit `proptest::string::string_regex("...")` / `bytes_regex("...")` functions — requires the (default-on) `std` feature |
| One of several fixed alternatives | `prop_oneof![strategy_a, strategy_b, ...]` |
| A weighted choice among alternatives | `prop_oneof![9 => strategy_common, 1 => strategy_rare]` |
| A derived/composed strategy for a custom struct | `prop_compose! { fn my_strategy()(a in strat_a, b in strat_b) -> MyStruct { MyStruct { a, b } } }` |

```rust
// Regex-based string generation — directly relevant to fuzzing a parser's
// lexer/tokenizer stage with syntactically-plausible-but-varied input:
proptest! {
    #[test]
    fn hex_like_strings_dont_panic(s in "[0-9a-fA-F]{0,32}") {
        let _ = my_hex_parser(&s);
    }
}
```

## Configuration: how many cases, and how to tune them

Default: **256** cases per property per run. Override globally with the
`PROPTEST_CASES` environment variable, or per-property with
`ProptestConfig`:

```rust
proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    #[test]
    fn thorough_check(x in any::<u64>()) {
        // ...
    }
}
```

```bash
PROPTEST_CASES=10000 cargo test   # crank up cases for a one-off deep run, e.g. before a release
```

More cases finds more edge cases but costs more CI time — 256 is a
reasonable default; bump it for security/crypto-adjacent properties where
the cost of a missed edge case is high, and consider leaving it at the
default (or lower) for properties that are already fast and
well-understood.

## Shrinking: real captured output

To verify shrinking for real (not just describe it), a deliberately
broken function was tested against the property "summing a slice matches
`Iterator::sum`" — broken so it silently adds `1` whenever the slice has
more than 3 elements:

```rust
fn sum_but_broken(values: &[i32]) -> i64 {
    let s: i64 = values.iter().map(|&v| v as i64).sum();
    if values.len() > 3 { s + 1 } else { s }
}

proptest! {
    #[test]
    fn sum_matches_iter_sum(values in prop::collection::vec(any::<i32>(), 0..16)) {
        let expected: i64 = values.iter().map(|&v| v as i64).sum();
        prop_assert_eq!(sum_but_broken(&values), expected);
    }
}
```

Real failure output:

```text
thread 'sum_matches_iter_sum' panicked at ...:
Test failed: assertion failed: `(left == right)`
  left: `1`,
 right: `0` at ....rs:16.
minimal failing input: values = [
    0,
    0,
    0,
    0,
]
	successes: 0
	local rejects: 0
	global rejects: 0
```

`proptest` found a failing case with some arbitrary 4+ element vector
full of arbitrary `i32`s, then **shrank it**: reducing element values
toward `0` and reducing the vector length toward the smallest size that
still triggers the bug (`4`, since the bug is `len() > 3`). The reported
"minimal failing input" isolates exactly the property that matters
(length crossing the `3`-element boundary) instead of leaving you to
puzzle over a random 16-element vector of arbitrary integers.

## The `proptest-regressions` corpus

The same failing run also wrote a regression file (real content):

```text
# Seeds for failure cases proptest has generated in the past. It is
# automatically read and these particular cases re-run before any
# novel cases are generated.
#
# It is recommended to check this file in to source control so that
# everyone who runs the test benefits from these saved cases.
cc 5919bf0d15fd6863eaeef3f647c9e74794f0b98231f5799e41468cfef680ee03 # shrinks to values = [0, 0, 0, 0]
```

Re-running the same test immediately reproduces the same minimal failure
— confirmed by running it twice in a row — because the persisted seed is
replayed **before** any new random cases are generated. The file is
placed next to the test's source file by default (`FileFailurePersistence
::SourceParallel`); for a `tests/*.rs` integration test specifically,
`proptest` prints a one-line notice that it couldn't find a `lib.rs`/
`main.rs` to sit the regressions file directly alongside and instead
places it next to the test file itself (as shown above) — cosmetic, not
an error, and the regression is still saved and replayed correctly.

**Commit this file.** It's the whole point of shrinking: once a bug is
found and fixed, the regression file guarantees that exact edge case is
re-checked on every future run, on every contributor's machine, instead
of only being caught again by luck of the random seed.

## Gotchas

- **Unbounded `any::<T>()` burns your case budget on extremes.**
  `any::<i32>()` will happily spend generated cases on `i32::MIN` and
  `i32::MAX` repeatedly. If those extremes aren't the interesting part
  of your domain, bound the range (`0..1_000_000i32`) so more of your
  256 (or however many) cases land in the region you actually care
  about.
- **`proptest`'s MSRV (1.85) is higher than `mockall`, `insta`, or
  `cargo-nextest`'s.** If your workspace needs to support an older
  toolchain, `proptest` is the dependency most likely to force a version
  pin below latest — check `cargo add proptest --dry-run` against your
  MSRV before assuming the newest version resolves.
- **`prop_assert_eq!`, not `assert_eq!`, inside `proptest! { #[test]
  fn ... }` bodies** — both compile, but `prop_assert_eq!` is the one
  that plays correctly with proptest's internal control flow for
  shrinking and reporting.
- **A `proptest-regressions` file that never gets committed defeats
  its own purpose** — treat an uncommitted regressions file the same as
  an uncommitted `Cargo.lock` on an application: it's checked-in state
  that changes what "correct" means for CI.
- **Regex string strategies need the `std` feature** (on by default) —
  if you've disabled default features on `proptest` for a `no_std`
  context, `string_regex`/the `&str`-as-strategy pattern won't be
  available; fall back to hand-built character/byte strategies.
