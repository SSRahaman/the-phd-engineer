# Opaque predicates and control-flow flattening

Contents: [Why naive predicates die at `opt-level = 3`](#why-naive-predicates-die-at-opt-level--3) ·
[Hand-rolled predicates that survive](#hand-rolled-predicates-that-survive) ·
[`obfstr::obfstmt!`](#obfstrobfstmt) · [Ecosystem crates: cryptify and obfuse](#ecosystem-crates-cryptify-and-obfuse) ·
[Interleaving integrity checks into data flow](#interleaving-integrity-checks-into-data-flow) ·
[`#[inline(never)]` cuts both ways](#inlinenever-cuts-both-ways) · [Verifying the obfuscation landed](#verifying-the-obfuscation-landed)

## Why naive predicates die at `opt-level = 3`

An **opaque predicate** is a condition that's always true (or always false) at runtime,
but that a static analyzer can't easily prove — the classic hand-written example is
something like `(x * x) % 4 != 2`, which is mathematically always true for any integer
`x` (no perfect square is ≡ 2 mod 4), but isn't obviously always-true just by looking at
the branch. The idea is to plant one of these around a real check, so decompiled output
shows a branch that looks meaningful but isn't — noise for the reverse engineer to wade
through.

The problem: LLVM is a genuinely good optimizing compiler, and at `opt-level = 2`/`3` it
performs exactly the kind of constant-propagation and range analysis that can prove your
"opaque" predicate is actually always true — and once it can prove that, it doesn't
compile a branch at all, it just keeps the taken side. Write a naive opaque predicate in
Rust and release mode may simply delete it, which means it delivers *zero* obfuscation
in the binary you actually ship, only in the source you're reading.

```rust
// BROKEN as an "opaque" predicate: LLVM can (and likely will, at opt-level >= 2)
// prove `(x * x) % 4 != 2` is always true for a compile-time-visible `x`, and
// fold the whole branch away — you get the `real_check()` call with zero noise.
fn broken_example(x: i64) -> bool {
    if (x * x) % 4 != 2 {
        real_check()
    } else {
        unreachable!()
    }
}
# fn real_check() -> bool { true }
```

## Hand-rolled predicates that survive

The fix is `std::hint::black_box` (stable since Rust **1.66.0**), which is std's own,
non-`unsafe`, documented mechanism for telling LLVM "treat this value as opaque — don't
assume anything about where it came from, and don't assume anything about what happens to
it." It's designed for benchmarking (stopping the optimizer from proving a benchmarked
computation is unused and deleting it), but the exact same property — defeating
constant-propagation across a boundary — is what an opaque predicate needs:

```rust
use std::hint::black_box;

fn survives_optimization(x: i64) -> bool {
    // black_box hides the origin of `x` from the optimizer's constant-propagation,
    // so it can no longer prove the predicate below is trivially always-true —
    // even though, mathematically, it still always is.
    let x = black_box(x);
    if (x * x) % 4 != 2 {
        real_check()
    } else {
        // A plausible-looking dead branch that never actually executes — make it
        // do something that looks load-bearing rather than an obvious unreachable!().
        decoy_path()
    }
}
# fn real_check() -> bool { true }
# fn decoy_path() -> bool { false }
```

An even stronger predicate ties the "always true" fact to something only *you* know at
build time rather than to a textbook number-theory identity an attacker recognizes on
sight (recognizable opaque predicates from the obfuscation literature are themselves
fingerprintable) — for example, folding in a compile-time `obfstr::hash!(...)` constant or
a value derived from your self-integrity check (see
`references/self-integrity-checks.md`) so the predicate's "always true" property is
specific to your binary, not a copy-pasted textbook trick.

## `obfstr::obfstmt!`

`obfstr` (see `references/string-and-constant-obfuscation.md`) isn't only for strings —
its `obfstmt!` macro obfuscates a **sequence of statements**, confirmed directly from the
crate's own example suite:

```rust
// Real macro, adapted from CasualX/obfstr's own example structure — original
// values here, not copied verbatim.
fn obfuscated_transform() -> i32 {
    let mut i = 0;
    obfstr::obfstmt! {
        i = 7;
        i *= 13;
        i -= 4;
        i += 19;
        i *= 6;
    }
    i
}
```

This doesn't flatten control flow into a dispatcher/state-machine the way a true CFF pass
does — it obscures the *shape* of a straight-line statement sequence, which is a lighter
but genuinely free (already-in-your-dependency-tree) win once you're pulling in `obfstr`
for strings anyway. Verify what it emits the same way the crate's own examples do:

```bash
cargo rustc --release --example obfuscation -- --emit asm -C "llvm-args=-x86-asm-syntax=intel"
```

## Ecosystem crates: cryptify and obfuse

For actual dispatcher-style control-flow flattening (converting a function's control flow
into a `loop { match state { ... } }` state machine, the classic academic CFF
transformation), two real, currently-published crates implement it — evaluate both before
adopting, and see `references/string-and-constant-obfuscation.md` for their version/
adoption numbers:

- **`cryptify`** (3.2.1) — lighter touch: injects "dummy loops and random variables" into
  control flow alongside its string-encryption feature. Proc-macro based, healthier
  download numbers (~69k/month) than `obfuse`.
- **`obfuse`** (1.0.1) — the more literal match for "control-flow flattening and opaque
  predicates" as a named feature: converts logic into dispatcher state machines, inserts
  opaque predicates and fake unreachable blocks, and randomizes state transitions on top
  of AEAD string encryption. Very low current adoption (~26 downloads/month as of
  2026) — audit the source before trusting it in a shipped product, particularly because
  it also implements cryptographic primitives (AES-GCM/ChaCha20-Poly1305) and a young,
  low-scrutiny crate implementing crypto is its own supply-chain risk independent of
  whether the obfuscation itself works.

Both are legitimate ecosystem entries for this specific technique — there is no single
dominant, battle-tested "the" CFF crate for Rust the way `obfstr` is for string
obfuscation, so treat this as a build-vs-buy decision: hand-rolling a handful of
`black_box`-gated dispatcher states around your specific license/integrity checks (below)
is more auditable and arguably more effective *because* it's bespoke — generic CFF
transformations applied uniformly are themselves a recognizable pattern to an attacker
who's seen the same crate used elsewhere.

## Interleaving integrity checks into data flow

The source research's sharpest idea, worth implementing precisely: don't let a failed
check be a branch at all. Fold its result into a value the *rest of the program*
genuinely needs, so patching the check doesn't disarm anything — it just corrupts output
silently, which is a far more expensive failure mode for an attacker to diagnose than a
skipped `abort()`.

```rust
/// Instead of:
///   if !verify_self_integrity() { std::process::abort(); }
///   let key = derive_decrypt_key(&license);
///
/// ...fold the integrity check's result into the key derivation itself, so a
/// patched/neutered check doesn't skip anything visible — it just derives the
/// WRONG key, and every downstream decrypt silently produces garbage.
fn derive_decrypt_key(license: &[u8], text_hash_ok: bool) -> [u8; 32] {
    let mut key = blake3_like_kdf(license); // stand in for your real KDF
    if !text_hash_ok {
        // Don't branch around the crypto — corrupt an input to it. There is no
        // single instruction here that "is" the check; it's baked into the data.
        key[0] ^= 0x5A;
        key[17] ^= 0xA3;
    }
    key
}
# fn blake3_like_kdf(license: &[u8]) -> [u8; 32] { let _ = license; [0u8; 32] }
```

An attacker who finds and `nop`s a `call verify_self_integrity` / `test eax, eax; jz` pair
elsewhere in the binary has, in the naive version, fully disabled the protection. In the
interleaved version, there's no single instruction whose removal restores correct
behavior — the check's outcome is diffused into ordinary arithmetic that looks exactly
like key derivation, because it *is* key derivation. This is strictly more work to design
and test than a boolean gate, and it should be reserved for the handful of checks that
actually matter (the integrity check, the license signature check) rather than applied
everywhere — over-applying it makes your own code hard to maintain for the same reason
it's hard for an attacker to patch.

## `#[inline(never)]` cuts both ways

`#[inline(never)]` keeps a function as a separately callable, separately named (pre-strip)
unit — useful while developing/inspecting your own obfuscation (the `obfstr` examples use
it specifically so you can find the generated code in `--emit asm` output), but in a
shipped, stripped binary it also means that function remains a **distinct call target**
in the call graph, which is exactly the kind of structure decompilers use to segment
logic into named units. For code you actually want blended into its caller in the final
binary, let LLVM inline it normally (the default, at `opt-level >= 2`) rather than forcing
it apart — reserve `#[inline(never)]` for development/debugging builds of your own
hardening code, not the shipped release artifact. See
`references/llvm-optimization-and-decompilation.md` for why inlining is one of the
biggest free wins release mode already gives you.

## Verifying the obfuscation landed

Don't trust that a macro "did something" — check the generated code, the same workflow
the `obfstr` crate itself documents and ships examples for:

```bash
cargo rustc --release --example your_example -- --emit asm -C "llvm-args=-x86-asm-syntax=intel"
# then diff target/release/examples/your_example.s against a build with the
# obfuscation macro temporarily removed, to confirm it actually changed the emitted code
```

If the diff shows no meaningful change, either the macro was optimized away (missing
`black_box`, or the value was provably constant to LLVM after inlining) or it never ran
on the code path you think it did — both are worth catching in CI before you ship,
not after a customer's crack shows up on a forum.
