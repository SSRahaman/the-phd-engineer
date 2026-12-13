# Vendor keypair generation and private-key custody

All source referenced below is read directly from the real `ziglang/zig` `0.16.0`
git tag (`lib/std/crypto/25519/ed25519.zig`, `lib/std/Io.zig`,
`lib/std/Io/Threaded.zig`, `lib/std/process.zig`) — not inferred from memory or an
older tutorial.

## The four ways to get a `KeyPair`

`std.crypto.sign.Ed25519.KeyPair` is a plain struct:

```zig
pub const KeyPair = struct {
    public_key: PublicKey,   // 32 bytes
    secret_key: SecretKey,   // 64 bytes (32-byte seed || 32-byte public key)
    ...
};
```

There are exactly four ways to obtain one, and picking the right one matters:

| Function | Signature (0.16.0, verified) | When to use it |
|---|---|---|
| `KeyPair.generate` | `pub fn generate(io: std.Io) KeyPair` | **Once**, to create the vendor signing key. Cannot fail — note there's no `!` in the return type. |
| `KeyPair.generateDeterministic` | `pub fn generateDeterministic(seed: [32]u8) IdentityElementError!KeyPair` | Restoring a keypair from a stored 32-byte seed, or generating from an externally-sourced seed (e.g. a hardware RNG, an HSM, a paper backup you're re-typing). |
| `KeyPair.fromSecretKey` | `pub fn fromSecretKey(secret_key: SecretKey) (NonCanonicalError \|\| EncodingError \|\| IdentityElementError)!KeyPair` | Loading a keypair from a stored 64-byte `SecretKey` (seed + cached public key). |
| *(manual construction)* | — | Never. Both fields are validated on every legitimate construction path; don't hand-build a `KeyPair{ .public_key = ..., .secret_key = ... }` literal from untrusted bytes. |

`generateDeterministic` and `fromSecretKey` both funnel through the same SHA-512
derivation internally (RFC 8032 §5.1.5) — the difference is only whether you're
starting from a bare 32-byte seed or a 64-byte `SecretKey` that already carries a
cached copy of the derived public key.

## Getting an `Io` to call `generate`

This is the one genuinely new piece of ceremony in 0.16.0. `generate` needs
randomness, and 0.16.0 removed the global `std.crypto.random` singleton in favor
of routing all randomness through the caller-supplied `std.Io` — the same
interface that also carries the event loop, filesystem, and clock. There are two
correct ways to get one:

**1. The idiomatic way — accept `std.process.Init` in `main`.** As of 0.16.0,
`zig init` scaffolds programs as:

```zig
pub fn main(init: std.process.Init) !void {
    const io = init.io;   // std.Io, ready to use — no manual setup
    const gpa = init.gpa; // general-purpose allocator, leak-checked in Debug
    const arena = init.arena; // process-lifetime arena, cleaned on exit
    ...
}
```

`std.process.Init` is documented directly in `lib/std/process.zig` as "a
standard set of pre-initialized useful APIs for programs to take advantage
of... the type of the first parameter of the main function." For a small
offline signing CLI, this is all you need — the classic zero-argument
`pub fn main() !void` still compiles on 0.16.0, but you'd have to build your own
`Io` by hand to reach `generate`, which is strictly more code for no benefit in
an executable's `main`.

**2. The manual way — `std.Io.Threaded`, for library code, tests, or anywhere
you're not in `main`.** This is what `std.testing.io` itself constructs under
the hood (`lib/std/testing.zig`: `pub var io_instance: Io.Threaded = undefined;`):

```zig
var threaded: std.Io.Threaded = .init(allocator, .{});
defer threaded.deinit();
const io = threaded.io();
```

`Threaded.init` takes an `Allocator` (used only for its concurrent/async
machinery — `Allocator.failing` is valid here if you never call
`Io.concurrent`/`Io.async`) and an `InitOptions` struct where every field has a
sane default, so `.{}` is normally enough.

Either way, **`generate` is the only part of this skill's flow that needs `Io`.**
Client-side verification never constructs an `Io` at all — see
`references/client-verification-and-tamper-resistance.md`.

## Generating the vendor key, once

```zig
const std = @import("std");
const Ed25519 = std.crypto.sign.Ed25519;

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const gpa = init.gpa;

    const key_pair = Ed25519.KeyPair.generate(io);

    // The 32-byte seed is what you back up and reload from — see below for
    // why this is preferred over storing the full 64-byte secret_key.
    const seed = key_pair.secret_key.seed();
    const public_bytes = key_pair.public_key.toBytes();

    // Persist `seed` somewhere that is NOT the product repo: a password
    // manager, an encrypted file on an air-gapped machine, a hardware
    // token. This program prints hex only so you can see the shape —
    // treat the real output as highly sensitive.
    var seed_hex: [64]u8 = undefined;
    _ = std.fmt.bufPrint(&seed_hex, "{x}", .{seed}) catch unreachable;
    var pub_hex: [64]u8 = undefined;
    _ = std.fmt.bufPrint(&pub_hex, "{x}", .{public_bytes}) catch unreachable;

    var stdout_buf: [256]u8 = undefined;
    var stdout = std.Io.File.stdout().writer(io, &stdout_buf);
    try stdout.interface.print("secret seed (keep OFFLINE): {s}\n", .{seed_hex});
    try stdout.interface.print("public key  (embed in binary): {s}\n", .{pub_hex});
    try stdout.interface.flush();
    _ = gpa;
}
```

Run this **once**, on a machine that never touches the internet again if you can
manage it, and treat its output like a root CA private key — because
functionally, for your product line, that's exactly what it is.

## Seed vs. full secret key: what to persist

Zig's own doc comment on `KeyPair.fromSecretKey` states the recommendation
directly: *"with EdDSA, storing the seed, and recovering the key pair from it
is recommended over storing the entire secret key."* Concretely:

- `key_pair.secret_key.seed() [32]u8` — the minimal, canonical secret. Store
  this. To reload: `Ed25519.KeyPair.generateDeterministic(seed)`.
- `key_pair.secret_key.toBytes() [64]u8` — seed plus a *cached copy* of the
  derived public key, purely as a performance shortcut so `fromSecretKey`
  doesn't have to re-derive it. Storing this instead of the seed isn't wrong,
  but it's 32 redundant bytes of attack surface and one more format to keep
  consistent; prefer the seed.

If you do load from a full `SecretKey`, `fromSecretKey` has a nice built-in
safety net: under `std.debug.runtime_safety` (i.e. `Debug`/`ReleaseSafe`, not
`ReleaseFast`/`ReleaseSmall`) it **recomputes** the key pair from the embedded
seed and compares the recomputed public key against the one cached in the
`SecretKey` bytes, returning `error.NonCanonical` on mismatch. That catches a
corrupted or hand-edited secret-key file before you ever sign anything with it
— one more reason to run your signing tool in `ReleaseSafe`, never
`ReleaseFast`. See `build-modes-zig-lang` for what that trade-off costs you (it
costs nothing meaningful here: the signing tool runs once per license, not in a
hot loop).

## Custody discipline

- **The signing tool is a separate program from the product.** Nothing in
  `issue-license`'s dependency graph should ever be linked into the shipped
  binary. If they share code (e.g. the `LicensePayload` struct), share it via a
  `license_core` module that itself never imports or embeds the secret key —
  see `references/end-to-end-workspace-example.md`.
- **Never commit the seed to any repo**, product or otherwise. If your signing
  tool needs the seed at runtime, read it from an environment variable, a
  local file outside version control, or (better) an OS keychain / HSM, never
  a literal in source.
- **Back it up redundantly and offline.** Losing the seed doesn't just stop you
  from issuing new licenses — every license you've already issued was signed
  under the public key derived from it, and you cannot re-derive a *different*
  keypair that verifies against the same embedded public key. Losing the seed
  means either (a) you keep the product frozen forever on that public key with
  no way to issue new licenses, or (b) you ship a new binary with a new
  embedded public key and ask every existing customer to re-activate — plan
  for (b) being expensive and (a) being permanent before you generate the key
  even once.
- **Rotation is a shipped-binary change, not a server-side toggle.** Because
  the public key is compiled in as a `const [32]u8` (see
  `references/client-verification-and-tamper-resistance.md`), rotating to a
  new keypair means shipping a new binary. Old binaries in the field will keep
  accepting licenses signed by the old key forever unless you also ship logic
  that rejects a hardcoded "retired" public key — plan key rotation as a
  product release, not an operational incident response.
- **The seed is exactly as sensitive as a root signing key**, because that's
  what it is. Treat it with at least the rigor you'd give a code-signing
  certificate's private key: encrypted at rest, access-logged if more than one
  person can reach it, and never present in the same process address space as
  code that also parses untrusted input (i.e. don't build "sign a license" and
  "parse a support ticket" into the same long-running server process).

## Cross-references

- What you *do* with the generated `KeyPair` — building and signing the license
  payload — is `references/license-payload-design-and-signing.md`.
- The public-key half of this — what ships in the binary and how it's used —
  is `references/client-verification-and-tamper-resistance.md`.
- For the full picture of `build.zig`/`build.zig.zon` needed to actually
  compile a signer executable, see `build-system-zig-lang` and
  `references/end-to-end-workspace-example.md` in this skill.
