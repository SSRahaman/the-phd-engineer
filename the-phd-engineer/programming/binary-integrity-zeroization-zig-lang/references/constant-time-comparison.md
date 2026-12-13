# Constant-time comparison: `std.crypto.timing_safe`

Confirmed against `lib/std/crypto/timing_safe.zig` (Zig 0.16.0) and compiled
and run. **Naming note:** older Zig (and the older name this skill's brief
started from) had `std.crypto.utils.timingSafeEql`. In 0.16.0 there is no
`std.crypto.utils` module at all — the functions live in their own module,
`std.crypto.timing_safe`, and dropped the redundant `timingSafe` prefix on
each function name (`timing_safe.eql`, not `timing_safe.timingSafeEql`).

## Why `==`/`std.mem.eql` is unsafe for secrets

`std.mem.eql` (and `==` on arrays) short-circuits: it returns as soon as it
finds a differing byte. If an attacker can measure how long your comparison
takes — a network round-trip, a local timing side channel, a repeated
authentication attempt — a byte-at-a-time short-circuiting compare leaks
*which prefix currently matches*, letting them recover a valid MAC,
password hash, or license signature one byte at a time, entirely without
breaking the underlying cryptography. Every function in `timing_safe`
processes every element regardless of earlier (mis)matches, in a fixed
number of operations for a given length.

## The API

| Function | Signature | Input shape | Use for |
|---|---|---|---|
| `eql` | `fn eql(comptime T: type, a: T, b: T) bool` | **Fixed-size array or `@Vector`**, by value, integer elements | Comparing two hashes/MACs/tags of a known, fixed size |
| `compare` | `fn compare(comptime T: type, a: []const T, b: []const T, endian: Endian) std.math.Order` | Slices, equal length, **unsigned** integer elements | Ordering comparison (`.lt`/`.eq`/`.gt`) treating the bytes as a big integer — e.g. comparing serialized big numbers |
| `add` | `fn add(comptime T: type, a: []const T, b: []const T, result: []T, endian: Endian) bool` | Slices, equal length | Constant-time arbitrary-precision addition; returns whether it overflowed |
| `sub` | `fn sub(comptime T: type, a: []const T, b: []const T, result: []T, endian: Endian) bool` | Slices, equal length | Constant-time arbitrary-precision subtraction; returns whether it underflowed |
| `classify` / `declassify` | `fn classify(ptr: anytype) void` / `fn declassify(ptr: anytype) void` | Any pointer | Valgrind-memcheck-based side-channel detection in tests (see below) — no effect without Valgrind |

**The one gotcha that will bite you first: `eql` takes arrays, not
slices.** This compiles for `[32]u8` values but not for `[]const u8`
slices:

```zig
const a: [32]u8 = hash1;
const b: [32]u8 = hash2;
std.crypto.timing_safe.eql([32]u8, a, b); // OK -- fixed-size arrays, by value
```

```zig
const a: []const u8 = some_slice;
const b: []const u8 = other_slice;
std.crypto.timing_safe.eql([]const u8, a, b); // compile error: only arrays/vectors
```

If your data is naturally a slice with a length known only at runtime, you
have two options: convert to a fixed array once the length is verified
equal to an expected constant (`slice[0..32].*` — this itself panics/is
safety-checked if `slice.len < 32`, so verify length first with an ordinary,
non-secret-dependent check), or use `compare` instead, which is
slice-native (but returns an `Order`, not a `bool` — treat anything other
than `.eq` as "not equal").

## Worked example (compiled and run)

```zig
const std = @import("std");
const Sha256 = std.crypto.hash.sha2.Sha256;

pub fn main() !void {
    var digest1: [Sha256.digest_length]u8 = undefined;
    Sha256.hash("hello world", &digest1, .{});

    // timing_safe.eql (array by value)
    const a: [32]u8 = digest1[0..32].*;
    var b: [32]u8 = digest1[0..32].*;
    std.debug.print("timing_safe.eql equal case: {}\n", .{std.crypto.timing_safe.eql([32]u8, a, b)});
    b[0] ^= 0xFF;
    std.debug.print("timing_safe.eql differ case: {}\n", .{std.crypto.timing_safe.eql([32]u8, a, b)});

    // timing_safe.compare (slices)
    const ord = std.crypto.timing_safe.compare(u8, &a, &digest1, .big);
    std.debug.print("timing_safe.compare a vs digest1: {}\n", .{ord});
}
```

Actual verified output (this exact program, compiled and run with `zig run`):

```
timing_safe.eql equal case: true
timing_safe.eql differ case: false
timing_safe.compare a vs digest1: .eq
```

(`{}` on a plain enum like `std.math.Order` prints Zig's default
`.fieldname` form — no need for `{s}`/`@tagName` just to see which variant
it is, though compare `ord == .eq` directly rather than string-matching in
real code.)

## `classify`/`declassify`: Valgrind-assisted side-channel auditing

A more advanced, niche pair confirmed present in the same module, adapted
from std's own test block for `classify` (`io` below is a `std.Io`, e.g.
`init.io` from `std.process.Init` in real code, `std.testing.io` inside a
test):

```zig
var secret: [32]u8 = undefined;
io.random(&secret);

// Mark input as secret -- Valgrind will now flag any conditional branch or
// memory lookup that depends on these bytes as "uses an uninitialized
// value," even though they're fully initialized; that's Valgrind's
// memcheck vocabulary for "this data influenced control flow."
std.crypto.timing_safe.classify(&secret);

var out: [32]u8 = undefined;
std.crypto.hash.sha3.TurboShake128(null).hash(&secret, &out, .{});

// Output derived from a secret is automatically still "secret" -- but can
// be explicitly declassified once you've decided it's safe to branch on.
std.crypto.timing_safe.declassify(&out);

var res = std.crypto.timing_safe.eql([32]u8, out, secret);
std.crypto.timing_safe.declassify(&res); // must declassify before branching on it
```

With no Valgrind attached, `classify`/`declassify` are no-ops — they cost
nothing in production and exist purely as an instrumented-testing aid. Use
them in a dedicated `zig test` target you run under `valgrind
--track-origins=yes` (or similar) if you want automated detection of
"this branch secretly depends on secret bytes" bugs beyond what code review
catches; day-to-day comparison code doesn't need to call them.

## When to reach for `compare`/`add`/`sub` instead of `eql`

These three are less commonly needed but exist for a reason: implementing
constant-time big-integer-style logic (e.g., comparing two serialized
256-bit numbers for a license expiry check where "greater than" matters,
not just equality, or constant-time incrementing of a counter derived from
secret state) without introducing a data-dependent branch anywhere in the
arithmetic itself. `compare`'s `endian` parameter matters — get it wrong
and you'll compare the bytes in the wrong significance order, silently
producing wrong (but still constant-time!) results; match whatever
endianness your serialization format actually uses.
