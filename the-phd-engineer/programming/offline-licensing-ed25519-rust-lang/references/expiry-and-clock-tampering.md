# Expiry enforcement and resisting clock tampering

A signature proves the payload is authentic and unmodified; it says nothing
about whether "now" is really now. This reference covers the naive expiry
check, exactly why it's bypassable, and a tested monotonic ratchet that
raises the bar without pretending to make client-side time trustworthy —
because it can't be, not with cryptography alone.

## `SystemTime`, not `Instant` — and why that's still not enough

Rust's standard library has two clock types with different guarantees:

- **`std::time::Instant`** is monotonic (never runs backward) but is opaque
  and **not comparable across process restarts or reboots** — you cannot
  persist an `Instant` to disk and compare it meaningfully after the process
  exits. It's the right tool for measuring elapsed time *within* a run, and
  the wrong tool for a persisted expiry check.
- **`std::time::SystemTime`** is wall-clock time, comparable across restarts
  (it's anchored to `UNIX_EPOCH`), which is what you need to compare against
  a fixed `expires_at` embedded in a license file — but the standard library
  is explicit that `SystemTime` is **not guaranteed monotonic**: NTP
  adjustments can move it, and critically, it's just whatever the OS reports,
  which a user with normal account privileges can set to anything they like.

The naive check:

```rust
use std::time::{SystemTime, UNIX_EPOCH};

let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
if now > payload.expires_at.unwrap_or(u64::MAX) {
    return Err(LicenseError::Expired { .. });
}
```

is correct as far as it goes, and is a completely reasonable choice for a
low-value product where the engineering cost of anything fancier isn't
justified — but it is trivially defeated by opening the system clock
settings and setting the date back before `expires_at`. No amount of
cryptography fixes this, because the signature was never making a claim
about time; it only vouches for the payload's *content*.

## The monotonic anti-rollback ratchet

The standard mitigation: persist the latest timestamp the application has
ever legitimately observed, and never let its notion of "now" move backward
relative to that stored value — even if the OS clock says otherwise.

```rust
pub mod clock {
    use std::io;
    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    pub fn effective_now(state_path: &Path) -> Result<u64, io::Error> {
        let wall_clock_now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();

        let last_seen: u64 = match std::fs::read_to_string(state_path) {
            Ok(s) => s.trim().parse().unwrap_or(0),
            Err(e) if e.kind() == io::ErrorKind::NotFound => 0,
            Err(e) => return Err(e),
        };

        // The ratchet: never let effective time move backward.
        let effective = wall_clock_now.max(last_seen);

        if let Some(parent) = state_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(state_path, effective.to_string())?;

        Ok(effective)
    }
}
```

This was compiled and exercised against a simulated rollback attack, not
just reasoned about. Sequence of real commands run against the compiled
binary:

```
$ cargo run -p demo-app -- license.json hwid...      # normal run
license OK: customer=cust_42 entitlements=[...]
$ cat .license-clock-state
1784403569                          # ratchet recorded the real current time

$ echo "9999999999" > .license-clock-state          # simulate: app already
                                                       # saw a far-future time
                                                       # (e.g. attacker advanced
                                                       # the clock once, or this
                                                       # is legitimately a very
                                                       # old install)
$ cargo run -p demo-app -- license.json hwid...      # now roll the REAL clock
                                                       # back — doesn't matter,
                                                       # ratchet already saw later
license rejected: license expired at 1900000000, effective time is 9999999999
$ cat .license-clock-state
9999999999                          # ratchet held the line, unaffected by
                                     # the OS clock's current value
```

`effective_now` returned the *stored* value, not the (lower) real wall-clock
reading, because the stored value was higher — exactly the property that
makes rolling the OS clock backward after the fact ineffective.

### What this does and doesn't protect against

Be precise about the actual guarantee, both in your own threat model and if
you ever describe this to a customer or auditor:

- **Protects against:** a user who has run your software at time T rolling
  the clock back to time T-minus-something afterward, to make an
  already-observed-as-expired license look unexpired again.
- **Does not protect against:** a user who, *before ever running your
  software for the first time*, sets the clock to a time before purchase
  and never advances it. The ratchet file doesn't exist yet on first run, so
  `last_seen` starts at 0 and `wall_clock_now` (however wrong) wins by
  default.
- **Mitigation for the first-run gap:** also floor `effective_now` at a
  build-time "not-before" timestamp — a constant baked in by your build
  pipeline (e.g. via a build script writing `OUT_DIR/build_time.rs`, or a
  value injected with `option_env!` at release time) representing when this
  specific binary was compiled. A clock claiming to be before the software
  it's running even existed is unambiguously wrong, and catching that case
  costs one more `.max()`.
- **The ratchet file itself is not protected storage.** A sufficiently
  motivated user can delete it and reset `last_seen` to 0, same as deleting
  any other local app-data file. This raises the bar (defeating it now
  requires understanding *and deliberately targeting* this specific
  mechanism, not just fat-fingering the system clock) rather than making
  rollback cryptographically impossible — which, again, is not something
  purely offline validation can ever fully deliver. Some commercial
  trialware products write redundant copies of this state to multiple OS
  locations (e.g. both a data-dir file and a registry key on Windows) to
  raise the cost of wiping every copy; that's a reasonable escalation if
  your risk tolerance calls for it, with diminishing returns past two or
  three redundant locations.

## Where to persist the ratchet file

Use a per-user application data directory, not a location next to the
binary (which may be read-only, e.g. under `/Applications` on macOS or
`Program Files` on Windows without elevation). The `dirs` crate's
`data_local_dir()` is the common, portable choice for "a place this specific
user's apps are expected to write small local state." Name the file
something that doesn't obviously announce its purpose to someone browsing
the directory looking for exactly this kind of file — mild
security-through-obscurity, but free.

## Grace periods

A hard cutoff the instant `now_unix > expires_at` is unforgiving of
legitimate clock skew — a wrong timezone, a VM that was suspended for a few
days and resumed with a stale clock before NTP catches up, a user in a
region with unreliable internet where NTP sync lags. Consider a layered
response instead of a single boolean:

```rust
match payload.expires_at {
    Some(exp) if now_unix > exp + GRACE_PERIOD_SECS => Err(LicenseError::Expired { .. }),
    Some(exp) if now_unix > exp => { warn_user_expiring_soon(); Ok(payload) }
    _ => Ok(payload),
}
```

A day or two of grace costs you very little in piracy exposure (someone
determined enough to fight the clock ratchet isn't meaningfully slowed down
by a 48-hour grace window) and meaningfully improves the experience for
legitimate users who hit an honest clock discrepancy.

## Optional: an online time check, strictly as an enhancement

If your product has *any* network access at all (even just to check for
updates), you can opportunistically cross-check the local clock against a
trusted external time source — an NTP query, or simply reading the `Date`
header from an HTTPS response to your own infrastructure. Treat this as
strictly best-effort: attempt it, and if it succeeds and disagrees
significantly with the local clock, treat that as a stronger signal of
tampering than the ratchet alone provides. **Never make this a hard
requirement** — if you block on it, you no longer have an offline product,
you've built an always-online one with extra steps, and you've thrown away
the exact property ("fully offline") this whole design was chosen for.

## Gotchas

- **`SystemTime::now().duration_since(UNIX_EPOCH)` returns a `Result`,**
  because `SystemTime` can theoretically be before the epoch (a badly-set
  clock). Don't `.unwrap()` this in code that runs on a machine you don't
  control — prefer `.unwrap_or_default()` (treats an invalid pre-epoch clock
  as time zero, which will simply look "expired," a safe failure direction)
  or propagate the error explicitly.
- **Don't use `Instant` for anything you intend to compare against a value
  written to disk in a previous run** — it isn't meaningful across process
  boundaries and comparing an `Instant` from a prior run against one from
  this run is not something the API even allows.
- **The ratchet only ever moves forward — including for legitimate reasons.**
  If a customer's clock was briefly wrong and then corrected, don't expect
  `effective_now` to "self-heal" downward; that's the entire point. Build
  your grace-period tolerance with this one-way property in mind.
