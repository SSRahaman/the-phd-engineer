# Use-after-free and double-free: the reality, not the theory

Verified against Zig 0.16.0 source (`lib/std/heap/debug_allocator.zig`, `lib/std/mem/Allocator.zig`, `lib/std/start.zig`) **and empirically, by compiling and running real repros against the actual `zig` 0.16.0 compiler** — every panic message, log line, and exit behavior below is copy-pasted from a real terminal, not inferred from reading source alone. Where the source and the observed runtime behavior have a subtlety that only shows up by actually running the code, that subtlety is called out explicitly, because it's exactly the kind of gap between "what the code looks like it does" and "what it actually does" that a memory-safety skill has to get right.

## Table of contents

- [What "no temporal safety" actually means](#what-no-temporal-safety-actually-means)
- [What the compiler *does* catch — and its precise limit](#what-the-compiler-does-catch--and-its-precise-limit)
- [`DebugAllocator`'s real double-free behavior, verified by running it](#debugallocators-real-double-free-behavior-verified-by-running-it)
- [Leak detection, verified by running it](#leak-detection-verified-by-running-it)
- [The 0xAA undefined-memory poison pattern](#the-0xaa-undefined-memory-poison-pattern)
- [Which allocator — and which checks — you get by build mode](#which-allocator--and-which-checks--you-get-by-build-mode)
- [What none of this catches](#what-none-of-this-catches)
- [Practical mitigations](#practical-mitigations)

## What "no temporal safety" actually means

Zig's type system tracks **what** a pointer points to (`*T` vs `*U`) and
**whether it might be absent** (`?*T`), but nothing about **how long** the
thing it points to stays valid. There is no borrow checker computing
lifetimes, no garbage collector deferring reclamation until nothing
references a value, and no reference counting inserted for you. A pointer
that outlives the memory it points to compiles exactly as cleanly as one that
doesn't — the type `*T` looks identical either way. This is a deliberate
design choice (control and predictability over compile-time lifetime
proofs), not an oversight, and the rest of this reference is about exactly
where Zig compensates for that choice at runtime, and where it doesn't
compensate at all.

## What the compiler *does* catch — and its precise limit

Zig has exactly one compile-time defense against dangling pointers, and it
is narrow. Tested directly against `zig build-exe` 0.16.0:

```zig
fn danglingLocal() *i32 {
    var x: i32 = 42;
    return &x;
}
```

```
error: returning address of expired local variable 'x'
    return &x;
            ^
note: declared runtime-known here
    var x: i32 = 42;
        ^
```

That check is real, and it's useful for the mistake it catches. But it is a
**shallow, syntactic** check, not escape analysis — it only fires when the
address of a local is returned *directly*. The moment the same dangling
pointer is laundered through one extra hop, the identical bug compiles with
**zero errors or warnings**. All three of these were compiled clean (exit
code 0) against the real 0.16.0 compiler:

```zig
// Hop through an intermediate variable — compiles fine, still dangling:
fn danglingIndirect() *i32 {
    var x: i32 = 42;
    const p = &x;
    return p;
}

// Hop through a struct field — compiles fine, still dangling:
const Holder = struct { p: *i32 };
fn makeHolder() Holder {
    var x: i32 = 42;
    return .{ .p = &x };
}

// Hop through a second function — compiles fine, still dangling:
fn identity(p: *i32) *i32 {
    return p;
}
fn danglingViaHelper() *i32 {
    var x: i32 = 42;
    return identity(&x);
}
```

All three return a pointer to a stack frame that no longer exists by the
time the caller dereferences it. What happens at runtime is, by definition,
undefined behavior — in practice this often "appears to work" (the stack
memory usually isn't overwritten *immediately*), which is worse than a
crash: the bug ships, works in testing, and corrupts data or crashes under
different call patterns in production. **Nothing in Zig's type system stops
this once it's one hop removed from the literal `return &local;` pattern** —
treat "does this pointer's target outlive the pointer" as a question you
answer by code review and convention, never by assuming the compiler checked
it for you.

## `DebugAllocator`'s real double-free behavior, verified by running it

`lib/std/heap/debug_allocator.zig` contains real double-free detection
code — a `reportDoubleFree` function that logs three stack traces (original
allocation, first free, second free) via `std.log`. Reading only that source
would suggest every double-free produces a clean diagnostic. **Running it
shows a more complicated — and important — picture**, because of a detail
one layer up, in the generic `Allocator.free()` convenience wrapper that
every allocator shares (`lib/std/mem/Allocator.zig:443-450`):

```zig
pub fn free(self: Allocator, memory: anytype) void {
    const slice_info = @typeInfo(@TypeOf(memory)).pointer;
    comptime assert(slice_info.size == .slice);
    const bytes: []u8 = @ptrCast(@constCast(mem.absorbSentinel(memory)));
    if (bytes.len == 0) return;
    @memset(bytes, undefined);   // <-- poisons the memory FIRST, always,
                                  //     regardless of which allocator backs it
    self.rawFree(bytes, .fromByteUnits(slice_info.alignment orelse @alignOf(slice_info.child)), @returnAddress());
}
```

Every call to `allocator.free(x)` — for *any* allocator — poisons the bytes
with `undefined` before dispatching to that allocator's actual free logic.
On a **second** `free()` of the same slice, this line runs *again*, writing
into memory the first `free()` may have already handed back to the OS.
`DebugAllocator`'s own doc comment states the design intent plainly: *"When a
page of memory is no longer needed, give it back to resident memory as soon
as possible, so that it causes page faults when used."* Combined with the
convenience wrapper's poison-before-free-logic ordering, the practical
result — verified by actually compiling and running both a small and a large
double-free — is a **segmentation fault in the poisoning `@memset` itself**,
before `DebugAllocator`'s own double-free bookkeeping ever runs:

```zig
var gpa: std.heap.DebugAllocator(.{}) = .init;
defer _ = gpa.deinit();
const allocator = gpa.allocator();

const buf = try allocator.alloc(u8, 8);
allocator.free(buf);
allocator.free(buf); // double free
```

```
Segmentation fault at address 0x100bc0000
.../compiler_rt.zig:684:14: 0x100a922f4 in memset (compiler_rt)
            d[0] = c;
             ^
.../lib/std/mem/Allocator.zig:448:5: 0x100a82d0f in free__anon_27100 (double_free)
    @memset(bytes, undefined);
    ^
double_free.zig:9:19: 0x100a81a2f in main (double_free)
    allocator.free(buf); // double free
                  ^
```

This is not size-dependent — the identical segfault-in-`@memset` outcome was
observed on a 200,000-byte ("large object") double-free too, because
`DebugAllocator` forwards large-object frees straight to `page_allocator`,
which really `munmap`s the region on the first free. The friendly
`reportDoubleFree` diagnostic — *"Double free detected. Allocation: ... First
free: ... Second free: ..."* — is real and does fire, but only when the
poisoning write in the *second* call doesn't itself fault first. That
happens when the backing page is still mapped for another reason (e.g.
another live allocation sharing the same bucket) — verified by calling the
low-level `allocator.rawFree(...)` twice directly (bypassing the poisoning
wrapper) while keeping a sibling allocation alive in the same size class:

```
error(DebugAllocator): Double free detected. Allocation:
    const buf = try allocator.alloc(u8, 8);
                                   ^
 First free:
 ...
 Second free:
 ...
```

**The takeaway for how you reason about this in practice**: don't picture
`DebugAllocator` as "every double-free gets a clean diagnostic." Picture it
as "a double-free through the normal `allocator.free()` API is very likely
to hard-crash with a segfault pointing at the *second* `free()` call site" —
which, in fairness, is still enormously more useful for debugging than
silent heap corruption (you get an exact call site and a crash right at the
bug, in Debug/ReleaseSafe builds only — see the build-mode table below), but
it is a crash, not a caught-and-reported error you can log and continue
past. Either way — clean diagnostic or segfault — you get a hard, loud
failure with a pointer to the exact double-freeing call site, which is the
actual goal: **surfacing the bug immediately and attributably, instead of
silent corruption three function calls later.**

`DebugAllocator` also panics with `@panic("Invalid free")` (when
`config.safety` is true — the default outside ReleaseFast/ReleaseSmall) if
you free a pointer it never allocated, or a pointer into the middle of one of
its allocations — a distinct, deliberate check from double-free detection,
guarding against a different mistake (freeing through the wrong allocator,
or a corrupted/miscalculated pointer).

## Leak detection, verified by running it

This one matches its documentation cleanly. `std.testing.allocator` is a
`DebugAllocator` wired into the test runner; a test that allocates and never
frees fails the overall test run even though the test's own assertions all
pass:

```zig
test "leaks on purpose" {
    const gpa = std.testing.allocator;
    const buf = try gpa.alloc(u8, 8);
    _ = buf; // never freed
}
```

```
1/1 leak.test.leaks on purpose...OK
[DebugAllocator] (err): memory address 0x102f60000 leaked:
leak.zig:4:30: 0x102e21843 in test.leaks on purpose (test)
    const buf = try gpa.alloc(u8, 8);
                             ^
...
All 1 tests passed.
1 errors were logged.
1 tests leaked memory.
error: the following test command failed with exit code 1:
```

Notice: the individual test line says `...OK` (its own `try`/`expect`
assertions all held), but the **process still exits non-zero** because leak
detection is a separate gate layered on top, with a stack trace pointing at
the exact allocation site that was never freed. Treat any leak report from
`std.testing.allocator` as a real, blocking bug — never as flaky test
infrastructure noise. For the full testing-specific surface — wiring
`b.addTest` in `build.zig`, `expectEqual`/`expectError`/`expectEqualSlices`,
and `checkAllAllocationFailures`/`FailingAllocator` for deliberately
re-running a function under every possible allocation-failure point to catch
a missing `errdefer` on an error path — see the sibling skill
`testing-leak-detection-zig-lang`.

## The 0xAA undefined-memory poison pattern

In Debug and ReleaseSafe builds, memory explicitly assigned the `undefined`
value is filled with the byte `0xAA` (so a dangling `*i32` reads back as
something like `0xAAAAAAAA`) instead of being left as whatever bit pattern
happened to be there. This is a general compiler-level behavior for any
`undefined` assignment (`var x: T = undefined;`, and — as shown above — the
generic `Allocator.free()` wrapper's `@memset(bytes, undefined)` on every
free), not something specific to one allocator. Its value: a use-after-free
read that doesn't immediately segfault is far more likely to produce an
obviously-wrong, recognizable value (`0xAAAA...`) than to silently look like
plausible data — turning a subtle corruption bug into a debugger-visible
"this pointer was never/no-longer initialized" signal. **ReleaseFast and
ReleaseSmall skip this entirely** — `undefined` in those modes lowers to
whatever's already in memory (typically zeroed BSS for statics, unpredictable
for stack/heap), with no poisoning, no bounds checks, and no allocator-level
double-free detection layered on top either. This is the same
`std.debug.runtime_safety` switch that governs bounds/null checks (see
`references/spatial-safety-and-optionals.md`) — for the full mode-by-mode
breakdown of what safety-off strips and how to wire `-O`/`-Doptimize` in
`build.zig`, see the sibling skill `build-modes-zig-lang`.

## Which allocator — and which checks — you get by build mode

`std.process.Init`'s `init.gpa` selection logic (`lib/std/start.zig`, also
covered in `references/allocator-zoo-production-guide.md`) is the sharpest
statement of how build mode governs your safety net, because it's the
literal dispatch code the Zig runtime uses:

```zig
const use_debug_allocator = switch (builtin.mode) {
    .Debug => true,
    .ReleaseSafe => !builtin.link_libc,
    .ReleaseFast, .ReleaseSmall => !builtin.link_libc and builtin.single_threaded,
};
```

| Build mode | Bounds/null checks | `init.gpa` (no libc, multithreaded) | Double-free / leak detection |
|---|---|---|---|
| Debug | On | `DebugAllocator` | Yes |
| ReleaseSafe | On | `DebugAllocator` (unless linking libc) | Yes (unless linking libc, then `c_allocator` — none built in) |
| ReleaseFast | Off | `smp_allocator` | No |
| ReleaseSmall | Off | `smp_allocator` | No |

The practical consequence: **a use-after-free or double-free that
`DebugAllocator` would catch (via crash-with-attribution or a logged
diagnostic) becomes silent, unchecked undefined behavior the moment the same
code ships in ReleaseFast/ReleaseSmall** — not a worse version of the same
error, a *categorically different* one, because ReleaseFast's allocators do
zero bookkeeping for either problem and the compiler has removed the bounds/
null checks that would catch adjacent spatial bugs too. This is why "test in
ReleaseFast" is not a substitute for "test in Debug/ReleaseSafe" — the
former is measuring performance of code whose correctness needs to have
already been established under the mode that actually checks it.

## What none of this catches

Be precise about the boundary, because overclaiming Zig's safety net here is
as dangerous as not knowing it exists:

- **Stack-use-after-scope** (the laundered-local-pointer patterns above) —
  no compile-time or runtime check at all, in any build mode. This is a
  pure code-review/convention problem in Zig.
- **Use-after-free through an `ArenaAllocator` after `reset()`/`deinit()`** —
  the arena doesn't track individual outstanding pointers, so nothing stops
  code elsewhere from holding and dereferencing a pointer into memory the
  arena already reclaimed. The arena's speed comes precisely from *not*
  doing this bookkeeping.
- **Use-after-free through `FixedBufferAllocator`, `page_allocator`,
  `c_allocator`, `smp_allocator`, or `BrkAllocator` directly** — none of
  these do the retained-metadata double-free/invalid-free checks
  `DebugAllocator` does; they trust the caller.
- **Any allocator's checks, once you're in ReleaseFast/ReleaseSmall** — see
  the table above.
- **Data races on shared mutable memory** — a separate hazard from temporal
  safety around allocation lifetime; not covered by anything in this
  reference.

## Practical mitigations

- **Structure lifetimes so there's nothing to get wrong.** An
  `ArenaAllocator` per request/frame/pass, freed in bulk when that unit of
  work ends, eliminates the "who frees this and when" question for
  everything allocated inside it — see
  `references/allocator-zoo-production-guide.md`.
- **Pair every acquire with `defer`/`errdefer` immediately**, not in a
  separate cleanup block — see
  `references/defer-errdefer-cleanup-patterns.md`. The single most common
  route to a use-after-free in real Zig code is a function that returns
  memory it also `defer`-frees (should be `errdefer`) — a mistake that
  compiles cleanly and only shows up when the caller touches the "returned"
  memory.
- **Document and enforce ownership by convention.** Zig gives you no
  compiler help here, so the comment/naming convention matters: does this
  function take ownership of the slice you pass it, or only borrow it for
  the duration of the call? The standard library's own convention —
  `dupe()` when you need an owned copy, plain slice parameters when you
  don't — is worth copying into your own APIs.
- **Run the full test suite in Debug (or at minimum ReleaseSafe), always**,
  even if the shipped artifact is ReleaseFast — this is the only build mode
  where `DebugAllocator`'s double-free/invalid-free/leak checks and the
  language's bounds/null checks are both active together.
- **Use `DebugAllocator`'s forensic config knobs when chasing a specific
  bug**: `.never_unmap = true` (stop giving pages back, trading leaks for
  fewer segfaults-instead-of-diagnostics) plus `.retain_metadata = true`
  (keep bookkeeping after free indefinitely) widens double-free/invalid-free
  detection coverage at the cost of deliberately leaking everything — a
  debugging session setting, not a production one.
  → `references/allocator-zoo-production-guide.md`
- **For an extra layer beyond `DebugAllocator`**, link libc and use
  `c_allocator`, then run under Valgrind or an ASan-instrumented libc on
  Linux — tools built around `malloc`/`free` get real use, since
  `c_allocator` is a thin wrapper over exactly those calls.
- **Fuzz allocation-failure paths, not just the happy path.** `Allocator`
  only ever fails with `error.OutOfMemory` (see
  `references/allocator-interface-and-philosophy.md`), which makes it
  straightforward to wrap an allocator that deterministically injects
  failures at chosen call counts and confirm your `errdefer` chains actually
  unwind correctly — the standard library's own `ArenaAllocator` tests do
  exactly this via `std.testing.fuzz` against alloc/resize/remap/free
  sequences.
