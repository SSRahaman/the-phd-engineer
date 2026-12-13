# Expiry enforcement and clock-tampering resistance

## `std.time.timestamp()` is gone in 0.16.0 — read this first

If you've written Zig before 2026, your instinct is `std.time.timestamp()`.
**It no longer exists.** Reading `lib/std/time.zig` at the real `0.16.0` tag
shows only unit constants (`ns_per_s`, `ms_per_s`, `epoch`, …) — every
time-*reading* function that used to live there in 0.15.x is gone. Wall-clock
and monotonic time both moved under the `std.Io` interface, consistent with
0.16's headline "I/O as an Interface" rework (the same rework that removed
`std.crypto.random` — see
`references/keypair-generation-and-key-management.md`). This is not a
deprecation with a grace period; it's an outright removal. Any expiry-checking
snippet you find that calls `std.time.timestamp()` predates April 2026 and
will not compile.

## The replacement: `std.Io.Clock`

Verified from `lib/std/Io.zig` (the `Clock` enum and `Timestamp` struct):

```zig
pub const Clock = enum {
    real,        // wall-clock, settable, NTP-adjusted — "Unix time"
    awake,       // monotonic, EXCLUDES suspend time (CLOCK_MONOTONIC-like)
    boot,        // monotonic, INCLUDES suspend time (CLOCK_BOOTTIME-like)
    cpu_process,
    cpu_thread,

    pub fn now(clock: Clock, io: Io) Io.Timestamp { ... }
};

pub const Timestamp = struct {
    nanoseconds: i96,
    pub fn toSeconds(t: Timestamp) i64 { ... }
    pub fn toMilliseconds(t: Timestamp) i64 { ... }
    pub fn durationTo(from: Timestamp, to: Timestamp) Duration { ... }
    // ...
};
```

The doc comment on `.real` is worth reading verbatim, because it is the exact
threat model this whole reference deals with: *"A **settable** system-wide
clock that measures real (i.e. wall-clock) time. This clock is affected by
discontinuous jumps in the system time (e.g., if the system administrator
manually changes the clock)... Timestamps... represent time elapsed since
1970-01-01T00:00:00Z... colloquially known as 'Unix time'."* Zig's own
standard library is telling you, in the doc comment, that this clock can be
walked backward by anyone with permission to change the system clock — which,
on a desktop machine you don't control, is the customer.

Getting the current time as a plain Unix-seconds integer — the same
representation your JSON `expires_at`/`issued_at` fields use, so it's directly
comparable with no conversion:

```zig
const now_unix: i64 = std.Io.Clock.now(.real, io).toSeconds();
```

(`std.Io.Clock.Timestamp.now(io, .real).raw.toSeconds()` is the same value via
the clock-tagged wrapper type, if you want to keep a `Clock.Timestamp` around
for later `durationTo`/`untilNow` arithmetic instead of a bare integer.)

## The naive check, and exactly why it's bypassable

```zig
// DON'T ship only this.
if (now_unix >= payload.expires_at) return error.LicenseExpired;
```

This is *correct* — it's not a bug, `.real` genuinely is Unix time and the
comparison is right. The problem is what it's trusting: a single, unverified
read of a clock the doc comment above explicitly says is user-settable. A
customer whose license expired yesterday sets their system clock back to last
month, runs your app, `now_unix` reads as "last month," `payload.expires_at`
(next month, say) is still in the future relative to the faked clock, and the
check passes. No cryptography was defeated — the signature still verifies
correctly, because the *payload* wasn't tampered with, only the environment's
notion of "now." This is why expiry is a business-logic problem layered on top
of, not solved by, Ed25519 verification — see the mental-model paragraph in
`SKILL.md`.

## A monotonic anti-rollback ratchet

The standard mitigation: **persist the highest wall-clock time you've ever
observed, and refuse to accept a `now` that's earlier than the last one you
saw.** A clock can be rolled back, but a ratchet that's been bumped forward
can't un-remember that it saw a later time.

```zig
const std = @import("std");

const RATCHET_FILE = "license-clock-state.bin"; // see note on storage below
const CLOCK_SKEW_TOLERANCE_SECONDS: i64 = 300; // absorb NTP jitter, leap-second slop

/// Call this once per run, before trusting `now_unix` for an expiry check.
/// Returns the value you should actually use as "now" for the expiry
/// comparison (it's `now_unix` on success — the point is the side effect of
/// detecting and persisting against rollback, and `error.ClockRollbackDetected`
/// when it catches one). Error set is inferred: it's whatever
/// `readFileAlloc`/`parseInt`/`writeFile` can actually fail with, plus the one
/// error this function adds itself — no need to hand-enumerate it.
pub fn ratchetedNow(
    io: std.Io,
    gpa: std.mem.Allocator,
    app_data_dir: std.Io.Dir,
    now_unix: i64,
) !i64 {
    const last_seen: ?i64 = readRatchet(io, gpa, app_data_dir) catch |err| switch (err) {
        error.FileNotFound => null, // first run ever — nothing to compare against
        else => |e| return e,
    };

    if (last_seen) |last| {
        if (now_unix + CLOCK_SKEW_TOLERANCE_SECONDS < last) {
            // The wall clock reads meaningfully EARLIER than the latest time
            // this app has ever observed on this machine. That's not normal
            // clock drift; that's someone turning the clock back.
            return error.ClockRollbackDetected;
        }
    }

    const high_water_mark = if (last_seen) |last| @max(last, now_unix) else now_unix;
    try writeRatchet(io, gpa, app_data_dir, high_water_mark);
    return now_unix;
}

fn readRatchet(io: std.Io, gpa: std.mem.Allocator, dir: std.Io.Dir) !i64 {
    const bytes = try dir.readFileAlloc(io, RATCHET_FILE, gpa, .limited(64));
    defer gpa.free(bytes);
    return std.fmt.parseInt(i64, std.mem.trim(u8, bytes, " \t\r\n"), 10);
}

fn writeRatchet(io: std.Io, gpa: std.mem.Allocator, dir: std.Io.Dir, value: i64) !void {
    const text = try std.fmt.allocPrint(gpa, "{d}", .{value});
    defer gpa.free(text);
    try dir.writeFile(io, .{ .sub_path = RATCHET_FILE, .data = text });
}
```

(`readFileAlloc`'s real error set is `Dir.ReadFileAllocError` — `File.OpenError
|| File.Reader.Error || Allocator.Error || error{StreamTooLong}`, which is
where `error.FileNotFound` above comes from; `writeFile`'s is
`Dir.WriteFileError` — `File.Writer.Error || File.OpenError`. Letting
`ratchetedNow`'s return type stay a bare `!i64` and letting the compiler infer
the full set is both less code and less brittle than hand-copying those names
into a union that has to be kept in sync by hand.)

Wire it into the check from `references/client-verification-and-tamper-resistance.md`
by replacing the raw `now_unix` used there with the return value of
`ratchetedNow` — treat `error.ClockRollbackDetected` the same way you treat
`error.LicenseExpired`: refuse to run, with a message that (unlike a generic
"license expired") tells the honest majority of users what actually
happened ("system clock appears to have moved backward — resync your clock
and try again") since a real NTP hiccup or timezone/DST misconfiguration can
trip this too.

### Strengthening it with the monotonic clock

`.real` can be rolled back by the user; `.awake`/`.boot` (per their doc
comments) explicitly **cannot** be set backward — they only move forward for
the lifetime of one boot. You can use that asymmetry to catch rollback
*within a single run*, not just across runs: read both clocks together at
startup and again right before the expiry check; if wall-clock time and
monotonic time disagree about which direction time moved, something is
actively manipulating the wall clock while your process is running.

```zig
pub fn detectMidRunRollback(io: std.Io, started_real: i64, started_awake_ns: i96) bool {
    const now_real = std.Io.Clock.now(.real, io).toSeconds();
    const now_awake_ns = std.Io.Clock.now(.awake, io).toNanoseconds();

    const real_delta = now_real - started_real; // can be negative if rolled back
    const awake_delta_positive = now_awake_ns >= started_awake_ns; // always true, barring overflow

    // Monotonic time always moved forward (or stayed put). If wall time
    // moved backward in the same interval, the wall clock was changed
    // while this process was running.
    return awake_delta_positive and real_delta < -CLOCK_SKEW_TOLERANCE_SECONDS;
}
```

This only catches rollback that happens *while your process is alive* — it
says nothing about a clock that was already rolled back before launch, which
is exactly what the persisted ratchet above is for. Use both: the ratchet for
across-runs protection, the dual-clock comparison for a cheap in-process
tripwire (e.g. a long-running license-gated background service).

## Being honest about the limits

- **The ratchet file is itself just a file on disk the user administers.**
  Deleting it resets the "first run ever" state (`last_seen == null`), which
  silently defeats the rollback check for one cycle. This raises the bar; it
  does not make rollback impossible. If you need a stronger guarantee, the
  state has to live somewhere the user can't trivially delete alongside your
  app's own data — OS keychain, a location outside your uninstaller's reach,
  or (for the strongest guarantee) a network check-in, which contradicts the
  fully-offline requirement this skill is scoped to. Say this plainly to
  whoever's deciding how much anti-rollback effort is worth it for your
  product; don't oversell the ratchet as unbypassable.
- **`CLOCK_SKEW_TOLERANCE_SECONDS` is a judgment call.** Too tight, and you'll
  false-positive on legitimate NTP corrections or a laptop waking from a long
  sleep with a stale RTC. Too loose, and you leave a rollback window an
  attacker can exploit repeatedly, a few minutes at a time. A few hundred
  seconds is a reasonable starting point; widen it if you see support tickets
  from users in regions with rougher NTP infrastructure.
- **This is a speed bump, not a wall**, exactly like the license file itself.
  Combine it with expiry windows short enough that a bypass is only ever
  worth a little (e.g. reduced-functionality trial semantics rather than
  "unlocks the whole product forever if you win the clock-rollback race"),
  and treat elaborate rollback defeats as a cost-of-doing-business, not a bug
  to chase forever.

## Cross-references

- The signature-verification step that must happen *before* any of this —
  `references/client-verification-and-tamper-resistance.md`.
- `std.Io.Dir.readFileAlloc`/`writeFile` used above, and `Io.Limit` —
  `references/json-parsing-and-base64-encoding.md` and
  `references/end-to-end-workspace-example.md`.
- Getting `io`/`gpa`/`app_data_dir` in `main` via `std.process.Init` —
  `references/keypair-generation-and-key-management.md`.
