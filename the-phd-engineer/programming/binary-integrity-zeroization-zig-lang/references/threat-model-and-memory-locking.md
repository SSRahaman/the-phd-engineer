# Threat model: what zeroization actually protects against, and `std.process.lockMemory`

## The threat model, precisely

"Secure zeroization" (`references/secure-zeroization.md`) and constant-time
comparison (`references/constant-time-comparison.md`) protect against three
specific, related scenarios, all of which share one property: **the process
already ran correctly and is done with the secret** — the risk is what
happens to that memory *afterward*.

| Threat | What happens | What stops it |
|---|---|---|
| **Cold-boot attack** | RAM retains its contents for a short window after power loss (longer if physically cooled). An attacker with physical access reboots into a minimal OS or pulls the DIMMs into another machine and reads memory directly. | Nothing was left to find — `secureZero` wiped the secret before the process that held it exited or the memory was reused. |
| **Core dump** | A crash (or an explicit debugging dump) writes the process's full memory image to disk. Anyone who can read that file later reads every secret that was resident at crash time. | `RLIMIT_CORE` set to 0 (below) prevents the dump from being written at all; zeroization ensures nothing sensitive is in memory to dump in the first place once it's no longer needed. |
| **Swap / heap reuse** | The OS pages memory to disk under pressure; freed heap memory is handed to the next allocation without being cleared. A later process (or a swap-file/hibernation-file inspection) can read stale bytes that were never overwritten. | Zeroing before free removes the risk from *that* allocation; `lockMemory` (below) prevents swap for the pages you lock, for as long as they're locked. |

## What none of this covers

Be precise about the boundary, because it's easy to overstate what
zeroization buys you:

- **A live memory dump while the process is still running and the secret is
  still in active use.** If an attacker can read process memory *right
  now*, zeroing code that hasn't executed yet does nothing — this is a
  live-debugger/ptrace-access problem, not a zeroization problem. Pair with
  the `anti-debugging-zig-lang` skill.
- **Hibernation files.** A laptop's suspend-to-disk image can contain
  everything that was in RAM, including locked pages — `mlock`/`lockMemory`
  guards against *swap*, not against the OS's hibernation mechanism, which
  operates below that layer on most systems.
- **GPU memory, DMA-accessible buffers, or anything copied outside the
  region you explicitly zero.** If a secret's bytes were ever copied into a
  buffer you didn't track (a logging call, a `std.fmt` intermediate, a
  debugger's scratch buffer), zeroing the original doesn't reach the copy.
- **Compiler/allocator-internal copies you don't control.** Value semantics
  in Zig mean a `[N]u8` gets copied on assignment/return by default; every
  copy is a separate address that needs its own zeroing if you can't
  guarantee it was elided. Preferring pointers/slices to a single buffer
  over passing secret-shaped values by copy reduces (doesn't eliminate)
  this surface.

## `std.process.lockMemory` and friends — real, built into std as of 0.16.0

Confirmed present in `lib/std/process.zig` and compiled/run directly:

```zig
pub const LockMemoryOptions = struct {
    /// Lock pages that are currently resident and mark the entire range so
    /// that the remaining nonresident pages are locked when they are
    /// populated by a page fault.
    on_fault: bool = false,
};

pub fn lockMemory(memory: []align(std.heap.page_size_min) const u8, options: LockMemoryOptions) LockMemoryError!void
pub fn unlockMemory(memory: []align(std.heap.page_size_min) const u8) UnlockMemoryError!void

pub const LockMemoryAllOptions = struct {
    current: bool = false,
    future: bool = false,
    on_fault: bool = false, // asserted to be used with current and/or future
};
pub fn lockMemoryAll(options: LockMemoryAllOptions) LockMemoryError!void
pub fn unlockMemoryAll() UnlockMemoryError!void
```

`lockMemory`/`unlockMemory` wrap `mlock`/`mlock2`/`munlock`;
`lockMemoryAll`/`unlockMemoryAll` wrap `mlockall`/`munlockall` (`current` =
lock all currently-mapped pages, `future` = also lock anything mapped
later — this is the `MCL_CURRENT`/`MCL_FUTURE` distinction from the C API).
Note `lockMemory` does **not** take an `Io` parameter — unlike almost
everything else touched in this skill, it's a direct `posix` syscall
wrapper, not routed through the 0.16.0 Io interface.

**Compiled and run:**

```zig
const page_size = std.heap.pageSize(); // 16384 on this machine (Apple Silicon's actual page size)

const buf = try std.heap.page_allocator.alignedAlloc(
    u8,
    .fromByteUnits(std.heap.page_size_min),
    std.heap.page_size_min,
);
defer std.heap.page_allocator.free(buf);

try std.process.lockMemory(buf, .{});
// ... use buf for the secret ...
try std.process.unlockMemory(buf);
```

Output: `lockMemory succeeded` / `unlockMemory succeeded`. The `align(...)`
requirement on the parameter type is not decorative — `mlock` operates on
whole pages, so pass memory that's actually page-aligned (as above via
`alignedAlloc`), not an arbitrary offset into a larger allocation.

**Windows gap, confirmed by reading the source, not by testing (no Windows
machine available):** the Windows branch of `lockMemory` is a literal
no-op today —

```zig
pub fn lockMemory(memory: ..., options: LockMemoryOptions) LockMemoryError!void {
    if (native_os == .windows) {
        // TODO call VirtualLock
    }
    if (!options.on_fault and @TypeOf(posix.system.mlock) != void) { ... }
    ...
    return error.UnsupportedOperation;
}
```

There's a `// TODO call VirtualLock` comment with no call beneath it, so on
Windows this function currently falls through every branch and returns
`error.UnsupportedOperation`. If you need swap protection on Windows today,
you'd call `VirtualLock` yourself via a hand-declared `extern "kernel32"`
binding (not present in `std.os.windows.kernel32` — confirmed absent, same
gap noted for PE parsing in `references/self-integrity-text-hashing.md`)
rather than relying on `std.process.lockMemory` to do it for you. Re-check
this against a current Zig install before relying on either behavior — a
`TODO` is exactly the kind of thing that gets fixed between releases.

## Disabling core dumps: `std.posix.setrlimit(.CORE, ...)`

Confirmed present (`lib/std/posix.zig`: `getrlimit`/`setrlimit`, taking a
per-OS `rlimit_resource` enum that includes `.CORE` on Linux and the BSD
family) and compiled/run for the read side:

```zig
const lim = try std.posix.getrlimit(.CORE);
std.debug.print("RLIMIT_CORE cur={d} max={d}\n", .{ lim.cur, lim.max });
// On this machine/shell: cur=0 max=9223372036854775807 (already disabled
// by the environment -- don't assume that's true for yours; set it
// explicitly rather than relying on an inherited shell default)
```

To disable core dumps from inside your own program regardless of the
inherited environment:

```zig
try std.posix.setrlimit(.CORE, .{ .cur = 0, .max = 0 });
```

This stops a crash from writing your process's entire memory image
(including anything not-yet-zeroed) to a `core`/`core.<pid>` file an
attacker with disk access could read at leisure. It's a coarse, whole-process
tool — set it early, before handling any secret, not conditionally around
just the sensitive section.

## How this compares to the Rust equivalent

The `secret-zeroization-rust-lang` skill's own verified finding: neither
`zeroize` nor `secrecy` touch `mlock` at all — `secrecy`'s docs explicitly
disclaim it to stay `no_std`-friendly and `forbid(unsafe_code)`, leaving
swap/core-dump protection as something you'd bolt on yourself via `libc`
FFI or a dedicated memory-locking crate (not itself verified as part of
this Zig-focused research pass — check that skill's own references for
current recommendations). Zig's situation as of 0.16.0 is the
opposite: `std.process.lockMemory`/`lockMemoryAll` and
`std.posix.setrlimit` ship in std with no extra dependency, on Linux and
macOS at least — genuinely less to assemble yourself than the Rust
ecosystem currently requires for the same guarantee, modulo the Windows gap
above.

## Putting the pieces together

A realistic ordering for a secret that must survive cold-boot/core-dump
scrutiny while in use, then vanish cleanly:

1. At process start (or before handling the first secret): `setrlimit(.CORE,
   .{.cur = 0, .max = 0})` once, process-wide.
2. Allocate the secret's backing memory page-aligned, `lockMemory` it.
3. Use it; compare any signatures/MACs against it with
   `std.crypto.timing_safe.eql`/`compare`, never `==`/`std.mem.eql`.
4. `defer`, in this order (defers run LIFO, so write them in reverse of
   this list): `unlockMemory`, then `secureZero`, then free.

None of steps 1–4 substitutes for another — dropping any one leaves a real,
specific gap described in the table at the top of this page.
