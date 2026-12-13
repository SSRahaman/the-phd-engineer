# `build.zig` cross-target setup

Contents: [The mandatory `root_module` shape](#the-mandatory-root_module-shape) ·
[`standardTargetOptions`: user picks the target](#standardtargetoptions-user-picks-the-target) ·
[`standardOptimizeOption`](#standardoptimizeoption) ·
[`resolveTargetQuery`: you pick the target](#resolvetargetquery-you-pick-the-target) ·
[The two flag surfaces](#the-two-flag-surfaces) ·
[A real single-target build.zig](#a-real-single-target-buildzig) ·
[A real multi-target release matrix](#a-real-multi-target-release-matrix) ·
[Cross-compiling bundled C sources](#cross-compiling-bundled-c-sources)

## The mandatory `root_module` shape

This is the single biggest way an inherited or LLM-remembered `build.zig`
snippet fails to compile on current Zig. The history, precisely:

- **0.13.0 and earlier:** `addExecutable`/`addLibrary`/`addTest`/`addObject`
  took `target`, `optimize`, and `root_source_file` as flat fields directly
  on the options struct.
- **0.14.0:** introduced `root_module` (built via `b.createModule(...)`) as
  an *alternative* way to pass the same information, so that module graphs
  — a `Compile` step built from an existing `Module` object, reusable across
  multiple artifacts — could be expressed cleanly. The old flat fields still
  worked, but were marked deprecated.
- **0.15.x:** the deprecated flat fields were **deleted**. `root_module` is
  now the only way.

So on 0.16.0, this **does not compile**:

```zig
// WRONG on 0.16.0 — root_source_file/target/optimize are no longer valid
// fields on addExecutable's options struct.
const exe = b.addExecutable(.{
    .name = "hello",
    .root_source_file = b.path("src/main.zig"),
    .target = target,
    .optimize = optimize,
});
```

This is the correct, current shape:

```zig
const exe = b.addExecutable(.{
    .name = "hello",
    .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
    }),
});
```

The migration is mechanical: everything that used to describe *the source
code and how to compile it* (`root_source_file`, `target`, `optimize`,
`imports`, `link_libc`, etc.) moves inside `b.createModule(.{...})`;
everything that describes *the artifact* (`name`, `linkage`, `version`)
stays on the outer `addExecutable`/`addLibrary` call. This same shape
applies to `b.addLibrary`, `b.addTest`, and `b.addObject`.

## `standardTargetOptions`: user picks the target

Use this when you want whoever runs `zig build` to be able to choose the
target from the command line — the normal case for an application or CLI
tool with a release matrix decided at build-invocation time, not baked into
the script.

```zig
const target = b.standardTargetOptions(.{});
```

Verified signature and options struct (from `lib/std/Build.zig`):

```zig
pub fn standardTargetOptions(b: *Build, args: StandardTargetOptionsArgs) ResolvedTarget

pub const StandardTargetOptionsArgs = struct {
    whitelist: ?[]const Target.Query = null,
    default_target: Target.Query = .{},
};
```

- **`whitelist`** restricts which targets `-Dtarget=` will accept — useful
  when your project genuinely only supports (or only tests) a handful of
  platforms and you'd rather fail fast at configure time than get a build
  that "succeeds" for a target nobody has verified:

```zig
const target = b.standardTargetOptions(.{
    .whitelist = &.{
        .{ .cpu_arch = .x86_64, .os_tag = .linux, .abi = .musl },
        .{ .cpu_arch = .aarch64, .os_tag = .linux, .abi = .musl },
        .{ .cpu_arch = .x86_64, .os_tag = .macos },
        .{ .cpu_arch = .aarch64, .os_tag = .macos },
    },
});
```

- **`default_target`** changes what you get when the user passes no
  `-Dtarget=` at all (default: empty query, i.e. native/host).

With no options, `-Dtarget=` accepts anything `zig targets` knows about,
and defaults to the host when omitted:

```bash
zig build                              # native
zig build -Dtarget=x86_64-windows-gnu  # cross
zig build -Dtarget=x86_64-linux-gnu.2.17 -Doptimize=ReleaseSafe
```

## `standardOptimizeOption`

```zig
const optimize = b.standardOptimizeOption(.{});
```

```zig
pub const StandardOptimizeOptionOptions = struct {
    preferred_optimize_mode: ?std.builtin.OptimizeMode = null,
};
```

`preferred_optimize_mode` changes the *default* when the user doesn't pass
`-Doptimize=` (normally `Debug`). A game or media-processing tool that's
unusably slow in Debug mode might reasonably prefer `ReleaseFast` as the
implicit default:

```zig
const optimize = b.standardOptimizeOption(.{ .preferred_optimize_mode = .ReleaseFast });
```

This registers the CLI flag documented by `zig build --help`:

```
-Dtarget=[string]     The CPU architecture, OS, and ABI to build for
-Doptimize=[enum]     Prioritize performance, safety, or binary size
```

## `resolveTargetQuery`: you pick the target

Use this instead of `standardTargetOptions` when the target is **not** a
user choice — you already know exactly which targets you're building,
typically because you're building all of them in one `zig build` invocation
(a release matrix; see below).

```zig
pub fn resolveTargetQuery(b: *Build, query: Target.Query) ResolvedTarget
```

```zig
const target = b.resolveTargetQuery(.{
    .cpu_arch = .x86_64,
    .os_tag = .linux,
    .abi = .musl,
});
```

`Target.Query` is a struct, so any field you don't set stays at its
zero-value default (usually meaning "native" for that component). Set
`cpu_arch`, `os_tag`, and `abi` explicitly for a fully-pinned cross target —
leaving a field unset in a query you intend to cross-compile with is a
common source of "why did this build for the wrong OS" surprises.

## The two flag surfaces

These are easy to conflate and genuinely different:

| | Direct compiler invocation | `zig build` runner |
|---|---|---|
| Command | `zig build-exe` / `zig cc` / `zig c++` | `zig build` |
| Target flag | `-target x86_64-linux-musl` | `-Dtarget=x86_64-linux-musl` |
| Optimize flag | `-O ReleaseSmall` | `-Doptimize=ReleaseSmall` |
| Where the flag comes from | Built into the Zig compiler driver | Only exists because `build.zig` called `b.standardTargetOptions()`/`b.standardOptimizeOption()` |

If your `build.zig` uses `resolveTargetQuery` with hardcoded queries instead
of `standardTargetOptions`, there is no user-facing `-Dtarget=` at all —
the targets are fixed by the script, and passing `-Dtarget=` either does
nothing or errors as an unrecognized option, depending on whether anything
else in the script registered it.

## A real single-target build.zig

The common case: one executable, target and optimize mode chosen by
whoever invokes `zig build`.

```zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const exe = b.addExecutable(.{
        .name = "myapp",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });

    b.installArtifact(exe);

    const run_cmd = b.addRunArtifact(exe);
    run_cmd.step.dependOn(b.getInstallStep());
    const run_step = b.step("run", "Run the app");
    run_step.dependOn(&run_cmd.step);
}
```

```bash
zig build -Dtarget=aarch64-linux-musl -Doptimize=ReleaseSmall
# output: zig-out/bin/myapp
```

## A real multi-target release matrix

This is the pattern for "build every release artifact in one `zig build`
call" — the shape published on `ziglang.org/learn/build-system/` itself,
expanded here with comments and a strip/optimize choice suited to shipping
binaries rather than the doc's illustrative version:

```zig
const std = @import("std");

const targets: []const std.Target.Query = &.{
    .{ .cpu_arch = .aarch64, .os_tag = .macos },
    .{ .cpu_arch = .x86_64, .os_tag = .macos },
    .{ .cpu_arch = .aarch64, .os_tag = .linux, .abi = .musl },
    .{ .cpu_arch = .x86_64, .os_tag = .linux, .abi = .musl },
    .{ .cpu_arch = .x86_64, .os_tag = .windows, .abi = .gnu },
};

pub fn build(b: *std.Build) !void {
    const optimize = b.standardOptimizeOption(.{});

    for (targets) |query| {
        const resolved = b.resolveTargetQuery(query);

        const exe = b.addExecutable(.{
            .name = "myapp",
            .root_module = b.createModule(.{
                .root_source_file = b.path("src/main.zig"),
                .target = resolved,
                .optimize = optimize,
                .strip = optimize != .Debug,
            }),
        });

        // Fan each target's artifact out into its own zig-out subdirectory
        // instead of all of them colliding in zig-out/bin/.
        const install = b.addInstallArtifact(exe, .{
            .dest_dir = .{
                .override = .{
                    .custom = try query.zigTriple(b.allocator),
                },
            },
        });

        b.getInstallStep().dependOn(&install.step);
    }
}
```

```bash
zig build -Doptimize=ReleaseSafe
# zig-out/aarch64-macos/myapp
# zig-out/x86_64-macos/myapp
# zig-out/aarch64-linux-musl/myapp
# zig-out/x86_64-linux-musl/myapp
# zig-out/x86_64-windows-gnu/myapp.exe
```

Notice there's no `-Dtarget=` here at all — the target list is fixed by the
script via `resolveTargetQuery`, which is exactly the right call for a
"build every release artifact" step versus a "let the developer iterate on
one target" step. Many real projects define **both**: `standardTargetOptions`
for the everyday `zig build run` / `zig build test` loop, and a separate
`zig build release` step using the matrix pattern above for CI.

## Cross-compiling bundled C sources

Target propagation is automatic once C sources are attached to a module
that already carries a cross target — you don't pass `-target` twice:

```zig
const exe = b.addExecutable(.{
    .name = "myapp",
    .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target, // cross target set once, here
        .optimize = optimize,
    }),
});
exe.root_module.addCSourceFile(.{
    .file = b.path("src/vendor/thing.c"),
    .flags = &.{"-std=c11"},
});
exe.linkLibC();
```

The C file compiles through the same bundled sysroot as the Zig code, for
whatever `target` resolved to — no separate cross toolchain needed for the
C half of a mixed-language project.

One related 0.16.0 change worth knowing about even though it's not
cross-compilation-specific: the `@cImport` language builtin is now
deprecated in favor of a build-system step, `addTranslateC`. If you're
importing a C header for FFI in a cross-compiled build, prefer:

```zig
const translate_c = b.addTranslateC(.{
    .root_source_file = b.path("vendor/thing.h"),
    .target = target,
    .optimize = optimize,
});
exe.root_module.addImport("thing_h", translate_c.createModule());
```

so that header translation happens against the *target's* headers (bundled
by Zig for that triple), not the host's.
