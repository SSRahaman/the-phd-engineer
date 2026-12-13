# Client-side verification and tamper resistance

Everything in this file runs on the customer's machine, on a file you do not
trust, using a key you compiled in. Every function used below is source-verified
against the real `0.16.0` `lib/std/crypto/25519/ed25519.zig`.

## Embedding the public key

The public key is 32 bytes and is meant to be public — compile it in as a
`const` array, not a value read from a sibling file (which is trivially
edited by whoever is trying to bypass you):

```zig
// Generated once by the vendor's issue-license tool. Paste the hex, don't
// read it from disk at runtime.
pub const VENDOR_PUBLIC_KEY: [32]u8 = .{
    0x3b, 0xa9, 0x2c, 0x14, 0x88, 0x0f, 0xd2, 0x77,
    0x61, 0xe0, 0x9a, 0x53, 0xc6, 0x4d, 0x1a, 0xf8,
    0x0e, 0x2b, 0x77, 0x9c, 0x40, 0x15, 0xab, 0x33,
    0x92, 0x0d, 0x6f, 0xe1, 0x84, 0xc7, 0x59, 0xa6,
};
```

`PublicKey.fromBytes` validates it once, at the point you use it — it isn't
free-floating trust, it's checked structure:

```zig
pub fn fromBytes(bytes: [32]u8) NonCanonicalError!PublicKey
```

`fromBytes` calls `Curve.rejectNonCanonical(bytes)` internally and returns
`error.NonCanonical` if the 32 bytes don't decode to a valid point on
Edwards25519 in canonical form. For a public key **you generated yourself and
pasted in as a `const`**, this can't realistically fail at runtime — but
because you might someday load a public key from a config file for a
multi-tenant/white-label build, always propagate the error rather than
`catch unreachable`.

## Signature parsing is infallible; verification isn't

```zig
pub fn fromBytes(bytes: [64]u8) Signature   // NOTE: no `!`, cannot fail
pub fn verify(sig: Signature, msg: []const u8, public_key: PublicKey) VerifyError!void
pub fn verifyStrict(sig: Signature, msg: []const u8, public_key: PublicKey) VerifyError!void
```

`Signature.fromBytes` is pure byte-splitting (`r = bytes[0..32]`,
`s = bytes[32..64]`) — it cannot fail, so it doesn't return an error union.
All the actual cryptographic checking happens in `verify`/`verifyStrict`,
which is where a tampered or forged signature actually gets caught.

## `verify` vs. `verifyStrict` — what's actually different

Both check the EdDSA verification equation, but against slightly different
targets. Reading the source doc comments directly:

- **`verify`** — *"uses cofactored verification for broad interoperability.
  It aligns single-signature verification with common batch verification
  approaches."* It multiplies both sides of the check by the curve's cofactor
  (8) before comparing, which accepts a very small set of specially-crafted
  signatures that a strict check would reject — signatures that are
  cryptographically odd (small-order component tricks) but still verify under
  the cofactored equation.
- **`verifyStrict`** — *"performs strict verification without cofactor
  multiplication, checking the exact equation: `[s]B = R + [H(R,A,m)]A`... more
  restrictive than the standard verify() method and may reject specially
  crafted signatures that would be accepted by cofactored verification. But it
  will never reject valid signatures created using the sign() method."*

The practical takeaway, stated directly in the second half of that doc
comment: **`verifyStrict` never rejects a signature your own `sign()`
produced.** Since you are both the signer and the only verifier — there's no
other Ed25519 implementation's signatures you need to interoperate with —
there is no downside to the stricter check and a real (if narrow) upside:
it closes off a class of signature-malleability edge cases that cofactored
verification tolerates for interoperability reasons that don't apply to a
closed signer/verifier pair. **Use `verifyStrict` for license checks.** A
worked example proving this with the project's own real test vectors is in
`lib/std/crypto/25519/ed25519.zig`'s `"cofactored vs cofactorless
verification"` test — a specific crafted signature that `verify` accepts and
`verifyStrict` correctly rejects with `error.SignatureVerificationFailed`.

## The full error surface

```zig
pub const VerifyError = Verifier.InitError || Verifier.VerifyError;
// where:
//   Verifier.InitError  = NonCanonicalError || EncodingError || IdentityElementError
//   Verifier.VerifyError = WeakPublicKeyError || IdentityElementError || SignatureVerificationError
```

Expanded to concrete error values (from `lib/std/crypto/errors.zig`):

| Error | Set it comes from | What it actually means here |
|---|---|---|
| `error.NonCanonical` | `NonCanonicalError` | The signature's `s` scalar, or the embedded public key, isn't in canonical encoded form. For a well-formed license file this means **corruption or deliberate malformation** of the base64-decoded bytes. |
| `error.InvalidEncoding` | `EncodingError` | The `r` component of the signature doesn't decode to a valid curve point at all. Also a corruption/malformation signal. |
| `error.IdentityElement` | `IdentityElementError` | The public key or the signature's `R` component is the curve's identity element — a degenerate value that can never come from a real key or a real signature. Strong signal of a hand-crafted attack payload. |
| `error.WeakPublicKey` | `WeakPublicKeyError` | The public key is a small-order point — again, not something `generate`/`generateDeterministic` ever produces; only reachable via a hand-crafted public key. |
| `error.SignatureVerificationFailed` | `SignatureVerificationError` | **The one that matters day to day.** Well-formed signature, well-formed key, but the equation doesn't balance — the message doesn't match what was actually signed. This is what a tampered payload, a wrong public key, or a signature from a different key pair all produce. |

**For a license checker, you don't need to distinguish these** — every one of
them means "reject the license, refuse to run." The table above is for
understanding what you're looking at in a support ticket or a log line, not
for writing five different `catch` branches. One `catch` that rejects on any
error is correct:

```zig
const Ed25519 = std.crypto.sign.Ed25519;

pub fn verifyLicense(payload_bytes: []const u8, sig: Ed25519.Signature) bool {
    const public_key = Ed25519.PublicKey.fromBytes(VENDOR_PUBLIC_KEY) catch return false;
    sig.verifyStrict(payload_bytes, public_key) catch return false;
    return true;
}
```

## Proving a 1-byte tamper fails, deterministically

This is the property the whole scheme rests on — not "probably invalid," not
"looks suspicious," but a hard cryptographic fact: flipping a single bit of
the signed message makes `verifyStrict` fail every time, with certainty
indistinguishable from "this was never signed at all." A real Zig test
demonstrating it (uses `std.testing.io`, the same `Io.Threaded` instance
`std.testing` sets up for you inside `test` blocks):

```zig
test "one flipped byte invalidates the signature" {
    const io = std.testing.io;
    const key_pair = Ed25519.KeyPair.generate(io);

    const original = "customer_id=cus_8f2a1c;entitlements=pro;expires_at=1799999999";
    const sig = try key_pair.sign(original, null);

    // Sanity check: the real message verifies.
    try sig.verifyStrict(original, key_pair.public_key);

    // Flip exactly one bit of one byte and copy into a mutable buffer.
    var tampered: [original.len]u8 = original.*;
    tampered[40] ^= 0x01; // e.g. turns "pro" into a different byte sequence

    try std.testing.expectError(
        error.SignatureVerificationFailed,
        sig.verifyStrict(&tampered, key_pair.public_key),
    );
}
```

This isn't a probabilistic detector with a false-negative rate to reason
about — it's the defining property of a secure signature scheme. There's no
"mostly catches tampering" here: the verification equation is exact arithmetic
over a finite field, and a changed message produces a different hash input to
the challenge computation, which makes the equation not balance except with
negligible (cryptographically, effectively zero) probability. Contrast this
with the *business-logic* checks layered on top (expiry, hardware match) in
`references/expiry-and-clock-tampering.md`, which are enforcement decisions
you make, not cryptographic guarantees `verifyStrict` gives you for free.

## The full client verification path

Putting it together with the base64/JSON layers from
`references/json-parsing-and-base64-encoding.md`:

```zig
const std = @import("std");
const Ed25519 = std.crypto.sign.Ed25519;

pub const LicenseCheckError = error{
    InvalidLicenseFile,
    SignatureInvalid,
    LicenseExpired,
    HardwareMismatch,
} || std.mem.Allocator.Error;

pub fn checkLicense(
    gpa: std.mem.Allocator,
    license_json: []const u8, // raw bytes of license.json, already read from disk
    current_hardware_id: []const u8,
    now_unix: i64, // from std.Io.Clock — see expiry-and-clock-tampering.md
) LicenseCheckError!LicensePayload {
    // 1. Parse the outer envelope.
    const envelope = std.json.parseFromSlice(LicenseFile, gpa, license_json, .{}) catch
        return error.InvalidLicenseFile;
    defer envelope.deinit();

    // 2. base64-decode both fields back to raw bytes.
    const payload_bytes = base64Decode(gpa, envelope.value.payload) catch
        return error.InvalidLicenseFile;
    defer gpa.free(payload_bytes);
    var sig_bytes: [64]u8 = undefined;
    decodeFixed(&sig_bytes, envelope.value.signature) catch return error.InvalidLicenseFile;

    // 3. Verify the SIGNED BYTES — not a re-serialization. This is the only
    //    step that can reject a forged or corrupted license.
    const public_key = Ed25519.PublicKey.fromBytes(VENDOR_PUBLIC_KEY) catch
        return error.SignatureInvalid;
    const sig = Ed25519.Signature.fromBytes(sig_bytes);
    sig.verifyStrict(payload_bytes, public_key) catch return error.SignatureInvalid;

    // 4. ONLY NOW parse the verified bytes into the payload struct.
    const parsed = std.json.parseFromSlice(LicensePayload, gpa, payload_bytes, .{}) catch
        return error.InvalidLicenseFile;
    defer parsed.deinit();
    const payload = parsed.value;

    // 5. Business-logic checks — not cryptography, just decisions.
    if (now_unix >= payload.expires_at) return error.LicenseExpired;
    if (payload.hardware_id.len > 0 and
        !std.mem.eql(u8, payload.hardware_id, current_hardware_id))
    {
        return error.HardwareMismatch;
    }

    // Caller must dupe anything it needs to keep past `parsed.deinit()`.
    return payload;
}
```

Notice this entire function never constructs a `std.Io.Threaded` or touches
`std.Io` for the crypto/parsing path — the *caller* supplies `now_unix` (see
`references/expiry-and-clock-tampering.md` for how to get that correctly) and
`current_hardware_id` (see `hardware-fingerprinting-zig-lang`) as plain
values. Verification itself is synchronous, deterministic, and free of
side-effecting I/O by construction — which is exactly why it's trustworthy to
run before you've decided whether to trust anything else about the
environment.

## Cross-references

- Where `payload.expires_at`/`now_unix` come from and how to resist clock
  rollback — `references/expiry-and-clock-tampering.md`.
- `LicenseFile`/`LicensePayload`, and why the signed bytes must never be
  re-serialized — `references/license-payload-design-and-signing.md`.
- `base64Decode`/`decodeFixed` helpers and the full `std.json.parseFromSlice`
  options — `references/json-parsing-and-base64-encoding.md`.
- Deriving `current_hardware_id` — `hardware-fingerprinting-zig-lang`.
- Running this parsing/verification path in `ReleaseSafe` rather than
  `ReleaseFast` — `build-modes-zig-lang`.
