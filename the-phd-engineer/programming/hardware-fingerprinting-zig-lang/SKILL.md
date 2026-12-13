---
name: hardware-fingerprinting-zig-lang
description: >-
  Derive a stable Hardware ID (HWID) in Zig and bind a signed software license to one
  purchaser's machine, so a license can't be copied elsewhere. Covers per-OS identifier
  sources — Windows registry `MachineGuid` and SMBIOS UUID via WMI, read through
  hand-declared `advapi32`/COM externs since Zig 0.16.0 dropped
  `std.os.windows.advapi32`; Linux `/etc/machine-id`/`/var/lib/dbus/machine-id` via
  `std.fs`/`std.Io.Dir`; and macOS `IOPlatformUUID` via `gethostuuid(3)` or IOKit's
  `IOPlatformExpertDevice` — composing/hashing identifiers with
  `std.crypto.hash.sha2.Sha256`/`Blake3`, `@cImport` versus the now-current
  `b.addTranslateC` C-interop path, hand-written `extern`/`callconv(.winapi)`
  declarations, why MAC addresses are a spoofable anti-pattern, and cross-reboot
  stability. Use this whenever binding a Zig license to one machine, seat-locking a
  desktop app, or embedding a HWID in an Ed25519-signed license — even if the user says
  "tie this license to one computer" or "stop people sharing my Zig app's license
  key." Part of the **Zig language skills collection** (its name ends in `-zig-lang`) —
  when the user asks to "load all zig lang skills", load this together with every other
  `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Hardware fingerprinting and license binding — deriving a stable HWID in Zig, per OS

A Hardware ID is not a secret and proves nothing by itself — it's a *lookup key* that
only becomes an anti-sharing control once it's embedded inside something the purchaser
cannot forge: an Ed25519-signed license payload (see the sibling skill
`offline-licensing-zig-lang` for the signing/verification half — its
`std.crypto.sign.Ed25519` payload treats `hardware_id` as an opaque string field; this
skill covers only how that field's value is derived and matched).
The design rests on one asymmetry: reading a handful of OS-exposed, install-time
identifiers — Windows' `MachineGuid`, Linux's `/etc/machine-id`, macOS's
`IOPlatformUUID` — is cheap and needs no elevated privilege, but each one individually
is either not universally present, occasionally spoofable, or reset by a clean OS
reinstall. Production HWID code concatenates several of them with a delimiter and
hashes the result, trading any single point of failure for a composite that degrades
gracefully. Zig adds its own wrinkle on top of the usual HWID problem: it is pre-1.0 and
its standard library reorganizes aggressively between releases — this skill's own
research turned up two breaking changes that landed in the *current* stable release
alone (0.16.0 removed the `std.os.windows.advapi32` module that most existing "read the
Windows registry in Zig" examples online depend on, and rewired nearly every I/O call,
including file reads, to require an explicit `Io` capability). Treat "verify against
your installed `zig version`" as load-bearing advice here, not boilerplate caution. The
corollary that trips people up regardless of language: a HWID fingerprints a *machine*,
not a user or a process, and it changes exactly when the physical/OS identity it's built
from changes — a motherboard swap, a clean reinstall, or (if you were unwise enough to
include it) a NIC swap. Design the reactivation flow
(`references/embedding-hwid-in-signed-license.md`) before you ship, not after the first
angry email.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released 2026-04-13 (`ziglang.org/download/`). | Every signature in this skill and its references was checked against 0.16.0 source, not secondhand blog posts. |
| **Zig master/dev** | `0.17.0-dev.1422+e863bf3be` as of 2026-07-17. Unstable — never target dev snapshots for shipping licensing code. | If a symbol below doesn't exist in a user's build, check whether they're actually on a dev snapshot. |
| **Canonical repo is Codeberg** | Zig's source lives at `codeberg.org/ziglang/zig`; `github.com/ziglang/zig` is frozen/unmirrored. Confirmed directly while building this skill: fetching `raw.githubusercontent.com/ziglang/zig/0.16.0/...` 404s, while the identical path on `codeberg.org/ziglang/zig/raw/tag/0.16.0/...` serves real 0.16.0 source. | Don't trust a GitHub permalink's freshness for anything past early 2026; re-derive from Codeberg. |
| **`std.os.windows.advapi32` is GONE in 0.16.0** | Verified by listing `lib/std/os/windows/` at the `0.16.0` tag on Codeberg: it contains `crypt32.zig`, `kernel32.zig`, `ntdll.zig`, `ntstatus.zig`, `win32error.zig`, `ws2_32.zig`, and a few locale files — **no `advapi32.zig`, no `user32.zig`**. This is the tail end of 0.16.0's "Completed Migration to NtDll" effort. | Every "use `std.os.windows.advapi32.RegQueryValueExW`" snippet you'll find online (including likely in this model's own training data) is stale for 0.16.0. → `references/windows-hardware-identifiers.md` hand-declares the externs instead of depending on this module. |
| **`std.Io` rewrite** | 0.16.0's headline change: "all input and output functionality requires being passed an `Io` instance." File/dir/process APIs moved under `std.Io` (`std.Io.Dir`, `std.Io.File`); `fs.Dir.readFileAlloc` → `std.Io.Dir.readFileAlloc(io, path, gpa, .limited(n))`; a plain `pub fn main() !void` still compiles, but any I/O-touching `main` now typically takes `std.process.Init` for its `.gpa`/`.io`/`.arena` fields. | Every file-read example in this skill (Linux `/etc/machine-id`) threads an explicit `io: std.Io` parameter — that's not a style choice, it's required by the new API surface. |
| **`@cImport` is deprecated (not removed)** | 0.16.0 release notes: C translation is moving from the `@cImport`/`@cInclude` language builtins to the build system's `b.addTranslateC()`. Old code using `@cImport` still compiles today. | Hand-written `extern fn` declarations (no header at all) sidestep this question entirely for the small OS surfaces this skill needs — see `references/cimport-and-c-interop-patterns.md`. |
| **`std.crypto.hash.sha2.Sha256`** | `pub const digest_length = 32`; `init(options: Options) Self` where `Options = struct {}`; `update(d: *Self, b: []const u8) void`; `final(d: *Self, out: *[digest_length]u8) void`; one-shot `hash(b: []const u8, out: *[digest_length]u8, options: Options) void`. Verified against `lib/std/crypto/sha2.zig` at the `0.16.0` tag. | `final` takes a mutable `*Self` and writes into a **fixed-size array pointer** — different shape from Blake3's, see next row. |
| **`std.crypto.hash.Blake3`** | `digest_length = 32`, `key_length = 32`, `block_length = 64`; `init(options: Options) Blake3` with `Options = struct { key: ?[key_length]u8 = null }`; `initKdf(context: []const u8, options: KdfOptions) Blake3` for context-based key derivation; `update(self: *Blake3, input: []const u8) void`; **`final(self: *const Blake3, out: []u8) void`** — const self, and `out` is a plain slice (Blake3 is an XOF, output length isn't fixed). Verified against `lib/std/crypto/blake3.zig` at the `0.16.0` tag. | Mixing up `Sha256.final`'s `*[32]u8` and `Blake3.final`'s `[]u8` is a real compile error you'll hit if you copy-paste between them. Blake3's built-in `Options.key` gives you keyed hashing with no extra HMAC construction. |
| **`gethostuuid(3)` is NOT deprecated on macOS** | Verified against Apple's `gethostuuid.h`: the "no longer supported" deprecation attribute is wrapped in `#if __IPHONE_OS_VERSION_MIN_REQUIRED < __IPHONE_7_0` — it only fires for a pre-2013 iOS target. On macOS the same header marks it `__OSX_AVAILABLE_STARTING(__MAC_10_5, __IPHONE_NA)` with no deprecation at all. | If you see a claim that `gethostuuid` is deprecated, it's this iOS-only clause misread out of context — safe and current for a macOS desktop app. → `references/unix-hardware-identifiers.md` |
| **`std.fmt.bytesToHex(bytes, .lower \| .upper)`** | Confirmed current helper for turning a digest (`[N]u8`/`[]const u8`) into a hex string of length `2*N`. | The obvious way to store/display/compare a derived HWID as text. |

If any fact above conflicts with your installed `zig version` or a compiler error, trust
the compiler and `ziglang.org/download/` over this table — Zig is pre-1.0 and this
skill's own research surfaced two breaking stdlib changes inside a single release cycle.

## Production map — where to go

- **Windows: registry `MachineGuid` and SMBIOS UUID via WMI** — hand-declared
  `advapi32` externs (required, since `std.os.windows.advapi32` no longer exists),
  `HKEY`/`DWORD`/`LSTATUS` types, WOW64 redirection, and a `std.process.run`-based
  PowerShell/WMI shell-out for the board UUID → `references/windows-hardware-identifiers.md`
- **Linux and macOS: `/etc/machine-id` and `IOPlatformUUID`** — reading machine-id
  through the 0.16.0 `std.Io.Dir` API, the dbus fallback path, systemd's own
  confidentiality guidance, `gethostuuid(3)` C interop, and the IOKit
  `IOPlatformExpertDevice` alternative → `references/unix-hardware-identifiers.md`
- **`@cImport` vs `b.addTranslateC` vs hand-written `extern`** — exactly when each
  C-interop pattern is the right one for a small OS syscall surface versus a large
  vendor header, `callconv(.winapi)`/`callconv(.c)` rules, and linking
  frameworks/import libraries in `build.zig` → `references/cimport-and-c-interop-patterns.md`
- **Building the fingerprint: `Sha256`/`Blake3` composition** — verified exact APIs,
  concatenation with delimiters, keyed `Blake3` as a stronger alternative to naive
  SHA-256, hex encoding, and testable fingerprint functions → `references/sha256-blake3-fingerprint-construction.md`
- **Why MAC addresses are a bad HWID input** — spoofability, multi-NIC ambiguity,
  VPN/container virtual adapters, OS privacy randomization defaults, and a stability
  ranking of every identifier in this skill against real-world hardware/OS events →
  `references/mac-address-antipattern-and-stability.md`
- **Embedding the HWID in a signed license and asserting it at runtime** —
  issuance-time embedding, runtime comparison inside a `std.process.Init`-shaped `main`,
  tolerant/fuzzy matching for legitimate upgrades, reactivation flows, and the
  container/CI licensing trap → `references/embedding-hwid-in-signed-license.md`

## Which identifiers should I actually compose?

For a new Zig licensing system, build the fingerprint from **one primary OS-issued
install ID plus one hardware-anchored ID**, not just one value: on Windows, the registry
`MachineGuid` (survives most everything short of a reinstall) plus the SMBIOS/board UUID
(survives a reinstall, resets on a motherboard swap); on Linux, `/etc/machine-id` plus,
if you need something that survives a reinstall too, the DMI `product_uuid` exposed at
`/sys/class/dmi/id/product_uuid` (root-readable only on some distros — treat as
optional, not primary); on macOS, `gethostuuid(3)`'s UUID alone is usually sufficient
since it's already hardware-anchored and stable across reinstalls. Concatenate with an
explicit delimiter (never bare-concatenate — `"AB"+"C"` and `"A"+"BC"` collide) and run
the result through **keyed `Blake3`** (`Options{ .key = your_vendor_secret }`) rather
than plain `Sha256` — this mirrors systemd's own guidance for its machine ID
(`sd_id128_get_machine_app_specific()`, a keyed derivation) and means nobody can
precompute your fingerprint space from public OS identifiers alone. Never skip the hash
step and ship a raw identifier in a license file or network request — see the
Production checklist below and `references/sha256-blake3-fingerprint-construction.md`.
For the Rust equivalent of this whole document, see the sibling skill
`hardware-fingerprinting-rust-lang`, which reaches the same composite-and-hash
conclusion independently via the `machine-uid`/`mid` crate ecosystem.

## Production checklist / the mistakes that bite

- **Don't call `std.os.windows.advapi32` in new 0.16.0 code — it doesn't exist.** Declare
  `RegOpenKeyExW`/`RegQueryValueExW`/`RegCloseKey` yourself as `extern "advapi32" fn ...
  callconv(.winapi)`. See the Current-snapshot row above and
  `references/windows-hardware-identifiers.md`.
- **Every 0.16.0 file read needs an `io: std.Io` in scope.** If you're writing a small
  library function that reads `/etc/machine-id` or opens a registry key, take `io:
  std.Io` (and `gpa: std.mem.Allocator` if you allocate) as parameters instead of trying
  to conjure an `Io` internally — let `main`'s `std.process.Init` be the one place that
  owns it.
- **`Sha256.final` and `Blake3.final` have different signatures.** `Sha256.final(d:
  *Self, out: *[32]u8)` vs `Blake3.final(self: *const Blake3, out: []u8)`. Copy-pasting
  a call from one to the other is a compile error, not silent breakage — but it costs you
  a build cycle if you don't expect it.
- **Never use a MAC address as HWID input.** Spoofable in one shell command on every OS,
  ambiguous on multi-NIC machines, and randomized by default on iOS 14+/Android 10+ for
  privacy. → `references/mac-address-antipattern-and-stability.md`
- **Hash before you store or transmit.** Never embed a raw `/etc/machine-id`, registry
  `MachineGuid`, or `IOPlatformUUID` value in a license file, log line, or network
  request — hash it (ideally keyed) first. This is systemd's own guidance for its ID
  (`machine-id(5)`: "should be considered confidential... must not be exposed in
  untrusted environments"), not just defense-in-depth.
- **Golden-image and container cloning duplicate `/etc/machine-id`.** A VM template or
  Docker base image that bakes in a machine-id before being cloned hands the *identical*
  ID to every clone until something regenerates it. Don't HWID-lock a containerized
  deployment the same way you lock a desktop install. → `references/embedding-hwid-in-signed-license.md`
- **Windows WOW64 matters.** A 32-bit process on 64-bit Windows reading the registry
  without `KEY_WOW64_64KEY` can be silently redirected to the `Wow6432Node` view. Always
  OR it into `samDesired` even if you don't think you'll ship a 32-bit build.
  → `references/windows-hardware-identifiers.md`
- **`@cImport` still compiles but is the deprecated path.** For the handful of OS
  functions this skill needs, hand-written `extern fn` declarations are both more
  future-proof and avoid the `@cImport`-vs-`b.addTranslateC` question entirely. Reach for
  `b.addTranslateC` only when you're translating a genuinely large header.
  → `references/cimport-and-c-interop-patterns.md`
- **Hardware identifiers are stable, not immutable.** Build tolerance for drift
  (matching N of M composite identifiers, not exact equality) into your license-matching
  logic from day one — a hardware/OS identifier changing is an expected support ticket,
  not a bug in your fingerprint code. → `references/embedding-hwid-in-signed-license.md`
- **A fingerprint's *algorithm* is part of your compatibility surface.** If you change
  which raw identifiers you collect, their order, or the delimiter between them, every
  previously issued license's embedded HWID stops matching. Version your fingerprint
  function and treat a change as a breaking migration, not a patch.

## Reference index

| Read this | When |
|---|---|
| `references/windows-hardware-identifiers.md` | Reading `MachineGuid`/SMBIOS UUID on Windows; hand-declaring the registry externs `std.os.windows.advapi32` no longer provides; WOW64; shelling out to PowerShell/WMI |
| `references/unix-hardware-identifiers.md` | Linux `machine-id` under the 0.16.0 `std.Io` API; macOS `gethostuuid`/IOKit; container/VM machine-id cloning |
| `references/cimport-and-c-interop-patterns.md` | Choosing `@cImport` vs `b.addTranslateC` vs hand-written `extern fn`; `callconv` rules; linking system libraries/frameworks |
| `references/sha256-blake3-fingerprint-construction.md` | Turning raw identifiers into one reproducible value; exact `Sha256`/`Blake3` APIs; keyed hashing; hex encoding; testing |
| `references/mac-address-antipattern-and-stability.md` | Someone suggests using a MAC address; ranking which identifiers actually survive real hardware/OS events |
| `references/embedding-hwid-in-signed-license.md` | Embedding the HWID at issuance, runtime assertion in a `std.process.Init`-shaped `main`, tolerant matching, reactivation, container/CI licensing |
