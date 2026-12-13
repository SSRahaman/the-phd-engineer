# The `Allocator` interface and the "explicit, not hidden" philosophy

Verified against Zig 0.16.0 (`lib/std/mem/Allocator.zig`, `lib/std/heap.zig`, `doc/langref/test_allocator.zig`).

There is no global `malloc` in Zig you can reach for by accident. Every
function that needs heap memory declares an `std.mem.Allocator` parameter,
and every allocation traces back to something the caller chose. That single
rule is Zig's real answer to "how do you get memory safety without a GC":
you don't eliminate manual memory management, you make it **impossible to
allocate invisibly**, so lifetime reasoning happens at the same place you'd
already be reading the code — the function signature.

## Table of contents

- [The `Allocator` type and its vtable](#the-allocator-type-and-its-vtable)
- [The convenience API](#the-convenience-api)
- [`Allocator.Error` and OOM handling](#allocatorerror-and-oom-handling)
- [Accepting an allocator in your own code](#accepting-an-allocator-in-your-own-code)
- [Store the allocator, or take it per call?](#store-the-allocator-or-take-it-per-call)
- [Writing a minimal custom allocator](#writing-a-minimal-custom-allocator)
- [The dangling-`.ptr` trap](#the-dangling-ptr-trap)

## The `Allocator` type and its vtable

`std.mem.Allocator` is a two-field struct — a type-erased pointer plus a
vtable — the same manual-vtable pattern you'd reach for to build an
interface in C:

```zig
pub const Allocator = struct {
    ptr: *anyopaque,
    vtable: *const VTable,

    pub const Error = error{OutOfMemory};

    pub const VTable = struct {
        alloc: *const fn (*anyopaque, len: usize, alignment: Alignment, ret_addr: usize) ?[*]u8,
        resize: *const fn (*anyopaque, memory: []u8, alignment: Alignment, new_len: usize, ret_addr: usize) bool,
        remap: *const fn (*anyopaque, memory: []u8, alignment: Alignment, new_len: usize, ret_addr: usize) ?[*]u8,
        free: *const fn (*anyopaque, memory: []u8, alignment: Alignment, ret_addr: usize) void,
    };
};
```

Four operations, each doing one thing:

- **`alloc`** — return `len` bytes aligned to `alignment`, or `null` on
  failure. Never partially succeeds.
- **`resize`** — try to grow/shrink **in place**, same address. Returns
  `true`/`false`; on `false` the original allocation is untouched and still
  valid — the caller decides whether to fall back to alloc+copy+free.
- **`remap`** — like `resize`, but permitted to relocate. Returns the new
  pointer (possibly the same one) or `null` if it would be equivalent to
  alloc+copy+free, in which case the *caller* does that (the allocator is
  telling you "I can't do better than the naive path, don't bother asking
  me to try").
- **`free`** — release and invalidate. No return value; cannot fail.

`alignment` is `std.mem.Alignment`, not a raw integer — it's an enum-like
type over powers of two, constructed as `.@"16"`, `.@"32"`, or
`.fromByteUnits(n)`, with `.of(T)` for "the natural alignment of `T`". If
you're used to older Zig code passing a `u8` log2-alignment directly into
allocator internals, that shape is gone; convenience methods like
`.alloc(T, n)` compute the right `Alignment` for you, so you rarely touch
this type unless you're implementing the vtable yourself.

You almost never call `.vtable.alloc(...)` directly — the raw form exists as
`allocator.rawAlloc(...)`/`rawResize(...)`/`rawRemap(...)`/`rawFree(...)`,
documented as "not intended to be called except from within the
implementation of an `Allocator`" (i.e., allocator-to-allocator delegation,
like `ArenaAllocator` calling into its `child_allocator`). Application code
uses the convenience API below instead.

## The convenience API

These are the methods you actually call, all defined on `Allocator` itself
(`lib/std/mem/Allocator.zig`):

```zig
pub fn create(a: Allocator, comptime T: type) Error!*T
pub fn destroy(self: Allocator, ptr: anytype) void

pub fn alloc(self: Allocator, comptime T: type, n: usize) Error![]T
pub fn free(self: Allocator, memory: anytype) void

pub fn realloc(self: Allocator, old_mem: anytype, new_n: usize) Error!@TypeOf(old_mem)
pub fn resize(self: Allocator, allocation: anytype, new_len: usize) bool
pub fn remap(self: Allocator, allocation: anytype, new_len: usize) ?@TypeOf(allocation)

pub fn dupe(allocator: Allocator, comptime T: type, m: []const T) Error![]T
pub fn dupeZ(allocator: Allocator, comptime T: type, m: []const T) Error![:0]T

pub fn alignedAlloc(...) // for over-natural-alignment requests
pub fn allocSentinel(...) // for `[:sentinel]T` results
```

`create`/`destroy` are for a single item (`*T`); `alloc`/`free` are for `n`
items (`[]T`). Mixing them (freeing a `create`d pointer with `free`, or
destroying an `alloc`ed slice element) is undefined behavior — the size
bookkeeping doesn't match. The canonical minimal example, straight from the
0.16.0 language reference:

```zig
// test_allocator.zig — official langref example
const std = @import("std");
const Allocator = std.mem.Allocator;

test "using an allocator" {
    var buffer: [100]u8 = undefined;
    var fba = std.heap.FixedBufferAllocator.init(&buffer);
    const allocator = fba.allocator();
    const result = try concat(allocator, "foo", "bar");
    try expectEqualStrings("foobar", result);
}

fn concat(allocator: Allocator, a: []const u8, b: []const u8) ![]u8 {
    const result = try allocator.alloc(u8, a.len + b.len);
    @memcpy(result[0..a.len], a);
    @memcpy(result[a.len..], b);
    return result;
}
```

Notice what `concat` does *not* do: it doesn't know or care whether
`allocator` is backed by a 100-byte stack buffer (as in the test), a
`DebugAllocator`, or an arena shared across a whole request. That
indifference is the entire point — the function is correct for any
`Allocator`, and the caller's choice of concrete allocator is a policy
decision made once, at the top, not threaded through every layer as a
special case.

## `Allocator.Error` and OOM handling

Every fallible allocator method returns `Allocator.Error!T`, and
`Allocator.Error` is exactly `error{OutOfMemory}` — one error, always. There
is no error for "invalid alignment" or "corrupted heap"; those are
programmer errors caught by `assert`/safety checks (crashes), not recoverable
`error` values. This keeps OOM handling uniform across every allocator in the
zoo:

```zig
// Propagate — the normal case, works because your own function also
// returns an error union:
fn buildThing(allocator: std.mem.Allocator) ![]Thing {
    const items = try allocator.alloc(Thing, count);
    // ...
    return items;
}

// Handle explicitly when OOM has a specific recovery path (rare outside
// long-running servers and embedded targets with a hard memory ceiling):
const buf = allocator.alloc(u8, size) catch |err| switch (err) {
    error.OutOfMemory => return degradeGracefully(),
};

// `orelse` is for *optionals*, not error unions — don't reach for it here;
// `alloc`/`create` return `Error!T`, not `?T`.
```

Test your OOM paths, don't just assume `try` propagation is correct — the
standard library ships `std.testing.allocator` specifically so a leak in the
success path fails the test (see
`references/temporal-safety-uaf-double-free.md`), and `ArenaAllocator`'s own
test suite exercises fuzzed alloc/resize/remap/free sequences via
`std.testing.fuzz` for exactly this reason: allocator failure paths are where
partial-construction bugs hide.

## Accepting an allocator in your own code

The convention across the standard library and the ecosystem: **allocator
parameter first (after `self`, if any), named `allocator` or `gpa`**, and it
is never optional — if a function might allocate, it always takes one, even
if a given call site happens not to trigger allocation:

```zig
const Parser = struct {
    allocator: std.mem.Allocator,
    // ...

    pub fn init(allocator: std.mem.Allocator) Parser {
        return .{ .allocator = allocator, .items = .empty };
    }

    pub fn parse(self: *Parser, input: []const u8) !void {
        // uses self.allocator internally
    }
};

// vs. the unmanaged style — no stored allocator, every call passes one:
const items: std.ArrayList(u32) = .empty;
try items.append(allocator, 42); // allocator supplied at the call site
```

Both patterns are idiomatic 0.16.0 Zig; which one to pick is a real design
choice, not a style nit — see the next section.

## Store the allocator, or take it per call?

This is the question every non-trivial Zig type has to answer, and the
standard library itself changed its answer for `std.ArrayList` in the last
few releases: `std.ArrayList(T)` is now **unmanaged by default**
(`.empty` initial value, `list.append(gpa, x)`, `list.deinit(gpa)` — the
allocator is a parameter on every mutating call, not a stored field). The
old allocator-storing behavior survives as `std.array_list.Managed(T)`.

Guidance that follows from that precedent:

- **Leaf data structures (lists, maps, buffers) — don't store the
  allocator.** Take it per call. This lets a single `ArrayList` be filled
  once from an arena during request setup and read afterward with zero
  allocator plumbing, or let the *caller* decide "this one's arena-backed,
  that one's `DebugAllocator`-backed" without the data structure caring.
  It also makes accidental cross-allocator misuse (allocate with A, free
  with B) visible at the call site instead of hidden in a stored field.
- **Subsystems that own a lifetime (a connection pool, a request context, a
  parser that owns its own scratch space) — storing the allocator is fine
  and often clearer.** The type already has an `init`/`deinit` pair
  managing a whole resource lifetime; adding "and here's what I'll free
  myself with" to that contract doesn't add new surface area.
- Either way, **never silently swap allocators mid-lifetime** for the same
  block of memory — allocate and free through the *same* `Allocator` value.
  Different `Allocator` values can wrap the same concrete implementation
  safely (e.g. two calls to `arena.allocator()`), but mixing e.g. a
  `FixedBufferAllocator`'s allocator with its own backing buffer freed via
  `page_allocator` is a bookkeeping mismatch, not a safe abstraction
  boundary.

## Writing a minimal custom allocator

The source research behind this skill calls out custom allocators
"specifically to detect leaks and use-after-free errors dynamically" as a
real production pattern — here's the shape of one: a **logging allocator**
that wraps any other `Allocator` and traces every call, useful for finding
exactly which call site is responsible for a leak `DebugAllocator` reported
only as an address:

```zig
const std = @import("std");
const Allocator = std.mem.Allocator;
const Alignment = std.mem.Alignment;

pub const LoggingAllocator = struct {
    child: Allocator,

    const Self = @This();

    pub fn init(child: Allocator) Self {
        return .{ .child = child };
    }

    pub fn allocator(self: *Self) Allocator {
        return .{
            .ptr = self,
            .vtable = &.{
                .alloc = alloc,
                .resize = resize,
                .remap = remap,
                .free = free,
            },
        };
    }

    fn alloc(ctx: *anyopaque, len: usize, alignment: Alignment, ret_addr: usize) ?[*]u8 {
        const self: *Self = @ptrCast(@alignCast(ctx));
        const result = self.child.rawAlloc(len, alignment, ret_addr);
        std.log.debug("alloc({d}) -> {?*}", .{ len, result });
        return result;
    }

    fn resize(ctx: *anyopaque, memory: []u8, alignment: Alignment, new_len: usize, ret_addr: usize) bool {
        const self: *Self = @ptrCast(@alignCast(ctx));
        const ok = self.child.rawResize(memory, alignment, new_len, ret_addr);
        std.log.debug("resize({*}, {d}) -> {}", .{ memory.ptr, new_len, ok });
        return ok;
    }

    fn remap(ctx: *anyopaque, memory: []u8, alignment: Alignment, new_len: usize, ret_addr: usize) ?[*]u8 {
        const self: *Self = @ptrCast(@alignCast(ctx));
        return self.child.rawRemap(memory, alignment, new_len, ret_addr);
    }

    fn free(ctx: *anyopaque, memory: []u8, alignment: Alignment, ret_addr: usize) void {
        const self: *Self = @ptrCast(@alignCast(ctx));
        std.log.debug("free({*}, {d})", .{ memory.ptr, memory.len });
        self.child.rawFree(memory, alignment, ret_addr);
    }
};
```

Usage — wrap any allocator from the zoo, including another wrapper:

```zig
var gpa: std.heap.DebugAllocator(.{}) = .init;
defer _ = gpa.deinit();

var logging = LoggingAllocator.init(gpa.allocator());
const allocator = logging.allocator();
// every alloc/resize/remap/free now goes through `allocator`, is logged,
// and still ends up tracked by `gpa` for leak/double-free detection.
```

This is exactly how `ArenaAllocator`, `FixedBufferAllocator`, and every
allocator in the zoo are themselves built — there is no special compiler
magic for "being an allocator." If you can implement four functions with
those signatures, you have a fully interoperable `Allocator` that every
`std` container and every third-party library will accept.

## The dangling-`.ptr` trap

Look again at `LoggingAllocator.allocator()`: it returns
`.{ .ptr = self, .vtable = ... }`, capturing a raw pointer to the concrete
struct. **Every allocator in the standard library does exactly this** —
`DebugAllocator`, `ArenaAllocator`, `FixedBufferAllocator`, all of them. The
consequence: the `Allocator` interface value is only valid as long as the
concrete struct it points to stays at the same address.

```zig
fn makeAllocator() std.mem.Allocator {
    var fba = std.heap.FixedBufferAllocator.init(&some_buffer);
    return fba.allocator(); // BUG: `fba` is a local; it goes out of scope
    // the moment this function returns. The returned `Allocator.ptr` is
    // now dangling. This compiles fine — nothing about the type system
    // catches it — and will misbehave or crash on first use.
}
```

Keep the concrete allocator struct (`DebugAllocator(.{})`, `ArenaAllocator`,
`FixedBufferAllocator`, your own wrapper) in storage that outlives every
`Allocator` value derived from it: a module-level `var`, a field on a
longer-lived struct, or a stack frame that doesn't return until every use is
done. This is the single most common way to introduce a use-after-free in
otherwise "safe-looking" Zig code, and it's a direct instance of the
temporal-safety gap covered in
`references/temporal-safety-uaf-double-free.md` — the compiler has no
lifetime tracking for `*anyopaque`, so nothing warns you.
