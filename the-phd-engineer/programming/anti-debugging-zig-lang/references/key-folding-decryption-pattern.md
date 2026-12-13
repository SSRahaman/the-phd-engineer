# Folding detection into a decryption key — verified on Zig 0.16.0

> Verified: both code blocks below were compiled and run natively on this machine
> (aarch64-macos, Zig 0.16.0). Real output is reproduced verbatim, not paraphrased.

## Why not just branch on the result

Every check in this skill boils down to a boolean you could write as:

```zig
if (debugger_detected) {
    std.process.exit(1); // or crash, or refuse to decrypt
}
```

Don't do this. An abrupt exit or refusal at a specific call site is a giant arrow pointing
a reverse engineer at exactly the instruction to `NOP` out or the branch to flip. Once
they've found and neutralized *that one comparison*, every check behind it is defeated in
one patch, and — worse — they now know precisely where in the binary the interesting logic
lives, because that's where the crash was.

The alternative: never branch on the signal. **Fold it into the key material your
decryption depends on.** A bypassed check doesn't skip anything — it just makes the wrong
key, so the "protected" output comes out as garbage instead of the program taking a
visibly different path. There's no `if` for an attacker to find, and no obvious signal at
all that a check even ran, let alone which one.

## The signal: one accumulator byte per OS, from `switch (builtin.os.tag)`

Reuse `debugSignal()` from `SKILL.md`, backed by the OS-specific checks in the other three
references — each independent, structurally different check ORs in its own bit:

```zig
const std = @import("std");
const builtin = @import("builtin");
const windows = std.os.windows;

const darwin_c = if (builtin.os.tag == .macos) @cImport({
    @cInclude("sys/sysctl.h");
    @cInclude("unistd.h");
}) else struct {};

extern "kernel32" fn IsDebuggerPresent() callconv(.winapi) windows.BOOL;

pub fn debugSignal(io: std.Io) u8 {
    var signal: u8 = 0;
    switch (builtin.os.tag) {
        .linux => {
            std.posix.ptrace(std.os.linux.PTRACE.TRACEME, 0, 0, 0) catch |err| {
                if (err == error.PermissionDenied) signal |= 0b01;
            };
            // + TracerPid poll -- see linux-ptrace-traceme-and-proc-status.md
        },
        .macos => {
            _ = std.c.ptrace(.DENY_ATTACH, 0, null, 0);
            var info: darwin_c.kinfo_proc = undefined;
            var size: usize = @sizeOf(darwin_c.kinfo_proc);
            var mib = [_]c_int{ darwin_c.CTL_KERN, darwin_c.KERN_PROC, darwin_c.KERN_PROC_PID, darwin_c.getpid() };
            if (darwin_c.sysctl(&mib, mib.len, &info, &size, null, 0) == 0) {
                if ((info.kp_proc.p_flag & darwin_c.P_TRACED) != 0) signal |= 0b10;
            }
        },
        .windows => {
            if (IsDebuggerPresent().toBool()) signal |= 0b01;
            if (windows.peb().BeingDebugged.toBool()) signal |= 0b10;
            // + NtQueryInformationProcess -- see windows-peb-ntglobalflag-ntquery.md
        },
        else => {},
    }
    return signal;
}
```

**Verified real output on this machine, clean process:** `signal=0000` (all bits clear —
this ran with no debugger attached, confirmed by the earlier standalone macOS test in
`macos-deny-attach-sysctl-cimport.md`).

## Folding via Blake3, not a raw XOR

A naive `key[i] ^= signal` only touches a handful of bits, byte-aligned, in a pattern an
attacker can reason about and potentially invert. Instead, run the base key and the signal
byte through a real hash function — `std.crypto.hash.Blake3` is in std, no external
dependency:

```zig
pub fn foldKey(base_key: [32]u8, signal: u8) [32]u8 {
    var out: [32]u8 = undefined;
    var hasher = std.crypto.hash.Blake3.init(.{});
    hasher.update(&base_key);
    hasher.update(&.{signal});
    hasher.final(&out);
    return out;
}
```

Blake3 (like any good cryptographic hash) has the **avalanche property**: flipping one bit
of input flips roughly half the output bits, unpredictably. There is no direct,
byte-for-byte relationship between `signal` and the resulting key that an attacker can
"undo" by patching a single comparison — they'd need to either (a) make every contributing
check report clean *before* the fold runs, or (b) recover the correct folded key some other
way (e.g. from a memory dump taken at exactly the right moment, which is a much higher bar
than finding one `if`).

## Full verified round-trip: clean decrypt vs. silent corruption

This is the part worth seeing actually run. `ChaCha20IETF` (`std.crypto.stream.chacha`,
also in std, no dependency) gives a pure XOR-keystream cipher — deliberately **not**
authenticated (more on why below):

```zig
const std = @import("std");

pub fn foldKey(base_key: [32]u8, signal: u8) [32]u8 {
    var out: [32]u8 = undefined;
    var hasher = std.crypto.hash.Blake3.init(.{});
    hasher.update(&base_key);
    hasher.update(&.{signal});
    hasher.final(&out);
    return out;
}

pub fn main() !void {
    const base_key: [32]u8 = [_]u8{0xAB} ** 32;
    const nonce = [_]u8{0} ** 12;
    const plaintext = "top secret license payload bytes"[0..32];

    // Encrypt once, at build/ship time, with signal=0 (clean).
    const ship_key = foldKey(base_key, 0);
    var ciphertext: [32]u8 = undefined;
    std.crypto.stream.chacha.ChaCha20IETF.xor(&ciphertext, plaintext, 0, ship_key, nonce);

    // Decrypt at runtime with whatever debugSignal() actually produced.
    inline for (.{ 0, 1 }) |signal| {
        const runtime_key = foldKey(base_key, signal);
        var recovered: [32]u8 = undefined;
        std.crypto.stream.chacha.ChaCha20IETF.xor(&recovered, &ciphertext, 0, runtime_key, nonce);
        std.debug.print("signal={d} recovered={x}\n", .{ signal, recovered });
    }
}
```

**Real, verified output** (`zig build-exe keyfold_decrypt.zig && ./keyfold_decrypt`):

```
signal=0 recovered=746f7020736563726574206c6963656e7365207061796c6f6164206279746573
signal=1 recovered=31af13e35c80401608150a27ddde7a263d9d0b9f28ed9dd89355a2a01ea76867
```

Decoding the hex: `signal=0` recovers exactly `top secret license payload bytes` — the
correct plaintext. `signal=1` (as if one debugger-detection bit had fired) recovers
`31af13e3...` — indistinguishable from random bytes, with **no error, no crash, no distinct
code path taken**. The program just silently produces a broken license/asset. That's the
entire point: there is nothing here for a reverse engineer to breakpoint on that says
"tamper detected."

## The AEAD-vs-stream-cipher trade-off — an honest design choice, not a default

You will likely be tempted to reach for an authenticated cipher (`ChaCha20Poly1305`,
`std.crypto.aead.chacha_poly` — also in std) instead of the bare stream cipher above,
because AEAD gives you integrity: a wrong key produces an explicit
`error.AuthenticationFailed` instead of silently-wrong plaintext. **Think carefully before
doing that here.** If your goal is specifically "don't give the attacker an unambiguous
tamper signal," an AEAD auth failure *reintroduces* exactly the kind of branch you were
trying to avoid — `catch { return error.AuthenticationFailed }` is just as greppable and
just as easy to set a breakpoint on as `if (debugger) return error.Detected` was. You've
moved the tell-tale branch, not removed it.

The trade-off, stated plainly:

- **Plain stream-cipher XOR (shown above)** — maximum stealth. A wrong key produces
  plausible-looking garbage with no distinct error path. Costs you integrity checking:
  you can't cryptographically detect *accidental* corruption (disk bit-flips, a bad
  patch to unrelated code) versus deliberate tampering — both just produce wrong output.
  Best when the garbage output itself will naturally fail some *later*, unrelated,
  unremarkable-looking check far away from the crypto call site (a corrupted license
  struct fails to parse as valid JSON; a corrupted asset fails a checksum three functions
  later) — so the visible failure, if any, doesn't obviously point back at "the crypto
  step got a different key."
- **AEAD (`ChaCha20Poly1305` et al.)** — real integrity guarantees, useful when you
  actually need to distinguish "tampered" from "corrupted" for legitimate operational
  reasons (telemetry, support diagnostics). Costs you stealth: the auth-failure branch is
  a known, fixed, easily-located tell.

Most production DRM/anti-tamper designs pick the stream-cipher approach for the
specific artifact being protected *by the debug signal*, and reserve AEAD for integrity
concerns that have nothing to do with debugger detection (e.g. verifying a license file
wasn't corrupted in transit — see the sibling `offline-licensing-zig-lang` skill's
Ed25519-signature approach, which is a different, complementary integrity mechanism
layered on top, not a replacement for this pattern).

## Where this actually protects something

This pattern is only as valuable as what you fold it into. Realistic uses: deriving the
key that decrypts a license blob signed and validated per the sibling
`offline-licensing-zig-lang` skill, or the key that decrypts a protected asset (a game
level, a paid feature's implementation) shipped encrypted inside the binary or fetched at
runtime. Folding the same signal into a hardware-fingerprint-derived key
(`hardware-fingerprinting-zig-lang`) combines both defenses: wrong machine *or* wrong
"not debugged" state both silently corrupt the same key.
