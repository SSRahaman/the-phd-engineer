# build.zig.zon and dependencies — manifest schema, fingerprints, fetch, b.dependency

Every claim in this file was checked against a real 0.16.0 compiler: `zig init`'s actual
generated output, a real `zig fetch --save` against the live `ziglibs/known-folders`
package, and the real `build.zig.zon` of that package as published. Nothing here is
reconstructed from older Zig versions' docs.

## Is `build.zig.zon` even required?

No. Verified directly: a `build.zig` with zero calls to `b.dependency`/`b.lazyDependency`,
in a directory with no `build.zig.zon` at all, builds fine. You need the manifest only when
either (a) your project has dependencies to fetch, or (b) you want your project to be
`zig fetch`-able by someone else (its `name`/`fingerprint`/`paths` describe what gets
published). A `core`+`cli`+`gui` single-package workspace with no third-party dependencies
legitimately has no `build.zig.zon` — see `references/multi-artifact-workspace.md`.

## The current schema, field by field

This is the real, fully-commented file `zig init` generates on 0.16.0 (comments trimmed for
space; the full comments in the actual generated file are worth reading once):

```zig
.{
    // Default name used by consumers of this package (the key in *their*
    // `.dependencies` table after `zig fetch --save`). Must be a valid Zig
    // identifier, written as an enum literal — see the note below.
    .name = .brewcalc,

    // Semantic version of this package. Not yet used for dedup by the
    // toolchain (per the in-file comment: "In a future version of Zig it
    // will be used for package deduplication").
    .version = "0.0.0",

    // Globally unique package identity, paired with `name`. Auto-generated
    // by the toolchain the first time you build; delete the field and run
    // `zig build` to get a fresh one (only do this when intentionally
    // forking an unmaintained project — see "Fingerprint" below).
    .fingerprint = 0x9a22cca28ea30cac,

    // Earliest Zig version this package claims to support. Advisory only —
    // see "minimum_zig_version is not enforced" below.
    .minimum_zig_version = "0.16.0",

    // Optional. Each entry needs (url + hash) OR path, never both.
    .dependencies = .{
        //.example = .{
        //    .url = "https://example.com/foo.tar.gz",
        //    .hash = "...",
        //    .path = "foo",
        //    .lazy = false,
        //},
    },

    // Inclusion allowlist for what's hashed and shipped to consumers.
    .paths = .{
        "build.zig",
        "build.zig.zon",
        "src",
    },
}
```

### `.name` must be an enum literal, and it's a hard error now

`.name = .brewcalc`, never `.name = "brewcalc"`. This changed from "convention" to
**enforced**: as of 0.16.0, `zig build` fails outright if a dependency's manifest has a
string name instead of an enum literal, or is missing `fingerprint`. If you're staring at a
`build.zig.zon` copied from an older tutorial with `.name = "foo"`, that alone is enough to
break the build on 0.16.0.

### `fingerprint` — what it's for and how to regenerate it

`fingerprint` is a 64-bit value combining a package-id component and a checksum; together
with `name` it's how the toolchain tells "package X, new version" apart from "an entirely
different package that happens to reuse the name X". **Never hand-write one.** Delete the
field (comment or line) and run `zig build` — the compiler computes and prints the exact
value to paste back in. Verified live, on a real project:

```
$ zig build
/path/to/build.zig.zon:1:2: error: missing top-level 'fingerprint' field; suggested value: 0x289f613929e2a8cf
.{
 ^
```

Only regenerate an existing package's fingerprint when deliberately hard-forking an
unmaintained upstream project — changing it while claiming to be the same project is, in
the toolchain's own documentation language, "hostile": it tries to hijack the original
project's identity in every downstream dependency tree.

### `minimum_zig_version` is not enforced — enforce it yourself

The compiler does not refuse to build a package whose `minimum_zig_version` exceeds the
running toolchain. If you actually need that protection, do what the real, actively
maintained `ziglibs/known-folders` package does — read the field back out of its own
manifest at comptime and `@compileError` if the running compiler is too old:

```zig
const std = @import("std");
const builtin = @import("builtin");

const minimum_zig_version = std.SemanticVersion.parse(
    @import("build.zig.zon").minimum_zig_version,
) catch unreachable;

pub fn build(b: *std.Build) void {
    comptime if (builtin.zig_version.order(minimum_zig_version) == .lt) {
        @compileError(std.fmt.comptimePrint(
            \\Your Zig version does not meet the minimum build requirement:
            \\  required Zig version: {[minimum_zig_version]f}
            \\  actual   Zig version: {[current_version]f}
            \\
        , .{
            .current_version = builtin.zig_version,
            .minimum_zig_version = minimum_zig_version,
        }));
    };
    // ... rest of build()
}
```

`@import("build.zig.zon")` is legal Zig — the manifest is parsed as a normal ZON literal and
importable like any other data file, which is exactly how this guard reads its own
declared minimum back out without duplicating the version string.

### `.paths` is an allowlist, not an exclusion list

Only files reachable from an entry in `paths` are included in the content hash and shipped
to a consumer; everything else on disk is invisible to `zig fetch`/`zig build --fetch` even
though it's sitting right next to your other files. Listing a directory (like `"src"`)
recursively includes everything under it, so new files added under an already-listed
directory are automatically picked up — the actual trap is a *new top-level* directory
(an `"assets"` folder, say) that nobody added to `paths`.

## The content-hash format

`zig fetch --save` writes a hash string, not a bare sha256 hex digest. A real, live-captured
example (fetching `ziglibs/known-folders`'s `master` branch tarball on 0.16.0):

```
$ zig fetch --save https://github.com/ziglibs/known-folders/archive/refs/heads/master.tar.gz
```

produced this dependency entry:

```zig
.dependencies = .{
    .known_folders = .{
        .url = "https://github.com/ziglibs/known-folders/archive/refs/heads/master.tar.gz",
        .hash = "known_folders-0.0.0-Fy-PJsbKAACbDh9bBxR0MMThxZSS6A9RH4apWphNHY70",
    },
},
```

The hash is a structured string — `<package-name>-<version>-<encoded-digest>` — derived from
the fetched package's own declared `name`/`version` plus a digest over the files selected by
its `paths`. **Treat it as opaque and always obtain it via `zig fetch`**, never by copying a
hash from one URL onto a different one: the tool's own in-file comment is explicit about why
— "packages do not come from a `url`; they come from a `hash`. `url` is just one of many
possible mirrors." If a URL's contents change without the hash being updated, `zig build`
refuses to proceed with a hash-mismatch error rather than silently using different bytes.

## Consuming a dependency: `b.dependency` and `Dependency`

```zig
pub fn dependency(b: *Build, name: []const u8, args: anytype) *Dependency
pub fn lazyDependency(b: *Build, name: []const u8, args: anytype) ?*Dependency

pub const Dependency = struct {
    pub fn module(d: *Dependency, name: []const u8) *Module
    pub fn artifact(d: *Dependency, name: []const u8) *Step.Compile
    pub fn namedWriteFiles(d: *Dependency, name: []const u8) *Step.WriteFile
    pub fn namedLazyPath(d: *Dependency, name: []const u8) LazyPath
    // ...
};
```

`name` must match a key already declared in *your* `build.zig.zon`'s `.dependencies` table —
verified live: calling `b.dependency("nope_not_declared", .{})` for an undeclared name
panics with `no dependency named 'nope_not_declared' in '<path>/build.zig.zon'. All
packages used in build.zig must be declared in this file`, plus a real stack trace pointing
at the offending `b.dependency(...)` call site. `args` (an `anytype` struct literal, usually
`.{ .target = target, .optimize = optimize }`) is not decorative — it is forwarded as that
dependency's *own* build options, exactly as if you'd passed them as `-D` flags to its
`build.zig`. If a dependency exposes its own custom `b.option`, you set it here too, e.g.
`b.dependency("somepkg", .{ .target = target, .optimize = optimize, .some_flag = true })`.

Full, real, verified round trip — fetching `known-folders` and consuming its module:

```zig
// build.zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const known_folders = b.dependency("known_folders", .{
        .target = target,
        .optimize = optimize,
    });

    const exe = b.addExecutable(.{
        .name = "app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "known-folders", .module = known_folders.module("known-folders") },
            },
        }),
    });
    b.installArtifact(exe);
}
```

```zig
// src/main.zig
const std = @import("std");
const known_folders = @import("known-folders");

pub fn main() !void {
    const which: known_folders.KnownFolder = .cache;
    std.debug.print("asking for known folder: {t}\n", .{which});
}
```

`zig build run` on this produced, verbatim: `asking for known folder: cache`. Note the
module name passed to `.module("known-folders")` and used in `@import("known-folders")` is
whatever the **dependency itself** chose in its own `b.addModule("known-folders", ...)` —
it does not have to match the `.known_folders` key in your `build.zig.zon` (that key is
just your local alias for the package as a whole, used only by `b.dependency(name, ...)`).

### Lazy dependencies

```zig
.dependencies = .{
    .big_optional_thing = .{ .url = "...", .hash = "...", .lazy = true },
},
```

```zig
if (b.lazyDependency("big_optional_thing", .{ .target = target, .optimize = optimize })) |dep| {
    exe_mod.addImport("big_optional_thing", dep.module("big_optional_thing"));
}
```

`lazyDependency` returns `null` and *does not fetch the package* unless something in this
build actually needs it (e.g. gated behind a `b.option` the user opted into) — the classic
use case is a large, platform-specific, or rarely-needed dependency you don't want every
consumer to pay for. Calling `b.dependency(...)` (the eager form) on a package marked
`.lazy = true` in the manifest is itself an error: verified panic text is `dependency
'<name>' is marked as lazy in build.zig.zon which means it must use the lazyDependency
function instead`.

### Path dependencies (local, unhashed)

```zig
.dependencies = .{
    .core = .{ .path = "../core" },
},
```

`path` and `url`/`hash` are mutually exclusive. A path dependency has no hash computed and
is resolved directly on disk — this is how you wire together a **multi-package monorepo**
(several sibling directories, each with its own `build.zig.zon`) as opposed to the simpler
single-package multi-artifact shape most projects want; see
`references/multi-artifact-workspace.md` for when the extra packages are worth it.

## 0.16.0-specific package-manager mechanics

- **Project-local `zig-pkg/` directory.** As of 0.16.0, fetched dependencies land in a
  `zig-pkg/` directory next to your `build.zig`, not only the global cache — verified by
  running `zig fetch --save` and observing the directory appear. The stated intent (from the
  release notes) is to make dependencies easy to inspect, grep, and even temporarily swap for
  a local git clone; generally don't commit `zig-pkg/` to source control. Internally, after
  fetching, the package is filtered by its own `paths` and recompressed into
  `$ZIG_GLOBAL_CACHE_DIR/p/<hash>.tar.gz` so a second fetch anywhere on the same machine
  doesn't hit the network again.
- **`zig build --fetch[=needed|all]`** recursively fetches the whole dependency tree and
  exits without building — `needed` (default) fetches only non-lazy deps plus any lazy ones
  actually referenced; `all` forces every lazy dependency too. Run this once and `zig build`
  no longer needs network access.
- **`zig build --fork=<path>`** temporarily overrides one dependency in the tree with a local
  directory containing its own `build.zig.zon` — matched by `name` + `fingerprint`, ignoring
  version, and only for the lifetime of that one invocation (drop the flag, you're back to
  the fetched tree). It refuses to match if the fingerprint doesn't correspond to any package
  actually in your tree, so you can't silently point at the wrong project. This is the
  0.16.0-era answer to "I need to patch a dependency and iterate without re-publishing it."
