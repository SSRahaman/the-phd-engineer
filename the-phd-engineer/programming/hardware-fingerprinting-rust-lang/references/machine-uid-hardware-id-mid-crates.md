# The `machine-uid`, `hardware-id`, and `mid` crates — verified APIs and verdicts

Contents: [How this was verified](#how-this-was-verified) ·
[Comparison table](#comparison-table) ·
[`machine-uid` 0.6.0](#machine-uid-060) ·
[`hardware-id` 0.3.0 — avoid](#hardware-id-030--avoid) ·
[`mid` 5.0.1](#mid-510) ·
[The unnameable `MIDError`](#the-unnameable-miderror) ·
[Recommendation](#recommendation)

## How this was verified

Every API in this file was confirmed by running `cargo add <crate>@<version>` against
the real, current crates.io index, then compiling real code against them with `cargo
check`/`cargo run` on a live machine, and where noted, reading the literal source from
`~/.cargo/registry/src/…` after `cargo add` fetched it. Two real compiler errors surfaced
during that process are reproduced below because they're genuinely useful signal, not
just documentation of the process.

## Comparison table

| | `machine-uid` | `hardware-id` | `mid` |
|---|---|---|---|
| Version (verified) | 0.6.0 | 0.3.0 | 5.0.1 |
| Last published | 2026-05-07 | **2022-11-16** | 2026-01-21 |
| License | MIT | MIT | MIT OR Apache-2.0 |
| Repo | `github.com/Hanaasagi/machine-uid` | `github.com/tilda/rust-hwid` | `github.com/doroved/mid` |
| Entry point | `machine_uid::get() -> Result<String, Box<dyn Error>>` | `hardware_id::get_id() -> Result<String, HwIdError>` | `mid::get(key: &str) -> Result<String, MIDError>` |
| Windows source | Registry `MachineGuid`, WOW64-aware | Registry `MachineGuid`, **not** WOW64-aware | 4 WMI fields via PowerShell `Get-WmiObject` |
| Linux source | `machine-id` file only | `machine-id` file only | `machine-id` **+** `product_uuid` (deduped) |
| macOS source | `gethostuuid(3)` syscall | shells out to `ioreg`, brittle text parse | `system_profiler` (Model/Serial/UUID/SEID) |
| BSD | Correct `cfg(any(...))` | **Broken** — stacked cfgs never match, doesn't compile | not supported |
| Windows deps | `windows-sys`, `windows-registry` (modern) | `winapi`, `winreg 0.10.1` (legacy, stale) | shells out — no Windows-specific crate deps |
| Built-in hashing/keying | none — raw ID only | none — raw ID only | HMAC-SHA256, keyed by your secret |
| Verdict | Best-maintained raw collector | **Unmaintained — do not use for new work** | Best fit for licensing, pin the exact version |

## `machine-uid` 0.6.0

```toml
[dependencies]
machine-uid = "0.6"
```

```rust
fn main() {
    let id: String = machine_uid::get().unwrap();
    println!("{id}");
}
```

The public surface is exactly `pub fn get() -> Result<String, Box<dyn std::error::Error>>`
— re-exported from an internal `machine_id` module as `pub use machine_id::get_machine_id
as get;`. Per platform (confirmed by reading the real source):

- **Linux**: `/var/lib/dbus/machine-id`, falling back to `/etc/machine-id`.
- **BSD** (`freebsd`/`dragonfly`/`openbsd`/`netbsd`, correctly OR'd via `cfg(any(...))`):
  `/etc/hostid`, falling back to `kenv -q smbios.system.uuid`.
- **macOS**: the `gethostuuid(3)` syscall via `libc` — see
  `references/unix-hardware-identifiers.md` for the exact call.
- **Windows**: registry `MachineGuid`, correctly WOW64-aware (checks `IsWow64Process`
  and adds `KEY_WOW64_64KEY` when needed) — see
  `references/windows-hardware-identifiers.md` for the exact call.
- **illumos**: `libc::gethostid()`, formatted as hex.

Its own doc comment states the confidentiality rule this whole skill leans on: *"This ID
uniquely identifies the host. It should be considered 'confidential', and must not be
exposed in untrusted environments. And do note that the machine id can be re-generated
by root."* Its dependencies (`libc ^0.2`, `windows-sys ^0.61`, `windows-registry ^0.6`,
confirmed via `cargo add`) are all current, actively-maintained crates — no legacy
`winapi`.

## `hardware-id` 0.3.0 — avoid

```rust
pub enum HwIdError {
    /// "no HWID was found on system"
    NotFound,
    /// "{0:?}: contains malformed HWID"
    Malformed(String),
}

pub fn get_id() -> Result<String, HwIdError>;
```

Confirmed by reading the real source (`hardware-id-0.3.0/src/lib.rs`, 119 lines):

- **Windows**: `winreg::RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(
  "Software\\Microsoft\\Cryptography", KEY_QUERY_VALUE)` then `.get_value("MachineGuid")`
  — no WOW64 flag handling at all, unlike `machine-uid`.
- **macOS**: shells out to literally `ioreg -rd1 -c IOPlatformExpertDevice` and parses the
  `IOPlatformUUID` line by splitting on `=` then `"` — no syscall path, and the parsing is
  fragile (breaks if `ioreg`'s text output format ever changes).
- **Linux**: `/var/lib/dbus/machine-id` falling back to `/etc/machine-id` — same as
  `machine-uid`.
- **BSD**: does not compile at all — see `references/unix-hardware-identifiers.md` for
  the stacked-`cfg` bug that causes this.

The dependency staleness is concrete, not a vibe: `cargo add hardware-id@0.3.0` resolves
`winreg v0.10.1` (current is 0.56.0), `thiserror v1.0.69` (current is 2.0.18), and the
legacy `winapi` crate (superseded project-wide by `windows-sys`). Combined with a
2022-11-16 last-publish date and a BSD module that can't compile, treat this crate as
**unmaintained**. If an existing project already depends on it, budget to replace it
rather than build new features on top of it.

## `mid` 5.0.1

```toml
[dependencies]
mid = "5.0"
```

```rust
let id: String = mid::get("your-vendor-secret").unwrap();

let full = mid::data("your-vendor-secret").unwrap();
// full.key    : String        — the secret you passed in
// full.result : Vec<String>   — the raw, un-hashed collected platform values
// full.hash   : String        — HMAC-SHA256(full.result.join("|"), key=full.key), hex
```

Confirmed public surface (from `mid-5.0.1/src/lib.rs`):

```rust
pub struct MidData { pub key: String, pub result: Vec<String>, pub hash: String }

pub fn get(key: &str) -> Result<String, MIDError>;
pub fn data(key: &str) -> Result<MidData, MIDError>;
pub fn print(key: &str);                              // debug_assertions-only console dump
#[cfg(target_os = "macos")]
pub fn additional_data() -> Result<AdditionalData, MIDError>;  // NOT part of the hash
```

`data()` returns `Err(MIDError::EmptyMidKey)` if you pass an empty key — confirmed in
source (`if key.is_empty() { return Err(MIDError::EmptyMidKey); }`).

**The hashing is keyed, not a plain hash** — this is the detail that makes `mid`
meaningfully different from rolling your own with `machine-uid` + `sha2`. The real
internal call (from `mid-5.0.1/src/lib.rs`) is:

```rust
let hmac_result = hmac_sha256::HMAC::mac(mid.as_bytes(), key.as_bytes());
let mid_hash = hex::encode(hmac_result);
```

i.e. `HMAC-SHA256(message = joined raw platform string, key = your secret)` via the
`hmac-sha256` crate — not a bare `Sha256::digest()` of the concatenation. This is a
strictly better default than naive concat-then-hash: see
`references/sha256-fingerprint-construction.md` for why keying matters.

Per-platform collection (confirmed from source, one file per OS under `mid-5.0.1/src/`):

- **Linux** (`linux.rs`): runs `hostnamectl status | awk '/Machine ID:/ {print $3}'`,
  reads `/var/lib/dbus/machine-id`, `/etc/machine-id`, and
  `/sys/class/dmi/id/product_uuid`, lowercases and **deduplicates via a `HashSet`** (so
  the two machine-id files, which are normally identical, collapse to one entry), sorts,
  and joins with `|`. This is the only one of the three crates that also anchors to the
  SMBIOS `product_uuid` on Linux. The author's own doc comment is candid about the
  remaining weak point: *"unfortunately this parameter \[machine-id\] is subject to user
  modification and no reliable solution for Linux has been found yet."*
- **Windows** (`windows.rs`): `Get-WmiObject Win32_ComputerSystemProduct` (UUID),
  `Win32_BIOS` (SerialNumber), `Win32_BaseBoard` (SerialNumber), `Win32_Processor`
  (ProcessorId), joined with `|`, lowercased. Runs via `powershell -WindowStyle Hidden`
  plus `CommandExt::creation_flags(CREATE_NO_WINDOW)` in its shared shell-out helper —
  see `references/windows-hardware-identifiers.md`.
- **macOS** (`macos.rs`): `system_profiler SPHardwareDataType SPSecureElementDataType`,
  grepped for `Model Number`, `Serial Number`, `Hardware UUID`, `SEID`. `Provisioning
  UDID` and `Platform ID` are present in the source but **commented out** — see the
  Sequoia case study in `references/unix-hardware-identifiers.md` for why.
- **iOS** (`ios.rs`): structurally different from every other platform — there is no
  hardware serial an iOS app sandbox can read, so `mid` generates a random value
  (SHA-256 of a nanoid + timestamp) on first run and persists it in the **Keychain**,
  which survives app reinstalls (but not a full device wipe, and not a fresh install
  without Keychain restore). This identifies an **app install**, not a physical device —
  don't confuse it with the macOS path, which is genuinely hardware-derived.

**Real, dated warning from the crate's own changelog**, worth repeating verbatim because
it's the single most important operational fact about this crate for a licensing use
case: a past release *"changed \[the Linux algorithm\]… Use this version only for new
projects or update the device hashes of your current users."* Bumping `mid`'s version in
a shipping product can silently invalidate every previously issued Linux license. **Pin
the exact version** (`mid = "=5.0.1"` or a narrow range you've validated) rather than
`mid = "5"`.

## The unnameable `MIDError`

Trying to name `mid`'s error type explicitly from calling code fails to compile —
confirmed by actually doing it:

```rust
let m: Result<String, mid::MIDError> = mid::get("k");
```

```text
error[E0603]: enum `MIDError` is private
  |
  = note: the enum `MIDError` is defined here: `use errors::MIDError;`
help: import `MIDError` directly
  |    let m: Result<String, mid::errors::MIDError> = mid::get("k");
```

Following rustc's own suggested fix **also** fails, because the `errors` module itself
is declared as private (`mod errors;`, not `pub mod errors;`) in `mid`'s `lib.rs`:

```text
error[E0603]: module `errors` is private
```

So `MIDError` is genuinely unreachable from outside the crate by any path — this looks
like an oversight in `mid`'s public API rather than an intentional design choice (nothing
in its docs suggests it's deliberately opaque). Practical consequence: don't write a
function signature that names `mid`'s error type. Let inference carry it, convert
immediately, or box it:

```rust
// Fine — no explicit error-type annotation needed:
fn get_hwid(secret: &str) -> Option<String> {
    mid::get(secret).ok()
}

// Fine — converts to a type you *can* name, at the call site:
fn get_hwid_anyhow(secret: &str) -> anyhow::Result<String> {
    mid::get(secret).map_err(|e| anyhow::anyhow!("mid failed: {e}"))
}
```

## Recommendation

- **New project, want a licensing-shaped device hash with minimal code**: `mid`. Pin the
  exact version. Never name its error type in a signature.
- **Want a thin, syscall-native raw identifier and full control over hashing/keying**:
  `machine-uid` + `sha2` (or `hmac`), hand-rolled per
  `references/sha256-fingerprint-construction.md`.
- **`hardware-id`**: don't start new work on it. If you've inherited it, the migration
  path is straightforward — its API surface (`get_id() -> Result<String, _>`) is a subset
  of what `machine-uid` and `mid` both offer.
