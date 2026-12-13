# `std.testing.checkAllAllocationFailures` — fuzzing your own error paths

Contents: [What it's for](#what-its-for) · [Signature](#signature) ·
[How it works](#how-it-works-the-algorithm) · [A real errdefer-missing bug](#a-real-errdefer-missing-bug) ·
[The fix](#the-fix) · [Reading the report](#reading-the-report) ·
[The two special errors](#the-two-special-errors) ·
[Requirements on `test_fn`](#requirements-on-test_fn) · [Cost and when to reach for it](#cost-and-when-to-reach-for-it)

## What it's for

`std.testing.allocator`'s leak detection (see
`references/testing-allocator-leak-detection.md`) only ever exercises the
allocation pattern your test actually triggers. A happy-path test that never
runs out of memory never runs the cleanup code on the *out-of-memory* path —
so a missing `errdefer` on an early `OutOfMemory` return can sit in a
codebase indefinitely, covered by tests, and still leak the moment a real
allocation genuinely fails in production.

`checkAllAllocationFailures` closes that gap mechanically: it reruns your
function once per allocation it makes, forcing exactly one allocation to fail
each time, and checks that *every one* of those runs is leak-free. It is the
Zig-native answer to "did I remember `errdefer` on every partial-construction
error path," without you having to write a separate test per allocation site
by hand.

## Signature

Verified from `lib/std/testing.zig` (0.16.0):

```zig
pub fn checkAllAllocationFailures(
    backing_allocator: std.mem.Allocator,
    comptime test_fn: anytype,
    extra_args: CheckAllAllocationFailuresExtraArgs(@TypeOf(test_fn)),
) !void
```

- **`backing_allocator`** — normally `std.testing.allocator`, so that on top
  of the failure-injection bookkeeping described below, any leak that
  survives all the way to the real allocator is *also* caught by the usual
  end-of-test `DebugAllocator` teardown (see
  [Reading the report](#reading-the-report) for what that looks like in
  practice — the same bug shows up twice, from two different mechanisms).
- **`test_fn`** — a `comptime`-known function whose **first parameter must be
  `std.mem.Allocator`** and whose return type must be exactly `!void`. This
  is enforced at compile time (see
  [Requirements on `test_fn`](#requirements-on-test_fn)).
- **`extra_args`** — a tuple of any parameters `test_fn` takes *after* the
  allocator. Pass `.{}` if there are none.

## How it works: the algorithm

Straight from the (very precise) doc comment on the function itself:

1. Run `test_fn` once against a `FailingAllocator` configured to never fail,
   purely to count how many allocations a full successful run makes —
   call it `N`.
2. For `fail_index` in `0..N`: run `test_fn` again against a fresh
   `FailingAllocator` configured so that the allocation at that index (and
   only that one) fails. `test_fn` must handle it — i.e. propagate
   `error.OutOfMemory` — and, critically, must **not leak** whatever it
   allocated before the induced failure.

Each of the `N` reruns exercises a different "what if this specific
allocation, in this specific call graph, were the one that failed" scenario
— exactly the scenarios a hand-written happy-path test structurally cannot
reach.

This relies on `std.testing.FailingAllocator`
(`lib/std/testing/FailingAllocator.zig`), a thin wrapper allocator with two
knobs:

```zig
pub const Config = struct {
    /// The number of successful allocations you can expect from this allocator.
    /// The next allocation will fail.
    fail_index: usize = std.math.maxInt(usize),
    /// Number of successful resizes to expect from this allocator. The next resize will fail.
    resize_fail_index: usize = std.math.maxInt(usize),
};
```

`checkAllAllocationFailures` drives `fail_index` itself; you generally don't
construct a `FailingAllocator` by hand unless you're testing something more
specific than "every allocation failure" (its own doc-example does exactly
that — failing the *third* allocation on purpose to assert
`error.OutOfMemory` propagates, and separately failing a `remap`/`resize` to
assert the fallback-to-realloc path behaves).

## A real errdefer-missing bug

```zig
const std = @import("std");
const testing = std.testing;

const Config = struct {
    name: []u8,
    tags: []u8,

    fn deinit(self: Config, allocator: std.mem.Allocator) void {
        allocator.free(self.name);
        allocator.free(self.tags);
    }
};

// BUG: if the second `dupe` fails, `name_copy` from the first `dupe` is never freed.
fn loadConfig(allocator: std.mem.Allocator, name: []const u8, tags: []const u8) !Config {
    const name_copy = try allocator.dupe(u8, name);
    const tags_copy = try allocator.dupe(u8, tags);
    return Config{ .name = name_copy, .tags = tags_copy };
}

fn loadConfigTestable(allocator: std.mem.Allocator) !void {
    const cfg = try loadConfig(allocator, "prod", "web,api");
    defer cfg.deinit(allocator);
}

test "loadConfig happy path has no leaks" {
    try loadConfigTestable(testing.allocator);
}

test "loadConfig has no leaks on any allocation-failure path" {
    try testing.checkAllAllocationFailures(testing.allocator, loadConfigTestable, .{});
}
```

`loadConfigTestable` exists because `checkAllAllocationFailures` needs a
function shaped `fn(Allocator) !void` — it's a thin adapter around the real
`loadConfig` API, `defer`-cleaning up the success case the same way real
calling code would.

The first test (plain happy path) **passes cleanly** — nothing ever fails to
allocate, so the missing `errdefer` never matters. The second test is where
the bug surfaces:

```text
$ zig test config_demo.zig
1/2 config_demo.test.loadConfig happy path has no leaks...OK
2/2 config_demo.test.loadConfig has no leaks on any allocation-failure path...
fail_index: 1/2
allocated bytes: 4
freed bytes: 0
allocations: 1
deallocations: 0
allocation that was made to fail: 
/opt/homebrew/.../std/mem/Allocator.zig:454:40: 0x10208b88b in dupe__anon_8215 (test)
    const new_buf = try allocator.alloc(T, m.len);
                                       ^
/.../config_demo.zig:17:41: 0x1021918c3 in loadConfig (test)
    const tags_copy = try allocator.dupe(u8, tags);
                                        ^
/.../config_demo.zig:22:31: 0x102191a6b in loadConfigTestable (test)
    const cfg = try loadConfig(allocator, "prod", "web,api");
                              ^
...
FAIL (MemoryLeakDetected)
/.../std/testing.zig:1156:21: 0x102191e9f in checkAllAllocationFailures__anon_36332 (test)
                    return error.MemoryLeakDetected;
                    ^
...
[DebugAllocator] (err): memory address 0x102300000 leaked: 
/opt/homebrew/.../std/mem/Allocator.zig:454:40: 0x10208b88b in dupe__anon_8215 (test)
    const new_buf = try allocator.alloc(T, m.len);
                                       ^
/.../config_demo.zig:16:41: 0x10219186b in loadConfig (test)
    const name_copy = try allocator.dupe(u8, name);
                                        ^
...

1 passed; 0 skipped; 1 failed.
1 errors were logged.
1 tests leaked memory.
error: the following test command failed with exit code 1:
.zig-cache/o/628f69bf3a8c451960dae5f4b9ff7304/test --seed=0x742e7859
```

Two different mechanisms flagged the same bug, and it's worth understanding
why both fired:

1. **`checkAllAllocationFailures` itself** printed `fail_index: 1/2 ...
   allocation that was made to fail: ...` and returned
   `error.MemoryLeakDetected` — its own internal bookkeeping
   (`allocated_bytes != freed_bytes` after the induced-failure run) caught
   the leak of `name_copy` directly, and points at the *second* `dupe` call
   (the one that was made to fail — `config_demo.zig:17`), because that's
   the call whose failure triggered the leak.
2. **The backing `DebugAllocator`** (`std.testing.allocator`, passed as
   `backing_allocator`) independently noticed, at the outer test's teardown,
   that `name_copy`'s bytes were never freed — and reports it the normal way,
   pointing at the *first* `dupe` call (`config_demo.zig:16`), because
   that's where the still-live allocation actually happened.

Both reports are correct; they're just answering slightly different
questions ("which induced failure exposed a leak" vs. "which allocation is
still live"). In a real failure, expect to see both blocks and use whichever
one you find easier to read — they always agree on the underlying bug.

## The fix

```zig
// FIX: errdefer only runs if the function returns an error, so it undoes
// exactly the partial work that needs undoing and nothing more.
fn loadConfig(allocator: std.mem.Allocator, name: []const u8, tags: []const u8) !Config {
    const name_copy = try allocator.dupe(u8, name);
    errdefer allocator.free(name_copy);
    const tags_copy = try allocator.dupe(u8, tags);
    return Config{ .name = name_copy, .tags = tags_copy };
}
```

```text
$ zig test config_demo.zig
1/2 config_demo.test.loadConfig happy path has no leaks...OK
2/2 config_demo.test.loadConfig has no leaks on any allocation-failure path...OK
All 2 tests passed.
```

One line added (`errdefer allocator.free(name_copy);`), and the test that
the happy-path test could never have written catches it, then confirms the
fix.

## Reading the report

The failure block's fields, all sourced straight from
`FailingAllocator`'s counters at the moment the leak was detected:

| Field | Meaning |
|---|---|
| `fail_index: F/N` | This run forced the allocation at index `F` (0-based) to fail, out of `N` total allocations the clean run made. |
| `allocated bytes` / `freed bytes` | Byte totals tracked by the `FailingAllocator` wrapper for *this run only*. If they don't match when `test_fn` returned `error.OutOfMemory`, something allocated before the induced failure was never freed. |
| `allocations` / `deallocations` | Call counts behind the byte totals above — useful when sizes alone don't make the mismatch obvious (e.g. one leaked 0-byte allocation). |
| `allocation that was made to fail` | The stack trace of the call site whose `alloc`/`resize` call was forced to return failure — i.e., which line triggered this particular scenario, not which line leaked. |

## The two special errors

Beyond `error.MemoryLeakDetected` (shown above), the function can surface two
error conditions that mean your test's assumptions don't hold, not that you
found a bug:

- **`error.SwallowedOutOfMemoryError`** — an allocation was made to fail, but
  `test_fn` returned success anyway instead of propagating
  `error.OutOfMemory`. This usually means the code under test has its own
  fallback/retry logic for allocation failure (e.g. it falls back to a
  smaller buffer, or silently drops optional work). Whether that's a real
  problem depends on your code's contract — if `test_fn` is *supposed* to
  swallow `OutOfMemory` in some paths, you may need to test that logic
  separately rather than feeding it straight through
  `checkAllAllocationFailures`.
- **`error.NondeterministicMemoryUsage`** — a run with an induced failure at
  index `F` completed *without* the injected allocator ever actually being
  asked to make its `F`-th allocation. This means `test_fn`'s allocation
  pattern isn't stable between runs — commonly because it depends on
  uninitialized/random state, a `HashMap`'s iteration order, or shared global
  state that a previous call to `test_fn` mutated. The doc comment is
  explicit about this precondition: *"Any relevant state shared between runs
  of `test_fn` must be reset within `test_fn`."* Make sure `test_fn`
  allocates fresh state every call rather than accumulating it.

## Requirements on `test_fn`

Enforced at compile time by `CheckAllAllocationFailuresExtraArgs`, so
violations are compile errors, not runtime surprises:

- The function's return type must be exactly `!void` (an inferred or
  explicit error union over `void` — not `!SomeStruct`, not plain `void`).
  If you need to assert something about a successful result, do it inside
  `test_fn` with your own `try testing.expect(...)` calls before returning.
- The **first parameter must be `std.mem.Allocator`**. Every subsequent
  parameter's type is read off the function signature and becomes the shape
  `extra_args` must match — pass extra fixture data through `extra_args`
  rather than closing over it, so the same fixture gets used deterministically
  on every rerun.

## Cost and when to reach for it

`checkAllAllocationFailures` runs `test_fn` `N + 1` times, where `N` is its
total allocation count — once clean, then once per allocation. For a function
with a handful of allocations this is instant; for something that allocates
in a loop over a large input, `N` (and therefore the wall-clock cost) grows
with it. In practice:

- Point it at **small, focused constructor/parse/load functions** —
  exactly the shape of `loadConfig` above — where the whole point is "does
  every partially-constructed value get cleaned up on every error exit."
- Don't point it at a full integration flow (e.g. "handle one HTTP request
  end to end") if that flow makes hundreds of allocations; extract the
  allocation-heavy piece you actually care about into its own
  `fn(Allocator, ...) !void` and test that in isolation instead.
- It complements, rather than replaces, ordinary leak detection via
  `testing.allocator`. Keep both: a normal happy-path test catches "this
  leaks even when nothing fails," and a `checkAllAllocationFailures` test
  catches "this leaks specifically when something fails partway through."
