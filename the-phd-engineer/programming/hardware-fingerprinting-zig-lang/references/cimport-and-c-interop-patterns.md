# C interop in Zig 0.16.0 — `@cImport` vs `b.addTranslateC` vs hand-written `extern`

## Contents
- [Three patterns, one decision](#three-patterns-one-decision)
- [`@cImport`: still compiles, now deprecated](#cimport-still-compiles-now-deprecated)
- [`b.addTranslateC`: the current blessed path](#baddtranslatec-the-current-blessed-path)
- [Hand-written `extern`: the right call for a small OS surface](#hand-written-extern-the-right-call-for-a-small-os-surface)
- [`callconv` rules](#callconv-rules)
- [ABI type cheatsheet](#abi-type-cheatsheet)
- [Linking: `linkSystemLibrary` vs `linkFramework` vs `linkLibC`](#linking-linksystemlibrary-vs-linkframework-vs-linklibc)
- [Decision table for this skill's calls](#decision-table-for-this-skills-calls)

## Three patterns, one decision

Zig has always had three ways to call a C/OS API, and 0.16.0 changed which one is
recommended by default:

| Pattern | What it is | 0.16.0 status |
|---|---|---|
| `@cImport(@cInclude("header.h"))` | Compiler-builtin, in-source, invokes translate-c at compile time | **Deprecated** — still compiles, not the recommended path going forward |
| `b.addTranslateC(...)` in `build.zig` | Same translate-c machinery, moved to the build graph as an explicit step, imported as a module | **Current recommended path** for real, non-trivial C headers |
| Hand-written `pub extern "lib" fn ...` | You write the Zig-side declaration yourself, no header, no translate-c | Always valid; the right choice for a small, stable syscall surface |

This skill mostly uses the third pattern — the Windows registry API and macOS
`gethostuuid` are each one to three functions with a decades-stable ABI, and
hand-declaring them avoids depending on whatever `std.os.windows` submodule happens to
exist in your exact compiler version (see `references/windows-hardware-identifiers.md`
for the concrete case where that module was removed out from under existing code). The
IOKit/CoreFoundation path in `references/unix-hardware-identifiers.md` is the exception —
that's a large, macro-heavy framework surface where hand-writing the bindings is more
error-prone than translating the real header, so it uses `b.addTranslateC`.

## `@cImport`: still compiles, now deprecated

The classic pattern, for reference (and because you'll still see it in code you're
maintaining):

```zig
const c = @cImport({
    @cDefine("_GNU_SOURCE", {});
    @cInclude("stdio.h");
});

pub fn main() void {
    _ = c.printf("hello from C\n");
}
```

0.16.0's release notes state plainly that C translation is moving from the
`@cImport`/`@cInclude` language builtins to the build system, and that the builtins are
now deprecated — not removed. Existing `@cImport` code keeps compiling under 0.16.0; new
code should default to `b.addTranslateC` instead, both to match where the ecosystem is
headed and because build-system-driven translation caches its output and integrates
with the dependency graph instead of re-invoking translate-c inline at every compile.

## `b.addTranslateC`: the current blessed path

Move the `#include`s into a small header of their own, then translate it as an explicit
build step and import the result as a module:

```c
// src/c.h
#include <IOKit/IOKitLib.h>
#include <CoreFoundation/CoreFoundation.h>
```

```zig
// build.zig
const translate_c = b.addTranslateC(.{
    .root_source_file = b.path("src/c.h"),
    .target = target,
    .optimize = optimize,
});
// Any headers that need a specific library/framework present for translate-c
// to resolve types against can be declared here too:
translate_c.linkFramework("IOKit");
translate_c.linkFramework("CoreFoundation");

const exe = b.addExecutable(.{
    .name = "hwid-tool",
    .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
        .imports = &.{
            .{ .name = "c", .module = translate_c.createModule() },
        },
    }),
});
exe.linkFramework("IOKit");
exe.linkFramework("CoreFoundation");
exe.linkLibC();
```

```zig
// src/main.zig
const c = @import("c");

pub fn main() void {
    const port = c.kIOMainPortDefault;
    _ = port;
}
```

The translated module is cached like any other build-graph node — re-running `zig
build` doesn't re-translate the header unless it or the target/optimize settings
changed, which is the concrete performance win over inline `@cImport` for a header as
large as IOKit's.

## Hand-written `extern`: the right call for a small OS surface

For a handful of functions with a stable, well-documented ABI, skip both translate-c
paths entirely and declare the functions yourself:

```zig
extern "advapi32" fn RegCloseKey(hKey: HKEY) callconv(.winapi) LSTATUS;
extern "c" fn gethostuuid(id: *[16]u8, wait: *const Timespec) c_int;
```

The string after `extern` is the library to link against (`"advapi32"` → resolves via
the import library at link time; `"c"` → the platform's libc, always implicitly
available once you `linkLibC()`). This is exactly the pattern Zig's own standard library
used for `std.os.windows.advapi32.zig` before that file was removed in 0.16.0 — the
functions in this skill's Windows and macOS references are hand-declared in that same
style, which is precisely why they don't break when `std.os.windows`'s internal module
layout changes again.

**When to prefer this over translate-c:** a handful of functions, a stable/simple ABI
(no complex nested structs, no heavy macro-driven constant generation), and you want
zero build-time translation cost and zero dependency on a header being present on the
build machine at all — the declaration lives entirely in your own source.

**When to prefer translate-c instead:** a large surface (dozens of functions/types), a
framework with macro-heavy headers (CoreFoundation, IOKit, most of `windows.h` itself),
or when you need struct layouts and constants that are impractical to keep in sync by
hand against a header that might change between SDK versions.

## `callconv` rules

Every `extern fn` needs an explicit calling convention that matches what the target
platform's ABI actually expects:

| Target | `callconv` | Why |
|---|---|---|
| POSIX libc (Linux, macOS, BSD) | `.c` | The platform C ABI — Zig's default match for `extern "c"` |
| Win32 API functions | `.winapi` | Resolves to `stdcall` on 32-bit x86, and to the platform C ABI on x86-64/ARM64 Windows (where Win32 already uses it) — this is the *tagged*, target-aware spelling; don't hardcode `.C`/`.Stdcall` yourself |
| A raw syscall wrapper you're calling directly (rare) | Match what the platform expects — usually still `.c` | Only relevant if you're bypassing libc entirely, which none of this skill's code does |

Getting this wrong on Windows is a real, silent-until-runtime bug: a mismatched calling
convention on 32-bit x86 corrupts the stack on return because caller and callee disagree
about who cleans up the arguments. `callconv(.winapi)` exists precisely so you don't
have to reason about x86 vs x86-64 yourself.

## ABI type cheatsheet

Types you'll need when hand-declaring Win32 functions (all are just Zig type aliases —
none of these are provided for you once you're not depending on
`std.os.windows.advapi32`):

| Win32 type | Zig equivalent |
|---|---|
| `HKEY`, `HANDLE`, and other opaque handles | `*opaque {}` |
| `DWORD` | `u32` |
| `BYTE` | `u8` |
| `LONG` / `LSTATUS` | `i32` |
| `LPCWSTR` (`const wchar_t*`, NUL-terminated) | `[*:0]const u16` |
| `BOOL` | `i32` (Win32 `BOOL`, not to be confused with Zig `bool`) |

And for POSIX/Darwin libc:

| C type | Zig equivalent |
|---|---|
| `int` | `c_int` |
| `long` (on 64-bit Darwin, LP64) | `i64` — or `c_long` if you want the platform-sized alias instead of pinning the width yourself |
| `uuid_t` (`unsigned char[16]`) | `[16]u8` |
| `struct timespec` | A local `extern struct { tv_sec: i64, tv_nsec: i64 }` on 64-bit Darwin — see `references/unix-hardware-identifiers.md` for why declaring it locally beats depending on `std.c`'s exact current path for it |

## Linking: `linkSystemLibrary` vs `linkFramework` vs `linkLibC`

- **`exe.linkSystemLibrary("advapi32")`** — links a Windows import library by name
  (`.lib`, resolving to `advapi32.dll` at runtime). Needed for the hand-declared
  registry externs since you're not going through a `std` module that might already
  pull it in.
- **`exe.linkFramework("IOKit")` / `exe.linkFramework("CoreFoundation")`** —
  macOS-specific: links against a `.framework` bundle rather than a flat `.dylib`. Needed
  whenever you touch IOKit or CoreFoundation symbols, whether via `b.addTranslateC` or
  (if you ever hand-declare a CF function) a bare `extern`.
- **`exe.linkLibC()`** — links the platform's C runtime. Needed for `extern "c"`
  declarations like `gethostuuid`, and generally needed alongside `linkFramework` calls
  too, since the frameworks themselves assume a working libc underneath.

Omit one of these and you get a link-time "undefined symbol" error, not a compile-time
one — if `zig build` fails only at the link step with a missing symbol whose name
matches something in this skill's code, check for a missing `linkSystemLibrary`/
`linkFramework`/`linkLibC` call before suspecting the `extern` declaration itself.

## Decision table for this skill's calls

| Call | Pattern used | Why |
|---|---|---|
| `RegOpenKeyExW`/`RegQueryValueExW`/`RegCloseKey` | Hand-written `extern "advapi32"` | 3 functions, ABI frozen since Windows NT, `std.os.windows.advapi32` no longer ships them |
| `gethostuuid` | Hand-written `extern "c"` | 1 function, ABI frozen since macOS 10.5 |
| `IOServiceGetMatchingService`/`IORegistryEntryCreateCFProperty`/CoreFoundation string handling | `b.addTranslateC` over `IOKit/IOKitLib.h` + `CoreFoundation/CoreFoundation.h` | Large, macro-heavy surface — not worth hand-declaring `CFStringRef`/`CFAllocatorRef`/friends by hand |
| Shelling out to PowerShell for WMI (`Get-CimInstance`) | Neither — `std.process.run`, no C interop at all | The WMI/COM surface itself is even larger than IOKit's; spawning a process that already speaks WMI sidesteps C interop entirely for a once-per-launch check |
