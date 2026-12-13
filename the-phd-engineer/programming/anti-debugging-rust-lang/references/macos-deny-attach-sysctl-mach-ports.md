# macOS: `PT_DENY_ATTACH`, `sysctl`/`P_TRACED`, and Mach exception ports

Contents: [Three independent signals](#three-independent-signals) ·
[`PT_DENY_ATTACH`](#pt_deny_attach) ·
[`sysctl` and `P_TRACED`](#sysctl-and-p_traced) ·
[Mach exception ports](#mach-exception-ports) ·
[Pitfalls](#pitfalls)

## Three independent signals

macOS (XNU) gives you three structurally different ways to notice a debugger, layered
here from most-supported to least-stable:

1. **`ptrace(PT_DENY_ATTACH)`** — an Apple-private `ptrace(2)` request. Actually
   supported and exported by the `libc` crate.
2. **`sysctl` + `P_TRACED`** — reads the same `p_flag` bit LLDB/Instruments themselves
   would see, via the general-purpose `sysctl(3)` process-info MIB. Corroborating, not
   primary — see the caveat below.
3. **Mach exception ports** — LLDB registers itself as the process's breakpoint
   exception handler; you can ask the kernel who's registered.

Real macOS malware uses exactly the first two together: MITRE ATT&CK's T1622 page cites
**ThiefQuest** invoking `sysctl` to check `P_TRACED` *and* calling
`ptrace(PT_DENY_ATTACH)`.

## `PT_DENY_ATTACH`

```rust
#[cfg(target_os = "macos")]
fn deny_attach() {
    unsafe {
        // Request 31 (0x1f) — not part of POSIX ptrace(2), Apple-specific.
        // `libc` 0.2.x exports it directly on Apple targets:
        // `pub const PT_DENY_ATTACH: c_int = 31;` — no need to hardcode it
        // yourself (older write-ups predate this and tell you to).
        // pid/addr/data are ignored for this request, same convention as
        // PT_TRACE_ME.
        libc::ptrace(libc::PT_DENY_ATTACH, 0, std::ptr::null_mut(), 0);
    }
}
```

Semantics, which differ depending on timing:

- Call it **before** anything has attached: the kernel sets a flag on your process that
  makes every *future* attach attempt fail on the debugger's side (LLDB reports a
  failure attaching).
- Call it while a tracer is **already** attached: the kernel kills the calling process
  outright instead (commonly reported with an exit status matching `ENOTSUP`). This is
  why the idiomatic pattern is to call `deny_attach()` as early as possible in `main()`
  — before any window in which a debugger could have already attached — rather than
  treating it as something you can safely call late and just get a clean boolean
  result from.

`nix`'s `sys::ptrace::Request` enum on `x86_64-apple-darwin` does **not** include
`PT_DENY_ATTACH` (it has `PT_TRACE_ME`, `PT_ATTACH`, `PT_DETACH`, etc., but stops short
of the Apple-private requests) — use `libc::ptrace` directly as above, not `nix`, for
this specific call.

## `sysctl` and `P_TRACED`

```rust
#[cfg(target_os = "macos")]
fn is_traced_via_sysctl() -> bool {
    // Not exported by name from the `libc` crate — this value comes from
    // Apple's <sys/proc.h> (the kp_proc.p_flag bit LLDB/Instruments set).
    const P_TRACED: i32 = 0x0000_0800;

    let mut mib: [libc::c_int; 4] = [
        libc::CTL_KERN,
        libc::KERN_PROC,
        libc::KERN_PROC_PID,
        std::process::id() as libc::c_int,
    ];
    let mut info: libc::kinfo_proc = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of::<libc::kinfo_proc>();

    let ret = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as u32,
            &mut info as *mut _ as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };

    ret == 0 && (info.kp_proc.p_flag & P_TRACED) != 0
}
```

`CTL_KERN`, `KERN_PROC`, `KERN_PROC_PID`, and the `kinfo_proc` struct (with its nested
`kp_proc` field) are all exported by the `libc` crate on Apple targets — `kinfo_proc`'s
`.kp_proc.p_flag` access pattern above matches how other real Rust projects (e.g.
`rust-psutil`) already read this same struct for process info. Two things to flag
explicitly:

- **`P_TRACED` itself is not a named export of `libc`.** Its value (`0x800`) is
  well-attested across Apple's own `<sys/proc.h>`, multiple independent reverse
  engineering write-ups, and the MITRE ThiefQuest citation above — but you're defining
  it locally, the same way `PT_DENY_ATTACH` itself used to require before `libc` added
  it. If a future `libc` release exports it by name, prefer that over the local
  `const`.
- **`kinfo_proc`'s layout is not a stable, versioned ABI.** Apple documents the
  `sysctl` process-info structures as effectively private, and has reshaped them across
  major OS releases historically. Treat this check as a **secondary, corroborating**
  signal you re-validate after OS upgrades — `PT_DENY_ATTACH` above is the
  actually-supported primitive to lean on.

## Mach exception ports

LLDB installs itself as the handler for breakpoint exceptions on the process it's
debugging. `task_get_exception_ports` lets you ask the kernel whether a handler is
currently registered for `EXC_MASK_BREAKPOINT`:

```rust
#[cfg(target_os = "macos")]
fn has_breakpoint_exception_handler() -> bool {
    use mach2::exception_types::EXC_MASK_BREAKPOINT;
    use mach2::kern_return::KERN_SUCCESS;
    use mach2::traps::mach_task_self;

    unsafe {
        let mut masks = [0u32; 1];
        let mut ports = [0u32; 1];
        let mut behaviors = [0i32; 1];
        let mut flavors = [0i32; 1];
        let mut count: u32 = 1;

        let kr = mach2::task::task_get_exception_ports(
            mach_task_self(),
            EXC_MASK_BREAKPOINT,
            masks.as_mut_ptr(),
            &mut count,
            ports.as_mut_ptr(),
            behaviors.as_mut_ptr(),
            flavors.as_mut_ptr(),
        );

        kr == KERN_SUCCESS && count > 0 && ports[0] != 0
    }
}
```

`task_get_exception_ports`'s signature — `(task_t, exception_mask_t,
exception_mask_array_t, *mut mach_msg_type_number_t, exception_handler_array_t,
exception_behavior_array_t, exception_flavor_array_t) -> kern_return_t` — is verified
against `mach2` 0.6.0's published docs, and `EXC_MASK_BREAKPOINT` is confirmed present
in its `exception_types` module. The exact submodule that re-exports each individual
type alias (`exception_types` vs. `port` vs. `message` vs. `traps`) can shift slightly
between `mach2` versions; if a `use` path above doesn't resolve against the version you
pin, run `cargo doc -p mach2 --open` and search for the symbol rather than guessing —
the call shape itself is stable.

## Pitfalls

- **A crash-reporting/minidump crate can itself briefly `ptrace`-attach** to capture
  state after a fault. If you use one alongside `PT_DENY_ATTACH`, verify explicitly
  that its attach path doesn't collide with (and get killed by) your own check —
  test the combination, don't assume.
- **Notarization and code-signing are a separate concern from anything here.** A
  notarized, hardened-runtime release build can still behave differently under `lldb`
  than an ad-hoc-signed dev build with respect to some entitlements-gated behavior —
  test the actual shipped, notarized binary, not just a local `cargo build --release`.
- **SIP (System Integrity Protection)** further restricts debugging of
  Apple/system-owned processes; it doesn't materially change these checks for your own
  third-party binary, but don't assume behavior you observe with SIP disabled during
  development matches what a real attacker sees against your notarized release.
- **Don't rely on `sysctl`/`P_TRACED` alone.** It's cheap and useful as a
  cross-check, but `PT_DENY_ATTACH`'s kill-on-already-traced behavior is the
  actually-hardened primitive; design so a `sysctl` layout change (a real, historically
  observed risk on major macOS upgrades) degrades you to "one fewer corroborating
  signal," not "no protection at all."
