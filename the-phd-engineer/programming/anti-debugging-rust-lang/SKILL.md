---
name: anti-debugging-rust-lang
description: >-
  Detect and repel a live debugger attached to your own compiled Rust binary, per OS,
  so a cracker can't step through your license or decryption logic. Covers Linux
  `ptrace(PTRACE_TRACEME)` self-trace plus `/proc/self/status` `TracerPid` polling via
  `nix`; macOS `ptrace(PT_DENY_ATTACH)` (request `0x1f`), `sysctl` `KERN_PROC`/`P_TRACED`
  (`0x800`) flag checks, and Mach exception-port inspection via `libc`/`mach2`; Windows
  `IsDebuggerPresent`, the PEB `BeingDebugged`/`NtGlobalFlag` fields, and
  `NtQueryInformationProcess` (`ProcessDebugPort`/`ProcessDebugObjectHandle`) via the
  `windows` crate; the Linux-only `debugoff` crate's randomized ptrace-loop pattern; and
  folding a debug-flag bit into a decryption key so detection corrupts output instead of
  crashing. Use this whenever you write or harden anti-tamper/self-protection logic for
  commercial Rust software — a license validator, DRM check, or "stop gdb/lldb/x64dbg
  from attaching to my release binary" — even when the user just says "stop people
  cracking my app."
  Part of the **Rust language skills collection** (its name ends in
  `-rust-lang`) — when the user asks to "load all rust lang skills", load this together
  with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Anti-debugging in Rust — detecting and repelling live debuggers, per OS

There is no portable "is a debugger attached" API — each OS exposes the fact through
different kernel bookkeeping, so a real implementation is a `#[cfg(target_os = ...)]`
fan-out, not one function. Every primitive below answers the same underlying question —
"does the kernel currently have a foreign tracer/inspector attached to me?" — through
whichever mechanism that OS already uses to support real debugging: Linux and macOS both
build on the BSD-derived `ptrace(2)` single-tracer invariant (only one process may trace
another at a time, so tracing yourself first locks a real debugger out or reveals it),
while Windows exposes the fact directly through fields its own debugger reads (the PEB,
and `NtQueryInformationProcess`). None of this is cryptographically sound: every check
here is a value in your own address space that an attacker with a debugger — the very
thing you're detecting — can read, patch, or hook. That's why production
implementations run several independent, structurally different checks rather than one,
and why the highest-leverage move is to make a *false* "not debugged" result silently
corrupt a decryption key instead of taking a branch an attacker can `NOP` out (see
`references/key-folding-decryption-pattern.md`). Treat everything here as detection and
friction, in the same spirit as MITRE ATT&CK's framing of this exact tradecraft as
**T1622 Debugger Evasion** — not as a guarantee.

## Current snapshot (verified 2026-07-19; crate-version rows re-verified 2026-08-22 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Compiler version** | Latest stable is **1.98.0** (2026-08-20); beta 1.99.0 (due 2026-10-01), nightly 1.100.0. The prior stable **1.97.1** (2026-07-16) was a patch for an LLVM miscompilation. | Verify the exact current patch at [releases.rs](https://releases.rs/) before citing a version. Nothing in this skill needs a 1.98-only feature — the detection code here is stable-channel and edition-2024. |
| **`nix`** | **0.31.3** (2026-05-11). `sys::ptrace` is gated behind the `"ptrace"` Cargo feature. | `traceme()`/`getregs()`/etc. don't exist unless you opt in — a bare `nix = "0.31"` won't compile the examples below. |
| **`libc`** | **0.2.189** (2026-07-21). Exports `PT_DENY_ATTACH` (`31`), `PT_TRACE_ME` (`0`), and `PT_ATTACH` (`10`) directly on Apple targets. Does **not** export `P_TRACED` by name. | You can call `libc::PT_DENY_ATTACH` straight off the crate — no need to hand-roll it (older write-ups predate this and tell you to). `P_TRACED` (`0x800`) still needs a local `const`; see the macOS reference. |
| **`mach2`** | **0.6.0** (2025-11-16). Rust bindings to the user-space Mach API (`task_get_exception_ports`, `mach_task_self`, `exception_mask_t`). | The maintained choice for Mach calls; the older `mach` crate (0.3.x) is effectively frozen. |
| **`debugoff`** | **0.2.2**, last published **2022-12-26** — Linux-only, single maintainer, ~43.5k cumulative downloads. | Nearly 4 years stale as of 2026-07. Still functions (the syscalls it wraps haven't changed), but audit before shipping — see `references/debugoff-crate-and-rolling-your-own.md`. |
| **`windows`** | **0.62.2** (2025-10-06); sibling `windows-sys` is **0.61.2** (same date). `winapi` (**0.3.9**, 2020) is legacy — prefer `windows`/`windows-sys`. | `NtQueryInformationProcess` lives in `windows::Wdk::System::Threading` (feature `Wdk_System_Threading`), **not** `Win32` — it's an internal NTAPI Microsoft ships bindings for but doesn't officially support calling. |
| **MITRE ATT&CK** | **T1622 "Debugger Evasion"** — tactics Defense Evasion (TA0005) + Discovery (TA0007). Real malware citing these exact primitives: ThiefQuest (macOS) uses `sysctl`/`P_TRACED` and `ptrace(PT_DENY_ATTACH)`; DarkGate checks PEB `BeingDebugged`; AsyncRAT uses `CheckRemoteDebuggerPresent`. | Frame this work honestly: the code in this skill is dual-use tradecraft. Legitimate here means protecting *your own* shipped binary's license/crypto logic, not attaching to someone else's process. |
| **OWASP MASTG** | **v2.0** shipped **2026-06-30** — restructured from linear chapters into a test-ID knowledge graph. The old Android "Testing Anti-Debugging Detection" (`MASTG-TEST-0046`) split into `MASTG-TEST-0352` (references to detection APIs) and `MASTG-TEST-0353` (runtime use of them). | Mobile-focused, but the two-layer bar — ship the API calls, then *actually invoke them at runtime and check the result* — is exactly what a real desktop check should clear too. |
| **Docker / CI** | The default seccomp profile blocks the `ptrace` syscall entirely (`EPERM`) unless the container has `CAP_SYS_PTRACE` (`--cap-add=SYS_PTRACE`) or runs with `seccomp=unconfined`. | A Linux self-`ptrace` check can misfire the moment your release binary runs in a stock container — and the seccomp denial and a *real* attached tracer both surface as the identical `EPERM`. See the Linux reference for how to tell them apart. |

If any fact above is stale when you read this, trust crates.io / docs.rs /
attack.mitre.org / mas.owasp.org over this table.

## Production map — where to go

- **Linux: self-`ptrace` and `/proc/self/status`** — `PTRACE_TRACEME`'s single-tracer
  trick, the `EPERM` signal, `TracerPid` polling, why a direct syscall defeats an
  `LD_PRELOAD` shim on `ptrace` → `references/linux-ptrace-traceme-and-proc-status.md`
- **macOS: `PT_DENY_ATTACH`, `sysctl`, Mach exception ports** — the `0x1f` ptrace
  request and its kill-if-already-traced semantics, `KERN_PROC`/`P_TRACED` via
  `sysctl`, `task_get_exception_ports` for `EXC_MASK_BREAKPOINT` →
  `references/macos-deny-attach-sysctl-mach-ports.md`
- **Windows: PEB, `NtGlobalFlag`, `NtQueryInformationProcess`** — `IsDebuggerPresent`,
  reading `BeingDebugged` off the PEB, the `NtGlobalFlag`/heap-flag checks that survive
  a patched `IsDebuggerPresent`, `ProcessDebugPort`/`ProcessDebugObjectHandle`/
  `ProcessDebugFlags` → `references/windows-peb-ntglobalflag-ntquery.md`
- **The `debugoff` crate, and rolling your own** — its full public API, the
  randomized-nested-loop mechanism, the MIT/GPL-3.0 feature split, and a periodic
  from-scratch checker to replace it → `references/debugoff-crate-and-rolling-your-own.md`
- **Folding detection into a decryption key** — the advanced pattern: don't branch on
  "is debugged," corrupt the key → `references/key-folding-decryption-pattern.md`
- **How each check gets defeated, and the honest limits** — ScyllaHide/TitanHide,
  Frida hooking, kernel-mode debuggers, the MITRE/OWASP framing →
  `references/bypass-techniques-and-honest-limits.md`

For binary-level hardening that pairs with this (symbol stripping, LTO, string
obfuscation, self-hash integrity checks, control-flow flattening), see the sibling
`binary-hardening-antitamper-rust-lang` skill — that's a different layer of the same
defense-in-depth stack and out of scope here. For wiping the key material this skill
protects once you're done with it, see `secret-zeroization-rust-lang`.

## The primitives at a glance

| OS | Primary check | Secondary check(s) | Trivially defeated by |
|---|---|---|---|
| Linux | `ptrace(PTRACE_TRACEME)` at startup — `EPERM` means already traced | Poll `/proc/self/status` `TracerPid` on a timer | Root + a patched `ptrace_scope`, or binary-patching the call site to a no-op before running |
| macOS | `ptrace(PT_DENY_ATTACH)` at startup | `sysctl` `KERN_PROC`/`P_TRACED`; Mach `task_get_exception_ports` for `EXC_MASK_BREAKPOINT` | `lldb`/DTrace with SIP relaxed, or hooking `ptrace` before `main` via a kernel extension |
| Windows | `IsDebuggerPresent()` | PEB `BeingDebugged`/`NtGlobalFlag`; `NtQueryInformationProcess` with `ProcessDebugPort`/`ProcessDebugObjectHandle`/`ProcessDebugFlags` | ScyllaHide/TitanHide (patch the PEB and API results directly), or a kernel-mode debugger (WinDbg over KDNET) that never touches usermode state |

## Why detect a debugger at all

Framed honestly, this is defensive tradecraft for **your own** shipped binary: a
one-time-purchase license validator or DRM check only has value if an attacker can't
single-step past the `if license.is_valid()` branch, or dump a decrypted asset straight
out of memory once execution reaches it. MITRE ATT&CK catalogs the exact same
primitives as **T1622 Debugger Evasion** precisely because they're dual-use — the code
that stops a cracker from attaching `x64dbg` to your license check is bit-for-bit the
same code a RAT uses to notice a malware analyst's debugger and go quiet. OWASP's
Mobile Application Security Testing Guide (MASTG v2.0) treats "does the app reference
*and actually invoke* debugger-detection APIs at runtime" as a resiliency test for
exactly this reason — it's an accepted, testable control, not a novelty. Use it as one
layer of several (pair it with code-signing/notarization and the binary-hardening
techniques in the sibling skill); a purely client-side check is never the whole story
for anything that has to be enforced on a fully-hostile, attacker-controlled machine.

## Production checklist / the mistakes that bite

- **These are speed bumps, not locks.** A patient attacker with ScyllaHide/TitanHide, a
  hardware/hypervisor debugger, or a kernel-mode debugger defeats any single usermode
  check. Layer several structurally different primitives (ptrace *and* `/proc` *and* a
  PEB read) so no single patched byte or hooked function disables everything at once.
- **Never make detection's only consequence a crash or `exit()`.** An abrupt exit at a
  suspicious call site is a giant arrow pointing a reverse engineer at exactly the
  branch to `NOP` out. Prefer folding the result into a decryption key (see
  `references/key-folding-decryption-pattern.md`) so bypassing the check silently
  corrupts output instead of announcing where the check lives.
- **Gate every check behind a release-only cfg.** `#[cfg(not(debug_assertions))]` (or a
  dedicated Cargo feature) so your own `cargo run`/`cargo test`/CI doesn't trip it —
  `debugoff`'s own README example does exactly this.
- **Docker/CI seccomp blocks `ptrace` by default, and produces the same `EPERM` a real
  tracer would.** Don't treat a bare `ptrace()` failure as proof of a debugger:
  cross-check `/proc/self/status`'s `TracerPid` too (nonzero confirms a real tracer;
  zero alongside an `EPERM` almost always means seccomp/Yama denied the call, not that
  you're debugged), and grant `CAP_SYS_PTRACE` for trusted automated runs of the release
  binary rather than letting an ordinary `docker run` refuse to start.
- **`debugoff` is Linux-only and hasn't shipped since December 2022.** It still works
  (the syscalls it wraps are stable ABI), but it's a single-maintainer crate you'd be
  trusting with tamper-detection in a commercial binary — read the ~200 lines of source
  before pinning it, and consider vendoring the pattern instead (shown in
  `references/debugoff-crate-and-rolling-your-own.md`).
- **`IsDebuggerPresent`/PEB `BeingDebugged` alone stops nobody who's looked this up
  once.** It's the first thing every unpacking tutorial patches. Treat it as a filter
  for casual inspection, not the check — pair it with `NtGlobalFlag` and
  `NtQueryInformationProcess`, which cost an attacker more effort to find and patch.
- **macOS `kinfo_proc`'s field layout is not a stable, versioned ABI.** Apple treats the
  `sysctl` process-info structures as effectively private and has reshaped them across
  major releases historically. `PT_DENY_ATTACH` is the actually-supported primitive;
  treat `sysctl`/`P_TRACED` as a secondary, corroborating signal you re-validate after
  OS upgrades, not your only macOS check.
- **This code resembles malware heuristics.** Self-`ptrace`, PEB-peeking, and
  `NtQueryInformationProcess` probing are exactly what T1622 documents adversaries
  doing — expect occasional false-positive AV/EDR flags on a legitimately signed
  commercial binary, and keep code-signing/notarization current so you have a fast
  answer when a vendor flags a release.
- **Don't lock out your own support flow.** Crash reporters, minidump tooling, and
  customer-side troubleshooting sometimes need a real debugger attached to *your*
  binary. Ship an official, separately signed "support build" with checks compiled out,
  or an env-gated, logged bypass — don't force a paying customer to half-crack their own
  purchase just to get you a stack trace.

## Reference index

| Read this | When |
|---|---|
| `references/linux-ptrace-traceme-and-proc-status.md` | Writing/debugging the Linux self-`ptrace` check, `TracerPid` polling, LD_PRELOAD concerns |
| `references/macos-deny-attach-sysctl-mach-ports.md` | `PT_DENY_ATTACH`, `sysctl`/`P_TRACED`, Mach exception-port checks on macOS |
| `references/windows-peb-ntglobalflag-ntquery.md` | `IsDebuggerPresent`, PEB fields, `NtQueryInformationProcess` on Windows |
| `references/debugoff-crate-and-rolling-your-own.md` | Deciding whether to depend on `debugoff` vs. vendoring the pattern |
| `references/key-folding-decryption-pattern.md` | Moving past crash-on-detect to a harder-to-patch corruption-based design |
| `references/bypass-techniques-and-honest-limits.md` | Setting expectations, MITRE/OWASP framing, what a real attacker does next |
