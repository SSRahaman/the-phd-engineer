# Building the fingerprint — `Sha256`/`Blake3` composition, delimiters, and hex encoding

## Contents
- [The exact 0.16.0 APIs](#the-exact-0160-apis)
- [The `final` signature trap](#the-final-signature-trap)
- [Why a delimiter, not bare concatenation](#why-a-delimiter-not-bare-concatenation)
- [SHA-256 vs keyed BLAKE3](#sha-256-vs-keyed-blake3)
- [Hex encoding](#hex-encoding)
- [A full worked `deriveHwidHex`](#a-full-worked-derivehwidhex)
- [Testing the fingerprint function](#testing-the-fingerprint-function)

## The exact 0.16.0 APIs

Both verified directly against `lib/std/crypto/sha2.zig` and `lib/std/crypto/blake3.zig`
at the `0.16.0` tag — not inferred from older versions or blog posts, which matters here
because these two hashers have genuinely different-shaped `final` methods (next
section).

```zig
const Sha256 = std.crypto.hash.sha2.Sha256;

pub const digest_length = 32; // Sha256.digest_length
pub fn init(options: Options) Self          // Options = struct {}
pub fn update(d: *Self, b: []const u8) void
pub fn final(d: *Self, out: *[digest_length]u8) void
pub fn hash(b: []const u8, out: *[digest_length]u8, options: Options) void // one-shot
```

```zig
const Blake3 = std.crypto.hash.Blake3;

pub const block_length = 64;
pub const digest_length = 32;  // default output length; Blake3 is an XOF, see below
pub const key_length = 32;

pub fn init(options: Options) Blake3        // Options = struct { key: ?[key_length]u8 = null }
pub fn initKdf(context: []const u8, options: KdfOptions) Blake3  // KdfOptions = struct {}
pub fn update(self: *Blake3, input: []const u8) void
pub fn final(self: *const Blake3, out: []u8) void   // note: *const self, out is a slice
pub fn hash(b: []const u8, out: []u8, options: Options) void       // one-shot
```

`Sha256`'s `Options` is genuinely empty — SHA-256 has no parameters. `Blake3.Options`
carries an optional 32-byte `key`, which is what makes keyed hashing a one-line change
rather than a separate HMAC construction (see below).

## The `final` signature trap

Copy-pasting a call from one hasher to the other is a real compile error you will hit at
least once:

```zig
var sha = Sha256.init(.{});
sha.update("data");
var sha_out: [Sha256.digest_length]u8 = undefined;
sha.final(&sha_out);      // *Self, *[32]u8 — mutable self, fixed-size array pointer

var b3 = Blake3.init(.{});
b3.update("data");
var b3_out: [Blake3.digest_length]u8 = undefined;
b3.final(&b3_out);        // *const Blake3, []u8 — const self, plain slice
```

Both calls above compile — `&b3_out` (a `*[32]u8`) coerces to the `[]u8` slice type
`Blake3.final` expects, and a mutable `*Blake3` coerces to the `*const Blake3` it wants
— but the *reason* they compile is different, and if you write a generic wrapper over
"some hasher" without accounting for this, you'll find `Sha256`'s `*[N]u8` requirement
doesn't accept an arbitrary runtime-length slice the way `Blake3`'s does. The practical
reason for the difference: BLAKE3 is an extendable-output function (XOF) — you can ask
`final` for any output length, not just 32 bytes — while SHA-256's output length is
fixed by the algorithm, so its `final` bakes that into the type.

## Why a delimiter, not bare concatenation

Never concatenate raw identifier strings directly before hashing:

```zig
const DELIMITER: u8 = 0x1f; // ASCII Unit Separator — won't appear in hex/GUID identifiers

pub fn deriveFingerprintSha256(parts: []const []const u8) [Sha256.digest_length]u8 {
    var hasher = Sha256.init(.{});
    for (parts) |part| {
        hasher.update(part);
        hasher.update(&.{DELIMITER});
    }
    var out: [Sha256.digest_length]u8 = undefined;
    hasher.final(&out);
    return out;
}
```

Without a delimiter, `"AB" + "C"` and `"A" + "BC"` both flatten to the same byte stream
`"ABC"` — two different sets of raw identifiers producing the same hash input, which
defeats the point of a composite fingerprint. `0x1f` is a safe choice here specifically
*because* every identifier this skill reads is already constrained to a known charset
(lowercase hex, uppercase hex, or GUID-with-hyphens) that provably excludes it — don't
reuse `0x1f` blindly if you ever add an identifier source with unconstrained content.

## SHA-256 vs keyed BLAKE3

Plain `Sha256.hash(...)` is fine functionally, but a naive SHA-256 over public OS
identifiers means anyone can precompute `SHA256(known_machine_guid + delimiter + ...)`
for a target machine if they can learn its raw identifiers by some other means. Keyed
`Blake3` closes that off for the cost of managing one more secret:

```zig
pub fn deriveFingerprintBlake3Keyed(
    key: [Blake3.key_length]u8,
    parts: []const []const u8,
) [Blake3.digest_length]u8 {
    var hasher = Blake3.init(.{ .key = key });
    for (parts) |part| {
        hasher.update(part);
        hasher.update(&.{DELIMITER});
    }
    var out: [Blake3.digest_length]u8 = undefined;
    hasher.final(&out);
    return out;
}
```

This mirrors systemd's own guidance for deriving app-specific IDs from the machine ID —
`sd_id128_get_machine_app_specific()` is a *keyed* derivation, not the raw ID rehashed
— for the same reason: a keyed function's output space can't be precomputed from public
inputs alone. The key here is a vendor secret compiled into your binary (the same trust
model as the Ed25519 public key in `offline-licensing-zig-lang` — it's fine for this key
to be extractable by a determined attacker with a disassembler; it's defense against
casual precomputation, not a secret the security model depends on staying hidden
forever). `Blake3.initKdf(context, .{})` is the alternative context-based derivation if
you'd rather not manage a raw key at all — pass a fixed, vendor-specific context string
instead.

## Hex encoding

```zig
const digest = deriveFingerprintBlake3Keyed(vendor_key, parts);
const hex_digest: [Blake3.digest_length * 2]u8 = std.fmt.bytesToHex(digest, .lower);
```

`std.fmt.bytesToHex(bytes, .lower | .upper)` takes a comptime-length byte array and
returns a fixed-length hex string (`2*N` characters) — the natural way to store the HWID
as text in a license payload's JSON field, print it in a support ticket, or compare it
in a log line without ever logging the raw underlying identifiers themselves.

## A full worked `deriveHwidHex`

Composing everything, dispatched per OS at comptime (the `switch` condition,
`builtin.os.tag`, is itself comptime-known, so Zig only semantically analyzes the
matching branch for a given build target — this is the same mechanism that lets
`readMachineGuid` in `references/windows-hardware-identifiers.md` gate itself with
`comptime if (builtin.os.tag != .windows) @compileError(...)` without breaking
non-Windows builds that never call it):

```zig
const std = @import("std");
const builtin = @import("builtin");
const Blake3 = std.crypto.hash.Blake3;

// windows_ids / unix_ids: your own modules built from the code in
// references/windows-hardware-identifiers.md and references/unix-hardware-identifiers.md.
const windows_ids = @import("windows_ids.zig");
const unix_ids = @import("unix_ids.zig");

pub const HwidError = error{NoIdentifiersAvailable} || std.mem.Allocator.Error;

/// Derives a hex-encoded HWID from whichever raw identifiers are available
/// on this machine. Deliberately tolerant: if one source fails (permission
/// denied, missing key, WMI unavailable) but another succeeds, it still
/// returns a fingerprint from what it has rather than failing outright —
/// composing multiple sources exists precisely so no single source is a
/// hard dependency. Caller frees the result with `gpa.free`.
pub fn deriveHwidHex(
    io: std.Io,
    gpa: std.mem.Allocator,
    vendor_key: [Blake3.key_length]u8,
) HwidError![]u8 {
    var parts: std.ArrayList([]const u8) = .empty;
    defer {
        for (parts.items) |p| gpa.free(p);
        parts.deinit(gpa);
    }

    switch (builtin.os.tag) {
        .windows => {
            if (windows_ids.readMachineGuid(gpa)) |guid| {
                try parts.append(gpa, guid);
            } else |_| {}
            if (windows_ids.readSmbiosUuid(gpa, io)) |uuid| {
                try parts.append(gpa, uuid);
            } else |_| {}
        },
        .linux => {
            if (unix_ids.readMachineId(io, gpa)) |id| {
                try parts.append(gpa, id);
            } else |_| {}
        },
        .macos => {
            if (unix_ids.readHostUuid()) |uuid16| {
                try parts.append(gpa, try gpa.dupe(u8, &uuid16));
            } else |_| {}
        },
        else => @compileError("hardware-fingerprinting-zig-lang: unsupported target OS"),
    }

    if (parts.items.len == 0) return error.NoIdentifiersAvailable;

    const digest = deriveFingerprintBlake3Keyed(vendor_key, parts.items);
    const hex_digest = std.fmt.bytesToHex(digest, .lower);
    return gpa.dupe(u8, &hex_digest);
}
```

## Testing the fingerprint function

`Sha256`/`Blake3` are pure functions of their input bytes, which makes the fingerprint
layer some of the most straightforwardly testable code in the whole licensing system —
no I/O, no OS dependency, just `std.testing.allocator` and fixed byte strings (see
`testing-leak-detection-zig-lang` for the allocator/leak-detection side of this):

```zig
const testing = std.testing;

test "delimiter prevents part-boundary collision" {
    const fp1 = deriveFingerprintSha256(&.{ "AB", "C" });
    const fp2 = deriveFingerprintSha256(&.{ "A", "BC" });
    try testing.expect(!std.mem.eql(u8, &fp1, &fp2));
}

test "keyed Blake3 output changes with the key" {
    const parts = [_][]const u8{"a1b2c3d4-e5f6-7890-abcd-ef1234567890"};
    const key_a: [Blake3.key_length]u8 = @splat(0xaa);
    const key_b: [Blake3.key_length]u8 = @splat(0xbb);
    const fp_a = deriveFingerprintBlake3Keyed(key_a, &parts);
    const fp_b = deriveFingerprintBlake3Keyed(key_b, &parts);
    try testing.expect(!std.mem.eql(u8, &fp_a, &fp_b));
}

test "fingerprint is deterministic for identical input" {
    const parts = [_][]const u8{ "same-guid", "same-uuid" };
    const key: [Blake3.key_length]u8 = @splat(0x42);
    const fp1 = deriveFingerprintBlake3Keyed(key, &parts);
    const fp2 = deriveFingerprintBlake3Keyed(key, &parts);
    try testing.expectEqualSlices(u8, &fp1, &fp2);
}
```

Notably absent from this list: a test that calls `deriveHwidHex` itself end to end —
that function touches real OS state (the registry, `/etc/machine-id`, `gethostuuid`) and
belongs in an integration test gated to run on the matching OS, not a unit test. Keep the
pure composition/hashing logic (testable everywhere, every CI runner) separate from the
OS-identifier-reading logic (testable only on its own OS) — that separation is also why
`deriveFingerprintSha256`/`deriveFingerprintBlake3Keyed` above take `parts: []const
[]const u8` rather than reading identifiers themselves.
