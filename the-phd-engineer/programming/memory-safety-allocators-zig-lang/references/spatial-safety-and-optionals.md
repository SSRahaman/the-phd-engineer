# Spatial safety, optionals, and pointers

Verified against Zig 0.16.0 (`lib/std/mem.zig`, `doc/langref/*.zig` official examples).

Zig's spatial-safety story has two independent pillars: **bounds-checked
slices/arrays** (you cannot read or write past the end of a known-length
buffer without a runtime panic) and **non-nullable pointers** (you cannot
dereference "nothing" without the type system forcing you to handle that case
explicitly first). Both are compiler/runtime guarantees, not conventions — and
both are conditional on build mode, which is the detail people most often get
wrong when they carry ReleaseFast assumptions into a Debug mental model, or
vice versa.

## Table of contents

- [Slices: bounds-checked fat pointers](#slices-bounds-checked-fat-pointers)
- [Arrays vs slices vs many-item pointers](#arrays-vs-slices-vs-many-item-pointers)
- [Non-nullable pointers and optionals](#non-nullable-pointers-and-optionals)
- [Sentinel-terminated pointers, arrays, and slices](#sentinel-terminated-pointers-arrays-and-slices)
- [Which checks survive into which build mode](#which-checks-survive-into-which-build-mode)
- [Practical patterns](#practical-patterns)

## Slices: bounds-checked fat pointers

A slice `[]T` is a pointer/length pair — `.ptr: [*]T` and `.len: usize` — not
a raw pointer. Every index expression `slice[i]` and every re-slice
`slice[a..b]` is checked against `.len` at runtime (when safety checks are
enabled; see below), and a violation panics with `index out of bounds`
instead of reading adjacent memory. This is verified straight from the
official 0.16.0 language reference test suite:

```zig
test "basic slices" {
    var array = [_]i32{ 1, 2, 3, 4 };
    var known_at_runtime_zero: usize = 0;
    _ = &known_at_runtime_zero;
    const slice = array[known_at_runtime_zero..array.len];

    // Using the address-of operator on a slice gives a single-item pointer.
    try expectEqual(*i32, @TypeOf(&slice[0]));
    // Using the `ptr` field gives a many-item pointer — and `.ptr` access
    // itself is NOT bounds-checked (there's no length to check against yet).
    try expectEqual([*]i32, @TypeOf(slice.ptr));

    // Slices have array bounds checking. If you try to access something out
    // of bounds, you'll get a safety check failure:
    slice[10] += 1; // panics: index out of bounds (in Debug/ReleaseSafe)
}
```

Two shapes of slicing produce different types, and this matters for API
design:

- **Comptime-known start and end** (`array[0..array.len]`) yields a pointer
  to an array, `*[N]T` — the length is part of the type, checked at compile
  time, zero runtime cost.
- **Runtime-known bounds** (`array[start..end]` where either is not
  comptime-known) yields a genuine slice `[]T` carrying `.len` at runtime,
  checked on every access.

Slice-by-length via double slicing (`array[runtime_start..][0..length]`) lets
the compiler treat `length` as comptime-known even though the start position
isn't — useful when you want compile-time-sized results from a runtime
offset (fixed-size record parsing, protocol headers, etc.).

Empty slices: `&[0]u8{}` always works; if the type is inferable, `&.{}` is
the shorthand (`const empty: []u8 = &.{};`). A zero-length slice can be typed
as mutable even from a `const` — the pointed-to region is zero bits, so
mutability is moot.

## Arrays vs slices vs many-item pointers

| Type | Length known | Use for |
|---|---|---|
| `[N]T` | Compile-time, part of the type | Fixed-size storage, stack buffers, struct fields |
| `[]T` / `[]const T` | Runtime, carried alongside the pointer | The default for "some bytes/items, length not known until runtime" — function parameters, return values |
| `*[N]T` | Compile-time | A pointer to a whole array; what `array[0..N]` with comptime bounds produces |
| `[*]T` | **Not tracked** | Only for FFI/interop or hand-rolled unsafe code; `.ptr` on a slice gives you one. Indexing a `[*]T` is **not** bounds-checked because there's no length to check against — this is the one pointer-like type that opts out of spatial safety, precisely because it exists for interop with C-style APIs that don't carry lengths |

Default to `[]T`/`[]const T` in function signatures. Reach for `[*]T` only
when interfacing with C or implementing the low-level side of an allocator
(see `references/allocator-interface-and-philosophy.md` — the `Allocator`
vtable itself returns `?[*]u8` because it hands back raw, not-yet-typed
memory).

## Non-nullable pointers and optionals

`*T` can **never** be null. If a value may legitimately be absent, its type
must say so: `?*T`. This is the direct fix for the single most exploited bug
class in C/C++ code — the compiler will not let you dereference a `?*T`
without going through one of three explicit unwrap forms, verified from the
0.16.0 language reference:

```zig
test "optional pointers" {
    // Pointers cannot be null. If you want a null pointer, use the optional
    // prefix `?` to make the pointer type optional.
    var ptr: ?*i32 = null;
    var x: i32 = 1;
    ptr = &x;

    try expectEqual(1, ptr.?.*); // `.?` — assert non-null, panic if null

    // Optional pointers are the same size as normal pointers, because pointer
    // value 0 is used as the null value — optionals over pointers are free.
    try expectEqual(@sizeOf(?*i32), @sizeOf(*i32));
}
```

The three unwrap forms, in order of how defensively they behave:

```zig
// 1. `orelse` — supply a fallback value or bail out of the function
const value = maybe_ptr orelse return error.Missing;
const value2 = maybe_ptr orelse default_ptr;

// 2. `.?` — assert non-null; panics ("attempt to use null value") if wrong.
//    Only reach for this when you have already proven non-null another way.
const value3 = maybe_ptr.?;

// 3. `if (x) |v| { ... }` — the idiomatic form; `v` is `*T` (non-optional)
//    inside the branch. Add `else { ... }` for the null case, or omit it.
if (maybe_ptr) |p| {
    doSomethingWithFoo(p);
}

// Capture by reference to mutate the pointed-to optional itself:
var c: ?u32 = 3;
if (c) |*value| {
    value.* = 2; // mutates `c` in place
}

// `== null` is reserved for testing presence without unwrapping:
if (maybe_ptr == null) { ... }
```

Error unions and optionals compose (`anyerror!?u32`), and the two are
unwrapped in a fixed order — error first, then optional:

```zig
const a: anyerror!?u32 = 0;
if (a) |optional_value| {
    // optional_value: ?u32 — still need `.?` or another `if` to get u32
    try expectEqual(0, optional_value.?);
} else |err| {
    // err: anyerror — reached only if `a` was an error, not if it was null
    _ = err;
}
```

**Casting away an optional pointer's null-ness is itself a checked runtime
safety violation**, not a silent bug — verified directly:

```zig
// runtime_invalid_null_pointer_cast.zig — official 0.16.0 langref example,
// annotated `// exe=fail`: this program is *expected* to panic at runtime.
pub fn main() void {
    var opt_ptr: ?*i32 = null;
    _ = &opt_ptr;
    const ptr: *i32 = @ptrCast(opt_ptr); // panics in Debug/ReleaseSafe
    _ = ptr;
}
```

Unwrapping a `null` optional with `.?` is the same category of checked panic:

```zig
// runtime_unwrap_null.zig — also `// exe=fail`
pub fn main() void {
    var optional_number: ?i32 = null;
    _ = &optional_number;
    const number = optional_number.?; // panics: "attempt to use null value"
    std.debug.print("value: {}\n", .{number});
}
```

Both of these are **compiled out in ReleaseFast/ReleaseSmall** — see
[Which checks survive into which build mode](#which-checks-survive-into-which-build-mode).

## Sentinel-terminated pointers, arrays, and slices

For interop with C strings and other null/sentinel-terminated data, Zig has
first-class sentinel types instead of asking you to hand-roll length
computation:

- `[*:0]const u8` — many-item pointer, null-terminated (a C string)
- `[:0]u8` — slice that is *also* guaranteed sentinel-terminated at `.len`
  (carries both a length **and** the sentinel guarantee — safer than a bare
  `[*:0]u8` because you still get bounds checking, plus O(1) length instead
  of needing to scan for the terminator)
- `[N:0]u8` — a fixed-size array with a guaranteed trailing sentinel

```zig
// sentinel-terminated_pointer.zig — official 0.16.0 langref example
const std = @import("std");

// This is also available as `std.c.printf`.
pub extern "c" fn printf(format: [*:0]const u8, ...) c_int;

pub fn main() anyerror!void {
    _ = printf("Hello, world!\n"); // OK — string literals are null-terminated

    const msg = "Hello, world!\n";
    const non_null_terminated_msg: [msg.len]u8 = msg.*;
    _ = printf(&non_null_terminated_msg); // compile error: `*[N]u8` is not `[*:0]const u8`
}
```

The compiler rejects passing a plain `*[N]u8` where a sentinel-terminated
pointer is required — you cannot accidentally hand a non-terminated buffer to
a C function expecting one; the sentinel guarantee is part of the type, so
this class of off-by-one/missing-terminator bug is a compile error, not a
buffer overrun.

## Which checks survive into which build mode

Spatial-safety checks (bounds checks, null-pointer-cast checks, alignment
checks, integer overflow checks, unreachable-reached checks) are all gated by
`std.debug.runtime_safety`, which build mode controls:

| Build mode | Runtime safety checks | What an out-of-bounds index does |
|---|---|---|
| **Debug** | On | Panics with a stack trace: `index out of bounds: index N, len M` |
| **ReleaseSafe** | On | Same panic, but with optimizations applied — the mode for shipping something you don't fully trust the input to (parsers, servers, anything touching untrusted bytes) |
| **ReleaseFast** | **Off** | Undefined behavior — the compiler assumes bounds are respected and uses that assumption to optimize; a real violation reads/writes adjacent memory silently, or crashes somewhere unrelated later |
| **ReleaseSmall** | **Off** | Same as ReleaseFast, optimized for binary size instead of speed |

The practical rule: **write and fuzz-test in Debug or ReleaseSafe**, where a
bug becomes a loud, attributable panic with a stack trace. Only switch the
*shipped* artifact to ReleaseFast/ReleaseSmall once you trust the code paths
that handle untrusted input — or better, keep ReleaseSafe for anything that
parses network/file/user input and reserve ReleaseFast for compute kernels
operating on already-validated data. This same mode switch also changes which
default allocator `std.process.Init` hands you and whether `DebugAllocator`'s
double-free/leak detection is active — see
`references/temporal-safety-uaf-double-free.md` for the exact selection logic.

## Practical patterns

**Validate lengths before slicing untrusted offsets**, don't rely on the
panic as your error-handling strategy in code that must stay up:

```zig
fn readRecord(buf: []const u8, offset: usize, len: usize) ![]const u8 {
    if (offset + len > buf.len) return error.RecordOutOfBounds; // checked,
    // recoverable failure — vs. letting `buf[offset..][0..len]` panic and
    // take the whole process down. Note the `offset + len` addition can
    // itself overflow for adversarial input; prefer `std.math.add`/
    // `add(usize, offset, len) catch return error.RecordOutOfBounds` when
    // `offset`/`len` come from outside the process.
    return buf[offset..][0..len];
}
```

**Prefer slices over `[*]T` in every signature you control.** The only good
reasons to accept/return a raw many-item pointer are: implementing the
`Allocator` vtable itself, or calling into C. Everywhere else, a slice gives
you bounds checking for free and documents the length contract in the type.

**Use `if (x) |v|` over `.?` by default.** Reach for `.?` only at a point
where you can state *why* the value can't be null right there (e.g.,
immediately after a check, or a value you just constructed non-null
yourself) — otherwise you've reintroduced a manual, unchecked null-deref
assumption into code whose whole point was to make that impossible.

**Capture-by-pointer (`if (x) |*v|`) when you need to mutate in place**
through the optional, rather than reading, copying, and reassigning — this
matters for optionals wrapping large structs, and it's required (not just
faster) when the optional lives behind a pointer you don't own a second copy
of.
