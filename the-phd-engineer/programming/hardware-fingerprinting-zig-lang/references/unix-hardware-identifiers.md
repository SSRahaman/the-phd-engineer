# Linux and macOS hardware identifiers — `machine-id` under `std.Io`, and `gethostuuid`/IOKit

## Contents
- [Linux: `/etc/machine-id`](#linux-etcmachine-id)
- [Reading it under 0.16.0's `std.Io`](#reading-it-under-0160s-stdio)
- [The container/VM cloning trap](#the-containervm-cloning-trap)
- [macOS: `gethostuuid(3)`](#macos-gethostuuid3)
- [The "gethostuuid is deprecated" myth](#the-gethostuuid-is-deprecated-myth)
- [macOS: IOKit's `IOPlatformExpertDevice`](#macos-iokits-ioplatformexpertdevice)
- [Which macOS path should I use?](#which-macos-path-should-i-use)

## Linux: `/etc/machine-id`

`/etc/machine-id` is systemd's own machine identifier: 32 lowercase hex characters plus
a trailing newline, generated once at install/first-boot time by
`systemd-machine-id-setup`/`systemd-firstboot`, and stable across reboots by design —
that is its entire purpose. `man machine-id` (systemd's own documentation) is explicit
about two things that matter directly to a licensing use case:

1. **Confidentiality**: "The machine ID... should be considered 'confidential', and must
   not be exposed in untrusted environments, in particular on the network." Never put the
   raw value in a license file, a network request, or a log line — hash it first (see
   `references/sha256-blake3-fingerprint-construction.md`).
2. **Recommended derivation**: systemd's own suggested pattern for app-specific IDs is
   `sd_id128_get_machine_app_specific()` — a *keyed* derivation, not the raw ID reused
   verbatim. That's the same shape this skill recommends for your fingerprint (keyed
   `Blake3` over the concatenated raw identifiers) — it isn't a licensing-vendor
   opinion, it's the OS vendor's own guidance for exactly this problem.

The fallback path is `/var/lib/dbus/machine-id` — historically the original location
before systemd centralized it; modern systemd machines symlink one to the other, but a
minimal container base image or an old D-Bus-only system may only have one of the two.
Check both, in that order.

## Reading it under 0.16.0's `std.Io`

Zig 0.16.0's "I/O as an Interface" rewrite means file reads go through `std.Io.Dir`, not
the older bare `std.fs.Dir` (the `std.fs` names still exist as a thin, explicitly
deprecated compatibility shim — don't build new code against them). The verified 0.16.0
shape:

```zig
const std = @import("std");

pub const MachineIdError = error{MachineIdNotFound} || std.mem.Allocator.Error;

/// Reads /etc/machine-id, falling back to /var/lib/dbus/machine-id. Returns
/// an owned, trimmed UTF-8 string (32 lowercase hex chars) — caller frees
/// with `gpa.free`. Takes `io`/`gpa` as parameters rather than obtaining
/// them itself: let the caller's `main(init: std.process.Init)` be the one
/// place that owns the `Io` capability.
pub fn readMachineId(io: std.Io, gpa: std.mem.Allocator) MachineIdError![]u8 {
    const candidate_paths = [_][]const u8{
        "/etc/machine-id",
        "/var/lib/dbus/machine-id",
    };
    for (candidate_paths) |path| {
        const contents = std.Io.Dir.cwd().readFileAlloc(io, path, gpa, .limited(4096)) catch |err| switch (err) {
            error.FileNotFound => continue,
            else => return err,
        };
        const trimmed = std.mem.trim(u8, contents, " \t\r\n");
        if (trimmed.len == 0) {
            gpa.free(contents);
            continue;
        }
        if (trimmed.len == contents.len) return contents; // no trailing newline to trim
        const owned = try gpa.dupe(u8, trimmed);
        gpa.free(contents);
        return owned;
    }
    return error.MachineIdNotFound;
}
```

Notes on this shape:

- `std.Io.Dir.cwd().readFileAlloc(io, path, gpa, .limited(4096))` reads a path relative
  to the *current directory* by API shape, but both `/etc/machine-id` and
  `/var/lib/dbus/machine-id` are absolute — POSIX `openat()`-family calls (which this
  wraps) ignore the directory file descriptor whenever the path argument itself is
  absolute, so passing an absolute path against `cwd()` works correctly on Linux/macOS.
  Don't assume the same about relative paths under a sandboxed or `chroot`-ed process.
- `.limited(4096)` is a generous cap for a file that's realistically 33 bytes; the point
  is defending against reading an unbounded amount if something odd is mounted at that
  path (a named pipe, a misconfigured bind-mount) rather than trusting the format.
- `error.FileNotFound` is Zig's standard mapping for `ENOENT`; treat any *other* error
  (permission denied, I/O error) as a hard failure worth surfacing, not silently falling
  through to the next candidate path.

## The container/VM cloning trap

A VM template or Docker base image that bakes in a machine-id (or is snapshotted after
first boot) hands the **identical** ID to every instance cloned from it, until something
regenerates it (`systemd-machine-id-setup`, `systemd-firstboot --setup-machine-id`, or
container-runtime-specific logic — many container runtimes intentionally bind-mount a
fresh, host-supplied `/etc/machine-id` into each container specifically to avoid this).
A HWID-locked license validated inside such an environment can silently "activate" on
every clone from that image — the opposite failure from what hardware locking is
supposed to prevent. Conversely, a container that regenerates `machine-id` on every
restart makes the derived HWID unstable across restarts of what is logically the *same*
deployment. Don't HWID-lock a containerized or headless deployment with the same
exact-match logic you'd use for a desktop install — see
`references/embedding-hwid-in-signed-license.md` for tolerant matching and the
container/CI licensing trap in more depth.

## macOS: `gethostuuid(3)`

`gethostuuid()` is a tiny, stable libc syscall wrapper — the whole surface is one
function, so this is exactly the case for a hand-written `extern` declaration rather
than translating a header (see `references/cimport-and-c-interop-patterns.md` for that
decision in general):

```zig
const std = @import("std");

const Timespec = extern struct {
    tv_sec: i64,
    tv_nsec: i64,
};

extern "c" fn gethostuuid(id: *[16]u8, wait: *const Timespec) c_int;

pub const HostUuidError = error{GetHostUuidFailed};

/// Returns the 16-byte platform UUID. Uses a bounded 5-second wait rather
/// than the man page's "0/0 means wait indefinitely" option — a licensing
/// check on app startup should never be able to hang forever.
pub fn readHostUuid() HostUuidError![16]u8 {
    var id: [16]u8 = undefined;
    const wait = Timespec{ .tv_sec = 5, .tv_nsec = 0 };
    const rc = gethostuuid(&id, &wait);
    if (rc != 0) return error.GetHostUuidFailed;
    return id;
}
```

`gethostuuid`'s signature (`int gethostuuid(uuid_t id, const struct timespec *wait)`,
`uuid_t` = `unsigned char[16]`) is taken directly from Apple's own
`libsyscall/wrappers/gethostuuid.h`. `Timespec` above is declared locally with explicit
`i64` fields rather than pulled from `std.c`/`std.posix` — on 64-bit Darwin, `time_t`
and `tv_nsec`'s `long` are both 8 bytes, so this layout is ABI-correct, and declaring it
locally means this snippet doesn't depend on the exact current name/location of a
`timespec` type inside `std` (which, like the Windows registry externs, is exactly the
kind of internal std path that moved in this very release cycle for unrelated reasons).

The returned 16 bytes are the same UUID `ioreg`/`system_profiler` report as the
machine's "Hardware UUID" — feed them straight into your fingerprint hash, or format
them as a canonical UUID string with `std.fmt` if you want a human-readable form for
logs/support tooling.

## The "gethostuuid is deprecated" myth

Search for `gethostuuid` and you'll likely find a claim that it's deprecated. This is
real text from Apple's own header, quoted out of context. The actual header reads:

```c
#if defined(__IPHONE_OS_VERSION_MIN_REQUIRED) && (__IPHONE_OS_VERSION_MIN_REQUIRED < __IPHONE_7_0)
int gethostuuid(uuid_t, const struct timespec *) __OSX_AVAILABLE_BUT_DEPRECATED_MSG(
    __MAC_NA, __MAC_NA, __IPHONE_2_0, __IPHONE_5_0, "gethostuuid() is no longer supported");
#else
int gethostuuid(uuid_t, const struct timespec *) __OSX_AVAILABLE_STARTING(__MAC_10_5, __IPHONE_NA);
#endif
```

The deprecation branch only fires when compiling against an **iOS deployment target
older than iOS 7** (iOS 7 shipped in 2013) — completely irrelevant to a macOS desktop
build. For macOS, the function has been marked available and un-deprecated since **Mac
OS X 10.5 (Leopard, 2007)**, with no sunset in sight. Verified directly against the
header source for this skill, not inferred from a search snippet — safe and current for
this use case.

## macOS: IOKit's `IOPlatformExpertDevice`

`gethostuuid()` is the simple, self-contained path; the lower-level mechanism it's
backed by is the I/O Registry, queryable directly through IOKit if you need it (for
example, to also read `IOPlatformSerialNumber` from the same node, which
`gethostuuid()` doesn't expose). This is the `ioreg -d2 -c IOPlatformExpertDevice`
command's underlying API. Unlike `gethostuuid`, IOKit plus CoreFoundation is a large,
macro-heavy header surface — exactly the case where translating the real headers with
`b.addTranslateC()` (see `references/cimport-and-c-interop-patterns.md`) beats
hand-declaring CoreFoundation's toll-free-bridged types yourself, which is easy to get
subtly wrong (`CFStringRef`, `CFAllocatorRef`, `CFIndex`, and friends have ABI details
not worth re-deriving by hand):

```c
// src/iokit.h — translated by b.addTranslateC in build.zig
#include <IOKit/IOKitLib.h>
#include <CoreFoundation/CoreFoundation.h>
```

```zig
// main.zig, after wiring translate_c per references/cimport-and-c-interop-patterns.md
const c = @import("c");

pub fn readPlatformUuid(buf: []u8) ![]const u8 {
    const main_port = c.kIOMainPortDefault; // renamed from kIOMasterPortDefault, macOS 12+
    const matching = c.IOServiceMatching("IOPlatformExpertDevice");
    const service = c.IOServiceGetMatchingService(main_port, matching);
    if (service == 0) return error.PlatformExpertDeviceNotFound;
    defer _ = c.IOObjectRelease(service);

    const key = c.CFStringCreateWithCString(
        c.kCFAllocatorDefault,
        "IOPlatformUUID",
        c.kCFStringEncodingUTF8,
    );
    defer c.CFRelease(key);

    const value: c.CFTypeRef = c.IORegistryEntryCreateCFProperty(
        service,
        key,
        c.kCFAllocatorDefault,
        0,
    ) orelse return error.PlatformUuidPropertyMissing;
    defer c.CFRelease(value);

    const cf_string: c.CFStringRef = @ptrCast(value);
    if (c.CFStringGetCString(cf_string, buf.ptr, @intCast(buf.len), c.kCFStringEncodingUTF8) == 0) {
        return error.CFStringConversionFailed;
    }
    return std.mem.sliceTo(buf, 0);
}
```

`kIOMasterPortDefault` was renamed `kIOMainPortDefault` in the macOS 12 Monterey SDK
(part of Apple's inclusive-naming pass across IOKit); the old symbol survives as a
deprecated alias, so both compile today, but write new code against the current name.
Wire this up in `build.zig` with:

```zig
exe.linkFramework("IOKit");
exe.linkFramework("CoreFoundation");
exe.linkLibC();
```

## Which macOS path should I use?

Default to `gethostuuid()` — one `extern fn`, no framework linking, no translate-c step,
and it returns the identical UUID. Reach for the IOKit path only if you're already
paying the CoreFoundation/IOKit translation cost for another reason (reading additional
`IOPlatformExpertDevice` properties like the serial number), not as your first choice
for the UUID alone.
