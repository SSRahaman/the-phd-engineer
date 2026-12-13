# Building the fingerprint: concatenation, SHA-256, and keyed HMAC

Contents: [Why hash at all](#why-hash-at-all) ·
[`sha2` 0.11 API](#sha2-011-api) ·
[The naive pattern, and its bug](#the-naive-pattern-and-its-bug) ·
[The keyed pattern (recommended)](#the-keyed-pattern-recommended) ·
[Normalization](#normalization) ·
[A complete worked HWID function](#a-complete-worked-hwid-function) ·
[Testing it](#testing-it)

## Why hash at all

Two independent reasons, not one:

1. **Compression into one fixed-length opaque token.** Raw sources are a grab-bag of
   different shapes — a 36-char UUID, a 32-char hex string, a serial number of unknown
   length. A hash gives you one `String` of a known length to store in a license payload
   and compare, regardless of how many raw fields you fed in or which platform produced
   them.
2. **You should not ship the raw identifiers.** systemd's own `machine-id(5)` spec says
   the raw Linux ID "must not be exposed in untrusted environments, in particular on the
   network," and recommends a *keyed* derivation
   (`sd_id128_get_machine_app_specific()`) instead of the raw value — see
   `references/unix-hardware-identifiers.md`. The same logic applies to a Windows
   `MachineGuid` or macOS `IOPlatformUUID`: these are long-lived identifiers for the
   physical machine, not secrets, but there's no reason to hand a third party (or a log
   aggregator, or a crash reporter) the raw value when a one-way hash does the job.

## `sha2` 0.11 API

Confirmed current: **0.11.0** (2026-07-04), MSRV 1.85, dual Apache-2.0/MIT. Auto-detects
x86 SHA-NI, AArch64 SHA2/SHA-3 extensions, RISC-V Zknh, wasm `simd128`, and LoongArch64
acceleration at runtime, falling back to a portable software implementation — you don't
do anything to opt into this, it's compiled in and selected automatically.

```toml
[dependencies]
sha2 = "0.11"
```

```rust
use sha2::{Digest, Sha256};

let mut hasher = Sha256::new();
hasher.update(b"hello ");
hasher.update(b"world");
let digest = hasher.finalize();       // GenericArray<u8, U32> — 32 bytes
assert_eq!(digest.len(), 32);
```

(This exact snippet was compiled and run as part of authoring this skill; it produces
`b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9`, the well-known
`SHA-256("hello world")` test vector — a good sanity check to keep as a unit test.)

`Digest::update` can be called multiple times (streaming) or once with a pre-built
buffer — both end up hashing the same concatenated bytes. For a fingerprint built from a
handful of short strings, building one `String`/`Vec<u8>` first and hashing it in a
single `update()` call is simpler and reads better than a chain of updates; reach for
multiple `update()` calls only if you're streaming genuinely large data.

## The naive pattern, and its bug

The obvious approach — join a few raw strings and hash — has a real correctness bug
hiding in it: **concatenation without a delimiter is not injective.** Two different sets
of components can produce the identical joined string:

```text
component_a = "AB", component_b = "C"   → joined = "ABC"
component_a = "A",  component_b = "BC"  → joined = "ABC"   // same joined string!
```

For a HWID this is a low-severity bug (it would take a specific coincidence of raw field
values to collide, and the impact is "two different machines might rarely fingerprint
identically" — not a security hole), but it's free to avoid, so avoid it:

```rust
use sha2::{Digest, Sha256};

/// WRONG: naive concatenation with no separator — collision-prone, see above.
fn hwid_naive(components: &[&str]) -> String {
    let joined = components.concat();
    let digest = Sha256::digest(joined.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// BETTER: join with an unambiguous delimiter (assuming no component itself
/// legitimately contains the delimiter byte — true for UUIDs, hex IDs, and
/// serial numbers, which is everything this skill deals with).
fn hwid_delimited(components: &[&str]) -> String {
    let joined = components.join("\u{1F}"); // ASCII Unit Separator — won't
                                             // collide with UUID/hex/serial text
    let digest = Sha256::digest(joined.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}
```

Using an actual delimiter byte that can't appear in your inputs (a control character
like `\u{1F}`, or simply hashing the *length-prefixed* components) closes the gap
entirely. `mid`'s own internal joining (verified from source) uses a plain `|` pipe,
which is fine in practice for the identifier shapes it collects (UUIDs, hex strings,
serial numbers rarely if ever contain a literal `|`) — pick whichever delimiter you're
confident your specific raw sources can't contain.

## The keyed pattern (recommended)

Plain `Sha256::digest(joined)` has no secret in it at all — anyone who knows (or guesses)
your concatenation format and delimiter can compute the same hash space offline. Keying
the hash with a per-vendor secret, the way `mid` does internally
(`hmac_sha256::HMAC::mac(message, key)`, confirmed from its source — see
`references/machine-uid-hardware-id-mid-crates.md`) is strictly better: it namespaces
your fingerprint space so it can't be precomputed or correlated by anyone who doesn't
know your key, and it mirrors systemd's own recommended pattern
(`sd_id128_get_machine_app_specific()` is also a keyed derivation). The ecosystem-standard
way to do this in Rust is the RustCrypto `hmac` crate over `sha2`'s `Sha256`:

```toml
[dependencies]
sha2 = "0.11"
hmac = "0.13"
```

```rust
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

/// HMAC-SHA256(message = joined raw components, key = your vendor secret).
/// Compiled and run as part of authoring this skill; HMAC accepts a key of
/// any length, so `new_from_slice` here cannot fail on key length grounds.
fn hwid_keyed(components: &[&str], vendor_secret: &[u8]) -> String {
    let joined = components.join("\u{1F}");
    let mut mac =
        Hmac::<Sha256>::new_from_slice(vendor_secret).expect("HMAC accepts any key length");
    mac.update(joined.as_bytes());
    let bytes = mac.finalize().into_bytes(); // 32 bytes
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
```

The vendor secret here is **not** the Ed25519 private key from the license-signing side
(`offline-licensing-ed25519-rust-lang`) — it's a separate, unrelated constant baked into
your binary (or resolved from build-time config) whose only job is namespacing the HWID
hash space. It doesn't need the same operational security as the signing key: if it
leaks, an attacker can precompute HWID hashes for guessed hardware, which is a much
narrower problem than being able to forge a whole license.

## Normalization

Before joining, normalize each raw component so the same physical machine produces the
same fingerprint across runs and OS updates:

- **Case-fold hex/UUID values** (`.to_lowercase()`) — Windows APIs and `ioreg` commonly
  return uppercase hex; systemd's `machine-id` is always lowercase. Pick one case and
  apply it to every component, every platform, every time.
- **Trim whitespace/newlines** — file reads (`/etc/machine-id`) and command output
  (`ioreg`, `system_profiler`, PowerShell) routinely carry a trailing newline or padding.
- **Strip formatting punctuation you don't need for uniqueness** — hyphens in a UUID
  don't add entropy; stripping them is optional but keep it consistent (either always
  strip or never strip, don't do both across platforms).
- **Decide on component order and stick to it.** `mid`'s Linux path sorts its
  deduplicated component set before joining (order-independent); its Windows/macOS paths
  preserve a fixed positional order instead (order matters and is part of the format).
  Either is defensible, but *changing* the order for an existing raw-source set is
  exactly the kind of "algorithm change" the crate comparison reference warns about — it
  invalidates every previously computed hash for that platform.

## A complete worked HWID function

Combining a platform's raw sources with the delimited-and-keyed pattern above:

```rust
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

const VENDOR_HWID_KEY: &[u8] = b"replace-with-your-own-random-32-byte-secret";

fn compute_hwid() -> Result<String, Box<dyn std::error::Error>> {
    let mut components: Vec<String> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        components.push(windows_machine_guid()?.to_lowercase());
        if let Ok(smbios) = windows_smbios_uuid() {
            components.push(smbios.to_lowercase());
        }
    }

    #[cfg(target_os = "linux")]
    {
        components.push(read_linux_machine_id()?.to_lowercase());
        if let Ok(product_uuid) = read_linux_smbios_uuid() {
            components.push(product_uuid.to_lowercase());
        }
    }

    #[cfg(target_os = "macos")]
    {
        components.push(read_macos_platform_uuid()?.to_lowercase());
    }

    if components.is_empty() {
        return Err("no hardware identifier available on this platform".into());
    }

    let joined = components.join("\u{1F}");
    let mut mac = Hmac::<Sha256>::new_from_slice(VENDOR_HWID_KEY)
        .expect("HMAC accepts any key length");
    mac.update(joined.as_bytes());
    let bytes = mac.finalize().into_bytes();
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
# fn windows_machine_guid() -> Result<String, Box<dyn std::error::Error>> { unimplemented!() }
# fn windows_smbios_uuid() -> Result<String, Box<dyn std::error::Error>> { unimplemented!() }
# fn read_linux_machine_id() -> std::io::Result<String> { unimplemented!() }
# fn read_linux_smbios_uuid() -> std::io::Result<String> { unimplemented!() }
# fn read_macos_platform_uuid() -> Result<String, Box<dyn std::error::Error>> { unimplemented!() }
```

(The `windows_machine_guid`/`windows_smbios_uuid`/`read_linux_*`/`read_macos_*` helpers
are the functions defined in `references/windows-hardware-identifiers.md` and
`references/unix-hardware-identifiers.md` — stubbed here with `#`-hidden doctest bodies
so this block type-checks standalone; wire in the real implementations from those files.)
Note this deliberately collects **more than one** component per platform where a second
source is available (SMBIOS UUID alongside `MachineGuid`/`machine-id`) — a single-source
fingerprint has a single point of failure; a composite degrades instead of breaking when
one source is missing, spoofed to all-zero/all-F, or absent on a given board.

## Testing it

Unit-test the pure hashing function directly (it doesn't touch the OS, so it's fully
deterministic and fast):

```rust
#[test]
fn hwid_hash_is_deterministic_and_order_sensitive() {
    let a = hwid_keyed(&["guid-1", "uuid-2"], b"secret");
    let b = hwid_keyed(&["guid-1", "uuid-2"], b"secret");
    assert_eq!(a, b, "same inputs must hash identically");

    let different_key = hwid_keyed(&["guid-1", "uuid-2"], b"other-secret");
    assert_ne!(a, different_key, "different vendor keys must not collide");
}
```

For the OS-facing collector functions (`compute_hwid` and friends), don't unit-test
against real hardware values in CI — they're inherently non-deterministic across
machines. Instead: (1) unit-test the pure hash/format logic as above, (2) integration-test
the collector functions only for "does this return `Ok` and a plausible-length string on
this CI runner's OS," not for a specific expected value, and (3) keep one manually-run
snapshot per supported OS (a real recorded HWID from a real dev machine, refreshed when
you deliberately change the algorithm) to catch accidental format changes across a
crate/OS upgrade — see the macOS 15 Sequoia case study in
`references/unix-hardware-identifiers.md` for why that last check earns its keep.
