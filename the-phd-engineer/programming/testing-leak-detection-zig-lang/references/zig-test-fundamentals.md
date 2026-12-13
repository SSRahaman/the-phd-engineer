# Test blocks, `zig test`, and test discovery

Contents: [Two ways to write a `test` block](#two-ways-to-write-a-test-block) ·
[Running tests directly with `zig test`](#running-tests-directly-with-zig-test) ·
[Filtering with `--test-filter`](#filtering-with---test-filter) ·
[Skipping a test at runtime](#skipping-a-test-at-runtime) ·
[How test names are built](#how-test-names-are-built) ·
[Test discovery is not automatic: the re-export gotcha](#test-discovery-is-not-automatic-the-re-export-gotcha) ·
[A struct's own unreferenced test](#a-structs-own-unreferenced-test)

All commands and output below were run against **Zig 0.16.0** (`zig
version`). Test discovery mechanics in particular have changed across Zig
releases before — re-verify against `zig version` if you're not certain
you're on 0.16.0.

## Two ways to write a `test` block

The common form names the test with a string, and can live directly next to
the code it exercises — no separate test file, directory, or attribute
required:

```zig
const std = @import("std");

fn add(a: i32, b: i32) i32 {
    return a + b;
}

test "add handles positives" {
    try std.testing.expect(add(2, 2) == 4);
}
```

The second form names a test after a declaration instead of a string —
useful for "this is *the* canonical test for this function," and it shows up
attached to that declaration in generated documentation:

```zig
test add {
    try std.testing.expect(add(2, 2) == 4);
}
```

Both compile to the same thing under the hood (an entry in
`builtin.test_functions`); the only difference is the name and, for the
`test <decl>` form, a compiler-checked link to a real declaration (typo the
name and you get a compile error, not a silently-orphaned test).

## Running tests directly with `zig test`

```text
$ zig test my_file.zig
1/1 my_file.test.add handles positives...OK
All 1 tests passed.
```

`zig test` compiles `my_file.zig` as its own small program whose `main`
is the default test runner (`lib/compiler/test_runner.zig`), then runs it.
Every `test` block reachable from that file (see
[discovery](#test-discovery-is-not-automatic-the-re-export-gotcha) below)
becomes one entry, run in declaration order, each in its own scope with a
fresh `std.testing.allocator` — see
`references/testing-allocator-leak-detection.md` for what "fresh" buys you.

Exit code is **0** only if every test passed and nothing leaked; **1**
otherwise (failed assertion, leak, or an error logged via `std.log.err`/
`warn` during the run — see the leak-detection reference for why a logged
error also fails the run).

## Filtering with `--test-filter`

```text
$ zig test suite.zig --test-filter "filter target"
1/2 suite.test.alpha filter target...OK
2/2 suite.test.beta filter target...OK
All 2 tests passed.
```

`--test-filter <substring>` runs only tests whose full name *contains* that
substring (plain substring match, not a regex). Pass `--test-filter`
**multiple times** to OR several substrings together — a test runs if it
matches *any* of them:

```text
$ zig test suite.zig --test-filter "alpha" --test-filter "add"
1/2 suite.decltest.add...OK
2/2 suite.test.alpha filter target...OK
All 2 tests passed.
```

There is no `build.zig`-level filter flag by default — see
`references/build-zig-test-wiring.md` for wiring a `-Dtest-filter=` build
option through to `addTest`'s `.filters` field so `zig build test` supports
the same workflow.

## Skipping a test at runtime

Return `error.SkipZigTest` from anywhere in a test body to mark it skipped
rather than passed or failed — useful behind a platform check or an
environment-variable-gated integration test:

```zig
test "only meaningful on Linux" {
    if (@import("builtin").os.tag != .linux) return error.SkipZigTest;
    // ... linux-only assertions ...
}
```

```text
$ zig test suite.zig
2/4 suite.test.only meaningful on Linux...SKIP
3 passed; 1 skipped; 0 failed.
```

Skipped tests don't fail the run (exit code stays 0 if everything else
passes) and are counted separately in the summary line — distinct from
`#[ignore]` in other languages only in that there's no separate "explicitly
run the skipped ones" flag; the condition is just an `if` you write yourself.

## How test names are built

Names shown in `zig test` output and in leak/failure diagnostics follow the
declaration path, which matters when you're grepping CI logs for a specific
failure:

| Form | Example source | Printed name |
|---|---|---|
| String-named, file scope | `test "add handles positives" { ... }` | `<file>.test.add handles positives` |
| Decl-named | `test add { ... }` | `<file>.decltest.add` |
| String-named, nested in a struct | `test "..." { ... }` inside `const Foo = struct { ... }` | `<file>.Foo.test.<name>` |
| Unnamed (`test { ... }`) | `test { std.testing.refAllDecls(@This()); }` | `<file>.test_0`, `.test_1`, ... (auto-indexed) |

`<file>` is the source file's name without extension when compiled directly
via `zig test`; under `zig build test` it's the *module's* root-source
identifier instead (commonly `root`, since that's Zig's own name for a
compilation's entry file — `@import("root")` is valid Zig and refers to it
regardless of the file's actual name on disk).

## Test discovery is not automatic: the re-export gotcha

This trips people up constantly, and it's easy to verify wrong assumptions
about, so here's the real behavior. Zig only analyzes code it can prove is
reachable — `test` blocks included. A file you merely `@import` and
re-export as `pub const`, without ever calling anything from it, is **not**
analyzed, and its tests are invisible to `zig test`:

```zig
// foo.zig
const std = @import("std");
pub fn helper() i32 { return 99; }
test "foo's own test" { try std.testing.expect(helper() == 99); }
```

```zig
// root.zig — re-exports foo but never calls into it
const std = @import("std");
pub const foo = @import("foo.zig");

test "root's own test" {
    try std.testing.expect(1 + 1 == 2);
}
```

```text
$ zig test root.zig
1/1 root.test.root's own test...OK
All 1 tests passed.
```

Only **one** test ran. `foo.zig`'s test never executed, never even compiled
far enough to be discovered — and `zig test` reports total success. Fix it
with `std.testing.refAllDecls`, called on the root module, inside its own
(commonly unnamed) `test` block:

```zig
// root.zig
const std = @import("std");
pub const foo = @import("foo.zig");

test "root's own test" {
    try std.testing.expect(1 + 1 == 2);
}

test {
    std.testing.refAllDecls(@This());
}
```

```text
$ zig test root.zig
1/3 root.test.root's own test...OK
2/3 root.test_0...OK
3/3 foo.test.foo's own test...OK
All 3 tests passed.
```

`refAllDecls(@This())` walks every declaration of the given type/namespace
(here, the root file's own top-level declarations, which includes `foo` —
itself a whole imported module) and references each one, forcing the
compiler to analyze it. That analysis is what makes `foo`'s own top-level
tests reachable. This is exactly the shape of a real multi-file library:
a `root.zig` that exists mostly to re-export `pub const parser =
@import("parser.zig");`, `pub const codec = @import("codec.zig");`, etc. —
without `refAllDecls`, running `zig test root.zig` alone silently skips
every one of those submodules' tests while still reporting "All N tests
passed." `zig build test` (see `references/build-zig-test-wiring.md`)
sidesteps part of this by letting you point `addTest` at each module you
care about directly, but `refAllDecls` is still the right tool inside a
module that itself re-exports others.

## A struct's own unreferenced test

A narrower, related case: a `test` block nested inside a struct/namespace
that is itself never referenced anywhere in the file. `refAllDecls` on the
*root* does **not** reliably pull this in (it references the struct's
`pub` declarations, not the struct's own nested `test` blocks) — verified
empirically on 0.16.0. What does work is any real reference to the
container itself, e.g. a `comptime` block:

```zig
const std = @import("std");

const Unused = struct {
    pub fn helper() i32 { return 99; }
    test "hidden test inside an unreferenced struct" {
        try std.testing.expect(helper() == 99);
    }
};

comptime {
    _ = Unused; // pulls Unused's own test into discovery
}
```

In practice this rarely comes up deliberately — it's more often the
explanation when a test you *know* you wrote never shows up in `zig test`'s
count at all, and the struct it lives in turns out to be dead code from the
compiler's point of view.
