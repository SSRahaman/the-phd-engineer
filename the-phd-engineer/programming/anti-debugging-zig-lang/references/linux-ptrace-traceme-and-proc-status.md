# Linux: self-`ptrace` and `/proc/self/status` — verified on Zig 0.16.0

> Verified: the full example at the bottom of this file was cross-compiled clean with
> `zig build-exe -target x86_64-linux-gnu linux_check.zig -O Debug` against the real Zig
> 0.16.0 toolchain (aarch64-macos host). It produces a static ELF binary with no warnings.

## The mechanism

Linux's `ptrace(2)` enforces a **single-tracer invariant**: at most one process may be the
tracer of another at any given time. `PTRACE_TRACEME` asks the kernel to register the
calling process's real parent as its tracer. Called early in `main()`, before any external
debugger has had a chance to attach, this has two effects:

1. **If a debugger is already attached** (it got there first — e.g. you were launched
   under `gdb --args`, or a tracer attached during a brief startup race), the kernel
   already has a tracer slot occupied. `PTRACE_TRACEME` then fails with `EPERM`
   (`error.PermissionDenied` in Zig).
2. **If no debugger is attached**, the call succeeds and registers your real parent as
   tracer — which, as a side effect, **occupies the single tracer slot**, so a debugger
   arriving afterward and calling `PTRACE_ATTACH` also fails with `EPERM`.

Either way, the presence of `EPERM` from this call is the signal. This is the same
technique described in the widely-cited Stack Overflow answer ["How to detect if the
current process is being run by GDB"](https://stackoverflow.com/questions/3596781/how-to-detect-if-the-current-process-is-being-run-by-gdb)
and is functionally identical to the Rust `nix::sys::ptrace::traceme()` pattern in the
sibling `anti-debugging-rust-lang` skill — same kernel mechanism, different binding.

## The real Zig API surface (verified against `lib/std` in the 0.16.0 install)

Zig gives you three layers, from most to least portable:

| Layer | Signature | Notes |
|---|---|---|
| `std.posix.ptrace` | `pub fn ptrace(request: u32, pid: pid_t, addr: usize, data: usize) PtraceError!void` | **Portable** — one function, works on Linux/macOS/the BSDs, `@compileError`s on Windows/WASI/etc. Converts `errno` into a proper Zig error union. This is what you should call. |
| `std.os.linux.ptrace` | `pub fn ptrace(req: u32, pid: pid_t, addr: usize, data: usize, addr2: usize) usize` | Linux-only **raw syscall wrapper** (`syscall5(.ptrace, ...)`). Returns a raw `usize`, no errno decoding. `std.posix.ptrace` calls this internally when `!builtin.link_libc`. |
| `std.c.ptrace` | `extern "c" fn ptrace(request: c_int, pid: pid_t, addr: ?*anyopaque, data: ?*anyopaque) c_long;` | The libc extern. `std.posix.ptrace` calls *this* when `builtin.link_libc` is true. |

The request constant lives at `std.os.linux.PTRACE.TRACEME` (value `0`) — `lib/std/os/linux.zig`
defines the whole `PTRACE` namespace (`TRACEME`, `PEEKTEXT`, `ATTACH`, `DETACH`,
`SETOPTIONS`, `GETREGSET`, `SEIZE`, ...), not just the one constant you need here.

### The no-libc default already defeats an `LD_PRELOAD` shim

This is worth calling out explicitly: if you build **without** `-lc` (Zig's default for a
plain `zig build-exe foo.zig -target x86_64-linux-gnu`, which is exactly how the example
below was verified), `std.posix.ptrace` takes the `linux.ptrace(...)` branch — a direct
`syscall5` — never touching the libc `ptrace` symbol at all. An attacker's `LD_PRELOAD`
shim that intercepts libc's `ptrace()` to always report success has nothing to hook. If
you *do* link libc (needed for other reasons — DNS resolution, some libc-only syscalls),
the `std.c.ptrace` extern goes through the dynamic symbol table like any other libc call
and **is** interceptable by `LD_PRELOAD`; prefer the no-libc build for this specific check,
or call `std.os.linux.ptrace` directly regardless of `link_libc` to force the syscall path.

## `/proc/self/status`'s `TracerPid` — the corroborating check

`PTRACE_TRACEME` only tells you about the instant it ran. A debugger can attach later, or
via `PTRACE_SEIZE` (which doesn't collide with an existing `PTRACE_TRACEME` registration
the same way `PTRACE_ATTACH` does, on some kernel configurations). Poll
`/proc/self/status`'s `TracerPid` field on a timer as the second, structurally different
signal — nonzero means *some* process currently has you traced.

### Reading it under Zig 0.16.0's `std.Io`

0.16.0's headline change is that **all** file I/O now takes an explicit `std.Io` instance
instead of going through `std.fs` directly. Verified pattern (this is the actual code that
compiled clean above):

```zig
const std = @import("std");

pub fn main() !void {
    var threaded: std.Io.Threaded = .init(std.heap.page_allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();

    var file = try std.Io.Dir.openFileAbsolute(io, "/proc/self/status", .{});
    defer file.close(io);

    var buf: [64]u8 = undefined; // small scratch buffer for the Reader itself
    var file_reader = file.reader(io, &buf);
    const contents = try file_reader.interface.allocRemaining(
        std.heap.page_allocator,
        .limited(8192), // /proc/self/status is a few KB; bound the read defensively
    );
    defer std.heap.page_allocator.free(contents);

    var tracer_pid: i32 = 0;
    var lines = std.mem.splitScalar(u8, contents, '\n');
    while (lines.next()) |line| {
        if (std.mem.startsWith(u8, line, "TracerPid:")) {
            const value = std.mem.trim(u8, line["TracerPid:".len..], " \t");
            tracer_pid = std.fmt.parseInt(i32, value, 10) catch 0;
            break;
        }
    }
    std.debug.print("tracer_pid={d}\n", .{tracer_pid});
}
```

Notes on the API, verified by reading `lib/std/Io/Threaded.zig` and `lib/std/Io/Reader.zig`
directly:

- `std.Io.Threaded` is the default synchronous ("do I/O on the calling thread, spawn
  threads only for explicit `Io.async`") implementation. `.init(allocator, .{})` — every
  `InitOptions` field has a default, so the empty `.{}` is valid for this use case.
  This exact pattern (`var threaded: std.Io.Threaded = .init(gpa, .{...});`) is what
  Zig's own compiler-generated `_start` uses to hand your `main()` an `Io` — see
  `lib/std/start.zig`.
- `std.Io.Dir.openFileAbsolute(io, path, options)` — note `io` is the **first**
  parameter, not a method receiver; most of the new `Io.*` API reads this way.
- `file.reader(io, buffer)` gives you an `std.Io.Reader` (a *different* type than the
  file itself) whose `buffer` parameter is scratch space for the reader's internal
  bookkeeping — it is **not** where your data ends up. `allocRemaining(allocator, limit)`
  is what actually returns the file's bytes, heap-allocated, up to `limit` (an
  `std.Io.Limit` — use `.limited(n)` or `.unlimited`).
- If you'd rather avoid an allocation entirely (this file never exceeds a few KB, but you
  may be running this check on a tight budget), `takeDelimiterExclusive(r, '\n')` in a
  loop reads line-by-line into the reader's own buffer without a heap allocation — useful
  if you bump the scratch `buf` above to something that comfortably holds one line
  (`TracerPid:` typically appears within the first ~10 lines of the file).

## The seccomp/Docker `EPERM` trap

The default Docker/OCI seccomp profile denies the `ptrace` syscall outright (`EPERM`)
unless the container was started with `--cap-add=SYS_PTRACE` or `--security-opt
seccomp=unconfined`. That is **the exact same errno** a real attached tracer produces via
the single-tracer-invariant path above. If you ship a Linux binary that might run in a
stock container (CI runners, serverless, customer Docker deployments), a bare
`std.posix.ptrace(...) catch { /* assume debugged */ }` will false-positive on every such
run.

The fix: don't trust `ptrace()` failure alone. Cross-check `TracerPid`:

```zig
const ptrace_denied = blk: {
    std.posix.ptrace(std.os.linux.PTRACE.TRACEME, 0, 0, 0) catch |err| {
        break :blk (err == error.PermissionDenied);
    };
    break :blk false;
};
// tracer_pid computed via the /proc/self/status read above
const really_debugged = ptrace_denied and tracer_pid != 0;
```

A `ptrace_denied == true` with `tracer_pid == 0` is the seccomp/Yama-denial signature, not
a real tracer — a real tracer leaves both signals set. This distinction matters
operationally (don't page someone for a false "tampering detected" alert from routine CI),
even though for the *key-folding* pattern in `references/key-folding-decryption-pattern.md`
you may deliberately choose to fold in `ptrace_denied` alone anyway, accepting that a
locked-down container produces a (harmlessly) wrong key rather than a working one — see
that reference for the trade-off.

## Call it early, and call it once per signal source

`PTRACE_TRACEME` should run as close to process start as practical — every instruction
that executes before it is a window where a debugger could attach first without tripping
the check. `TracerPid` polling, by contrast, is cheap enough to run on a periodic timer
throughout the process lifetime (a debugger can always attach *after* your one-shot
startup check runs) — see `references/release-gating-and-build-integration.md` for wiring
this into your build so it doesn't run under your own `zig build test`.
