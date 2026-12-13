# Keypair generation and private-key custody

Everything in this collection's licensing scheme rests on one asymmetry: the
vendor generates a single Ed25519 keypair, keeps the private half forever,
and bakes the public half into every binary it ships. This reference covers
generating that keypair correctly against the *current* (2026-07-19)
`ed25519-dalek`/`rand`/`rand_core` API — which changed underneath everyone in
the last few weeks — and how to actually keep the private key private.

## Why asymmetric, not a shared secret

A tempting shortcut is to compile a single secret string into the binary and
have it check license keys against an HMAC of that secret. Don't — the
secret ships inside every copy of your software, so extracting it (a
`strings` pass, a debugger, or just decompiling `verify()`) hands an attacker
everything needed to forge arbitrary valid licenses forever. Ed25519 solves
this by splitting the secret in two: the binary only ever contains the
**public** key, which is only useful for *checking* signatures, not
*producing* them. An attacker who fully decompiles your binary still cannot
mint a new valid license, because the private key was never there to steal.

## Cargo setup

```toml
[dependencies]
ed25519-dalek = { version = "3", features = ["rand_core", "serde"] }
rand = "0.10"
rand_core = "0.10"
```

`ed25519-dalek` 3.0.0's relevant feature flags (verified via `cargo add` and
by inspecting the resolved dependency tree — not all of these are obvious
from the crate docs):

| Feature | Default | What it does |
|---|---|---|
| `fast` | **on** | Precomputed tables for curve arithmetic — leave it on. |
| `zeroize` | **on** | Derives `Zeroize`/`ZeroizeOnDrop` for `SigningKey` (depends on `zeroize` 1.9.0). See `secret-zeroization-rust-lang` for what that buys you and why naive zeroing doesn't work. |
| `rand_core` | off | **Required for `SigningKey::generate`.** Also transitively pulls in the `signature` crate (3.0.0), which is what makes `ed25519_dalek::Signer`/`Verifier` importable — confirmed empirically: building with only `rand_core` enabled (no separate `signature` feature toggle) is sufficient for `.sign()` to compile once `Signer` is imported. |
| `alloc` | off | PKCS#8 serialization support. Not needed for the scheme in this collection. |
| `serde` | off | `Serialize`/`Deserialize` for `SigningKey`/`VerifyingKey`/`Signature` themselves. You don't strictly need this if you design your own payload struct (see `references/license-payload-design-and-signing.md`), but it's convenient and cheap to enable. |
| `pkcs8`, `pem`, `batch`, `digest`, `hazmat`, `legacy_compatibility` | off | Not used here. `hazmat` and `legacy_compatibility` are explicitly documented as unsafe/weakening — don't enable them for a licensing check. |

## The current CSPRNG story (verified 2026-07-19 — this moved recently)

`SigningKey::generate` has this signature:

```rust
pub fn generate<R: CryptoRng + ?Sized>(csprng: &mut R) -> SigningKey
```

`CryptoRng` comes from `rand_core` 0.10. As of **rand_core 0.10.0**
(2026-07-02) and **getrandom 0.4** (2026-06-17), the ecosystem redesigned its
RNG traits around fallibility: the old infallible `rand_core::OsRng` /
`rand::rngs::OsRng` unit structs are **gone**. The OS entropy source is now
`SysRng` — a `TryRng`-based type that can, in principle, fail (the OS call
itself can error) — re-exported as both `getrandom::SysRng` and
`rand::rngs::SysRng`. `rand_core::CryptoRng` is defined as:

```rust
pub trait CryptoRng: Rng + TryCryptoRng<Error = Infallible> {}
```

— i.e. `CryptoRng` requires an *infallible* `Rng`. To bridge a fallible
`SysRng` into something `SigningKey::generate` accepts, wrap it in
`rand_core::UnwrapErr`, which "implements `Rng` by panicking on potential
errors" (verbatim from the `rand_core` docs). In practice the OS entropy
call essentially never fails on a real desktop machine, so the panic path is
not a practical concern — but it is why the type signature looks different
from anything published before mid-2026.

This exact pattern was compiled and run against the real resolved crate
versions (`ed25519-dalek` 3.0.0, `rand` 0.10.2, `rand_core` 0.10.1) before
being written here:

```rust
use ed25519_dalek::{Signer, Signature, SigningKey, VerifyingKey};
use rand::rngs::SysRng;
use rand_core::UnwrapErr;

fn main() {
    let mut csprng = UnwrapErr(SysRng);
    let signing_key: SigningKey = SigningKey::generate(&mut csprng);
    let verifying_key: VerifyingKey = signing_key.verifying_key();

    // Print once, hardcode verifying_key's bytes into the product binary,
    // then throw this process away. Never regenerate on every run.
    println!("signing_key (KEEP OFFLINE): {:?}", signing_key.to_bytes());
    println!("verifying_key (hardcode this): {:?}", verifying_key.to_bytes());

    let message = b"smoke test";
    let signature: Signature = signing_key.sign(message);
    assert!(verifying_key.verify_strict(message, &signature).is_ok());
}
```

**If this doesn't compile against the versions you resolve:** this is the
single most recently-changed corner of the dependency graph in this whole
skill (weeks old at time of writing). Run `cargo doc --open -p rand_core`
and `cargo doc --open -p ed25519-dalek` and check `SigningKey::generate`'s
actual bound before assuming the snippet above is stale — don't silently
downgrade to an old `rand`/`rand_core` version to make an old tutorial work,
since that reintroduces exactly the trait-version-mismatch pain this
redesign was meant to fix long-term.

### `Signer`/`Verifier` trait imports

`.sign()` is provided by the `signature` crate's `Signer` trait, not an
inherent method — you must import it:

```rust
use ed25519_dalek::Signer; // needed for `.sign()`
```

`verify_strict` and `verify`, by contrast, **are** inherent methods on
`VerifyingKey` (and on `SigningKey`, which can self-verify its own
signatures) — no trait import needed for those. This asymmetry is easy to
forget; the compiler error if you skip the `Signer` import is clear enough
(`no method named sign found ... perhaps you want to import it`), but it's
worth knowing in advance rather than debugging it mid-flow.

## Key material: the types and their byte representations

| Type | Byte length | Conversions |
|---|---|---|
| `SigningKey` | 32 bytes (the seed) | `to_bytes()`/`as_bytes()`/`from_bytes(&SecretKey)` where `SecretKey = [u8; 32]`; `to_keypair_bytes()`/`from_keypair_bytes(&[u8; 64])` for the seed+pubkey pair together |
| `VerifyingKey` | 32 bytes | `to_bytes()`/`as_bytes()` → `[u8; 32]`; `from_bytes(&[u8; 32]) -> Result<VerifyingKey, SignatureError>` (fails if the bytes don't decode to a valid curve point) |
| `Signature` | 64 bytes | `to_bytes() -> [u8; 64]`; `from_bytes(&[u8; 64]) -> Signature`; also `TryFrom<&[u8]>` for slices of unknown length |

These 32/32/64-byte lengths are fixed by the Ed25519 protocol itself (RFC
8032) — they have not changed across any version of `ed25519-dalek` and
won't.

## Where the private key actually lives

The single most important operational rule in this entire skill: **the
signing tool that calls `SigningKey::generate` and `signing_key.sign(...)`
is not part of your product.** It's a separate, small CLI (see
`references/end-to-end-workspace-example.md` for a full one) that you run:

- On a machine that never builds or ships the product binary — ideally an
  air-gapped machine, or at minimum one whose disk isn't part of your CI
  artifact chain.
- With the raw 32-byte seed stored in a secrets manager (1Password, a cloud
  KMS, an encrypted file on offline media) — not in your product's `.env`,
  not in a CI secret scoped to the product's build pipeline, not in the git
  history of the product repo.
- Behind whatever access control your team already uses for "the thing that,
  if leaked, undermines every license you've ever issued."

If you need the signing step to be scriptable/automatable (e.g. a purchase
webhook triggers license issuance), put the signing operation behind a
minimal internal service with its own access control — don't give the
product's build or deploy pipeline read access to the private key just for
convenience.

## Rotation, loss, and compromise — the honest limitations

Offline asymmetric licensing has no revocation channel by design (see the
mental model in `SKILL.md`). That has direct consequences for key
management:

- **If you lose the private key,** every license you've already issued still
  verifies fine (the public key is unaffected) — you simply can't issue new
  ones under that identity. Back it up like you'd back up a root CA key.
- **If the private key leaks,** every license anyone issues with it from
  that point on is exactly as trustworthy as one you issued — there is no
  way to tell them apart, and no way to invalidate the leaked key's past
  signatures without also invalidating your own legitimate ones. The only
  fix is a new keypair plus a new binary release embedding the new public
  key; every binary already in the field keeps trusting the leaked key
  forever, because it has no mechanism to learn otherwise without a network
  call.
- **Plan for rotation in the payload schema from day one.** A common
  pattern: embed a small `key_id` field in the license payload, and compile
  a small table of *currently trusted* public keys into the binary (e.g.
  `const TRUSTED_KEYS: &[(u8, [u8; 32])]`) instead of a single constant.
  Verification picks the `VerifyingKey` matching the payload's `key_id`. This
  costs a few lines of code up front and buys you a graceful path to
  rotating keys across a binary upgrade, instead of a hard cutover that
  breaks every license issued under the old key the moment you ship a
  binary that no longer recognizes it.

## Gotchas

- **Regenerating the keypair "just to test something" is a foot-gun.** Every
  license file previously issued becomes permanently unverifiable the moment
  you swap in a new `VerifyingKey` constant. Generate once, treat the seed
  like a root secret, and only regenerate as a deliberate rotation event.
- **`VerifyingKey::from_bytes` returns `Result`, not the key directly** — a
  corrupted or truncated 32-byte constant fails at this step, not at
  `verify_strict`. Don't `.unwrap()` this blindly if the bytes ever come from
  anything other than a `const` you control (e.g. if you ever load a
  "current key" from a config file for rotation support).
- **`SigningKey`'s `Debug` output includes the raw seed bytes** unless you've
  audited that; don't `{:?}`-log a `SigningKey` anywhere near your issuance
  service's logs. Reach for `secrecy`'s `SecretBox` or just avoid formatting
  it at all outside the one-time keygen step — see `secret-zeroization-rust-lang`.
- **`rand::rngs::ThreadRng` is not what you want here.** It's a fast
  general-purpose generator, not necessarily the one you want backing a
  root key generation event — use `SysRng` (direct OS entropy) for the
  keypair itself, even though `ThreadRng` would be perfectly fine for, say,
  generating a random `license_id` string.
