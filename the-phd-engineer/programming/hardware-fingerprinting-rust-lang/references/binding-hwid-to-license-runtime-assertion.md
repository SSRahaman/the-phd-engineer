# Binding the HWID into a license and asserting it at runtime

Contents: [Where this fits](#where-this-fits) ·
[Issuance-time: embedding the HWID](#issuance-time-embedding-the-hwid) ·
[Runtime: recompute and assert](#runtime-recompute-and-assert) ·
[Tolerant matching for legitimate hardware changes](#tolerant-matching-for-legitimate-hardware-changes) ·
[Reactivation flows](#reactivation-flows) ·
[The container/CI licensing trap](#the-containerci-licensing-trap) ·
[Checklist](#checklist)

## Where this fits

This skill covers *deriving* the HWID; it does not cover Ed25519 keypair generation or
signature verification — that's the `offline-licensing-ed25519-rust-lang` skill's scope.
The two compose into one flow:

1. **Issuance (server-side, once per purchase/activation)**: the purchaser's machine
   computes its HWID (`references/sha256-fingerprint-construction.md`) and sends it to
   your license server. The server builds a JSON payload — entitlements, expiry, feature
   flags, and that HWID — and signs the payload with your Ed25519 **private** key, which
   never leaves the server.
2. **Verification (client-side, every run or on a cadence you choose)**: the app checks
   the Ed25519 signature over the license payload using the **public** key hardcoded into
   the binary (this step lives in `offline-licensing-ed25519-rust-lang` — don't invent
   the exact `ed25519-dalek` call shape here; that skill verifies it against the current
   crate API). Only *after* the signature checks out does the app recompute its own
   current HWID and assert it matches the HWID field inside the now-trusted payload.

The ordering in step 2 matters: **verify the signature first, then check the HWID field
from inside the verified payload** — never trust an unsigned or not-yet-verified HWID
field, since at that point an attacker could have edited it to match their machine.

## Issuance-time: embedding the HWID

The activation flow needs the purchaser's HWID *before* the server can sign anything.
Two common shapes:

- **Online activation (most common)**: on first run, the app computes its HWID locally,
  sends it to your activation endpoint alongside the purchase/license key, and the
  server responds with the signed license file (containing the HWID) which the app then
  saves to disk.
- **Fully offline / air-gapped purchaser**: the app displays the computed HWID as text
  (or a short code) for the user to copy into your web-based license portal by hand;
  the portal issues a signed license file for manual download and transfer. Slower, but
  works for purchasers who genuinely can't have that machine call your server.

Either way, the server-side payload just needs a field for it — illustrative shape (the
actual serialization/signing belongs to `offline-licensing-ed25519-rust-lang`):

```rust
#[derive(serde::Serialize, serde::Deserialize)]
struct LicensePayload {
    license_id: String,
    entitlements: Vec<String>,
    expires_at: Option<String>,
    hwid: String, // the keyed HMAC-SHA256 hex string from this skill
}
```

## Runtime: recompute and assert

```rust
/// Placeholder — verifies the Ed25519 signature and returns the parsed,
/// now-trusted payload. Implemented per `offline-licensing-ed25519-rust-lang`;
/// intentionally not shown here to avoid asserting an unverified ed25519-dalek
/// API surface outside this skill's scope.
fn verify_and_parse_license(license_bytes: &[u8]) -> Result<LicensePayload, LicenseError> {
    unimplemented!("see offline-licensing-ed25519-rust-lang")
}
# #[derive(Debug)]
# enum LicenseError { SignatureInvalid, HwidMismatch(String) }
# impl std::fmt::Display for LicenseError {
#     fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{self:?}") }
# }
# impl std::error::Error for LicenseError {}
# struct LicensePayload { hwid: String }

use subtle::ConstantTimeEq;

fn check_license(license_bytes: &[u8]) -> Result<LicensePayload, LicenseError> {
    // 1. Signature first. Only a verified payload is safe to read fields from.
    let payload = verify_and_parse_license(license_bytes)?;

    // 2. Only now compute and compare the HWID.
    let current_hwid = compute_hwid().map_err(|_| LicenseError::HwidMismatch(
        "could not compute local HWID".into(),
    ))?;

    // Constant-time compare is optional here, not load-bearing — the payload's
    // integrity already comes from the Ed25519 signature covering `hwid`, not
    // from this comparison. It costs nothing to use anyway (see
    // secret-zeroization-rust-lang for the general pattern).
    let matches: bool = current_hwid
        .as_bytes()
        .ct_eq(payload.hwid.as_bytes())
        .into();

    if !matches {
        return Err(LicenseError::HwidMismatch(current_hwid));
    }

    Ok(payload)
}
# fn compute_hwid() -> Result<String, Box<dyn std::error::Error>> { unimplemented!() }
```

(`compute_hwid()` is the function built in
`references/sha256-fingerprint-construction.md`. The `#`-hidden stub items make this
block type-check standalone as a doctest; wire in the real `LicensePayload`/
`verify_and_parse_license` from your Ed25519 layer.)

## Tolerant matching for legitimate hardware changes

An exact-string match on a single opaque hash means *any* drift in *any* one component —
a RAM upgrade nudging which SMBIOS fields firmware reports, an OS upgrade that changes a
field's format (the documented macOS 15 Sequoia case in
`references/unix-hardware-identifiers.md`) — looks identical to a stolen license copied
to a different machine. Two ways to add tolerance without giving up the anti-sharing
property:

**1. Store components, not just the final hash, and require a majority match.** This is
exactly why `mid::MidData` exposes `result: Vec<String>` (the raw, pre-hash component
list) alongside `hash` — confirmed public in its source
(`references/machine-uid-hardware-id-mid-crates.md`). Embed the component list (or a
per-component hash, if you don't want raw values in the license file) instead of only
the single combined hash, and accept a match if, say, 2 of 3 components still agree:

```rust
/// Accept if at least `threshold` of the components still match — tolerates
/// one drifted/missing component (e.g. a firmware field that changed format)
/// without accepting a HWID that's wholesale different.
fn fuzzy_match(current: &[String], embedded: &[String], threshold: usize) -> bool {
    let agreeing = current.iter().filter(|c| embedded.contains(c)).count();
    agreeing >= threshold
}
```

**2. Keep a small history of previously-valid HWIDs per license**, appended (server-side,
under rate limiting) each time a legitimate reactivation happens, and accept a match
against any entry in that history. Simpler to reason about than component-level fuzzy
matching, at the cost of needing a server round-trip to update the history.

Either approach needs the *server* to own the tolerance policy (component threshold,
history depth), not the client binary — a hardcoded client-side threshold is just a
slightly-harder-to-find constant for anyone patching the binary anyway (see
`binary-hardening-antitamper-rust-lang` for that layer of the threat model, which is out
of scope here).

## Reactivation flows

Real hardware changes (new PC, motherboard replacement, wiped-and-reinstalled OS) will
legitimately change a HWID beyond what fuzzy matching tolerates. Design the support path
before launch:

- **Self-serve deactivate-and-reissue**: an authenticated online call that invalidates
  the license's current HWID binding and issues a freshly signed payload bound to the
  new machine's HWID. Rate-limit this (e.g., N reactivations per rolling year) — generous
  enough that a real upgrade cycle never gets blocked, tight enough that it isn't a
  practical way to timeshare one license across many people.
- **Manual/support-assisted reissue** for purchasers who are genuinely offline or hit the
  rate limit legitimately (a small business replacing a fleet of machines at once, say).
- **Grace period, not a hard block, on first mismatch.** A HWID mismatch is common enough
  (see the stability-tier table in
  `references/mac-address-antipattern-and-stability.md`) that failing open for a short
  window — degraded/trial mode, or a soft warning — while the user goes through
  reactivation is better UX than an immediate hard lockout on every legitimate hardware
  event.

## The container/CI licensing trap

If your software might run headless inside Docker, a CI runner, or a VM template, revisit
`references/unix-hardware-identifiers.md`'s golden-image section before HWID-locking it
the same way you'd lock a desktop app: a cloned image can hand the *identical* `machine-id`
to many "different" containers (one license silently working everywhere the image is
deployed), or a runtime that regenerates `machine-id` per start can make the *same*
logical deployment look like a new machine on every restart (one legitimate license
constantly failing its own HWID check). Neither is a bug in your Rust code — it's a
mismatch between what a HWID assumes ("one persistent physical/OS identity") and what a
container actually has. The usual answer is a **separate license class** for
server/headless/CI deployments — floating seats, a subscription check against your
server, or a different binding key entirely (e.g. a Kubernetes namespace UID or a
customer account token) — rather than trying to force container identity into the same
HWID model built for desktop installs.

## Checklist

- Verify the Ed25519 signature over the full payload **before** trusting the `hwid` field
  inside it.
- Never accept an unsigned or client-supplied HWID as authoritative on its own — it only
  means anything once it's inside a payload your public key just verified.
- Give the matching logic tolerance (component-majority or a stored history), owned
  server-side, not an exact single-hash compare.
- Build the reactivation flow (self-serve + rate limit, plus a manual fallback) before
  launch, not after the first support ticket.
- Fail soft (grace period/degraded mode) on a first-seen mismatch rather than hard-locking
  immediately — most mismatches are legitimate hardware/OS drift, not piracy.
- Give headless/containerized/CI deployments their own licensing model instead of
  HWID-locking them.
