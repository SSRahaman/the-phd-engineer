# Shipping `ReleaseSafe` for untrusted input

## The rule

Any code path an attacker's bytes reach — a network protocol parser, a file-format
loader, a deserializer, a CLI argument handler exposed to an untrusted caller, a
plugin/extension boundary — should be compiled `ReleaseSafe`, not
`ReleaseFast`/`ReleaseSmall`, by default. This is the production guidance the source
research plan states directly: *"secure commercial applications, particularly those
handling untrusted user input or encrypted network payloads, must default to
ReleaseSafe to maintain runtime resilience against malicious exploitation."*
`ReleaseSafe` is not a compromise "slow but safe" tier — per `zig build-exe --help`
it is literally "**Optimize for performance**, safety on": full LLVM optimization,
with the bounds/overflow/null/`unreachable` guards from
`references/safety-checks-and-undefined-behavior.md` left in place.

The trade being made is precise: an attacker who finds a bounds/overflow/null bug in
a `ReleaseSafe` binary gets a **panic** — your process aborts, which is a
denial-of-service, but the panic fires *before* any out-of-bounds memory is read into
a response, written past a buffer, or used to compute a pointer. The same bug in a
`ReleaseFast`/`ReleaseSmall` binary gets **silent continuation** on attacker-influenced
undefined behavior — which is the mechanism behind the classic memory-corruption bug
class (out-of-bounds reads that leak adjacent memory, out-of-bounds writes that
corrupt adjacent state). A crash you control the failure mode of is a much smaller
incident than a corruption you don't.

## Worked example: a length-prefixed parser, compiled all four ways

This is the shape of a real length-prefixed protocol or file-format field: a
declared length byte controls how many bytes get copied into a fixed buffer. The bug
(a missing clamp of `declared_len` against the actual buffer/payload sizes) is exactly
the bug class this guidance defends against.

```zig
const std = @import("std");

fn parsePacket(declared_len: u8, payload: []const u8) [8]u8 {
    var buf: [8]u8 = undefined;
    var i: usize = 0;
    // BUG (intentional, for this demo): trusts declared_len without clamping
    // it to buf.len or payload.len before indexing -- exactly the shape of a
    // real length-prefixed parsing vulnerability.
    while (i < declared_len) : (i += 1) {
        buf[i] = payload[i];
    }
    return buf;
}

pub fn main() !void {
    const payload = [_]u8{ 1, 2, 3 }; // real payload is only 3 bytes
    var declared_len: u8 = 200;       // attacker claims a 200-byte payload
    std.mem.doNotOptimizeAway(declared_len);
    declared_len = 200;
    const result = parsePacket(declared_len, &payload);
    std.debug.print("parsed = {any}\n", .{result});
}
```

**`Debug` and `ReleaseSafe`** — both panic at the very first bad access, `i == 3`
(the real payload's length), before any further damage:

```text
thread ... panic: index out of bounds: index 3, len 3
  ... in parsePacket (parser_demo)
        buf[i] = payload[i];
                        ^
  ... in main (parser_demo)
    const result = parsePacket(declared_len, &payload);
```

The process aborts. That's a denial-of-service against this one request/file — bad,
but bounded and loud.

**`ReleaseFast` and `ReleaseSmall`** — no panic, the loop runs all 200 iterations:

```text
parsed = { 1, 2, 3, 0, 0, 0, 0, 0 }
exit=0
```

Read that output carefully: it shows only `buf[0..8]`, and in *this specific*
compiled layout, `buf[3..7]` happened to come back as `0`. That is not a defined,
safe fallback — it's a coincidence of this toy program's stack layout on this build.
What actually happened, silently, underneath that 8-byte snapshot:

- Iterations `i = 3..7`: `payload[i]` is an **out-of-bounds read** past a 3-element
  array (payload only has indices `0..2`), written into `buf[i]` (still in-bounds for
  `buf`).
- Iterations `i = 8..199`: `payload[i]` is still an out-of-bounds read, and `buf[i]`
  is now **also** an out-of-bounds *write* — 192 more iterations of writing
  attacker-length-controlled data past the end of an 8-byte stack array, i.e. a stack
  buffer overflow, entirely unobserved because the function only returns `buf[0..8]`.

A toy demo happening to print unremarkable zeros is the trap, not the reassurance: in
a real, larger function, the memory adjacent to `buf` on the stack routinely holds
other locals, saved registers, or a return address, and the memory `payload` reads
past its end from could just as easily be a secret sitting in an adjacent buffer. The
visible output tells you nothing about what those 197 extra out-of-bounds iterations
actually touched — that's precisely what "undefined behavior" means: not "probably
fine," but "unspecified, and therefore not something you get to reason about."

## Fuzzing and CI guidance

`ReleaseSafe` turns silent corruption into a loud, attributable crash — pair that with
fuzzing so you find the crash *before* an attacker does, not after:

```bash
# in the module/build containing your parser's test blocks:
zig build --fuzz
```

`zig build --fuzz[=limit]` (confirmed in `zig build --help` on 0.16.0) continuously
mutates inputs against `test` blocks looking for a panic. Fuzz the parser compiled
`Debug` or `ReleaseSafe` — never `ReleaseFast`/`ReleaseSmall` — or the very panics the
fuzzer is trying to trigger and report are the checks those modes removed, and it
will report nothing while the corruption still happens underneath it.

In CI:

- Run the unit-test suite in `Debug` (default, fast iteration).
- Run it again in `ReleaseSafe` at least once (`zig build test -Doptimize=ReleaseSafe`)
  before cutting a release — `Debug` is unoptimized and can mask bugs that only
  surface once LLVM reorders/inlines code, even with safety still on.
- Never treat a green `zig build test -Doptimize=ReleaseFast` run as evidence of
  correctness on its own — see `references/setting-optimization-modes.md` for a
  verified repro of an overflow test that passes once safety is off.
- Pair with `std.testing.allocator` in tests touching parsed/untrusted data — it
  panics on leaks and invalid frees, which is a complementary defense to the
  spatial-safety checks discussed here (this skill is about build modes; allocator
  behavior is its own topic).

## Mixed strategies, when `ReleaseSafe` everywhere is genuinely too slow

Measure first — `ReleaseSafe` is fully optimized, so the gap to `ReleaseFast` is often
smaller than intuition suggests, and only large on check-dominated tight loops
(dense array/slice indexing, arithmetic in an inner loop). If profiling shows a real,
specific hot path costing you safety-check overhead **and** that path never touches
attacker-controlled data:

1. **Prefer `ReleaseSafe` for the whole binary**, and reach for
   `@setRuntimeSafety(false)` only around the specific proven-safe hot loop (see
   `references/set-runtime-safety-scoped-control.md`) — this keeps every
   attacker-reachable path checked by default, and makes the unsafe region a small,
   auditable, explicitly-commented exception.
2. If the numeric core is large enough that (1) is impractical, split it into its own
   module/artifact compiled `ReleaseFast`, and keep the parsing/deserialization
   module a separate compilation unit at `ReleaseSafe` (or force safety back on at
   the specific entry function with `@setRuntimeSafety(true)`) — see the per-module
   override pattern in `references/setting-optimization-modes.md`.
3. Re-run the fuzzer and the `ReleaseSafe` test pass after any such split — a
   trust-boundary function that silently gained an unsafe caller is exactly the
   regression this whole file exists to prevent.

Never use `ReleaseSmall` for attacker-reachable code purely to save space — the size
savings come from the same safety-off tradeoff as `ReleaseFast`, on top of losing
stack traces (see `references/releasesmall-embedded-and-firmware.md`), which also
makes any crash you do get harder to triage.
