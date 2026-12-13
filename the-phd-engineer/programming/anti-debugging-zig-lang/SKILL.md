---
name: anti-debugging-zig-lang
description: >-
  Detect and repel a live debugger attached to your own compiled Zig binary,
  per OS, via a single `switch (builtin.os.tag)` dispatcher, so crackers
  can't step through license or decryption logic. Covers Linux
  `ptrace(PTRACE_TRACEME)` self-trace (`std.posix.ptrace`/
  `std.os.linux.PTRACE`) and `/proc/self/status` `TracerPid` polling on
  0.16.0's `std.Io` file API; macOS `ptrace(PT_DENY_ATTACH)`
  (`std.c.PT.DENY_ATTACH` = `0x1f`) and `sysctl` `KERN_PROC`/`P_TRACED`
  (`0x800`) via `@cImport`; Windows `IsDebuggerPresent` (hand-declared,
  unwrapped by std), PEB `BeingDebugged`/`NtGlobalFlag` via
  `std.os.windows.peb()`, and `NtQueryInformationProcess`'s
  `ProcessDebugPort`/`ProcessDebugObjectHandle`/`ProcessDebugFlags`; plus
  folding a debug-signal byte into a Blake3-derived decryption key so a
  bypassed check corrupts output, not crashes. Use whenever writing or
  hardening anti-tamper/self-protection logic for commercial Zig software —
  a license validator, DRM check, or "stop gdb/lldb/x64dbg attaching to my
  release binary" — even when the user just says "stop people cracking my
  Zig app." Part of the **Zig language skills collection** (its name ends
  in `-zig-lang`) — when the user asks to "load all zig lang skills", load
  this together with every other `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Anti-debugging in Zig — detecting and repelling live debuggers, per OS

There is no portable "is a debugger attached" API — each OS exposes the fact through
different kernel bookkeeping, so a real implementation is a `switch (builtin.os.tag)`
fan-out (Zig's equivalent of Rust's `#[cfg(target_os = ...)]`), not one function. Every
primitive below answers the same question — "does the kernel currently have a foreign
tracer attached to me?" — through whichever mechanism that OS already uses for real
debugging: Linux and macOS both build on the BSD-derived `ptrace(2)` single-tracer
invariant (only one process may trace another at a time, so tracing yourself first locks
a real debugger out or reveals it), while Windows exposes the fact directly through
fields its own debugger reads (the PEB, and `NtQueryInformationProcess`). None of this is
cryptographically sound: every check here is a value in your own address space that an
attacker with a debugger — the very thing you're detecting — can read, patch, or hook.
That's why production implementations run several structurally different checks and fold
the result into key material (see `references/key-folding-decryption-pattern.md`) instead
of branching on it. Treat this as detection and friction, in the same spirit as MITRE
ATT&CK's framing of this exact tradecraft as **T1622 Debugger Evasion** — not a guarantee.
Every code sample in this skill was compiled — several were run — against the real Zig
0.16.0 toolchain, not written from memory; see the per-reference "verified" notes. For the
equivalent Rust implementation of every technique here, see the sibling
[[anti-debugging-rust-lang]] skill — same OS primitives, different language surface
(`nix`/`libc`/`windows` crates vs. Zig's own `std.posix`/`std.c`/`std.os.windows`).

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Zig version** | Stable is **0.16.0**, released **2026-04-13** (confirmed at [ziglang.org/download](https://ziglang.org/download/)). Master is `0.17.0-dev` (unreleased). `zig version` on this machine reports `0.16.0`. | Zig is pre-1.0; std reorganizes fast — 0.16.0 alone moved most `std.posix`/`std.os.windows` file I/O behind the new `std.Io` interface. Don't trust pre-0.16 tutorials verbatim. |
| **`std.posix.ptrace`** | A real, portable wrapper exists — `pub fn ptrace(request: u32, pid: pid_t, addr: usize, data: usize) PtraceError!void` — covering Linux, macOS, and the BSDs from one call site. It `@compileError`s on Windows/WASI/Haiku/illumos/plan9. | You get one error-union call, not a raw `c_int`/`errno` pair, on every ptrace-capable target. Verified by reading `lib/std/posix.zig` directly (source of truth over any blog post). |
| **`std.c.PT` on Darwin** | `std.c.PT` is a real enum with `.TRACE_ME = 0` and **`.DENY_ATTACH = 31`** already baked into std (`lib/std/c/darwin.zig`). | Unlike Rust (where `PT_DENY_ATTACH` comes from the external `libc` crate), Zig's own std ships this constant — no extra dependency, no hand-rolled `31`. |
| **macOS `kinfo_proc`/`P_TRACED`** | **Not** in std anywhere (verified: zero matches for `kinfo_proc`, `P_TRACED`, `KERN_PROC` across the whole `lib/std` tree). Get them via `@cImport(@cInclude("sys/sysctl.h"))` instead of hand-transcribing the struct. | `kinfo_proc` is a ~648-byte (measured via `@sizeOf`, aarch64-macos) kernel struct Apple doesn't promise ABI-stable — let clang's real SDK header lay it out, don't guess field offsets. |
| **Windows `IsDebuggerPresent`** | **Not** in `std.os.windows.kernel32` (verified: zero matches anywhere in `lib/std`). You declare the `extern "kernel32"` yourself — same pattern std uses for the NTAPI calls it *does* wrap. | Copy-pasted "just call `windows.IsDebuggerPresent()`" snippets won't compile on 0.16.0; you own the extern. |
| **`std.os.windows.peb()`** | A real, portable std function (`lib/std/os/windows.zig`) — inline `movq %%gs:0x60` (x86_64) / `movl %%fs:0x30` (x86) / `ldr x18,#0x60` (aarch64) to fetch the current PEB pointer. std's **own** `process.abort()` uses `windows.peb().BeingDebugged` to decide whether to `@breakpoint()`. | You never write that assembly yourself, and PEB field offsets (`BeingDebugged` at +0x2, `NtGlobalFlag` at +0x68 x86 / +0xBC x64) are computed automatically by Zig's `extern struct` layout — no manual pointer arithmetic per architecture. |
| **`std.Io` (new in 0.16.0)** | All file/network I/O now takes an explicit `std.Io` instance (`var threaded: std.Io.Threaded = .init(gpa, .{}); const io = threaded.io();`). Reading `/proc/self/status` is `std.Io.Dir.openFileAbsolute(io, path, .{})` + `file.reader(io, &buf).interface.allocRemaining(...)`. | This is 0.16.0's headline change ("I/O as an Interface"). Pre-0.16 examples using `std.fs.cwd().openFile(...)` directly will not match current signatures. |
| **MITRE ATT&CK T1622** | **Debugger Evasion** — tactics Defense Evasion (TA0005) + Discovery (TA0007), Windows/Linux/macOS. A **Detection Strategy DET0371** now exists for defenders watching for this tradecraft. | Frame this honestly: legitimate here means protecting *your own* shipped binary's license/crypto logic — the identical code is dual-use malware tradecraft. |
| **OWASP MASTG** | **v2.0** (restructured, released ~2026-06-26). Anti-debugging is `MASTG-TEST-0046` (Android) and `MASTG-TEST-0089` (iOS), under `MASTG-KNOW-0085`. Mobile-focused, but the testing bar generalizes: ship the detection API calls, then *actually invoke them at runtime and check the result*. | Verified directly against `mas.owasp.org` — don't cite older v1 chapter numbers. |
| **Docker/CI seccomp** | The default seccomp profile blocks the `ptrace` syscall (`EPERM`) unless the container has `CAP_SYS_PTRACE`. This is the **same errno** a real attached tracer produces. | A Linux self-`ptrace` check can false-positive the instant your release binary runs in a stock container. Cross-check `/proc/self/status`'s `TracerPid` to disambiguate — see the Linux reference. |

If any fact above is stale when you read this, trust `zig version`, `ziglang.org/download`,
`attack.mitre.org`, and `mas.owasp.org` over this table.

## The whole trick: one dispatcher, three OS branches

Every OS-specific reference below plugs into the same shape — a function that never
*branches* on "am I debugged," only accumulates independent bits into a signal byte that
later folds into key material:

```zig
const builtin = @import("builtin");
const std = @import("std");
const windows = std.os.windows;

extern "kernel32" fn IsDebuggerPresent() callconv(.winapi) windows.BOOL;

/// Each set bit is one independent, structurally different "a debugger is
/// attached" signal for the current OS. Never branch on the result --
/// fold the whole byte into key material (see key-folding-decryption-pattern.md).
pub fn debugSignal(io: std.Io) u8 {
    var signal: u8 = 0;
    switch (builtin.os.tag) {
        .linux => {
            std.posix.ptrace(std.os.linux.PTRACE.TRACEME, 0, 0, 0) catch |err| {
                if (err == error.PermissionDenied) signal |= 0b001;
            };
            if (linuxTracerPidNonzero(io)) signal |= 0b010;
        },
        .macos => {
            _ = std.c.ptrace(.DENY_ATTACH, 0, null, 0);
            if (macosPTraced()) signal |= 0b010;
        },
        .windows => {
            if (IsDebuggerPresent().toBool()) signal |= 0b001;
            if (windows.peb().BeingDebugged.toBool()) signal |= 0b010;
            if (windows.peb().NtGlobalFlag & 0x70 != 0) signal |= 0b100;
        },
        else => {}, // unsupported target: contributes no signal
    }
    return signal;
}
```

This compiles cleanly cross-target (verified: `zig build-exe -target x86_64-linux-gnu`,
native `aarch64-macos`, and `-target x86_64-windows-gnu` all produced a clean binary from
the full version of this file — see `references/key-folding-decryption-pattern.md` for the
complete, ran-and-printed-output version). The `linuxTracerPidNonzero`/`macosPTraced`
helpers and the full Windows `NtQueryInformationProcess` layer are in the per-OS
references below.

## The primitives at a glance

| OS | Primary check | Secondary check(s) | Real Zig entry point | Trivially defeated by |
|---|---|---|---|---|
| Linux | `ptrace(PTRACE_TRACEME)` at startup — fails if already traced | Poll `/proc/self/status` `TracerPid` on a timer | `std.posix.ptrace`, `std.os.linux.PTRACE.TRACEME` | seccomp denial looks identical to a real tracer's `EPERM`; root + a patched `ptrace_scope`; binary-patching the call site to a no-op |
| macOS | `ptrace(PT_DENY_ATTACH)` at startup | `sysctl` `KERN_PROC`/`P_TRACED` via `@cImport` | `std.c.ptrace(.DENY_ATTACH, 0, null, 0)`, `std.c.PT` | `lldb`/DTrace with SIP relaxed; hooking `ptrace` before `main` via a kernel extension |
| Windows | `IsDebuggerPresent()` | PEB `BeingDebugged`/`NtGlobalFlag`; `NtQueryInformationProcess` (`DebugPort`/`DebugObjectHandle`/`DebugFlags`) | hand-declared `extern "kernel32"`; `std.os.windows.peb()`; `windows.ntdll.NtQueryInformationProcess` | ScyllaHide/TitanHide patch the PEB and API results directly; a kernel-mode debugger (WinDbg over KDNET) never touches usermode state |

## Production map — where to go

- **Linux: self-`ptrace` and `/proc/self/status`** — `PTRACE_TRACEME`'s single-tracer
  trick via `std.posix.ptrace`, the `std.Io`-based `TracerPid` poll, why the default
  (no-libc) build path already defeats an `LD_PRELOAD` shim on `ptrace`, and the
  seccomp/`EPERM` ambiguity → `references/linux-ptrace-traceme-and-proc-status.md`
- **macOS: `PT_DENY_ATTACH` and `sysctl` via C interop** — `std.c.PT.DENY_ATTACH`
  (`0x1f`), why `kinfo_proc`/`P_TRACED` (`0x800`) go through `@cImport` instead of a
  hand-rolled struct, and the historical `dlsym` App Store nuance →
  `references/macos-deny-attach-sysctl-cimport.md`
- **Windows: `IsDebuggerPresent`, PEB, `NtQueryInformationProcess`** — the hand-declared
  extern, `std.os.windows.peb()`'s real inline asm, `NtGlobalFlag`'s `0x70` heap-flag
  mask, and each `PROCESS.INFOCLASS` debug class's exact (and one *inverted*) semantics
  → `references/windows-peb-ntglobalflag-ntquery.md`
- **Folding detection into a decryption key** — the `debugSignal`/`foldKey` pattern with
  `std.crypto.hash.Blake3`, a verified `ChaCha20IETF`-keystream demo showing a debugger
  silently corrupt recovered plaintext, and the AEAD-vs-stream-cipher stealth trade-off
  → `references/key-folding-decryption-pattern.md`
- **Gating checks to release builds, and wiring into `build.zig`** — `builtin.mode`
  (std's own precedent in `process.abort()`), a custom `b.option` toggle, and shipping a
  separate support build → `references/release-gating-and-build-integration.md`
- **How each check gets defeated, and the honest limits** — ScyllaHide/TitanHide, Frida,
  kernel-mode/hypervisor debuggers, MITRE/OWASP framing, and what actually pairs well
  (code-signing, Hardened Runtime) → `references/bypass-techniques-and-honest-limits.md`

For binding a license to one machine or validating it offline — natural next layers once
a debugger can't trivially observe the check — see the sibling `hardware-fingerprinting-zig-lang`
and `offline-licensing-zig-lang` skills; that's a different part of the same defense-in-depth
stack and out of scope here.

## Why detect a debugger at all

Framed honestly, this is defensive tradecraft for **your own** shipped binary: a
one-time-purchase license validator only has value if an attacker can't single-step past
the `if (license.valid)` branch, or dump a decrypted asset straight out of memory once
execution reaches it. Zig's own standard library already ships half of this pattern for a
completely legitimate reason — `std.process.abort()` checks
`windows.peb().BeingDebugged.toBool()` and, in Debug mode, triggers a deliberate
`@breakpoint()` so a debugger stops exactly at the abort site instead of the process just
dying. MITRE ATT&CK catalogs the same primitives as **T1622 Debugger Evasion** precisely
because they're dual-use — the code that stops a cracker from attaching `x64dbg` to your
license check is bit-for-bit the same code a RAT uses to notice a malware analyst's
debugger and go quiet. OWASP's MASTG treats "does the app reference *and actually invoke*
debugger-detection APIs at runtime" as a resiliency test for exactly this reason. Use this
as one layer of several — pair it with code-signing/notarization, and treat a purely
client-side check as never the whole story for anything enforced on a fully-hostile,
attacker-controlled machine.

## Production checklist / the mistakes that bite

- **These are speed bumps, not locks.** A patient attacker with ScyllaHide/TitanHide, a
  hardware/hypervisor debugger, or a kernel-mode debugger defeats any single usermode
  check. Layer several structurally different primitives (ptrace *and* `/proc` *and* a
  PEB read) so no single patched byte disables everything at once.
- **Never make detection's only consequence a crash or early `return`.** An abrupt exit
  at a suspicious call site is a giant arrow pointing a reverse engineer at exactly the
  branch to `NOP` out. Fold the result into a decryption key instead (see
  `references/key-folding-decryption-pattern.md`) so bypassing the check silently
  corrupts output rather than announcing where the check lives.
- **Gate checks behind a release-only comptime condition.** `if (builtin.mode != .Debug)`
  — or a dedicated `build.zig` option — so your own `zig build test`/`zig run` dev loop
  doesn't self-destruct. See `references/release-gating-and-build-integration.md`; for the
  optimize-mode mechanics themselves, see the sibling `build-modes-zig-lang` skill.
- **Docker/CI seccomp blocks `ptrace` by default and produces the identical `EPERM` a
  real tracer would.** Don't treat a bare `ptrace()` failure alone as proof of a
  debugger — cross-check `/proc/self/status`'s `TracerPid` too, and grant
  `CAP_SYS_PTRACE` for trusted automated runs of the release binary.
- **`IsDebuggerPresent`/PEB `BeingDebugged` alone stop nobody who's looked this up once.**
  It's the first thing every unpacking tutorial patches. Pair it with `NtGlobalFlag` and
  `NtQueryInformationProcess`, which cost an attacker more effort to find and patch.
- **`ProcessDebugFlags` (`PROCESS.INFOCLASS.DebugFlags`, class `31`/`0x1f`) is
  *inverted* versus the other two NT classes** — `0` means a debugger **is** present,
  nonzero means clean. Getting this backwards silently flips your whole check.
- **macOS `kinfo_proc`'s field layout is not a stable, versioned ABI.** Apple treats the
  `sysctl` process-info structures as effectively private. `PT_DENY_ATTACH` is the
  actually-supported primitive; treat `sysctl`/`P_TRACED` as a secondary, corroborating
  signal you re-validate after OS upgrades.
- **This code resembles malware heuristics.** Self-`ptrace`, PEB-peeking, and
  `NtQueryInformationProcess` probing are exactly what T1622 documents adversaries
  doing — expect occasional false-positive AV/EDR flags on a legitimately signed
  commercial binary, and keep code-signing/notarization current.
- **Don't lock out your own support flow.** Crash reporters and customer-side
  troubleshooting sometimes need a real debugger attached to *your* binary. Ship a
  separately signed support build with checks compiled out rather than forcing a paying
  customer to half-crack their own purchase to get you a stack trace.

## Reference index

| Read this | When |
|---|---|
| `references/linux-ptrace-traceme-and-proc-status.md` | Writing/debugging the Linux self-`ptrace` check, `TracerPid` polling, seccomp/container concerns |
| `references/macos-deny-attach-sysctl-cimport.md` | `PT_DENY_ATTACH`, `sysctl`/`P_TRACED` via `@cImport` on macOS |
| `references/windows-peb-ntglobalflag-ntquery.md` | `IsDebuggerPresent`, PEB fields, `NtQueryInformationProcess` on Windows |
| `references/key-folding-decryption-pattern.md` | Moving past crash-on-detect to a harder-to-patch corruption-based design |
| `references/release-gating-and-build-integration.md` | Wiring checks into `build.zig`, gating by optimize mode, shipping a support build |
| `references/bypass-techniques-and-honest-limits.md` | Setting expectations, MITRE/OWASP framing, what a real attacker does next |
