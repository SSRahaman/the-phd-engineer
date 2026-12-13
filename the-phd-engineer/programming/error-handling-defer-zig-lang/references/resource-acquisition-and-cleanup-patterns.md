# Resource acquisition and cleanup patterns

Real multi-resource `init`-style constructors, the count-based rollback
idiom for a loop whose resources must outlive the loop, and how
`std.testing.allocator` turns a missing `errdefer` into a hard failure
instead of a silent leak. All examples use `std.mem.Allocator`
(`create`/`destroy`/`alloc`/`free`/`dupe`, verified against `lib/std/mem/
Allocator.zig`) rather than file/socket handles, because 0.16.0's
`std.Io` interface rewrite is still in flux (see the "Current snapshot"
table in `SKILL.md`) — the pairing discipline below is identical for any
resource type; only the specific release call changes. For allocator
*selection* (arena vs. fixed-buffer vs. general purpose), see
[[memory-safety-allocators-zig-lang]].

## Pattern A: an `init` that owns several allocations

The shape that matters: **one `errdefer` immediately after each
successful acquisition**, undoing only that one step, plus a `deinit`
that mirrors the full successful-path cleanup for the caller to run once
they're done with the object.

```zig
const std = @import("std");

pub const Connection = struct {
    allocator: std.mem.Allocator,
    name: []u8,
    header: []u8,
    scratch: []u8,

    pub fn deinit(self: *Connection) void {
        self.allocator.free(self.scratch);
        self.allocator.free(self.header);
        self.allocator.free(self.name);
        self.* = undefined; // trip use-after-deinit in Debug/ReleaseSafe
    }
};

const max_scratch_size: usize = 1 << 16; // 64 KiB cap

pub const ConnectionError = error{ NameTooLong, ScratchTooLarge } || std.mem.Allocator.Error;

pub fn openConnection(
    allocator: std.mem.Allocator,
    requested_name: []const u8,
    scratch_size: usize,
) ConnectionError!Connection {
    if (requested_name.len > 64) return error.NameTooLong;

    const name = try allocator.dupe(u8, requested_name);
    errdefer allocator.free(name);

    const header = try allocator.alloc(u8, 256);
    errdefer allocator.free(header);

    // A validation failure discovered only after two allocations already
    // succeeded — the case that actually exercises errdefer, as opposed
    // to failing before anything was acquired.
    if (scratch_size > max_scratch_size) return error.ScratchTooLarge;

    const scratch = try allocator.alloc(u8, scratch_size);
    errdefer allocator.free(scratch);

    return Connection{
        .allocator = allocator,
        .name = name,
        .header = header,
        .scratch = scratch,
    };
}
```

`ConnectionError` itself is built with the `||` merge from
`references/error-sets-and-error-unions.md` — the domain-specific
`NameTooLong`/`ScratchTooLarge` unioned with whatever
`std.mem.Allocator.Error` (`error{OutOfMemory}`) contributes, so the
public signature stays a closed, exhaustively-switchable set instead of
falling back to `anyerror`.

### Proving it with `std.testing.allocator`

`std.testing.allocator` wraps every allocation with bookkeeping and
fails the test — printing the exact leaked pointer and its allocation
site — if anything allocated during the test isn't freed by the time it
ends. That makes it a genuine correctness check for `errdefer` placement,
not just a style preference:

```zig
const testing = std.testing;

test "openConnection succeeds and deinit frees everything" {
    var conn = try openConnection(testing.allocator, "primary", 4096);
    defer conn.deinit();
    try testing.expectEqualStrings("primary", conn.name);
}

test "openConnection unwinds name and header when scratch_size is rejected" {
    const result = openConnection(testing.allocator, "primary", max_scratch_size + 1);
    try testing.expectError(error.ScratchTooLarge, result);
    // No explicit leak assertion needed: std.testing.allocator's automatic
    // end-of-test check IS the assertion. Delete either errdefer above and
    // this test starts failing with "memory address 0x... leaked" — that
    // failure mode is exactly how you catch a missing errdefer in review.
}
```

For systematically forcing failure at *every* allocation point (via
`std.testing.allocator.checkAllAllocationFailures`/`FailingAllocator`,
rather than one hand-picked validation failure as above) and reading a
leak report, see the sibling **`testing-leak-detection-zig-lang`** skill
(if present in your skills directory) — that skill owns `zig test`
mechanics and the assertion surface; this one only owns the
`errdefer`/`defer` placement the tests are checking.

## Pattern B: many independent resources in a loop that must outlive it

Putting `errdefer` *inside* the loop body only works when each
resource's lifetime is the loop body's own lifetime (see the loop
gotcha in `references/defer-and-errdefer-mechanics.md`). When you're
building something that must survive past the loop — e.g. a slice of
already-opened `Connection`s — track how far you got and roll back that
many on failure:

```zig
pub fn openMany(allocator: std.mem.Allocator, names: []const []const u8) ![]Connection {
    const conns = try allocator.alloc(Connection, names.len);
    errdefer allocator.free(conns);

    var initialized: usize = 0;
    errdefer {
        for (conns[0..initialized]) |*c| c.deinit();
    }

    while (initialized < names.len) : (initialized += 1) {
        conns[initialized] = try openConnection(allocator, names[initialized], 4096);
    }

    return conns;
}
```

Two `errdefer`s, registered once each (not once per loop iteration,
because neither is written inside the `while` body), in this order:

1. `errdefer allocator.free(conns);` — releases the *backing slice*
   itself.
2. `errdefer { for (conns[0..initialized]) |*c| c.deinit(); }` — releases
   the sub-resources owned by whichever elements were actually
   initialized.

On failure, LIFO means step 2 runs first — deinit every successfully
opened connection — then step 1 frees the now-empty backing slice. Step
2 reads `initialized` **at the moment the errdefer fires**, not at the
moment it was written, so it correctly sees however far the loop
actually got (this is the "defer captures the live variable" mechanic
from `references/defer-and-errdefer-mechanics.md` doing real work, not
just a curiosity). If `openConnection` fails on iteration 3 of 10,
elements `0..3` get `deinit()`'d, `4..10` were never touched, and the
whole `conns` slice is freed — no leak, no double-free, no
use-after-free.

This is an *all-or-nothing* design: any single failure discards
everything. If partial success should be acceptable instead (return
however many connections you managed to open), don't reach for
`errdefer` at all here — just `return conns[0..initialized]` on the
failure branch and let the caller see a shorter slice; that's a
legitimate, simpler alternative when "some" is a valid outcome and not
just "all" or "none."

## Pattern C: a heap-allocated (pointer-returning) constructor

Combining `allocator.create`/`destroy` (for the struct's own storage)
with the struct's `deinit` (for what it owns internally) is two layers
of the same discipline, and composes correctly without any special
casing:

```zig
pub fn openConnectionPtr(allocator: std.mem.Allocator, requested_name: []const u8) !*Connection {
    const conn = try allocator.create(Connection);
    errdefer allocator.destroy(conn);

    conn.* = try openConnection(allocator, requested_name, 4096);
    errdefer conn.deinit();

    return conn;
}
```

If `allocator.create` itself fails, nothing else has run — no
`errdefer` beyond the implicit propagation is even registered yet.
If `openConnection(...)` fails, only the first `errdefer` has been
registered (the second line hasn't executed), so `allocator.destroy(conn)`
runs alone — correct, because `openConnection`'s *own* internal
`errdefer`s (Pattern A) already cleaned up any `name`/`header`/`scratch`
it partially built before returning its error. Only on a *later* failure
(something after the assignment) would both fire, in order: `conn.deinit()`
first (contents), then `allocator.destroy(conn)` (container) — contents
before container, every time, for free, just from writing the
`errdefer`s in acquisition order.

## Gotcha: never pair `defer` and `errdefer` on the *same* resource

```zig
// WRONG — double-free on every error path.
const buf = try allocator.alloc(u8, n);
defer allocator.free(buf);     // fires unconditionally...
errdefer allocator.free(buf);  // ...AND this fires too, on error: double free.
```

Decide ownership once per resource. If the function is *returning* the
resource (transferring ownership out), guard it with `errdefer` alone —
that is precisely "free it unless I successfully hand it off." If the
function *fully owns and always discards* the resource before
returning, guard it with `defer` alone. A resource never needs both; if
you find yourself reaching for both on one variable, you've usually
mis-scoped where the resource's ownership actually ends.
