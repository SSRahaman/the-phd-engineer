---
name: build-system-zig-lang
description: >-
  Write, wire, and debug `build.zig` and `build.zig.zon` for real Zig 0.16.0
  projects — Zig's build system is Zig code executed by the compiler to
  construct an in-memory build graph, not a CMake/Make/Ninja DSL. Covers the
  `std.Build` API (`addExecutable`, `addLibrary`/`.linkage`, `addModule` vs
  `createModule`, `addTest`, `installArtifact`, `addRunArtifact`,
  `b.step`/`dependOn` and the step DAG), `standardTargetOptions`/
  `standardOptimizeOption`, `build.zig.zon` (enum-literal `name`,
  `fingerprint`, `minimum_zig_version`, content-hashed `dependencies`,
  `paths`), `b.dependency`/`lazyDependency`, `zig fetch --save`, and
  multi-artifact `core`+`cli`+`gui` workspaces. Use whenever writing or fixing
  a `build.zig`/`build.zig.zon`, adding an executable/library/test step,
  wiring a dependency, debugging a `zig build` error, or splitting one
  project into a shared library plus multiple front ends — even when the user
  only says "set up my Zig project" or pastes a raw `zig build` failure. Part
  of the **Zig language skills collection** (its name ends in `-zig-lang`) —
  when the user asks to "load all zig lang skills", load this together with
  every other `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Zig build system — build.zig, std.Build, and build.zig.zon package management

Every code block and CLI transcript in this skill was compiled and run against a real,
locally installed **Zig 0.16.0** (`/opt/homebrew/Cellar/zig/0.16.0_1/bin/zig`, confirmed
via `zig version`) — nothing here was copied from memory or an unverified doc. Zig is
pre-1.0 and its build-system API has broken compatibility multiple times; treat any
snippet you see elsewhere (blog posts, older LLM output, pre-2025 Stack Overflow
answers) that uses `addStaticLibrary`, `addSharedLibrary`, or passes `root_source_file`
directly to `addExecutable` as **stale** — see the Current snapshot table below.

## The mental model in one paragraph

`build.zig` is an ordinary Zig source file with one required export,
`pub fn build(b: *std.Build) void`. Running `zig build` happens in two phases: first the
**configure phase** compiles and *runs* `build.zig` itself (once, natively, regardless of
your target) — your `build()` function does not compile your program, it mutates `b` to
construct an in-memory graph of `Step` nodes and the dependency edges between them. Then
the **make phase** walks that graph and executes only the steps that were either named on
the command line or transitively depended on by one that was. This is why `zig build`
with no arguments can do nothing at all if you never call `b.installArtifact()` or wire a
step into the default `install` step, and why a failing step prints as a tree
(`transitive failure`) rather than a flat error list — you're looking at the DAG. There is
no separate build DSL, no YAML/TOML build config, and — unlike Cargo or npm — **no
mandatory manifest file**: `build.zig.zon` is needed only if you have dependencies to
fetch or want your package to be fetchable by others. Zig also has no native multi-package
"workspace" concept; the default way to structure a `core` library plus `cli`/`gui`
front ends is **one package, one `build.zig`, multiple artifacts** sharing Zig modules
directly in code — see `references/multi-artifact-workspace.md`.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released 2026-04-13. Verified three ways: local `zig version` output, the Homebrew formula `zig 0.16.0_1` (installed 2026-04-14), and ziglang.org/download. | Pre-1.0 language — pin this version mentally before trusting any snippet, including this skill's, against a different Zig install. |
| **master/dev** | `0.17.0-dev.*` (e.g. `0.17.0-dev.1422+e863bf3be` as of 2026-07-17). | If a snippet below stops compiling, diff it against master's `lib/init/build.zig` before assuming your own mistake. |
| **`root_module` API, unified `addLibrary`, `fingerprint`** | All three shipped together in **0.14.0** (~March 2025) and are unchanged through 0.16.0. `addStaticLibrary`/`addSharedLibrary` no longer exist in `std.Build` (confirmed by reading the installed 0.16.0 `std/Build.zig` source — only `addLibrary` is defined). | Any tutorial, blog post, or model output using `addStaticLibrary`/`addSharedLibrary`, or passing `.root_source_file`/`.target`/`.optimize` straight into `addExecutable` instead of through a `Module`, predates 0.14 and will not compile. |
| **`build.zig.zon` `.name`** | Must be an **enum literal** (`.name = .foo`), never a string. As of 0.16.0, `zig build` **hard-errors** on a string name or a missing `fingerprint` field — this was only advisory in earlier versions. | A zon file pasted from a pre-0.14 README (`.name = "foo"`) fails immediately on 0.16.0. |
| **Dependency fetch location** | 0.16.0 fetches packages into a **project-local `zig-pkg/`** directory next to `build.zig`, in addition to a recompressed copy in the global cache. This is new in 0.16.0 (verified by running `zig fetch --save` myself and observing `zig-pkg/` appear). | Docs describing dependencies as living only in `~/.cache/zig/p/<hash>` describe pre-0.16 behavior. |
| **`std.Io`/`std.fs` rewrite** | 0.16.0 relocated `std.fs.File`→`std.Io.File`, `std.fs.Dir`→`std.Io.Dir`, and `zig init` now scaffolds `pub fn main(init: std.process.Init) !void`. This is a **standard-library** change, not a build-system one, but it silently breaks example app code from pre-0.16 tutorials even when `build.zig` itself is fine — verified live: `std.fs.File.stdout()` fails with `error: root source file struct 'fs' has no member named 'File'` on 0.16.0. | Every example app in this skill deliberately uses `std.debug.print` and the classic zero-argument `pub fn main() !void` (still valid on 0.16.0) to stay build-system-focused. For the new I/O interface itself, see `memory-safety-allocators-zig-lang` or the standard library docs, not this skill. |
| **`minimum_zig_version`** | Advisory only — the compiler does not enforce it by itself. Real packages (e.g. `ziglibs/known-folders`) add a `@compileError` guard in `build.zig` to enforce it themselves — pattern in `references/build-zig-zon-and-dependencies.md`. | Setting the field alone does not stop a user on an older toolchain from attempting a build. |

If anything above is stale when you read this, trust `zig version` on your machine and
`ziglang.org/download` over this table.

## Production map — where to go

- **Modules and artifacts** — `addModule` vs `createModule`, the full verified
  `ExecutableOptions`/`LibraryOptions`/`Module.CreateOptions` field tables, `addTest`,
  `installArtifact`, C interop living on `Module` (`linkLibrary`/`linkSystemLibrary`), and
  `standardTargetOptions`/`standardOptimizeOption` → `references/modules-and-artifacts.md`
- **`build.zig.zon` and dependencies** — the full current manifest schema, the
  `fingerprint`/content-hash mechanics, `zig fetch --save`, `b.dependency`/
  `lazyDependency`, path deps, lazy deps, and 0.16's `zig-pkg/` + `--fork` override
  → `references/build-zig-zon-and-dependencies.md`
- **Multi-artifact workspaces** — the verified `core` + `cli` + `gui` example end to end,
  single-package-multi-artifact vs. multi-package-monorepo-via-path-deps, and exposing a
  module as both an importable `Module` and a linkable C-ABI library
  → `references/multi-artifact-workspace.md`
- **The build graph and custom steps** — the DAG/two-phase model in depth, the full
  `Step.Id` taxonomy, `b.step`/`dependOn` wiring, `addRunArtifact` and the
  install-step-dependency gotcha, codegen steps (`addSystemCommand`, `addWriteFiles`,
  `addUpdateSourceFiles`, `addOptions`) → `references/build-graph-and-custom-steps.md`
- **CLI flags, caching, and troubleshooting** — the full current `zig build --help`
  surface organized by category, `.zig-cache`/`zig-out`/`zig-pkg` layout, and a table of
  real captured compiler/panic errors with fixes → `references/cli-flags-and-troubleshooting.md`

Two adjacent, non-overlapping skills in this collection: `cross-compilation-zig-lang` owns
`-Dtarget`/`resolveTargetQuery`/the multi-target release matrix in depth; `build-modes-zig-lang`
owns what `-Doptimize`/`--release` actually strip at the language level. This skill covers
just enough of both (`standardTargetOptions`/`standardOptimizeOption` as build-graph wiring)
to be self-sufficient, then points there for depth.

## Production checklist / the mistakes that bite

- **`addStaticLibrary`/`addSharedLibrary` are gone.** Use `b.addLibrary(.{ .linkage = .static,
  .name = ..., .root_module = ... })`, picking `.static` or `.dynamic` for `linkage`.
  `LibraryOptions.linkage` defaults to `.static` if you omit it entirely — verified against
  the 0.16.0 source.
- **`addModule` vs `createModule` is not a style choice.** `addModule(name, opts)` *registers*
  the module under `name` so `b.dependency("your_pkg", ...).module(name)` can find it from a
  consuming project — use it for anything you intend other packages to `@import`.
  `createModule(opts)` builds an anonymous `Module` with no such registration — use it for an
  executable's or test's own root module, or any internal-only module. Passing a `createModule`
  result where a consumer expects a registered name will simply never be reachable from outside.
- **`.name` must be an enum literal and `fingerprint` is mandatory on 0.16.0.** Delete the
  `fingerprint` field and run `zig build` to see the compiler's own suggested replacement value
  in the error text — don't hand-roll one.
- **A `run` step that doesn't `dependOn(b.getInstallStep())` runs the cached binary, not the
  installed one.** The official `zig init` template does this deliberately
  (`run_cmd.step.dependOn(b.getInstallStep())`) so `zig build run` always reflects what
  `zig-out/` actually contains.
- **`build.zig.zon`'s `paths` field is an inclusion allowlist, not an exclusion list.**
  Anything not reachable from an entry in `paths` is silently dropped from the package hash
  and from what a consumer receives — it will still be on *your* disk, which is exactly why
  this bites: it works locally and breaks for consumers.
- **There is no Cargo-style workspace manifest.** Don't create three separate
  `build.zig.zon` files for one `core`+`cli`+`gui` repo unless you deliberately want `core`
  independently fetchable by third parties (see `references/multi-artifact-workspace.md` for
  when that trade-off is worth it) — the default is one package, one `build.zig`.
  `build.zig.zon` itself is entirely optional if the project has zero external dependencies.
  Verified: a `build.zig` with no `build.zig.zon` in the same directory builds fine as long
  as nothing calls `b.dependency`.
- **A top-level step you defined with `b.step(...)` never runs on its own.** It must either be
  named explicitly on the `zig build` command line or have another step that *does* run
  `dependOn` it. `zig build` alone only walks the default `install` step's dependency tree.
- **`minimum_zig_version` is not enforced by the compiler.** If you need to actually block old
  toolchains, add the `@compileError` guard pattern from
  `references/build-zig-zon-and-dependencies.md`.

## Reference index

| Read this | When |
|---|---|
| `references/modules-and-artifacts.md` | Defining a new executable/library/test; confused about `addModule` vs `createModule`; wiring C libraries |
| `references/build-zig-zon-and-dependencies.md` | Adding, fetching, or debugging a dependency; writing `build.zig.zon` by hand; understanding the content-hash format |
| `references/multi-artifact-workspace.md` | Structuring a `core`+`cli`+`gui` (or similar) multi-binary project; deciding one package vs. several |
| `references/build-graph-and-custom-steps.md` | A custom `zig build <step>` isn't running when expected; generating source/data files at build time; understanding step failure trees |
| `references/cli-flags-and-troubleshooting.md` | Looking up a `zig build` flag; deciphering a real compiler or package-manager error message |
