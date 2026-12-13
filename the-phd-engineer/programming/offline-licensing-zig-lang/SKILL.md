---
name: offline-licensing-zig-lang
description: >-
  Implement fully-offline, cryptographically sound license validation for
  one-time-purchase Zig desktop software using Ed25519 signatures via Zig's
  own `std.crypto.sign.Ed25519` — no FFI to `ed25519-dalek` or libsodium
  needed. Covers `KeyPair.generate`/`generateDeterministic`/`fromSecretKey`,
  the 0.16.0 `std.Io`-threaded RNG (`generate(io)` replaces the removed
  `std.crypto.random`), signing a JSON payload (customer id, entitlements,
  expiry, hardware id) with `std.json.Stringify`, base64 via
  `std.base64.standard`, client-side `Signature.verify`/`verifyStrict`, why a
  single flipped byte fails verification, and expiry/clock-rollback handling
  via `std.Io.Clock` (replacing the removed `std.time.timestamp`). Use
  whenever building or reviewing offline license/activation systems,
  signing or verifying license files, embedding a public key in a Zig
  binary, choosing `verify` vs `verifyStrict`, parsing untrusted JSON with
  `std.json.parseFromSlice`, or designing DRM/entitlement checks for a
  commercial Zig app — even if the user just says "add a license key check"
  or "stop people pirating my Zig app." Part of the **Zig language skills
  collection** (its name ends in `-zig-lang`) — when the user asks to "load
  all zig lang skills", load this together with every other
  `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Offline Ed25519 licensing in Zig — native std.crypto signing, verify vs verifyStrict, expiry, and clock rollback

An offline license is a cryptographic *claim* about a payload, not a secret to
hide. The vendor's Ed25519 private key is the one thing that must never leave
the signing side; the public key is *meant* to be public and ships baked into
every copy of the binary. Because Ed25519 is asymmetric, a binary holding only
the public key can confirm a payload was signed by the matching private key
without being able to produce a new valid signature itself — flip one bit of
the signed bytes and the verification equation no longer balances, so
`verify`/`verifyStrict` fails deterministically, not probabilistically.
Zig makes this unusually easy compared to most systems languages: Ed25519
lives in `std.crypto.sign.Ed25519`, in the standard library, with zero
third-party dependencies and zero FFI. That buys strong, zero-network-call
tamper detection, but it does **not** buy you three things people often
assume it does: revocation (an offline binary can't be told "this license is
now void" without a network call), trustworthy time (the local clock is under
the user's control), or license-sharing prevention on its own (a validly
signed file is exactly as valid on a stranger's machine unless you also bind
it to hardware — see `hardware-fingerprinting-zig-lang`). Everything below
either implements the one thing Ed25519 actually gives you, or manages the
three things it doesn't, honestly rather than by pretending they're solved.

This is legitimate protection of your own commercial software — the same
goal as a self-hosted Gumroad/Paddle-style activation system or
`offline-licensing-ed25519-rust-lang`'s Rust equivalent — standard practice
for one-time-purchase desktop apps, not something adversarial.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released **2026-04-13**. Confirmed three independent ways: `ziglang.org/download` (release table), `ziglang.org/news/0.16.0-released/`, and the real 0.16.0 `lib/std` source tree (mirrored on Codeberg since GitHub's REST API was serving a stale tag list at research time — the *content* was fetched from the genuine `ziglang/zig` `0.16.0` git tag either way). Master/dev is `0.17.0-dev.1422+e863bf3be` (2026-07-17). | Zig is pre-1.0; treat any snippet — including a pre-2026 blog post or older LLM output — as unverified until checked against this version. Run `zig version` before trusting anything below on your machine. |
| **`std.crypto.sign.Ed25519`** | `KeyPair`, `PublicKey`, `SecretKey`, `Signature`, `Signer`/`Verifier` (streaming), `verifyBatch`, and key-blinding all present and read directly from `lib/std/crypto/25519/ed25519.zig` at the `0.16.0` tag. API shape below is source-verified, not inferred. | This is the whole reason the skill exists: no `ed25519-dalek`-style FFI or vendored C code needed — it's in `std`. |
| **`KeyPair.generate` now takes `io: std.Io`** | **Breaking change from 0.15.x.** In 0.15.1, `pub fn generate() KeyPair` reads randomness from the global `crypto.random.bytes(...)`. In 0.16.0 that signature is `pub fn generate(io: std.Io) KeyPair` and it calls `io.random(&random_seed)` instead — confirmed by diffing the real 0.15.1 and 0.16.0 source. | Any Ed25519 example predating April 2026 that calls `Ed25519.KeyPair.generate()` with no arguments **will not compile** on 0.16.0. |
| **`std.crypto.random` removed** | The global CSPRNG singleton is gone from `lib/std/crypto.zig` in 0.16.0 (grepped the file directly — no `pub const random` left). Randomness now flows through the `std.Io` interface (`io.random(buf)`), part of 0.16's headline "I/O as an Interface" rework. | Get an `Io` from `std.process.Init.io` (the first parameter `zig init` now scaffolds for `main`) or construct one with `std.Io.Threaded`. See `references/keypair-generation-and-key-management.md`. |
| **`std.time.timestamp()` removed** | `lib/std/time.zig` in 0.16.0 contains only unit constants (`ns_per_s`, `epoch`, …) — no `timestamp()`/`milliTimestamp()`/`Instant` (confirmed by reading the file; they existed in 0.15.x). Wall-clock time now comes from `std.Io.Clock.now(.real, io).toSeconds()`. | Every expiry check in this skill uses `std.Io.Clock`, not `std.time`. A pre-0.16 expiry snippet using `std.time.timestamp()` is stale and will not compile. |
| **`std.fs.Dir`/`std.fs.File` moved to `std.Io.Dir`/`std.Io.File`** | `lib/std/fs.zig` in 0.16.0 is a 17-line shim whose every export is commented `Deprecated, use std.Io.Dir....`; `Dir.zig`/`File.zig` now live under `lib/std/Io/`. Confirmed by reading both files. | Reading the license file off disk uses `std.Io.Dir.cwd().readFileAlloc(io, path, gpa, limit)`, not `std.fs.cwd().readFileAlloc(...)`. |
| **`std.json.stringify` (lowercase free function) doesn't exist in 0.16.0** | Serialization is now the `std.json.Stringify` **struct** (`json/Stringify.zig`), with a one-shot `Stringify.value(v, options, writer)` and `Stringify.valueAlloc(gpa, v, options) ![]u8`, both confirmed directly from source. `std.json.parseFromSlice` is unchanged in shape. | A tutorial calling `std.json.stringify(payload, .{}, writer)` predates this rework. Use `std.json.Stringify.valueAlloc` for the one-shot case this skill needs. |
| **`std.base64`** | `standard` / `standard_no_pad` / `url_safe` / `url_safe_no_pad` `Codecs`, each with an `.Encoder`/`.Decoder`; `Error = error{InvalidCharacter, InvalidPadding, NoSpaceLeft}`. Unchanged in shape across 0.15→0.16 — the one module in this skill's scope that Writergate/`std.Io` left alone at the encode/decode level. | Safe to treat as stable; the gotcha here is upstream (getting bytes to encode), not this module itself. |

If any fact above is stale when you read this, trust `zig version` and the
real `lib/std` source for your installed version over this table — Zig's
standard library moved substantially between 0.15.x and 0.16.0, specifically
in the areas this skill depends on (I/O, time, filesystem, JSON).

## The core flow, compressed

```
vendor (offline, own machine)                      product binary (untrusted machine)
──────────────────────────────                      ──────────────────────────────────
Ed25519.KeyPair.generate(io) ─── keep secret_key ───╮   (io only needed for keygen —
       │                                              │    verification is io-free)
       ▼                                              │
build LicensePayload{                                 │
  customer_id, entitlements,                          │
  hardware_id, issued_at, expires_at }                │
       │                                              │
       ▼                                              │
payload_bytes = std.json.Stringify.valueAlloc(...)    │   (canonical bytes — sign
sig           = key_pair.sign(payload_bytes, noise)   │    and verify the SAME bytes,
       │                                              │    never a re-serialization)
       ▼                                              │
LicenseFile{ base64(payload_bytes),                   │
             base64(sig.toBytes()) }  ── as JSON ─────┼──► ships to customer as a file
                                                       │
                                PUBLIC_KEY: [32]u8 = .{ ... }  (const, compiled into binary)
                                                       │
                                     PublicKey.fromBytes(PUBLIC_KEY)
                                                       ▼
                          base64-decode envelope → Signature.fromBytes(sig_bytes)
                                                       ▼
                              sig.verifyStrict(payload_bytes, public_key)
                                          │                    │
                                         Ok                   Err
                                          │                    │
                            parse payload_bytes as       reject: refuse to run
                            JSON, check expires_at
                            (std.Io.Clock), hardware_id
```

The only things that cross the trust boundary from vendor to product are the
**public** key (a `const [32]u8` compiled into the binary) and the license
file itself. The private key never does, and — unlike the vendor's signing
step — none of the client-side verification path touches `std.Io` at all:
`PublicKey.fromBytes`, `Signature.fromBytes`, `.verify`/`.verifyStrict` are
synchronous, allocation-free, and randomness-free by design.

## Production map — where to go

- **Generating the vendor keypair and custody of the private key** —
  `KeyPair.generate(io)` vs `generateDeterministic(seed)` vs `fromSecretKey`,
  getting an `Io` from `std.process.Init` or `std.Io.Threaded`, seed vs full
  secret-key storage, rotation and loss → `references/keypair-generation-and-key-management.md`
- **Designing the signed JSON payload and the offline signer** — the
  `LicensePayload` struct, canonical-bytes signing discipline,
  `std.json.Stringify.valueAlloc`, deterministic vs noised signatures, a full
  `issue-license` CLI → `references/license-payload-design-and-signing.md`
- **Client-side verification and tamper resistance** — embedding the public
  key, `verify` vs `verifyStrict` in depth, proving a 1-byte tamper fails,
  reading every error in the `Signature.VerifyError` set →
  `references/client-verification-and-tamper-resistance.md`
- **Expiry enforcement and clock-tampering resistance** — the
  `std.time.timestamp()` removal, `std.Io.Clock` (`.real` vs `.awake`/`.boot`),
  the naive check and why it's bypassable, a tested monotonic anti-rollback
  ratchet → `references/expiry-and-clock-tampering.md`
- **JSON parsing and base64 encoding in depth** — `std.json.parseFromSlice`/
  `ParseOptions`/`Parsed(T)`, `std.json.Value` for defense-in-depth, the full
  `std.base64` codec surface, error handling for a corrupted license file →
  `references/json-parsing-and-base64-encoding.md`
- **A full compiling project** — `build.zig`/`build.zig.zon`, a
  `license_core` module, an `issue-license` signer executable, a `product`
  verifier executable, and a passing test suite →
  `references/end-to-end-workspace-example.md`

## Production checklist / the mistakes that bite

- **Never let the private key touch the product's repo, build pipeline, or
  binary.** Only the 32-byte `PublicKey` ships, as a `const` array. Keep the
  signing tool a physically separate program — ideally on a separate,
  offline machine — from the product you're shipping.
- **Use `verifyStrict`, not `verify`, for license checks.** You control both
  signer and verifier and have no interop requirement with looser
  implementations, so take the stronger, cofactorless malleability
  protection. See `references/client-verification-and-tamper-resistance.md`
  for exactly what the cofactored/cofactorless distinction means and why it
  matters here.
- **Sign and verify the exact same literal bytes.** Never parse the payload
  into a struct, re-serialize it, and verify the re-serialization — field
  order, whitespace, or float formatting drift would make a validly-issued
  license fail to verify. Base64-wrap the literal signed byte string in the
  license file so there's no ambiguity. See
  `references/license-payload-design-and-signing.md`.
- **`KeyPair.generate` needs an `Io`; verification does not.** Don't drag
  `std.Io.Threaded` setup into your verifier just because the signer needs
  it for keygen — `PublicKey.fromBytes`/`Signature.verify`/`verifyStrict` are
  synchronous and `Io`-free. Keep that asymmetry in your architecture.
- **Don't trust a single wall-clock read for expiry.** `std.Io.Clock.now(.real, io)`
  is explicitly documented as settable and NTP-adjusted — trivially rolled
  back by the user. A naive `expires_at` check with no anti-rollback state is
  bypassed by setting the system clock back. Use the ratchet in
  `references/expiry-and-clock-tampering.md`.
- **A fully offline verifier cannot revoke a leaked-but-validly-signed
  license.** That's a limitation of the offline model, not a bug in your
  code — mitigate with expiry + hardware binding, and keep a vendor-side
  record of issued license IDs so *support* can refuse to reissue, even
  though the shipped binary has no way to enforce that itself.
- **Compile the public key in as a `const [32]u8`,** not a value read from a
  file that ships next to the binary — a sibling file is trivially edited by
  whoever is trying to bypass you.
- **Parse untrusted license bytes in `ReleaseSafe`, not `ReleaseFast`.** The
  license file is attacker-controlled input the moment it's on a customer's
  disk; `std.json.parseFromSlice` and your base64 decode should run with
  safety checks on. See `build-modes-zig-lang` for exactly what that trades
  away and why `ReleaseFast` is the wrong default for parsers.
- **Hardware binding is exact-match by default and will false-positive on
  legitimate hardware changes.** This skill treats `hardware_id` as an opaque
  string field in the payload; deriving and matching it is
  `hardware-fingerprinting-zig-lang`'s job — pair it with a human re-issue
  flow, don't let the binary permanently lock out a paying customer.
- **This skill assumes an intact, unmodified binary.** Making the binary
  itself resist disassembly and byte-patching, and detecting a live debugger
  attached to the verifying process, are separate concerns — a perfect
  license check is still bypassable if the binary calling it can be patched
  or single-stepped around undetected. For detecting a live debugger attached
  to your Zig process, see `anti-debugging-zig-lang`. This collection doesn't
  yet have a Zig-specific binary-hardening/anti-tamper (strip, self-integrity
  hashing, string obfuscation) skill — see the Rust collection's
  `binary-hardening-antitamper-rust-lang` for the same ideas applied to a
  sibling language until one exists.

## Reference index

| Read this | When |
|---|---|
| `references/keypair-generation-and-key-management.md` | Generating the vendor Ed25519 keypair, the 0.16.0 `std.Io` RNG requirement, seed vs secret-key custody, rotation/loss |
| `references/license-payload-design-and-signing.md` | Designing the JSON payload schema, canonical-bytes signing discipline, building the vendor's offline `issue-license` tool |
| `references/client-verification-and-tamper-resistance.md` | Embedding the public key, `verify` vs `verifyStrict`, proving a 1-byte tamper fails, reading `Signature.VerifyError` |
| `references/expiry-and-clock-tampering.md` | Enforcing `expires_at`, `std.Io.Clock` in depth, the monotonic anti-rollback ratchet |
| `references/json-parsing-and-base64-encoding.md` | `std.json.parseFromSlice`/`ParseOptions` in depth, `std.json.Value`, the full `std.base64` codec surface, malformed-file error handling |
| `references/end-to-end-workspace-example.md` | A full compiling project (`build.zig` + signer + verifier + tests) you can copy and adapt |
