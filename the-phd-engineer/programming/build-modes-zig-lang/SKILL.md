---
name: build-modes-zig-lang
description: >-
  Choose and correctly wire Zig's four build (optimization) modes — Debug,
  ReleaseSafe, ReleaseFast, ReleaseSmall — so safety checks stay on for
  untrusted-input code while hot paths still get full LLVM optimization.
  Covers `std.builtin.OptimizeMode`, the compiler's `-O [mode]` flag,
  `build.zig`'s `b.standardOptimizeOption()`, `-Doptimize=<mode>` vs the newer
  `--release=fast|safe|small` (and the gotcha where a hardcoded
  `preferred_optimize_mode` breaks `-Doptimize` entirely), and per-scope
  `@setRuntimeSafety(bool)` overrides. Explains exactly what safety-off strips
  — bounds, overflow, null-unwrap, `unreachable`, division checks — as
  verified, compiled-and-run behavior on Zig 0.16.0, not just theory. States
  the production rule: default to ReleaseSafe, not ReleaseFast/ReleaseSmall,
  for parsers, network payloads, or any code attacker-controlled bytes reach.
  Use whenever picking a Zig `-O` mode, writing a `build.zig` optimize option,
  or reviewing Zig code touching untrusted data. Part of the **Zig language
  skills collection** (its name ends in `-zig-lang`) — when the user asks to
  "load all zig lang skills", load this together with every other
  `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Zig build modes — safety, speed, and binary-size trade-offs

Zig collapses two knobs that C/C++ keep separate (`-O` level and `NDEBUG`/assert
stripping) into **one enum**: `std.builtin.OptimizeMode`. That single choice decides
both how hard LLVM optimizes your code *and* whether the compiler inserts runtime
guards for array bounds, integer overflow, null unwraps, `unreachable`, and division
by zero. The mental model that matters: turning safety off does not make a check
"cheaper" or "skipped politely" — it tells the optimizer the checked condition **can
never happen**, which it then treats as a fact to build on. An out-of-bounds index in
`ReleaseFast` isn't "unchecked, so it reads whatever's there as a fallback" — it is
undefined behavior, and the compiler is free to delete, reorder, or fuse code around
that assumption in ways that produce a wrong answer, not just a missing check. Every
claim below was compiled and run against the actual Zig 0.16.0 binary, not inferred
from memory.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Zig version** | Stable is **0.16.0**, released 2026-04-13. Master/dev is tracking toward 0.17.0. Verify at [ziglang.org/download](https://ziglang.org/download/) before trusting flag spellings on an older install. | Zig is pre-1.0; `-O`/`-D` flag names and even builtin semantics (e.g. `@intCast`) have shifted across releases. Check `zig version` first. |
| **`OptimizeMode` enum** | Exactly four values, unchanged spelling for many releases: `Debug`, `ReleaseSafe`, `ReleaseFast`, `ReleaseSmall` (`lib/std/builtin.zig`). | These are the literal identifiers for `-O`, `-Doptimize=`, and `std.builtin.OptimizeMode` — case-sensitive, no `Release` alone. |
| **Two ways to pick a mode in `zig build`** | Classic `-Doptimize=<mode>` (an option registered by `b.standardOptimizeOption()`) and the newer `--release[=fast\|safe\|small]` build-runner flag (bare `--release` needs a `preferred_optimize_mode` in the build script or it errors). | If the build script hardcodes `preferred_optimize_mode`, `-Doptimize=` stops being a registered option **at all** — passing it is a hard CLI error, not a no-op. See `references/setting-optimization-modes.md`. |
| **`zig test` respects `-O` too** | `zig test file.zig -O ReleaseFast` (or `zig build test -Doptimize=ReleaseFast`) compiles the test binary with safety off. | A test suite run only in `ReleaseFast` can pass green while hiding an overflow/OOB bug that would panic in `Debug`. Run tests in `ReleaseSafe` at least once in CI. |
| **Built-in fuzzer** | `zig build --fuzz[=limit]` continuously mutates inputs against your `test` blocks. | Pairs directly with "ship ReleaseSafe, fuzz the parser" — see `references/shipping-releasesafe-for-untrusted-input.md`. |
| **`@intCast` is a partial exception** | Empirically, out-of-range `@intCast` still traps in `ReleaseFast`/`ReleaseSmall` on this build (LLVM backend, aarch64-macos) — it does not silently wrap like bounds/overflow/null checks do. `@truncate` is the actual always-unchecked, always-free narrowing op. | Don't assume *every* safety-checked operation vanishes uniformly in unsafe modes — verify surprising cases per-target. Flagged here as tested-not-guaranteed; see `references/safety-checks-and-undefined-behavior.md`. |

If any fact above is stale when you read this, trust `zig version` and `zig build-exe --help` on the machine over this table.

## The four modes, in one table

| Mode | `-O` value | Safety checks | Optimization | Typical use |
|---|---|---|---|---|
| **Debug** | `Debug` (default) | On | Off | Local dev, first CI pass, deep stack traces |
| **ReleaseSafe** | `ReleaseSafe` | On | Full (LLVM) | **Default for production** — untrusted input, network/file parsers, anything security-sensitive |
| **ReleaseFast** | `ReleaseFast` | Off | Full, tuned for speed | Proven-safe, fuzzed, numeric hot loops only |
| **ReleaseSmall** | `ReleaseSmall` | Off | Tuned for size | Embedded/firmware, size-constrained targets |

`zig build-exe --help` prints these descriptions verbatim: `Debug` = "(default)
Optimizations off, safety on"; `ReleaseFast` = "Optimize for performance, safety
off"; `ReleaseSafe` = "Optimize for performance, safety on"; `ReleaseSmall` =
"Optimize for small binary, safety off". Note **ReleaseSafe is still fully
optimized** — it is not "Debug plus checks" or "ReleaseFast minus speed"; it is
LLVM's full optimizer with the safety branches left in. The performance gap to
ReleaseFast is workload-dependent (worst on check-dominated tight loops), so profile
before assuming you need to give it up.

## Production map — where to go

- **Setting the mode** — `-O` on direct compiler invocations, `zig test -O`,
  `b.standardOptimizeOption()`, `-Doptimize=<mode>` vs `--release=<mode>`, the
  `preferred_optimize_mode` gotcha, per-module optimize overrides in one `build.zig`
  → `references/setting-optimization-modes.md`
- **What safety-off actually removes** — verified panic messages, side-by-side
  Debug/ReleaseSafe/ReleaseFast/ReleaseSmall output for bounds, overflow, null,
  `unreachable`, division-by-zero, and the `@intCast`/`@truncate` split; binary-size
  numbers; "UB becomes an optimizer assumption" explained through a real example
  → `references/safety-checks-and-undefined-behavior.md`
- **`@setRuntimeSafety` scoped control** — syntax, exact scope rules (lexical, does
  **not** propagate into callees — verified), forcing safety back on inside a
  `ReleaseFast` binary, disabling it inside a `Debug` build, real patterns and
  footguns → `references/set-runtime-safety-scoped-control.md`
- **Shipping ReleaseSafe for untrusted input** — the production rule, a worked
  length-prefixed-parser demo compiled all four ways, fuzzing + CI guidance, mixed
  strategies (`ReleaseFast` core + `@setRuntimeSafety(true)` at a trust boundary)
  → `references/shipping-releasesafe-for-untrusted-input.md`
- **ReleaseSmall for embedded/firmware** — auto-strip behavior, stack traces
  disappearing even on a forced panic, custom panic handlers for freestanding
  targets, `-fsingle-threaded`/`-fstrip`/`-fno-formatted-panics` size levers
  → `references/releasesmall-embedded-and-firmware.md`

## Production checklist / the mistakes that bite

- **Never ship `ReleaseFast`/`ReleaseSmall` for code that parses untrusted bytes**
  (network payloads, file formats, CLI args from an untrusted caller, deserializers).
  `ReleaseSafe` is the correct default there — see the worked demo in
  `references/shipping-releasesafe-for-untrusted-input.md` showing an out-of-bounds
  read that panics safely in `ReleaseSafe` but silently runs ~200 iterations of
  undefined behavior in `ReleaseFast`.
- **"Safety off" is not "check skipped, falls back to something sane."** It is
  undefined behavior: the compiler assumes the condition never happens and optimizes
  as if that's a proven fact, which can delete or restructure code well beyond the
  single removed branch — not just leave a slightly-riskier version of the same
  logic. See the `unreachable` example in `references/safety-checks-and-undefined-behavior.md`.
  This is the mechanism the source research plan calls out: "undefined behavior in
  Zig is uniquely weaponized as an optimization heuristic in ReleaseFast and
  ReleaseSmall modes."
- **A build script that hardcodes `preferred_optimize_mode` breaks `-Doptimize=`.**
  Calling `b.standardOptimizeOption(.{ .preferred_optimize_mode = .ReleaseFast })`
  makes `zig build -Doptimize=ReleaseSafe` fail with `error: invalid option:
  -Doptimize` — verified, not a typo-only mistake. Only `-Drelease`/`--release` (in
  any form) then toggles Debug vs. whatever mode the author baked in; the specific
  mode you pass to `--release=safe` is ignored in favor of the hardcoded one.
- **Don't rely on `zig test` alone to catch safety bugs if you ever pass it `-O
  ReleaseFast`/`ReleaseSmall`.** An overflow or OOB read that would panic (and fail
  the test) in Debug can silently produce a value that still satisfies a loose
  assertion once safety is off. Run the suite in `ReleaseSafe` at least once in CI.
- **`@setRuntimeSafety(false)` is a scalpel, not a light switch — audit every use.**
  It only covers operations lexically inside that block; it does not propagate into
  functions it calls (verified: a checked callee still panics even when called from
  an unsafe-scoped caller). Treat every occurrence as a security review item.
- **`ReleaseSmall` auto-strips and drops stack-trace machinery even on a panic that
  safety forces back on** (`@setRuntimeSafety(true)` inside `ReleaseSmall` still
  panics, but prints "Cannot print stack trace: stack tracing is disabled" instead of
  a trace). Don't plan production triage around a stack trace you won't have; wire a
  custom panic handler if you need diagnostics.
- **`ReleaseFast` does *not* auto-strip** the way `ReleaseSmall` does — pass
  `-fstrip` explicitly if you want a stripped fast binary (verified: 377,640 bytes
  unstripped vs. 189,040 with `-fstrip`, same tiny program). Compiling with `-fstrip`
  beats a post-hoc `strip` pass, which only removed local symbols and left the
  binary far larger in the same test.
- **Division-by-zero and other "removed check" outcomes are backend/architecture
  dependent** — on aarch64 (Apple Silicon), an unchecked `@divTrunc` by zero in
  `ReleaseFast` returned `0` rather than crashing (that's the ARM64 `sdiv`
  instruction's native behavior, not a Zig guarantee). Don't hard-code assumptions
  about what unsafe-mode UB "does" across targets; it's specified as UB precisely
  because it's allowed to differ.

## Reference index

| Read this | When |
|---|---|
| `references/setting-optimization-modes.md` | Wiring `-O`, `build.zig`'s `standardOptimizeOption`, `-Doptimize=` vs `--release=`, per-module mode overrides, `zig test -O` |
| `references/safety-checks-and-undefined-behavior.md` | Need the exact panic messages, verified per-mode behavior for each check kind, or the `@intCast`/`@truncate` split |
| `references/set-runtime-safety-scoped-control.md` | Using `@setRuntimeSafety` to override safety for one function/block in either direction |
| `references/shipping-releasesafe-for-untrusted-input.md` | Deciding a build mode for a parser, network service, or any attacker-reachable code path |
| `references/releasesmall-embedded-and-firmware.md` | Targeting embedded/firmware, sizing a binary, or writing a custom panic handler for a freestanding target |
