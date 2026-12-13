# `insta` — snapshot testing for serialized state and UI output

Version **1.48.0** (2026-06-11), MSRV **1.66.0**; the `cargo-insta` CLI is
versioned in lockstep (also **1.48.0**, confirmed via a real local
install's `--version` output). Every workflow on this page — generating a
snapshot, the pending/review cycle, redactions — was run for real against
`rustc`/`cargo` 1.97.1.

## The idea: assert against a stored blob, not a hand-written literal

Once an expected value gets bigger than a few fields — a full JSON
response, a rendered UI tree, a large parsed AST — a hand-maintained
`assert_eq!(result, ExpectedStruct { field_one: ..., field_two: ..., ...
})` literal becomes something nobody actually reviews line-by-line
anymore; changes get rubber-stamped without anyone reading the diff.
`insta` instead serializes the value, diffs it against a stored baseline
file, and gives you a deliberate **review step** (`cargo insta review`)
where you look at exactly what changed and consciously accept or reject
it — the diff itself becomes the code-review artifact.

```toml
[dev-dependencies]
insta = { version = "1.48", features = ["json", "yaml"] }
```

## The core macros

| Macro | Compares |
|---|---|
| `assert_snapshot!(value)` | The value's `Display` output (typically a `String`/`&str`) |
| `assert_debug_snapshot!(value)` | The value's `Debug` output — works on anything deriving `Debug`, no `Serialize` needed |
| `assert_json_snapshot!(value)` | A `serde::Serialize` value, rendered as JSON — needs the `json` feature |
| `assert_yaml_snapshot!(value)` | Same, as YAML — needs the `yaml` feature |
| `assert_csv_snapshot!` / `assert_toml_snapshot!` / `assert_ron_snapshot!` | Same idea, other formats — each behind its own feature flag |

## File snapshots: a real captured example

```rust
// src/lib.rs — parse_kv as defined in references/cargo-test-fundamentals.md
#[test]
fn parse_kv_snapshot() {
    let parsed = parse_kv("port = 8080\n# a comment\nhost = localhost\n");
    // HashMap iteration order is unspecified — sort_maps makes the
    // serialized output deterministic instead of flaking between runs.
    insta::with_settings!({sort_maps => true}, {
        insta::assert_json_snapshot!(parsed);
    });
}
```

First run (no baseline yet) writes a `.snap.new` pending file rather than
failing outright in a way that blocks you from inspecting it. Accepting
it (`cargo insta accept`, or interactively via `cargo insta review`)
produces the real, committed baseline — actual generated content:

```
---
source: src/lib.rs
expression: parsed
---
{
  "host": "localhost",
  "port": "8080"
}
```

This file (`src/snapshots/kvstore_core__tests__parse_kv_snapshot.snap`)
is what you commit to source control. Every future run compares against
it; an unreviewed, unexpected change to `parse_kv`'s output makes this
test fail with a diff, not a cryptic multi-field `assert_eq!` mismatch.

## Inline snapshots: real accept-workflow, before and after

For small values, an inline snapshot keeps the expectation next to the
assertion instead of in a separate file:

```rust
// BEFORE — an empty `@""` is the "please fill this in" placeholder:
#[test]
fn encode_i32_csv_inline_snapshot() {
    insta::assert_snapshot!(encode_i32_csv(&[1, 2, 3]), @"");
}
```

Running `cargo insta test` (which forces snapshot assertions to report
as passing so the whole suite finishes, then collects what changed)
followed by `cargo insta accept` **rewrites the source file in place**.
Confirmed by actually running this: the line above became, byte for
byte:

```rust
// AFTER — cargo insta accept rewrote @"" to @"1,2,3":
insta::assert_snapshot!(encode_i32_csv(&[1, 2, 3]), @"1,2,3");
```

No separate `.snap` file is created for an inline snapshot — the
assertion and its expected value live in the same place, which is the
right tradeoff for short strings and the wrong one for anything
multi-page; use a file snapshot (the plain macro form, no `@"..."`) once
the expected value gets large.

## The review workflow

```bash
cargo insta test              # run tests; snapshot assertions "pass" and are collected as pending
cargo insta review            # interactively accept/reject/skip each pending snapshot
cargo insta test --review     # do both in one step
cargo insta accept            # non-interactively accept ALL pending snapshots (CI/scripting)
cargo insta reject            # non-interactively reject ALL pending snapshots
cargo insta pending-snapshots # print a summary without touching anything
```

Real `cargo insta --help` output (from the actual 1.48.0 binary),
confirming the exact subcommand set:

```text
Commands:
  review             Interactively review snapshots
  reject             Rejects all snapshots
  accept             Accept all snapshots
  test               Run tests and then reviews
  pending-snapshots  Print a summary of all pending snapshots
  show               Shows a specific snapshot
```

Real `cargo insta pending-snapshots` output against the inline example
above, before accepting:

```text
Pending snapshots:
  src/lib.rs:167

To review a snapshot: cargo insta review --snapshot 'src/lib.rs:167'
To accept a snapshot: cargo insta accept --snapshot 'src/lib.rs:167'
To reject a snapshot: cargo insta reject --snapshot 'src/lib.rs:167'
```

Inside the interactive `cargo insta review` UI: `enter`/`a` accepts,
`escape`/`r` rejects, `space`/`s` skips (decide later) — the diff is
rendered directly in the terminal.

### `INSTA_UPDATE`: the environment variable controlling all of this

| Value | Behavior |
|---|---|
| `auto` (default) | Writes `.snap.new` pending files; **detects CI and refuses to write** — a snapshot mismatch just fails, which is exactly what you want for a CI gate. |
| `always` | Overwrites the baseline `.snap` file directly, no review step. Fast for local bulk-updates after an intentional change; **never set this in CI** — it makes every snapshot assertion "pass" by silently redefining "correct" as "whatever the code currently outputs," which defeats the entire purpose of a regression guard. |
| `no` | Runs tests without writing any `.snap.new` files at all — a stricter CI mode if you want mismatches to fail loudly with zero side effects on disk. |

```bash
INSTA_UPDATE=no cargo test       # explicit CI-safe mode
INSTA_UPDATE=always cargo test   # local bulk-accept, deliberately, never in CI
```

## `Settings` and `with_settings!`

Two equivalent forms — a macro for scoping settings to a block, or the
`Settings` struct directly for more control:

```rust
// Macro form — settings apply only inside the block:
insta::with_settings!({sort_maps => true}, {
    insta::assert_json_snapshot!(some_map);
});
```

```rust
// Struct form — same effect, useful when the settings need to be built
// up conditionally before the assertion:
let mut settings = insta::Settings::clone_current();
settings.set_sort_maps(true);
settings.bind(|| {
    insta::assert_json_snapshot!(some_map);
});
```

Confirmed methods on `Settings` (from `docs.rs`): `clone_current()`,
`bind(FnOnce)`, `bind_to_scope()` (a guard-based alternative to `bind`'s
closure form), `bind_async(future)`, `set_snapshot_path`,
`set_sort_maps`, `set_prepend_module_to_snapshot`, `set_description`, and
— behind the `redactions` feature — `add_redaction`, `set_redactions`,
`clear_redactions`.

## Redactions: masking non-deterministic fields

Timestamps, UUIDs, and similar always-different fields would make every
snapshot fail on every run unless you redact them before comparison.
Requires the `redactions` feature explicitly — **it is not on by
default**:

```toml
insta = { version = "1.48", features = ["json", "redactions"] }
```

```rust
insta::assert_json_snapshot!(&user, {
    ".id" => "[uuid]",                                  // static replacement
    ".created_at" => insta::dynamic_redaction(|value, _path| {
        format!("[timestamp:{}]", value.as_str().unwrap().len())
    }),
    ".scores" => insta::sorted_redaction(),              // sort a collection before comparing
    ".metrics.*" => insta::rounded_redaction(3),          // round floats to 3 decimals
});
```

Selector syntax: `.field` (direct key), `.field.nested`, `["key"]` /
`[index]` for keys/positions that aren't valid identifiers, `[]` to match
every element of an array, `.*` for every key at the current depth, `.**`
for a recursive/deep match. The `redactions` feature pulls in the `pest`
parser-generator crate internally to parse these selectors — a
reasonable dependency-weight tradeoff for the flexibility, but worth
knowing if you're auditing `Cargo.lock` growth.

## `cargo-nextest` integration

`insta` and `cargo-nextest` compose, with one specific caveat: nextest
[doesn't run doc tests](cargo-nextest-runner.md) at all,
and insta's snapshot macros work in doc tests too — so `cargo insta test`
supports a `--test-runner` option (`cargo-test`/`nextest`/`auto`,
configurable via `.config/insta.yaml`'s `runner_fallback`, or the
`INSTA_TEST_RUNNER` env var) that runs your snapshot tests under nextest
for speed while still routing doc tests through plain `cargo test`
underneath. If you invoke nextest directly with doc tests present, you'll
see a deprecation warning; pass `--disable-nextest-doctest` once you've
consciously decided doc tests are handled by a separate step (as
recommended in `references/cargo-nextest-runner.md`) to silence it.

## Gotchas

- **`INSTA_UPDATE=always` in CI is the single most damaging mistake
  here** — it converts a regression guard into a rubber stamp. Leave it
  unset (the CI-aware `auto` default already refuses to write) or pin it
  to `no` explicitly in CI config.
- **The `redactions` feature is opt-in.** `add_redaction` and the `{
  selector => replacement }` trailing-block macro syntax will not
  compile without `features = ["redactions"]` — a very easy thing to
  forget when copying an example from the docs.
- **`assert_json_snapshot!`/`assert_yaml_snapshot!` need their
  respective feature flags** (`json`, `yaml`, ...) — `assert_snapshot!`
  and `assert_debug_snapshot!` are the only two available with zero
  extra features, since they use `Display`/`Debug` rather than `serde`.
- **A large inline snapshot hurts code readability far more than a
  large file snapshot does** — once the expected value is more than a
  couple of lines, switch to the file-snapshot macro form so `src/*.rs`
  stays about logic, not fixture data.
- **Nextest doesn't see doc tests, so a doc-test-only snapshot assertion
  needs `cargo test --doc` (or `cargo insta test` with its automatic
  runner routing) — it will silently never run under a bare `cargo
  nextest run`,** exactly like any other doc test.
