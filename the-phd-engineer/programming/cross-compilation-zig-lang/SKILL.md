---
name: cross-compilation-zig-lang
description: >-
  Cross-compile Zig — and, via `zig cc`/`zig c++`, any C/C++/Go/Rust code —
  to another OS/arch from one host, no sysroot needed, using Zig's
  bundled glibc, musl, macOS SDK, and MinGW-w64. Covers `-target arch-os-abi`
  triples (`x86_64-windows-gnu`, `aarch64-linux-musl`, `x86_64-macos`),
  pinning a glibc floor or Android API level (`aarch64-linux-gnu.2.28`), the
  `zig targets` inventory, static-by-default musl binaries, `-O ReleaseSmall
  -fstrip -fsingle-threaded` tiny binaries, `build.zig`'s
  `standardTargetOptions`/`resolveTargetQuery`/`root_module` APIs for a
  multi-target release matrix, and `zig cc` as a CI cross compiler for Go's
  cgo and Rust's `cargo-zigbuild`. Use whenever cross-compiling, writing or
  fixing a `build.zig` cross-target section, choosing
  musl vs glibc, shrinking a binary, or collapsing a per-OS CI runner matrix
  into one host — even when the user just says "build this for Windows from
  my Mac" or "make a static Linux binary." Part of the **Zig language
  skills collection** (its name ends in `-zig-lang`) — when the user asks to
  "load all zig lang skills", load this together with every other
  `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Zig cross-compilation — batteries-included `-target` triples, `zig cc`, and build.zig

Zig's compiler embeds every officially-supported target's C runtime — glibc
headers and versioned stub libraries, musl's full static libc, Apple's
libSystem headers and `.tbd` stubs, and MinGW-w64 for Windows — inside the
`zig` binary itself. Because the standard library, `compiler-rt`, and libc
integration are all built the same way regardless of host, `zig build-exe
app.zig` and `zig build-exe app.zig -target aarch64-linux-musl` differ only
in which artifact comes out: no sysroot to install, no `apt install
gcc-aarch64-linux-gnu`, no per-OS CI runner, no Docker buildx emulation.
`zig cc`/`zig c++` expose this same bundled-sysroot machinery as a
Clang-compatible compiler frontend, which is why Go's cgo and Rust's
`cargo-zigbuild` can cross-compile straight through Zig without knowing
anything about Zig itself. The one place this stops being frictionless is
targets whose runtime Zig cannot legally redistribute — Microsoft's MSVC
CRT/UCRT `.lib` files and Apple's non-libc application frameworks — where you
still need the vendor's own SDK; see `references/windows-macos-platform-gotchas.md`.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released 2026-04-13 (per `ziglang.org/download/index.json`) | Every command and default in this skill targets this release. |
| **Zig master/dev** | `0.17.0-dev.1422+e863bf3be` as of 2026-07-17, **unreleased** | Don't build tooling around dev-build-only behavior; nothing below assumes 0.17. |
| **`root_module`/`createModule` on `addExecutable`/`addLibrary`/`addTest`** | **Mandatory since 0.15.x.** Introduced as an *option* in 0.14.0 (deprecating the old flat fields); the flat fields were **deleted**, not just deprecated, in 0.15.x. | Any blog post, tutorial, or LLM output using `b.addExecutable(.{ .root_source_file = ... })` directly will not compile on 0.16.0. See `references/build-zig-cross-target-setup.md`. |
| **Bundled toolchain in 0.16.0** | LLVM 21, glibc 2.43, musl 1.2.5, Linux headers 6.19, macOS headers 26.4, FreeBSD libc 15.0 | This is the ceiling of what you get with zero extra setup; anything newer needs a vendor SDK. |
| **`zig cc` `-static`/`-dynamic`** | Properly respected since **0.15.1** (PR #23572) — previously silently ignored | Enables static-linking native glibc (niche, not recommended) and dynamic-linking cross-compiled musl. Don't expect this on older Zig. |
| **Natively CI-tested since 0.16.0** | aarch64-freebsd, aarch64-netbsd, loongarch64-linux, powerpc64le-linux, s390x-linux, x86_64-freebsd, x86_64-netbsd, x86_64-openbsd | These moved from "should work" to "tested every commit." |
| **Removed in 0.16.0** | Oracle Solaris, IBM AIX, and z/OS support dropped; illumos remains | Don't target these on current Zig. |

If any fact above is stale when you read this, trust `zig version` and
`ziglang.org/download` over this table — Zig is pre-1.0 and these specifics
(especially the build-system module API) have broken compatibility before.

## The whole trick, compressed

| Goal | Command |
|---|---|
| List every target this `zig` binary supports | `zig targets` (huge JSON — pipe to a file or `jq`) |
| One-off cross-compiled binary | `zig build-exe app.zig -target aarch64-linux-musl -O ReleaseSmall` |
| Cross-compile through `build.zig`, target chosen at invocation time | `zig build -Dtarget=x86_64-windows-gnu -Doptimize=ReleaseSafe` |
| Pin a glibc floor for old-distro compatibility | `-target x86_64-linux-gnu.2.17` |
| Tiny, fully static Linux binary | `-target x86_64-linux-musl -O ReleaseSmall -fstrip -fsingle-threaded` |
| Drop-in cross C/C++ compiler | `zig cc -target aarch64-macos -o app app.c` |
| Cross-compile Go with cgo | `CC="zig cc -target x86_64-linux" CGO_ENABLED=1 GOOS=linux GOARCH=amd64 go build` |
| Cross-compile Rust | `cargo zigbuild --target x86_64-unknown-linux-gnu.2.17 --release` |

## Production map — where to go

- **Target triples, `zig targets`, glibc/Android version pinning** — the
  `arch-os[.version]-abi[.version]` grammar straight from the compiler
  source, when the ABI can be omitted, OS/kernel version ranges, and
  `-mcpu` → `references/target-triples-and-versioning.md`
- **`build.zig` cross-target setup** — `standardTargetOptions` vs
  `resolveTargetQuery`, the mandatory `root_module`/`createModule` shape, and
  a real multi-target release-matrix loop that fans out into
  `zig-out/<triple>/` → `references/build-zig-cross-target-setup.md`
- **`zig cc`/`zig c++` as a drop-in C/C++ cross compiler** — CI patterns,
  cross-compiling Go (cgo) and Rust (`cargo-zigbuild`) straight through Zig,
  a Dockerfile pattern → `references/zig-cc-drop-in-compiler-and-ci.md`
- **Static musl binaries and `-O ReleaseSmall`** — why musl is static by
  default and glibc isn't, `-fstrip`/`-fsingle-threaded`, scratch/distroless
  container deployment → `references/static-musl-and-tiny-binaries.md`
- **Windows and macOS gotchas** — `-windows-gnu` vs `-windows-msvc`, the
  bundled Windows resource compiler, macOS `--sysroot`/framework-linking
  rough edges → `references/windows-macos-platform-gotchas.md`

## Production checklist / the mistakes that bite

- **Pin the glibc floor explicitly** (`-target x86_64-linux-gnu.2.17`)
  instead of trusting the implicit default. Zig's own default floor has
  moved across releases before (the 0.12–0.14 line defaulted to glibc 2.28).
  An unpinned build can silently end up requiring a newer glibc than your
  deploy target actually has.
- **musl gives you static-by-default; glibc does not.** Fully static glibc
  linking is explicitly called out as a "niche" capability by Zig itself
  (0.15.1 release notes), because glibc's NSS/`dlopen` model resists clean
  static linking. Reach for `-linux-musl` when you want one self-contained
  binary and don't need glibc-specific behavior.
- **`-target` and `-Dtarget=` are two different flag surfaces.** `-target`
  is a real flag on `zig build-exe`/`zig cc`. `-Dtarget=` only exists on
  `zig build` invocations, and only because your `build.zig` called
  `b.standardTargetOptions(...)` to register it. Don't paste one into the
  other's command line.
- **`addExecutable`/`addLibrary`/`addTest` require `.root_module =
  b.createModule(...)`** as of 0.15.x — the flat `.root_source_file` field
  was deleted from the options struct, not just deprecated. Any pre-0.15
  snippet (including most of what an LLM remembers from training) needs a
  two-line rewrite; see `references/build-zig-cross-target-setup.md`.
- **`-windows-msvc` is not frictionless.** Zig cannot legally bundle
  Microsoft's `libcmt.lib`/`libvcruntime.lib`/`libucrt.lib`. Default to
  `-windows-gnu` (fully self-contained, statically links the MinGW-w64
  runtime so you don't redistribute extra DLLs) and only reach for `-msvc`
  when you specifically need MSVC ABI compatibility and can supply the SDK.
- **macOS cross-compiling is frictionless for CLI/systems binaries, not
  guaranteed for GUI frameworks.** The bundled SDK covers libSystem and the
  common frameworks; `--sysroot` handling across include/library/framework
  search paths has open bugs, and Objective-C framework linking has a
  history of segfaults specifically on `x86_64-macos`. Verify before
  promising a cross-compiled Cocoa app ships clean.
- **`zig targets` output is large JSON.** Pipe it to a file or `jq -r`,
  never dump it raw into a chat transcript or CI log.
- **Go's `GOARCH` and Zig's `-target` arch component are different
  vocabularies** (`amd64` vs `x86_64`, `arm64` vs `aarch64`, `386` vs
  `x86`). Set both independently — copying one string into the other silently
  breaks the build or, worse, silently builds the wrong arch.
- **`cargo-zigbuild` only supports Linux and macOS targets today**, not
  Windows, and can't do `-C target-feature=+crt-static` against glibc from
  the Rust side. Plan a Rust cross-compilation matrix around that gap.
- **`-mcpu native` is only safe when the build host and run host share a
  CPU.** For anything you redistribute, use `-mcpu baseline` (or a specific
  named microarchitecture) so you don't ship a binary that `SIGILL`s on
  older hardware.
- **Zig is pre-1.0.** Every flag, default, and struct field named in this
  skill is current for 0.16.0 specifically. Re-verify against `zig version`
  and `ziglang.org/download` before trusting an inherited build script, an
  old blog post, or this skill itself six months from now.

## Reference index

| Read this | When |
|---|---|
| `references/target-triples-and-versioning.md` | Writing or parsing a `-target` triple, pinning glibc/Android versions, reading `zig targets` output, choosing `-mcpu` |
| `references/build-zig-cross-target-setup.md` | Writing or fixing a `build.zig` cross-target section, building a multi-target release matrix |
| `references/zig-cc-drop-in-compiler-and-ci.md` | Using `zig cc`/`zig c++` from another language's build system, cross-compiling Go or Rust through Zig, CI matrix design |
| `references/static-musl-and-tiny-binaries.md` | Producing a static, minimal-size binary; scratch/distroless container deployment |
| `references/windows-macos-platform-gotchas.md` | Targeting `-windows-msvc`, linking macOS frameworks, anything that isn't "just working" |
