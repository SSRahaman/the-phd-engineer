# Windows: `IsDebuggerPresent`, the PEB, and `NtQueryInformationProcess`

Contents: [Layering, weakest to strongest](#layering-weakest-to-strongest) ·
[Cargo features](#cargo-features) · [`IsDebuggerPresent`](#isdebuggerpresent) ·
[`CheckRemoteDebuggerPresent` on yourself](#checkremotedebuggerpresent-on-yourself) ·
[The PEB: `BeingDebugged` and `NtGlobalFlag`](#the-peb-beingdebugged-and-ntglobalflag) ·
[`NtQueryInformationProcess`: the debug-object trio](#ntqueryinformationprocess-the-debug-object-trio) ·
[A note on heap flags](#a-note-on-heap-flags-legacy-and-version-dependent) ·
[Pitfalls](#pitfalls)

## Layering, weakest to strongest

Every technique here is public knowledge, and every unpacking tutorial teaches patching
the first one. Windows is the OS where layering independent checks matters most,
because the easy ones are *so* easy to defeat:

1. `IsDebuggerPresent()` — one function call, checks the PEB's `BeingDebugged` byte.
   Trivially patched (flip one byte, or hook the IAT entry).
2. `CheckRemoteDebuggerPresent()` — same underlying signal, different API surface, so
   an attacker has to patch/hook it separately.
3. PEB `NtGlobalFlag` — set by the loader specifically when a process is *created*
   under a debugger, not just currently attached. Costs an attacker more to find.
4. `NtQueryInformationProcess` with `ProcessDebugPort`/`ProcessDebugObjectHandle`/
   `ProcessDebugFlags` — undocumented NTAPI, not exposed via any high-level Win32
   function, so generic "hide the debugger" tools have to specifically know about it.

MITRE ATT&CK's T1622 page cites `IsDebuggerPresent()`/`NtQueryInformationProcess()`/PEB
`BeingDebugged` by name as the standard Windows trio; real malware samples split across
all of them — AsyncRAT uses `CheckRemoteDebuggerPresent`, DarkGate checks PEB
`BeingDebugged`, Pikabot layers debugger and breakpoint checks together.

## Cargo features

```toml
[dependencies]
windows = { version = "0.62", features = [
    "Win32_Foundation",
    "Win32_System_Diagnostics_Debug",
    "Win32_System_Threading",
    "Wdk_System_Threading",
] }
```

`Wdk_System_Threading` is what pulls in `NtQueryInformationProcess` — it lives under
`windows::Wdk`, Microsoft's namespace for internal/undocumented NTAPI bindings, not
`windows::Win32`. That's a meaningful signal on its own: Microsoft ships the binding
but doesn't commit to its behavior the way it does for a documented Win32 API.

## `IsDebuggerPresent`

```rust
#[cfg(target_os = "windows")]
fn is_debugger_present() -> bool {
    unsafe { windows::Win32::System::Diagnostics::Debug::IsDebuggerPresent().as_bool() }
}
```

`IsDebuggerPresent() -> BOOL` takes no arguments and can't fail — it's a direct PEB
read under the hood, which is exactly why it's both trivial to call and trivial to
defeat (see [Pitfalls](#pitfalls)).

## `CheckRemoteDebuggerPresent` on yourself

```rust
#[cfg(target_os = "windows")]
fn is_remote_debugger_present() -> bool {
    use windows::Win32::Foundation::BOOL;
    use windows::Win32::System::Diagnostics::Debug::CheckRemoteDebuggerPresent;
    use windows::Win32::System::Threading::GetCurrentProcess;

    let mut present = BOOL(0);
    unsafe {
        // "Remote" just means "some other component" — passing our own
        // pseudo-handle checks whether a debugger is attached to *this*
        // process, same as IsDebuggerPresent, through a different API.
        let _ = CheckRemoteDebuggerPresent(GetCurrentProcess(), &mut present);
    }
    present.as_bool()
}
```

`CheckRemoteDebuggerPresent(hprocess: HANDLE, pbdebuggerpresent: *mut BOOL) ->
windows::core::Result<()>` — the `Result` return is windows-rs's idiomatic wrapping of
the underlying `BOOL`-plus-`GetLastError()` convention for *whether the call itself
succeeded*; the actual debugger-present answer comes back through the out-pointer,
which is why the function is still worth calling even though it's checking the same
underlying fact as `IsDebuggerPresent` — it forces an attacker to separately locate and
patch this call site too.

## The PEB: `BeingDebugged` and `NtGlobalFlag`

Both fields live in the Process Environment Block, an internal (not Microsoft-modeled
in `windows-rs`, since it's undocumented) structure. Get its address the supported way
— through `NtQueryInformationProcess` with `ProcessBasicInformation` — then do raw
offset reads:

```rust
#[cfg(target_os = "windows")]
mod peb_checks {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation};
    use windows::Win32::System::Threading::{GetCurrentProcess, PROCESS_BASIC_INFORMATION};

    /// PEB.BeingDebugged: one byte at offset 0x02, stable across x86 and
    /// x64, unchanged since Windows XP.
    const PEB_BEING_DEBUGGED_OFFSET: usize = 0x02;

    /// PEB.NtGlobalFlag: 4 bytes; the offset differs by pointer width.
    #[cfg(target_pointer_width = "64")]
    const PEB_NT_GLOBAL_FLAG_OFFSET: usize = 0xBC;
    #[cfg(target_pointer_width = "32")]
    const PEB_NT_GLOBAL_FLAG_OFFSET: usize = 0x68;

    /// Set on NtGlobalFlag only for a process created under a debugger:
    /// FLG_HEAP_ENABLE_TAIL_CHECK (0x10) | FLG_HEAP_ENABLE_FREE_CHECK (0x20)
    /// | FLG_HEAP_VALIDATE_PARAMETERS (0x40).
    const DEBUGGER_NT_GLOBAL_FLAG_MASK: u32 = 0x70;

    /// `PROCESS_BASIC_INFORMATION.PebBaseAddress` is an opaque pointer in
    /// windows-rs (Microsoft doesn't publish a `PEB` struct) — cast it to a
    /// raw byte pointer before doing manual offset math.
    fn peb_base_address() -> Option<*const u8> {
        unsafe {
            let mut info: PROCESS_BASIC_INFORMATION = std::mem::zeroed();
            let mut returned = 0u32;
            let status = NtQueryInformationProcess(
                GetCurrentProcess(),
                ProcessBasicInformation,
                &mut info as *mut _ as *mut c_void,
                size_of::<PROCESS_BASIC_INFORMATION>() as u32,
                &mut returned,
            );
            if status.is_ok() {
                Some(info.PebBaseAddress as *const u8)
            } else {
                None
            }
        }
    }

    pub fn peb_being_debugged() -> bool {
        peb_base_address()
            .map(|peb| unsafe { *peb.add(PEB_BEING_DEBUGGED_OFFSET) != 0 })
            .unwrap_or(false)
    }

    pub fn peb_nt_global_flag_set() -> bool {
        peb_base_address()
            .map(|peb| unsafe {
                let flag = *(peb.add(PEB_NT_GLOBAL_FLAG_OFFSET) as *const u32);
                (flag & DEBUGGER_NT_GLOBAL_FLAG_MASK) == DEBUGGER_NT_GLOBAL_FLAG_MASK
            })
            .unwrap_or(false)
    }
}
```

`ProcessBasicInformation` is confirmed exposed as a top-level constant in
`windows::Wdk::System::Threading` (of type `PROCESSINFOCLASS`) rather than as an enum
variant you qualify a path through — the debug-specific class values below follow the
same generated pattern.

## `NtQueryInformationProcess`: the debug-object trio

```rust
#[cfg(target_os = "windows")]
mod debug_object_checks {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessDebugFlags, ProcessDebugObjectHandle,
        ProcessDebugPort,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;

    /// ProcessDebugPort (class 7): the returned value is -1 (all bits set)
    /// when a debugger is attached, 0 otherwise.
    pub fn has_debug_port() -> bool {
        unsafe {
            let mut port: isize = 0;
            let mut returned = 0u32;
            let status = NtQueryInformationProcess(
                GetCurrentProcess(),
                ProcessDebugPort,
                &mut port as *mut _ as *mut c_void,
                size_of::<isize>() as u32,
                &mut returned,
            );
            status.is_ok() && port == -1
        }
    }

    /// ProcessDebugObjectHandle (class 0x1E, undocumented): success with a
    /// nonzero handle means a kernel debug object — and therefore a
    /// debugger — exists for this process. Queried as a raw pointer-sized
    /// buffer so this doesn't depend on windows-rs's internal `HANDLE`
    /// representation.
    pub fn has_debug_object_handle() -> bool {
        unsafe {
            let mut handle: *mut c_void = std::ptr::null_mut();
            let mut returned = 0u32;
            let status = NtQueryInformationProcess(
                GetCurrentProcess(),
                ProcessDebugObjectHandle,
                &mut handle as *mut _ as *mut c_void,
                size_of::<*mut c_void>() as u32,
                &mut returned,
            );
            status.is_ok() && !handle.is_null()
        }
    }

    /// ProcessDebugFlags (class 0x1F, undocumented): inverted logic — this
    /// reflects EPROCESS.NoDebugInherit negated, so a returned value of `0`
    /// means a debugger is present, nonzero means it isn't.
    pub fn debug_flags_indicate_debugger() -> bool {
        unsafe {
            let mut flags: u32 = 1;
            let mut returned = 0u32;
            let status = NtQueryInformationProcess(
                GetCurrentProcess(),
                ProcessDebugFlags,
                &mut flags as *mut _ as *mut c_void,
                size_of::<u32>() as u32,
                &mut returned,
            );
            status.is_ok() && flags == 0
        }
    }
}
```

`ProcessDebugPort` (`7`), `ProcessDebugObjectHandle` (`0x1E`/`30`), and
`ProcessDebugFlags` (`0x1F`/`31`) are the standard, widely corroborated
`PROCESSINFOCLASS` values for these checks (cross-referenced against multiple
independent reverse-engineering references, consistent with the `ProcessBasicInformation
= 0` pattern confirmed directly against `windows-rs`'s docs). If a name doesn't resolve
against the exact `windows` version you pin, `cargo doc -p windows --open` and search
`Wdk::System::Threading` — the generated constant set is regenerated from Microsoft's
own metadata and can gain/rename entries between releases.

## A note on heap flags (legacy, and version-dependent)

Beyond `NtGlobalFlag`, the process heap's own `Flags`/`ForceFlags` fields get set the
same way when a process is created under a debugger — but their offset from the heap
base **changes by Windows version** (pre-Vista vs. Vista+) as well as by pointer width,
which makes this meaningfully more fragile than everything else in this file. It's
documented in reverse-engineering references (e.g. Check Point's anti-debug technique
write-ups) if you need it, but given the version-dependence, treat it as a check to add
only after the PEB/`NtQueryInformationProcess` layers above, and validate the offsets
you use against the specific Windows versions you actually ship on.

## Pitfalls

- **`IsDebuggerPresent`/`BeingDebugged` alone stops nobody.** It's step one in every
  "how to bypass anti-debug" tutorial. Never ship it as your only check.
- **A pure 64-bit build only has one PEB to worry about.** If you ever ship a 32-bit
  build that can run under WOW64, be aware a WOW64 process has *two* PEBs (a native
  64-bit one and a 32-bit one at a different address) — the offsets above are for the
  native, non-WOW64 case.
- **`NTSTATUS.is_ok()` checks the NT status code, not `GetLastError()`.** Don't mix the
  two error models when you extend these checks — Win32-style calls
  (`CheckRemoteDebuggerPresent`) and Nt-style calls (`NtQueryInformationProcess`) report
  failure differently.
- **These are undocumented NTAPI values living under `windows::Wdk`, not `Win32`.**
  Microsoft can restrict or change behavior around them without the same
  backward-compatibility bar as a documented Win32 export — don't assume forever
  stability the way you reasonably can for `IsDebuggerPresent`.
- **Test against real EDR/AV agents your enterprise customers run**, not just a clean
  VM. Debugger-detection code overlaps with the exact heuristics T1622 documents
  adversaries using; a legitimately signed commercial binary occasionally trips a
  heuristic scanner for doing the same syscalls malware does for different reasons.
