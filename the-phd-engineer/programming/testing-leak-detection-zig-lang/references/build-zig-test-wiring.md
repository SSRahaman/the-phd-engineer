# Wiring tests into `build.zig` — `addTest`, `addRunArtifact`, and the `test` step

Contents: [The mandatory shape: `root_module`](#the-mandatory-shape-root_module) ·
[`TestOptions`, verified](#testoptions-verified) ·
[A complete, real `build.zig`](#a-complete-real-buildzig) ·
[Running it](#running-it) · [Why two separate test binaries](#why-two-separate-test-binaries) ·
[Wiring `--test-filter` through `zig build test`](#wiring---test-filter-through-zig-build-test) ·
[`--summary all` and reading build-runner leak output](#--summary-all-and-reading-build-runner-leak-output) ·
[CI wiring](#ci-wiring) · [Custom test runners](#custom-test-runners)

Everything below is transcribed from `lib/std/Build.zig` (0.16.0) and from
`zig init`'s actual generated template (`lib/init/build.zig` in the Zig
source tree) — this is not a hand-remembered pattern, it's what the compiler
itself scaffolds.

## The mandatory shape: `root_module`

The single most common way an old or LLM-remembered `build.zig` snippet
fails to compile on 0.16.0: `addTest` (like `addExecutable`/`addLibrary`)
takes a `.root_module` field, not flat `.root_source_file`/`.target`/
`.optimize` fields. The flat fields existed as a deprecated alternative in
0.14.0 and were **deleted**, not just discouraged, by 0.15.x.

```zig
// WRONG on 0.16.0 — does not compile, these fields don't exist on TestOptions
const t = b.addTest(.{
    .root_source_file = b.path("src/main.zig"),
    .target = target,
    .optimize = optimize,
});
```

```zig
// Correct, current shape
const t = b.addTest(.{
    .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
    }),
});
```

Everything describing *how the source compiles* (source file, target,
optimize, imports) moves inside `b.createModule(...)`; `addTest`'s own
options struct only carries things about the *test artifact itself* (name,
filters, which allocator/LLVM backend, a custom runner).

## `TestOptions`, verified

Straight from `lib/std/Build.zig`:

```zig
pub const TestOptions = struct {
    name: []const u8 = "test",
    root_module: *Module,
    max_rss: usize = 0,
    filters: []const []const u8 = &.{},
    test_runner: ?Step.Compile.TestRunner = null,
    use_llvm: ?bool = null,
    use_lld: ?bool = null,
    zig_lib_dir: ?LazyPath = null,
    /// Emits an object file instead of a test binary.
    /// The object must be linked separately.
    /// Usually used in conjunction with a custom `test_runner`.
    emit_object: bool = false,
};

/// Creates an executable containing unit tests.
/// Equivalent to running the command `zig test --test-no-exec ...`.
/// **This step does not run the unit tests**. Typically, the result of this
/// function will be passed to `addRunArtifact`, creating a `Step.Run`. These
/// two steps are separated because they are independently configured and
/// cached.
pub fn addTest(b: *Build, options: TestOptions) *Step.Compile
```

The doc comment on `addTest` is worth internalizing on its own:
**`addTest` only *compiles* the test binary — it does not run it.** You
always pair it with `b.addRunArtifact(...)` to get something that actually
executes, and that pairing is exactly why leak/failure output shows up under
a `run test` step in `--summary all` output, separate from the `compile
test` step that produced the binary.

`filters` maps directly to `zig test`'s `--test-filter` (repeatable —
each string is OR'd); see
[wiring it through a build option](#wiring---test-filter-through-zig-build-test)
below.

## A complete, real `build.zig`

This is `zig init`'s own generated template (Zig 0.16.0), trimmed of
comments — it's the canonical current pattern, not a simplified teaching
example:

```zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    // A module: source files + compile options, importable by name.
    const mod = b.addModule("myapp", .{
        .root_source_file = b.path("src/root.zig"),
        .target = target,
    });

    // An executable, with its own root module that imports the library module.
    const exe = b.addExecutable(.{
        .name = "myapp",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "myapp", .module = mod },
            },
        }),
    });
    b.installArtifact(exe);

    // `zig build run`
    const run_cmd = b.addRunArtifact(exe);
    run_cmd.step.dependOn(b.getInstallStep());
    const run_step = b.step("run", "Run the app");
    run_step.dependOn(&run_cmd.step);
    if (b.args) |args| run_cmd.addArgs(args);

    // Tests from the library module (src/root.zig and anything it reaches).
    const mod_tests = b.addTest(.{ .root_module = mod });
    const run_mod_tests = b.addRunArtifact(mod_tests);

    // Tests from the executable's own root module (src/main.zig).
    // Test executables only test ONE module at a time — hence two of them.
    const exe_tests = b.addTest(.{ .root_module = exe.root_module });
    const run_exe_tests = b.addRunArtifact(exe_tests);

    // `zig build test` — runs both, in parallel (dependOn doesn't order them
    // relative to each other, only relative to their own dependencies).
    const test_step = b.step("test", "Run tests");
    test_step.dependOn(&run_mod_tests.step);
    test_step.dependOn(&run_exe_tests.step);
}
```

## Running it

```text
$ zig build test --summary all
Build Summary: 5/5 steps succeeded; 3/3 tests passed
test success
+- run test 1 pass (1 total) 492ms MaxRSS:2M
|  +- compile test Debug native success 1s MaxRSS:219M
+- run test 2 pass (2 total) 976ms MaxRSS:2M
   +- compile test Debug native success 1s MaxRSS:231M
```

`3/3 tests passed` here is the sum across both binaries — the library
module had 1 test, the executable's own module had 2. Plain `zig build
test` (no `--summary`) prints nothing at all on success, only errors — add
`--summary all` (or `--summary failures`, the quieter option for CI) whenever
you want to see what actually ran.

## Why two separate test binaries

Zig doesn't have a Rust-style separate "integration test" compilation unit
built into the language — instead, `addTest` compiles **one test binary per
module you point it at**, and a project typically has at least two natural
modules: the library (`root.zig`, testing internals with full access to
private declarations) and the executable (`main.zig`, testing whatever the
CLI/entry-point layer adds on top). If you structure a project with more
modules — a `parser` module, a `codec` module — each gets its own
`addTest`/`addRunArtifact` pair, and its own line in `--summary all` output.
This is also why `references/zig-test-fundamentals.md`'s `refAllDecls`
gotcha matters here too: if `root.zig` re-exports other files as `pub const`
without calling into them, `b.addTest(.{ .root_module = mod })` alone won't
discover those files' tests either — either add `refAllDecls` inside
`root.zig`, or give each module its own `addTest` call so it's tested
directly.

## Wiring `--test-filter` through `zig build test`

There is no filter flag by default — `TestOptions.filters` has to be
populated from somewhere. The standard pattern is a `b.option`:

```zig
const test_filter = b.option(
    []const u8,
    "test-filter",
    "Skip tests that do not match this substring",
);
const filters: []const []const u8 = if (test_filter) |f| &.{f} else &.{};

const mod_tests = b.addTest(.{ .root_module = mod, .filters = filters });
const exe_tests = b.addTest(.{ .root_module = exe.root_module, .filters = filters });
```

Verified end to end:

```text
$ zig build test -Dtest-filter=add --summary all
Build Summary: 5/5 steps succeeded; 3/3 tests passed
test success
+- run test 1 pass (1 total) 503ms MaxRSS:2M
|  +- compile test Debug native success 1s MaxRSS:268M
+- run test 2 pass (2 total) 4ms MaxRSS:2M
   +- compile test Debug native cached 64ms MaxRSS:35M
```

`filters` is set independently on **each** `addTest` call — remember to add
it everywhere you want the filter to apply, not just on one of your test
modules.

## `--summary all` and reading build-runner leak output

The build runner re-reports `DebugAllocator` leaks in its own, more
explicit format than raw `zig test` — see
`references/testing-allocator-leak-detection.md` for a full worked example,
but in short: a leaking test still shows `pass` in the per-step summary
(its assertions were fine) with an extra `; N leaks` suffix, and the overall
build fails with an `error: '<module>.test.<name>' leaked N allocations:`
line naming the exact test. Grep build logs for `leaked` to jump straight to
the offending test in a large suite instead of reading every `run test`
line.

## CI wiring

The whole point of a `test` step is that CI just runs it:

```bash
zig build test --summary all
```

Exit code is non-zero on any failure *or* leak (see the leak-detection
reference for why "passed" and "leak-free" are tracked and reported as
related-but-distinct outcomes) — a plain `zig build test` in a CI script,
checked against its exit code, is the correct gate. Do **not** add
`-Doptimize=ReleaseFast`/`ReleaseSmall` to a CI test invocation unless you
have a *separate* Debug/ReleaseSafe leak-detection pass elsewhere in the
pipeline — see the critical gotcha in
`references/testing-allocator-leak-detection.md` for why an optimized test
run silently stops catching leaks at all.

## Custom test runners

`TestOptions.test_runner` lets you replace the default runner entirely:

```zig
pub const TestRunner = struct {
    path: LazyPath,
    /// "simple" runs tests when spawned and exits when done. "server" speaks
    /// std.zig.Server over stdio to integrate more closely with the build
    /// runner (progress reporting, per-test results, etc — what the default
    /// runner uses).
    mode: enum { simple, server },
};
```

```zig
const mod_tests = b.addTest(.{
    .root_module = mod,
    .test_runner = .{ .path = b.path("test_runner.zig"), .mode = .simple },
});
```

This is how projects implement things like custom output formats (JUnit
XML for a CI dashboard), a different failure-reporting style, or
fuzzing-specific harnesses — start from a copy of
`lib/compiler/test_runner.zig` (the default) rather than from scratch, since
it already handles the leak-detection/log-counting/exit-code plumbing this
skill relies on.
