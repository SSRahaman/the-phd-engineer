# Modules and artifacts — addModule, createModule, addExecutable, addLibrary, addTest

All field tables below were extracted directly from the installed Zig 0.16.0 standard
library source (`lib/zig/std/Build.zig` and `lib/zig/std/Build/Module.zig`), and every
code sample was actually compiled. Line numbers will drift release to release; the field
names and defaults are what matters and were verified against the real struct
definitions, not documentation prose.

## The one distinction that matters: `addModule` vs `createModule`

A `Module` is a collection of source files plus compilation options (target, optimize,
libc linkage, sanitizers, and so on). Both functions build a `Module`, from the identical
`Module.CreateOptions` struct — the only difference is **registration**:

```zig
pub fn addModule(b: *Build, name: []const u8, options: Module.CreateOptions) *Module
pub fn createModule(b: *Build, options: Module.CreateOptions) *Module
```

- **`b.addModule(name, opts)`** registers the resulting `Module` in the builder under
  `name`. This is what makes it visible to *other* packages: when a consumer writes
  `b.dependency("your_pkg", .{}).module("your_module_name")`, it is looking this table
  up. Use `addModule` for anything you intend to be `@import`-able by a dependency.
- **`b.createModule(opts)`** builds an anonymous `Module` with no such registration. Use
  it for an executable's or test's own root module, or any module that is purely internal
  to this build — nothing outside this `build.zig` can ever reach it by name.

A module exposed only via `createModule` is not a bug by itself, but if you meant it to be
importable by a dependency and used `createModule`, `Dependency.module(name)` will panic
with `unable to find module '<name>'` — that panic is your signal to switch to `addModule`.

## `Module.CreateOptions` — the full verified field list

```zig
pub const CreateOptions = struct {
    root_source_file: ?LazyPath = null,
    imports: []const Import = &.{},
    target: ?std.Build.ResolvedTarget = null,
    optimize: ?std.builtin.OptimizeMode = null,
    link_libc: ?bool = null,
    link_libcpp: ?bool = null,
    single_threaded: ?bool = null,
    strip: ?bool = null,
    unwind_tables: ?std.builtin.UnwindTables = null,
    dwarf_format: ?std.dwarf.Format = null,
    code_model: std.builtin.CodeModel = .default,
    stack_protector: ?bool = null,
    stack_check: ?bool = null,
    sanitize_c: ?std.zig.SanitizeC = null,
    sanitize_thread: ?bool = null,
    fuzz: ?bool = null,
    valgrind: ?bool = null,
    pic: ?bool = null,
    red_zone: ?bool = null,
    omit_frame_pointer: ?bool = null,
    error_tracing: ?bool = null,
    no_builtin: ?bool = null,
};

pub const Import = struct {
    name: []const u8,
    module: *Module,
};
```

Practical notes on the fields you'll actually touch:

- **`root_source_file`** is a `LazyPath`, not a raw string — build with `b.path("src/main.zig")`
  (a path relative to the build root), never a bare string literal. `null` is legal for a
  module made only of C source files added via `addCSourceFile(s)`.
- **`imports`** is how you wire another module in *at creation time*: `.{ .name = "core",
  .module = core_mod }`. The equivalent imperative form, useful when the import isn't known
  until later in `build()`, is `Module.addImport(name, module)` — see below.
- **`target`/`optimize` are both optional (`?`).** A module meant only to be imported by
  something else can omit them; anything that becomes the `root_module` of a `Compile` step
  (an executable, library, or test binary) needs them resolved, directly or by inheriting
  from the importer — in practice, always pass both when the module might ever be tested or
  compiled standalone with `addTest`.
- Every other field defaults to `null`/inert — you only set `strip`, `single_threaded`,
  `sanitize_c`, `valgrind`, `pic`, `red_zone`, `omit_frame_pointer`, `stack_protector`,
  `stack_check`, or `code_model` when you have a specific reason (embedded target, security
  hardening, or a sanitizer build). This skill doesn't cover their runtime semantics in
  depth — that's `build-modes-zig-lang`-adjacent territory; the point here is that they live
  on the *module*, not on the executable/library wrapping it.

## `Module` methods (C interop and cross-module linking live here)

```zig
pub fn addImport(m: *Module, name: []const u8, module: *Module) void
pub fn linkLibrary(m: *Module, library: *Step.Compile) void
pub fn linkSystemLibrary(m: *Module, name: []const u8, options: LinkSystemLibraryOptions) void
pub fn linkFramework(m: *Module, name: []const u8, options: LinkFrameworkOptions) void
pub fn addIncludePath(m: *Module, lazy_path: LazyPath) void
pub fn addCSourceFile(m: *Module, source: CSourceFile) void
pub fn addCSourceFiles(m: *Module, options: AddCSourceFilesOptions) void
```

A common confusion coming from other build systems: in Zig 0.16.0 you configure C interop
and cross-module linking **on the `Module`**, not on the `Step.Compile` (executable/library)
that wraps it. If you have an executable `exe`, its own root module is `exe.root_module`, so
`exe.root_module.linkSystemLibrary("z", .{})` is the idiom you'll see in real code — there is
no `exe.linkSystemLibrary(...)` shortcut.

```zig
const exe = b.addExecutable(.{
    .name = "zip",
    .root_module = b.createModule(.{
        .root_source_file = b.path("zip.zig"),
        .target = b.graph.host,
        .link_libc = true,
    }),
});
exe.root_module.linkSystemLibrary("z", .{});
b.installArtifact(exe);
```

`b.graph.host` above is the `ResolvedTarget` for the machine actually *running* the build —
use it for build-time helper tools that must execute on the host regardless of what target
the rest of the project is being cross-compiled for. Contrast with `target` from
`standardTargetOptions`, which is whatever the *user* asked to build for.

## `addExecutable` / `ExecutableOptions` — verified fields

```zig
pub fn addExecutable(b: *Build, options: ExecutableOptions) *Step.Compile

pub const ExecutableOptions = struct {
    name: []const u8,
    root_module: *Module,
    version: ?std.SemanticVersion = null,
    linkage: ?std.builtin.LinkMode = null,
    max_rss: usize = 0,
    use_llvm: ?bool = null,
    use_lld: ?bool = null,
    zig_lib_dir: ?LazyPath = null,
    win32_manifest: ?LazyPath = null,
};
```

`name` and `root_module` are the only two you need for the overwhelming majority of
projects. `use_llvm`/`use_lld` let you force or forbid the LLVM backend / LLD linker per
artifact (useful for comparing against Zig's native x86_64/aarch64 backends or the new ELF
linker); `max_rss` caps memory use for that one compilation, feeding into `--skip-oom-steps`.

## `addLibrary` / `LibraryOptions` — verified fields, and why there's only one function now

```zig
pub fn addLibrary(b: *Build, options: LibraryOptions) *Step.Compile

pub const LibraryOptions = struct {
    linkage: std.builtin.LinkMode = .static,
    name: []const u8,
    root_module: *Module,
    version: ?std.SemanticVersion = null,
    max_rss: usize = 0,
    use_llvm: ?bool = null,
    use_lld: ?bool = null,
    zig_lib_dir: ?LazyPath = null,
    win32_manifest: ?LazyPath = null,
    win32_module_definition: ?LazyPath = null,
};
```

Zig 0.14.0 (~March 2025) merged the old `addStaticLibrary`/`addSharedLibrary` pair into this
single `addLibrary`, which picks static vs. dynamic via the `linkage` field instead of the
function you call — and by 0.16.0 the old functions are gone from `std.Build` entirely
(confirmed: `grep -n "addStaticLibrary\|addSharedLibrary" std/Build.zig` on the installed
0.16.0 source returns nothing). **`linkage` defaults to `.static` if you omit it.**

```zig
// Static library — also verified as part of the multi-artifact example,
// see references/multi-artifact-workspace.md
const core_lib = b.addLibrary(.{
    .name = "core",
    .linkage = .static,
    .root_module = core_mod,
});
b.installArtifact(core_lib);

// Dynamic (shared) library with a version, for a versioned .so/.dylib/.dll
const libfizzbuzz = b.addLibrary(.{
    .name = "fizzbuzz",
    .linkage = .dynamic,
    .version = .{ .major = 1, .minor = 2, .patch = 3 },
    .root_module = b.createModule(.{
        .root_source_file = b.path("fizzbuzz.zig"),
        .target = target,
        .optimize = optimize,
    }),
});
b.installArtifact(libfizzbuzz);
```

To link a library into an executable, call `linkLibrary` on the *module*, not the compile
step: `exe.root_module.linkLibrary(libfizzbuzz)`.

## `addTest` / `TestOptions`

```zig
pub fn addTest(b: *Build, options: TestOptions) *Step.Compile
```

`addTest` compiles the `test` blocks reachable from a `root_module` into a standalone test
binary; it does not run them by itself — you still need `b.addRunArtifact(...)` and a step
to invoke it (mechanics in `references/build-graph-and-custom-steps.md`; assertion APIs and
leak detection are `testing-leak-detection-zig-lang`'s scope, not this skill's). The field
you'll reach for beyond `root_module` is `filters: []const []const u8`, which restricts the
binary to tests whose name contains one of the given substrings — this is what backs
`zig build test -Dtest-filter=foo` in projects that expose it as a `b.option`.

Because test binaries only test **one** module at a time, a project with a `core` module and
a `cli`/`gui` executable typically defines *multiple* test artifacts — one per module — and
aggregates them under one `test` step with several `dependOn` calls (real, verified example
in `references/multi-artifact-workspace.md`).

## `standardTargetOptions` / `standardOptimizeOption`

```zig
pub const StandardTargetOptionsArgs = struct {
    whitelist: ?[]const Target.Query = null,
    default_target: Target.Query = .{},
};
pub fn standardTargetOptions(b: *Build, args: StandardTargetOptionsArgs) ResolvedTarget

pub const StandardOptimizeOptionOptions = struct {
    preferred_optimize_mode: ?std.builtin.OptimizeMode = null,
};
pub fn standardOptimizeOption(b: *Build, options: StandardOptimizeOptionOptions) std.builtin.OptimizeMode
```

These two calls are what expose the `-Dtarget=<triple>`/`-Dcpu=<features>` and
`-Doptimize=<mode>` flags (plus the `--release[=fast|safe|small]` shorthand) on `zig build
--help` at all — skip them and your project silently only ever builds native Debug. Two
build-graph-level knobs worth knowing:

- `whitelist` restricts which `-Dtarget` values are accepted at all — useful for a project
  that only ever ships to a fixed set of platforms; an out-of-list target becomes a build
  error instead of silently attempting to compile.
- `preferred_optimize_mode` changes the *default* `-Doptimize` a user gets when they don't
  pass one, without removing their ability to override it. A project that instead hardcodes
  `.optimize = .ReleaseFast` directly on a module (bypassing `standardOptimizeOption`
  entirely) makes `-Doptimize` do nothing — a real, easy-to-hit trap when copy-pasting a
  `Module.CreateOptions` literal without noticing the `optimize` field was pinned.

For the full `-Dtarget` cross-compilation matrix (triples, glibc/musl selection, a
multi-target release loop) see `cross-compilation-zig-lang`. For exactly what each
optimize mode strips at runtime, see `build-modes-zig-lang`.

## `installArtifact` and installing to a custom location

```zig
b.installArtifact(exe); // shorthand for the common case
```

is sugar for creating an `InstallArtifact` step targeting the default prefix (`zig-out/`,
override with `-p`/`--prefix`) and adding it as a dependency of `b.getInstallStep()`. For a
release matrix that installs multiple targets side by side under target-triple-named
subdirectories — verified against the current `ziglang.org/learn/build-system` guide and
matching 0.16.0's `Target.Query.zigTriple`:

```zig
const targets: []const std.Target.Query = &.{
    .{ .cpu_arch = .aarch64, .os_tag = .macos },
    .{ .cpu_arch = .x86_64, .os_tag = .linux, .abi = .musl },
    .{ .cpu_arch = .x86_64, .os_tag = .windows },
};

pub fn build(b: *std.Build) !void {
    for (targets) |t| {
        const exe = b.addExecutable(.{
            .name = "hello",
            .root_module = b.createModule(.{
                .root_source_file = b.path("hello.zig"),
                .target = b.resolveTargetQuery(t),
                .optimize = .ReleaseSafe,
            }),
        });
        const target_output = b.addInstallArtifact(exe, .{
            .dest_dir = .{ .override = .{ .custom = try t.zigTriple(b.allocator) } },
        });
        b.getInstallStep().dependOn(&target_output.step);
    }
}
```

This is a release-packaging pattern, not the primary cross-compilation workflow — see
`cross-compilation-zig-lang` if that's what you're actually trying to do.
