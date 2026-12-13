# Multi-artifact workspaces — a core library plus cli and gui executables

Zig has no Cargo-workspace or npm-workspace equivalent: there is no root manifest that
lists member packages, no shared lockfile format, nothing named "workspace" in
`std.Build` at all. The default, idiomatic shape for "one shared library, several front
ends" is simpler than that: **one package, one `build.zig`, several artifacts**, wired
together directly as Zig values inside a single `build()` function. This file works through
that pattern end to end with a real project (`core` + `cli` + `gui`) that was actually built,
tested, and run on Zig 0.16.0, then covers the less common alternative — a true multi-package
monorepo — and when it's worth the extra ceremony.

## Pattern A (default): single package, multiple artifacts

### Layout

```
brewcalc/
├── build.zig
└── src/
    ├── core/
    │   └── root.zig     # shared logic + tests
    ├── cli/
    │   └── main.zig     # imports "core"
    └── gui/
        └── main.zig     # imports "core"
```

No `build.zig.zon` at all — verified: this exact layout, with zero external dependencies,
builds fine without one. Add a manifest the moment you need `b.dependency` or want the
package fetchable by someone else (see `references/build-zig-zon-and-dependencies.md`).

### Source

```zig
// src/core/root.zig — pure logic shared by both front ends
const std = @import("std");

pub const Strength = enum {
    mild,
    balanced,
    strong,

    pub fn ratio(self: Strength) f64 {
        return switch (self) {
            .mild => 55.0,
            .balanced => 65.0,
            .strong => 75.0,
        };
    }
};

pub fn gramsFor(water_ml: f64, strength: Strength) f64 {
    return water_ml / 1000.0 * strength.ratio();
}

test "balanced ratio matches spec" {
    try std.testing.expectEqual(@as(f64, 65.0), Strength.balanced.ratio());
}

test "gramsFor scales linearly with water" {
    const g = gramsFor(1000.0, .balanced);
    try std.testing.expectApproxEqAbs(@as(f64, 65.0), g, 0.001);
}
```

```zig
// src/cli/main.zig
const std = @import("std");
const core = @import("core");

pub fn main() !void {
    const water_ml: f64 = 500.0;
    const grams = core.gramsFor(water_ml, .balanced);
    std.debug.print("cli: {d:.0}ml water -> {d:.1}g coffee (balanced)\n", .{ water_ml, grams });
}
```

```zig
// src/gui/main.zig
const std = @import("std");
const core = @import("core");

// Placeholder entry point: wire a real toolkit's event loop in here
// (e.g. dvui, capy) — the build-graph shape below does not change.
pub fn main() !void {
    const water_ml: f64 = 1000.0;
    const grams = core.gramsFor(water_ml, .strong);
    std.debug.print("gui: {d:.0}ml water -> {d:.1}g coffee (strong)\n", .{ water_ml, grams });
}
```

Both `main.zig` files use the classic zero-argument `pub fn main() !void` plus
`std.debug.print` rather than 0.16.0's new `std.process.Init`/`std.Io`-based entry point —
deliberately, both to stay focused on the build graph rather than the standard library, and
because it's still fully valid on 0.16.0 (verified). See the `std.Io`/`std.fs` note in the
top-level `SKILL.md` current-snapshot table before copying an older tutorial's stdout code —
`std.fs.File.stdout()` specifically no longer compiles on 0.16.0.

### build.zig — verified, complete, unedited from a real successful build

```zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    // --- core: shared module, plus a real static-lib artifact for C-ABI consumers ---
    const core_mod = b.addModule("core", .{
        .root_source_file = b.path("src/core/root.zig"),
        .target = target,
        .optimize = optimize,
    });

    const core_lib = b.addLibrary(.{
        .name = "core",
        .linkage = .static,
        .root_module = core_mod,
    });
    b.installArtifact(core_lib);

    // --- cli artifact ---
    const cli_exe = b.addExecutable(.{
        .name = "brewcalc",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/cli/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "core", .module = core_mod },
            },
        }),
    });
    b.installArtifact(cli_exe);

    const run_cli = b.addRunArtifact(cli_exe);
    run_cli.step.dependOn(b.getInstallStep());
    if (b.args) |args| run_cli.addArgs(args);
    b.step("run-cli", "Run the cli app").dependOn(&run_cli.step);

    // --- gui artifact ---
    const gui_exe = b.addExecutable(.{
        .name = "brewcalc-gui",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/gui/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "core", .module = core_mod },
            },
        }),
    });
    b.installArtifact(gui_exe);

    const run_gui = b.addRunArtifact(gui_exe);
    run_gui.step.dependOn(b.getInstallStep());
    if (b.args) |args| run_gui.addArgs(args);
    b.step("run-gui", "Run the gui app").dependOn(&run_gui.step);

    // --- aggregate test step across every module ---
    const test_step = b.step("test", "Run unit tests for core, cli, and gui");
    const core_tests = b.addRunArtifact(b.addTest(.{ .root_module = core_mod }));
    const cli_tests = b.addRunArtifact(b.addTest(.{ .root_module = cli_exe.root_module }));
    const gui_tests = b.addRunArtifact(b.addTest(.{ .root_module = gui_exe.root_module }));
    test_step.dependOn(&core_tests.step);
    test_step.dependOn(&cli_tests.step);
    test_step.dependOn(&gui_tests.step);
}
```

### What each design decision buys you

- **`core` is both a `Module` (`core_mod`, importable by `cli`/`gui` via `.imports`) and a
  real linkable artifact (`core_lib`, a static library installed to `zig-out/lib/libcore.a`).**
  Do this when something outside your Zig build — a C program, or a completely separate
  build — might also need to link `core`. If `core` is Zig-only and internal, you can skip
  `addLibrary` entirely and just keep `core_mod` as a module; nothing else in this file
  changes.
- **`cli_exe.root_module` and `gui_exe.root_module`** are how you get back a handle to a
  module you built inline via `createModule` without storing it in its own variable — useful
  for the per-artifact `addTest` calls above, which each need `root_module` to know what to
  test.
- **`run_cli.step.dependOn(b.getInstallStep())`** — without this line, `zig build run-cli`
  runs the freshly compiled binary straight out of `.zig-cache/`, *before* `zig-out/` is
  necessarily updated to match. The official `zig init` template does exactly this for the
  same reason: so what you run is provably what `zig-out/` contains.
- **Three separate `addTest` calls, one per module**, aggregated under one `test` top-level
  step. A test binary only ever tests one module's root, so a project with three modules
  needs three test binaries; because none of the three `dependOn` each other, the build
  runner executes them concurrently.

### Verified command transcripts

```
$ zig build
$ find zig-out -type f
zig-out/bin/brewcalc
zig-out/bin/brewcalc-gui
zig-out/lib/libcore.a

$ zig build test ; echo "exit=$?"
exit=0

$ zig build run-cli
cli: 500ml water -> 32.5g coffee (balanced)

$ zig build run-gui
gui: 1000ml water -> 75.0g coffee (strong)

$ zig build --summary all
Build Summary: 7/7 steps succeeded
install success
+- install core success
|  +- compile lib core Debug native success 183ms MaxRSS:87M
+- install brewcalc success
|  +- compile exe brewcalc Debug native success 1s MaxRSS:253M
+- install brewcalc-gui success
   +- compile exe brewcalc-gui Debug native success 1s MaxRSS:250M
```

`zig build run-cli -- extra args` forwards `extra args` to the `cli` binary's own argv via
`b.args`/`run_cli.addArgs(args)` — this only fires when `run-cli` is the step actually being
invoked; `b.args` is `null` whenever the current invocation doesn't include a trailing `--`.

## Pattern B: multi-package monorepo (independent `build.zig.zon` per member)

Reach for this only when `core` genuinely needs to be **independently fetchable** — a
separate team, a separate release cadence, or third parties who want `core` without `cli`/
`gui` at all. Each member gets its own `build.zig` + `build.zig.zon`; siblings depend on each
other with a `path` entry instead of `url`/`hash`:

```
brewcalc-workspace/
├── core/
│   ├── build.zig
│   ├── build.zig.zon      # .name = .brewcalc_core, real fingerprint, .paths = .{...}
│   └── src/root.zig
├── cli/
│   ├── build.zig
│   ├── build.zig.zon      # .dependencies.core = .{ .path = "../core" }
│   └── src/main.zig
└── gui/
    ├── build.zig
    ├── build.zig.zon      # .dependencies.core = .{ .path = "../core" }
    └── src/main.zig
```

```zig
// cli/build.zig.zon (excerpt)
.dependencies = .{
    .core = .{ .path = "../core" },
},
```

```zig
// cli/build.zig (excerpt)
const core_dep = b.dependency("core", .{ .target = target, .optimize = optimize });
exe_mod.addImport("core", core_dep.module("brewcalc_core"));
```

A path dependency has no hash computed (there's nothing to fetch — it's resolved straight
off disk) and is re-read on every build, so local edits to `core` are picked up immediately
by `cli`/`gui` without any publish step. The cost is real: three manifests to keep
`fingerprint`-valid, three `zig build` invocations if you want to build everything, and no
single command that builds "the whole workspace" the way `cargo build` does for a Cargo
workspace — you either script that yourself (a Makefile-free `zig build` in each directory,
or a thin top-level `build.zig` that shells out) or, more commonly, you just don't split the
packages until an external consumer actually forces the issue. **Default to Pattern A.**
