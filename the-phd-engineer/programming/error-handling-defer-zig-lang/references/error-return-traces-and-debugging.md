# Error return traces and debugging

Verified against the Zig 0.16.0 language reference
(`ziglang.org/documentation/0.16.0/#Error-Return-Traces`), consulted
2026-07-19, cross-checked against the 0.16.0 release notes for what
changed this cycle.

## Not a stack trace — a *return* trace

A panic stack trace shows the call frames that are **live at the moment
of the crash**. An error return trace shows every point in the code
where an error **was returned to its caller**, which is a different and
often much more useful history, because a function can `catch` one error
and go on to return a completely different one — by the time that second
error reaches you, the frames involved in the first one are already
gone, and a plain stack trace could never have shown them.

```zig
const std = @import("std");

const SettingsError = error{ KeyMissing, TypeMismatch };

pub fn main() !void {
    try loadSettings();
}

fn loadSettings() SettingsError!void {
    try parseIniSection();
}

fn parseIniSection() SettingsError!void {
    if (readRawValue()) |_| {
        // success — nothing further to do
    } else |err| switch (err) {
        error.KeyMissing => try useBuiltinDefault(), // recover, try a fallback
        error.TypeMismatch => return err,
    }
}

fn readRawValue() SettingsError!void {
    return lowLevelParse(false);
}

fn useBuiltinDefault() SettingsError!void {
    try lowLevelParse(true);
}

fn lowLevelParse(use_builtin: bool) SettingsError!void {
    if (use_builtin) return error.TypeMismatch;
    return error.KeyMissing;
}
```

Trace the logic by hand: `readRawValue` fails with `KeyMissing`.
`parseIniSection` catches exactly that and retries via
`useBuiltinDefault` — which fails too, this time with `TypeMismatch`,
which *does* propagate all the way out to `main`. Built and run with
error return tracing enabled, the printed trace shows **two** chains:
first the frames recording where `KeyMissing` originated
(`lowLevelParse`) and propagated (`readRawValue`), then a second chain
recording where `TypeMismatch` originated (the retry's own call into
`lowLevelParse`) and propagated out through `useBuiltinDefault`,
`parseIniSection`, `loadSettings`, and `main`. A plain panic stack trace
taken when `main` observes `TypeMismatch` could only ever show that
second chain — `readRawValue`'s frame is long gone by then. (Exact
frame text and addresses are toolchain- and build-specific; run `zig
build-exe` yourself to see the real output on your machine. The doc's
own worked example, with a different domain, shows this identical
two-chain shape — see `ziglang.org/documentation/0.16.0/#Error-Return-Traces`.)

## Enabled by default in Debug only

| Build mode | Error return traces |
|---|---|
| Debug | **On** by default |
| ReleaseSafe | **Off** by default |
| ReleaseFast | **Off** by default |
| ReleaseSmall | **Off** by default |

This surprises people, because ReleaseSafe otherwise keeps every other
runtime safety check on — see the sibling `build-modes-zig-lang` skill
(if present in your skills directory) for the full Debug/ReleaseSafe/
ReleaseFast/ReleaseSmall matrix. If you ship ReleaseSafe and want
tracing anyway, wire it explicitly through your build configuration
rather than assuming it comes free with safety checks.

## Three ways to actually see one

1. **Return an error out of `main`.** The runtime's own top-level
   handler prints the trace for you — the cheapest way to get one during
   development, and exactly what the worked example above relies on.
2. **Let an error reach `catch unreachable`** without having overridden
   the default panic handler — the resulting safety panic prints the
   trace along with the panic message.
3. **Call `@errorReturnTrace()` yourself** from inside a function that
   calls something fallible. It returns `?*std.builtin.StackTrace` —
   `null` if the binary wasn't built with tracing support (comptime-known,
   so this branches away for free when tracing is off), otherwise a
   pointer you can hand to `std.debug.dumpStackTrace` to print on demand:

   ```zig
   fn logIfFailing() void {
       if (@errorReturnTrace()) |trace| {
           std.debug.dumpStackTrace(trace.*);
       }
   }
   ```

   `dumpStackTrace` is named directly in the 0.16.0 docs as the pairing
   for `@errorReturnTrace()`; this skill did not independently re-verify
   its exact parameter type beyond what's shown here — confirm against
   `zig std` for your installed toolchain before relying on the precise
   signature.

## Why it's nearly free on the happy path

The mechanism, per the language reference's own "Implementation Details":
every function that can return an error is silently given a secret first
parameter — a pointer to a small `StackTrace { index: usize,
instruction_addresses: [N]usize }`, where `N` is the maximum call-graph
depth (recursion counts as depth 2, not unbounded). That struct is
allocated once, on the stack, in the first non-failable function that
calls into a failable one — costing a single memory write when no error
occurs. Only on an actual error-returning `return` statement does the
compiler emit a call to a small, no-inline helper that records
`@returnAddress()` and advances `index` modulo `N` — two math operations
plus a couple of memory accesses, and only on the path that was already
about to be slow (an error just occurred). There's a stated future
optimization to make that helper call a tail call, bringing the code-size
cost to effectively zero even on the error path; as of 0.16.0 it's
already a small, bounded, non-inlined call.

**New in 0.16.0:** inline callers are now resolved from debug info when
printing these traces on **all platforms** — previously weakest on
Windows, where PDB debug info associates a return address with only the
outermost inline caller by default, which used to make inlined call
chains render poorly. If you're specifically debugging on Windows, this
is a meaningful improvement over 0.15.x.

## Lighter-weight alternatives to a full trace

A full return trace is a debugging/crash-reporting tool, not a logging
primitive. For an ordinary log line, reach for `@errorName`:

```zig
std.log.err("settings load failed: {s}", .{@errorName(err)});
```

`@errorName(err: anyerror) [:0]const u8` returns the error's plain name
as a sentinel-terminated string (`"TypeMismatch"`, not a full trace). If
your program never calls `@errorName` with a value that isn't
comptime-known, the compiler doesn't even generate the name lookup
table — it costs nothing until you actually use it.

## `@panic` vs `std.debug.panic`

`@panic(message: []const u8) noreturn` invokes the panic handler
directly — the root source file's own exposed `pub fn panic` if there is
one, otherwise `std.builtin.default_panic`. It exists mainly for library
code that wants to trigger *the embedding program's own* panic behavior
(so the app's panic handler, not the library's assumptions, decides what
happens), and for C/Zig interop where a canonical panic path has to work
across translation units. For your own application code reporting a
"this should be impossible" condition, prefer
`std.debug.panic(comptime fmt, args)` — it gives you `std.fmt`
formatting instead of a single pre-built string.

## Gotchas

- **Don't assume a Release build will show you a trace just because it
  crashed.** Check the table above — ReleaseSafe still panics on a
  violated safety check, but without an explicit opt-in it panics
  *without* an error return trace attached.
- **The trace only records `return`s of an error, not every call.** A
  function that handles an error completely (branches on it, never
  returns it further) does not add a permanent-looking dead end to the
  trace of a *later*, unrelated error the way you might expect a full
  call stack to.
- **Don't build tooling that parses trace output as a stable format.**
  Frame text, symbol resolution quality, and inline-caller handling have
  changed across recent releases (0.16.0 itself changed inline-caller
  resolution) — treat it as a human-facing debugging aid, not an API.
