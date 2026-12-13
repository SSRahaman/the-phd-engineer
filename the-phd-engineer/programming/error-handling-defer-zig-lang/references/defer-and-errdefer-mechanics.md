# `defer` and `errdefer` mechanics

Verified against the Zig 0.16.0 language reference
(`ziglang.org/documentation/0.16.0/#defer`, `#errdefer`), consulted
2026-07-19. This is the core of the skill — read this one closely.

## `defer`: unconditional, and scoped to the *block*, not the function

`defer expr;` schedules `expr` to run when the **nearest enclosing
lexical block** exits — by falling off the end, by `return`, `break`, or
`continue` — not necessarily when the *function* exits. The language
reference's own minimal proof:

```zig
fn deferExample() usize {
    var a: usize = 1;
    {
        defer a = 2;
        a = 1;
    }
    // the inner block has already exited here — a is 2, not 1
    a = 5;
    return a;
}
```

The `defer a = 2;` fires the moment the inner `{ ... }` block ends —
*before* the surrounding `a = 5; return a;` even runs. If `defer` were
function-scoped (as it effectively is in Go, where deferred calls
accumulate until the enclosing function returns), this example would
behave completely differently. Keep this distinction in your head; it's
the source of the loop gotcha below.

Multiple `defer`s in the same block run in **reverse (LIFO) order** —
last registered, first run — and a `defer` inside a branch that's never
taken never runs at all:

```zig
pub fn main() void {
    defer std.debug.print("1 ", .{});
    defer std.debug.print("2 ", .{});
    if (false) {
        defer std.debug.print("3 ", .{}); // never registered, never runs
    }
}
// output: 2 1
```

## `errdefer`: the same shape, with one extra condition

`errdefer expr;` behaves exactly like `defer`, except it only runs "on
[the enclosing] block['s] exit path if and only if the function returned
with an error from the block" (the language reference's own wording).
Concretely:

- **Success exit from the block → `errdefer` does not run.** Ownership of
  whatever it would have cleaned up has (by construction) transferred to
  the caller.
- **Error exit from the block (a `return` of an `Err`, including one
  propagated by `try`) → `errdefer` runs**, same LIFO position as a plain
  `defer` would occupy.
- **`break`/`continue` leaving a loop's block do not trigger `errdefer`**
  — the *function* hasn't returned at all, error or otherwise, so the
  condition "the function returned with an error" is simply false.

`errdefer` can capture the propagating error the same way `catch`/`else`
can:

```zig
const Session = struct { buffer: []u8 };

fn openSession(allocator: std.mem.Allocator) !Session {
    const buf = try allocator.alloc(u8, 4096);
    errdefer |err| {
        std.log.warn("session setup aborted ({s}), freeing buffer", .{@errorName(err)});
        allocator.free(buf);
    }
    // ... more fallible setup using buf ...
    return Session{ .buffer = buf };
}
```

An `errdefer` with no capture (`errdefer expr;`, as in the first example)
is simply the common case of not needing to know *which* error triggered
the unwind — the cleanup is the same regardless.

## Watch them interleave: one LIFO sequence, not two separate lists

`defer` and `errdefer` share a single registration order. This program
acquires three things — one wrapped in `errdefer`, one in an
unconditional `defer`, one in another `errdefer` — and runs the same
function twice, once succeeding and once failing, to make the two exit
behaviors observable:

```zig
const std = @import("std");

const BuildError = error{StepCFailed};

fn buildThing(fail: bool) BuildError!void {
    std.debug.print("acquire A\n", .{});
    errdefer std.debug.print("release A\n", .{});

    std.debug.print("acquire B\n", .{});
    defer std.debug.print("release B\n", .{}); // B is a true temporary

    std.debug.print("acquire C\n", .{});
    errdefer std.debug.print("release C\n", .{});

    if (fail) return error.StepCFailed;

    std.debug.print("session built successfully\n", .{});
}

pub fn main() void {
    std.debug.print("--- success path ---\n", .{});
    buildThing(false) catch unreachable;

    std.debug.print("--- error path ---\n", .{});
    buildThing(true) catch |err| {
        std.debug.print("buildThing failed: {s}\n", .{@errorName(err)});
    };
}
```

```
$ zig build-exe defer_ordering.zig
$ ./defer_ordering
--- success path ---
acquire A
acquire B
acquire C
session built successfully
release B
--- error path ---
acquire A
acquire B
acquire C
release C
release B
release A
buildThing failed: StepCFailed
```

Walk through why: on the **success** path, only B's plain `defer` fires
— A and C's `errdefer`s are skipped because the function returned
normally. On the **error** path, all three fire, most-recently-registered
first: C's `errdefer`, then B's `defer`, then A's `errdefer` — exactly
the reverse of acquisition order, which is precisely what you want for
unwinding a partially built object (tear down what you built, in the
opposite order you built it, stop before anything you never
successfully acquired).

## `return` inside a `defer`/`errdefer` body is a compile error

Because `try` desugars to `catch |err| return err`
(`references/try-catch-and-orelse.md`), and because a `defer`/`errdefer`
body runs *during* another exit's unwind, the language forbids nesting a
`return` inside one — there is no sensible "exit the exit" semantics:

```zig
fn brokenCleanup() !void {
    defer {
        return error.CleanupFailed; // error: cannot return from defer expression
    }
    return error.Original;
}
```

```
error: cannot return from defer expression
    return error.CleanupFailed;
    ^~~~~~~~~~~~~~~~~~~~~~~~~~~
note: defer expression here
```

If a cleanup step itself needs to report failure, log it, set a flag on
an out-of-band `*bool`/`*?anyerror` passed in by the caller (exactly what
the `errdefer |err|` capture example above does), or `@panic` if the
failure is truly unrecoverable — you cannot smuggle it out through the
function's own return value from inside the defer.

## The loop gotcha: `defer` fires every iteration, not once

Because `defer` is block-scoped and a loop body is itself a block
executed repeatedly, a `defer` written inside a `for`/`while` body runs
at the end of **every single iteration** — not once when the loop
finishes, and not once when the function returns. This is the single
most common surprise for anyone arriving from Go (where deferred calls
accumulate to the function's return):

```zig
fn demoLoopScoping(allocator: std.mem.Allocator, count: usize) !void {
    var i: usize = 0;
    while (i < count) : (i += 1) {
        const scratch = try allocator.alloc(u8, 64);
        defer allocator.free(scratch); // frees at the end of *this* iteration
        std.debug.print("iteration {d} owns scratch ({d} bytes)\n", .{ i, scratch.len });
    }
    // scratch's binding doesn't exist here — there is no "used after the
    // loop but freed too early" bug possible with this shape, because the
    // resource's lifetime and the binding's lifetime are the same block.
}
```

This is usually exactly what you want for genuinely per-iteration scratch
memory — it's equivalent to (and just as safe as) opening a brace and
closing it every pass. It becomes a bug only when you *meant* for the
resource to outlive the loop (e.g. collecting owned buffers into a
slice you return). In that case, do not put `defer`/`errdefer` inside
the loop body at all — see the count-based rollback pattern in
`references/resource-acquisition-and-cleanup-patterns.md`.

## No hidden runtime cost

Neither `defer` nor `errdefer` allocates, registers a callback in a
list, or consults any runtime table. The compiler inlines the deferred
code directly at each exit point of its block, at compile time — the
LIFO ordering you see above is a compile-time code-layout decision, not
a runtime stack being popped. (The one piece of real per-call machinery
in this whole area is error return traces, which are a *separate*,
opt-outable feature — see
`references/error-return-traces-and-debugging.md` for its actual
instruction-level cost.)

## Gotchas

- **`errdefer` protects the block it's written in, not "the resource"
  abstractly.** If you hand off a partially-initialized resource to
  another function before that function's own `errdefer`s are in place,
  a failure in the callee won't unwind what the caller already built —
  ordering and placement matter as much as presence.
- **A `defer`/`errdefer` sees the *current* value of any variable it
  closes over at the moment it *runs*, not the moment it was written.**
  `defer` doesn't snapshot arguments; if you mutate a captured variable
  between the `defer` statement and the block's exit, the deferred code
  sees the mutated value (exactly like the `deferExample` proof above,
  where `defer a = 2` runs against the live variable, not a copy).
- **Prefer `errdefer` over `defer` + a manual "did we succeed?" flag.**
  It's tempting to write `var ok = false; defer if (!ok) cleanup();` —
  don't; `errdefer` *is* that pattern, built into the language, and
  composes correctly with `try`-propagated errors you didn't explicitly
  anticipate.
