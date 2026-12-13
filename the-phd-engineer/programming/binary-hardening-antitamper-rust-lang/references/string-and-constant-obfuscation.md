# String and constant obfuscation: `obfstr` and the ecosystem around it

Contents: [Why plaintext `.rodata` is a liability](#why-plaintext-rodata-is-a-liability) ·
[Adding obfstr](#adding-obfstr) · [The macro surface](#the-macro-surface) ·
[The `OBFSTR_SEED` gotcha](#the-obfstr_seed-gotcha) · [A worked example](#a-worked-example) ·
[How the obfuscation actually works](#how-the-obfuscation-actually-works) ·
[Limits: it's still plaintext in memory](#limits-its-still-plaintext-in-memory-at-runtime) ·
[obfstr vs. cryptify vs. obfuse](#obfstr-vs-cryptify-vs-obfuse)

## Why plaintext `.rodata` is a liability

Every `&str`/`&[u8]` literal in Rust source normally gets placed verbatim into the
binary's `.rodata` section. This is the single fastest reconnaissance step available to
anyone examining your binary, and it requires no disassembler at all:

```bash
strings target/release/mybin | grep -iE 'license|api|key|endpoint|https?://'
```

If your license-validation error message, your license server's URL, or a hardcoded
Ed25519 public key's surrounding constant is visible in that output, an attacker has a
map before they've opened Ghidra. Stripping symbols (see
`references/release-profile-hardening.md`) does nothing for this — string literals aren't
symbols, they're data, and `strip` doesn't touch `.rodata` contents.

## Adding obfstr

```toml
[dependencies]
obfstr = "0.4"
```

`obfstr` (verify current version — **0.4.6** as of 2026-07-17 — on
[docs.rs/obfstr](https://docs.rs/obfstr)) is a `no_std`, zero-runtime-dependency crate
implemented entirely as `macro_rules!` — not a proc-macro, so it adds no `syn`/`quote`
compile-time dependency graph and works in `no_std` targets. Repository:
[github.com/CasualX/obfstr](https://github.com/CasualX/obfstr), MIT licensed.

## The macro surface

| Macro/item | What it does |
|---|---|
| `obfstr!("...")` | Compile-time string constant obfuscation; expands to code that decodes the string into a **temporary** at the point of use — the plaintext exists only for that expression, not as a `'static` value you can hold onto. |
| `obfstring!("...")` | Owned-string variant of the same obfuscation, per the crate's own doc summary — confirm the exact return type (`String` vs. a custom owned buffer) on docs.rs before depending on it. |
| `obfbytes!(b"...")` | Compile-time byte-string obfuscation, for binary blobs (e.g. a small embedded asset or key material) rather than UTF-8 text. |
| `obfcstr!("...")` | Compile-time obfuscation producing a null-terminated C string — useful when the obfuscated value crosses an FFI boundary expecting `*const c_char`. |
| `obfwide!("...")` / `wide!("...")` | UTF-16 "wide string" constants, obfuscated and plain respectively — relevant on Windows where many APIs want UTF-16. |
| `hash!("...")` | Compile-time DJB2-family string hashing — evaluated entirely at compile time, e.g. `obfstr::hash!("Hello World") == 0x6E4A573D`. Useful for comparing against a known value without ever embedding the plaintext at all (compare hashes, not strings). |
| `random!(TYPE)` | Compile-time random value generation for `u8`/`u16`/`u32`/`u64`/`usize`/`i8`/`i16`/`i32`/`i64`/`isize`/`bool`/`f32`/`f64` — see below for where its entropy comes from. |
| `position!(needle, haystack)` | Finds a needle's position in a haystack at compile time — a small helper used internally and occasionally useful for compile-time validation. |
| `obfstmt! { ... }` | **Statement-level control-flow obfuscation** — wraps a sequence of ordinary statements so the compiled shape of that sequence is obscured. This is the crate's answer to control-flow obfuscation, not just strings — see `references/control-flow-obfuscation.md` for a worked example. |
| `xref!(&STATIC)` / `xref_mut!` | Obfuscates a **data cross-reference** — the address of a `'static` item — while preserving its `'static` lifetime, instead of obfuscating the pointed-to bytes. Use this for a constant (like an embedded public key) that legitimately needs a stable address, where you want to hide the *reference*, not just the value. |

`hash()` and `splitmix()` are also exported as plain `const fn`s (the DJB2-style hash
function and a `splitmix64`-style bit-mixer respectively) if you want to build your own
macro on top of the same primitives, and `obfstr::SEED` is the compile-time constant
described next.

## The `OBFSTR_SEED` gotcha

`random!`'s entropy comes from `file!()`/`line!()`/`column!()` at the call site, mixed
with a build-wide seed via `splitmix`. That seed is `obfstr::SEED`, which reads the
`OBFSTR_SEED` environment variable at compile time — **and falls back to the literal
string `"FIXED"` if the variable isn't set.** If you never set `OBFSTR_SEED`, every build
you ever ship — including ones a curious user could reproduce locally from the public
`obfstr` source — uses the same deobfuscation keying. Set it explicitly, per release, in
CI:

```bash
# CI release step — fresh key material every build
export OBFSTR_SEED="$(openssl rand -hex 16)"
cargo build --release
```

This is the single highest-leverage, lowest-effort fix in this entire reference: one
environment variable, set once in your release pipeline.

## A worked example

```rust
// Illustrative — adapt names/values to your actual license-check flow.
use std::time::Duration;

const LICENSE_ENDPOINT_HASH: u32 = obfstr::hash!("https://license.example.com/v1/verify");

#[inline(never)]
fn license_endpoint() -> &'static str {
    // Deobfuscated only for the duration of this call; not retained as 'static data.
    obfstr::obfstr!("https://license.example.com/v1/verify")
}

// A public key that legitimately needs a stable address (e.g. passed to
// ed25519_dalek::VerifyingKey::from_bytes by reference) — obfuscate the
// *cross-reference* rather than copying the bytes around.
static PUBLIC_KEY_BYTES: [u8; 32] = [/* ... real key bytes ... */ 0; 32];

fn public_key_ref() -> &'static [u8; 32] {
    obfstr::xref!(&PUBLIC_KEY_BYTES)
}

fn call_endpoint_with_timeout(timeout: Duration) {
    let url = license_endpoint();
    debug_assert_eq!(obfstr::hash!("https://license.example.com/v1/verify"), LICENSE_ENDPOINT_HASH);
    let _ = (url, timeout); // wire into your actual HTTP client here
}
```

Verify the obfuscation actually changed the emitted code the same way the crate's own
examples do — inspect the generated assembly directly rather than trusting the source:

```bash
cargo rustc --release --example obfuscation -- --emit asm -C "llvm-args=-x86-asm-syntax=intel"
# then read target/release/examples/obfuscation.s
```

## How the obfuscation actually works

Worth understanding precisely rather than assuming "it's XOR" (a common but, per the
crate's own current source, imprecise description that persists in some outdated
write-ups and even a stale comment or two in the crate itself): the encode/decode step in
`obfstr` is implemented as **wrapping (modular) addition/subtraction** keyed by a
per-callsite value derived from `splitmix`-mixed entropy — not a bitwise XOR cipher. The
practical implication is the same either way (the byte sequence sitting in `.rodata`
bears no resemblance to the plaintext, and reconstructing it requires reproducing the
exact compile-time key derivation), but don't describe it as "XOR" in your own docs or
threat model write-ups — check the current `encode!`/`decode!` implementation in
`CasualX/obfstr`'s source if you need the exact current mechanism, since this is
internal, unversioned detail that could change between releases without it being a
breaking change to the public macro API.

## Limits: it's still plaintext in memory at runtime

`obfstr!` decodes into a temporary at the call site — which means for that window, the
real plaintext string exists in process memory like any other value. This defeats
`strings`/static analysis, but does **nothing** against an attacker who attaches a
debugger and simply lets your program deobfuscate the value for them, then reads it out
of a register or the stack. Two follow-ups:

- For anything longer-lived than a single expression (a parsed license struct you hold
  for the process lifetime, say), wrap the decoded value in a type that implements
  `zeroize::Zeroize`/`ZeroizeOnDrop` (crate `zeroize`, v1.9.0 as of 2026-06-12) so it's
  overwritten rather than left in freed memory for a later heap scan to find — for the
  full treatment (why naive zeroing gets deleted by dead-store elimination, `Zeroizing<T>`,
  `secrecy`'s `SecretBox`/`ExposeSecret`, constant-time comparison for the signature check
  itself) see the sibling `secret-zeroization-rust-lang` skill.
- The actual defense against "attacker just runs it under a debugger and watches" is
  **detecting the debugger**, which is out of scope here — see the paired
  `anti-debugging-rust-lang` skill (ptrace self-trace, `/proc/self/status` `TracerPid`,
  `PT_DENY_ATTACH`, PEB `BeingDebugged`, etc.).

## obfstr vs. cryptify vs. obfuse

Three real, currently-published options, verified directly rather than assumed:

| Crate | Version (verified) | Mechanism | Adoption | Notes |
|---|---|---|---|---|
| **obfstr** | 0.4.6 (2026-07-17) | `macro_rules!`, wrapping-arithmetic cipher, per-callsite compile-time keying | ~2.2M+ all-time downloads | Mature, zero deps, `no_std`. The default recommendation for string/constant obfuscation specifically. Also the only one of the three with a dedicated statement-obfuscation macro (`obfstmt!`). |
| **cryptify** | 3.2.1 (2026-01-22) | Proc-macro; string encryption plus "compile-time determined flow obfuscation" (dummy loops, random variables injected into control flow) | ~69k downloads/month | Healthier adoption than `obfuse`; ships a companion `rust-obfuscator` CLI tool. Reasonable second opinion or a source of lighter-weight flow obfuscation on top of `obfstr` for strings. |
| **obfuse** | 1.0.1 (2026-01-17) | Proc-macro; AES-256-GCM/AES-128-GCM/ChaCha20-Poly1305/XOR string encryption, **polymorphic decryption** (unique decryption code per string), genuine control-flow flattening into dispatcher state machines, opaque predicates, fake unreachable blocks, secure volatile wipe on drop | ~26 downloads/month | The most feature-complete on paper — real authenticated encryption and real CFF, matching the source research's language almost exactly. But very young and very low adoption: **audit the source yourself** before shipping it, especially given it touches both crypto primitives and macro-generated unsafe-adjacent code. Low download counts alone aren't disqualifying, but they mean far fewer eyes have exercised this crate in production than `obfstr`. |

A defensible default: `obfstr` for the bulk of string/constant obfuscation (mature,
minimal, zero-dependency), evaluated against `cryptify` if you specifically want
authenticated (AEAD) string encryption rather than a lighter obfuscating cipher, with
`obfuse` reserved for teams that have the bandwidth to audit a young crate and want its
specific CFF/opaque-predicate feature set in one package rather than hand-rolling it (see
`references/control-flow-obfuscation.md` for the hand-rolled alternative). Also worth a
name-check without a specific endorsement — `rustcrypt`, `rust_code_obfuscator`
("Rustfuscator"), and `rust-native-obf` all exist on crates.io with similar aims; evaluate
each on its own merits (maintenance activity, audit-ability, actual crates.io/download
history) before adopting, the same way you would `obfuse`.
