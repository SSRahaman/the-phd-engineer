# Folding detection into a decryption key

Contents: [Why branching is the wrong shape](#why-branching-is-the-wrong-shape) ·
[A cross-platform taint facade](#a-cross-platform-taint-facade) ·
[The naive version, and why it's diffable](#the-naive-version-and-why-its-diffable) ·
[The hardened version: fold through a KDF](#the-hardened-version-fold-through-a-kdf) ·
[Wiring it to the per-OS checks](#wiring-it-to-the-per-os-checks) ·
[Zeroizing the result](#zeroizing-the-result) · [Pitfalls](#pitfalls)

## Why branching is the wrong shape

Every check in this skill eventually produces a boolean, and the obvious thing to do
with a boolean is `if is_being_debugged() { std::process::exit(1); }`. That's also the
single worst way to use it: a reverse engineer with any of these checks under a
debugger sees execution jump to a suspicious `exit` call right after some ptrace/PEB
noise, sets a breakpoint one instruction earlier, and patches the branch to a `NOP` in
under a minute. You've handed them a map with an arrow on it.

The source research behind this skill describes a stronger pattern used in real
protected binaries: fold the detection result directly into the **mathematical
derivation of a decryption key**, so that when a debugger is present, decryption still
*runs* — no crash, no suspicious branch, nothing to breakpoint — it just silently
produces the wrong plaintext. The attacker sees a program that appears to work and
outputs garbage, and has to work out *why* the output is wrong with no crash site to
anchor the investigation on. This section shows both the pattern as originally
described (a direct XOR fold) and a hardened version worth using instead.

## A cross-platform taint facade

First, aggregate every OS-specific check from the other references into one small
surface, so the rest of your code depends on one function instead of three
`#[cfg]`-gated modules:

```rust
/// Aggregates every independent check that ran on this platform into one
/// taint byte. Each bit corresponds to a structurally different signal, so a
/// single patched check only clears one bit, not the whole value. Zero means
/// "every check that ran found nothing." This function is deliberately safe
/// to call and log/telemeter — the danger is in what you do with its output,
/// not in calling it.
pub fn debug_taint() -> u8 {
    let mut taint: u8 = 0;

    #[cfg(target_os = "linux")]
    {
        if linux_checks::is_actually_debugged() {
            taint |= 0b0000_0001;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if macos_checks::is_traced_via_sysctl() || macos_checks::has_breakpoint_exception_handler()
        {
            taint |= 0b0000_0010;
        }
    }
    #[cfg(target_os = "windows")]
    {
        if windows_checks::peb_being_debugged()
            || windows_checks::peb_nt_global_flag_set()
            || windows_checks::has_debug_port()
        {
            taint |= 0b0000_0100;
        }
    }

    taint
}

/// A plain boolean, for telemetry/logging *only* — never gate a security
/// decision on this directly. See "Why branching is the wrong shape" above.
pub fn is_being_debugged() -> bool {
    debug_taint() != 0
}
```

(`linux_checks`/`macos_checks`/`windows_checks` here are the `#[cfg]`-gated modules
from the other three per-OS references — wire in whichever specific functions you
implemented from each.)

## The naive version, and why it's diffable

The source material describes the pattern as folding a debug flag "directly into the
mathematical generation of the XOR decryption key." Taken completely literally, that
looks like this:

```rust
/// Naive version: matches the pattern as originally described. Shown for
/// clarity — see the hardened version below before actually shipping this.
fn naive_folded_key(base_key: &mut [u8; 32]) {
    let taint = debug_taint();
    for byte in base_key.iter_mut() {
        *byte ^= taint;
    }
}
```

This works, but has a real weakness worth understanding: XOR is linear and
per-byte-independent. An attacker who can force two runs — one with `taint == 0`, one
with a debugger attached (`taint != 0`) — and diff the resulting ciphertext-facing key
material can directly recover which bits the taint affects and how, because every byte
of the key changes by exactly the same, constant offset. That's a much easier reverse
job than it needs to be.

## The hardened version: fold through a KDF

Run the taint through a hash/KDF alongside the base secret instead of XOR-ing it
directly into key bytes. A single differing input bit should change the *entire*
output unpredictably (the avalanche property), so there's no simple per-byte
relationship for an attacker to diff out:

```rust
/// Derives the real decryption key from a base secret and the current debug
/// taint. When taint == 0 (the common, undebugged case) this reproduces the
/// correct key every time. When taint != 0, it derives a different,
/// deterministic-but-wrong key — decryption runs to completion and produces
/// garbage instead of taking an observable branch.
fn derive_decryption_key(base_secret: &[u8; 32]) -> [u8; 32] {
    let taint = debug_taint();

    // Any KDF-suitable hash works here — pin whichever your crypto stack
    // already depends on (blake3, sha2/HKDF, etc.) rather than adding a new
    // one just for this. blake3 shown for brevity.
    let mut hasher = blake3::Hasher::new();
    hasher.update(base_secret);
    hasher.update(&[taint]);
    *hasher.finalize().as_bytes()
}
```

This is the recommended shape: it keeps the "detection corrupts output instead of
crashing" property the source pattern is built around, while removing the direct,
diffable linear relationship the literal XOR version has.

## Wiring it to the per-OS checks

```rust
fn decrypt_licensed_asset(ciphertext: &[u8], base_secret: &[u8; 32]) -> Vec<u8> {
    let key = derive_decryption_key(base_secret);
    // ... AEAD/stream-cipher decrypt using `key`, exactly as if this
    // function had no anti-debug logic in it at all. There is no branch
    // here that says "debugged" — that's the entire point.
    aead_decrypt(ciphertext, &key)
}
# fn aead_decrypt(_c: &[u8], _k: &[u8; 32]) -> Vec<u8> { vec![] }
```

Note what's *not* here: no `if`, no early return, no log line at the point of use. Any
telemetry/logging you want (worth having, for your own visibility into attempted
tampering in the field) belongs off in `debug_taint()`'s call sites elsewhere, not
interleaved with the decrypt path itself.

## Zeroizing the result

`derive_decryption_key`'s output is exactly the kind of short-lived secret the
`secret-zeroization-rust-lang` skill in this same collection exists for: wrap it in
`zeroize::Zeroizing<[u8; 32]>` (or hold it in a `secrecy::SecretBox` if you need the
redacted-`Debug`/no-`Display` guarantees) so it doesn't linger in freed memory for a
debugger session that *did* get past every check above to scrape later. A key an
attacker can dump from memory after the fact makes the whole folding scheme moot —
folding stops a live, attached debugger from getting a *correct* decrypt; it does
nothing about a stale copy of the correct key sitting in an unzeroized buffer.

## Pitfalls

- **Don't log or branch on `debug_taint()` anywhere near the actual decrypt call.**
  The value should feed key derivation and, separately, out-of-band telemetry — never
  an inline conditional in the hot path an attacker is single-stepping through.
- **The naive XOR version is a real, documented pattern** (it's what the source
  material this skill is based on describes), not wrong exactly — but prefer the
  hardened KDF-based fold above for anything you're actually shipping; the extra hash
  call is negligible cost for meaningfully better diffing-resistance.
- **This only protects the derivation.** If `base_secret` itself is compiled in as a
  plaintext string literal, an attacker doesn't need to attach a debugger at all — they
  read it straight out of the binary's `.rodata`. Pair this with the string-obfuscation
  techniques in `binary-hardening-antitamper-rust-lang`.
- **A sufficiently patient attacker still wins eventually.** They can single-step
  *through* a successful decrypt (taint correctly `0`, no detection at all, because
  they defeated every upstream check) and simply dump the plaintext at the point it
  exists in memory, or diff a "known good" decrypted asset against your key-derivation
  logic statically. Folding raises the cost and removes the easy "find the crash,
  patch it" shortcut; it does not make client-side decryption unbreakable. See
  `references/bypass-techniques-and-honest-limits.md`.
