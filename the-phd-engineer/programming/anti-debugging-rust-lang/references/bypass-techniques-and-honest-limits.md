# How each check gets defeated, and the honest limits

Contents: [The framing: T1622 and MASTG](#the-framing-t1622-and-mastg) ·
[Per-check bypasses](#per-check-bypasses) · [What actually stops a determined
attacker: nothing, forever](#what-actually-stops-a-determined-attacker-nothing-forever) ·
[Legitimate use vs. malware tradecraft](#legitimate-use-vs-malware-tradecraft) ·
[What to pair this with](#what-to-pair-this-with)

## The framing: T1622 and MASTG

Every technique in this skill is catalogued, by name, as adversary tradecraft:
**MITRE ATT&CK T1622 "Debugger Evasion"**, under the Defense Evasion (TA0005) and
Discovery (TA0007) tactics. Its description covers exactly the primitives this skill
implements — `IsDebuggerPresent()`/`NtQueryInformationProcess()`/PEB `BeingDebugged` on
Windows, `/proc/self/status` `TracerPid` on Linux — and lists real malware families
using each:

| Sample | Platform | Technique |
|---|---|---|
| AsyncRAT | Windows | `CheckRemoteDebuggerPresent` |
| DarkGate | Windows | PEB `BeingDebugged` |
| LockBit 3.0 | Windows | Heap-parameter checks; halts the debugger's event flow |
| Pikabot | Windows | Layered debugger + breakpoint + system-info checks |
| ThiefQuest | macOS | `sysctl`/`P_TRACED` **and** `ptrace(PT_DENY_ATTACH)` together |

MITRE also documents a **Detection Strategy (DET0371)** for defenders to spot this
tradecraft from the outside (unusual `IsDebuggerPresent`/`NtQueryInformationProcess`
call patterns, `OutputDebugStringW` flooding) — worth knowing this exists, since it
means the same anti-debug code that protects your license logic can, in principle,
surface in an EDR product's telemetry as "app doing debugger-evasion-shaped things,"
independent of intent.

On the mobile side, **OWASP MASTG v2.0** (GA 2026-06-30) treats this as a resiliency
control to test for, not exploit: the old Android `MASTG-TEST-0046` split into
`MASTG-TEST-0352` ("does the app reference debugger-detection APIs at all") and
`MASTG-TEST-0353` ("does it actually invoke them at runtime and act on the result").
That two-layer bar — present *and* wired up, not just linked in and unused — is a good
sanity check for a desktop implementation too: an anti-debug check that's compiled in
but never called from a real code path (a common mistake when the check is bolted on
late) provides zero protection while still looking present in a binary audit.

## Per-check bypasses

| Check | Typical bypass |
|---|---|
| Linux `PTRACE_TRACEME` | Binary-patch the call site to a no-op before running; root + a permissive `ptrace_scope`; a kernel module that lies about tracer state |
| Linux `/proc/self/status` `TracerPid` | Patch the read, or run under a mount namespace with a doctored `/proc` |
| macOS `PT_DENY_ATTACH` | `lldb`/DTrace with SIP relaxed; a kernel extension that intercepts `ptrace` before your `main()` runs; the historical `pt_deny_attach`-defeating kernel patches written specifically for this |
| macOS `sysctl`/`P_TRACED` | Same avenues as above — it's reading kernel-reported state, so anything that lies to the kernel or intercepts the read defeats it too |
| Windows `IsDebuggerPresent`/PEB | **ScyllaHide** or **TitanHide** (purpose-built x64dbg/OllyDbg plugins and a kernel driver, respectively, that patch exactly these fields/API results); a one-byte IAT hook |
| Windows `NtQueryInformationProcess` | ScyllaHide/TitanHide again (they specifically cover `ProcessDebugPort`/`ProcessDebugFlags`); **HyperHide**, a newer hypervisor-based approach that intercepts below the OS entirely |
| Any usermode check, any OS | A kernel-mode or hardware/hypervisor debugger (WinDbg over KDNET; a JTAG/hardware debug probe; Intel PT-based tracing) that never executes the usermode code path you instrumented at all |

The pattern across all of them: usermode anti-debug checks are checking usermode state,
and any tool operating at or below the kernel can simply lie about that state before
your process ever reads it. This isn't a gap in these specific implementations — it's
structural to what "check a flag in your own address space" can ever guarantee.

## What actually stops a determined attacker: nothing, forever

Be direct with yourself (and with anyone you're building this for) about what this
buys: **time and effort, not a guarantee.** Every technique here raises the skill
floor and the time cost of a successful crack — a check some tutorials teach patching
in five minutes (`IsDebuggerPresent`) vs. one that requires finding and defeating three
independent, structurally different signals plus reasoning about a KDF-folded key
instead of a boolean branch (see `references/key-folding-decryption-pattern.md`) are
very different amounts of attacker effort. Neither is "unbreakable," and claiming
otherwise to stakeholders sets an expectation this category of technique cannot meet.
This mirrors exactly how MITRE frames T1622: evasion, not prevention.

## Legitimate use vs. malware tradecraft

The dual-use nature here is real, not a legal fig leaf: the code that stops a cracker
from single-stepping through your license validator is, line for line, the same code a
RAT uses to notice a malware analyst's debugger and go quiet. What makes the use in
this skill legitimate is entirely about *what you're protecting and from whom*:

- **Legitimate**: protecting your own shipped commercial binary's license/DRM/crypto
  logic from a live-debugging attack on a machine the *purchaser*, not you, controls —
  the standard threat model for any one-time-purchase desktop software.
- **Not what this skill is for**: attaching to, evading detection by, or otherwise
  operating against a process or system you don't own or don't have authorization to
  test.

If you're building this into software you're distributing, say so plainly in whatever
technical documentation accompanies it (a security researcher or an enterprise
customer's own EDR team debugging *their own* legitimately-purchased deployment should
be able to find out why your binary is behaving this way, and how to get an official
support build if they need one — see the top-level checklist's note on not locking out
your own support flow).

## What to pair this with

None of this should be your only line of defense for anything that actually needs to
be enforced:

- **Binary-level hardening** (symbol stripping, LTO, string obfuscation so the keys
  and endpoints these checks protect aren't sitting in plaintext `.rodata`, self-hash
  integrity checks) — see the sibling `binary-hardening-antitamper-rust-lang` skill.
- **Proper secret hygiene** for whatever key material this protects — see
  `secret-zeroization-rust-lang`.
- **Server-side validation wherever the architecture allows it.** Anything that must
  hold even against a fully-hostile, attacker-controlled machine with unlimited time
  is fundamentally better enforced by a party the attacker doesn't control. Client-side
  anti-debugging is the right tool for raising the cost of casual/opportunistic
  cracking of offline, purely-local software — not a substitute for server-side
  enforcement wherever a network round-trip is architecturally acceptable.
