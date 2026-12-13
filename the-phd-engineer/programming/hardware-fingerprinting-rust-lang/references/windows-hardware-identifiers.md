# Windows hardware identifiers — `MachineGuid`, SMBIOS UUID, and WMI

Contents: [`MachineGuid` in the registry](#machineguid-in-the-registry) ·
[Reading it: `windows-registry` vs `winreg`](#reading-it-windows-registry-vs-winreg) ·
[The WOW64 gotcha](#the-wow64-gotcha) ·
[SMBIOS UUID and other WMI fields](#smbios-uuid-and-other-wmi-fields) ·
[Shelling out to PowerShell correctly](#shelling-out-to-powershell-correctly) ·
[A native WMI alternative](#a-native-wmi-alternative) ·
[Privileges](#privileges)

## `MachineGuid` in the registry

Windows generates a GUID at `HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Cryptography\MachineGuid`
during OS installation and never changes it afterward — it survives essentially any
hardware swap short of replacing the boot drive the OS is installed on (which is a
reinstall, not a swap). It's the single most stable, cheapest-to-read identifier on
Windows: a plain registry read, no subprocess, no WMI/COM initialization.

Two real caveats, both worth designing around rather than discovering in production:

- It is **regenerable**. An administrator (or a "privacy cleaner" tool, or sysprep with
  the wrong generalization flags) can reset it. It is not cryptographically tied to the
  physical hardware the way a CPU serial would be — it's OS-install state.
- On a small number of misconfigured or heavily locked-down images it can be **missing or
  all-zero**. Always have a fallback (SMBIOS UUID below) rather than treating registry
  read failure as fatal.

## Reading it: `windows-registry` vs `winreg`

Two real, current crates do this well. **`windows-registry`** (0.6.1) is the official
`windows-rs` project's registry crate — lighter dependency chain (`windows-link`,
`windows-result`, `windows-strings`, `windows-sys`), no legacy `winapi`. This is what the
actively-maintained `machine-uid` 0.6.0 crate uses internally:

```rust
// Cargo.toml: windows-registry = "0.6"
use windows_registry::LOCAL_MACHINE;

fn read_machine_guid() -> windows_registry::Result<String> {
    let key = LOCAL_MACHINE.open("SOFTWARE\\Microsoft\\Cryptography")?;
    let id = key.get_string("MachineGuid")?;
    Ok(id.trim().to_string())
}
```

**`winreg`** (0.56.0) is the older, still actively maintained (published 2026) third-party
crate — more ergonomic for general registry work (iterating keys/values, `chrono`/`serde`
features) if you need more than a single read:

```rust
// Cargo.toml: winreg = "0.56"
use winreg::enums::HKEY_LOCAL_MACHINE;
use winreg::RegKey;

fn read_machine_guid() -> std::io::Result<String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let crypto = hklm.open_subkey("SOFTWARE\\Microsoft\\Cryptography")?;
    let guid: String = crypto.get_value("MachineGuid")?;
    Ok(guid)
}
```

Either is fine. Prefer `windows-registry` for a fresh project (smaller dependency
footprint, actively developed by the same team as `windows-sys`/`windows-rs`); use
`winreg` if you're already depending on it elsewhere or want its richer key-manipulation
API. Do **not** reach for the old `winapi` crate directly for new code — it's legacy,
superseded by `windows-sys`/`windows-rs`, and is exactly what makes the unmaintained
`hardware-id` crate's dependency tree stale (see
`references/machine-uid-hardware-id-mid-crates.md`).

## The WOW64 gotcha

On 64-bit Windows, a **32-bit process** reading the registry without asking for the
64-bit view gets silently redirected by WOW64 to `Wow6432Node` (or an entirely different
logical view for some hives), which can return a *different* `MachineGuid`-shaped value
or fail to find the key at all. `machine-uid` 0.6.0's actual source handles this
correctly — this is the real, verified pattern to copy:

```rust
use windows_registry::LOCAL_MACHINE;
use windows_sys::Win32::Foundation::GetLastError;
use windows_sys::Win32::System::Registry::{KEY_READ, KEY_WOW64_64KEY};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, IsWow64Process};

fn is_wow64() -> Result<bool, Box<dyn std::error::Error>> {
    unsafe {
        let mut result: i32 = 0;
        if IsWow64Process(GetCurrentProcess(), &mut result) == 0 {
            return Err(format!("IsWow64Process failed: {}", GetLastError()).into());
        }
        Ok(result == 1)
    }
}

fn read_machine_guid_wow64_safe() -> Result<String, Box<dyn std::error::Error>> {
    // Ask for the 64-bit registry view specifically when we're a 32-bit
    // process running under WOW64 on a 64-bit OS — otherwise we can be
    // silently redirected to the wrong logical hive view.
    let flags = if is_wow64()? && cfg!(target_pointer_width = "32") {
        KEY_READ | KEY_WOW64_64KEY
    } else {
        KEY_READ
    };

    let key = LOCAL_MACHINE
        .options()
        .access(flags)
        .open("SOFTWARE\\Microsoft\\Cryptography")?;
    Ok(key.get_string("MachineGuid")?.trim().to_string())
}
```

`hardware-id` 0.3.0's Windows path does a plain `open_subkey_with_flags(..., KEY_QUERY_VALUE)`
with no WOW64 handling at all — fine for a 64-bit build (the common case today), a real
gap if you ever ship or support a 32-bit binary.

## SMBIOS UUID and other WMI fields

The registry `MachineGuid` is OS-install state; the **SMBIOS UUID** is closer to
hardware — it's read out of the SMBIOS "System Information" structure the firmware
exposes, surfaced through WMI as `Win32_ComputerSystemProduct.UUID`:

```powershell
(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID
```

Related fields worth collecting alongside it for a composite fingerprint (this is exactly
what the `mid` crate does — see the reference on crates):

```powershell
(Get-CimInstance -ClassName Win32_BIOS).SerialNumber
(Get-CimInstance -ClassName Win32_BaseBoard).SerialNumber
(Get-CimInstance -ClassName Win32_Processor).ProcessorId
```

**Real gotcha:** some motherboard vendors never populate the SMBIOS UUID field. On those
boards you get back `FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF` — a valid-looking UUID that is
identical across every machine with that board model. Never trust a single WMI field in
isolation; a composite of several (plus the registry `MachineGuid`, which doesn't have
this failure mode) tolerates any one field being garbage on a given board.

`Get-CimInstance` (PowerShell 3.0+, and available in PowerShell 7/Core) is Microsoft's
current recommended cmdlet. The older **`Get-WmiObject`** — which the `mid` crate's
current Windows path (`src/windows.rs` in `mid` 5.0.1) actually still uses — is
Windows-PowerShell-only (dropped from PowerShell Core/7's cmdlet set, though the bundled
`powershell.exe` on any Windows box remains Windows PowerShell 5.1 and still has it).
Prefer `Get-CimInstance` in code you write yourself.

## Shelling out to PowerShell correctly

If you go the shell-out route rather than a native WMI binding, two details matter for a
GUI app: suppress the console window, and don't block the UI thread on process spawn
latency (PowerShell startup itself is 100ms+).

```rust
use std::process::Command;

#[cfg(windows)]
fn run_hidden_powershell(script: &str) -> std::io::Result<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let output = Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()?;
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}
```

Passing **both** `-WindowStyle Hidden` *and* `CREATE_NO_WINDOW` is deliberate, not
redundant — this is the exact pattern the `mid` crate's internal `run_shell_command`
helper uses (verified by reading its source), because `-WindowStyle Hidden` alone can
still produce a visible flash on some Windows builds/terminal hosts; the process creation
flag is the belt to that suspenders.

## A native WMI alternative

The `wmi` crate (0.18.4 as of this writing) provides native COM-based WMI queries instead
of shelling out — no process spawn, but it pulls in COM initialization and a heavier
dependency footprint, and its exact current query API should be checked against
docs.rs before you commit to it (not independently compiled against here, since it's
Windows-only and this skill's examples were verified on a non-Windows build machine —
flagged as unconfirmed in detail). For a one-shot "read a few WMI fields at activation
time" use case, shelling out to `Get-CimInstance` (cacheable, called once) is usually
simpler to get right than wiring up COM apartment threading correctly; reach for `wmi`
if you're already doing heavier native Windows systems work elsewhere in the same binary.

## Privileges

Reading `HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Cryptography\MachineGuid` needs no special
privilege — it's readable by standard/authenticated users by default (only *writing* it
needs admin). Local, unauthenticated WMI queries against `root\cimv2` for read-only
inventory classes like `Win32_ComputerSystemProduct`/`Win32_BIOS` also work under a
standard user account on a stock Windows install. Where this can break: hardened
enterprise images (CIS/STIG security baselines, some EDR agents, tightly locked-down
kiosk builds) can restrict WMI/CIM namespace access via DCOM/AppLocker policy or
Group Policy. Always have the registry `MachineGuid` read as your fallback path when WMI
is unavailable — it has no equivalent lockdown surface in normal enterprise policy.
