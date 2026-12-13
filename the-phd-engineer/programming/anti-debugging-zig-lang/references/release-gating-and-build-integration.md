# Gating checks to release builds, and wiring into `build.zig`

## Why gate at all

Two concrete failure modes if you don't:

1. **Your own dev loop trips it.** `zig build test`, `zig run foo.zig`, and — especially —
   running under your own editor's debugger (VS Code/LLDB/GDB integration) during normal
   development are exactly what these checks exist to notice. Ungated, every `PTRACE_TRACEME`
   call fails with `EPERM` the moment you attach your own debugger to your own code, and
   the folded key silently corrupts in `references/key-folding-decryption-pattern.md`'s
   pattern — a confusing, self-inflicted "bug."
2. **Your own support flow gets locked out.** Crash reporters, minidump tooling, and
   customer-side troubleshooting sometimes need a real debugger attached to *your* shipped
   binary. If the checks are unconditional, you've built a wall that also blocks you.

## Gating on `builtin.mode` — std's own precedent

`std.builtin.OptimizeMode` (`Debug`/`ReleaseSafe`/`ReleaseFast`/`ReleaseSmall` — see the
sibling `build-modes-zig-lang` skill for the full mechanics of `-Doptimize`/`--release`)
is available at comptime as `builtin.mode`. This is not a hypothetical pattern — **std's
own `std.process.abort()` gates a PEB `BeingDebugged` check on exactly this field**,
verified in `lib/std/process.zig`:

```zig
if (builtin.mode == .Debug and windows.peb().BeingDebugged.toBool()) {
    @breakpoint();
}
```

For anti-tamper checks, invert the sense — you want them **off** in `Debug` (so your dev
loop is undisturbed) and **on** in the release modes you actually ship:

```zig
const builtin = @import("builtin");

pub fn maybeCheckForDebugger(io: std.Io) u8 {
    if (builtin.mode == .Debug) return 0; // never run during local dev/test
    return debugSignal(io);
}
```

This is a comptime branch on a comptime-known value — the `debugSignal` call (and
everything it pulls in: `std.posix.ptrace`, the `@cImport` block, the Windows externs) is
compiled out entirely for `Debug` builds, not just skipped at runtime. Your `Debug`
binary doesn't even link against the anti-debug code path.

## A dedicated `build.zig` option — finer control than `builtin.mode` alone

`builtin.mode == .Debug` conflates two different questions: "is this a fast/optimized
build" and "should anti-tamper checks run." You may want `ReleaseSafe` for local QA
*without* the checks firing (so QA can attach a debugger to a release-mode build to
investigate a bug report), and only enable checks for the actual build you ship to
customers. A dedicated option decouples these — see the sibling `build-system-zig-lang`
skill for the full `std.Build` API this relies on (`b.option`, `b.addOptions`,
`root_module`):

```zig
// build.zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const anti_debug = b.option(
        bool,
        "anti-debug",
        "Enable anti-tamper debugger detection (default: on for non-Debug builds)",
    ) orelse (optimize != .Debug);

    const options = b.addOptions();
    options.addOption(bool, "anti_debug_enabled", anti_debug);

    const exe = b.addExecutable(.{
        .name = "myapp",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    exe.root_module.addOptions("build_options", options);
    b.installArtifact(exe);
}
```

```zig
// src/main.zig
const build_options = @import("build_options");

pub fn maybeCheckForDebugger(io: std.Io) u8 {
    if (!build_options.anti_debug_enabled) return 0;
    return debugSignal(io);
}
```

Now `zig build -Danti-debug=false -Doptimize=ReleaseSafe` gives QA a debuggable release
build, while the default `zig build -Doptimize=ReleaseSafe` (or the shipped CI build,
which should pin `-Danti-debug=true` explicitly rather than relying on the default) has
checks live. `build_options.anti_debug_enabled` is a comptime `bool` from `addOptions`, so
this again fully compiles out the check in the disabled configuration — not a runtime
`if` an attacker could flip with a single byte patch.

## Shipping a separate support build

For the highest-friction case — you genuinely need a customer to run your software under
a real debugger to capture a crash you can't otherwise reproduce — don't ask them to
defeat their own purchase's anti-tamper protection. Ship a **separately signed** "support
build" (`zig build -Danti-debug=false -Doptimize=ReleaseSafe --name myapp-support`) that
you distribute only on request, ideally time-boxed or watermarked so it isn't just a free
crack. This is the same asymmetry a legitimate customer expects from any commercial
software vendor's support process.

## Which optimize mode to actually ship with checks on

Independent of the `anti_debug` toggle, pick `ReleaseSafe` as your default shipping mode —
covered in depth by the sibling `build-modes-zig-lang` skill, but the short version: the
anti-debug code itself is a handful of function calls and bitwise ORs, not the kind of
code that benefits meaningfully from `ReleaseFast`'s safety-off optimizations, while the
rest of your application (parsers, license/JSON handling, network payloads) very much
wants bounds/overflow checking left on against attacker-controlled input. There's no
tension between "ship with anti-debug checks on" and "ship in `ReleaseSafe`" — do both.
