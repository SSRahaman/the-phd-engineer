# Worked example: decrypt a license, hold its secrets, check in, wipe on drop

This is a single, complete, compiled-and-run example combining all three
crates in the shape a real "local app validates a license and holds the
resulting secrets briefly" flow actually takes. It pairs naturally with the
`offline-licensing-ed25519-rust-lang` skill, which covers the Ed25519
signature-verification side of getting from an on-disk license file to
trusted bytes in the first place — this example picks up right after that
verification succeeds, at the point where you have decrypted, sensitive
license data to hold safely for a short time.

Verified: this exact code compiles with zero warnings and produces the
output shown, against `zeroize 1.9.0` + `secrecy 0.10.3` + `subtle 2.6.1` on
`rustc 1.97.1`, edition 2024.

## Cargo.toml

```toml
[package]
name = "license-secret-demo"
version = "0.1.0"
edition = "2024"

[dependencies]
zeroize = { version = "1.9", features = ["derive"] }
secrecy = "0.10"
subtle = "2.6"
```

## The full example

```rust
use secrecy::{ExposeSecret, ExposeSecretMut, SecretBox, SecretString};
use subtle::ConstantTimeEq;
use zeroize::{ZeroizeOnDrop, Zeroizing};

/// A decrypted license payload held only as long as needed to check it in.
/// `ZeroizeOnDrop` means the moment this value's scope ends -- return,
/// panic, or early `?` -- the raw bytes are wiped, no `Drop` impl to
/// hand-write. Its fields are already `zeroize`/`secrecy` types, so the
/// derive composes across them for free -- no `use zeroize::Zeroize` needed.
#[derive(ZeroizeOnDrop)]
struct DecryptedLicense {
    api_key: SecretString,
    seat_token: SecretBox<[u8; 32]>,
    #[zeroize(skip)]
    expires_unix: u64, // not a secret, don't pay to wipe it
}

fn decrypt_license_blob(ciphertext: &[u8]) -> DecryptedLicense {
    // Stand-in for real AEAD decryption (that's its own skill/topic) -- the
    // point here is the *shape*: build the secret straight into its
    // wrapper, never leave a decrypted copy sitting in a bare local any
    // longer than the few lines it takes to move it into a SecretBox.
    let mut key_buf = Zeroizing::new(vec![0u8; 32]);
    for (i, b) in key_buf.iter_mut().enumerate() {
        *b = ciphertext.get(i).copied().unwrap_or(0) ^ 0xAA;
    }

    let seat_token = SecretBox::init_with(|| {
        let mut t = [0u8; 32];
        t.copy_from_slice(&key_buf[..32]);
        t
    });

    DecryptedLicense {
        api_key: SecretString::from(format!("sk_live_{}", hex_first_bytes(&key_buf))),
        seat_token,
        expires_unix: 1_800_000_000,
    }
    // `key_buf` (Zeroizing<Vec<u8>>) drops here and wipes itself -- the
    // plaintext scratch buffer never outlives this function.
}

fn hex_first_bytes(bytes: &[u8]) -> String {
    bytes.iter().take(4).map(|b| format!("{b:02x}")).collect()
}

/// Verifying a license's MAC/signature must never use `==` -- that leaks
/// which byte first differed through branch timing. `ct_eq` compares the
/// whole buffer in fixed time regardless of where (or whether) it diverges.
fn checkin_signature_matches(expected: &[u8; 32], candidate: &[u8; 32]) -> bool {
    expected.ct_eq(candidate).into()
}

fn main() {
    let fake_ciphertext = [0x11u8; 40];
    let mut license = decrypt_license_blob(&fake_ciphertext);

    // Debug/logging is safe by default -- neither field can print its
    // contents even if this whole struct derived Debug and got logged by
    // some framework code that doesn't know it's holding a secret.
    println!("api_key (redacted): {:?}", license.api_key);
    println!("seat_token (redacted): {:?}", license.seat_token);
    println!("expires_unix: {}", license.expires_unix);

    // Access requires an explicit, auditable expose_secret() call.
    println!(
        "api_key exposed, first 8 chars: {}",
        &license.api_key.expose_secret()[..8]
    );

    let expected_sig = *license.seat_token.expose_secret();
    let presented_sig = expected_sig; // pretend this arrived over the wire
    println!(
        "signature check (equal case): {}",
        checkin_signature_matches(&expected_sig, &presented_sig)
    );
    let mut tampered = expected_sig;
    tampered[31] ^= 0x01;
    println!(
        "signature check (tampered case): {}",
        checkin_signature_matches(&expected_sig, &tampered)
    );

    // ExposeSecretMut: rotate the seat token in place without ever
    // materializing it as a bare, unwrapped [u8; 32] local.
    license.seat_token.expose_secret_mut()[0] ^= 0xFF;
    println!(
        "seat_token after in-place rotation, first byte: {}",
        license.seat_token.expose_secret()[0]
    );

    println!("about to drop `license` -- ZeroizeOnDrop wipes it now");
    drop(license); // explicit early wipe -- don't wait for end of main()
    println!("done");
}
```

## Verified output

```text
api_key (redacted): SecretBox<str>([REDACTED])
seat_token (redacted): SecretBox<[u8; 32]>([REDACTED])
expires_unix: 1800000000
api_key exposed, first 8 chars: sk_live_
signature check (equal case): true
signature check (tampered case): false
seat_token after in-place rotation, first byte: 68
about to drop `license` -- ZeroizeOnDrop wipes it now
done
```

## What this example demonstrates, line by line

- **Building the secret directly into its wrapper** (`SecretBox::init_with`,
  `SecretString::from(format!(...))`) rather than assembling it in a plain
  local first and wrapping it afterward — every intermediate step is
  wrapped or `Zeroizing`, so there's no window where a fully-formed
  plaintext secret sits in an unprotected `String`/`Vec`.
- **`#[zeroize(skip)]` on `expires_unix`** — a timestamp isn't a secret;
  wiping it would just be wasted work and, if you ever needed the value for
  logging/diagnostics after the struct is otherwise consumed, actively
  unhelpful.
- **`ZeroizeOnDrop` composing across `secrecy` types for free** — you don't
  need to hand-write a `Drop` for `DecryptedLicense` or separately zeroize
  each field; both `SecretString` and `SecretBox<[u8; 32]>` already
  implement `ZeroizeOnDrop` themselves; the derive on the outer struct wires
  that up.
- **Redacted `Debug` working even though the fields hold real secrets** —
  the two `println!("{:?}", ...)` calls prove neither field's contents leak
  through formatting, which is exactly the guarantee you want if this struct
  (or a struct containing it) ever ends up behind a `tracing`/`log` call
  somewhere in a larger codebase you don't fully control.
- **`ct_eq` used for the actual signature/MAC check, `==` never used on
  secret bytes at all** — the "tampered" case flips exactly one bit and
  still gets checked in the same, fixed amount of work as the "equal" case;
  nothing about *how much of the buffer matched* is observable from the
  outside.
- **`ExposeSecretMut` for in-place rotation** — the seat token is mutated
  without ever being copied out into a bare, untracked `[u8; 32]` local.
- **An explicit early `drop(license)`** rather than letting it fall off the
  end of `main` — in a real program, wipe a secret as soon as its job is
  done (right after check-in succeeds), not "whenever the enclosing function
  eventually returns." The longer a secret's `ZeroizeOnDrop` value stays
  alive, the longer it's exposed to every other risk in
  `references/threat-model-cold-boot-coredumps-and-limits.md`.

## A note on testing this kind of code

You generally cannot assert "the memory really is zero after drop" from
safe Rust — once a value is dropped, reading its former memory location is
undefined behavior, not a legitimate test. What you *can* and should test:

- **Behavioral correctness**: does `checkin_signature_matches` return
  `true`/`false` for the right inputs (as the tampered-case assertion above
  does implicitly via its printed output)? Cover the "one bit flipped,"
  "completely different," and "zero-length"/edge-case inputs.
- **That secrets don't appear in `Debug` output**: `format!("{:?}", value)`
  the type containing your secret in a unit test and assert the resulting
  string does **not** contain the plaintext — this catches the "someone
  added a field and derived `Debug` on the wrapper without thinking about
  it" regression class directly.
- **That construction never routes through a bare intermediate**: this is
  a code-review property more than a unit-testable one — grep for
  `expose_secret()` call sites and confirm each one's result has a short,
  auditable lifetime, as covered in `references/secrecy-secret-types.md`.

If you need to verify the *zeroing itself* actually happens at the assembly
level (rather than trusting the crate's own guarantees, which this skill's
other references already verified independently), that's a `--release` +
disassembly exercise like the one cited in
`references/dead-store-elimination-and-manual-zeroing.md` — appropriate for
auditing the crate once, not something to re-derive per project.
