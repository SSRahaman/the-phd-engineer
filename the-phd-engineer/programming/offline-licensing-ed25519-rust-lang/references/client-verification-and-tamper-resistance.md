# Client-side verification: verify vs verify_strict, and why one flipped byte fails

This is the reference for what actually runs inside the shipped product
binary: embedding the public key, choosing `verify_strict` over `verify`,
and understanding — not just trusting — why tampering with a signed license
is detected. Every snippet here was compiled and executed against
`ed25519-dalek` 3.0.0.

## Embedding the public key

```rust
use ed25519_dalek::VerifyingKey;

// Generated once by references/keypair-generation-and-key-management.md's
// keygen step. Regenerate this constant only when deliberately rotating keys.
const VERIFYING_KEY_BYTES: [u8; 32] = [
    153, 97, 103, 221, 17, 254, 107, 89, 132, 225, 172, 187, 36, 249, 224, 247,
    7, 42, 247, 63, 159, 103, 48, 51, 174, 99, 68, 24, 77, 72, 92, 138,
];

fn load_verifying_key() -> VerifyingKey {
    VerifyingKey::from_bytes(&VERIFYING_KEY_BYTES)
        .expect("VERIFYING_KEY_BYTES is a hardcoded constant — this can only fail if it was hand-edited incorrectly")
}
```

Compile the key in as a `const [u8; 32]`, not a string in a config file or
resource shipped alongside the binary. A sibling file is exactly as easy for
an attacker to overwrite as the license file itself — the whole point of
"hardcoded into the compiled binary" is that swapping it requires patching
the binary's `.rodata`, which is a meaningfully higher bar (and squarely
`binary-hardening-antitamper-rust-lang`'s territory once you're defending
against that).

`VerifyingKey::from_bytes` returns `Result<VerifyingKey, SignatureError>` —
it validates that the 32 bytes actually decode to a point on the curve. For
a `const` you control, `.expect(...)` with a clear message is fine; if this
value is ever *not* a compile-time constant (e.g. loaded during a key
rotation flow), handle the `Err` properly instead.

## `verify` vs `verify_strict`

Both are inherent methods on `VerifyingKey` (no trait import needed):

```rust
pub fn verify(&self, message: &[u8], signature: &Signature) -> Result<(), SignatureError>
pub fn verify_strict(&self, message: &[u8], signature: &Signature) -> Result<(), SignatureError>
```

The distinction, straight from `ed25519-dalek`'s own docs (paraphrased —
the source discusses this at length under "the (multiple) sources of
malleability in Ed25519 signatures"): Ed25519 signature verification has two
independent malleability checks a verifier can apply.

1. **Scalar reduction.** The signature's `s` component must be a properly
   reduced scalar mod the group order ℓ. Every `verify_*` function in
   `ed25519-dalek`, strict or not, performs this check.
2. **Point/cofactor malleability.** The signature's `R` component can, for
   some signatures, be modified by adding a small-order ("torsion")
   component without changing whether the signature verifies under the
   *non-strict* equation — meaning more than one byte-distinct signature can
   be valid for the same message and key. RFC 8032 itself calls this check
   optional; most implementations (and `verify()` here) skip it for
   interoperability with the wider ecosystem.

`verify_strict` performs **both** checks. The crate's own docs are explicit
that this makes it technically non-literal to RFC 8032 (which only mandates
check 1) — not because it's weaker, but because it's *stricter* than the
spec requires, rejecting some signatures other implementations would accept.
That's exactly the property you want for licensing:

| | `verify` | `verify_strict` |
|---|---|---|
| Rejects bad scalar `s` | yes | yes |
| Rejects small-order components in `R` | no | yes |
| Multiple distinct valid signatures possible for the same (key, message) | possible | no — signatures are unique |
| Matches "the majority of other Ed25519 implementations" for interop | yes | no (superset of checks) |
| Right choice when you control both signer and verifier | unnecessary caution | **use this** |

Use `verify_strict` here specifically because you are simultaneously the
only signer and the only verifier that matters — there's no interop
requirement pulling you toward the looser check, and the malleability
property (a single message/key pair having more than one valid-looking
signature encoding) is a real hardening property with no downside for this
use case. There's no scenario in offline licensing where you *want* to
accept a signature `verify()` would allow but `verify_strict()` wouldn't.

## Why one flipped byte fails — not by policy, by math

Ed25519 signing works by hashing the message (internally, with SHA-512) and
combining that hash with the private key to produce two values, `R` and
`S`, that together satisfy a specific elliptic-curve equation tying the
message hash, the public key, and the signature together. Verification
recomputes the same hash from the message it was given and checks that
equation holds.

Flip a single bit anywhere in the signed bytes — one character in a
`customer_id`, one digit of `expires_at` — and the SHA-512 hash of the
message changes completely (this is the avalanche property of a
cryptographic hash: a 1-bit input change flips roughly half the output bits,
unpredictably). The verification equation was only ever going to balance for
the *original* hash; recomputed against a completely different hash, it
holds with probability indistinguishable from zero — not "very unlikely
according to testing," but bounded by the hardness of the discrete
logarithm problem on Curve25519, the same hardness assumption the entire
signature scheme rests on. This is why tamper detection here isn't "a check
that happens to catch common cases" the way, say, a checksum can be
deliberately worked around once you understand it — forging a signature
for a modified message without the private key is exactly as hard as
breaking Ed25519 itself.

### Proven, not asserted

This was actually compiled and run, not just described:

```rust
#[test]
fn one_byte_tamper_is_rejected() {
    let (sk, vk) = test_keypair();
    let payload = test_payload("hw-abc", None);
    let mut file = issue_license(&sk, &payload).unwrap();

    let mut raw = STANDARD.decode(&file.payload_b64).unwrap();
    raw[5] ^= 0x01; // flip exactly one bit
    file.payload_b64 = STANDARD.encode(&raw);

    let err = verify_license(&vk, &file, 1_500, "hw-abc").unwrap_err();
    assert!(matches!(err, LicenseError::Signature(_)));
}
```

Real output from running this (and the equivalent check with an entirely
wrong `VerifyingKey`):

```
test tests::one_byte_tamper_is_rejected ... ok
test tests::wrong_key_is_rejected ... ok
```

Both fail with `LicenseError::Signature(_)` — `SignatureError` — every time,
with no flakiness, because the failure is a deterministic property of the
bytes and key involved, not a probabilistic detector.

## The full verification function

```rust
pub fn verify_license(
    verifying_key: &VerifyingKey,
    file: &LicenseFile,
    now_unix: u64,
    local_hardware_id: &str,
) -> Result<LicensePayload, LicenseError> {
    let payload_bytes = STANDARD.decode(&file.payload_b64)?;
    let sig_bytes = STANDARD.decode(&file.signature_b64)?;
    let sig_array: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| LicenseError::Signature(ed25519_dalek::SignatureError::new()))?;
    let signature = Signature::from_bytes(&sig_array);

    // Verify the RAW bytes before parsing them as JSON at all — see
    // references/license-payload-design-and-signing.md for why order matters.
    verifying_key.verify_strict(&payload_bytes, &signature)?;

    let payload: LicensePayload = serde_json::from_slice(&payload_bytes)?;

    if payload.hardware_id != local_hardware_id {
        return Err(LicenseError::HardwareMismatch {
            expected: payload.hardware_id.clone(),
            actual: local_hardware_id.to_string(),
        });
    }

    if let Some(expires_at) = payload.expires_at
        && now_unix > expires_at
    {
        return Err(LicenseError::Expired { expires_at, now: now_unix });
    }

    Ok(payload)
}
```

Note the order: **signature first, then everything else.** Nothing about
`payload`'s fields is trustworthy until `verify_strict` has returned `Ok`.
Checking `hardware_id` or `expires_at` before verifying the signature would
mean an attacker gets to probe those checks with an arbitrarily-crafted
unsigned payload — the signature check has to be the gate, not one item on a
list.

## Reading `SignatureError`

`ed25519_dalek::SignatureError` (re-exported from the `signature` crate) is
deliberately opaque — it doesn't tell you *why* verification failed (bad
scalar vs bad point vs wrong key vs wrong message all look identical from
outside). This is intentional, not a missing feature: a verifier that leaks
*which specific check* failed hands an attacker an oracle they can use to
iteratively construct a forgery, or at minimum to distinguish "close but
not quite" attempts from "not even close" ones. Don't try to recover more
detail from it than "this signature is not valid for this message under
this key" — and don't build a "helpful" fallback path that retries with
`verify()` if `verify_strict()` fails, since that defeats the entire reason
you chose the strict check.

## Gotchas

- **Don't skip straight to `verify()` because it's what most examples show.**
  Most `ed25519-dalek` examples are written for general-purpose signing
  (protocol messages, commits, etc.) where interop with other
  implementations matters. Licensing has no interop requirement — always
  reach for `verify_strict` here.
- **A `VerifyingKey` mismatch produces the exact same `SignatureError` as a
  tampered payload.** Don't assume you can distinguish "wrong build/wrong
  key embedded" bugs from "user tampered with the file" from the error
  type alone; add your own logging context at the call site if you need to
  tell these apart during development.
- **`Signature::from_bytes` takes a `[u8; 64]`, not a slice** — you need the
  `sig_bytes.try_into()` step shown above to go from a `Vec<u8>` (which is
  what `base64` decoding gives you) to the fixed-size array. The `TryInto`
  failure case (wrong-length signature) should map to the same
  `LicenseError::Signature` variant as an actual bad signature — a
  malformed length is just as much "not a valid signature" as a mismatched
  one, and doesn't need its own variant.
