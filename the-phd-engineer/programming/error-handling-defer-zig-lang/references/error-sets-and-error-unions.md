# Error sets and error unions

Verified against the Zig 0.16.0 language reference
(`ziglang.org/documentation/0.16.0/#Errors`), consulted 2026-07-19. This is
the vocabulary everything else in this skill is built from.

## An error set is closer to an enum than an exception type

```zig
const ConfigError = error{
    MissingKey,
    InvalidPort,
    ValueTooLong,
};
```

Each error *name* — not each error set — gets assigned a small unsigned
integer, unique across the **entire compilation** (every file, every
package). Declare the same name in two different sets and they share the
same integer; the compiler treats `error.MissingKey` as one value no
matter how many sets mention it. The backing integer type defaults to
`u16` and only widens if you pass `--error-limit <num>` on the command
line and exceed the default range — you will not typically touch this,
but it explains why `@errorFromInt`/`@intFromError` are typed
`@Int(.unsigned, @bitSizeOf(anyerror))` rather than a fixed `u16` (see
`references/switch-inferred-sets-and-builtins.md`).

There's a shortcut for a one-off error you don't want to name a set for:

```zig
// Shorthand:
return error.MissingKey;

// Exactly equivalent to:
return (error{MissingKey}).MissingKey;
```

This single-value-set shorthand is what makes **inferred error sets**
pleasant to write — see `references/switch-inferred-sets-and-builtins.md`.

## Coercion is one-directional

You can coerce an error from a narrower set into a wider one implicitly,
because every value in the narrow set is guaranteed to exist in the wide
one:

```zig
const AllocationError = error{OutOfMemory};
const ConfigError = error{ MissingKey, InvalidPort, OutOfMemory };

fn widen(e: AllocationError) ConfigError {
    return e; // OK: {OutOfMemory} is a subset of ConfigError
}
```

The reverse does not compile. `ConfigError` might carry `MissingKey`,
which `AllocationError` has no member for, so the compiler refuses to
guess:

```zig
fn narrow(e: ConfigError) AllocationError {
    return e; // error: expected type 'error{OutOfMemory}',
              //        found 'error{InvalidPort,MissingKey,OutOfMemory}'
}
```

To go the other way on purpose — "I know this value is actually a member
of the smaller set, trust me" — reach for `@errorCast`, which inserts a
**safety-checked** runtime assertion instead of a silent guess (panics in
Debug/ReleaseSafe if you're wrong; undefined behavior in
ReleaseFast/ReleaseSmall). Full signature in
`references/switch-inferred-sets-and-builtins.md`.

## `anyerror`: the global set, and why to avoid it by default

`anyerror` is the union of every error set that exists anywhere in the
current compilation. Any error set coerces into it implicitly (it's the
widest possible superset), which makes it tempting as a universal return
type. Resist that by default, for two concrete reasons the language
reference calls out:

1. **Exhaustiveness disappears.** A `switch` over a closed set you wrote
   yourself can omit `else` once every member is handled — the compiler
   proves it for you (see `references/switch-inferred-sets-and-builtins.md`).
   A `switch` over `anyerror` can never do that; there is always a
   theoretical member you haven't listed, forever.
2. **Documentation and tooling degrade.** Generated docs, editor
   hovers, and "did you forget to handle X" compile errors all depend on
   the compiler actually knowing the possible set. `anyerror` throws that
   information away at the function boundary.

`anyerror` is the right call at true sinks — `pub fn main() !void`, a
generic `logError(err: anyerror) void`, an FFI trampoline that just needs
to report *that* something failed. See "The decision, compressed" table
in `SKILL.md`.

## The error union type: `E!T` and reflection

`!` is a binary type operator: `ErrorSet ! Payload` produces a new type
that is either a payload of type `Payload` or one member of `ErrorSet`.
When you elide the left side (`!T`), the compiler infers the error set —
covered in depth in `references/switch-inferred-sets-and-builtins.md`.

```zig
const std = @import("std");

const ConfigError = error{ MissingKey, InvalidPort };

fn parsePort(raw: []const u8) ConfigError!u16 {
    if (raw.len == 0) return error.MissingKey;
    return std.fmt.parseInt(u16, raw, 10) catch return error.InvalidPort;
}
```

`@TypeOf(...)` plus `@typeInfo` lets you pull the two halves back apart at
comptime — useful when writing generic code that wraps arbitrary fallible
functions:

```zig
test "error union reflection" {
    const T = ConfigError!u16;
    try comptime std.testing.expectEqual(u16, @typeInfo(T).error_union.payload);
    try comptime std.testing.expectEqual(ConfigError, @typeInfo(T).error_union.error_set);
}
```

## Merging sets with `||`

`A || B` produces the union of two error sets. It is how you compose
error vocabularies from independent subsystems into one closed set at
the point they meet, instead of collapsing to `anyerror`:

```zig
const MemoryBackendError = error{ KeyNotFound, CorruptEntry };
const DiskBackendError = error{ KeyNotFound, Io, DiskFull };

// Doc comments on the left-hand side win on a name collision (both
// declare KeyNotFound; the merged set keeps MemoryBackendError's).
pub const CacheError = MemoryBackendError || DiskBackendError;
// == error{ CorruptEntry, DiskFull, Io, KeyNotFound }

// diskGet/memoryGet are illustrative stand-ins for each backend's own
// fallible lookup — the point is the two narrower error sets both
// coerce into the merged CacheError at this seam.
pub fn get(use_disk: bool, key: []const u8) CacheError![]const u8 {
    if (use_disk) {
        return diskGet(key); // DiskBackendError coerces into CacheError
    }
    return memoryGet(key); // MemoryBackendError coerces into CacheError
}
```

This is the same trick `std` uses internally to compose e.g. per-OS
file-open error sets into one public error union — merge at the seam
where two subsystems meet, keep the result closed, and callers still get
an exhaustive `switch`.

## Gotchas

- **A wider return type than necessary silently widens every caller's
  contract.** If `parsePort` above returned `anyerror!u16` "just in
  case," every function that calls it either has to also return
  `anyerror!...` or explicitly narrow with `@errorCast`. Keep sets as
  tight as the real call graph, and widen deliberately at merge points
  with `||`, not by reaching for `anyerror`.
- **`error.Foo` typos are a real failure mode.** Because the single-value
  shorthand silently creates a one-member set on the spot, a typo'd error
  name (`error.MissingKye`) does not fail until it's coerced into a
  concrete set that lacks that member — sometimes several functions away
  from where you wrote it. The compile error will point at the coercion
  site, not the typo.
- **`anyerror!T` and a genuinely inferred `!T` look identical at a call
  site but are not the same type.** `anyerror!T` is a fixed, wide,
  concrete type; inferred `!T` is a distinct, function-specific type
  computed by the compiler. See
  `references/switch-inferred-sets-and-builtins.md` for what that
  distinction costs you.
