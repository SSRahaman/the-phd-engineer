# Setting the optimization mode

All commands and output below were run against a real, locally installed **Zig
0.16.0** (`zig version` → `0.16.0`, `aarch64-macos`). Table of contents:

1. [Direct compiler invocation: `-O`](#direct-compiler-invocation--o)
2. [`zig test` and `-O`](#zig-test-and--o)
3. [Inside `build.zig`: `b.standardOptimizeOption()`](#inside-buildzig-bstandardoptimizeoption)
4. [`-Doptimize=<mode>` vs `--release=<mode>`](#-doptimizemode-vs---releasemode)
5. [The `preferred_optimize_mode` gotcha](#the-preferred_optimize_mode-gotcha)
6. [Per-module optimize overrides](#per-module-optimize-overrides)
7. [The built-in fuzzer](#the-built-in-fuzzer)

## Direct compiler invocation: `-O`

`zig build-exe`, `zig build-lib`, `zig build-obj`, and `zig run` all accept `-O` as a
"per-module compile option." Straight from `zig build-exe --help` on 0.16.0:

```text
Per-Module Compile Options:
  -target [name]            <arch><sub>-<os>-<abi> see the targets command
  -O [mode]                 Choose what to optimize for
    Debug                   (default) Optimizations off, safety on
    ReleaseFast             Optimize for performance, safety off
    ReleaseSafe             Optimize for performance, safety on
    ReleaseSmall            Optimize for small binary, safety off
```

That is the exact, current text — note the identifiers are case-sensitive and there
is no bare `Release`. Usage:

```bash
zig build-exe main.zig -O Debug                          # default if -O is omitted
zig build-exe main.zig -O ReleaseSafe -femit-bin=app-safe
zig build-exe main.zig -O ReleaseFast -femit-bin=app-fast
zig build-exe main.zig -O ReleaseSmall -femit-bin=app-small

zig run main.zig -O ReleaseSafe                            # compile + run in one step
```

`std.builtin.OptimizeMode` is the enum backing this, defined in `lib/std/builtin.zig`:

```zig
pub const OptimizeMode = enum {
    Debug,
    ReleaseSafe,
    ReleaseFast,
    ReleaseSmall,
};
```

Your own code can branch on the active mode at comptime via `@import("builtin")`:

```zig
const builtin = @import("builtin");

pub fn main() void {
    switch (builtin.mode) {
        .Debug => std.debug.print("debug build\n", .{}),
        .ReleaseSafe => std.debug.print("release, safety on\n", .{}),
        .ReleaseFast, .ReleaseSmall => std.debug.print("release, safety off\n", .{}),
    }
}
```

## `zig test` and `-O`

`zig test` takes the same `-O` flag, and it changes the safety of the compiled test
binary — this is easy to overlook because "tests" implies "Debug-like" by default,
but that's only true if you don't pass `-O`.

Verified repro — a test that overflows a `u8`:

```zig
const std = @import("std");
test "overflow in test block" {
    var a: u8 = 250;
    std.mem.doNotOptimizeAway(a);
    a = 250;
    const b: u8 = 10;
    const sum = a + b; // 260 overflows u8
    try std.testing.expect(sum > 0);
}
```

```text
$ zig test testmode.zig -O Debug
...panic: integer overflow...
error: the following test command terminated with signal ABRT: ...
```

```text
$ zig test testmode.zig -O ReleaseFast
1/1 testmode.test.overflow in test block...OK
All 1 tests passed.
```

The `ReleaseFast` run is green — the overflow silently wrapped to `4`, which still
satisfies `sum > 0`. **A CI job that only runs `zig build test -Doptimize=ReleaseFast`
can hide exactly the class of bug ReleaseSafe exists to catch.** Run your suite in
`Debug` (default) for fast iteration, and add a `ReleaseSafe` pass in CI if you ever
build release artifacts in a Release mode — `Debug` and `ReleaseSafe` can diverge in
subtle ways since one is unoptimized and the other runs the full LLVM pipeline with
checks retained.

## Inside `build.zig`: `b.standardOptimizeOption()`

`zig init` (0.16.0) scaffolds this pattern in the generated `build.zig`:

```zig
pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    // Standard optimization options allow the person running `zig build` to select
    // between Debug, ReleaseSafe, ReleaseFast, and ReleaseSmall. Here we do not
    // set a preferred release mode, allowing the user to decide how to optimize.
    const optimize = b.standardOptimizeOption(.{});

    const exe = b.addExecutable(.{
        .name = "app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    b.installArtifact(exe);
}
```

`standardOptimizeOption` is defined in `lib/std/Build.zig` (0.16.0), and its real
implementation explains every flag interaction in this file:

```zig
pub fn standardOptimizeOption(b: *Build, options: StandardOptimizeOptionOptions) std.builtin.OptimizeMode {
    if (options.preferred_optimize_mode) |mode| {
        if (b.option(bool, "release", "optimize for end users") orelse (b.release_mode != .off)) {
            return mode;
        } else {
            return .Debug;
        }
    }

    if (b.option(
        std.builtin.OptimizeMode,
        "optimize",
        "Prioritize performance, safety, or binary size",
    )) |mode| {
        return mode;
    }

    return switch (b.release_mode) {
        .off => .Debug,
        .any => {
            std.debug.print("the project does not declare a preferred optimization mode. choose: --release=fast, --release=safe, or --release=small\n", .{});
            process.exit(1);
        },
        .fast => .ReleaseFast,
        .safe => .ReleaseSafe,
        .small => .ReleaseSmall,
    };
}
```

`b.release_mode` is a top-level `std.Build.ReleaseMode` (`off`, `any`, `fast`, `safe`,
`small`) populated from the `--release[=mode]` CLI flag, independent of the
per-package `-D` option system.

## `-Doptimize=<mode>` vs `--release=<mode>`

With the **default** call — `b.standardOptimizeOption(.{})`, no
`preferred_optimize_mode` — both mechanisms work and are equivalent. Verified on the
`zig init` scaffold:

```text
$ zig build -Doptimize=ReleaseSafe
$ ls -la zig-out/bin/app
-rwxr-xr-x  ...  457944 ... app

$ rm -rf zig-out .zig-cache
$ zig build --release=safe
$ ls -la zig-out/bin/app
-rwxr-xr-x  ...  457944 ... app        # identical size, same mode
```

A bare `--release` (no `=mode`) only works if the build script declared a preferred
mode; otherwise it errors with the exact message baked into the function above:

```text
$ zig build --release
the project does not declare a preferred optimization mode. choose: --release=fast, --release=safe, or --release=small
error: the following build command failed with exit code 1: ...
```

`zig build --help` documents the flag as:

```text
  --release[=mode]             Request release mode, optionally specifying a
                               preferred optimization mode: fast, safe, small
```

Rule of thumb: `-Doptimize=<mode>` is the explicit, unambiguous choice for scripts
and CI (`zig build -Doptimize=ReleaseSafe`). `--release=<mode>` is the ergonomic
interactive form for a human typing `zig build --release=safe`. Prefer `-Doptimize=`
in CI/Makefiles/Dockerfiles so the exact mode is grep-able and doesn't depend on what
the `build.zig` author decided `--release` alone should mean.

## The `preferred_optimize_mode` gotcha

If a `build.zig` locks a mode via `preferred_optimize_mode`:

```zig
const optimize = b.standardOptimizeOption(.{
    .preferred_optimize_mode = .ReleaseFast,
});
```

then reading the function above: the `-Doptimize` **option is never registered**,
because that branch returns before ever calling `b.option(std.builtin.OptimizeMode,
"optimize", ...)`. Verified:

```text
$ zig build -Doptimize=ReleaseSafe
error: invalid option: -Doptimize
error:   access the help menu with 'zig build -h'
error: the following build command failed with exit code 1: ...
```

That's a **hard CLI error**, not a silent ignore — which is good for discoverability,
but it means a script or CI job that assumes `-Doptimize=` always works will break the
moment a `build.zig` author locks a preferred mode. Also note: the *specific* mode
value you pass to `--release=` is irrelevant once a preferred mode is locked — only
the boolean "is release requested at all" matters:

```text
$ zig build --release            # bare boolean form
$ ls -la zig-out/bin/app
-rwxr-xr-x  ...  396616 ... app  # built as ReleaseFast (the locked preferred mode),
                                  # regardless of --release=safe or --release=small
```

If you own a `build.zig` and want to *require* Release for shipped artifacts while
still allowing the caller to pick which flavor, don't lock `preferred_optimize_mode`
— instead validate the resolved `optimize` value yourself after calling
`standardOptimizeOption(.{})` and error if it's `.Debug` and a `-Dproduction=true`
flag was passed.

## Per-module optimize overrides

`.optimize` is a plain field on a module — nothing stops you from hardcoding a
different mode for one artifact while the rest of the build follows
`standardOptimizeOption()`. A common real pattern: ship the executable `ReleaseSafe`
by default, but always compile the fuzz/test binary `Debug` regardless of what the
caller passed for the main build:

```zig
pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{}); // caller-controlled for the main exe

    const exe = b.addExecutable(.{
        .name = "app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize, // respects -Doptimize=/--release=
        }),
    });
    b.installArtifact(exe);

    // Always Debug, regardless of caller's -Doptimize -- deep safety checks +
    // full stack traces matter more than speed while iterating on tests.
    const tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = .Debug,
        }),
    });
    const run_tests = b.addRunArtifact(tests);
    b.step("test", "Run unit tests").dependOn(&run_tests.step);
}
```

The inverse is equally valid for a parsing-boundary library you want to fuzz or
benchmark under `ReleaseSafe` even while the app around it builds `Debug` — just
hardcode `.optimize = .ReleaseSafe` on that specific module/artifact.

## The built-in fuzzer

Zig 0.16.0 ships a native fuzzer runner, documented in `zig build --help`:

```text
  --fuzz[=limit]               Continuously search for unit test failures with an optional
```

`zig build --fuzz` repeatedly mutates inputs against your `test` blocks looking for a
panic. Compile the fuzz target `ReleaseSafe` (or leave it `Debug`) — never
`ReleaseFast`/`ReleaseSmall` — or the fuzzer will never observe the safety panics it's
built to find, because the very checks it depends on for a signal are the ones those
modes remove. See `references/shipping-releasesafe-for-untrusted-input.md` for how
this pairs with the "ship ReleaseSafe for untrusted input" rule.
