# License payload design and the offline signer

This reference covers designing the JSON structure that actually gets
signed, the one serialization rule that matters more than any other, and
building the vendor-side CLI that issues license files. All code below was
compiled and executed against `ed25519-dalek` 3.0.0, `serde` 1.0.228,
`serde_json` 1.0.150, and `base64` 0.22.1.

## The payload shape

```rust
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LicensePayload {
    pub license_id: String,       // unique per issuance, for support/audit lookups
    pub customer_id: String,      // your internal customer identifier
    pub product: String,          // which product/SKU this license is for
    pub entitlements: Vec<String>, // feature flags this license unlocks
    pub hardware_id: String,      // see references/hardware-binding-composition.md
    pub issued_at: u64,           // Unix timestamp
    pub expires_at: Option<u64>,  // None = perpetual license
}
```

Design notes, each grounded in something that actually bit someone in
production licensing systems:

- **`entitlements: Vec<String>`, not a bitflag `u32`.** A `u32` needs a
  hand-maintained bit-to-feature mapping that only exists in your source
  code; a `Vec<String>` is self-describing in the license file itself
  (useful when a customer emails you their license and asks "what does this
  unlock?"), and adding a new entitlement never requires reassigning bit
  positions.
- **`license_id`, not just `customer_id`.** You will reissue licenses (see
  the hardware-rehost flow in `references/hardware-binding-composition.md`).
  A unique ID per *issuance* lets your vendor-side database distinguish "the
  license I issued in March" from "the one I reissued in June after a
  hardware swap," even though both belong to the same `customer_id`.
- **`expires_at: Option<u64>`,** not a sentinel like `0` or `u64::MAX`, for
  "never expires." `Option` makes the perpetual case impossible to confuse
  with a parsing bug, and forces every call site that reads this field to
  explicitly handle both cases via `match`/`if let`.
- **Add new fields as `Option<T>` with `#[serde(default)]`** going forward,
  never as a required field. A license issued by an *older* version of your
  signer, or read by an *older* version of the product binary (users don't
  always upgrade immediately), should still parse. Do **not** add
  `#[serde(deny_unknown_fields)]` to this struct — you want an old binary
  encountering a license with fields it doesn't understand yet to ignore
  them gracefully, not to hard-fail.

## The rule that matters most: sign and verify the same literal bytes

This is the one design decision in the whole scheme that's easy to get
subtly wrong. The temptation is to store the payload as a nested JSON object
alongside a signature field:

```json
{ "payload": { "customer_id": "cust_42", "...": "..." }, "signature": "..." }
```

**Don't.** The moment something parses this outer document into a generic
value and re-extracts the inner `payload` object to check it, you're no
longer guaranteed to get back the exact byte sequence that was originally
signed — JSON re-serialization is not guaranteed byte-stable (key order from
a `HashMap`, floating-point formatting, and whitespace can all differ
between "the bytes the signer produced" and "the bytes you get back after
parsing and re-emitting the same logical document"). Signing bytes A and
then verifying against re-derived bytes B, even when A and B represent "the
same" data, is not what Ed25519 verification does — it checks the *literal*
bytes.

The fix used throughout this collection: base64-encode the *exact* signed
byte string into a plain string field. A string field's bytes are
unambiguous the moment you base64-decode it — there's no parse/re-serialize
step in between signing and verifying to accidentally change anything.

```rust
#[derive(Debug, Serialize, Deserialize)]
pub struct LicenseFile {
    /// base64 of the canonical JSON bytes of LicensePayload — this exact
    /// byte string is what got signed and must be re-verified as-is.
    pub payload_b64: String,
    /// base64 of the 64-byte Ed25519 signature over those exact bytes.
    pub signature_b64: String,
}
```

## `base64` 0.22.1: the `Engine` API

Verified current API (the free functions `base64::encode`/`base64::decode`
still compile but are deprecated — don't use them in new code):

```rust
use base64::{engine::general_purpose::STANDARD, Engine as _};

let encoded: String = STANDARD.encode(&some_bytes);
let decoded: Vec<u8> = STANDARD.decode(&encoded)?; // -> Result<_, base64::DecodeError>
```

`Engine as _` brings the trait into scope for `.encode()`/`.decode()`
without naming it directly. Use `general_purpose::STANDARD` (the classic
alphabet, with `=` padding) for license files — you're writing JSON text,
not embedding the value in a URL, so `URL_SAFE`/`NO_PAD` variants buy you
nothing here and just make the file look different from what most examples
online show.

## The signer

```rust
use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{Signature, Signer, SigningKey};

pub fn issue_license(
    signing_key: &SigningKey,
    payload: &LicensePayload,
) -> Result<LicenseFile, LicenseError> {
    let payload_bytes = serde_json::to_vec(payload)?;
    let signature: Signature = signing_key.sign(&payload_bytes);
    Ok(LicenseFile {
        payload_b64: STANDARD.encode(&payload_bytes),
        signature_b64: STANDARD.encode(signature.to_bytes()),
    })
}
```

`serde_json::to_vec` (not `to_string` + `.into_bytes()`) is the natural
choice here since you want bytes to feed straight to `sign()` — no reason to
round-trip through a `String` first. This is deterministic for a given
`LicensePayload` value: `serde`'s derive serializes struct fields in
declaration order (not alphabetical, not hash-order), so the same payload
value always produces the same bytes, which is what makes "sign these bytes,
later verify against these bytes" a coherent story in the first place.

### The error type

```rust
#[derive(Debug, thiserror::Error)]
pub enum LicenseError {
    #[error("license file is not valid base64")]
    Base64(#[from] base64::DecodeError),
    #[error("license payload is not valid JSON")]
    Json(#[from] serde_json::Error),
    #[error("license signature is invalid or the payload was tampered with")]
    Signature(#[from] ed25519_dalek::SignatureError),
    #[error("license expired at {expires_at}, effective time is {now}")]
    Expired { expires_at: u64, now: u64 },
    #[error("license is bound to hardware id `{expected}`, this machine is `{actual}`")]
    HardwareMismatch { expected: String, actual: String },
}
```

This is a `thiserror` library-style error type — a typed, matchable enum
so callers (the product binary) can distinguish "expired" from "tampered"
from "wrong machine" and show the customer something more useful than a
generic failure. See `error-handling-rust-lang` for the full
`thiserror`-vs-`anyhow` treatment and why library code wants the former; the
worked example there uses this exact same collection's dependency versions.
Note `#[from]` on `SignatureError`/`DecodeError`/`serde_json::Error` — this
is what makes `?` inside `issue_license`/`verify_license` work without
manual `.map_err(...)` calls.

## The CLI shell around it (vendor side only)

```rust
// issue-license/src/main.rs — run OFFLINE, never bundled into the product.
use anyhow::Context;
use ed25519_dalek::SigningKey;
use license_core::{issue_license, LicensePayload};

fn main() -> anyhow::Result<()> {
    // In real use: load the SAME signing key every run (secrets manager /
    // offline vault), never regenerate — see
    // references/keypair-generation-and-key-management.md.
    let signing_key: SigningKey = load_signing_key_from_vault()?;

    let payload = LicensePayload {
        license_id: format!("lic_{}", uuid_like_id()),
        customer_id: std::env::args().nth(1).context("usage: issue-license <customer_id>")?,
        product: "acme-editor-pro".into(),
        entitlements: vec!["pro-export".into(), "batch-render".into()],
        hardware_id: std::env::args().nth(2).context("usage: issue-license <customer_id> <hardware_id>")?,
        issued_at: unix_now(),
        expires_at: None, // perpetual, one-time-purchase license
    };

    let license_file = issue_license(&signing_key, &payload)?;
    let json = serde_json::to_string_pretty(&license_file)?;
    std::fs::write(format!("{}.license.json", payload.customer_id), &json)?;
    println!("{json}");
    Ok(())
}
```

(`load_signing_key_from_vault`, `uuid_like_id`, `unix_now` are stand-ins for
your actual secrets-manager integration and ID/clock utilities — the
`anyhow::Result<()>` + `.context(...)` shape is the real, verified pattern:
`anyhow` is the right choice at this outermost CLI layer, in contrast to the
typed `thiserror` enum one layer down in `license-core`. See
`error-handling-rust-lang` for why that split exists.)

A full, actually-compiling version of this three-piece split (`license-core`
lib, `issue-license` signer, and the product's own `demo-app`) is in
`references/end-to-end-workspace-example.md`.

## Gotchas

- **Never verify against a re-serialized copy of the payload.** If your
  verification code ever does `serde_json::from_slice` first and then
  `serde_json::to_vec` again to check the signature, you've reintroduced the
  exact byte-instability problem this design avoids. Verify against the
  literal decoded bytes, *then* parse them — see
  `references/client-verification-and-tamper-resistance.md`.
- **`serde_json::to_string_pretty` is for humans, `to_vec`/`to_string` is
  for signing.** Never sign the pretty-printed form — it's not what you'll
  get back from parsing, and pretty-printing isn't even guaranteed stable
  across `serde_json` versions the way the compact form effectively is.
- **A `HashMap` field anywhere in `LicensePayload` breaks the "deterministic
  bytes" assumption** — `HashMap` iteration order is not deterministic
  across process runs (by design, for DoS resistance). Use `Vec<(K, V)>` or
  a `BTreeMap` if you need a map-shaped field in a struct you're about to
  sign.
- **`base64::DecodeError` and `serde_json::Error` are both `#[from]` targets
  on the SAME error type deliberately** — a malformed license file (wrong
  base64 padding, truncated JSON) should fail cleanly with a specific
  variant, not panic. Don't `.unwrap()` either decode step in code that
  processes a file a customer could have corrupted or hand-edited.
