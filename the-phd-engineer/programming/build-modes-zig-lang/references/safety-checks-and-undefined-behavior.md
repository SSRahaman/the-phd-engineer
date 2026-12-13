# What safety-off actually removes, and why it's UB, not just "unchecked"

Every transcript in this file is real output from compiling and running small
programs against the installed **Zig 0.16.0** (`aarch64-macos`, LLVM backend).
Source files are included in full so you can reproduce them. Table of contents:

1. [The core distinction](#the-core-distinction)
2. [Index out of bounds](#1-index-out-of-bounds)
3. [Integer overflow](#2-integer-overflow)
4. [Null / optional unwrap](#3-null--optional-unwrap)
5. [`unreachable`](#4-unreachable)
6. [Division by zero](#5-division-by-zero)
7. [The `@intCast` exception, and `@truncate`](#6-the-intcast-exception-and-truncate)
8. [Why `unreachable`'s result proves this is a compiler assumption, not a skipped branch](#why-this-is-an-optimizer-assumption-not-a-skipped-branch)
9. [Binary size across the four modes](#binary-size-across-the-four-modes)
10. [Related compiler flags](#related-compiler-flags)

## The core distinction

`Debug` and `ReleaseSafe` insert a runtime check before every operation in this
table; if the check fails, they call the panic handler, which prints a message, a
stack trace, and aborts (`SIGABRT`, exit 134 on macOS/Linux). `ReleaseFast` and
`ReleaseSmall` **do not insert the check at all** for most of these operations — and
per the [Zig overview](https://ziglang.org/learn/overview/) and language reference,
the *language* defines the guarded condition as undefined behavior in that case, not
merely "does something implementation-defined." Practically: the optimizer is allowed
to assume the condition is false everywhere, including in code that runs *before* the
operation, if that assumption lets it simplify something. This is exactly the pattern
the source research plan flags: *"Undefined behavior in Zig is uniquely weaponized as
an optimization heuristic in ReleaseFast and ReleaseSmall modes. The compiler assumes
certain safety conditions... are inherently met, thereby stripping away the branching
logic of safety checks."*

## 1. Index out of bounds

```zig
const std = @import("std");
pub fn main() !void {
    const arr = [_]i32{ 10, 20, 30 };
    var index: usize = 3; // one past the end (valid indices: 0..2)
    std.mem.doNotOptimizeAway(index);
    index = 3;
    const value = arr[index];
    std.debug.print("value = {d}\n", .{value});
}
```

| Mode | Output | Exit |
|---|---|---|
| `Debug` | `thread ... panic: index out of bounds: index 3, len 3` + full source-annotated stack trace | 134 (SIGABRT) |
| `ReleaseSafe` | same panic message, stack trace without inlined source snippet | 134 |
| `ReleaseFast` | `value = 0` | 0 |
| `ReleaseSmall` | `value = 16829768` | 0 |

Both release-fast builds ran to completion and printed a number — no crash, no
warning. The two numbers differ because they're **not** a defined "return zero on
OOB" fallback; they're whatever bytes happened to sit in the memory `arr[3]`
resolves to on that build's stack layout. In a real program that's the mechanism
behind out-of-bounds read info leaks and (when the index is used for a write instead)
stack/heap corruption.

## 2. Integer overflow

```zig
const std = @import("std");
pub fn main() !void {
    var a: u8 = 250;
    var b: u8 = 10;
    std.mem.doNotOptimizeAway(a); a = 250;
    std.mem.doNotOptimizeAway(b); b = 10;
    const sum = a + b; // 260 overflows u8 (max 255)
    std.debug.print("sum = {d}\n", .{sum});
}
```

| Mode | Output | Exit |
|---|---|---|
| `Debug` | `panic: integer overflow` + stack trace | 134 |
| `ReleaseSafe` | `panic: integer overflow` + stack trace | 134 |
| `ReleaseFast` | `sum = 4` | 0 |
| `ReleaseSmall` | `sum = 4` | 0 |

`4` is `260 mod 256` — plain two's-complement wraparound, because with the check
removed the plain machine `add` instruction runs. **Do not treat that wraparound as
guaranteed**, even though it looked clean here: the language specifies overflow as
undefined behavior regardless of what one build happens to produce, and the optimizer
is free to exploit the "this never overflows" assumption elsewhere (e.g. eliminating
a subsequent `if (sum < a)` overflow-detection idiom, since it can assume that branch
is always false). If you want defined wraparound on purpose, use the explicit
wrapping operators (`+%`, `-%`, `*%`) or `std.math.add`/a checked-arithmetic helper —
don't rely on plain `+` "happening" to wrap in unsafe modes.

## 3. Null / optional unwrap

```zig
const std = @import("std");
pub fn main() !void {
    var maybe: ?i32 = null;
    std.mem.doNotOptimizeAway(&maybe);
    const value = maybe.?; // unwrap null
    std.debug.print("value = {d}\n", .{value});
}
```

| Mode | Output | Exit |
|---|---|---|
| `Debug` | `panic: attempt to use null value` + stack trace | 134 |
| `ReleaseSafe` | same panic message + stack trace | 134 |
| `ReleaseFast` | `value = 0` | 0 |
| `ReleaseSmall` | `value = 0` | 0 |

Unsafe-mode `.?` on a `null` optional just reinterprets the optional's payload bits as
if they were valid — there is no payload, so you get whatever bit pattern the
optional's storage happens to hold.

## 4. `unreachable`

```zig
const std = @import("std");
fn classify(x: i32) i32 {
    if (x > 0) return 1;
    if (x < 0) return -1;
    unreachable; // caller promises x is never 0
}
pub fn main() !void {
    var x: i32 = 0;
    std.mem.doNotOptimizeAway(x); x = 0;
    const r = classify(x);
    std.debug.print("r = {d}\n", .{r});
}
```

| Mode | Output | Exit |
|---|---|---|
| `Debug` | `panic: reached unreachable code` + stack trace | 134 |
| `ReleaseSafe` | same panic message + stack trace | 134 |
| `ReleaseFast` | `r = -1` | 0 |
| `ReleaseSmall` | `r = -1` | 0 |

`x == 0` violates the promise, and `classify` was called with it anyway. In the
unsafe modes the compiler took the `unreachable` at face value — see
[below](#why-this-is-an-optimizer-assumption-not-a-skipped-branch) for why `-1`
specifically comes out.

## 5. Division by zero

```zig
const std = @import("std");
pub fn main() !void {
    var a: i32 = 10;
    var b: i32 = 0;
    std.mem.doNotOptimizeAway(a); a = 10;
    std.mem.doNotOptimizeAway(b); b = 0;
    const q = @divTrunc(a, b);
    std.debug.print("q = {d}\n", .{q});
}
```

| Mode | Output | Exit |
|---|---|---|
| `Debug` | `panic: division by zero` + stack trace | 134 |
| `ReleaseSafe` | same panic message + stack trace | 134 |
| `ReleaseFast` | `q = 0` | 0 |
| `ReleaseSmall` | `q = 38817116` (uninitialized garbage) | 0 |

**Architecture caveat:** on aarch64 (this test machine), the ARM64 `sdiv`/`udiv`
instructions are defined by the ISA to return `0` for a zero divisor instead of
faulting — that's *why* `ReleaseFast` produced a clean `0` rather than crashing. x86-64
hardware division traps unconditionally at the instruction level (`#DE`), so unchecked
integer division by zero compiled for x86-64 may behave differently (crash rather
than return a value) even though Zig's language-level classification of "safety-off
division by zero" as undefined behavior is the same on both. Don't port an assumption
about "safety off means division-by-zero returns 0" across targets — verify per
architecture if it matters, or better, don't let it matter by keeping this checked.

## 6. The `@intCast` exception, and `@truncate`

```zig
const std = @import("std");
pub fn main() !void {
    var big: i32 = 300;
    std.mem.doNotOptimizeAway(big); big = 300;
    const small: u8 = @intCast(big); // 300 doesn't fit in u8 (max 255)
    std.debug.print("small = {d}\n", .{small});
}
```

| Mode | Output | Exit |
|---|---|---|
| `Debug` | `panic: integer does not fit in destination type` + stack trace | 134 |
| `ReleaseSafe` | same panic message + stack trace | 134 |
| `ReleaseFast` | **no output at all** | 133 (SIGTRAP) |
| `ReleaseSmall` | **no output at all** | 133 (SIGTRAP) |

This is the one operation in this file where `ReleaseFast`/`ReleaseSmall` did **not**
silently produce a wrong value — the process received `SIGTRAP` before the `print`
call ever ran. Disassembling the `ReleaseFast` binary (`zig build-exe intcast.zig -O
ReleaseFast -femit-asm=out.s`) shows a `brk #0x1` (ARM64 breakpoint/trap instruction)
at the cast site. `@intCast` is documented as a *safety-checked* narrowing
conversion — "will crash if the value cannot fit" — and empirically it keeps that
guarantee even with safety off on this build. If you want the genuinely free,
always-unchecked narrowing conversion (silently keep the low bits, in every mode, no
possible trap), use `@truncate` instead:

```zig
const small: u8 = @truncate(big); // 300 & 0xFF = 44, in every mode, no check ever
```

**Takeaway:** do not assume the entire safety-check family degrades uniformly once you
flip to an unsafe mode. `@intCast` behaving like a checked operation even in
`ReleaseFast` was verified here on the LLVM backend for 0.16.0 — treat it as a
documented safety net (and a reason to prefer `@intCast` over `@truncate` unless you
specifically want silent wraparound), not as a universal guarantee across every Zig
version or backend. If this exact behavior matters for a security decision, re-verify
it against the version and target you actually ship.

## Why this is an optimizer assumption, not a skipped branch

The `unreachable` example is the clearest illustration. Source:

```zig
fn classify(x: i32) i32 {
    if (x > 0) return 1;
    if (x < 0) return -1;
    unreachable;
}
```

With safety on, this compiles to three real branches, the third being a call into the
panic handler. With safety off, the compiler treats "control reaches the
`unreachable` statement" as a proven-impossible event — which means, by contraposition,
it can treat **"if control is here, `x <= 0` and `x >= 0`, so `x < 0` must be true"**
as an available fact for the *second* `if` as well, or simplify the whole function
down to fewer comparisons than you wrote, depending on what the optimizer finds
profitable. The `-1` in the table isn't "the third branch's return value happened to
still be there" in any simple sense — it's a consequence of code the optimizer
regenerated under the assumption that the `unreachable` path is truly dead. This is
the general shape of every case in this file: safety off doesn't mean "the same code,
minus one check" — it means the compiler re-derives the function under a stronger set
of assumptions than your actual runtime inputs satisfy, and the result is whatever
falls out of that, not a well-defined fallback.

## Binary size across the four modes

Measured on a tiny (~10 line) program, this machine, this compiler — **illustrative
of relative ordering, not universal absolute numbers**:

| Mode | Unstripped | Stripped (`strip -x` post-process) |
|---|---|---|
| `Debug` | 1,873,296 bytes | 1,508,600 bytes |
| `ReleaseSafe` | 453,528 bytes | 385,584 bytes |
| `ReleaseFast` | 377,640 bytes | 335,872 bytes |
| `ReleaseSmall` | 147,464 bytes | 137,504 bytes |

Relative ordering (`Debug` ≫ `ReleaseSafe` > `ReleaseFast` > `ReleaseSmall`) is the
reliable takeaway; absolute bytes scale with how much of `std` and which backend
features a real program pulls in. See
`references/releasesmall-embedded-and-firmware.md` for why compiling with `-fstrip`
beats post-hoc stripping, and for `ReleaseFast`'s (surprising) non-default stripping
behavior.

## Related compiler flags

From `zig build-exe --help` (0.16.0), flags that interact directly with this topic:

```text
  -fformatted-panics        Enable formatted safety panics
  -fno-formatted-panics     Disable formatted safety panics
  -fsanitize-c[=mode]       Enable C undefined behavior detection in unsafe builds
  -fno-sanitize-c           Disable C undefined behavior detection in safe builds
  -fstrip                   Omit debug symbols
  -fno-strip                Keep debug symbols
```

`-fsanitize-c` is about UB in C code reached via `@cImport`/`zig cc`, not Zig's own
safety checks — it defaults on in "safe" builds and off in "unsafe" ones, mirroring
the same safety/speed split this whole file describes, but scoped to interop C.
`-fformatted-panics` controls whether a safety panic prints the rich, source-annotated
message shown throughout this file, or a bare trap — see
`references/releasesmall-embedded-and-firmware.md` for why you'd disable it on a
size-constrained target.
