# macOS: `PT_DENY_ATTACH` and `sysctl`/`P_TRACED` via C interop — verified on Zig 0.16.0

> Verified: the full example below was compiled **and run natively** on this machine
> (`aarch64-macos.26.2`, Zig 0.16.0) with `zig build-exe macos_check.zig -lc`. Real output:
> `ptrace(PT_DENY_ATTACH) rc=0` / `P_TRACED set=false`. `@sizeOf(kinfo_proc)` measured
> `648` bytes on this target via the real macOS SDK header, not a guessed number.

## `PT_DENY_ATTACH` — real, already in std, no libc crate needed

macOS inherits BSD's `ptrace(2)` but adds a Darwin-only, deliberately-undocumented request:
`PT_DENY_ATTACH` (integer value **31**, i.e. **`0x1f`**). Calling it early sets the
`P_LNOATTACH` flag on the kernel's process structure; any *subsequent* `PT_ATTACH` by
`lldb`, `gdb`, or DTrace against this process fails, and historically causes the attaching
tool to receive a hard failure (commonly reported as the attaching debugger's process
exiting or the target being killed, depending on tool/OS version — Apple doesn't document
the exact contract, only that attachment is denied).

Unlike Rust (where `PT_DENY_ATTACH` comes from the external `libc` crate) or hand-rolled C
(where you look it up in `<sys/ptrace.h>`), **Zig's own std ships this as a real enum**,
verified in `lib/std/c/darwin.zig`:

```zig
pub const PT = enum(c_int) {
    TRACE_ME = 0,
    READ_I = 1,
    // ...
    DETACH = 11,
    // ...
    DENY_ATTACH = 31,
    _,
};

pub extern "c" fn ptrace(request: PT, pid: pid_t, addr: caddr_t, data: c_int) c_int;
```

(`caddr_t` is `?[*]u8` — pass `null` for the unused `addr` parameter.) No manual constant,
no extra dependency:

```zig
const rc = std.c.ptrace(.DENY_ATTACH, 0, null, 0);
// pid/addr/data are ignored by the kernel for this specific request; 0/null/0 is idiomatic.
```

This requires linking libc (`-lc` in `zig build-exe`, or `.linkLibC()` on the
`std.Build.Module` in `build.zig`) — `std.c.ptrace` is an `extern "c"` symbol resolved
against `libSystem`, which is effectively unavoidable on macOS anyway (there is no
supported way to make raw Darwin syscalls without going through `libSystem`; unlike Linux,
Apple does not treat the raw syscall numbers as a stable ABI across OS versions).

### The historical `dlsym` nuance

Older Objective-C/C write-ups (e.g. the widely-cited [Andrea Cardaci post on this exact
technique](https://cardaci.xyz/blog/2018/02/12/a-macos-anti-debug-technique-using-ptrace/))
resolve `ptrace` dynamically via `dlsym(RTLD_SELF, "ptrace")` instead of calling it
directly. That workaround exists specifically to dodge **Mac App Store static-analysis**
flags on apps that reference `ptrace` directly (Apple's review tooling has, at times,
flagged direct references to private/borderline APIs). If you are **not** shipping through
the Mac App Store — the common case for a directly-distributed, notarized commercial
tool — calling `std.c.ptrace(.DENY_ATTACH, ...)` directly, as verified above, is simpler
and has no functional downside. If you do need the dlsym-indirection for App Store
compliance, `std.c.dlsym`/`std.c.dlopen` exist for exactly this and take the same shape as
the C original.

## `sysctl`/`KERN_PROC`/`P_TRACED` — why this one goes through `@cImport`, not hand-rolled constants

`PT_DENY_ATTACH` blocks *future* attaches but says nothing about the current instant.  The
second, corroborating signal is the `P_TRACED` flag (`0x800`) in the kernel's per-process
`p_flag` bitmask, read via `sysctl(3)` with a `{CTL_KERN, KERN_PROC, KERN_PROC_PID, pid}`
MIB into a `struct kinfo_proc`.

**This is deliberately not in Zig's std** — confirmed by grepping the entire `lib/std`
tree for `kinfo_proc`, `P_TRACED`, and `KERN_PROC`: zero matches anywhere. That's not an
oversight. `struct kinfo_proc` (verified via Apple's own
[`darwin-xnu/bsd/sys/sysctl.h`](https://github.com/apple/darwin-xnu/blob/main/bsd/sys/sysctl.h))
is `{ kp_proc: extern_proc, kp_eproc: eproc }` — a large (measured: 648 bytes on
aarch64-macos), deeply nested struct full of kernel pointers, credentials, and
session/terminal bookkeeping that Apple has reshaped across major OS releases and does not
promise ABI stability for. Hand-transcribing that struct's exact field layout into a Zig
`extern struct` is exactly the kind of thing that silently breaks on the next macOS
version. `P_TRACED` itself, confirmed via
[`darwin-xnu/bsd/sys/proc.h`](https://github.com/apple/darwin-xnu/blob/main/bsd/sys/proc.h),
is `#define P_TRACED 0x00000800` on the `extern_proc.p_flag` field.

The correct move — and what "via C interop" means concretely in Zig — is to let the
**real, currently-shipping SDK header** define the struct for you, through `@cImport`,
instead of committing to a hand-copied layout:

```zig
const std = @import("std");

const c = @cImport({
    @cInclude("sys/sysctl.h");
    @cInclude("unistd.h");
});

fn sysctlTraced() !bool {
    var info: c.kinfo_proc = undefined;
    var size: usize = @sizeOf(c.kinfo_proc);
    var mib = [_]c_int{ c.CTL_KERN, c.KERN_PROC, c.KERN_PROC_PID, c.getpid() };
    const rc = c.sysctl(&mib, mib.len, &info, &size, null, 0);
    if (rc != 0) return error.SysctlFailed;
    return (info.kp_proc.p_flag & c.P_TRACED) != 0;
}
```

`@cImport` runs Zig's bundled Clang against the actual macOS SDK headers Zig ships for the
target, so `c.kinfo_proc`'s field offsets are whatever the *real* header says for *this*
SDK version — no drift between your hand-copied struct and the OS you're actually running
on. Verified constant values, read directly from the XNU headers above: `CTL_KERN = 1`,
`KERN_PROC = 14`, `KERN_PROC_PID = 1`.

**On `_DARWIN_C_SOURCE`:** some older write-ups claim you must
`@cDefine("_DARWIN_C_SOURCE", "1")` before `@cInclude("sys/sysctl.h")` to expose
`kinfo_proc` (POSIX-strict mode hides BSD extensions in some libc configurations). Tested
directly against Zig 0.16.0's bundled macOS SDK headers on this machine: **not required** —
`kinfo_proc` and friends resolved without it. If you point `@cImport` at a different or
older SDK and hit an "unknown type `kinfo_proc`" error, add the define defensively:

```zig
const c = @cImport({
    @cDefine("_DARWIN_C_SOURCE", "1"); // defensive; not needed on 0.16.0's bundled SDK
    @cInclude("sys/sysctl.h");
    @cInclude("unistd.h");
});
```

## Full verified example

```zig
const std = @import("std");

const c = @cImport({
    @cInclude("sys/sysctl.h");
    @cInclude("unistd.h");
});

fn sysctlTraced() !bool {
    var info: c.kinfo_proc = undefined;
    var size: usize = @sizeOf(c.kinfo_proc);
    var mib = [_]c_int{ c.CTL_KERN, c.KERN_PROC, c.KERN_PROC_PID, c.getpid() };
    const rc = c.sysctl(&mib, mib.len, &info, &size, null, 0);
    if (rc != 0) return error.SysctlFailed;
    return (info.kp_proc.p_flag & c.P_TRACED) != 0;
}

pub fn main() !void {
    const rc = std.c.ptrace(.DENY_ATTACH, 0, null, 0);
    std.debug.print("ptrace(PT_DENY_ATTACH) rc={d}\n", .{rc});

    const traced = try sysctlTraced();
    std.debug.print("P_TRACED set={}\n", .{traced});
}
```

Build with `zig build-exe macos_check.zig -lc`. Real, verified output on a clean (not
debugged) run: `ptrace(PT_DENY_ATTACH) rc=0` / `P_TRACED set=false`.

## Honest limit specific to this OS

Treat `PT_DENY_ATTACH` as the actually-supported primitive and `sysctl`/`P_TRACED` as a
secondary, corroborating signal you re-validate after OS upgrades — not because the
`@cImport` approach is fragile (it self-updates with the SDK), but because `kinfo_proc`'s
*semantic* meaning of individual fields is exactly the kind of thing Apple could
reorganize without documentation. `lldb` running with System Integrity Protection relaxed,
or a kernel extension that hooks `ptrace` before your call ever executes, defeats both
checks — see `references/bypass-techniques-and-honest-limits.md`.
