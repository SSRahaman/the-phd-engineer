# `try`, every `catch` form, and `if`/`else |err|`

Verified against the Zig 0.16.0 language reference
(`ziglang.org/documentation/0.16.0/#try`, `#catch`), consulted 2026-07-19.

These are the ways to consume an error union (`E!T`) once you have one.
Pick based on one question: *do you want to propagate, substitute, or
branch?* Every fragment below continues the same running example — a
config reader — sharing this setup:

```zig
const std = @import("std");
const log = std.log;

const ConfigError = error{ MissingKey, InvalidPort };

fn parsePort(raw: []const u8) ConfigError!u16 {
    if (raw.len == 0) return error.MissingKey;
    return std.fmt.parseInt(u16, raw, 10) catch return error.InvalidPort;
}

fn listenOn(port: u16) void {
    log.info("listening on {d}", .{port});
}
```

## `try` — propagate, unconditionally

```zig
const number = try parsePort(raw);
```

is defined as being **exactly** equivalent to:

```zig
const number = parsePort(raw) catch |err| return err;
```

That's the whole mechanism — no more, no less. `try expr` evaluates
`expr`; if it's an error, the current function immediately returns that
error (coerced into the current function's error set, per the coercion
rules in `references/error-sets-and-error-unions.md`); otherwise `try`
evaluates to the unwrapped payload. Because it's ordinary sugar for
`catch |err| return err`, it obeys every rule `return` does — including
that it cannot appear inside a `defer`/`errdefer` body (see
`references/defer-and-errdefer-mechanics.md`).

## `catch` — substitute a default value

```zig
const port: u16 = parsePort(raw) catch 8080;
```

The right-hand side of a bare `catch` must be the same type as the
unwrapped payload (or `noreturn`). If producing the fallback needs more
than one expression, combine `catch` with a labeled block:

```zig
const port: u16 = parsePort(raw) catch blk: {
    log.warn("bad port {s}, falling back to default", .{raw});
    break :blk 8080;
};
```

## `catch |err|` — branch on the error, produce a value or divert

Capturing the error opens up the block to either produce a substitute
value or change control flow entirely (`return`, `break`, `continue`):

```zig
const port: u16 = parsePort(raw) catch |err| switch (err) {
    error.MissingKey => 8080,
    error.InvalidPort => return err, // give up, propagate a different way
};
```

## `catch unreachable` — a bet, not a conversion

```zig
// We just validated raw with a regex upstream; this cannot fail.
const port: u16 = parsePort("443") catch unreachable;
```

`unreachable` is `noreturn`, which is exactly the "or `noreturn`" escape
hatch the bare-`catch` type rule allows. Reaching for it means "I am
certain this branch is impossible." If you're wrong, it's
**safety-checked Illegal Behavior**: a safety panic that crashes the
program immediately in Debug/ReleaseSafe, and genuine undefined behavior
(the optimizer may delete the check and assume the success path) in
ReleaseFast/ReleaseSmall. That asymmetry is the entire point — during
development a wrong assumption crashes loudly at the exact call site;
in a stripped release build the compiler is allowed to trust you.

## `if (expr) |val| { ... } else |err| { ... }` — the full branch

This is the error-union analogue of unwrapping an optional with
`if (opt) |v| {...} else {...}`, except the `else` **must** capture the
error — `|err|`, or `|_|` if you're deliberately discarding it. There is
no bare `else {}` form for an error union the way there is for an
optional, because unlike a `None`, an `Err` always carries a value.

```zig
if (parsePort(raw)) |port| {
    listenOn(port);
} else |err| switch (err) {
    error.MissingKey => listenOn(8080),
    error.InvalidPort => |e| {
        log.err("configuration rejected: {s}", .{@errorName(e)});
        return e;
    },
};
```

Reach for this form (rather than `catch |err| switch (err) {...}`) when
the success path itself needs multiple statements — `catch`'s left side
is an expression, so a multi-statement success branch has nowhere to go,
while `if`/`else` gives both arms a full block.

## `catch` is not `orelse` — don't reach for the wrong one

They solve the same *shape* of problem for two different types, and
mixing them up is a common source of "why won't this compile":

| | Works on | Payload-less variant means | Unwrap-or-default operator | Branch-and-capture form |
|---|---|---|---|---|
| **`Option`-shaped** | `?T` (optional) | "absent, no reason given" | `orelse default` | `if (opt) \|v\| {...} else {...}` (no capture in `else` — there's nothing to capture) |
| **`Result`-shaped** | `E!T` (error union) | N/A — every error carries a name | `catch default` | `if (eu) \|v\| {...} else \|err\| {...}` (capture is **mandatory**) |

`?T` has no `try`-equivalent keyword of its own for "propagate"; instead
`?T` composes with `orelse return null` for the same early-exit shape
`try` gives error unions. It reads as "unwrap, or if it's `null`,
propagate that absence to my own caller":

```zig
const Entry = struct { child: ?*Entry, value: u16 };

/// Walks one level down the chain and returns the grandchild's value,
/// or null if any link in the chain is itself missing.
fn grandchildValue(e: *Entry) ?u16 {
    const child = e.child orelse return null; // propagate the absence
    const grandchild = child.child orelse return null; // propagate again
    return grandchild.value;
}
```

Contrast with `try`, which propagates an error union's `Err` the same
way — the two mechanisms are structurally parallel (both are "unwrap or
early-return") but neither substitutes for the other, because `?T` and
`E!T` are different types with different escape hatches.

## Stacking them: `!?T`

A very common real shape is "this can fail for an *operational* reason
(I/O error, corrupt data) **or** succeed while reporting 'not found,'
which is not a failure":

```zig
const LookupError = error{ Io, CorruptEntry };

// Store/rawGet are illustrative stand-ins for "some backing store that can
// fail" — the shape of the signature is what matters here, not the type.
fn lookupSetting(store: *const Store, key: []const u8) LookupError!?[]const u8 {
    const raw_entry = store.rawGet(key) catch |err| return err; // Io / CorruptEntry
    const entry = raw_entry orelse return null; // genuinely absent, not an error
    return entry.value;
}
```

Callers combine `try` (for the error half) with `orelse`/`if |v|` (for
the optional half):

```zig
const value = (try lookupSetting(&store, "PORT")) orelse "8080";
```

Reach for `!?T` whenever "not found" and "failed while looking" are
different outcomes your caller needs to treat differently — collapsing
them into a single error set (e.g. `error{NotFound}`) throws away that
distinction and forces every caller through `catch`/`switch` even for
the everyday "it just wasn't set" case.

## Gotchas

- **`catch`'s default-value side is eager, not lazy, unless you use a
  block.** `parsePort(raw) catch expensiveFallback()` calls
  `expensiveFallback()` at the language level only on the error path —
  `catch`'s right-hand side is a normal expression evaluated only when
  needed, same as the `:` branch of a ternary in other languages, so this
  part is *not* a footgun. What *is* a footgun is forgetting the type
  must match exactly: `catch 8080` fails to compile against a `u16`
  payload with an untyped-int mismatch if `8080` can't coerce (it can
  here, but a `u8` payload with a fallback of `300` would not).
- **`else |_|` throws the error away silently.** That's sometimes correct
  (you've already decided every error means the same fallback behavior),
  but it's indistinguishable at a glance from "I forgot to handle this."
  Prefer `else |err| switch (err) { ... }` even when every arm does the
  same thing, so the error set stays visible in the diff when a new
  member is added later.
- **Zig will not let you ignore an error union silently the way you might
  ignore a return value in C.** Dropping a `!T` on the floor without
  `try`/`catch`/`if` is a compile error, not a warning — this is
  deliberate, not a gap to work around with `_ = ...` unless you've
  actually decided the outcome doesn't matter.
