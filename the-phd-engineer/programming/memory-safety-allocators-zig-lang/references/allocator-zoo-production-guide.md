# The allocator zoo, production-rated

Verified against Zig 0.16.0 source: `lib/std/heap.zig`, `lib/std/heap/{debug_allocator,ArenaAllocator,FixedBufferAllocator,PageAllocator,SmpAllocator,BrkAllocator,memory_pool}.zig`, `lib/std/start.zig`.

Zig ships no single "the" allocator. It ships primitives, and picking the
right one for each part of a program is a normal, expected design decision —
not a fallback for when the default disappoints you. This reference is the
decision table plus the details behind each row.

## Table of contents

- [Decision table](#decision-table)
- [`DebugAllocator`](#debugallocator)
- [`ArenaAllocator`](#arenaallocator)
- [`FixedBufferAllocator`](#fixedbufferallocator)
- [`page_allocator`](#page_allocator)
- [`c_allocator`](#c_allocator)
- [`smp_allocator`](#smp_allocator)
- [`BrkAllocator` / `wasm_allocator`](#brkallocator--wasm_allocator)
- [`MemoryPool` and `StackFallbackAllocator`](#memorypool-and-stackfallbackallocator)
- [`std.testing.allocator`](#stdtestingallocator)
- [How `std.process.Init` actually picks your default allocator](#how-stdprocessinit-actually-picks-your-default-allocator)

## Decision table

| Allocator | Speed | Safety net | Threadsafe | Use for |
|---|---|---|---|---|
| `DebugAllocator` | Slow, wasteful (< 1% efficiency on tiny allocs) | Leak/double-free/invalid-free detection with stack traces | Yes (configurable) | Debug/ReleaseSafe builds, all development and CI testing |
| `ArenaAllocator` | Very fast alloc; free is (mostly) a no-op | None of its own — inherits nothing extra, relies on bulk `reset`/`deinit` | Yes, as of 0.16.0, if `child_allocator` is | Request-scoped / frame-scoped / phase-scoped memory: parse-then-discard, one HTTP request, one game frame, one compiler pass |
| `FixedBufferAllocator` | Fastest (bump pointer, no syscalls) | None | No by default; `.threadSafeAllocator()` opts in | Stack-allocated scratch space, embedded/no-heap targets, hot loops that must not touch the OS allocator |
| `page_allocator` | One syscall per alloc/free | None | Yes | Large, infrequent allocations; backing allocator for arenas and `DebugAllocator` |
| `c_allocator` | Fast (libc `malloc`) | Whatever your libc gives you (often none in release libc builds) | Yes | Linking against C libraries that expect to free what you allocated (or vice versa); interop with Valgrind/ASan tooling built around `malloc` |
| `smp_allocator` | Fast, scales with cores | None | Yes (lock-free sharded) | Multithreaded `ReleaseFast` production builds with no libc |
| `BrkAllocator` / `wasm_allocator` | Fast, minimal | None | **No — single-threaded only** | Freestanding/WASI/single-threaded WebAssembly, no-mmap targets |
| `MemoryPool(T)` | Fastest for one fixed type | None | No | Allocating/freeing many objects of exactly one type, in a hot path |
| `std.testing.allocator` | Slow (it's a `DebugAllocator`) | Full leak/double-free/invalid-free detection, fails the test on any violation | Yes | Every unit test that touches memory |

## `DebugAllocator`

**Renamed from `GeneralPurposeAllocator` in 0.14.0** — if you see the old
name anywhere, it's describing pre-2025 Zig and will not compile against
0.16.0. Current idiom, taken directly from `lib/std/start.zig`:

```zig
var gpa: std.heap.DebugAllocator(.{}) = .init; // NOT `DebugAllocator(.{}){}`
// (that still compiles — all fields have defaults — but the type's own doc
// comment says "Default initialization of this struct is deprecated; use
// `.init` instead.")
defer {
    const check = gpa.deinit(); // returns std.heap.Check: .ok or .leak
    if (check == .leak) @panic("memory leak detected");
}
const allocator = gpa.allocator();
```

What it actually does, verified from `lib/std/heap/debug_allocator.zig`:

- **Double-free detection**: keeps per-allocation metadata (with captured
  stack traces) even after free, and has real code (`reportDoubleFree`) that
  logs *three* stack traces — original allocation, first free, second free —
  via `log.err("Double free detected. Allocation: {f} First free: {f}
  Second free: {f}", ...)`. In practice, verified by actually running it,
  the *generic* `Allocator.free()` wrapper poisons memory
  (`@memset(bytes, undefined)`) before dispatching to this logic, so a
  double-free through the normal `.free()` API usually segfaults inside that
  poisoning write first, on already-unmapped memory — still a hard,
  attributable crash at the second `free()` call site, just not always the
  friendly logged diagnostic. Full empirical breakdown (both outcomes
  reproduced) in `references/temporal-safety-uaf-double-free.md`.
- **Invalid-free detection**: freeing a pointer this allocator never handed
  out (foreign pointer, or a pointer into the middle of an allocation)
  triggers `@panic("Invalid free")` when `config.safety` is true (the
  default in Debug/ReleaseSafe).
- **Leak detection**: `deinit()` walks every still-marked-used slot/large
  allocation and logs `"memory address 0x{x} leaked: {f}"` with the
  original allocation's stack trace, then returns `.leak`.
- **"Never reuses memory addresses"** by design — once a slot is freed, it
  is retired, not recycled into a future allocation of the same size class.
  This is *why* it's so wasteful (documented efficiency under 1% for
  single-byte allocations — over 100 bytes of bookkeeping per byte
  allocated) and also why it makes many use-after-free bugs surface as
  reads of clearly-poisoned/unmapped memory instead of silently landing on
  a live, unrelated object.

Config knobs (`std.heap.DebugAllocatorConfig`, all with sane defaults) worth
knowing for production forensics rather than routine use:

```zig
var gpa: std.heap.DebugAllocator(.{
    .safety = true,              // default: std.debug.runtime_safety
    .thread_safe = true,         // default: !builtin.single_threaded
    .stack_trace_frames = 10,    // default varies; more frames = clearer leak reports, slower
    .never_unmap = true,         // debugging aid: leak everything instead of unmapping;
                                  // turns segfaults-on-UAF into readable logged errors instead
    .retain_metadata = true,     // keep metadata after free indefinitely, widens double-free
                                  // detection coverage; pair with never_unmap to avoid segfaults
    .verbose_log = true,         // log every single alloc/free — very noisy, very precise
}) = .init;
```

`never_unmap` + `retain_metadata` together are the closest thing to an
ad-hoc ASan you get from the standard library alone: deliberately leak
everything and keep its bookkeeping so that *any* free-related violation,
not just the ones caught by default, gets a logged diagnostic instead of a
segfault. Use this combination to chase down a specific corruption bug, not
as a permanent setting — it leaks by construction.

## `ArenaAllocator`

Wraps a `child_allocator` and hands out memory that you free **all at
once**, not item by item:

```zig
var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
defer arena.deinit(); // frees everything the arena ever handed out
const allocator = arena.allocator();

// Allocate freely; individual `allocator.free(x)` calls are almost always
// a no-op — the implementation only actually reclaims when you free the
// single most-recently-made allocation (a bump-allocator shrink), so don't
// write a loop expecting per-item frees to reduce memory use.
```

Reclaim in bulk between phases with `reset`, not `deinit`+`init` (verified
signature: `pub fn reset(arena: *ArenaAllocator, mode: ResetMode) bool`):

```zig
const ResetMode = union(enum) {
    free_all,                    // release everything back to child_allocator
    retain_capacity,             // keep the backing buffer(s), reuse them — fast for
                                  // "reset every frame/request" loops; amortizes to O(1)
    retain_with_limit: usize,    // like retain_capacity, but shrink if it grew past `limit`
};

while (handling_requests) {
    defer _ = arena.reset(.retain_capacity);
    try handleOneRequest(arena.allocator());
}
```

**New in 0.16.0: thread-safe and lock-free**, *if* `child_allocator` is too
— it uses atomic compare-and-swap on an internal linked list instead of a
mutex. `std.heap.ThreadSafeAllocator` (the old mutex-based wrapper you used
to reach for to make an arena safe across threads) was **removed** in
0.16.0 because it's no longer needed. If you're sharing one `ArenaAllocator`
across threads, back it with a thread-safe child (`page_allocator`,
`smp_allocator`, `c_allocator` — not a bare, non-thread-safe
`FixedBufferAllocator`).

This is the single highest-leverage allocator for sidestepping temporal-
safety bugs structurally: give every request/frame/pass its own arena, never
individually free anything from it, and reset or drop the whole arena when
that unit of work ends. Whole categories of use-after-free (freed-too-early,
freed-twice, freed-by-the-wrong-owner) become impossible because nothing
inside that arena is ever individually freed at all.

## `FixedBufferAllocator`

A bump allocator over a buffer *you* own — no syscalls, no backing
allocator, works on freestanding targets:

```zig
var buffer: [4096]u8 = undefined;
var fba = std.heap.FixedBufferAllocator.init(&buffer);
const allocator = fba.allocator();
// once `buffer` is exhausted, further allocations return error.OutOfMemory
// — there is no fallback and no growth. Plan the buffer size for the worst
// case you intend to support, or pair with `stackFallback` (below).
```

`allocator()` and `.threadSafeAllocator()` (lock-free, added alongside the
0.16.0 arena work) return **mutually exclusive** views over the same
buffer — the doc comment is explicit: *"Using this at the same time as the
interface returned by [the other one] is not thread safe."* Pick one per
`FixedBufferAllocator` instance and stick to it.

Only the most-recent allocation can grow/shrink in place (`resize`); freeing
anything that isn't the most-recent allocation is also a no-op, same
bump-allocator constraint as `ArenaAllocator`. Call `.reset()` to reclaim the
whole buffer at once.

## `page_allocator`

Every allocation is a direct OS mapping request (`mmap`/`VirtualAlloc`) and
every free unmaps it. Thread-safe, works "everywhere, even freestanding" per
its doc comment, because it's the allocator every other allocator in the
zoo eventually bottoms out on (`DebugAllocator`'s default
`backing_allocator` is `page_allocator`; so is `ArenaAllocator`'s typical
child). Expensive per-call (a real syscall), so use it for large or
infrequent allocations, or as the backing allocator underneath something
smarter — not in a tight inner loop.

One practical safety upside: because large/page-granular allocations are
genuinely unmapped on free, a use-after-free that touches such memory tends
to **segfault immediately and loudly** rather than silently reading stale
data — this is incidental to how virtual memory works, not a designed
detection feature, but it's real and it's why UAF bugs on large buffers are
often much easier to catch than UAF bugs on small, bucketed allocations.

## `c_allocator`

A full `Allocator` wrapping libc's `malloc`/`realloc`/`free` (plus
`posix_memalign`/`malloc_usable_size` where available for correct
over-alignment support). Requires linking libc
(`@compileError("C allocator is only available when linking against
libc")` otherwise). Reach for this when interoperating with a C library
that allocates memory you must free with plain `free()`, or vice versa —
and, as a secondary benefit, it lets you run your Zig binary under
tooling built around `malloc` (Valgrind, ASan-instrumented libc) as an
*additional* layer of temporal-safety checking beyond what `DebugAllocator`
gives you natively.

## `smp_allocator`

`std.heap.smp_allocator` — a singleton (global state, instantiate/use it
exactly as-is, never wrap another one around it) purpose-built for
multithreaded `ReleaseFast`: each thread gets a separate freelist, sized to
the CPU count, with per-thread locks that are cheap because contention is
rare by construction; large allocations bypass the freelists entirely and go
straight to direct memory mapping. This is what `std.process.Init` hands
your `init.gpa` on a multithreaded, non-libc, release build — see the
selection logic below. No leak/double-free/invalid-free detection: this is
the "trust the code, go fast" allocator, appropriate once your code has
already been through Debug/ReleaseSafe testing with `DebugAllocator`.

## `BrkAllocator` / `wasm_allocator`

New in 0.16.0: `std.heap.BrkAllocator`, an `sbrk`-style allocator for
targets with that primitive — **Linux and WebAssembly, single-threaded
only** (`comptime { if (!builtin.single_threaded) @compileError("unsupported"); }`).
`std.heap.wasm_allocator` is defined as `BrkAllocator` when
`builtin.single_threaded` is true; on multithreaded Wasm targets it's
currently `@compileError("unimplemented")` in 0.16.0 — a real, current gap,
not an oversight in this skill. If you're targeting multithreaded
WebAssembly and need a heap allocator, you cannot reach for `wasm_allocator`
yet; bring your own or use a `FixedBufferAllocator` over static storage.

## `MemoryPool` and `StackFallbackAllocator`

`std.heap.MemoryPool(comptime Item: type)` — a fast fixed-type object pool;
use when you're allocating/freeing many instances of exactly one type in a
hot path and don't want general-purpose bucket/size-class overhead for
every call.

`std.heap.stackFallback(comptime size: usize, fallback_allocator: Allocator)`
— tries a `FixedBufferAllocator` over a `size`-byte stack array first, falls
back to `fallback_allocator` only if that's exhausted. Good for "usually
small, occasionally large" workloads (e.g. formatting most strings under
256 bytes, rarely more) where you want to skip heap traffic in the common
case:

```zig
var stack_alloc = std.heap.stackFallback(256, allocator);
const a = stack_alloc.get(); // NOTE: `.get()` both fetches the Allocator
// *and* resets the internal buffer — call it once per use, not stored long
// term; the type's own doc comment forbids calling `.get()` twice on the
// same instance.
```

## `std.testing.allocator`

The allocator every Zig unit test should use for anything it allocates. It
is backed by the same `DebugAllocator` machinery, wired so that **any leak,
double-free, or invalid free fails the test** — this is how most Zig
developers encounter this whole safety system day to day, without ever
constructing a `DebugAllocator` by hand:

```zig
test "simple test" {
    const gpa = std.testing.allocator;
    var list: std.ArrayList(i32) = .empty;
    defer list.deinit(gpa); // comment this out and the test fails: leak detected
    try list.append(gpa, 42);
    try std.testing.expectEqual(@as(i32, 42), list.pop());
}
```

If a test using `std.testing.allocator` fails with a leak report, that's a
real bug being caught, not test-framework noise — treat it the same as a
failed assertion.

## How `std.process.Init` actually picks your default allocator

`pub fn main(init: std.process.Init) !void` is the new (0.16.0) way to get a
ready-made allocator without constructing one yourself — `init.gpa`. Its
selection logic, straight from `lib/std/start.zig`, is worth internalizing
because it's the exact tradeoff table this whole reference has been arguing
for, encoded as real dispatch code:

```zig
const use_debug_allocator = switch (builtin.mode) {
    .Debug => true,
    .ReleaseSafe => !builtin.link_libc,
    .ReleaseFast, .ReleaseSmall => !builtin.link_libc and builtin.single_threaded,
};
var debug_allocator: std.heap.DebugAllocator(.{}) = .init;

// ...inside the runtime's callMain:
const gpa = if (use_debug_allocator)
    debug_allocator.allocator()
else if (builtin.link_libc)
    std.heap.c_allocator
else if (is_wasm)
    std.heap.wasm_allocator
else if (!builtin.single_threaded)
    std.heap.smp_allocator
else
    comptime unreachable;

defer if (use_debug_allocator) {
    _ = debug_allocator.deinit(); // leaks do not affect the process return code
};
```

Read that as a policy statement from the Zig runtime itself: **you get the
safety net (`DebugAllocator`) in Debug always, and in ReleaseSafe/
ReleaseFast/ReleaseSmall only when you're not linking libc** (because
`c_allocator` becomes the natural, faster choice once libc is available) —
and once you're in a fast/small release mode *with* libc or multithreading,
you get a fast allocator with zero built-in leak/double-free detection.
Nothing stops you from constructing your own `DebugAllocator` explicitly in
any build mode if you want the safety net regardless of what the runtime
would have defaulted to — this logic only governs what `init.gpa` hands you
for free.

`pub fn main() !void` (zero parameters) remains fully supported and does not
go through any of this — it's still the right shape for a program that
builds its own allocator explicitly rather than accepting the runtime's
default.
