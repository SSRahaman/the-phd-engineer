# Setting expectations honestly — MITRE/OWASP framing and what a real attacker does next

## Frame this correctly before you ship it

Every technique in this skill is a value living in your own process's address space, or a
kernel query your own process makes about itself — and an attacker who has already
attached a debugger (the thing you're trying to prevent) can, in principle, read, patch, or
hook every single one of them. **This is detection and friction, not a security
boundary.** If your threat model requires a guarantee rather than a speed bump — protecting
content on a device you don't control, against a well-resourced adversary — client-side
checks alone are not the answer regardless of language; you need server-side validation,
hardware security modules, or accept that fully-offline DRM has an inherent ceiling.

## MITRE ATT&CK T1622 — Debugger Evasion (verified against attack.mitre.org)

Every primitive in this skill — `ptrace` self-tracing, PEB inspection,
`NtQueryInformationProcess` probing — is catalogued by MITRE as **T1622 "Debugger
Evasion,"** under the **Defense Evasion** (TA0005) and **Discovery** (TA0007) tactics,
covering Windows, Linux, and macOS. MITRE's own description is explicit that the same
primitives serve dual purposes: "adversaries may employ various means to detect and avoid
debuggers... if the adversary detects a debugger, they may alter their malware to
disengage from the victim or conceal the core functions of the implant." A **Detection
Strategy, DET0371**, now exists specifically for defenders monitoring for this exact
tradecraft (suspicious `IsDebuggerPresent`/`NtQueryInformationProcess` calls, PEB
`BeingDebugged` probes, unusual `ptrace` self-attach patterns).

Say this plainly to anyone reviewing this code: the code that stops a cracker from
attaching `x64dbg` to your license validator is **bit-for-bit the same code** a RAT uses to
notice a malware analyst's debugger and go quiet. Legitimate here means one thing —
protecting *your own* shipped binary's license or crypto logic on hardware you don't
control — not attaching to or evading detection on someone else's process or system. If
you're building this into a product, expect occasional false-positive AV/EDR flags on a
legitimately signed binary precisely because the static signature looks like T1622; keep
code-signing/notarization current so you have a fast, credible answer when a vendor flags
a release.

## OWASP MASTG — the testing bar, even though it's mobile-focused

OWASP's Mobile Application Security Testing Guide reached **v2.0** (restructured,
released ~2026-06-26 — verified against `mas.owasp.org`, not carried over from an older
citation). Anti-debugging detection now lives under the knowledge page
**`MASTG-KNOW-0085`**, with atomic per-platform tests **`MASTG-TEST-0046`** (Android) and
**`MASTG-TEST-0089`** (iOS). The v2 restructuring split what used to be one linear chapter
into: a **static** test (does the binary reference debugger-detection APIs at all?) and a
**runtime** test (do those APIs actually get *invoked*, with Frida instrumented, and does
the app *react correctly* to a detected debugger?).

MASTG is mobile-scoped, but the two-layer bar generalizes cleanly to desktop Zig binaries:
shipping the `ptrace`/PEB/`NtQueryInformationProcess` calls in your binary is necessary but
not sufficient — verify, as part of your own release process, that `debugSignal()` (or
your equivalent) actually gets *called* on every code path that matters, and that a
positive signal actually changes behavior (via the key-folding pattern, not a
crash-and-log an attacker can grep for).

## What defeats each layer — be specific, not hand-wavy

| Bypass tool/technique | Defeats | How |
|---|---|---|
| **ScyllaHide / TitanHide** (Windows) | `IsDebuggerPresent`, PEB fields, `NtQueryInformationProcess` | Kernel-mode driver that intercepts and rewrites the results of exactly these calls in the target process before your code sees them. Purpose-built for this exact skill's Windows layer. |
| **Frida / dynamic instrumentation** | Any usermode check, any OS | Hooks the function at the ABI boundary (e.g. `Interceptor.replace` on `ptrace`, `IsDebuggerPresent`, or `NtQueryInformationProcess`) and forces a fixed return value, independent of what the real kernel would say. |
| **`lldb`/DTrace with SIP relaxed, or a kernel extension** (macOS) | `PT_DENY_ATTACH`, `sysctl`/`P_TRACED` | Hooks `ptrace` itself before your call ever reaches the real syscall, or operates below the layer where `P_LNOATTACH` has effect. |
| **Root + patched `ptrace_scope`, or a static binary patch** (Linux) | `PTRACE_TRACEME`/`TracerPid` | Either changes kernel policy so `ptrace` restrictions don't apply, or directly patches the compiled call site to a no-op before ever running your binary. |
| **Kernel-mode debugger** (WinDbg over KDNET/serial; a Linux kernel debugger; SIP-disabled macOS with a signed kernel extension) | **Everything in this skill, categorically** | Operates below the usermode process entirely — never calls the usermode APIs, never touches the PEB the way a usermode debugger does, isn't subject to the ptrace single-tracer invariant the same way. No usermode check can see it. |
| **Hardware/hypervisor-level debugging** (Intel PT trace capture, a VM snapshot-and-diff workflow, JTAG on embedded) | **Everything in this skill, categorically** | Observes execution from entirely outside the process/OS's own bookkeeping. This is the ceiling every technique in this skill runs into. |

The honest conclusion: layer several **structurally different** usermode checks (a
`ptrace`-family check *and* a `/proc`-or-PEB-family check *and*, ideally, the key-folding
pattern so there's no single comparison to patch at all) so that no one tool or one patched
byte disables everything simultaneously — while accepting that a sufficiently resourced,
patient attacker with kernel- or hardware-level tooling is out of scope for anything
running in usermode, in any language.

## What actually pairs well with this (complementary, not redundant)

- **Code-signing and notarization** (Apple notarization + Hardened Runtime entitlements;
  Windows Authenticode + SmartScreen reputation) — doesn't stop a debugger, but keeps your
  binary's own reputation clean despite looking superficially like T1622 tradecraft to
  scanners, and macOS's Hardened Runtime `com.apple.security.get-task-allow` entitlement
  (deliberately **omitted** for release builds, present only for local development/Xcode
  debugging) independently restricts `task_for_pid`-based debugging at the OS policy
  layer — a complementary, Apple-blessed mechanism operating above what `PT_DENY_ATTACH`
  does at the syscall layer.
- **Offline license validation** (sibling `offline-licensing-zig-lang` skill,
  `std.crypto.sign.Ed25519`) — cryptographic integrity for the license *payload* itself,
  independent of whether a debugger is currently attached.
- **Hardware fingerprinting** (sibling `hardware-fingerprinting-zig-lang` skill) — binds a
  valid license to one machine, so even a fully-defeated anti-debug layer doesn't turn one
  legitimate purchase into an infinitely-shareable copy.
- **The Rust equivalent** (`anti-debugging-rust-lang` sibling skill) — identical OS
  primitives, useful if you're shipping companion tooling in both languages or comparing
  approaches; the kernel-level mechanisms (ptrace single-tracer invariant, PEB layout,
  `NtQueryInformationProcess` classes) are language-agnostic facts about the OS, only the
  binding surface differs.

None of these make the checks in this skill unconditionally unbreakable — nothing does.
They raise the combined cost of a full bypass past what casual tooling and scripted
cracks provide out of the box, which is the realistic, honest goal.
