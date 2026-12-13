# Secure zeroization: why `@memset` isn't enough, and what is

All disassembly below is real: `otool -tV` (ARM64, `aarch64-macos`) output
from Zig 0.16.0 object files, compiled with `zig build-obj -O <mode>` for
each of the four build modes. The source compiled is reproduced first so you
can regenerate this yourself.

## The setup

```zig
const std = @import("std");

export fn naive_zero_demo(input: u8) u8 {
    var secret: [64]u8 = undefined;
    fill(&secret, input);
    const checksum = sumBytes(&secret);
    @memset(&secret, 0); // nothing reads `secret` after this line
    return checksum;
}

export fn secure_zero_demo(input: u8) u8 {
    var secret: [64]u8 = undefined;
    fill(&secret, input);
    const checksum = sumBytes(&secret);
    std.crypto.secureZero(u8, &secret);
    return checksum;
}

fn fill(buf: []u8, seed: u8) void {
    for (buf, 0..) |*b, i| b.* = seed +% @as(u8, @truncate(i));
}
fn sumBytes(buf: []const u8) u8 {
    var s: u8 = 0;
    for (buf) |b| s +%= b;
    return s;
}
```

Both functions are `export fn` (so the linker can't drop the whole function
as dead code) and both return only the checksum — nothing about `secret`'s
final contents is part of either function's observable output. The only
difference is the zeroing call. `zig build-obj t3_deadstore.zig -O <mode>
-femit-bin=out.o` for each of `Debug`, `ReleaseSafe`, `ReleaseFast`,
`ReleaseSmall`, then `otool -tV out.o`.

## What survives, mode by mode

| Mode | `naive_zero_demo` | `secure_zero_demo` |
|---|---|---|
| **Debug** | Calls a real (unoptimized) memset-to-zero helper | Calls `secureZero`, which itself calls a memset helper |
| **ReleaseSafe** | **No buffer, no loop, no zero store at all** — see below | Full byte-by-byte zeroing of all 64 bytes survives |
| **ReleaseFast** | Identical to `ReleaseSafe` — fully eliminated | Full byte-by-byte zeroing survives |
| **ReleaseSmall** | Buffer kept (not inlined, for code size), but the trailing zero is still gone | Buffer kept, zeroed via 4 vectorized 128-bit stores |

Debug never runs the dead-store-elimination pass at all, so it's not a
useful signal either way — the interesting comparison is the three
optimized modes, where the difference is total.

### `ReleaseSafe`: the naive version doesn't just skip the zero — the whole buffer disappears

```
_t3_deadstore.naive_zero_demo:
stp x29, x30, [sp, #-0x10]!
mov x29, sp
mov w8, #0x3e
mul w8, w0, w8
add w8, w8, w0, lsl #1
sub w8, w8, #0x20
and w0, w8, #0xfe
ldp x29, x30, [sp], #0x10
ret
```

That's the entire compiled function. LLVM proved that `fill()` followed by
`sumBytes()` on this exact pattern reduces to a **closed-form arithmetic
formula on the input byte** — there is no stack allocation for `secret`
beyond the frame-pointer save, no loop, and therefore nothing to zero,
because the 64-byte buffer never exists at runtime in the optimized binary.
This is the sharper version of "the optimizer deletes dead stores": it can
delete the entire computation a dead store was guarding, buffer included,
the instant nothing observable depends on the buffer's *address* — only on
a value derived from it.

`secure_zero_demo` in the same build, by contrast:

```
_secure_zero_demo:
sub sp, sp, #0x50
stp x29, x30, [sp, #0x40]
add x29, sp, #0x40
sturb wzr, [x29, #-0x1]
mov w8, #0x3e
sturb wzr, [x29, #-0x2]
mul w8, w0, w8
...                                    ; (61 more sturb/strb wzr, ...
                                        ;  one per byte of the 64-byte buffer)
strb wzr, [sp]
ldp x29, x30, [sp, #0x40]
add sp, sp, #0x50
ret
```

64 individual byte stores of zero — one per byte of the 64-byte buffer,
confirmed by counting `wzr` (ARM64's zero register) occurrences in the
disassembly directly — interleaved with the checksum arithmetic. The buffer
is real, on the stack, and every byte gets an explicit zero write that the
optimizer left in.

### `ReleaseSmall`: the buffer survives (uninlined), the naive zero still doesn't

```
l_t3_deadstore.naive_zero_demo:
sub sp, sp, #0x50
stp x29, x30, [sp, #0x40]
mov x1, x0
mov x0, sp
bl 0x98        ; call fill(&secret, input)
mov x0, sp
bl 0xa0        ; call sumBytes(&secret)  -- checksum now in w0
and w0, w0, #0xff
ldp x29, x30, [sp, #0x40]
add sp, sp, #0x50
ret
```

`ReleaseSmall` avoids the inlining/algebraic-simplification that ate the
buffer in the other two modes (that would bloat code size), so `fill` and
`sumBytes` stay as real calls against a real stack buffer — and the
trailing `@memset(&secret, 0)` is *still* completely absent: straight from
the `sumBytes` call to `and`/return, no zeroing instruction anywhere.
`secure_zero_demo` in the same build:

```
l_t3_deadstore.secure_zero_demo:
sub sp, sp, #0x50
stp x29, x30, [sp, #0x40]
mov x1, x0
mov x0, sp
bl 0x10                 ; fill
mov x0, sp
bl 0x18                 ; sumBytes -> checksum in w0
movi.2d v0, #0000000000000000
str q0, [sp]             ; 4x 16-byte NEON stores = all 64 bytes, zeroed
str q0, [sp, #0x10]
str q0, [sp, #0x20]
str q0, [sp, #0x30]
and w0, w0, #0xff
ldp x29, x30, [sp, #0x40]
add sp, sp, #0x50
ret
```

Zeroed, just via 4 vectorized stores instead of 64 scalar ones — smaller
code, same guarantee. **The exact instruction encoding LLVM picks for the
zero write varies by mode; whether it picks one at all does not.**

## The API and the mechanism

```zig
/// Sets a slice to zeroes.
/// Prevents the store from being optimized out.
pub fn secureZero(comptime T: type, s: []volatile T) void {
    @memset(s, std.mem.zeroes(T));
}
```

(Confirmed verbatim, `lib/std/crypto.zig`.) The entire mechanism is in the
parameter type: `s: []volatile T`, not `[]T`. A write through a `volatile`
pointer is a side effect the Zig/LLVM optimizer is required to actually
perform, in program order, relative to other volatile/observable
operations — it cannot prove the write is redundant and delete it, no
matter what it can prove about the rest of the function. This is the same
mechanism C/C++ use for memory-mapped I/O registers, repurposed here for
"this store must physically happen."

**Calling it needs no cast.** A plain `[]u8` (or `*[N]u8`, which coerces to
a slice) implicitly coerces to `[]volatile u8` — verified by compiling and
running:

```zig
var secret: [32]u8 = [_]u8{0xAB} ** 32;
std.crypto.secureZero(u8, &secret); // &secret is *[32]u8 -> []u8 -> []volatile u8, no cast
for (secret) |b| if (b != 0) return error.NotZeroed; // passes
```

`std.crypto` also ships a `test secureZero { ... }` block that confirms the
same thing byte-for-byte against a hand-rolled `@memset(&a, 0)` reference
(in Debug, where the naive version hasn't been eliminated yet — which is
itself a small trap: **a test asserting `secureZero` zeroed a buffer will
pass in Debug even if you'd accidentally called plain `@memset` instead**,
because Debug never deletes the naive version. Run this kind of test under
`-O ReleaseFast` at least once, the same rule as `build-modes-zig-lang`
gives for safety-check tests generally.)

## Going the other direction: `@volatileCast`

Zig 0.16.0 also has a builtin for stripping `volatile` back off a pointer
(confirmed present in the compiler's `BuiltinFn.zig` builtin list, alongside
`@ptrCast`/`@constCast`/`@addrSpaceCast`) — the analogue of `@constCast` for
the volatile qualifier, needed if some later code expects a plain `*T`/`[]T`
and you're holding a `*volatile T`/`[]volatile T`. Not needed for the
zeroing pattern above (which only ever adds volatile, never removes it),
but worth knowing it exists if you're threading a volatile buffer through
other APIs.

## Practical patterns

**Always pair with `defer`, on every exit path including errors:**

```zig
fn decryptLicense(gpa: std.mem.Allocator, ciphertext: []const u8) !void {
    var key: [32]u8 = try deriveKey(...);
    defer std.crypto.secureZero(u8, &key);

    var plaintext = try gpa.alloc(u8, ciphertext.len);
    defer gpa.free(plaintext);
    defer std.crypto.secureZero(u8, plaintext); // defers run LIFO: zeroed before freed

    try decrypt(&key, ciphertext, plaintext);
    // ... use plaintext ...
} // key and plaintext are both zeroed here, on every return path, error or not
```

`defer` (not `errdefer`) is correct here — you want the secret wiped whether
the function succeeds or fails, unlike resource cleanup that might only
need to run on the error path.

**Growing a buffer incrementally leaves old copies behind, same problem as
`Vec` in Rust.** If you build a secret with a growing `std.ArrayList(u8)`
(repeated `.append`/`.appendSlice`), every reallocation during growth copies
existing bytes into a fresh, larger allocation and leaves the **old**
allocation's bytes as-is when it's freed by the allocator — `secureZero` on
the final buffer only reaches the buffer's *current* address, not every
address the data ever lived at. Prefer sizing the buffer once
(`try list.ensureTotalCapacityPrecise(gpa, known_len)` or a plain
pre-sized array/slice) over incremental growth for anything secret-shaped.

**`std.mem.doNotOptimizeAway` is a related but different tool.** It exists
in `std.mem` (confirmed, `lib/std/mem.zig`) to stop the optimizer from
proving a *read* or a *computed value* is unused and deleting it —
useful in benchmarks and in tests that want to force a value to "really"
have been computed. It does not zero anything and is not a substitute for
`secureZero`; use it when you need to force evaluation, use `secureZero`
when you need to force a wipe. (It's also the mechanism the constant-time
comparison gotcha in `references/build-time-hash-embedding.md` could
plausibly be related to, though a volatile re-read was what was actually
verified to fix that case.)

**A compiled-in constant is not protected by any of this.** `secureZero`
protects a value that exists at runtime; a key or endpoint written as a
source-level string/byte literal lives in `.rodata` for the entire life of
the process and shows up in `strings your-binary` regardless of what you do
to any runtime copy. That's a string-obfuscation problem, not a zeroing
one — see the `binary-hardening-antitamper-rust-lang` skill's `obfstr`
coverage for the equivalent idea (no direct Zig-native equivalent shipped
in std; you'd write a comptime string-transform yourself).
