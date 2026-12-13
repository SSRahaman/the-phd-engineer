# Windows: `IsDebuggerPresent`, the PEB, and `NtQueryInformationProcess` — verified on Zig 0.16.0

> Verified: the full example below was cross-compiled clean with
> `zig build-exe -target x86_64-windows-gnu windows_check.zig -O Debug` against the real
> Zig 0.16.0 toolchain, producing a `PE32+ executable (console) x86-64, for MS Windows`
> binary. Running it requires Windows (not available on this macOS host), so this layer is
> compile-verified rather than execution-verified — call this out if you need runtime
> confirmation before shipping.

## Layer 1: `IsDebuggerPresent` — hand-declare it, std doesn't wrap it

Confirmed by grepping the entire `lib/std` tree: `IsDebuggerPresent` appears **nowhere** —
not in `lib/std/os/windows/kernel32.zig`, not anywhere else. Zig's `kernel32.zig` wraps a
useful subset of the Win32 API, not all of it, and this one didn't make the cut. Declare it
yourself, in the same style std's own `kernel32.zig` bindings use:

```zig
const windows = std.os.windows;

extern "kernel32" fn IsDebuggerPresent() callconv(.winapi) windows.BOOL;
```

`windows.BOOL` (and `windows.BOOLEAN`) are **not** plain integers in Zig's std — they're a
generic wrapper enum (`fn Bool(comptime BackingInteger: type) type`) with `.FALSE = 0`,
a non-exhaustive `_` catch-all for "true", and `.toBool()`/`.fromBool()` methods. Compare
with `.toBool()`, not `!= 0`:

```zig
const api_says_debugged = IsDebuggerPresent().toBool();
```

This is the check every unpacking tutorial patches first (either NOP the call or hook it
to always return `FALSE`) — treat it as a filter for casual inspection, not your real
defense. Layer 2 and 3 cost an attacker more.

## Layer 2: the PEB — `std.os.windows.peb()` is real, and field offsets are automatic

The Process Environment Block carries the same information Windows' own debuggers read.
Verified in `lib/std/os/windows.zig`: `pub fn peb() *PEB` is a genuine, portable std
function — no hand-declaration needed — implemented with inline assembly per architecture:

```zig
pub fn peb() *PEB {
    // ...
    switch (native_arch) {
        .aarch64 => return asm ("ldr %[ptr], [x18, #0x60]" : [ptr] "=r" (-> *PEB)),
        .x86     => return asm ("movl %%fs:0x30, %[ptr]"   : [ptr] "=r" (-> *PEB)),
        .x86_64  => return asm ("movq %%gs:0x60, %[ptr]"   : [ptr] "=r" (-> *PEB)),
        else => {},
    }
    return teb().ProcessEnvironmentBlock;
}
```

This isn't a novelty — **std's own `std.process.abort()` uses it**, verified in
`lib/std/process.zig`:

```zig
if (native_os == .windows) {
    if (builtin.mode == .Debug and windows.peb().BeingDebugged.toBool()) {
        @breakpoint();
    }
    windows.ntdll.RtlExitUserProcess(3);
}
```

i.e. in a Debug build, if a debugger is attached, `abort()` deliberately triggers a
software breakpoint at the abort site instead of just dying — letting you inspect state in
the attached debugger right where the abort happened. That's a real precedent for exactly
this skill's pattern, shipped in the compiler's own standard library.

### `BeingDebugged` and `NtGlobalFlag` — no manual pointer arithmetic

`lib/std/os/windows.zig`'s `PEB` is a real `extern struct` with the actual fields, laid out
by Zig's compiler according to the target's C ABI:

```zig
pub const PEB = extern struct {
    InheritedAddressSpace: BOOLEAN,
    ReadImageFileExecOptions: BOOLEAN,
    BeingDebugged: BOOLEAN,       // classic offset 0x2, both x86 and x64
    BitField: UCHAR,
    Mutant: HANDLE,
    // ...
    NumberOfProcessors: ULONG,
    NtGlobalFlag: ULONG,          // 0x68 on x86, 0xBC on x64 -- computed, not hardcoded
    // ...
};
```

Contrast this with the classic C/asm technique, which hardcodes `PEB+0x02` and
`PEB+0x68`/`PEB+0xBC` (the offset differs by architecture — verified: 0x68 on 32-bit,
0xBC on 64-bit) as raw pointer arithmetic. In Zig, you just dereference the field:

```zig
const peb = windows.peb();
const being_debugged = peb.BeingDebugged.toBool();
const nt_global_flag = peb.NtGlobalFlag;
```

The compiler computes the correct offset for whatever target you're building — no
`#ifdef _WIN64` twin code paths.

### The `NtGlobalFlag & 0x70` heuristic

`NtGlobalFlag` is `0` by default and attaching a debugger to an *already-running* process
does **not** change it. But when a process is **launched under a debugger** (`gdb
--args`/`windbg -g`/Visual Studio's "Start Debugging"), the loader sets three heap-
debugging flags as a side effect: `FLG_HEAP_ENABLE_TAIL_CHECK` (`0x10`),
`FLG_HEAP_ENABLE_FREE_CHECK` (`0x20`), and `FLG_HEAP_VALIDATE_PARAMETERS` (`0x40`) — which
OR together to `0x70`. This is long-established public technique (independently documented
across multiple reverse-engineering references, e.g. the
[Checkpoint evasion techniques encyclopedia](https://anti-debug.checkpoint.com/techniques/debug-flags.html)
and [Unprotect Project](https://unprotect.it/technique/ntglobalflag/)):

```zig
const launched_under_debugger = (peb.NtGlobalFlag & 0x70) != 0;
```

Note the scope: this detects being *launched* under a debugger, not a debugger attaching
later to an already-running process — that's what Layer 3 is for.

## Layer 3: `NtQueryInformationProcess` — asks the kernel directly, survives a patched PEB

`std.os.windows.ntdll.NtQueryInformationProcess` is a real std extern, verified in
`lib/std/os/windows/ntdll.zig`:

```zig
pub extern "ntdll" fn NtQueryInformationProcess(
    ProcessHandle: HANDLE,
    ProcessInformationClass: PROCESS.INFOCLASS,
    ProcessInformation: *anyopaque,
    ProcessInformationLength: ULONG,
    ReturnLength: ?*ULONG,
) callconv(.winapi) NTSTATUS;
```

`PROCESS.INFOCLASS` (`lib/std/os/windows.zig`) is a real, fully-populated enum — the three
debug-relevant members, with their exact numeric values as shipped in std:

```zig
pub const INFOCLASS = enum(c_int) {
    BasicInformation = 0,
    // ...
    DebugPort = 7,
    // ...
    DebugObjectHandle = 30,
    DebugFlags = 31,
    // ...
};
```

Get the current process's pseudo-handle via `windows.GetCurrentProcess()` (also real std,
`lib/std/os/windows.zig`). Full verified pattern:

```zig
var debug_port: usize = 0;
const status = windows.ntdll.NtQueryInformationProcess(
    windows.GetCurrentProcess(),
    .DebugPort,
    &debug_port,
    @sizeOf(usize),
    null,
);
const nt_says_debugged = status == .SUCCESS and debug_port != 0;
```

### The three classes have three *different* semantics — this is the gotcha

| Class | Value | Output type | Meaning |
|---|---|---|---|
| `ProcessDebugPort` (`7`) | pointer-sized (`ULONG_PTR`/`usize`) | **nonzero = debugged**, `0` = clean |
| `ProcessDebugObjectHandle` (`30`) | `HANDLE` | a valid handle = debugged; commonly documented to return `STATUS_PORT_NOT_SET` (an undocumented NTSTATUS, ~`0xC0000353`) when not debugged — this exact status name is community-documented, not Microsoft-published, so verify empirically before hard-coding a comparison against it |
| `ProcessDebugFlags` (`31` / `0x1f`) | `ULONG` | **inverted**: `0` = debugged (`EPROCESS_NO_DEBUG_INHERIT` clear), nonzero = clean |

`DebugFlags` being inverted relative to the other two is the single easiest mistake to
make in this whole skill — mirror-check your logic against real behavior (attach a real
debugger and print the value) before shipping, not just against this table.

## Full verified example (cross-compiled clean)

```zig
const std = @import("std");
const windows = std.os.windows;

extern "kernel32" fn IsDebuggerPresent() callconv(.winapi) windows.BOOL;

pub fn main() !void {
    const api_says_debugged = IsDebuggerPresent().toBool();

    const peb = windows.peb();
    const peb_being_debugged = peb.BeingDebugged.toBool();
    const nt_global_flag = peb.NtGlobalFlag;

    var debug_port: usize = 0;
    const status = windows.ntdll.NtQueryInformationProcess(
        windows.GetCurrentProcess(),
        .DebugPort,
        &debug_port,
        @sizeOf(usize),
        null,
    );
    const nt_says_debugged = status == .SUCCESS and debug_port != 0;

    std.debug.print("api={} peb={} flag={d} nt={}\n", .{
        api_says_debugged, peb_being_debugged, nt_global_flag, nt_says_debugged,
    });
}
```

Build with `zig build-exe -target x86_64-windows-gnu windows_check.zig` — no `-lc` needed
(`kernel32`/`ntdll` are resolved as native Windows DLL imports, not through libc).

## Honest limit specific to this OS

ScyllaHide and TitanHide exist specifically to patch every one of these results at once —
they hook `IsDebuggerPresent`, zero the PEB's `BeingDebugged`/`NtGlobalFlag` in the target
process's memory, and intercept `NtQueryInformationProcess` to lie about all three
`INFOCLASS` values simultaneously. None of layers 1–3 survives a plugin built for exactly
this purpose; they raise the cost for casual/scripted analysis, not a determined attacker
with the right tooling. A kernel-mode debugger (WinDbg over a KDNET/serial connection)
bypasses this entire layer categorically — it never touches usermode PEB state or calls
usermode NTAPI functions the way these checks assume. See
`references/bypass-techniques-and-honest-limits.md`.
