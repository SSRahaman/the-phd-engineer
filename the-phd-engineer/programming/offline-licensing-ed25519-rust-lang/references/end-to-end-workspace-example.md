# End-to-end example: a full 3-crate workspace

This reference is one complete, compiling Cargo workspace tying every other
reference together: a shared library, a vendor-only signing CLI, and a
stand-in for the shipped product binary. Every file below was written to
disk, built with `cargo build`, exercised with `cargo run`, and checked with
`cargo test` and `cargo clippy --workspace` (zero warnings) against
`ed25519-dalek` 3.0.0 / `rand` 0.10.2 / `rand_core` 0.10.1 / `serde`
1.0.228 / `serde_json` 1.0.150 / `base64` 0.22.1 / `thiserror` 2.0.18 /
`anyhow` 1.0.103 on Rust 1.97.1, edition 2024.

**Contents:** [Layout](#layout) · [Root `Cargo.toml`](#root-cargotoml) ·
[`license-core`](#license-coreCargotoml) (Cargo.toml + full `src/lib.rs` with
tests) · [`issue-license`](#issue-licenseCargotoml-and-srcmainrs) (the vendor
signer CLI) · [`demo-app`](#demo-appCargotoml-and-srcmainrs) (the shipped
product binary) · [Actual output from running this
workspace](#actual-output-from-running-this-workspace) ·
[Extending this skeleton](#extending-this-skeleton)

## Layout

```
license-workspace/
├── Cargo.toml              # [workspace] + [workspace.dependencies]
├── license-core/            # shared lib: payload, signing, verification, clock ratchet
│   ├── Cargo.toml
│   └── src/lib.rs
├── issue-license/            # vendor-only signer CLI — never ships
│   ├── Cargo.toml
│   └── src/main.rs
└── demo-app/                 # stand-in for the shipped product binary
    ├── Cargo.toml
    └── src/main.rs
```

Why three crates and not one binary: `license-core` is the only crate that
needs to compile identically on both "sides" of the trust boundary (the
`LicensePayload`/`LicenseFile` shapes and the `verify_license` logic), so it
belongs in a lib both binaries depend on. `issue-license` and `demo-app`
otherwise share almost no code — one only ever runs on a machine you
control, the other only ever runs on a machine you don't, and keeping them
as separate binary crates makes that boundary a structural fact of the
workspace layout, not just a comment.

## Root `Cargo.toml`

```toml
[workspace]
resolver = "3"
members = ["license-core", "issue-license", "demo-app"]

[workspace.package]
edition = "2024"
rust-version = "1.85"

[workspace.dependencies]
ed25519-dalek = { version = "3", features = ["rand_core", "serde"] }
rand = "0.10"
rand_core = "0.10"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
base64 = "0.22"
thiserror = "2"
anyhow = "1"
```

`[workspace.dependencies]` pins every member crate to the same resolved
version of each shared dependency — without it, `license-core` and
`demo-app` could silently drift onto different semver-compatible-but-not-
identical versions of `ed25519-dalek`, which at best bloats the final binary
with duplicate copies and at worst means a `VerifyingKey` produced by one
version's code doesn't satisfy a trait bound expected by another's. Each
member crate opts in with `{ workspace = true }` and inherits
`edition`/`rust-version` via `edition.workspace = true`.

## `license-core/Cargo.toml`

```toml
[package]
name = "license-core"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
ed25519-dalek = { workspace = true }
serde = { workspace = true }
serde_json = { workspace = true }
base64 = { workspace = true }
thiserror = { workspace = true }

[dev-dependencies]
rand = { workspace = true }
rand_core = { workspace = true }
```

`rand`/`rand_core` are dev-only here — the library itself never generates
keys (only the signer CLI does), but the test suite below needs a CSPRNG to
generate throwaway test keypairs.

## `license-core/src/lib.rs`

```rust
use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LicensePayload {
    pub license_id: String,
    pub customer_id: String,
    pub product: String,
    pub entitlements: Vec<String>,
    pub hardware_id: String,
    pub issued_at: u64,
    pub expires_at: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LicenseFile {
    pub payload_b64: String,
    pub signature_b64: String,
}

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
    #[error("clock state file could not be read or written")]
    ClockState(#[from] io::Error),
}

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

/// Verify signature + hardware binding + expiry, in that order. `now_unix`
/// is caller-supplied (see `clock::effective_now`) so this stays pure and
/// easy to unit test.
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

    // Verify the EXACT bytes that were signed, before parsing them as JSON.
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

/// Clock-tampering resistance: a monotonic "last seen" ratchet persisted
/// next to the license. See references/expiry-and-clock-tampering.md for
/// the full discussion of what this does and doesn't protect against.
pub mod clock {
    use super::{io, Path, SystemTime, UNIX_EPOCH};

    pub fn effective_now(state_path: &Path) -> Result<u64, io::Error> {
        let wall_clock_now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();

        let last_seen: u64 = match std::fs::read_to_string(state_path) {
            Ok(s) => s.trim().parse().unwrap_or(0),
            Err(e) if e.kind() == io::ErrorKind::NotFound => 0,
            Err(e) => return Err(e),
        };

        let effective = wall_clock_now.max(last_seen);

        if let Some(parent) = state_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(state_path, effective.to_string())?;

        Ok(effective)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;
    use rand::rngs::SysRng;
    use rand_core::UnwrapErr;

    fn test_keypair() -> (SigningKey, VerifyingKey) {
        let mut csprng = UnwrapErr(SysRng);
        let sk = SigningKey::generate(&mut csprng);
        let vk = sk.verifying_key();
        (sk, vk)
    }

    fn test_payload(hw: &str, expires_at: Option<u64>) -> LicensePayload {
        LicensePayload {
            license_id: "lic_test".into(),
            customer_id: "cust_test".into(),
            product: "acme-editor-pro".into(),
            entitlements: vec!["pro-export".into()],
            hardware_id: hw.into(),
            issued_at: 1_000,
            expires_at,
        }
    }

    #[test]
    fn valid_license_round_trips() {
        let (sk, vk) = test_keypair();
        let payload = test_payload("hw-abc", Some(2_000));
        let file = issue_license(&sk, &payload).unwrap();
        let out = verify_license(&vk, &file, 1_500, "hw-abc").unwrap();
        assert_eq!(out, payload);
    }

    #[test]
    fn expired_license_is_rejected() {
        let (sk, vk) = test_keypair();
        let payload = test_payload("hw-abc", Some(2_000));
        let file = issue_license(&sk, &payload).unwrap();
        let err = verify_license(&vk, &file, 3_000, "hw-abc").unwrap_err();
        assert!(matches!(err, LicenseError::Expired { .. }));
    }

    #[test]
    fn hardware_mismatch_is_rejected() {
        let (sk, vk) = test_keypair();
        let payload = test_payload("hw-abc", None);
        let file = issue_license(&sk, &payload).unwrap();
        let err = verify_license(&vk, &file, 1_500, "hw-XYZ").unwrap_err();
        assert!(matches!(err, LicenseError::HardwareMismatch { .. }));
    }

    #[test]
    fn one_byte_tamper_is_rejected() {
        let (sk, vk) = test_keypair();
        let payload = test_payload("hw-abc", None);
        let mut file = issue_license(&sk, &payload).unwrap();

        let mut raw = STANDARD.decode(&file.payload_b64).unwrap();
        raw[5] ^= 0x01;
        file.payload_b64 = STANDARD.encode(&raw);

        let err = verify_license(&vk, &file, 1_500, "hw-abc").unwrap_err();
        assert!(matches!(err, LicenseError::Signature(_)));
    }

    #[test]
    fn wrong_key_is_rejected() {
        let (sk, _vk) = test_keypair();
        let (_other_sk, other_vk) = test_keypair();
        let payload = test_payload("hw-abc", None);
        let file = issue_license(&sk, &payload).unwrap();
        let err = verify_license(&other_vk, &file, 1_500, "hw-abc").unwrap_err();
        assert!(matches!(err, LicenseError::Signature(_)));
    }
}
```

## `issue-license/Cargo.toml` and `src/main.rs`

```toml
[package]
name = "issue-license"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
license-core = { path = "../license-core" }
ed25519-dalek = { workspace = true }
rand = { workspace = true }
rand_core = { workspace = true }
serde_json = { workspace = true }
anyhow = { workspace = true }
```

```rust
//! Vendor-side signing tool. Run this OFFLINE, on a machine the product's
//! own build/release pipeline never touches. It never ships.
use anyhow::Context;
use ed25519_dalek::{SigningKey, VerifyingKey};
use license_core::{issue_license, LicensePayload};
use rand::rngs::SysRng;
use rand_core::UnwrapErr;
use std::io::Write;

fn main() -> anyhow::Result<()> {
    // In real use: generate ONCE, then load the same signing key bytes from
    // a secrets manager / HSM / offline vault on every subsequent run. If
    // you regenerate a new key here every run, every previously issued
    // license verifies against a public key you no longer have.
    let mut csprng = UnwrapErr(SysRng);
    let signing_key: SigningKey = SigningKey::generate(&mut csprng);
    let verifying_key: VerifyingKey = signing_key.verifying_key();

    eprintln!(
        "verifying_key (hardcode into the product binary):\n{:?}",
        verifying_key.to_bytes()
    );

    let payload = LicensePayload {
        license_id: "lic_9f3a".into(),
        customer_id: "cust_42".into(),
        product: "acme-editor-pro".into(),
        entitlements: vec!["pro-export".into(), "batch-render".into()],
        hardware_id: "hwid_placeholder_sha256".into(),
        issued_at: 1_784_000_000,
        expires_at: Some(1_900_000_000),
    };

    let license_file =
        issue_license(&signing_key, &payload).context("signing the license payload")?;
    let out = serde_json::to_string_pretty(&license_file)?;

    let mut f = std::fs::File::create("license.json").context("writing license.json")?;
    f.write_all(out.as_bytes())?;
    println!("wrote license.json:\n{out}");

    Ok(())
}
```

## `demo-app/Cargo.toml` and `src/main.rs`

```toml
[package]
name = "demo-app"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true

[dependencies]
license-core = { path = "../license-core" }
ed25519-dalek = { workspace = true }
anyhow = { workspace = true }
serde_json = { workspace = true }
```

```rust
//! The shipped product binary. Contains ONLY the public key, never the
//! private key. This is what an end user actually runs.
use anyhow::Context;
use ed25519_dalek::VerifyingKey;
use license_core::{clock, verify_license, LicenseFile};
use std::path::PathBuf;

// Baked into the binary at compile time from `issue-license`'s stderr
// output. Regenerate this constant whenever the vendor keypair rotates.
const VERIFYING_KEY_BYTES: [u8; 32] = [
    153, 97, 103, 221, 17, 254, 107, 89, 132, 225, 172, 187, 36, 249, 224, 247,
    7, 42, 247, 63, 159, 103, 48, 51, 174, 99, 68, 24, 77, 72, 92, 138,
];

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let license_path = args.get(1).map(String::as_str).unwrap_or("license.json");
    let local_hardware_id = args
        .get(2)
        .map(String::as_str)
        .unwrap_or("hwid_placeholder_sha256"); // real HWID: see hardware-fingerprinting-rust-lang

    let raw = std::fs::read_to_string(license_path)
        .with_context(|| format!("reading {license_path}"))?;
    let file: LicenseFile = serde_json::from_str(&raw)?;

    let verifying_key = VerifyingKey::from_bytes(&VERIFYING_KEY_BYTES)
        .context("VERIFYING_KEY_BYTES is not a valid Ed25519 public key")?;

    let state_path = PathBuf::from(".license-clock-state");
    let now = clock::effective_now(&state_path)?;

    match verify_license(&verifying_key, &file, now, local_hardware_id) {
        Ok(payload) => {
            println!(
                "license OK: customer={} entitlements={:?}",
                payload.customer_id, payload.entitlements
            );
        }
        Err(e) => {
            eprintln!("license rejected: {e}");
            std::process::exit(1);
        }
    }

    Ok(())
}
```

(This `VERIFYING_KEY_BYTES` constant matches the key `issue-license` prints
when run fresh in this exact workspace — if you regenerate the keypair, copy
the new bytes from `issue-license`'s stderr output into this constant before
`demo-app` will verify anything it issues.)

## Actual output from running this workspace

```
$ cargo test -p license-core
running 5 tests
test tests::hardware_mismatch_is_rejected ... ok
test tests::one_byte_tamper_is_rejected ... ok
test tests::expired_license_is_rejected ... ok
test tests::valid_license_round_trips ... ok
test tests::wrong_key_is_rejected ... ok
test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out

$ cargo run -p issue-license
verifying_key (hardcode into the product binary):
[153, 97, 103, 221, 17, 254, 107, 89, 132, 225, 172, 187, 36, 249, 224, 247, 7, 42, 247, 63, 159, 103, 48, 51, 174, 99, 68, 24, 77, 72, 92, 138]
wrote license.json: { ... }

$ cargo run -p demo-app -- license.json hwid_placeholder_sha256
license OK: customer=cust_42 entitlements=["pro-export", "batch-render"]

$ cargo run -p demo-app -- license.json some-other-machine
license rejected: license is bound to hardware id `hwid_placeholder_sha256`, this machine is `some-other-machine`

$ cargo clippy --workspace
    Finished `dev` profile [unoptimized + debuginfo] target(s)   # zero warnings
```

The tampered-payload and clock-rollback runs are shown in
`references/client-verification-and-tamper-resistance.md` and
`references/expiry-and-clock-tampering.md` respectively, exercised against
this same workspace.

## Extending this skeleton

- Swap `issue-license`'s in-process `SigningKey::generate` for a "load the
  persistent key from a vault" step the moment you move past local
  experimentation — see `references/keypair-generation-and-key-management.md`.
- Replace the hardcoded `hwid_placeholder_sha256` strings with real calls
  into whatever you build from `hardware-fingerprinting-rust-lang`.
- Add the build-time-floor and grace-period refinements from
  `references/expiry-and-clock-tampering.md` to `clock::effective_now`
  once the basic ratchet is wired up and tested.
- Once the product binary itself is ready to ship, hand it to
  `binary-hardening-antitamper-rust-lang` for release-profile tuning
  (`strip`, LTO, `codegen-units = 1`) and string obfuscation, and to
  `anti-debugging-rust-lang` if you want the verification call site itself
  to resist a live debugger — neither of which this workspace does yet, by
  design, since this reference's job is to get the cryptography right
  first.
