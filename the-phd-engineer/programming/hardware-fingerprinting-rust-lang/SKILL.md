---
name: hardware-fingerprinting-rust-lang
description: >-
  Derive a stable, reproducible Hardware ID (HWID) in Rust and bind a signed software
  license to one purchaser's machine, so a license can't be copied elsewhere. Covers
  per-OS identifier sources — Windows registry `MachineGuid` and the SMBIOS/motherboard
  UUID via WMI (`Win32_ComputerSystemProduct`, PowerShell, or the
  `windows-registry`/`winreg` crates); Linux `/etc/machine-id` and
  `/var/lib/dbus/machine-id` (systemd semantics, confidentiality guidance); and macOS
  `IOPlatformUUID` via `gethostuuid(3)`/`ioreg`. Compares the `machine-uid`,
  `hardware-id`, and `mid` crates by current version and maintenance status,
  concatenating and hashing identifiers with `sha2`/SHA-256, why MAC addresses are a
  spoofable anti-pattern, required privileges, container/sandbox gotchas, and embedding
  plus runtime-asserting the HWID inside an Ed25519-signed license. Use this whenever
  implementing hardware-locked licensing, device fingerprinting, or seat-locking for a
  Rust desktop app — even if the user just says "tie this license to one computer." Part
  of the **Rust language skills collection** (its name ends in `-rust-lang`) — when the
  user asks to "load all rust lang skills", load this together with every other
  `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# Hardware fingerprinting and entitlement binding — HWID derivation and license-to-machine binding in Rust

A Hardware ID (HWID) is not a secret and not proof of anything by itself — it's a
*lookup key* that only becomes an anti-sharing control once it's embedded inside
something the purchaser cannot forge: an Ed25519-signed license payload (see the
`offline-licensing-ed25519-rust-lang` skill for the signing/verification half of this
handshake; this skill covers only how the HWID itself is derived and matched). The whole
design rests on one asymmetry: reading a handful of OS-exposed, install-time-generated
identifiers — Windows' `MachineGuid`, Linux's `/etc/machine-id`, macOS's
`IOPlatformUUID` — is cheap and needs no elevated privilege, but each identifier
individually is either not universally present, occasionally spoofable, or reset by a
clean OS reinstall. Production HWID code therefore concatenates several of them and
hashes the result, trading any single point of failure for a composite that degrades
gracefully. The corollary that trips people up: a HWID fingerprints a *machine*, not a
user or a process, and it changes exactly when the physical/OS identity it's built from
changes — a motherboard swap, a clean reinstall, or (if you were unwise enough to include
it) a NIC swap. Treat "the HWID changed" as an expected support ticket, not a bug, and
design the reactivation flow (`references/binding-hwid-to-license-runtime-assertion.md`)
before you ship, not after the first angry email.

## Current snapshot (verified 2026-07-19; Rust-version row re-verified 2026-08-21 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Rust stable** | Latest stable is **1.98.0** (2026-08-20). The code here was built and independently confirmed via local `rustc --version` on **1.97.1** (2026-07-16, patch release) and uses no 1.98-only API. | `sha2` 0.11's MSRV (1.85) and the edition-2024 features used below are well within range on either toolchain. |
| **`sha2`** | **0.11.0** (2026-07-04), MSRV 1.85, Apache-2.0/MIT. Confirmed by `cargo add`. | Auto-detects x86 SHA-NI, AArch64 SHA2, RISC-V Zknh, and wasm `simd128` acceleration at runtime; falls back to portable software. `Sha256`/`Sha512` etc. are all in one crate via the `Digest` trait. |
| **`machine-uid`** | **0.6.0** (2026-05-07), MIT, `github.com/Hanaasagi/machine-uid`. Deps: `libc`, `windows-sys`, `windows-registry` (modern — not legacy `winapi`). | The best-maintained of the three named crates as of this writing; verify against its repo before assuming that stays true. |
| **`hardware-id`** | **0.3.0**, last published **2022-11-16**, MIT, `github.com/tilda/rust-hwid`. Pins `winreg ^0.10.1`, `thiserror ^1.0.31`, `winapi` — all multiple majors behind current (`winreg` is at 0.56.0, `thiserror` at 2.0.18). Its `*BSD` module is gated by four *stacked* `#[cfg(target_os = "…")]` attributes, which AND together into an impossible condition — that module can never compile in on any real target. | Treat as unmaintained; don't add it to a new project. See `references/machine-uid-hardware-id-mid-crates.md` for the full source-level verdict. |
| **`mid`** | **5.0.1** (2026-01-21), MIT OR Apache-2.0, `github.com/doroved/mid`. Purpose-built for licensing: `mid::get(key)`/`mid::data(key)` mix a caller-supplied secret into an **HMAC-SHA256** (not plain SHA-256) of the collected platform string. | Its own changelog states a past release changed the Linux collection algorithm and broke previously-issued device hashes — pin the exact version you validate against; don't blanket `cargo update` it in a shipping licensing system. |
| **Linux machine-id confidentiality** | systemd's `machine-id(5)`: the raw ID "should be considered confidential, and must not be exposed in untrusted environments, in particular on the network"; recommends `sd_id128_get_machine_app_specific()` (a keyed derivation) over the raw value. | This is the OS vendor's own guidance for exactly this skill's "hash it, never ship the raw identifier" rule — not just a licensing vendor's opinion. |
| **MAC randomization defaults** | Android 10+ randomizes per-SSID by default (AOSP). iOS 14+/watchOS 7+ randomize by default (Fixed per network on WPA2+, Rotating on open/weak networks — Apple Support). Windows exposes a per-network "Random hardware addresses" toggle, not force-enabled system-wide. | Confirms `references/mac-address-antipattern-and-stability.md` — MAC is not a stable device identifier on current mainstream OSes, and is trivially user-spoofable everywhere regardless. |

If any fact above is stale when you read this, trust crates.io/docs.rs (crate versions) or
the vendor's current docs (OS behavior) over this table.

## Production map — where to go

- **Windows raw identifiers** — registry `MachineGuid`, SMBIOS UUID via WMI
  (`Win32_ComputerSystemProduct`/`Win32_BIOS`/`Win32_BaseBoard`/`Win32_Processor`),
  `winreg` vs `windows-registry` code, WOW64 gotcha, PowerShell shell-out with the
  hidden-window pattern, privilege requirements → `references/windows-hardware-identifiers.md`
- **Linux, macOS, and BSD raw identifiers** — `/etc/machine-id` and
  `/var/lib/dbus/machine-id` semantics, `gethostuuid(3)` vs `ioreg`, `system_profiler`,
  the documented macOS 15 Sequoia identifier-format break, container/VM machine-id
  cloning, BSD `/etc/hostid`/`kenv` → `references/unix-hardware-identifiers.md`
- **The `machine-uid`/`hardware-id`/`mid` crates, compared** — exact current APIs (all
  verified by compiling against the real crates), error types, per-OS source code,
  maintenance status, and which one to actually pick →
  `references/machine-uid-hardware-id-mid-crates.md`
- **Building the fingerprint: concatenation and SHA-256/HMAC** — `sha2` 0.11 API,
  naive concat-then-hash vs. keyed HMAC (why keying is better), delimiter/normalization
  bugs, testing the fingerprint function → `references/sha256-fingerprint-construction.md`
- **Why MAC addresses are a bad HWID input** — spoofability, multi-NIC ambiguity, VPN/
  Docker/virtual adapters, OS-level privacy randomization, and a stability-tier table
  ranking every identifier in this skill against real-world change events →
  `references/mac-address-antipattern-and-stability.md`
- **Binding the HWID into a license and asserting it at runtime** — issuance-time
  embedding, runtime comparison, tolerant/fuzzy matching for legitimate hardware
  upgrades, reactivation flows, and the container/CI licensing trap →
  `references/binding-hwid-to-license-runtime-assertion.md`

## Which crate should I actually reach for?

For a new project, **`mid`** is the closest fit to "give me a licensing device hash":
it's actively maintained, takes your vendor secret as an HMAC key so nobody can
precompute your hash space, and on Linux it additionally reads
`/sys/class/dmi/id/product_uuid` (SMBIOS-anchored, survives a clean reinstall) on top of
the systemd `machine-id` — neither `machine-uid` nor `hardware-id` do that. Its downside
is that it shells out to `powershell`/`system_profiler`/`hostnamectl` rather than using
native syscalls, so it's slower per call (cache the result) and its `MIDError` type is
not publicly nameable outside the crate (confirmed by compiling against it — see
`references/machine-uid-hardware-id-mid-crates.md`). If you want a thin, dependency-light,
syscall-native ID with no opinions about hashing or keys — you do the concatenation and
hashing yourself — **`machine-uid`** is the better-maintained choice; build your own
composite from it plus `sha2`. Do not start a new project on **`hardware-id`**: it hasn't
published since 2022, still depends on `winapi`/old `winreg`/`thiserror` 1.x, and its BSD
path cannot compile at all due to a stacked-`cfg` bug. None of the three is a drop-in
"just call one function and you're done" for a serious licensing system — all of them are
raw-identifier collectors; the license-binding logic in
`references/binding-hwid-to-license-runtime-assertion.md` is still yours to write.

## Production checklist / the mistakes that bite

- **Never use a MAC address as a HWID input.** It's spoofable in one shell command on
  every OS, ambiguous on multi-NIC machines, and randomized by default on iOS/Android for
  privacy — see `references/mac-address-antipattern-and-stability.md`.
- **Hash before you store or transmit.** Never embed a raw `/etc/machine-id`, registry
  `MachineGuid`, or `IOPlatformUUID` value in a license file, log line, or network
  request — hash it (ideally keyed) first. This is systemd's own guidance for its ID, not
  just defense-in-depth.
- **A HWID that panics or hard-errors on an unsupported target is worse than one that's
  merely wrong.** `hardware-id`'s BSD module literally cannot compile due to a cfg bug;
  design your own fallback chain to degrade to "no HWID available, ask support" rather
  than crash the installer.
- **Golden-image and container cloning duplicate `/etc/machine-id`.** A VM template or
  Docker base image that bakes in a machine-id before being cloned hands the *identical*
  ID to every clone until something regenerates it (`systemd-machine-id-setup`,
  `systemd-firstboot --setup-machine-id`, or the container runtime's own logic). A
  HWID-locked license validated inside such an environment can silently activate on many
  "different" machines — or, the opposite failure, a container that regenerates
  `machine-id` on every restart makes the HWID unstable across restarts of the *same*
  logical deployment. Don't HWID-lock containerized/headless deployments the same way you
  lock a desktop install; see `references/binding-hwid-to-license-runtime-assertion.md`.
- **Windows WOW64 matters.** A 32-bit process on 64-bit Windows reading the registry
  without `KEY_WOW64_64KEY` can get redirected to the wrong (Wow6432Node) view. `hardware-id`
  doesn't handle this; `machine-uid` does — copy its pattern, not the naive one.
  → `references/windows-hardware-identifiers.md`
- **Hardware identifiers are stable, not immutable.** `mid`'s own source comments record
  that upgrading to macOS 15 Sequoia changed the format of a value it used to collect
  (`Platform ID`), forcing the maintainer to drop that field from the fingerprint. Build
  tolerance for drift into the matching logic from day one, not as a hotfix.
- **Shelling out to PowerShell without suppressing the window flashes a console at the
  user.** Combine `-WindowStyle Hidden` with `CommandExt::creation_flags(CREATE_NO_WINDOW)`
  (`0x08000000`) — one alone is not always enough. → `references/windows-hardware-identifiers.md`
- **A crate's device-hash *algorithm* is part of your compatibility surface.** If you
  bump `mid` (or hand-roll your own collector) and the new version reads different raw
  inputs, every previously issued license's embedded HWID stops matching. Pin the exact
  version you validated against and treat an algorithm change as a breaking migration,
  not a patch bump.
- **Constant-time comparison of the recomputed vs. embedded HWID is nice-to-have, not
  load-bearing** — the payload's integrity comes from the Ed25519 signature covering it,
  not from the comparison. If you want it anyway (cheap, no downside), see
  `secret-zeroization-rust-lang` for `subtle::ConstantTimeEq`.

## Reference index

| Read this | When |
|---|---|
| `references/windows-hardware-identifiers.md` | Reading `MachineGuid`/SMBIOS UUID, choosing `winreg` vs `windows-registry`, WOW64, shelling out to PowerShell |
| `references/unix-hardware-identifiers.md` | Linux `machine-id`, macOS `gethostuuid`/`ioreg`/`system_profiler`, BSD `hostid`/`kenv`, container/VM cloning |
| `references/machine-uid-hardware-id-mid-crates.md` | Choosing between the three named crates; exact verified APIs, error types, source-level gotchas |
| `references/sha256-fingerprint-construction.md` | Turning raw identifiers into one reproducible string; `sha2` API; concat vs. keyed HMAC; delimiter bugs |
| `references/mac-address-antipattern-and-stability.md` | Someone suggests using a MAC address; ranking which identifiers actually survive common hardware/OS events |
| `references/binding-hwid-to-license-runtime-assertion.md` | Embedding the HWID at issuance, runtime assertion, tolerant matching, reactivation, container/CI licensing |
