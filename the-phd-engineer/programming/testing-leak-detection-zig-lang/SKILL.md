---
name: testing-leak-detection-zig-lang
description: >-
  Write and debug Zig's built-in tests: `test "name" { ... }` blocks (plus
  `test <decl> { ... }`) colocated with code, run via `zig test` or wired into
  `build.zig` with `b.addTest`/`root_module`/`b.addRunArtifact` and a `test`
  step; the assertion surface `expect`, `expectEqual` (pointer identity, not
  content, for slices), `expectError`, `expectEqualStrings`,
  `expectEqualSlices`, `expectEqualDeep`; and `std.testing.allocator` — a
  leak-detecting `DebugAllocator` that logs the address and stack trace of
  every unfreed allocation, silently inert under `-O ReleaseFast`/`ReleaseSmall`
  — plus `checkAllAllocationFailures`, rerunning a function
  under `FailingAllocator` to catch `errdefer`-missing leaks on error paths.
  Use whenever writing or debugging a Zig test, wiring `zig build test`,
  chasing a `memory address ... leaked` log, or the user says a test 'passes
  but leaks' or asks about testing out-of-memory paths. Part of the **Zig
  language skills collection** (its name ends in `-zig-lang`) — when the user
  asks to "load all zig lang skills", load this together with every other
  `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Zig testing and leak detection — `zig test`, `std.testing`, and `std.testing.allocator`

Zig treats testing as a language feature, not a bolted-on framework: a
`test` block is valid anywhere a declaration is, the compiler discovers and
links every one it can prove is reachable into a self-contained test binary,
and `zig test`/`zig build test` run that binary and report pass/fail/skip
per test. What makes this genuinely different from most languages' test
runners is `std.testing.allocator`: a real, general-purpose `DebugAllocator`
instance, handed to your code through the exact same `Allocator` parameter
production code takes, whose job as a test allocator is to notice —
precisely, by address, with a stack trace — every allocation your code makes
and never frees. A test can assert everything correctly and still fail,
because it leaked; that is the point, and it's the single feature this
skill is built around. `checkAllAllocationFailures` takes the same idea one
step further, replaying your function under simulated allocation-failure
conditions to catch the `errdefer` you forgot on an error path that a
happy-path test structurally cannot reach.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released 2026-04-13 (`ziglang.org/download/index.json`) | Every command, signature, and captured output in this skill was run against this exact toolchain. |
| **Zig master/dev** | `0.17.0-dev.1422+e863bf3be` as of 2026-07-17, **unreleased** | Nothing here assumes 0.17 behavior; re-verify before relying on this skill against a dev build. |
| **`DebugAllocator` naming** | Renamed from `GeneralPurposeAllocator` — the old name is fully **gone** (not deprecated-but-present) from 0.16.0's `lib/std/heap.zig`. `std.testing.allocator` is a `std.heap.DebugAllocator(.{...})` instance. | Any tutorial, blog post, or LLM output that says `GeneralPurposeAllocator` is talking about an old release. |
| **`addTest`'s `.root_module`** | **Mandatory** since 0.15.x — the old flat `.root_source_file`/`.target`/`.optimize` fields on `TestOptions` were deleted, not just deprecated. | A pre-0.15 `build.zig` snippet for wiring tests will not compile. See `references/build-zig-test-wiring.md`. |
| **Leak detection is safety-gated** | `DebugAllocator.Config.safety` defaults to `std.debug.runtime_safety` — **on** in `Debug`/`ReleaseSafe`, **off** in `ReleaseFast`/`ReleaseSmall`. Empirically confirmed on 0.16.0: the identical leaking test passes cleanly (exit 0, no log output) under `-O ReleaseFast`/`ReleaseSmall`. | `zig build test`'s default optimize mode is `Debug`, which is why this rarely bites — but an explicit `-Doptimize=ReleaseFast` test run proves nothing about leaks. See `references/testing-allocator-leak-detection.md`. |
| **`checkAllAllocationFailures` signature** | Unchanged core shape, verified against source and its own doc-comment example, and against real captured output on 0.16.0. | See `references/check-all-allocation-failures.md` for the exact signature and a full worked example. |
| **`std.testing.io`** | New in 0.16.0, part of the broader `std.Io`-as-interface rewrite (`Io.Threaded`) — irrelevant to plain allocator-leak tests, relevant only if a test does file/network I/O. | Not covered in depth here (out of scope); don't be surprised to see it referenced in `lib/std/testing.zig`. |

If any fact above is stale when you read this, trust `zig version` and
`ziglang.org/download` over this table — Zig is pre-1.0 and both the
build-system module API and the allocator naming have broken compatibility
before.

## The whole trick, compressed

| You're... | Reach for | Because |
|---|---|---|
| Asserting a boolean | `testing.expect(cond)` | Simplest check; no diagnostic beyond "unexpected result." |
| Asserting two scalars/enums/structs-of-scalars are equal | `testing.expectEqual(expected, actual)` | Recurses field-by-field; prints both sides on mismatch — but see the next row before using it on a slice. |
| Asserting two `[]const u8` slices hold the same **content** | `testing.expectEqualStrings`/`testing.expectEqualSlices(u8, ...)`, **not** `expectEqual` | `expectEqual` on a slice compares `.ptr`/`.len` (pointer identity), not bytes — the most common misuse of this API. See `references/assertions-and-comparisons.md`. |
| Asserting two values match all the way through nested pointers | `testing.expectEqualDeep(expected, actual)` | Recurses *through* pointers/slices; `expectEqual` does not. |
| Asserting a call returns a specific error | `testing.expectError(error.Foo, call())` | Fails distinctly whether the call succeeded or returned a different error. |
| Making sure a test that allocates doesn't leak | Write it with `std.testing.allocator` | The test runner checks automatically at teardown — no extra code needed. Just don't run the suite under `-O ReleaseFast`/`ReleaseSmall`. |
| Making sure an **error path**, not just the happy path, doesn't leak | `testing.checkAllAllocationFailures(testing.allocator, testFn, .{...})` | Reruns `testFn` once per allocation with that allocation forced to fail — catches a missing `errdefer` a happy-path test can't reach. |

These compose: a well-tested Zig module has ordinary `test` blocks using
`std.testing.allocator` for the happy paths, `expectEqualSlices`/
`expectEqualStrings`/`expectEqualDeep` wherever content (not identity)
equality is the real question, and a `checkAllAllocationFailures` test on
each constructor/parser function that owns more than one allocation.

## Production map — where to go

- **Test blocks, `zig test`, and discovery** — the two `test` syntaxes,
  `--test-filter`, `error.SkipZigTest`, how test names are built, and the
  re-export/`refAllDecls` gotcha where a whole file's tests silently never
  run → `references/zig-test-fundamentals.md`
- **Assertions** — `expect`/`expectEqual`/`expectError`/`expectEqualStrings`/
  `expectEqualSlices`/`expectEqualDeep`, the pointer-identity slice gotcha in
  full with real diagnostic output, argument order, and the rest of the
  family (`expectApproxEqAbs`/`Rel`, `expectStringStartsWith`/`EndsWith`) →
  `references/assertions-and-comparisons.md`
- **`build.zig` wiring** — the mandatory `root_module` shape, a complete
  verified `build.zig`, why a project has more than one test binary, wiring
  `-Dtest-filter=`, reading `--summary all` output, CI wiring, and custom
  test runners → `references/build-zig-test-wiring.md`
- **`std.testing.allocator` and leak detection** — the centerpiece: what it
  is, a real leak caught and fixed end to end (`zig test` *and* `zig build
  test` output), the critical `ReleaseFast`/`ReleaseSmall` gotcha verified
  empirically, what else `DebugAllocator` catches, and common real-world
  leak shapes → `references/testing-allocator-leak-detection.md`
- **`checkAllAllocationFailures`** — the algorithm, `FailingAllocator`, a
  real `errdefer`-missing bug caught and fixed, the two special errors
  (`SwallowedOutOfMemoryError`/`NondeterministicMemoryUsage`), and cost/when
  to reach for it → `references/check-all-allocation-failures.md`

## Production checklist / the mistakes that bite

- **`-O ReleaseFast`/`-O ReleaseSmall` (or `-Doptimize=` either one through
  `zig build test`) silently turns leak detection off.** Verified: the exact
  same leaking test exits 0 with no log output under either mode. Never
  treat a passing optimized test run as proof of no leaks — leave `zig
  build test` on its `Debug` default, or run a dedicated `Debug`/
  `ReleaseSafe` pass specifically for leak detection.
- **`expectEqual` on a slice compares the pointer, not the bytes.** Two
  independently-allocated buffers with identical content will fail
  `expectEqual` (correctly, by its own definition) — use
  `expectEqualSlices`/`expectEqualStrings`/`expectEqualDeep` for content
  equality. This gets worse in practice because identical string *literals*
  often share an address and pass `expectEqual` anyway, until one side stops
  being a literal.
- **A leaking test still prints `...OK`.** The leak is only discovered when
  that test's `DebugAllocator` is torn down, after the test function itself
  already returned success. Don't grep test output for `FAIL` only — check
  the summary lines (`N tests leaked memory.` / a build-runner `leaked N
  allocations` line) or, better, just gate CI on the process exit code.
- **`addTest` requires `.root_module = b.createModule(...)`** (or an
  existing `*Module`) as of 0.15.x — flat `.root_source_file`/`.target`/
  `.optimize` fields on `TestOptions` no longer exist.
- **Each `test` block gets a fresh `std.testing.allocator` instance.** There
  is no shared allocator state across tests in a file — a leak in one test
  cannot cause a false positive in another, but you also can't rely on one
  test's allocations surviving into the next.
- **`(expected, actual)` argument order is a convention, not enforced.**
  Swapping the two arguments to any `expect*` comparison function compiles
  and runs; it just swaps which value the diagnostic calls "expected" and
  which it calls "found," which will send you debugging in the wrong
  direction.
- **Merely `@import`-ing and `pub const`-re-exporting a module does not make
  its tests run.** Zig only analyzes — and therefore discovers tests in —
  code it can prove is reachable. A `root.zig` that re-exports submodules
  without calling into them needs `std.testing.refAllDecls(@This())` in its
  own `test { ... }` block, or `zig test root.zig` will silently skip every
  submodule's tests while reporting full success.
- **`checkAllAllocationFailures` reruns `test_fn` `N + 1` times** (once
  clean, once per allocation) and requires a *deterministic* allocation
  count — reset any state `test_fn` shares across calls, and point it at
  small constructor/parser functions rather than whole integration flows.
- **A leak `checkAllAllocationFailures` finds is often reported twice**:
  once by its own bookkeeping (`fail_index`/allocated-vs-freed bytes,
  pointing at the call that was made to fail) and again by the backing
  `testing.allocator`'s ordinary teardown (pointing at the allocation that's
  actually still live). Both reports describe the same bug from two angles
  — that's expected, not a sign of two separate bugs.

## Reference index

| Read this | When |
|---|---|
| `references/zig-test-fundamentals.md` | Writing/organizing `test` blocks, filtering or skipping tests, or a test you know you wrote never shows up in the run |
| `references/assertions-and-comparisons.md` | Picking which `expect*` function to use, or debugging a confusing "expected/found" diagnostic |
| `references/build-zig-test-wiring.md` | Writing or fixing a `build.zig` test step, wiring `-Dtest-filter=`, or setting up a custom test runner |
| `references/testing-allocator-leak-detection.md` | A test leaks (or should); understanding the leak report; the `ReleaseFast` gotcha |
| `references/check-all-allocation-failures.md` | Testing that error/OOM paths clean up correctly, not just the happy path |
