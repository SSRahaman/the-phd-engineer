# Composing hardware binding into the license

Signature verification proves a license file is authentic and unmodified.
It says nothing about whether the machine running it is the machine it was
issued for — a validly-signed license file is, by itself, just as valid
copied onto a stranger's computer. Preventing that is a *different*
mechanism, layered on top: binding the payload to a Hardware ID (HWID) this
skill embeds and checks, but does not compute.

## Division of responsibility

**Computing a stable, reproducible HWID is out of scope here and belongs to
`hardware-fingerprinting-rust-lang`.** That skill covers the actual
per-OS sourcing of stable identifiers — the Windows registry `MachineGuid`
and SMBIOS/motherboard UUID, Linux's `/etc/machine-id`, macOS's
`IOPlatformUUID` via `gethostuuid(3)`, the `machine-uid`/`hardware-id`/`mid`
crates, why MAC addresses are a spoofable anti-pattern, and hashing the
result with SHA-256. This reference covers the other half: what the license
payload and verification flow around that HWID look like, and the
trade-offs of binding a license to one machine at all.

The composition contract between the two skills is a single string:

```rust
// from hardware-fingerprinting-rust-lang, conceptually:
let local_hardware_id: String = compute_hardware_id(); // e.g. sha256 hex string

// this skill: embed it at issuance, check it at verification
```

## Embedding at issuance

The customer's HWID has to reach the vendor *before* the license can be
signed — there's no way around this in a fully offline model, since the
vendor can't query the customer's machine directly. In practice this means
one of:

- A small "activation" utility the customer runs once, which computes the
  local HWID (via `hardware-fingerprinting-rust-lang`'s techniques) and
  displays it, or copies it to the clipboard, for the customer to paste into
  your purchase/licensing portal.
- The product binary itself computing its own HWID on first run and
  including it in a support/activation request (e.g. an email, or a form
  submission if you have *any* network step in the purchase flow, even if
  the product runs fully offline afterward).

Either way, the vendor-side issuance code from
`references/license-payload-design-and-signing.md` just needs that string
as an input to `LicensePayload`:

```rust
let payload = LicensePayload {
    // ...
    hardware_id: hardware_id_from_customer, // exactly what their machine will recompute
    // ...
};
```

## Checking at verification

Already part of the `verify_license` function from
`references/client-verification-and-tamper-resistance.md` — shown here in
isolation for clarity:

```rust
if payload.hardware_id != local_hardware_id {
    return Err(LicenseError::HardwareMismatch {
        expected: payload.hardware_id.clone(),
        actual: local_hardware_id.to_string(),
    });
}
```

This check runs **after** `verify_strict` succeeds, never before — an
unverified payload's `hardware_id` field isn't trustworthy input to compare
against anything. This was exercised in `license-core`'s test suite:

```rust
#[test]
fn hardware_mismatch_is_rejected() {
    let (sk, vk) = test_keypair();
    let payload = test_payload("hw-abc", None);
    let file = issue_license(&sk, &payload).unwrap();
    let err = verify_license(&vk, &file, 1_500, "hw-XYZ").unwrap_err();
    assert!(matches!(err, LicenseError::HardwareMismatch { .. }));
}
```

which passes (`test tests::hardware_mismatch_is_rejected ... ok`) precisely
because `"hw-abc" != "hw-XYZ"` — a plain string comparison, deliberately.
There's no cryptography *in* this specific check; the cryptography already
happened one line above, guaranteeing that the `hardware_id` you're
comparing against is exactly what the vendor actually signed.

## Exact-match binding is brittle — plan for it explicitly

A single combined hash checked with `==` is simple and works, but it fails
closed on any change to the inputs that produced it — including entirely
legitimate ones: a RAM upgrade, a motherboard replaced under warranty, a
driver update that changes a queried identifier, docking or undocking a
laptop if any dock-specific ID leaked into the hash. None of these are the
user trying to pirate anything, but a naive exact-match check can't tell the
difference. Three ways to handle this, in increasing complexity:

1. **Accept the risk, provide a human support path.** By far the most common
   real-world answer: exact-match on a small number of genuinely stable
   identifiers (which `hardware-fingerprinting-rust-lang` covers choosing
   correctly), and when a legitimate customer's hardware changes enough to
   break the match, they email support and you reissue. Simple, and the
   failure mode is a support ticket, not a silent unauthorized copy.
2. **N-of-M component matching.** Instead of hashing several identifiers
   together into one opaque value, hash them *separately*, embed all of
   them in the payload, and require most (not all) to still match at
   verification time — e.g. 2-of-3. This tolerates a single component
   changing (one upgraded part) while still rejecting a license used on a
   machine that shares none of the original identifiers. More payload
   fields and more verification logic for meaningfully better tolerance;
   worth it for higher-value products, probably not for a $20 utility.
3. **Self-service re-host, rate-limited.** Let the product binary itself
   offer a "deactivate this machine" flow that, if network-reachable,
   informs the vendor's backend so the *next* activation on new hardware is
   pre-approved without a manual support interaction. This reintroduces a
   network dependency for the re-host path specifically, while keeping
   normal day-to-day use fully offline — a reasonable middle ground many
   commercial offline-licensed products land on.

Whichever you choose, **never let the binary itself be the final word on
"this customer is definitely trying to pirate this."** A mismatch means
"this exact license doesn't verify for this exact machine" — full stop. Any
consequence more severe than "refuse to run, direct the user to support" is
a business decision, not something the cryptography is telling you.

## Re-hosting has the same residual-trust limitation as key rotation

Because this is a purely offline system, "reissuing" a license after a
hardware change means signing a brand-new `LicenseFile` with the new
`hardware_id` — the *old* one remains exactly as validly signed as it ever
was; there is no mechanism to revoke it (see the mental model in `SKILL.md`).
This is not a flaw specific to hardware binding, it's the same fundamental
limitation as private-key compromise in
`references/keypair-generation-and-key-management.md` — offline crypto can
prove authenticity, never absence-of-a-prior-copy. Mitigate the same way:
keep a vendor-side record of every `license_id` you've issued per
`customer_id`, so *support* can notice "this customer has requested five
re-hosts this month" and apply whatever policy you want — a check that,
notably, cannot live in the product binary at all, since the binary has no
way to know what other licenses exist.

## Gotchas

- **Don't hash a MAC address into the HWID.** It's trivially spoofable from
  userspace on every major OS and changes on common events (VPN connect,
  USB ethernet dongle swap) that have nothing to do with piracy — see
  `hardware-fingerprinting-rust-lang` for which identifiers are actually
  appropriate.
- **Test the mismatch path, not just the happy path.** It's easy to build
  and test "license verifies on my dev machine" and never actually exercise
  what a customer sees when the check legitimately fails — make sure the
  error message (`HardwareMismatch`'s `Display`) is something a non-technical
  user can act on ("contact support to transfer your license"), not a raw
  hash printed to a terminal they may not have.
- **Hashing is one-way, which is a feature you'll want later.** Because
  `hardware_id` in the payload is already a hash (per
  `hardware-fingerprinting-rust-lang`'s approach), you can safely log or
  display it for support purposes without exposing raw hardware identifiers
  — worth confirming that's actually how you've wired it up before treating
  it as safe to include in a support ticket.
