# `cargo-nextest` — a faster, process-isolated, retry-capable test runner

Version **0.9.140** (released 2026-07-05), verified via `crates.io` and a
real local install of the prebuilt binary. `cargo-nextest` is **not** a
replacement for `libtest` or for how you write tests — every `#[test]` fn
from the previous reference runs completely unchanged. It's a replacement
for the *runner*: the thing that discovers test binaries, decides how to
execute them, and reports the result.

## Why it exists: process isolation

Plain `cargo test` runs every test as a separate **OS thread inside one
process** per test binary. That's fast to spin up, but it means:

- A test that mutates global/thread-local state (an env var, a
  singleton, a `static` with interior mutability) can leak into a
  sibling test running concurrently in the same process.
- A test that segfaults, aborts, or does something UB-adjacent can take
  the entire test binary down with it — every other test in that binary
  reports as "didn't run" rather than a clean pass/fail.
- There's no way to retry a single failing test without also
  re-running everything else that happened to be mid-flight in the same
  process.

`cargo-nextest` instead runs **each individual test in its own freshly
spawned process**. This is confirmed by direct experiment: a test using a
process-local `static AtomicUsize` counter resets to `0` on every
nextest retry (because each retry is a new process), whereas a
file-persisted counter correctly accumulates across retries — proof the
isolation is real, not simulated. The project's own claim is "up to 3×
faster than `cargo test`" through this execution model plus better
parallelism scheduling; treat that specific multiplier as nextest's own
marketing number rather than an audited benchmark, but the architectural
reasoning behind it (more effective parallelism, no head-of-line blocking
from one slow test's thread) is sound.

## Installation

```bash
# Fastest: cargo-binstall (downloads a prebuilt binary, verifies it)
cargo binstall cargo-nextest --secure

# Package managers
brew install cargo-nextest        # macOS/Linux
pacman -S cargo-nextest           # Arch Linux
winget install nextest.cargo-nextest  # Windows

# Direct prebuilt-binary download (what CI images typically use)
curl -LsSf https://get.nexte.st/latest/linux | tar zxf - -C "${CARGO_HOME:-~/.cargo}/bin"
curl -LsSf https://get.nexte.st/latest/mac   | tar zxf - -C "${CARGO_HOME:-~/.cargo}/bin"
```

No single MSRV is prominently published for the `cargo-nextest` tool
binary itself (as opposed to the projects it tests) — this is a non-issue
in practice because prebuilt binaries are the standard install path;
you're not compiling nextest against your project's toolchain.

## Running tests

```bash
cargo nextest run                      # everything, workspace-wide
cargo nextest run -p kvstore_core      # one package
cargo nextest run test_name_substring  # substring filter, same as `cargo test`
```

Real output against a small workspace (unit tests + one integration-test
file + one proptest file):

```text
────────────
 Nextest run ID caee9022-... with nextest profile: default
    Starting 11 tests across 3 binaries
        PASS [   0.010s] ( 1/11) kvstore_core tests::add_two_returns_result
        PASS [   0.011s] ( 2/11) kvstore_core tests::it_adds
        ...
        PASS [   0.011s] ( 8/11) kvstore_core::integration_kv parses_the_sample_config
        PASS [   0.042s] (10/11) kvstore_core::proptest_roundtrip csv_roundtrip
────────────
     Summary [   0.091s] 11 tests run: 11 passed, 0 skipped
```

Notice the test IDs: `<package> <module::path>::<fn>` for unit tests, and
`<package>::<integration-test-file-stem> <fn>` for integration tests — a
different binary per `tests/*.rs` file, exactly matching the layout from
`references/cargo-test-fundamentals.md`.

**Doc tests do not appear in that list.** This is the single most
important gotcha in this reference: nextest's test-discovery model is
built around test *binaries*, and `rustdoc --test` compiles/runs each doc
example as its own ad hoc program rather than producing a discoverable
test binary nextest can enumerate. If your CI pipeline switched from
`cargo test` to `cargo nextest run` and nobody added a separate `cargo
test --doc` step, your doc-test coverage silently stopped running —
no error, no red X, just quietly absent. Fix:

```bash
cargo nextest run && cargo test --doc
```

## Configuration: `.config/nextest.toml`

Lives at the workspace root, under `[profile.<name>]`. The `default`
profile is used unless you pass `--profile <name>`:

```toml
[profile.default]
retries = 2

[profile.ci]
retries = { backoff = "exponential", count = 3, delay = "1s", max-delay = "5s" }
slow-timeout = { period = "30s", terminate-after = 2 }

[profile.ci.junit]
path = "junit.xml"

[[profile.ci.overrides]]
filter = 'test(flaky)'
retries = 4
```

(This exact file was used to produce every real command output on this
page — `retries`, `slow-timeout`, `junit`, and `overrides` all parsed and
behaved as shown.)

### Retries and flaky tests

```toml
[profile.default]
retries = 3                     # up to 3 retries (4 total attempts) on failure
```

or with backoff, useful when the flakiness is rate-limiting/timing
related and hammering immediately would just fail again:

```toml
retries = { backoff = "fixed", count = 3, delay = "1s" }
retries = { backoff = "exponential", count = 4, delay = "2s", max-delay = "10s", jitter = true }
```

Real output from a test that fails twice, then passes (`retries = 2` in
`[profile.default]`, so 3 total attempts allowed):

```text
  TRY 2 FAIL [   0.010s] (───) kvstore_core::scratch_flaky_demo flaky_until_third_try
  stderr ───
    thread 'flaky_until_third_try' (...) panicked at tests/scratch_flaky_demo.rs:23:5:
    attempt 2 < 3
  TRY 3 PASS [   0.009s] (1/1) kvstore_core::scratch_flaky_demo flaky_until_third_try
────────────
     Summary [   0.032s] 1 test run: 1 passed (1 flaky), 0 skipped
   FLAKY 3/3 [   0.009s] (1/1) kvstore_core::scratch_flaky_demo flaky_until_third_x
```

The summary explicitly tags the test as `(1 flaky)` rather than silently
reporting a clean pass — a flaky-but-eventually-green test is visible in
the report, not hidden, which is the point: you get signal that
something is unreliable *and* you don't get paged for it at 3am.

**Retries are a band-aid for genuinely environmental flakiness (network
blips, timing races against a real clock/scheduler), not a substitute for
fixing a test that's flaky because of a real bug** (e.g. unseeded
randomness hitting an actual edge case, or a genuine race condition in
the code under test). Retrying a test that fails because of a real bug
just makes CI green less often instead of never — it doesn't make the bug
go away.

### Per-test overrides

`[[profile.<name>.overrides]]` is an array of tables, each scoped by a
**filterset** expression (see below), letting you apply different
settings to a subset of tests:

```toml
[[profile.ci.overrides]]
filter = 'test(flaky)'      # any test with "flaky" in its name
retries = 4

[[profile.ci.overrides]]
filter = 'test(slow_suite)'
slow-timeout = { period = "120s", terminate-after = 2 }
```

### The filterset language (`-E`/`--filterset`)

```bash
cargo nextest run -E 'test(flaky)'
cargo nextest run -E 'package(kvstore_core) and test(parse)'
cargo nextest run -E 'not test(slow)'
cargo nextest run -E 'deps(kvstore_core)'      # a package plus its dependencies
cargo nextest run -E 'rdeps(kvstore_core)'     # a package plus its reverse-dependencies
```

Real output using `-E 'test(flaky)' --profile ci`, showing nextest
correctly narrowing to one test out of the full suite:

```text
 Nextest run ID b4ae25e3-... with nextest profile: ci
    Starting 1 test across 4 binaries (11 tests skipped)
        PASS [   0.015s] (1/1) kvstore_core::scratch_flaky_demo flaky_until_third_try
────────────
     Summary [   0.022s] 1 test run: 1 passed, 11 skipped
```

Core predicates confirmed against the current docs: `test(NAME)`,
`package(NAME)`, `deps(NAME)`, `rdeps(NAME)`, `default()` (the
configured default filter), combined with `and`, `not`, parentheses for
grouping, and `|` (or `+`) for union. The nextest docs also list
binary/platform/kind-scoped predicates (e.g. matching by binary ID or
target platform) for more advanced filtering — verify the exact predicate
name you need against `cargo nextest run --help` or
`nexte.st/docs/filtersets/` before relying on anything not listed here,
since this DSL has grown over nextest's releases.

### CI partitioning (sharding across runners)

```bash
cargo nextest run --partition slice:1/4     # bucket 1 of 4, round-robin, PREFERRED
cargo nextest run --partition hash:1/3      # deterministic bucket by test name hash
cargo nextest run --partition count:1/3     # per-binary bucketing — DISCOURAGED
```

Real output for `--partition slice:1/2` against a 12-test suite:

```text
    Starting 6 tests across 4 binaries (6 tests skipped)
────────────
     Summary [   0.139s] 6 tests run: 6 passed, 6 skipped
```

`slice` partitioning applies **after** all other filters, so it composes
cleanly with `-E`/name filters. Prefer `slice` over the older `count`
scheme: `count` buckets whole test *binaries*, so a workspace with one
binary containing 500 tests and nine binaries containing 5 tests each
produces wildly uneven shards; `slice` round-robins individual tests, so
shard sizes stay balanced regardless of how tests are distributed across
binaries.

### JUnit XML output

```toml
[profile.ci.junit]
path = "junit.xml"
```

```bash
cargo nextest run --profile ci
```

writes a Jenkins-flavored JUnit report to `target/nextest/ci/junit.xml`
(the path is relative to, and namespaced under, the profile name). Real
generated output:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="nextest-run" tests="1" failures="0" errors="0" uuid="..." timestamp="..." time="0.022">
    <testsuite name="kvstore_core::scratch_flaky_demo" tests="1" disabled="0" errors="0" failures="0">
        <testcase name="flaky_until_third_try" classname="kvstore_core::scratch_flaky_demo" timestamp="..." time="0.015">
        </testcase>
    </testsuite>
</testsuites>
```

One `<testsuite>` per test binary, one `<testcase>` per test — feed this
straight into any CI dashboard that understands JUnit (GitLab, Jenkins,
GitHub Actions annotations via a JUnit-reporting action, etc.). If `path`
is unset, JUnit reporting is simply disabled for that profile — there's
no separate on/off flag.

## Gotchas

- **Doc tests are invisible to nextest** — see above; always pair
  `cargo nextest run` with `cargo test --doc` in CI.
- **A `static`/thread-local counter will not survive a nextest
  retry.** Each retry is a new process; only externally-persisted state
  (a file, an env var set by the *harness* rather than the test itself,
  a real external service) survives across attempts. If you're
  simulating "succeeds on the Nth try" for a demo or a genuinely
  stateful integration check, persist to disk, not to a `static`.
- **`count:m/n` partitioning is legacy** — prefer `slice:m/n` for new CI
  setups; only reach for `count` if you specifically need its
  per-binary bucketing semantics for a reason `slice` can't satisfy.
- **Retries mask real bugs if overused.** A `retries` setting high
  enough to always eventually pass turns "this test caught a bug" into
  "this test caught a bug on the 5th attempt, so CI stayed green" — treat
  a test that needs retries as a signal to investigate, not just a
  config knob to tune until the failures disappear from view.
