# zig build CLI flags, caching, and real error transcripts

The flag list below is transcribed directly from `zig build --help` run against a real
0.16.0 install, reorganized by category (the tool prints them in one long list). Every
error message quoted in the troubleshooting table was actually triggered and captured, not
paraphrased from documentation.

## Steps

Listed dynamically per-project (whatever you named with `b.step`), plus two that always
exist:

```
install (default)    Copy build artifacts to prefix path
uninstall             Remove build artifacts from prefix path
```

## Project-specific options (`-D`)

These exist only because your `build.zig` called `standardTargetOptions`/
`standardOptimizeOption`/`b.option`; an empty `build.zig` has none of them.

```
-Dtarget=[string]            The CPU architecture, OS, and ABI to build for
-Dcpu=[string]                Target CPU features to add or subtract
-Dofmt=[string]                Target object format
-Ddynamic-linker=[string]       Path to interpreter on the target system
-Doptimize=[enum]                Prioritize performance, safety, or binary size
                                   Debug | ReleaseSafe | ReleaseFast | ReleaseSmall
```

Plus one `-D<name>=<value>` per `b.option` your `build.zig` defines — this is exactly how
`brewcalc`'s `-Dfeature=true` from `references/build-graph-and-custom-steps.md` shows up.

## System integration options

```
--search-prefix [path]     Add a path to look for binaries, libraries, headers
--sysroot [path]             Set the system root directory (usually /)
--libc [file]                 Provide a file which specifies libc paths
--system [pkgdir]              Disable package fetching; enable all integrations
-fsys=[name] / -fno-sys=[name]  Enable/disable a system integration
-fdarling / -fqemu / -frosetta / -fwasmtime / -fwine  Per-emulator integration toggles
                              (Darling/QEMU/Rosetta/wasmtime/Wine — all default off)
--libc-runtimes [path]        Dynamic libc (glibc/musl) for multiple foreign
                               architectures, to broaden QEMU integration
```

These matter for running a just-built foreign-arch/foreign-OS test binary directly via
`zig build test` on your native machine (through QEMU/Rosetta/Darling/Wine) rather than
only cross-*compiling* it — see `cross-compilation-zig-lang` for the target-selection half
of this story.

## Build / watch / fuzz options

```
--release[=mode]              Shorthand for -Doptimize; mode is fast|safe|small (or bare
                               --release for the project's own default release mode)
-j<N>                         Limit concurrent jobs (default: all CPU cores)
--maxrss <bytes>               Limit memory usage (default: available memory)
--skip-oom-steps                Skip (instead of failing) steps that would exceed --maxrss
--test-timeout <timeout>        Kill and fail a unit test that exceeds this duration
                                 (unit required: ns, us, ms, s, m, h)
--watch                        Continuously rebuild when source files change
--debounce <ms>                 Delay before rebuilding after a change is detected
--webui[=ip]                    Enable the web interface on the given IP
--fuzz[=limit]                  Continuously fuzz unit tests; limit supports K/M/G suffixes;
                                 implies --webui when no limit given
--time-report                   Force a full rebuild with per-file compile-time detail
                                 (implies --webui)
-fincremental / -fno-incremental  Enable/disable incremental compilation
```

`--release=fast` is sugar for `-Doptimize=ReleaseFast` — verified: `zig build --release=fast`
on the `brewcalc` example produced a real `ReleaseFast`-optimized Mach-O binary. For what
each mode actually changes at the language level (bounds checks, overflow checks, `unreachable`
behavior), see `build-modes-zig-lang` — this skill only covers how the flag reaches your
build graph.

## Package management options

```
--fetch[=mode]     Fetch the dependency tree (mode: needed [default] | all) and exit
--fork=[path]       Override one or more projects from the dependency tree by local path
```

Full mechanics and real transcripts for both are in
`references/build-zig-zon-and-dependencies.md`.

## Error/output formatting

```
--error-style [style]        verbose (default) | minimal | verbose_clear | minimal_clear
                              _clear variants clear the terminal on rebuild under --watch.
                              Falls back to $ZIG_BUILD_ERROR_STYLE if unset. Replaces the
                              removed --prominent-compile-errors (equivalent to
                              --error-style minimal).
--multiline-errors [style]    indent (default) | newline | none — how multi-line error
                               messages are aligned. Falls back to
                               $ZIG_BUILD_MULTILINE_ERRORS if unset.
--summary [mode]               all | new (omit cached) | failures (default, short-lived) |
                                line (default, long-lived) | none
```

The two `$ZIG_BUILD_*` environment variables are real — verified present (as `null` when
unset) in `zig env`'s own output on this install — so a team can standardize on
`export ZIG_BUILD_ERROR_STYLE=minimal` in a shared shell profile instead of every developer
remembering the flag.

Verified real `--summary all` output shape (from the `brewcalc` example — see
`references/multi-artifact-workspace.md` for the full transcript):

```
Build Summary: 7/7 steps succeeded
install success
+- install core success
|  +- compile lib core Debug native success 183ms MaxRSS:87M
...
```

Verified real `--test-timeout` output shape (from the 0.16.0 release notes, a slow-test
scenario):

```
$ zig build test --test-timeout 500ms
test
└─ run test 1 pass, 2 timeout (3 total)
error: 'main.test.first slow test' timed out after 499.491ms
error: 'main.test.second slow test' timed out after 499.609ms
```

## Advanced / debugging options

```
-freference-trace[=num] / -fno-reference-trace   How many reference-trace lines per error
-fallow-so-scripts / -fno-allow-so-scripts (default: no)  Whether .so files may be ld scripts
--build-file [file]            Override path to build.zig
--cache-dir [path]              Override the local cache directory (default .zig-cache)
--global-cache-dir [path]        Override the global cache directory
--zig-lib-dir [arg]               Override the Zig lib directory
--build-runner [file]             Override the build runner implementation
--seed [integer]                   Seed for dependency-traversal shuffling (default: random)
--build-id[=style]                  fast | sha1/tree | md5 | uuid | 0x[hex] | none (default)
--debug-log [scope] / --debug-pkg-config / --debug-rt
--verbose-link / --verbose-air / --verbose-llvm-ir[=file] / --verbose-llvm-bc=[file] /
--verbose-cimport / --verbose-cc / --verbose-llvm-cpu-features
```

You will rarely need this section day to day; `--verbose-cc`/`--verbose-link` earn their
keep when a `zig cc`/linker invocation embedded inside `zig build` is doing something
unexpected and you need the literal command line it ran.

## `.zig-cache/` internals (what you're looking at when you `ls` it)

Real subdirectories observed on disk after a build: `o/` (compiled object/artifact outputs,
keyed by content hash), `h/` (cache-hit manifests — hashes of inputs mapped to whether a
previous output can be reused), `z/`, and `tmp/` (scratch space for in-progress steps,
cleaned up after a successful build). None of this is meant to be human-navigated; if a
build is misbehaving in a way that smells like a stale cache, `rm -rf .zig-cache` and rebuild
before spending time investigating further — the whole point of content-addressed caching is
that a full rebuild from clean is always correct, just slower.

## Troubleshooting: real captured errors and their fixes

| Symptom (verbatim, captured) | Cause | Fix |
|---|---|---|
| `error: missing top-level 'fingerprint' field; suggested value: 0x289f613929e2a8cf` | `build.zig.zon` has no `fingerprint`, or you deleted it. | Paste in exactly the suggested value the compiler printed — don't invent one. See `references/build-zig-zon-and-dependencies.md`. |
| `error: invalid fingerprint: 0x1122334455667788; if this is a new or forked package, use this value: 0x4c260b8d4aebb068` | You hand-wrote a `fingerprint` value instead of copying one the compiler generated — verified live by literally typing in an arbitrary 64-bit hex value. The field isn't free-form; it embeds a checksum the compiler validates. | Same fix as the missing-field case: use the suggested value, never invent one. |
| `error: root source file struct 'fs' has no member named 'File'` (from code like `std.fs.File.stdout()`) | 0.16.0 relocated `std.fs.File` to `std.Io.File` as part of the standard-library I/O rewrite. | For build-system-focused code, sidestep it entirely with `std.debug.print`. For real stdout/stdin work, adopt the `std.process.Init`/`std.Io.File.Writer` pattern `zig init` now scaffolds. |
| `thread NNNN panic: no dependency named '<x>' in '<path>/build.zig.zon'. All packages used in build.zig must be declared in this file` | `b.dependency("<x>", ...)` (or `lazyDependency`) called with a name that isn't a key in your own `.dependencies` table. | Add the entry (usually via `zig fetch --save <url>`, not by hand) or fix the typo — the name passed to `b.dependency` must match your *own* manifest's key, not the upstream project's package name. |
| `panic: dependency '<x>' is marked as lazy in build.zig.zon which means it must use the lazyDependency function instead` | Manifest has `.lazy = true` for `<x>`, but `build.zig` calls the eager `b.dependency("<x>", ...)`. | Switch to `if (b.lazyDependency("<x>", .{...})) |dep| { ... }` and handle the `null` case. |
| `panic: unable to find module '<name>'` (from `Dependency.module(name)`) | The name passed to `.module(...)` doesn't match any `b.addModule(name, ...)` the dependency itself registered — commonly because the dependency used `createModule` (unregistered) for what you expected to be importable, or you guessed the wrong name. | Check the dependency's own `build.zig` for its actual `addModule` call and copy that exact string; it does not have to match the dependency's package `name`. |
| `panic: unable to find artifact '<name>'` (from `Dependency.artifact(name)`) — panic also logs every available artifact name it *did* find | Requested an installed artifact name that doesn't exist in the dependency, or it was never `installArtifact`'d there at all. | Read the "available artifact" lines the panic itself prints and use one of those. |
| A `build.zig.zon` with `.name = "foo"` (a string) fails outright on 0.16.0 | Manifest predates 0.14.0's enum-literal requirement, or was hand-written incorrectly. | Change to `.name = .foo` (must be a valid Zig identifier). |
| Hash mismatch error on `zig fetch`/`zig build` for a dependency you edited the `url` of | You changed `.url` but left the old `.hash` in place — the tool refuses to trust that the new URL's content matches the old hash. | Delete the `.hash` line and re-run `zig fetch --save <new-url>` (or `zig build`, which will report the correct hash to paste in) rather than editing the hash by hand. |
| `zig build run` (or any step) silently "does nothing" | The step you meant to run was never named on the command line, and nothing else `dependOn`s it — `zig build` alone only walks `install`'s dependency tree. | Run `zig build --help` to confirm the step's real name, and pass it explicitly: `zig build <name>`. |
| A step you wired to depend on `install` runs stale output | Missing `run_cmd.step.dependOn(b.getInstallStep())` on a `Run` step — it executed the cache copy, not `zig-out/`. | Add the `dependOn` line, matching the `zig init`-generated template. |
| `-Doptimize=ReleaseFast` seems to have no effect | A module's `Module.CreateOptions` hardcodes `.optimize = .SomeMode` directly instead of using the `optimize` value returned by `standardOptimizeOption`. | Thread the `standardOptimizeOption` return value through instead of a literal; use `preferred_optimize_mode` if you want a different *default* while still honoring `-Doptimize`. |
