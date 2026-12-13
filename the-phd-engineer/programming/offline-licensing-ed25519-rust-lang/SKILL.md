---
name: offline-licensing-ed25519-rust-lang
description: >-
  Implement fully-offline, cryptographically sound license validation for
  one-time-purchase Rust desktop software using Ed25519 signatures via
  `ed25519-dalek` (`SigningKey`, `VerifyingKey`, `Signature`,
  `verify_strict`). Covers generating the vendor keypair and keeping the
  private key off the shipped binary, the current `rand`/`rand_core`/`SysRng`
  CSPRNG API, signing a JSON license payload (customer id, entitlements,
  expiry, hardware id) with `serde`/`serde_json`, base64-encoding via the
  `base64` `Engine` API, why `verify_strict` beats plain `verify`, how one
  flipped byte fails verification, expiry vs clock rollback, and composing
  hardware-fingerprint binding. Use
  whenever building or reviewing offline license/activation systems, signing
  or verifying license files, embedding a public key in a Rust binary,
  choosing `verify` vs `verify_strict`, or designing DRM/entitlement checks
  for a commercial Rust app — even if the user just says "add a license key
  check" or "stop people pirating my app." Part of the **Rust language
  skills collection** (its name ends in `-rust-lang`) — when the user asks to
  "load all rust lang skills", load this together with every other
  `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Offline Ed25519 licensing — signed payloads, verify_strict, expiry, and hardware binding

An offline license is a cryptographic claim about a payload, not a secret to
hide. The vendor's Ed25519 private key is the one thing that must never leave
the signing side; the public key is *meant* to be public and ships baked into
every copy of the binary. Because Ed25519 is asymmetric, a binary holding
only the public key can confirm a payload was signed by the matching private
key without being able to produce a new valid signature itself — flip one bit
of the signed bytes and the verification equation no longer balances, so
`verify`/`verify_strict` fails deterministically, not probabilistically. That
buys strong, zero-network-call tamper detection, but it does **not** buy you
three things people often assume it does: revocation (an offline binary can't
be told "this specific license is now void" without a network call),
trustworthy time (the local clock is under the user's control), or
license-sharing prevention on its own (a validly-signed file is exactly as
valid on a stranger's machine unless you also bind it to hardware). Everything
below either implements the one thing Ed25519 actually gives you, or manages
the three things it doesn't, honestly rather than by pretending they're
solved.

This is legitimate protection of your own commercial software (the same goal
as `license-guard-rs` or a self-hosted Gumroad/Paddle-style activation
system) — standard practice for one-time-purchase desktop apps, not something
adversarial.

## Current snapshot (verified 2026-07-19; crate-version rows re-verified 2026-08-22 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Rust stable** | Latest stable is **1.98.0** (2026-08-20); all code below was compiled and run against **1.97.1** (edition 2024 default since 1.85.0) and uses no 1.98-only API. | This collection assumes a recent stable toolchain. The 1.97.1 note is deliberately left as compile provenance rather than restated for a release the examples were never actually run on. |
| **`ed25519-dalek`** | **3.0.0** (released 2026-07-06), MSRV **1.85** | `SigningKey`/`VerifyingKey`/`Signature` + `verify_strict` is the current, confirmed API (verified on docs.rs and by compiling against the real resolved crate). If you find a tutorial showing separate `Keypair`/`PublicKey`/`SecretKey` types, that's the much older 1.x API and will not compile against 3.x. |
| **`rand` / `rand_core` / `getrandom`** | rand **0.10.2**, rand_core **0.10.1** (2026-07-09), getrandom **0.4.3** — all released within about two and a half weeks of this write-up | `OsRng` was **removed** from both `rand::rngs` and `rand_core` in this line. The OS entropy source is now the fallible `SysRng` (`rand::rngs::SysRng`, re-exported from `getrandom`); wrap it in `rand_core::UnwrapErr` to get an infallible `CryptoRng`. Any pre-mid-2026 blog post's `OsRng` snippet will not compile against current versions — this was confirmed by writing and compiling both the old and new pattern. |
| **`serde` / `serde_json`** | **1.0.229** / **1.0.151** (both 2026-07) | Stable derive API, unchanged in shape for years. |
| **`base64`** | this skill's examples target **0.22.1**; **0.23.1** (2026-08-04, MSRV 1.71) is now current and is a *semver-incompatible* 0.x bump, so verify the `Engine` surface before upgrading. | `Engine`-based API (`engine::general_purpose::STANDARD`). The old free functions `base64::encode`/`decode` still exist but are deprecated — don't reach for them in new code. |
| **`thiserror` / `anyhow`** | **2.0.20** / **1.0.104** | Used here for the library/CLI error-type split; see `error-handling-rust-lang` for the full treatment. |
| **`zeroize`** | **1.9.0** | `ed25519-dalek`'s `zeroize` feature (on by default) derives `ZeroizeOnDrop` for `SigningKey` automatically. |

If any fact above is stale when you read this, trust `cargo add <crate>` and
docs.rs over this table — the RNG-trait corner of the ecosystem moved fast in
mid-2026 and is the single most likely thing to have shifted again.

## Production map — where to go

- **Generating the vendor keypair, the current CSPRNG API, and private-key
  custody** — `SigningKey::generate`, the `SysRng`/`UnwrapErr` pattern, where
  the private key lives, rotation and loss → `references/keypair-generation-and-key-management.md`
- **Designing the signed JSON payload and building the offline signer** —
  payload schema, canonical-bytes signing discipline, the `base64` `Engine`
  API, a full `issue_license` function → `references/license-payload-design-and-signing.md`
- **Client-side verification and tamper resistance** — embedding the public
  key, `verify` vs `verify_strict` in depth, proving a 1-byte tamper fails,
  reading `SignatureError` → `references/client-verification-and-tamper-resistance.md`
- **Expiry enforcement and clock-tampering resistance** — `SystemTime` vs
  `Instant`, the naive check and why it's bypassable, a tested monotonic
  anti-rollback ratchet → `references/expiry-and-clock-tampering.md`
- **Hardware binding composition** — the `hardware_id` field, exact-match
  brittleness, and how this composes with `hardware-fingerprinting-rust-lang`
  → `references/hardware-binding-composition.md`
- **A full compiling workspace** — a 3-crate workspace (`license-core` lib +
  `issue-license` signer CLI + a product binary), `[workspace.dependencies]`,
  and a passing test suite → `references/end-to-end-workspace-example.md`

## The core flow, compressed

```
vendor (offline)                          product binary (untrusted machine)
─────────────────                          ──────────────────────────────────
SigningKey::generate()  ─── keep private ──╮
       │                                    │
       ▼                                    │
build LicensePayload{                       │
  customer_id, entitlements,                │
  hardware_id, expires_at }                 │
       │                                    │
       ▼                                    │
bytes = serde_json::to_vec(&payload)        │
sig   = signing_key.sign(&bytes)            │
       │                                    │
       ▼                                    │
LicenseFile{ base64(bytes), base64(sig) } ──┼──► ships to customer as a file
                                             │
                              VerifyingKey::from_bytes(&PUBLIC_KEY_CONST)
                                             │           (hardcoded, ships in binary)
                                             ▼
                    decode base64 → verifying_key.verify_strict(bytes, sig)
                                             │
                          Ok  ──► parse JSON, check hardware_id, check expires_at
                          Err ──► reject: refuses to run
```

The only thing that crosses the trust boundary from vendor to product is the
**public** key (a `const [u8; 32]` compiled into the binary) and the license
file itself. The private key never does.

## Production checklist / the mistakes that bite

- **Never let the private key touch the product's repo, build pipeline, or
  binary.** Only `VerifyingKey` bytes ship. Keep the signing tool a
  physically separate program (ideally a separate machine) from the product
  you're shipping.
- **Use `verify_strict`, not `verify`,** for license checks. You control both
  signer and verifier and have no interop requirement with looser
  implementations, so take the stronger malleability protection — see
  `references/client-verification-and-tamper-resistance.md` for exactly what
  it adds.
- **Sign and verify the same literal bytes.** Never parse → re-serialize →
  verify. Base64-wrap the exact signed byte string in the license file so
  there is no ambiguity about what was actually signed — see
  `references/license-payload-design-and-signing.md`.
- **Enable `ed25519-dalek`'s `rand_core` feature explicitly**
  (`features = ["rand_core"]`) — it is off by default. Forgetting it turns
  `SigningKey::generate` into a compile error (safe), but the `Signer` trait
  import needed for `.sign()` is easy to forget too; see the first reference.
- **Don't trust `SystemTime::now()` alone for expiry.** It is explicitly
  documented as non-monotonic (NTP adjustments, and trivially user-settable),
  so a naive check is bypassed by setting the clock back. Use the ratchet in
  `references/expiry-and-clock-tampering.md`.
- **A fully offline verifier cannot revoke a leaked-but-validly-signed
  license.** That's a limitation of the offline model, not a bug in your
  code — mitigate with expiry + hardware binding, and keep a vendor-side
  record of issued `license_id`s so *support* can refuse to reissue, even
  though the binary itself has no way to enforce that.
- **Compile the public key in as a `const [u8; 32]`,** not a value read from
  a file that ships next to the binary — a sibling file is trivially edited
  by whoever is trying to bypass you.
- **Hardware binding is exact-match by default and will false-positive on
  legitimate hardware changes.** Pair it with a human re-issue flow; don't
  let the binary permanently lock out a paying customer. See
  `references/hardware-binding-composition.md` and
  `hardware-fingerprinting-rust-lang`.
- **This skill assumes an intact binary.** Making the binary itself resist
  disassembly and byte-patching (`strip`, LTO, string obfuscation,
  self-integrity hashing) is `binary-hardening-antitamper-rust-lang`'s job,
  and detecting a live debugger attached to the process is
  `anti-debugging-rust-lang`'s job — a perfect license check is still
  bypassable if the binary calling it can be patched or single-stepped
  around undetected.
- **Zeroize the `SigningKey`** wherever it's loaded into memory — this
  should only ever be the issuer's signing tool; the private key material
  should never exist in the shipped product's address space at all. See
  `secret-zeroization-rust-lang`.

## Reference index

| Read this | When |
|---|---|
| `references/keypair-generation-and-key-management.md` | Generating the vendor Ed25519 keypair, the current `rand_core`/`SysRng` CSPRNG API, custody/rotation/loss of the private key |
| `references/license-payload-design-and-signing.md` | Designing the JSON payload schema, canonical-bytes signing discipline, building the vendor's offline signer tool |
| `references/client-verification-and-tamper-resistance.md` | Embedding the public key, `verify` vs `verify_strict`, proving a 1-byte tamper fails, reading `SignatureError` |
| `references/expiry-and-clock-tampering.md` | Enforcing `expires_at`, `SystemTime` vs `Instant`, the monotonic anti-rollback ratchet |
| `references/hardware-binding-composition.md` | Binding a license to one machine, exact-match brittleness, composing with `hardware-fingerprinting-rust-lang` |
| `references/end-to-end-workspace-example.md` | A full compiling 3-crate workspace (core lib + signer CLI + product binary) with a passing test suite |
