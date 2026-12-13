# `ReleaseSmall` for embedded and firmware

`ReleaseSmall` is `-O`'s "safety off, optimize for size" mode — per `zig build-exe
--help`: *"Optimize for small binary, safety off."* It's the right default for
payload-size-constrained targets (microcontroller flash, bootloaders, WASM shipped
over a network) where `ReleaseSafe`'s retained safety branches and `ReleaseFast`'s
speed-oriented inlining both cost bytes you don't have. Everything below was verified
against Zig 0.16.0.

## Auto-strip behavior differs by mode (verified)

`ReleaseSmall` strips debug symbols **by default** — passing `-fstrip` explicitly
produces an identical-size binary to omitting it:

```text
$ zig build-exe sizedemo.zig -O ReleaseSmall -femit-bin=a
$ zig build-exe sizedemo.zig -O ReleaseSmall -fstrip -femit-bin=b
$ ls -la a b
-rwxr-xr-x  147464  a
-rwxr-xr-x  147464  b        # identical -- ReleaseSmall already strips
```

`ReleaseFast` does **not** auto-strip — this is easy to assume incorrectly since both
modes have safety off:

```text
$ zig build-exe sizedemo.zig -O ReleaseFast -fno-strip -femit-bin=c
$ zig build-exe sizedemo.zig -O ReleaseFast -fstrip -femit-bin=d
$ ls -la c d
-rwxr-xr-x  377640  c
-rwxr-xr-x  189040  d        # explicit -fstrip roughly halved this binary
```

If you ever want a small `ReleaseFast` artifact (fast code, but you still don't want
to ship debug symbols), pass `-fstrip` explicitly — don't assume any Release mode
implies it.

Compiling with `-fstrip` also beats a post-hoc `strip` pass. On the same tiny
program, `strip -x` (removing local symbols only, after the fact) got a `Debug`
binary from 1,873,296 down to 1,508,600 bytes; compiling with `-O Debug -fstrip`
directly got it to 778,824 bytes — the compiler's own `-fstrip` omits debug-info
generation at the source, which a post-hoc symbol strip can't undo after the fact.
Prefer the compile-time flag.

## Panics lose their stack trace, even if you force safety back on

`ReleaseSmall` compiles out the stack-unwinding machinery that produces a source-
annotated trace. A panic still *fires* correctly (verified: forcing safety back on
with `@setRuntimeSafety(true)` inside a `ReleaseSmall` build — see
`references/set-runtime-safety-scoped-control.md` — still aborts on an out-of-bounds
access), but you get:

```text
thread ... panic: index out of bounds: index 3, len 3
Cannot print stack trace: stack tracing is disabled
```

instead of the file/line-annotated trace `Debug`/`ReleaseSafe` print. Don't plan
field-triage around a stack trace you won't have on a `ReleaseSmall` deployment.
Options if you need diagnostics from a size-constrained target in production:

- A custom panic handler that logs to whatever channel the device has (UART, a flash
  ring buffer, an error LED code) — see below.
- `-fno-formatted-panics` (see next section) trades even the panic *message* for a
  smaller binary if you truly cannot spare the string-formatting code; you'd typically
  only do this on the most constrained targets, after a custom panic handler is
  already in place to record *something*.

## Custom panic handlers for freestanding targets

There's no OS to catch `SIGABRT` and print to `stderr` on a freestanding target — you
must supply your own panic handler. Zig's root-source-file convention (from
`lib/std/builtin.zig`'s `pub const panic: type = ...` logic): if your root file
declares `pub const panic = <namespace>`, that namespace's `call` function (plus a set
of specific-check functions) replaces the default handler entirely.

The **minimal** built-in option, `std.debug.no_panic` (from
`lib/std/debug/no_panic.zig`), implements every check as a bare `@trap()` — its own
doc comment: *"It emits as little code as possible, for testing purposes."* Every
distinct safety-check kind Zig 0.16.0 recognizes shows up as one function in this
namespace, which doubles as the canonical list of check kinds the compiler can emit a
call to: `call`, `sentinelMismatch`, `unwrapError`, `outOfBounds`,
`startGreaterThanEnd`, `inactiveUnionField`, `sliceCastLenRemainder`,
`reachedUnreachable`, `unwrapNull`, `castToNull`, `incorrectAlignment`,
`invalidErrorCode`, `integerOutOfBounds`, `integerOverflow`, `shlOverflow`,
`shrOverflow`, `divideByZero`, `exactDivisionRemainder`, `integerPartOutOfBounds`,
`corruptSwitch`, `shiftRhsTooBig`, `invalidEnumValue`, `forLenMismatch`,
`copyLenMismatch`, `memcpyAlias`, `noreturnReturned`.

```zig
// root source file (e.g. src/main.zig) -- absolute minimum code size, every
// safety violation just traps with no message. Good for a first bring-up or
// the most flash-constrained target.
const std = @import("std");
pub const panic = std.debug.no_panic;
```

For a real firmware build you almost always want *some* diagnostic instead of a bare
trap. `std.debug.FullPanic` wraps a single function matching `defaultPanic`'s
signature and reuses the formatted-message machinery for every check kind, so you
only implement one function:

```zig
// root source file
const std = @import("std");

fn uartPanic(msg: []const u8, ret_addr: ?usize) noreturn {
    _ = ret_addr;
    uart.writeAll("PANIC: ");
    uart.writeAll(msg);
    uart.writeAll("\r\n");
    while (true) {} // halt -- there's nowhere to unwind to on bare metal
}

pub const panic = std.debug.FullPanic(uartPanic);
```

`FullPanic`'s doc comment states the contract directly: *"A fully-featured panic
handler namespace which lowers all panics to calls to `panicFn`... The signature of
`panicFn` should match that of `defaultPanic`."* This gets you the real message
("index out of bounds: index 3, len 3", etc.) routed to your own I/O, without pulling
in the full stack-unwinder `Debug`/`ReleaseSafe` use on a hosted OS.

## Other size levers

From `zig build-exe --help` (0.16.0), flags that compound with `ReleaseSmall`:

```text
  -fsingle-threaded         Code assumes there is only one thread
  -fno-single-threaded      Code may not assume there is only one thread
  -fstrip                   Omit debug symbols (default under ReleaseSmall)
  -fformatted-panics        Enable formatted safety panics
  -fno-formatted-panics     Disable formatted safety panics
```

- **`-fsingle-threaded`** removes atomic/thread-safety overhead for targets that
  genuinely have one core and no RTOS threading — common on small MCUs. Don't pass it
  if your firmware uses interrupts that touch shared state the way a second thread
  would; that's a real race, not a saved instruction.
- **`-fno-formatted-panics`** drops the string-formatting/printing code paths behind
  every panic message, in exchange for a smaller binary and a plainer failure (closer
  to what `std.debug.no_panic`'s bare `@trap()` gives you, but keeping your own panic
  function's control flow). Reach for this only after a custom panic handler is
  already recording something else useful (an error code over UART, a bit pattern in
  a status register) — don't end up with neither a message nor another diagnostic
  channel.

## Targeting freestanding

`zig targets` (0.16.0) confirms `freestanding` as a valid OS and `thumb`/`thumbeb`,
`riscv32`/`riscv32be`, and `avr` among the supported architectures, alongside `eabi`/
`eabihf`/`none` ABIs — e.g. `-target thumb-freestanding-eabi` or `-target
riscv32-freestanding-none` are real, valid triples on this compiler. Combine with
`-O ReleaseSmall` for the smallest safety-off firmware image:

```bash
zig build-exe firmware.zig -target thumb-freestanding-eabi -O ReleaseSmall -mcpu=cortex_m4
```

Verify the exact `-mcpu` value for your chip against `zig targets` on your installed
version before relying on it — CPU model identifiers are per-architecture and this
skill did not exhaustively verify every `-mcpu` spelling. For the full cross-target
build matrix, target-triple syntax, and glibc/musl floor pinning, see the sibling
`cross-compilation-zig-lang` skill in this collection.

## When `ReleaseSmall` is the wrong call

If the firmware target still has enough flash/RAM headroom and talks to the outside
world (a network stack, a USB descriptor parser, anything untrusted-input-shaped),
the same guidance from `references/shipping-releasesafe-for-untrusted-input.md`
applies regardless of target class: prefer `ReleaseSafe` for that parsing surface, and
reach for `ReleaseSmall` on the rest of the image, or scope a `@setRuntimeSafety(true)`
override around the untrusted-input entry point if the whole image must be
`ReleaseSmall` for space reasons. A remotely triggerable memory-corruption bug is a
worse outcome on a device you can't easily patch than a few extra kilobytes of flash.
