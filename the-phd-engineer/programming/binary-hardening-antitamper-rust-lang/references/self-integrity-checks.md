# Self-integrity checks: hashing `.text`, and the bootstrap problem nobody mentions

Contents: [The goal](#the-goal) · [The bootstrap problem](#the-bootstrap-problem) ·
[Pattern A: signed external manifest](#pattern-a-signed-external-manifest-recommended-default) ·
[Pattern B: post-link byte-patched hash](#pattern-b-post-link-byte-patched-hash-advanced) ·
[Runtime re-hashing code](#runtime-re-hashing-code) · [Platform section names](#platform-section-names) ·
[Redundancy and abort semantics](#redundancy-and-abort-semantics)

## The goal

An attacker who wants to bypass your license check doesn't need to break your
cryptography — they find the `if signature_valid { ... }` branch in the disassembly and
overwrite the conditional jump with an unconditional one (or a `nop`). The cryptography
was never the weak point; the *unprotected machine code implementing the check* was. A
self-integrity check closes part of that gap: hash the compiled code at build time, embed
the expected digest, recompute the digest at runtime, and abort if they differ.

## The bootstrap problem

The source research states this compactly — "the SHA-256 hash of the compiled `.text`
section is calculated and securely embedded into the binary" — but glosses over a real
chicken-and-egg problem worth stating precisely, because it determines your entire
implementation:

**You cannot embed the correct hash of `.text` inside a build step that runs *before*
`.text` exists.** `build.rs` executes as part of compiling your crate — it runs *before*
the final linking step produces the binary you'd want to hash. There is no ordinary
single-pass Cargo build where "compute the hash" and "embed the hash" can both happen
inside the same compilation, because embedding the hash changes what's linked, which
would change the hash, which you already committed to embedding.

The saving grace: the expected-hash **constant** is *data* (it lives in `.rodata`/`.data`
once linked), not *code* (`.text`). So as long as you only hash `.text` — not the whole
binary — changing the embedded constant's value never perturbs the bytes you're hashing
(assuming the constant isn't itself inlined into an instruction immediate somewhere, which
a 32-byte SHA-256 digest stored as a `[u8; 32]` static won't be). That fact is what makes
both patterns below actually work.

## Pattern A: signed external manifest (recommended default)

Don't try to embed the hash inside the same binary at all — ship it alongside, signed
with the same Ed25519 keypair your licensing already uses. This sidesteps in-place binary
patching entirely and reuses infrastructure (a keypair, a verify routine) you likely
already need for offline license validation.

**Build pipeline** (a `cargo xtask` pattern — a plain binary crate in your workspace run
via `cargo run -p xtask --`, not a `build.rs`):

```toml
# Cargo.toml (xtask crate)
[dependencies]
object = "0.39"
sha2 = "0.11"
ed25519-dalek = "2"
```

```rust
// xtask/src/main.rs — run AFTER `cargo build --release`, not as part of it.
use ed25519_dalek::{Signer, SigningKey};
use object::{Object, ObjectSection};
use sha2::{Digest, Sha256};
use std::fs;

fn main() -> anyhow::Result<()> {
    let bin_path = "target/release/mybin";
    let data = fs::read(bin_path)?;
    let file = object::File::parse(&*data)?;

    let text = file
        .sections()
        .find(|s| matches!(s.name(), Ok(".text") | Ok("__text")))
        .expect(".text section not found — check platform section name below");

    let text_bytes = text.data()?; // verify exact ObjectSection accessor on docs.rs for your `object` version
    let digest = Sha256::digest(text_bytes);

    // Reuse your existing offline-licensing signing key (kept server-side only,
    // never shipped) — see the licensing architecture this pairs with.
    let signing_key = SigningKey::from_bytes(&load_release_signing_key()?);
    let signature = signing_key.sign(&digest);

    let manifest = serde_json::json!({
        "binary": bin_path,
        "text_sha256": hex::encode(digest),
        "signature": hex::encode(signature.to_bytes()),
    });
    fs::write("target/release/mybin.integrity.json", manifest.to_string())?;
    Ok(())
}
# fn load_release_signing_key() -> anyhow::Result<[u8; 32]> { unimplemented!() }
```

**At runtime**, the shipped binary re-reads its own `.text`, re-hashes it, and verifies
the manifest's signature with the (obfuscated — see
`references/string-and-constant-obfuscation.md`) public key:

```rust
fn verify_self_integrity() -> bool {
    let exe = std::env::current_exe().expect("can't locate self");
    let data = std::fs::read(&exe).expect("can't read self");
    let file = match object::File::parse(&*data) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let Some(text) = file.sections().find(|s| matches!(s.name(), Ok(".text") | Ok("__text"))) else {
        return false;
    };
    let Ok(text_bytes) = text.data() else { return false };
    let digest = sha2::Sha256::digest(text_bytes);

    let manifest = load_and_parse_manifest(&exe); // read mybin.integrity.json next to `exe`
    verify_ed25519_signature(&digest, &manifest.signature, &PUBLIC_KEY)
}
```

Trade-off: this ships a second file (`mybin.integrity.json`) alongside the binary, which
an attacker could delete or swap — mitigated because a missing/invalid/mismatched
manifest is itself a check-failure condition (fail closed, not open), and because the
manifest is *signed*, not just present — patching the manifest's content without the
private key produces an invalid signature.

## Pattern B: post-link byte-patched hash (advanced)

For teams that don't want a companion file: reserve a fixed, recognizable placeholder in
`.rodata`, build once, then **patch the already-linked binary's bytes on disk** — no
recompilation — to replace the placeholder with the real digest. This is closer to how
commercial post-link protectors (Arxan-style tooling) actually operate.

```rust
// A distinctive 32-byte marker, unlikely to occur elsewhere in .rodata by chance.
#[used]
#[unsafe(no_mangle)]
static EXPECTED_TEXT_HASH: [u8; 32] = [0xEE; 32]; // placeholder pattern
```

Post-link step (xtask, after `cargo build --release`):

1. Parse the linked binary with `object`, locate `.text`, compute `Sha256::digest`.
2. Byte-search the **raw file** for the 32-byte `0xEE`-repeated placeholder pattern.
3. Overwrite those 32 bytes in place with the real digest (a `.rodata`-only patch never
   touches `.text`, so it can't invalidate the very hash it's writing).
4. Re-run the binary in CI as a smoke test — a bad patch (wrong offset, wrong section)
   should fail fast in the pipeline, not in a customer's hands.

This is meaningfully more fragile than Pattern A (byte-pattern collisions, alignment/
padding assumptions, per-platform executable-format quirks) and benefits from living in
its own well-tested `xtask` with unit tests over the patch logic itself, not ad hoc
scripting glued into CI YAML. Prefer Pattern A unless you have a specific reason (no
appetite for a second shipped file, wanting the check to be less obviously "there's a
manifest, go look at that") to take on Pattern B's complexity.

## Runtime re-hashing code

Both patterns share the same "read my own `.text` right now" step. Re-reading the
on-disk file via `std::env::current_exe()` (shown above) is the simpler and more common
choice — it sidesteps ASLR entirely (you're hashing file bytes, not runtime virtual
addresses) and directly answers the actual threat ("did someone overwrite bytes in the
file on disk"). An in-memory variant (hashing the *loaded* pages instead) is possible but
meaningfully more complex — you have to account for position-independent-code relocations
that can legitimately alter a handful of bytes between the on-disk and in-memory copies,
and it doesn't catch a "swap the file, but I'm still running the old in-memory copy"
attack any better than the disk-based check does. Start with the disk-based version;
treat in-memory hashing as a research-grade addition only if your threat model
specifically includes an attacker who can modify a running process's memory without ever
touching the file on disk (at which point you're deep enough into the threat model that
`anti-debugging-rust-lang`'s live-debugger detection matters more than this check does).

## Platform section names

`.text` is not universally spelled `.text` — verify per target before shipping cross-platform:

| Platform / format | Section holding executable code |
|---|---|
| Linux / ELF | `.text` |
| Windows / PE-COFF | `.text` (sometimes `.text$mn` sub-sections under heavy optimization — check what your actual build emits) |
| macOS / Mach-O | Segment `__TEXT`, section `__text` — the `object` crate exposes this as the section name `__text`; match on the segment too if you need to disambiguate from other `__TEXT`-segment sections. |

The `object` crate (v0.39.1 as of 2026-04-21) unifies ELF/Mach-O/PE-COFF/Wasm/XCOFF
behind one `Object`/`ObjectSection` trait pair — `object::File::parse(&[u8])`,
`.sections()`, and `section.name()` are confirmed current API from
[docs.rs/object](https://docs.rs/object). The exact method for pulling a section's raw
bytes (`data()` in the snippets above) is very likely correct but worth a direct check
against your pinned `object` version's `ObjectSection` trait docs before you ship — minor
accessor names have shifted between `object` releases in the past.

## Redundancy and abort semantics

A single check at `main()`'s first line is one conditional jump for an attacker to find
and flip — and once they've found it, your entire integrity system is neutralized in one
patch. Two mitigations, developed further in
`references/control-flow-obfuscation.md`:

- **Scatter multiple, differently-shaped checks** through the codebase — at startup,
  again before unlocking a paid feature, again on a background timer — rather than one
  canonical `verify_self_integrity()` call site everyone can find and grep for.
- **Fold the outcome into data the program needs, not just a boolean branch.** Instead of
  `if !verify_self_integrity() { abort() }`, mix a byte derived from the check into a key
  or offset used later in real, load-bearing computation, so a patched check silently
  produces *wrong output* rather than an obviously-skippable early return.

When a check does fail, prefer `std::process::abort()` over `std::process::exit(code)` or
a `panic!`: `abort()` raises `SIGABRT`/an illegal-instruction trap and does **not** run
`Drop` impls, unwind, or flush buffered output through the normal path — it hands the
attacker a hard crash to investigate rather than a clean, traceable exit with a
possibly-informative message. `std::process::exit()` and an uncaught `panic!` (under
`panic = "unwind"`) both unwind cleanly and can print a message that tells the attacker
exactly which check fired.
