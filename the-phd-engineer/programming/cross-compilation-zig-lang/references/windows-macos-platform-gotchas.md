# Windows and macOS: where "frictionless" needs an asterisk

Zig's bundled-sysroot story is genuinely batteries-included for targets
whose runtime is open source (glibc, musl, Linux/FreeBSD/NetBSD kernel
headers, MinGW-w64). It runs into a real, structural limit on the two
targets whose runtime is closed-source and proprietary: Windows via MSVC,
and macOS's non-libc application frameworks. This isn't a bug that gets
fixed in a future Zig release — it's a licensing boundary. Zig cannot
legally redistribute Microsoft's or Apple's proprietary SDK content, full
stop, so those specific corners need extra setup that the rest of this
skill collection doesn't.

Contents: [Windows: `-gnu` vs `-msvc`](#windows--gnu-vs--msvc) ·
[Windows resource compiler](#windows-resource-compiler) ·
[macOS: what's bundled vs what isn't](#macos-whats-bundled-vs-what-isnt) ·
[macOS: supplying a real sysroot](#macos-supplying-a-real-sysroot) ·
[Practical recommendations](#practical-recommendations)

## Windows: `-gnu` vs `-msvc`

Two Windows ABIs, two very different stories:

**`-windows-gnu`** (MinGW-w64) is the fully self-contained, frictionless
path. Zig bundles MinGW-w64's headers and import libraries, so
`-target x86_64-windows-gnu` builds a working `.exe` from any host with
nothing else installed:

```bash
zig build-exe app.zig -target x86_64-windows-gnu -O ReleaseSmall
zig build-exe app.zig -target aarch64-windows-gnu -O ReleaseSmall
```

Zig also statically links the MinGW-w64 runtime pieces (the C runtime and
threading shims a stock `mingw-w64-gcc` build would normally need
alongside as separate DLLs) into the executable by default, so you
typically don't have to redistribute extra runtime DLLs next to your
`.exe` the way a traditional MinGW build often does. This is the target to
reach for by default.

**`-windows-msvc`** targets the ABI Visual Studio's own compiler produces —
useful when you need exact binary compatibility with something built by
`cl.exe` (linking a vendor-supplied `.lib`, matching an existing Windows
codebase's ABI, or satisfying a tool that only accepts MSVC-ABI binaries).
The catch: MSVC's C runtime import libraries — `libcmt.lib`,
`libvcruntime.lib`, `libucrt.lib` — are proprietary Microsoft files that
ship with Visual Studio / the Windows SDK. Zig doesn't have them and can't
bundle them. Attempting to cross-compile `-windows-msvc` and link against
libc without supplying these yourself fails with missing-library errors,
not a graceful fallback.

```bash
# This needs the MSVC CRT libs available somewhere Zig can find them —
# it is not a zero-setup command the way -windows-gnu is.
zig build-exe app.zig -target x86_64-windows-msvc -O ReleaseSmall
```

To actually get an `-msvc` cross build working from Linux/macOS, you need
to supply the Windows SDK + MSVC libs yourself — either by building on an
actual Windows host with Visual Studio Build Tools installed, or by
vendoring the SDK via a tool like `xwin` (used in the wider Rust
cross-compilation ecosystem for the identical problem — extracting the
redistributable parts of the Windows SDK/MSVC CRT for use on a non-Windows
build host) and pointing Zig's `--sysroot`/library-search flags at the
result. Treat `-windows-msvc` cross-compiling as "possible with extra
setup you own," not "batteries included."

## Windows resource compiler

A genuine, less-known "batteries included" win on the Windows side: Zig
bundles its own Windows resource compiler, so `.rc` files (icons, version
info, manifests, localized string tables) compile as part of a normal
cross-compiled Windows build — no separate `windres`/`rc.exe` needed:

```zig
exe.addWin32ResourceFile(.{
    .file = .{ .path = "app.rc" },
    .flags = &.{"/DUNICODE"},
});
```

That's `std.Build.Step.Compile.addWin32ResourceFile` — called on the
`Compile` step (`exe`) itself, not on `exe.root_module`. It's a no-op if
the target's object format isn't COFF, so it's safe to leave in a
multi-target build script that also builds non-Windows targets. One sharp
edge: Zig's `.rc` handling goes through the Clang preprocessor, which
doesn't support UTF-16-encoded `.rc` files — and Visual Studio generates
UTF-16 `.rc` files by default, so a resource file authored in Visual Studio
may need re-saving as UTF-8 before it will compile here.

This means a project needing an icon and version resource block in its
`.exe` can still cross-compile fully from Linux or macOS via
`-target x86_64-windows-gnu`, with no Windows-specific tooling anywhere in
the pipeline.

## macOS: what's bundled vs what isn't

Zig bundles enough of the macOS SDK — headers and `.tbd` stub libraries for
`libSystem` and the commonly-used frameworks — that CLI tools, servers, and
general systems programs cross-compile to `-target x86_64-macos`/
`aarch64-macos` cleanly from Linux or Windows with no SDK of your own. This
is the well-established, celebrated success case and the one you should
expect by default:

```bash
zig build-exe tool.zig -target aarch64-macos -O ReleaseSafe
zig cc -target x86_64-macos -O2 -o tool tool.c
```

Where it gets rougher, and worth verifying against current GitHub issues
before you promise it in a shipping product:

- **`--sysroot` handling is inconsistent across search-path kinds.**
  Real, open issues describe `--sysroot` being applied differently for
  include paths, library paths, and framework paths — you may need to add
  some of the sysroot-relative paths manually rather than trusting one flag
  to wire up everything (see the explicit flag set in the next section).
- **Objective-C framework linking has a history of segfaults**, notably
  when cross-compiling Objective-C source targeting `x86_64-macos` and
  linking frameworks like `Foundation`/`Cocoa` (`aarch64-macos` has fared
  better in reported issues). If you're cross-compiling a GUI app that
  pulls in AppKit/Cocoa from a non-macOS host, build a small smoke test
  early rather than discovering this at the end of a release.

## macOS: supplying a real sysroot

When you need a framework or SDK version beyond what's bundled, point Zig
at a real SDK explicitly. On a macOS host, the Xcode Command Line Tools
provide one without a full Xcode install:

```bash
xcode-select --install
xcrun --show-sdk-path
# /Library/Developer/CommandLineTools/SDKs/MacOSX<version>.sdk
```

When cross-compiling *from* Linux/Windows, you need a copy of that SDK
directory available locally (several community projects package a portable
macOS SDK tarball specifically for this use case — verify current options,
since redistribution terms and availability shift). Once you have a
sysroot path, the flag set that's been confirmed to correctly wire up
includes, libs, and frameworks together is:

```bash
SDKROOT=/path/to/MacOSX.sdk
zig cc -target x86_64-macos \
  -isysroot "$SDKROOT" \
  -iwithsysroot /usr/include \
  -L"$SDKROOT/usr/lib" \
  -iframeworkwithsysroot /System/Library/Frameworks \
  -F"$SDKROOT/System/Library/Frameworks" \
  -framework Foundation \
  -o app app.m
```

Through `build.zig`, the equivalent is passing `--sysroot` via
`addSystemIncludePath`/`addLibraryPath`/`addFrameworkPath` on the module,
pointed at the same SDK root, rather than relying only on `-target`.

## Practical recommendations

- Default to `-windows-gnu` for anything CLI/server/headless. Only use
  `-windows-msvc` when you have a concrete reason (vendor `.lib`, exact ABI
  requirement) and are prepared to supply the SDK.
- Default to trusting Zig's bundled macOS SDK for CLI/systems binaries —
  don't add `--sysroot` unless you actually hit a missing header or
  framework.
- If you're cross-compiling a macOS GUI app from Linux CI, build it on a
  real macOS runner too, at least occasionally — the framework-linking
  rough edges are exactly the kind of thing that regresses silently between
  Zig releases and won't be caught by a CLI-only smoke test.
- Both of these are exactly why "frictionless cross-compilation" is a claim
  about what Zig can legally and technically bundle, not a claim that every
  target is equally turnkey — scope any promise you make to users
  accordingly.
