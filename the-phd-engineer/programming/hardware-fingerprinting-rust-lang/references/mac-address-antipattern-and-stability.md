# Why MAC addresses are a bad HWID input, and a real stability ranking

Contents: [The temptation](#the-temptation) ·
[Spoofable, trivially](#spoofable-trivially) ·
[Ambiguous and volatile](#ambiguous-and-volatile) ·
[Randomized by the OS itself](#randomized-by-the-os-itself) ·
[Privacy optics](#privacy-optics) ·
[Stability-tier table](#stability-tier-table) ·
[The practical conclusion](#the-practical-conclusion)

## The temptation

Every network interface has one, it's trivially readable (`ifconfig`/`ip link` on
Unix, `getmac`/`Get-NetAdapter` on Windows, or a crate like `mac_address`/`get_if_addrs`
in Rust), and it *looks* like a hardware serial number. It is none of the things a HWID
needs to be. Don't use it as a fingerprint input — use one of the OS-native identifiers
in `references/windows-hardware-identifiers.md` /
`references/unix-hardware-identifiers.md` instead. The rest of this file is the case for
why, in enough detail to make the argument to a teammate who suggests it.

## Spoofable, trivially

Changing a MAC address is a single command, no reboot, no special hardware, on every
mainstream OS:

```bash
# Linux
sudo ip link set dev eth0 address 02:00:00:00:00:01

# macOS
sudo ifconfig en0 ether 02:00:00:00:00:01
```

```powershell
# Windows — via the adapter's "Network Address" advanced property,
# scriptable through the registry or Set-NetAdapterAdvancedProperty
Set-NetAdapterAdvancedProperty -Name "Ethernet" -RegistryKeyword "NetworkAddress" -RegistryValue "020000000001"
```

Compare this to spoofing a Windows `MachineGuid` (registry edit needing admin, plus you
have to already know the exact value you're impersonating) or a macOS `IOPlatformUUID`
(no supported user-facing way to set it at all) — MAC spoofing is a documented,
first-class OS feature meant for legitimate use (privacy, network testing, hardware
replacement continuity), which makes it *effortless* to defeat a MAC-based lock
specifically, not just theoretically possible.

## Ambiguous and volatile

- **Which NIC?** A typical machine has several: built-in Wi-Fi, built-in Ethernet,
  a Bluetooth PAN adapter, a loopback interface, and often a virtual adapter or two.
  "The" MAC address isn't well-defined without a policy for picking one, and that policy
  breaks the moment the "primary" interface changes.
- **USB-Ethernet and docking stations** present their own MAC (often from the dongle
  vendor's block, not the laptop), and are added/removed as the user plugs in.
- **VPN clients** (WireGuard, OpenVPN, Tailscale, corporate VPN clients) and **container
  networking** (Docker bridge, Hyper-V vSwitch, WSL2's virtual NIC) create and destroy
  virtual network interfaces, each with its own MAC, dynamically — a machine's interface
  list on Tuesday is not the same list on Wednesday.
- Even without any of the above, **replacing a network card, or a laptop's WLAN module,
  or moving from Wi-Fi to a Thunderbolt dock's Ethernet port** changes which MAC is
  "active," producing a false "different machine" result for hardware maintenance that
  didn't touch anything a HWID should care about.

## Randomized by the OS itself

Beyond user/attacker spoofing, current mainstream OSes randomize MAC addresses **by
default**, specifically to defeat exactly the kind of cross-network device tracking a
MAC-based HWID would rely on:

- **Android 10+**: randomizes per-SSID by default (AOSP `wifi-mac-randomization-behavior`
  docs).
- **iOS 14+ / watchOS 7+**: Private Wi-Fi Address is on by default, per Apple's own
  support documentation — the device chooses **Fixed** (same address for that one
  network, different across networks) by default when joining a WPA2-or-stronger
  network, and **Rotating** (changes periodically even on the same network) by default
  on open or weak-security networks.
- **Windows**: exposes a per-network "Random hardware addresses" toggle (Settings →
  Network & internet → Wi-Fi); not force-enabled system-wide by default, but
  user- or policy-controllable — don't assume a fixed value across the fleet you're
  licensing to.
- **macOS**: historically randomized only for peer-to-peer AirDrop/AirPlay connections;
  Apple has been extending private-address behavior to more connection types in recent
  releases — check current OS documentation rather than assuming desktop macOS behaves
  like older versions.

The net effect: on the two platforms with the most users (mobile), the *default*
out-of-the-box behavior already breaks a MAC-based fingerprint for a meaningful fraction
of network join events, with zero attacker effort involved.

## Privacy optics

Collecting and transmitting a MAC address to a license-activation server is a heavier
privacy footprint than a locally-computed, salted hash of OS-native identifiers — MAC
addresses are widely treated as personally identifying/trackable data in privacy
discourse and regulation precisely because they've historically been used for exactly
this kind of tracking. You get zero reliability benefit in exchange (per everything
above), so there's no tradeoff to weigh — it's strictly worse on both axes.

## Stability-tier table

Ranking every identifier this skill covers against the change events that actually
happen to real machines. "Survives" means the identifier is unchanged after the event;
"Changes" means expect a different value; "Depends" means it varies by
implementation/configuration.

| Identifier | Clean OS reinstall | Driver/BIOS update | RAM/GPU/storage swap | Motherboard swap | NIC swap / dock change | VM clone/snapshot |
|---|---|---|---|---|---|---|
| Windows `MachineGuid` | **Changes** (regenerated at install) | Survives | Survives | Survives (unless boot drive replaced too) | Survives | **Changes if template regenerates**, else clone-duplicated |
| Windows SMBIOS UUID | Survives | Survives (usually) | Survives | **Changes** | Survives | Depends on hypervisor UUID policy |
| Linux `machine-id` | **Changes** (regenerated at install/first boot) | Survives | Survives | Survives | Survives | **Clone-duplicated** unless regenerated (see golden-image problem) |
| Linux SMBIOS `product_uuid` | Survives | Survives (usually) | Survives | **Changes** | Survives | Depends on hypervisor UUID policy |
| macOS `IOPlatformUUID` | Survives (tied to logic board, not the OS install) | Survives | Survives | **Changes** | Survives | N/A (rare to virtualize macOS) |
| MAC address | Survives | Survives | Survives | Depends (survives if the NIC wasn't the swapped part) | **Changes** | **Changes** (hypervisor-assigned) |

Two rows worth calling out explicitly: **no single row survives every column** — this is
the entire justification for combining several identifiers into a composite rather than
trusting any one of them (`references/sha256-fingerprint-construction.md`). And even the
"stable" rows aren't *guaranteed* stable forever: see the documented macOS 15 Sequoia
case in `references/unix-hardware-identifiers.md`, where an OS upgrade changed the
format of a field a real crate was collecting.

## The practical conclusion

Build your composite from OS-native, install/firmware-anchored identifiers (registry
`MachineGuid` + SMBIOS UUID on Windows; `machine-id` + `product_uuid` on Linux;
`IOPlatformUUID` on macOS), never from network interface state. Then, because even the
good identifiers drift under some real events (OS reinstall, motherboard replacement),
build tolerance for a changed HWID into the licensing flow itself rather than treating
any drift as proof of piracy — see
`references/binding-hwid-to-license-runtime-assertion.md`.
