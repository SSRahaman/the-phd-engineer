# The build graph and custom steps — DAG mechanics, wiring, and codegen

## Two phases, one build() call

`zig build` runs `build()` **exactly once**, natively, to construct a graph — it does not
call your function once per step or re-invoke it as work progresses. Concretely:

1. **Configure phase**: the compiler compiles `build.zig` (as a native program) and runs it.
   Every `b.addExecutable`, `b.addModule`, `b.step`, `b.addRunArtifact`, and so on that
   executes during this single call is *constructing* `Step` objects and `dependOn` edges
   between them — none of your actual project's source files have been compiled yet at this
   point, and no test has run.
2. **Make phase**: a separate build-runner process walks the resulting graph starting from
   whichever steps were named on the command line (or the default `install` step if none
   were), executing each step's `make` function once its dependencies have all succeeded, in
   parallel where the graph allows it.

This is why a step tree prints the way it does. A real captured failure, from deliberately
breaking one file in a three-artifact project:

```
Build Summary: 2/9 steps succeeded (2 failed)
run-cli transitive failure
+- run exe cli transitive failure
   +- compile exe cli Debug native 1 errors
   +- install transitive failure
      +- install cli transitive failure
      |  +- compile exe cli Debug native (reused)
      +- install gui transitive failure
         +- compile exe gui Debug native 1 errors
```

Read bottom-up: `compile exe gui` genuinely failed (a real compile error); everything above
it is **not** independently broken, it's `transitive failure` — a dependency of a dependency
failed, so this step never got a chance to run. `(reused)` on the second `compile exe cli`
line means the runner recognized it as the same cached compilation already attempted higher
in the tree and didn't redo the work. When triaging a failure, find the *non-transitive*
leaf error first; everything transitive above it will clear on its own once that's fixed.

## The full `Step.Id` taxonomy (verified against 0.16.0 `std/Build/Step.zig`)

| Id | What it represents |
|---|---|
| `top_level` | A named step created with `b.step(name, description)` — the kind you invoke by name on the CLI. |
| `compile` | An `addExecutable`/`addLibrary`/`addTest`/`addObject` result (`Step.Compile`). |
| `install_artifact` | Copies a compiled artifact into the install prefix; what `installArtifact`/`addInstallArtifact` create. |
| `install_file` / `install_dir` | Copies a single generated file / a directory tree into the prefix. |
| `remove_dir` | **Removed in 0.16.0, no replacement** — if you see this in older code, see "tmp"/"mutate" mode below. |
| `fail` | A step that always fails with a fixed message — useful for `b.step("bad-combo", ...).dependOn(&b.addFail("...").step)`-style guard rails against invalid flag combinations. |
| `fmt` | `zig fmt` invoked as a build step. |
| `translate_c` | `addTranslateC` — runs Zig's C-to-Zig translator as part of the graph. |
| `write_file` | `addWriteFiles` / `addTempFiles` — materializes generated file content into a directory. |
| `update_source_files` | `addUpdateSourceFiles` — writes generated content directly back into your source tree. |
| `run` | `addRunArtifact` / `addSystemCommand` — executes a compiled artifact or an arbitrary system command. |
| `check_file` / `check_object` | Test-only steps asserting on file contents / compiled object properties. |
| `config_header` | `addConfigHeader` — generates a C `#define`-style header from Zig data. |
| `objcopy` | `addObjCopy` — post-processes a compiled artifact (e.g. strip, format conversion). |
| `options` | `addOptions` — the compile-time `@import("name")` config-constant mechanism. |
| `custom` | Your own `Step` subtype, for anything not covered above. |

## Top-level steps, `dependOn`, and the default step

```zig
pub fn step(b: *Build, name: []const u8, description: []const u8) *Step  // creates a top_level Step
pub fn dependOn(step: *Step, other: *Step) void                          // "step" cannot run before "other" succeeds
pub fn getInstallStep(b: *Build) *Step                                   // the built-in, always-present "install" step
```

A step created with `b.step(...)` and never `dependOn`'d by anything, and never named
explicitly on the command line, simply never executes — `zig build` won't even mention it
except in `--help`'s step list. This is the single most common "why doesn't my step run"
question, and the answer is almost always: nothing points at it.

```zig
const run_step = b.step("run", "Run the application");
const run_exe = b.addRunArtifact(exe);
run_step.dependOn(&run_exe.step);
```

`zig build` alone only executes `install` and whatever `install` transitively depends on
(every `installArtifact` call you made). `zig build run` executes `run` and its dependency
tree instead — and nothing else, unless `run` itself was also wired to depend on `install`
(see the next section for why you usually want that).

## `addRunArtifact` and the install-step-dependency gotcha

```zig
const run_cmd = b.addRunArtifact(exe);
run_cmd.step.dependOn(b.getInstallStep());   // <- easy to forget
if (b.args) |args| run_cmd.addArgs(args);
```

Without the `dependOn(b.getInstallStep())` line, `run_cmd` executes the binary straight out
of `.zig-cache/`, which *usually* matches `zig-out/` but is not guaranteed to (a partially
failed earlier install, a manually deleted `zig-out/`, a CI step that only ran `zig build
run` and never separately verified `zig-out/`). The official `zig init`-generated
`build.zig` does this on purpose, with the comment "By making the run step depend on the
default step, it will be run from the installation directory rather than directly from
within the cache directory" — copy the pattern, not just the call.

`b.args` is `?[][:0]const u8` — non-null only when the user invoked `zig build <step> --
arg1 arg2`; everything after `--` becomes the executable's own argv via `addArgs`.

## Compile-time configuration constants: `addOptions`

```zig
const options = b.addOptions();
options.addOption([]const u8, "version", "1.2.3");
options.addOption(bool, "have_feature", enable_feature);

exe_mod.addOptions("config", options);
```

```zig
// application code
const config = @import("config");
// config.version: []const u8 == "1.2.3"
// config.have_feature: bool
```

Verified end to end, including the override path: with `enable_feature` sourced from
`b.option(bool, "feature", "...") orelse false`, `zig build run` printed `feature=false` by
default and `zig build run -Dfeature=true` printed `feature=true` — this is the standard way
to thread a `-D` flag from the command line into an `@import`-able compile-time constant
inside your program, without environment variables or a separate generated file you have to
remember to `.gitignore`.

## Generating files: `addSystemCommand`, `addWriteFiles`, `addUpdateSourceFiles`

Running an external tool and capturing its output as a build input (adapted from the
current `ziglang.org/learn/build-system` guide):

```zig
const tool_run = b.addSystemCommand(&.{"jq"});
tool_run.addArgs(&.{ b.fmt(".[\"{s}\"]", .{lang}), "-r" });
tool_run.addFileArg(b.path("words.json"));

const output = tool_run.captureStdOut(.{});
b.getInstallStep().dependOn(&b.addInstallFileWithDir(output, .prefix, "word.txt").step);
```

Running a tool that is itself *part of this project* (compiled first, then invoked as a
build step) — this is the standard shape for a codegen binary that produces Zig source
consumed by the rest of the build:

```zig
const tool = b.addExecutable(.{
    .name = "word_select",
    .root_module = b.createModule(.{
        .root_source_file = b.path("tools/word_select.zig"),
        .target = b.graph.host, // must run on the machine doing the build, not the cross target
    }),
});

const tool_step = b.addRunArtifact(tool);
tool_step.addArg("--input-file");
tool_step.addFileArg(b.path("tools/words.json"));
tool_step.addArg("--output-file");
const output = tool_step.addOutputFileArg("person.zig");

const exe = b.addExecutable(.{
    .name = "hello",
    .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
    }),
});
exe.root_module.addAnonymousImport("person", .{ .root_source_file = output });
```

```zig
// src/main.zig
const person = @embedFile("person"); // or @import("person") if it's Zig source
```

`addOutputFileArg` gives you back a `LazyPath` pointing at a file that doesn't exist yet at
configure time — the build runner resolves it once the producing step has actually run,
which is the entire reason `LazyPath` exists as its own type instead of a plain string:
paths to generated content are only valid *after* the make phase reaches that point in the
graph, and the type system tracks that instead of leaving it to convention.

For writing several generated files into one directory at once, `addWriteFiles`:

```zig
const wf = b.addWriteFiles();
_ = wf.addCopyFile(exe.getEmittedBin(), b.fmt("project/{s}", .{exe.out_filename}));
_ = wf.add("project/version.txt", version);

const tar = b.addSystemCommand(&.{ "tar", "czf" });
tar.setCwd(wf.getDirectory());
const out_file = tar.addOutputFileArg("project.tar.gz");
tar.addArgs(&.{"project/"});
b.getInstallStep().dependOn(&b.addInstallFileWithDir(out_file, .prefix, "project.tar.gz").step);
```

And for the "regenerate a file and commit it back to source control" pattern (protocol
bindings, vendored schemas), `addUpdateSourceFiles` writes into your actual source tree
rather than the cache:

```zig
const wf = b.addUpdateSourceFiles();
wf.addCopyFileToSource(generated_protocol_file, "src/protocol.zig");
b.step("update-protocol", "update src/protocol.zig to latest").dependOn(&wf.step);
```

### 0.16.0 note: temporary directories

The old `RemoveDir` step and `Build.makeTempPath` function are both gone with no direct
replacement — they encouraged filesystem mutation during the configure phase, which the Zig
team now treats as a build-correctness bug class. `WriteFile` gained two replacement modes
instead: a **"tmp" mode** (`Build.addTempFiles`) that places output under a `tmp/` cache
subdirectory, skips caching entirely, and deletes itself after a successful build; and a
**"mutate" mode** for steps that need to act against a scratch copy of existing files. If you
inherit a build script calling either removed API, the fix is to re-express the intent as a
`WriteFile` step rather than looking for a drop-in rename.

## Directory conventions

| Path | What lives there | Commit to git? |
|---|---|---|
| `zig-out/` | Default install prefix; `bin/`, `lib/`, `include/` subdirs. Override with `-p`/`--prefix`. | No |
| `.zig-cache/` | Build cache — compiled objects, incremental-compilation state, temp files. Internally split into subdirs like `o/` (compiled outputs), `h/` (cache-hit hash records), `z/`, `tmp/`. | No |
| `zig-pkg/` | **New in 0.16.0.** Project-local, human-browsable copies of fetched dependencies. | Generally no — see `references/build-zig-zon-and-dependencies.md` |

None of these three should be committed as a rule; `.zig-cache/` and `zig-out/` are pure
build output, and `zig-pkg/` is a convenience mirror of content already pinned by hash in
`build.zig.zon`.
