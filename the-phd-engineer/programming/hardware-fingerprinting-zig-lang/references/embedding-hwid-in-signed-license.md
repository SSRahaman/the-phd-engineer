# Embedding the HWID in a signed license and asserting it at runtime

## Contents
- [Division of responsibility with `offline-licensing-zig-lang`](#division-of-responsibility-with-offline-licensing-zig-lang)
- [Exact-match locking](#exact-match-locking)
- [Tolerant matching needs a different data shape](#tolerant-matching-needs-a-different-data-shape)
- [A runtime assertion inside `main`](#a-runtime-assertion-inside-main)
- [The reactivation flow](#the-reactivation-flow)
- [The container/CI licensing trap](#the-containerci-licensing-trap)
- [What this doesn't cover](#what-this-doesnt-cover)

## Division of responsibility with `offline-licensing-zig-lang`

This skill derives a HWID; it does not sign or verify anything. The sibling skill
`offline-licensing-zig-lang` owns `std.crypto.sign.Ed25519` keypair generation, JSON
payload signing (`std.json.Stringify.valueAlloc`), and client-side
`verify`/`verifyStrict`. In that payload shape, `hardware_id` is just one more opaque
string field alongside `customer_id`/`expires_at`/`entitlements` — everything below
assumes you already have a verified, parsed `LicensePayload` in hand and are deciding
what to do with its `hardware_id` field, not how it got signed or how you validated the
signature.

## Exact-match locking

The simplest design: `hardware_id` in the license is the hex-encoded output of
`deriveHwidHex` (`references/sha256-blake3-fingerprint-construction.md`) computed once
at issuance time, and the client recomputes the identical function and compares:

```zig
const local_hwid = try deriveHwidHex(io, gpa, vendor_key);
defer gpa.free(local_hwid);

if (!std.mem.eql(u8, local_hwid, payload.hardware_id)) {
    return error.LicenseHardwareMismatch;
}
```

`std.mem.eql` here is fine — the HWID isn't a secret the comparison could leak
information about (it's derived from identifiers an attacker with access to the machine
can already read directly), so a constant-time compare buys you nothing here. Save
`std.crypto.timing_safe.eql`/`.compare` for comparing things that *are* secrets (a
session token, a raw signature byte-for-byte before you'd otherwise reject early) — using
it for the HWID check is harmless but not meaningfully more secure, since the real
integrity guarantee comes from the Ed25519 signature covering the whole payload
(including this field), not from how the comparison itself is implemented.

This design's failure mode is binary: any change to any composed identifier — a
motherboard swap, sometimes even a firmware update on flaky OEM implementations —
invalidates the license outright, with no partial credit. That's a real support-ticket
generator; whether it's acceptable depends entirely on your product's tolerance for
manual reactivation traffic (next section).

## Tolerant matching needs a different data shape

It's tempting to reach for "just accept if most of it matches" on top of the single
combined hash from `references/sha256-blake3-fingerprint-construction.md` — but that
doesn't work, structurally. A cryptographic hash is all-or-nothing by design: changing
one byte of the input changes the entire digest unpredictably (the avalanche property),
so there is no way to ask "how many of the original inputs does this digest still agree
with" against one opaque `Blake3` output. If tolerant matching matters to your product,
the license needs to store **independently hashed components**, not one combined hash:

```zig
const Blake3 = std.crypto.hash.Blake3;

/// Stored in the license payload instead of a single combined `hardware_id`.
/// Each field is `Blake3.hash(identifier, &out, .{ .key = vendor_key })`,
/// hex-encoded — independently hashed, so each can be checked on its own.
const ComponentFingerprint = struct {
    primary: ?[Blake3.digest_length * 2]u8, // MachineGuid / machine-id / gethostuuid
    secondary: ?[Blake3.digest_length * 2]u8, // SMBIOS/board UUID, if collected
};

const MatchScore = struct { matched: u2, total: u2 };

pub fn scoreMatch(issued: ComponentFingerprint, current: ComponentFingerprint) MatchScore {
    var s = MatchScore{ .matched = 0, .total = 0 };
    if (issued.primary) |a| {
        s.total += 1;
        if (current.primary) |b| {
            if (std.mem.eql(u8, &a, &b)) s.matched += 1;
        }
    }
    if (issued.secondary) |a| {
        s.total += 1;
        if (current.secondary) |b| {
            if (std.mem.eql(u8, &a, &b)) s.matched += 1;
        }
    }
    return s;
}

// Accept if at least half of the components recorded at issuance still match.
pub fn accepts(score: MatchScore) bool {
    return score.total > 0 and @as(u32, score.matched) * 2 >= score.total;
}
```

This is a genuine trade-off against the single-combined-hash design, not a strict
upgrade — storing components separately means an attacker who obtains one issued license
file learns which *category* of identifier changed on a mismatch (mild information
leakage; still not the raw identifier itself, since each field is still a keyed hash),
and the payload is slightly larger. Pick consciously: single combined hash for the
simplest, strongest anti-precomputation design and an exact-match support model; split
component hashes if you want the license itself to support partial-match tolerance
without a network call back to a licensing server.

## A runtime assertion inside `main`

A complete check, wired into 0.16.0's `std.process.Init`-shaped entry point (the shape
`offline-licensing-zig-lang` also uses for its own `io`/`gpa`-needing operations):

```zig
const std = @import("std");

pub fn main(init: std.process.Init) !void {
    const gpa = init.gpa;
    const io = init.io;

    // 1. Read + verify the license file's signature — see
    //    offline-licensing-zig-lang for LicensePayload parsing and
    //    Signature.verifyStrict. `payload` below is assumed already
    //    verified and parsed by that point.
    const payload = try loadAndVerifyLicense(io, gpa);
    defer payload.deinit();

    // 2. Expiry — see offline-licensing-zig-lang's std.Io.Clock guidance;
    //    out of scope here.

    // 3. Hardware binding — this skill's concern.
    const local_hwid = try deriveHwidHex(io, gpa, VENDOR_KEY);
    defer gpa.free(local_hwid);

    if (!std.mem.eql(u8, local_hwid, payload.value.hardware_id)) {
        try reportLicenseMismatch(io, local_hwid, payload.value.hardware_id);
        return error.LicenseHardwareMismatch;
    }

    try runApplication(init);
}
```

Keep the HWID derivation and the signature verification as separate, independently
testable steps (as shown) rather than one monolithic "checkLicense" function — the
composition/hashing logic is pure and unit-testable everywhere
(`references/sha256-blake3-fingerprint-construction.md`'s testing section), while
signature verification and hardware reads are each their own failure domain with their
own error handling needs.

## The reactivation flow

Treat "the HWID changed" as an expected support interaction, not a bug: design it before
shipping, not as a hotfix after the first angry email.

- **Self-service, rate-limited reactivation** is the standard commercial pattern: the
  client detects a HWID mismatch, prompts the user to re-activate, and calls home (this
  is the one point where a fully offline product typically needs *occasional*
  connectivity — activation, not routine operation) to a small vendor-side service that
  re-issues a license bound to the new HWID, capped at N reactivations per license
  (tracked server-side, not something the offline binary can enforce on its own).
- **A grace window** — accept the license for a short period (a fixed number of days, or
  a fixed number of launches) after a HWID mismatch is first observed, giving the user
  time to reactivate before hard-blocking. Persist "mismatch first observed at" locally
  so this can't be reset just by restarting the app.
- **Human override for edge cases** — a manual reissue path for legitimate bulk hardware
  refresh (a company replacing machines) that a rate limit would otherwise incorrectly
  block.

None of this is a Zig-specific concern — it's the same design regardless of
implementation language, which is why `hardware-fingerprinting-rust-lang` reaches an
identical conclusion for its own ecosystem's HWID crates.

## The container/CI licensing trap

Covered from the identifier-stability side in
`references/unix-hardware-identifiers.md#the-containervm-cloning-trap`; the
license-design implication is: **don't apply exact-match desktop HWID locking to a
containerized or headless server deployment of the same binary.** A `machine-id` baked
into a golden image and cloned across a fleet makes every clone look identical to your
license check (the opposite of what hardware locking is for); a container that
regenerates its identifiers on every restart makes a single logical deployment look like
a new machine on every restart (locking out a legitimate customer from their own,
unchanged deployment). If you ship a server/headless SKU at all, give it a distinct
licensing mode — seat-count or API-key based, not HWID-locked — rather than stretching
the desktop model to fit.

## What this doesn't cover

A correct HWID check and a correct signature check are both still bypassable if the
*binary performing the check* can be patched or single-stepped around undetected.
Making the compiled binary itself resist disassembly/byte-patching and detecting a live
debugger attached to the verifying process are separate concerns, covered by the sibling
skill `anti-debugging-zig-lang` (Linux `ptrace(PTRACE_TRACEME)` self-trace, macOS
`PT_DENY_ATTACH`/`sysctl` `P_TRACED`, Windows `IsDebuggerPresent`/PEB inspection, and
folding a debug-signal byte into a Blake3-derived key so a bypassed check corrupts
output instead of just crashing) — pair it with the HWID and signature checks in this
skill and `offline-licensing-zig-lang` for the fuller "uncrackable software" picture the
underlying research plan describes; no single layer of the three is sufficient alone.
