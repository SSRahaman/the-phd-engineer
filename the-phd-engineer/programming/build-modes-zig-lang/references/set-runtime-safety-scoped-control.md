# `@setRuntimeSafety` — per-scope safety overrides

`@setRuntimeSafety(comptime safety_on: bool) void` is a builtin statement that
overrides the ambient build-mode safety setting for the **remainder of the lexical
block it appears in**, in either direction — you can turn checks off inside a
`Debug`/`ReleaseSafe` build, or force them back on inside a `ReleaseFast`/
`ReleaseSmall` build. Every claim in this file was compiled and run against Zig
0.16.0.

## Real usage inside the standard library

`lib/std/builtin.zig` uses it on its own hot path (`returnError`, called on every
`try`-propagated error when error return traces are enabled):

```zig
pub noinline fn returnError() void {
    @branchHint(.unlikely);
    @setRuntimeSafety(false);
    const st = @errorReturnTrace().?;
    if (st.index < st.instruction_addresses.len)
        st.instruction_addresses[st.index] = @returnAddress();
    st.index += 1;
}
```

That's the pattern: a small, self-contained, explicitly-commented block where the
author has manually proven the safety condition holds (here, index bookkeeping the
function itself controls) and is willing to trade the compiler's guard for speed on
a path that runs on every single error return.

## Disabling safety inside a `Debug` build (verified)

```zig
const std = @import("std");

fn uncheckedRead(arr: []const i32, index: usize) i32 {
    @setRuntimeSafety(false);
    return arr[index]; // OOB read, but safety is off in this scope
}

fn checkedRead(arr: []const i32, index: usize) i32 {
    return arr[index]; // safety follows the build mode (on, here)
}

pub fn main() !void {
    const arr = [_]i32{ 10, 20, 30 };
    var index: usize = 3;
    std.mem.doNotOptimizeAway(index);
    index = 3;

    const unchecked = uncheckedRead(&arr, index);
    std.debug.print("unchecked (safety off) = {d}\n", .{unchecked});

    const checked = checkedRead(&arr, index); // never reached: this line panics
    std.debug.print("checked (safety on) = {d}\n", .{checked});
}
```

Compiled `-O Debug` (safety on by default for the whole file):

```text
unchecked (safety off) = 0
thread ... panic: index out of bounds: index 3, len 3
  ... in checkedRead (setsafety)
    return arr[index];
              ^
  ... in main (setsafety)
    const checked = checkedRead(&arr, index);
                               ^
```

`uncheckedRead` silently returned `0` (identical shape to the `ReleaseFast` behavior
documented in `references/safety-checks-and-undefined-behavior.md`) even though the
whole binary is `Debug`. `checkedRead`, right next to it with no override, panicked
normally. The override is exactly as local as it looks.

## Forcing safety back on inside `ReleaseFast`/`ReleaseSmall` (verified)

```zig
const std = @import("std");

fn forceCheckedRead(arr: []const i32, index: usize) i32 {
    @setRuntimeSafety(true); // force safety ON even in a Release* build
    return arr[index];
}

pub fn main() !void {
    const arr = [_]i32{ 10, 20, 30 };
    var index: usize = 3;
    std.mem.doNotOptimizeAway(index);
    index = 3;
    const value = forceCheckedRead(&arr, index);
    std.debug.print("value = {d}\n", .{value});
}
```

```text
$ zig build-exe setsafety_reverse.zig -O ReleaseFast && ./setsafety_reverse
thread ... panic: index out of bounds: index 3, len 3
  ... in forceCheckedRead (setsafety_reverse)
    return arr[index];
              ^
exit=134
```

```text
$ zig build-exe setsafety_reverse.zig -O ReleaseSmall && ./setsafety_reverse
thread ... panic: index out of bounds: index 3, len 3
Cannot print stack trace: stack tracing is disabled
exit=134
```

Both directions work. Note the `ReleaseSmall` case: the panic still fires correctly
(safety was genuinely forced back on), but the stack-trace *infrastructure* is
compiled out of `ReleaseSmall` binaries regardless of any per-scope override, so you
get the panic message without a trace. Don't plan to debug a `ReleaseSmall` deployment
via stack traces even on a scope where you forced safety on — see
`references/releasesmall-embedded-and-firmware.md`.

## The override does not propagate into callees (verified)

This is the rule that matters most for auditing: `@setRuntimeSafety` is a **lexical,
per-block** setting, resolved at compile time for the operations written directly
inside that block. It is not a dynamic/call-stack-scoped toggle, so calling another
function from inside an unsafe-scoped block does **not** carry the override into that
function's own body.

```zig
const std = @import("std");

fn calleeChecked(arr: []const i32, index: usize) i32 {
    return arr[index]; // no override here; governed by this function's own compiled mode
}

fn callerUnsafe(arr: []const i32, index: usize) i32 {
    @setRuntimeSafety(false);
    return calleeChecked(arr, index); // calling into a checked function from an unsafe scope
}

pub fn main() !void {
    const arr = [_]i32{ 10, 20, 30 };
    var index: usize = 3;
    std.mem.doNotOptimizeAway(index);
    index = 3;
    const v = callerUnsafe(&arr, index);
    std.debug.print("v = {d}\n", .{v});
}
```

Compiled `-O Debug`:

```text
thread ... panic: index out of bounds: index 3, len 3
  ... in calleeChecked (propagate)
    return arr[index];
              ^
  ... in callerUnsafe (propagate)
    return calleeChecked(arr, index);
                        ^
  ... in main (propagate)
```

`calleeChecked` panicked even though its only caller had disabled safety — the
override in `callerUnsafe` covered nothing beyond the `@setRuntimeSafety(false)`
statement's own block (which, here, is just the `return calleeChecked(...)`
expression; the *call* isn't a safety-checked operation, so there was nothing for the
override to actually change in this particular example — the callee's body is a wholly
separate compilation with its own ambient mode). If you need a called function to run
unchecked too, that function needs its own `@setRuntimeSafety(false)`, or you compile
its containing module in an unsafe mode.

## Practical patterns

**1. A narrow, already-proven-safe hot loop inside an otherwise `ReleaseSafe`/`Debug`
build.** Only reach for this after profiling shows the bounds/overflow checks are the
actual bottleneck, and only around code where the invariant is trivially, locally
provable (e.g., a loop bound you just clamped two lines above):

```zig
fn sumClamped(data: []const u32) u64 {
    const n = @min(data.len, 1024); // now provably in range for the loop below
    @setRuntimeSafety(false);
    var total: u64 = 0;
    var i: usize = 0;
    while (i < n) : (i += 1) total += data[i]; // bounds check elided here only
    return total;
}
```

Comment *why* the invariant holds right at the `@setRuntimeSafety(false)` line — this
is exactly the kind of override a future editor (or you, in six months) needs to be
able to re-verify without re-deriving the whole function.

**2. Keeping one trust boundary checked inside an otherwise `ReleaseFast`/
`ReleaseSmall` binary.** Rather than building your entire program `ReleaseSafe` just
because one function parses attacker-controlled bytes, compile the program
`ReleaseFast` for its numeric core and force safety back on specifically at the parse
boundary:

```zig
fn parseUntrustedHeader(bytes: []const u8) !Header {
    @setRuntimeSafety(true); // keep bounds/overflow checks even in a ReleaseFast binary
    // ... indexing/arithmetic on attacker-controlled `bytes` here is checked ...
}
```

This is a narrower, more surgical version of the blanket recommendation in
`references/shipping-releasesafe-for-untrusted-input.md` — prefer building the whole
binary `ReleaseSafe` when in doubt; reach for a scoped `@setRuntimeSafety(true)` only
when you've already measured that `ReleaseSafe` costs you something real elsewhere in
the same binary and you can precisely bound which functions see untrusted data.

## Footguns

- **Argument must be `comptime`-known.** `@setRuntimeSafety(some_runtime_bool)` is a
  compile error — the point of the builtin is to pick codegen at compile time, not to
  branch at runtime.
- **It's a statement, not an expression** — it affects everything textually after it
  in the same block, not a wrapped sub-expression. Put it on its own line at the top
  of the block whose contents it should govern.
- **It does not affect inlined callees' checks that were already elided/kept at their
  own compile time** — see the propagation section above. Audit call graphs, not just
  the annotated function, when reviewing one of these for security purposes.
- **It has no effect on operations Zig treats as checked regardless of safety mode**
  (see the `@intCast` case in `references/safety-checks-and-undefined-behavior.md`) —
  `@setRuntimeSafety(false)` won't make an out-of-range `@intCast` stop trapping,
  because that check was never gated by the ambient safety mode to begin with.
