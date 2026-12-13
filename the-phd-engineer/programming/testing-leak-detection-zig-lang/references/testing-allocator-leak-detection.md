# `std.testing.allocator` — leak detection, mechanics, and its one big gotcha

Contents: [What `testing.allocator` actually is](#what-testingallocator-actually-is) ·
[A real leak, caught](#a-real-leak-caught) · [The fix](#the-fix) ·
[Reading the report](#reading-the-report) ·
[Same leak, under `zig build test`](#same-leak-under-zig-build-test) ·
[The gotcha: silently disabled under `ReleaseFast`/`ReleaseSmall`](#the-gotcha-silently-disabled-under-releasefastreleasesmall) ·
[What else `DebugAllocator` catches](#what-else-debugallocator-catches) ·
[Common real-world leak sources](#common-real-world-leak-sources) ·
[Workflow: from log line to fix](#workflow-from-log-line-to-fix)

All output on this page is real, captured verbatim from `zig test`/`zig build
test` **0.16.0** on macOS/aarch64. Addresses, cache hashes, and `--seed=`
values are non-deterministic and will differ on your machine; everything
else — the log format, the stack trace shape, the exit codes, the pass/leak
split — is stable behavior, not an artifact of this one run.

## What `testing.allocator` actually is

`std.testing.allocator` is not a special-purpose mock. It is a real
`std.heap.DebugAllocator` instance (renamed from `GeneralPurposeAllocator` in
an earlier release — that old name is gone from 0.16.0's `std/heap.zig`
entirely, not just deprecated), wired up by the default test runner
(`lib/compiler/test_runner.zig`) once per test:

```zig
// lib/std/testing.zig (0.16.0), abbreviated
pub const allocator = allocator_instance.allocator();
pub var allocator_instance: std.heap.DebugAllocator(.{
    .stack_trace_frames = if (std.debug.sys_can_stack_trace) 10 else 0,
    .resize_stack_traces = true,
    .canary = @truncate(0x2731e675c3a701ba),
}) = .init;
```

Two details worth internalizing before you look at any output:

- **Every `test` block gets a fresh instance.** The runner does
  `testing.allocator_instance = .{};` at the top of each test's iteration and
  tears it down at the bottom. A leak in test A cannot make test B "leak" by
  association, and freeing memory across a test boundary doesn't work either
  — each test's allocator is its own closed world.
- **The `canary` field exists to catch a specific mix-up**: passing your own
  `std.heap.DebugAllocator(.{}).init` where `testing.allocator` was expected,
  or vice versa. It's a random-looking constant baked into the type so the
  two configurations are structurally different types; passing the wrong one
  is a compile error, not a runtime surprise.

`DebugAllocator` is deliberately slow and memory-hungry (its own doc comment
says allocating a single byte costs 100+ bytes of bookkeeping) in exchange for
catching, precisely and by address, every allocation that outlives its
matching `free`. That trade only makes sense in tests and debug builds — see
[the gotcha](#the-gotcha-silently-disabled-under-releasefastreleasesmall)
below for what that means in practice.

## A real leak, caught

```zig
const std = @import("std");
const testing = std.testing;

fn buildGreeting(allocator: std.mem.Allocator, name: []const u8) ![]u8 {
    return std.fmt.allocPrint(allocator, "Hello, {s}!", .{name});
}

test "buildGreeting produces the right text" {
    const greeting = try buildGreeting(testing.allocator, "Zig");
    // BUG: caller owns `greeting` now and never frees it.
    try testing.expectEqualStrings("Hello, Zig!", greeting);
}
```

`buildGreeting` returns memory it allocated — that's the contract of
returning `![]u8` from a function that calls `allocPrint`. The test calls it,
checks the text, and never frees the result. Running it:

```text
$ zig test leak_demo.zig
1/1 leak_demo.test.buildGreeting produces the right text...OK
[DebugAllocator] (err): memory address 0x100940000 leaked: 
/opt/homebrew/Cellar/zig/0.16.0_1/lib/zig/std/fmt.zig:636:27: 0x1007e5d5f in allocPrint__anon_36286 (test)
    return aw.toOwnedSlice();
                          ^
/private/tmp/.../leak_demo.zig:5:30: 0x1007e5853 in buildGreeting (test)
    return std.fmt.allocPrint(allocator, "Hello, {s}!", .{name});
                             ^
/private/tmp/.../leak_demo.zig:9:39: 0x1007e5b2b in test.buildGreeting produces the right text (test)
    const greeting = try buildGreeting(testing.allocator, "Zig");
                                      ^
/opt/homebrew/Cellar/zig/0.16.0_1/lib/zig/compiler/test_runner.zig:291:25: 0x1007c3d1f in mainTerminal (test)
        if (test_fn.func()) |_| {
                        ^
/opt/homebrew/Cellar/zig/0.16.0_1/lib/zig/std/start.zig:699:88: 0x1007c15a3 in callMain (test)
    if (fn_info.params[0].type.? == std.process.Init.Minimal) return wrapMain(root.main(.{
                                                                                       ^
???:?:?: 0x18648dd53 in start (/usr/lib/dyld)

All 1 tests passed.
1 errors were logged.
1 tests leaked memory.
error: the following test command failed with exit code 1:
.zig-cache/o/1655a368dc703d5b58e4d83742584a8e/test --seed=0x44cd65e9
```

Exit code: **1**. This is the "killer feature" the brief for this skill is
named after: nothing about `buildGreeting` or the test itself does anything
unusual — `std.testing.allocator` is doing all the work, for free, just by
being the allocator you passed in.

## The fix

```zig
test "buildGreeting produces the right text" {
    const greeting = try buildGreeting(testing.allocator, "Zig");
    defer testing.allocator.free(greeting); // FIX: the test owns the returned slice.
    try testing.expectEqualStrings("Hello, Zig!", greeting);
}
```

```text
$ zig test leak_demo.zig
1/1 leak_demo.test.buildGreeting produces the right text...OK
All 1 tests passed.
```

Exit code **0**, no extra log lines. That's the whole workflow: run the test,
read the address and the stack trace pointing at the allocation site, add the
missing `defer` (or `errdefer` — see
`references/check-all-allocation-failures.md` for when a plain `defer` isn't
enough), rerun.

## Reading the report

A few things in that block are easy to misread on a first pass:

- **The test line still says `...OK`.** The leak is not detected while
  `buildGreeting`/the test body are running — `expectEqualStrings` passed, so
  the test function returned success. The leak is only discovered afterward,
  when the runner tears down that test's `DebugAllocator` instance and calls
  its `detectLeaks()`. Skimming for a line that says `FAIL` will make you miss
  a leaking-but-otherwise-passing test; check the summary lines
  (`N errors were logged.` / `N tests leaked memory.`) too, or better, wire
  CI to fail on any non-zero exit code rather than grepping for `FAIL`.
- **`[DebugAllocator] (err):` is a `std.log` line, not a `@panic`.** It's
  emitted by `log.err(...)` inside `DebugAllocator.detectLeaks()`, using the
  scope `.DebugAllocator` (hence the bracketed prefix — the default test
  runner's log formatter is `"[" ++ @tagName(scope) ++ "] (" ++
  @tagName(level) ++ "): " ++ format`). Colloquially people say a leaking
  test "panics" and functionally that's the right mental model — the run
  fails loudly and exits non-zero — but no Zig `@panic` is actually invoked
  on this path under the default runner. (Compare: `DebugAllocator` instances
  you own yourself are commonly torn down with
  `defer std.testing.expect(gpa.deinit() == .ok) catch @panic("leak");`,
  which **does** call `@panic` explicitly — that idiom shows up throughout
  Zig's own standard library tests.)
- **The stack trace is the allocation site, not the missing-free site.**
  `DebugAllocator` records a stack trace when memory is allocated (that's
  what `stack_trace_frames` in the config above is for), not when it should
  have been freed. Read the trace top-down to the first frame in your own
  code — here, `leak_demo.zig:5` inside `buildGreeting` — that's where the
  still-live allocation was made; from there, follow the value forward
  through the code to find where a `defer`/`errdefer` is missing.
- **One log line per leaked allocation.** A function that makes three
  allocations and frees none of them produces three separate `memory address
  0x... leaked:` blocks in one test's output, each with its own trace.

## Same leak, under `zig build test`

Going through `build.zig` (`b.addTest` + `b.addRunArtifact`, see
`references/build-zig-test-wiring.md`) uses the same `DebugAllocator`
mechanics, but the build runner aggregates and re-reports the result in its
own format — noticeably more explicit about *which* test leaked, since a real
project has many tests across several compiled test binaries:

```text
$ zig build test --summary all
test
+- run test 2 pass (2 total); 1 leaks
error: 'root.test.shout leaks because nothing frees the result' leaked 1 allocations:
       [DebugAllocator] (err): memory address 0x1024a0000 leaked: 
       /opt/homebrew/.../lib/zig/std/ascii.zig:338:39: 0x10235d86b in allocUpperString (test)
           const result = try allocator.alloc(u8, ascii_string.len);
                                             ^
       /.../src/root.zig:21:38: 0x10235d997 in shout (test)
           return std.ascii.allocUpperString(allocator, s);
                                            ^
       /.../src/root.zig:25:27: 0x10235dc6f in test.shout leaks because nothing frees the result (test)
           const loud = try shout(std.testing.allocator, "zig");
                                 ^
       ...
failed command: ./.zig-cache/o/.../test --cache-dir=./.zig-cache --seed=0x24c00967 --listen=-

Build Summary: 3/5 steps succeeded (1 failed); 4/4 tests passed
test transitive failure
+- run test 2 pass (2 total); 1 leaks
|  +- compile test Debug native success 1s MaxRSS:235M
+- run test 2 pass (2 total) 893ms MaxRSS:2M
   +- compile test Debug native success 1s MaxRSS:237M

error: the following build command failed with exit code 1:
.zig-cache/.../build ... test --summary all
```

Notice `Build Summary: ... 4/4 tests passed` right next to a failed build —
same story as above at a bigger scale: every assertion in every test passed
(`4/4`), and the build still fails, because one of those four leaked. The
`error: '<module>.test.<name>' leaked N allocations:` line names the exact
test, which is the fastest way to find it in a large suite — grep the build
log for `leaked` rather than reading every `run test ... pass` line.

## The gotcha: silently disabled under `ReleaseFast`/`ReleaseSmall`

This is the single most important operational fact in this skill, and it is
easy to never notice because the default (`zig build test` with no
`-Doptimize=`, and plain `zig test file.zig`) is the safe case.

`DebugAllocator`'s leak/double-free/size-mismatch checks are gated by its
`Config.safety` field, whose default is `std.debug.runtime_safety` — true in
`Debug` and `ReleaseSafe`, **false in `ReleaseFast` and `ReleaseSmall`**.
`testing.allocator`'s config (shown above) does not override `safety`, so it
inherits whatever build mode the test binary was compiled with. Empirically,
compiling the *exact same leaking test* from
[above](#a-real-leak-caught) under all four modes:

```text
$ zig test -O Debug        leak_demo.zig   # (the default)
...OK
[DebugAllocator] (err): memory address ... leaked: ...
1 tests leaked memory.                      # exit 1 — caught

$ zig test -O ReleaseSafe   leak_demo.zig
...OK
[DebugAllocator] (err): memory address ... leaked: ...
1 tests leaked memory.                      # exit 1 — caught (shorter trace: more inlining)

$ zig test -O ReleaseFast   leak_demo.zig
...OK
All 1 tests passed.                         # exit 0 — leak is INVISIBLE

$ zig test -O ReleaseSmall  leak_demo.zig
...OK
All 1 tests passed.                         # exit 0 — leak is INVISIBLE
```

Same buggy code, same test, same assertions — two of the four build modes
report success. The `ReleaseSafe` trace is also visibly shorter than the
`Debug` one (`buildGreeting`'s own frame gets inlined away), a reminder that
even when leak detection *is* active under an optimized build, the trace you
get may skip frames a `Debug` build would show.

**Practical rule**: never run the leak-detecting test suite under
`-O ReleaseFast`/`-O ReleaseSmall` (or `-Doptimize=ReleaseFast`/`ReleaseSmall`
through `zig build test`) and trust a clean result. `zig build`'s
`standardOptimizeOption()` defaults to `Debug` when nobody passes
`-Doptimize=`, which is exactly right for a test step — leave it that way.
If your project's CI ever runs tests under a non-default optimize mode (for
example, to catch optimization-dependent bugs), run the *leak-detection* pass
separately, under `Debug` or `ReleaseSafe`, and treat that as the pass that
gates merges.

## What else `DebugAllocator` catches

Leaks are this skill's focus, but the same instance also catches, whenever
`safety` is on:

- **Double frees** — freeing the same pointer twice logs `Double free
  detected. Allocation: ... First free: ... Second free: ...` with all three
  stack traces (the original allocation, the first free, the second free).
- **Size/alignment mismatches on free** — calling `allocator.free(slice)`
  with a `len`/alignment that doesn't match what was actually allocated
  (a classic sign of slicing a pointer wrong before freeing it) is rejected
  with its own diagnostic rather than silently corrupting the heap.
- **Address reuse is deliberately avoided**, specifically so a
  use-after-free that writes through a dangling pointer is more likely to
  crash immediately (touching now-unmapped memory) than to silently corrupt
  someone else's live allocation that happened to get the same address back.

These aren't testing-specific — they're general properties of
`DebugAllocator` wherever it's used (including outside tests, e.g. as a
`main()`-level allocator during development). For the full allocator model —
`ArenaAllocator`, `FixedBufferAllocator`, `page_allocator`, choosing an
allocator strategy, writing your own — see the companion
`memory-safety-allocators-zig-lang` skill; this skill only covers the slice
of that picture you hit *through the test runner*.

## Common real-world leak sources

Two shapes account for most leaks a real test suite finds:

**1. A function returns owned memory and the caller forgets it.** This is
exactly the `buildGreeting` example above — any function returning `![]T`,
`!*T`, or a struct containing owned slices/pointers hands ownership to its
caller. If that caller is a test, the test must free it (directly, or via a
`defer`d cleanup method on a returned struct).

**2. A struct partially constructs itself, then fails.** A struct with two
or more owned fields, built by allocating them one at a time, leaks whichever
fields were already allocated if a later field's allocation fails and there's
no `errdefer` undoing the earlier ones. This shape usually passes a
happy-path test just fine (nothing fails, so nothing leaks) and only shows up
under simulated allocation failure — see
`references/check-all-allocation-failures.md`, which builds exactly this
example (a `Config` with two `[]u8` fields) end to end.

**3. A collection type's `.deinit()` never gets called.** `std.ArrayList`,
`std.ArrayHashMap`, `std.HashMap`, and friends in 0.16.0 are all
"unmanaged" — they don't store their own allocator, so freeing them is
always an explicit call:

```zig
test "collect and dedupe" {
    const gpa = std.testing.allocator;
    var list: std.ArrayList(i32) = .empty;
    defer list.deinit(gpa); // <-- easy to forget; nothing else frees this
    try list.append(gpa, 42);
    try std.testing.expectEqual(@as(i32, 42), list.pop());
}
```

Because these types take the allocator as a parameter to `.append`/`.deinit`
rather than storing it, there's no destructor to fall back on — the `defer`
really is the only thing that runs it. (This exact snippet, `defer
list.deinit(gpa);` and all, is what `zig init`'s generated `src/main.zig`
ships as its own test — with a comment daring you to comment out the
`defer` and watch `zig build test` catch it.)

## Workflow: from log line to fix

1. Run the suite (`zig build test` or `zig test <file>`). Don't stop at the
   first `FAIL` — leaking tests print `OK` and only fail at the summary.
2. For each `memory address 0x... leaked:` block, read the stack trace
   top-down until you hit a frame in *your* source (skip frames inside
   `std/`). That line is the allocation.
3. Trace forward from that allocation through the code that follows it: does
   every path out of the enclosing function — including early `return`s on
   error — free or hand off that allocation?
4. If exactly one path (the happy path) frees it: add a `defer` right after
   the allocation succeeds.
5. If the happy path frees it but an error path doesn't: that's an
   `errdefer`, not a `defer` — see the companion
   `error-handling-defer-zig-lang` skill for the full `defer`/`errdefer`
   semantics, and `references/check-all-allocation-failures.md` in this
   skill for how to make a test that would have caught it automatically.
6. Rerun. A clean run prints no `[DebugAllocator]` lines and exits 0 — the
   *absence* of leak output is the pass signal, not a specific "no leaks"
   message.
