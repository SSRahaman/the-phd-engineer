# `defer`/`errdefer` for deterministic allocation cleanup

Verified against Zig 0.16.0 (`doc/langref/test_defer.zig`, `test_errdefer_capture.zig`, `test_invalid_defer.zig`).

This reference covers `defer`/`errdefer` specifically as the release half of
Zig's explicit-allocation contract — pairing every successful `alloc`/
`create`/resource-open with a guaranteed cleanup. For the broader error-union
and error-set model these two statements are built on (`error{...}`, `!T`,
`try`, every `catch` form, error return traces), see the sibling skill
**`error-handling-defer-zig-lang`** — that skill is the deeper reference for
error handling as a whole; this one stays focused on the memory-safety angle.

## Table of contents

- [`defer`: LIFO, scope-exit, unconditional](#defer-lifo-scope-exit-unconditional)
- [`errdefer`: cleanup only on the error path](#errdefer-cleanup-only-on-the-error-path)
- [`errdefer |err|`: capturing the propagating error](#errdefer-err-capturing-the-propagating-error)
- [The acquire-then-defer convention](#the-acquire-then-defer-convention)
- [Multi-resource constructors and partial-init unwind](#multi-resource-constructors-and-partial-init-unwind)
- [`defer` cannot `return`](#defer-cannot-return)
- [`defer` inside loops](#defer-inside-loops)

## `defer`: LIFO, scope-exit, unconditional

`defer` schedules an expression to run when the **enclosing block** exits —
however it exits: normal fall-through, an early `return`, or a `break`/
`continue` out of the block. Multiple `defer`s in the same block run in
**reverse order of registration** (LIFO — last deferred, first run), which
is exactly what you want for paired acquire/release: release in the opposite
order you acquired, so a later resource that might reference an earlier one
never outlives it.

```zig
// test_defer.zig — official 0.16.0 langref example
fn deferExample() !usize {
    var a: usize = 1;
    {
        defer a = 2;
        a = 1;
    }
    try expectEqual(2, a); // the deferred assignment already ran

    a = 5;
    return a;
}
```

For allocation specifically, the pattern is always "defer the release
immediately after the acquire succeeds":

```zig
const buf = try allocator.alloc(u8, size);
defer allocator.free(buf); // guaranteed to run no matter how this function exits
```

Writing the `defer` on the very next line after the `try` is the convention,
not a style preference — it means there is never a code path between
"allocation succeeded" and "cleanup is registered" where an early return
would leak.

## `errdefer`: cleanup only on the error path

`errdefer` is `defer`'s conditional sibling: the deferred expression only
runs if the enclosing block is exited **via an error return** (an error
propagating out, not any other kind of return/break). This is precisely the
tool for "partially built, then something later failed — undo just this
step," without also undoing it on the success path where the caller now owns
it:

```zig
fn buildBuffer(allocator: std.mem.Allocator, size: usize) ![]u8 {
    const buf = try allocator.alloc(u8, size);
    errdefer allocator.free(buf); // only frees `buf` if something below fails

    try fillBuffer(buf); // if this fails, `buf` is freed and the error propagates
    return buf; // success: errdefer does NOT run, caller now owns `buf`
}
```

If you used plain `defer` here instead of `errdefer`, `buf` would be freed
on the success path too — and the caller would receive a dangling slice.
This is a real, easy-to-make mistake: **`defer allocator.free(x); return x;`
in the same function is a use-after-free bug**, because `defer` runs before
the `return` value is handed to the caller, so the caller receives a pointer
to memory that was just freed. If a function returns the memory it
allocated, that release must be `errdefer`, never plain `defer`.

## `errdefer |err|`: capturing the propagating error

`errdefer` can bind the error value that's propagating, which lets a cleanup
block react differently depending on *which* error is unwinding the stack
(log it, wrap it, attach context) — verified from the 0.16.0 language
reference:

```zig
// test_errdefer_capture.zig — official 0.16.0 langref example
fn captureError(captured: *?anyerror) !void {
    errdefer |err| {
        captured.* = err;
    }
    return error.GeneralFailure;
}
```

Applied to cleanup with diagnostics attached:

```zig
fn openAndValidate(allocator: std.mem.Allocator, path: []const u8) !Config {
    const bytes = try readFile(allocator, path);
    errdefer |err| {
        std.log.err("openAndValidate({s}) failed: {t}", .{ path, err });
        allocator.free(bytes);
    }
    return parseConfig(bytes); // parseConfig taking ownership on success
}
```

## The acquire-then-defer convention

Chain `defer`/`errdefer` immediately after each fallible acquisition, not
batched at the top or bottom of the function. This keeps the release next to
the acquire it corresponds to, so a reviewer (or you, in six months) never
has to cross-reference a separate cleanup block to check that every
`alloc`/`create`/open has a matching release:

```zig
fn processFile(allocator: std.mem.Allocator, path: []const u8) !Result {
    const contents = try readFile(allocator, path);
    defer allocator.free(contents); // always released — this function never
    // returns `contents` itself, only a derived `Result`, so plain `defer` is
    // correct here (contrast with `buildBuffer` above, which does return
    // its allocation and needs `errdefer` instead).

    const parsed = try parse(allocator, contents);
    errdefer parsed.deinit(allocator); // only undo `parsed` if a later step fails

    try validate(parsed);
    return Result{ .parsed = parsed }; // success: `parsed` survives, `contents` doesn't
}
```

## Multi-resource constructors and partial-init unwind

The pattern that most benefits from `errdefer` chaining: a struct with
several independently-allocated fields, where a failure building field 3
must unwind fields 1 and 2 but not touch field 3 (which never successfully
allocated):

```zig
const Session = struct {
    header: []u8,
    body: []u8,
    footer: []u8,
    allocator: std.mem.Allocator,

    pub fn init(allocator: std.mem.Allocator, sizes: [3]usize) !Session {
        const header = try allocator.alloc(u8, sizes[0]);
        errdefer allocator.free(header);

        const body = try allocator.alloc(u8, sizes[1]);
        errdefer allocator.free(body);

        const footer = try allocator.alloc(u8, sizes[2]); // if THIS fails,
        // both `errdefer`s above fire, in LIFO order: body freed, then
        // header freed. `footer` never allocated, so nothing to undo for it.

        return .{
            .header = header,
            .body = body,
            .footer = footer,
            .allocator = allocator,
        };
    }

    pub fn deinit(self: *Session) void {
        self.allocator.free(self.header);
        self.allocator.free(self.body);
        self.allocator.free(self.footer);
    }
};
```

Each `errdefer` only knows about the resource directly above it — that's
correct and sufficient, because LIFO ordering means later `errdefer`s
(registered for later, not-yet-attempted fields) simply never get registered
if an earlier `try` fails first. You don't need a hand-written "undo
everything so far" branch; the language does it by construction.

## `defer` cannot `return`

A `defer` block is a cleanup action, not a control-flow branch — trying to
`return` from inside one is a compile error, verified directly:

```zig
// test_invalid_defer.zig — official 0.16.0 langref example
fn deferInvalidExample() !void {
    defer {
        return error.DeferError; // compile error:
        // "cannot return from defer expression"
    }
    return error.DeferError;
}
```

If cleanup needs to conditionally produce a *different* error or outcome,
that logic belongs in the function body before the `defer`/`errdefer` is
registered, or in a separate helper the defer calls that itself doesn't try
to return out of the deferred scope — `errdefer |err| { ... }` (above) is
usually what people actually want when they reach for "return something from
cleanup."

## `defer` inside loops

`defer` is scoped to its **enclosing block**, and each pass through a
`while`/`for` loop body is its own block — so a `defer` written inside a
loop body runs at the end of *that iteration*, not once at function exit:

```zig
while (iter.next()) |item| {
    const scratch = try allocator.alloc(u8, item.len);
    defer allocator.free(scratch); // freed at the end of THIS iteration,
    // not accumulated until the function returns — safe to loop indefinitely
    // without exhausting memory or file descriptors.
    try process(scratch, item);
}
```

This is worth stating plainly because it surprises people coming from
languages where scope-exit hooks are a whole-function concept: in Zig,
per-iteration cleanup is the default, correct behavior, not something you
have to opt into with an extra nested block.
