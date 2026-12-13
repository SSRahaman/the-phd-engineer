# Designing the signed JSON payload and the offline signer

## The payload shape

Keep the payload a flat, explicit struct — no optional fields you'd forget to
check, no nested unions that complicate signing determinism. This skill's
running example:

```zig
const std = @import("std");

pub const LicensePayload = struct {
    /// Opaque identifier you control — order id, account id, whatever your
    /// vendor system already uses. Not secret.
    customer_id: []const u8,
    /// Feature flags this license unlocks. Kept as strings, not an enum, so
    /// old binaries harmlessly ignore entitlements they don't know about
    /// yet and new binaries can gate features server-side-issued licenses
    /// haven't caught up to.
    entitlements: []const []const u8,
    /// Opaque hardware fingerprint string. This skill treats it as a plain
    /// field — deriving and matching it is `hardware-fingerprinting-zig-lang`'s
    /// job. Leave it "" (and skip the check) for a non-hardware-locked tier.
    hardware_id: []const u8,
    /// Unix seconds (UTC). Using a plain i64 instead of a formatted date
    /// string keeps the signer language-agnostic — any language's
    /// "seconds since epoch" integer means the same thing here.
    issued_at: i64,
    expires_at: i64,
};

pub const LicenseFile = struct {
    /// base64(std.json bytes of a LicensePayload) — the EXACT bytes that
    /// were signed, verbatim.
    payload: []const u8,
    /// base64(64-byte Ed25519 signature over the decoded `payload` bytes).
    signature: []const u8,
};
```

`LicenseFile` is what actually ships to the customer as `license.json`.
`LicensePayload` only ever exists decoded, in memory, on the signing side and
(after successful verification) on the client side.

## Why "canonical bytes" is the whole ballgame

Ed25519 signs and verifies a byte string — it has no idea that string
happens to be JSON. That means **verification only proves the exact bytes you
verify are the exact bytes that were signed.** If your client ever does
`parse license bytes → build a struct → re-serialize the struct → verify the
re-serialization`, you've inserted a step where the bytes could legitimately
differ from what was signed (different field order from a hand-edited
`ParseOptions`, different float formatting, different whitespace) and a
validly-issued license could fail to verify — or worse, in a badly-written
verifier, a re-serialization step could be influenced by attacker-controlled
input in a way that *does* verify against a tampered payload. **Never
reconstruct the bytes you verify. Carry the literal signed bytes through the
whole pipeline, base64-encoded, and verify that exact blob.** Only parse it
into a `LicensePayload` struct *after* `verifyStrict` has already succeeded, to
read `expires_at`/`hardware_id`/`entitlements` for business logic.

## Serializing canonical bytes with `std.json.Stringify`

0.16.0 replaced the old lowercase `std.json.stringify(value, options, writer)`
free function with the `std.json.Stringify` **struct** (confirmed from
`lib/std/json/Stringify.zig` — see the `Current snapshot` table in
`SKILL.md`). For a one-shot "give me the bytes" call, its `valueAlloc` helper
is exactly what a signer wants:

```zig
/// Caller owns the returned slice.
pub fn valueAlloc(gpa: Allocator, v: anytype, options: Options) error{OutOfMemory}![]u8
```

```zig
const payload = LicensePayload{
    .customer_id = "cus_8f2a1c",
    .entitlements = &.{ "pro", "cloud-sync" },
    .hardware_id = "", // unlocked tier in this example
    .issued_at = issued_at_unix,
    .expires_at = expires_at_unix,
};

// Default options (`.{}`) means `.whitespace = .minified` — no spaces or
// newlines. This matters: it's the byte-for-byte canonical form you'll sign.
const payload_bytes = try std.json.Stringify.valueAlloc(gpa, payload, .{});
defer gpa.free(payload_bytes);
```

Zig serializes struct fields **in declaration order**, every time, for a given
type — there's no map-iteration-order nondeterminism to worry about the way
there can be with some dynamically-typed JSON libraries. That determinism is
what makes "sign these bytes, ship these bytes, verify these bytes" safe:
you're never relying on two independent serialization passes producing
identical output, because there's only ever one serialization pass. The
client never re-serializes.

## Signing: deterministic vs. noised

```zig
pub fn sign(
    key_pair: KeyPair,
    msg: []const u8,
    noise: ?[32]u8,
) (IdentityElementError || NonCanonicalError || KeyMismatchError || WeakPublicKeyError)!Signature
```

Passing `null` for `noise` produces a **deterministic** signature — the same
`(key_pair, msg)` pair always yields the exact same signature bytes, per RFC
8032's standard EdDSA nonce derivation (`SHA-512(prefix || msg)`, no external
randomness). That's a legitimate, spec-compliant choice — useful if you want
reproducible signing output for testing, or a build pipeline that diffs
signer output.

Passing real random bytes for `noise` mixes them into the nonce derivation
too. Zig's own doc comment on `sign` explains why you'd want that: *"If
deterministic signatures are not required, the noise should be randomly
generated instead. This helps defend against fault attacks."* Fault attacks
(voltage/clock glitching, differential fault analysis) are a real if narrow
threat model — mostly relevant if your signing happens on hardware an
attacker could physically tamper with (an HSM under adversarial access,
embedded signing hardware), less relevant for a vendor's own offline laptop.
Since the API makes noise essentially free, **default to generating it**
unless you have a specific reason to want deterministic output:

```zig
var noise: [Ed25519.noise_length]u8 = undefined; // noise_length == 32
io.random(&noise);
const sig = try key_pair.sign(payload_bytes, noise);
```

`sign` can fail — `key_pair.secret_key.publicKeyBytes()` not matching
`key_pair.public_key` returns `error.KeyMismatch` (only reachable if you
hand-assembled a `KeyPair` from mismatched parts, which "Never" from
`references/keypair-generation-and-key-management.md` already rules out), and
the other three errors trace back to malformed key material. In practice, for
a `KeyPair` you obtained from `generate`/`generateDeterministic`/
`fromSecretKey`, `sign` does not fail — but the type system still makes you
handle the `!`, so propagate it with `try`.

## Building the license file

```zig
fn buildLicenseFile(gpa: std.mem.Allocator, payload_bytes: []const u8, sig: Ed25519.Signature) !LicenseFile {
    const sig_bytes = sig.toBytes(); // [64]u8

    const payload_b64 = try gpa.alloc(u8, std.base64.standard.Encoder.calcSize(payload_bytes.len));
    _ = std.base64.standard.Encoder.encode(payload_b64, payload_bytes);

    const sig_b64 = try gpa.alloc(u8, std.base64.standard.Encoder.calcSize(sig_bytes.len));
    _ = std.base64.standard.Encoder.encode(sig_b64, &sig_bytes);

    return .{ .payload = payload_b64, .signature = sig_b64 };
}
```

Then serialize the `LicenseFile` envelope itself — with readable whitespace
this time, since this outer layer is never re-verified byte-for-byte, only
its two string fields are read back out:

```zig
const license_json = try std.json.Stringify.valueAlloc(gpa, license_file, .{ .whitespace = .indent_2 });
defer gpa.free(license_json);
// write license_json to license.json — see references/end-to-end-workspace-example.md
```

See `references/json-parsing-and-base64-encoding.md` for the full
`std.base64` codec surface (`Encoder`/`Decoder`, `calcSize`, error handling)
and `references/end-to-end-workspace-example.md` for a complete `issue-license`
executable that wires argv parsing (`std.process.Args`/`init.minimal.args`),
loading the seed, and writing the file to disk.

## A minimal end-to-end signing call

Putting the pieces from this file and
`references/keypair-generation-and-key-management.md` together:

```zig
const std = @import("std");
const Ed25519 = std.crypto.sign.Ed25519;

pub fn issueLicense(
    gpa: std.mem.Allocator,
    io: std.Io,
    key_pair: Ed25519.KeyPair,
    customer_id: []const u8,
    entitlements: []const []const u8,
    hardware_id: []const u8,
    validity_seconds: i64,
) ![]const u8 {
    const now = std.Io.Clock.now(.real, io).toSeconds(); // see expiry-and-clock-tampering.md
    const payload = LicensePayload{
        .customer_id = customer_id,
        .entitlements = entitlements,
        .hardware_id = hardware_id,
        .issued_at = now,
        .expires_at = now + validity_seconds,
    };

    const payload_bytes = try std.json.Stringify.valueAlloc(gpa, payload, .{});
    defer gpa.free(payload_bytes);

    var noise: [Ed25519.noise_length]u8 = undefined;
    io.random(&noise);
    const sig = try key_pair.sign(payload_bytes, noise);

    const license_file = try buildLicenseFile(gpa, payload_bytes, sig);
    return std.json.Stringify.valueAlloc(gpa, license_file, .{ .whitespace = .indent_2 });
}
```

This function is pure business logic with no filesystem access — deliberately,
so it's trivial to unit test (see `testing-leak-detection-zig-lang` for
running this under `std.testing.allocator` to confirm every allocation above
is freed on both the success and error paths). Wiring it to argv and a file
write is `references/end-to-end-workspace-example.md`.

## Cross-references

- Getting the `KeyPair` and `Io` used above —
  `references/keypair-generation-and-key-management.md`.
- What the client does with `LicenseFile.payload`/`.signature` —
  `references/client-verification-and-tamper-resistance.md`.
- `std.Io.Clock.now` used for `issued_at`/`expires_at` — full treatment in
  `references/expiry-and-clock-tampering.md`.
- The full `std.base64`/`std.json` API surface used above —
  `references/json-parsing-and-base64-encoding.md`.
