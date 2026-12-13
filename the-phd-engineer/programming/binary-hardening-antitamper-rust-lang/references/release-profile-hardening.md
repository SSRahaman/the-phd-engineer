# Release-profile hardening: `[profile.release]`, and what Cargo doesn't strip for you

Contents: [The hardened profile block](#the-hardened-profile-block) ·
[Field-by-field](#field-by-field) · [`panic = "abort"` tradeoffs](#panic--abort-tradeoffs-unwind-tables-and-backtraces) ·
[Beyond Cargo: post-build stripping](#beyond-cargo-post-build-stripping-with-objcopystrip) ·
[Per-target notes](#per-target-notes-macos-and-windows) · [Verifying it worked](#verifying-it-worked)

## The hardened profile block

This is the starting point — every field here is real, current Cargo TOML, verified
against `doc.rust-lang.org/cargo/reference/profiles.html`:

```toml
[profile.release]
opt-level = 3          # or "z" if binary size matters more than raw speed
lto = "fat"             # cross-crate LTO; "true" is an alias for "fat"
codegen-units = 1        # forces single-CGU codegen so LTO has one shape to optimize
panic = "abort"          # no unwinding; smaller, more opaque control flow (see below)
strip = "symbols"        # equivalent to `strip = true`
debug = false            # no debuginfo at all (this is release's default, but be explicit)
debug-assertions = false # release default; keep explicit if other profiles flip it
overflow-checks = false  # release default; explicit here for the same reason
```

None of this is exotic — it's the same knob set performance-conscious teams already reach
for to shrink and speed up a release binary. The hardening angle is that **every one of
these fields also happens to destroy information a reverse engineer wants**: fewer
codegen units and fat LTO mean more cross-function inlining and reshaping (see
`references/llvm-optimization-and-decompilation.md`), `strip` removes the symbol table
that would otherwise hand Ghidra human-readable function names for free, and `panic =
"abort"` removes unwinding metadata that otherwise doubles as a function-boundary map
(see below). You get most of this for the price of a slower release build — the real
cost is compile time, not runtime performance.

## Field-by-field

| Field | Values | `dev` default | `release` default | Hardening note |
|---|---|---|---|---|
| `strip` | `"none"` \| `"debuginfo"` \| `"symbols"` \| `true` \| `false` | `"none"` | **`"none"`** | Cargo does **not** strip release builds by default — this surprises people. `true` ≡ `"symbols"`, `false` ≡ `"none"`. Stable since Rust **1.59.0**. |
| `lto` | `true`/`"fat"` \| `"thin"` \| `false` \| `"off"` | `false` | `false` | When `false`, Cargo still runs "thin **local** LTO" across the crate's own codegen units — *unless* `codegen-units = 1` or `opt-level = 0`, in which case no LTO runs at all. Cannot be set in profile overrides. |
| `codegen-units` | integer `> 0` | `256` | `16` | More units = more parallel compilation, but each unit is optimized in isolation — cross-unit inlining only happens through LTO. `1` forces everything through one optimization unit. |
| `panic` | `"unwind"` \| `"abort"` | `"unwind"` | **`"unwind"`** | Release does **not** default to `abort` either. Tests, benchmarks, build scripts, and proc-macros ignore this setting outright; a `panic="abort"` crate under test still forces its dependencies to build with `unwind`. Cannot be set in profile overrides. |
| `opt-level` | `0`,`1`,`2`,`3`,`"s"`,`"z"` | `0` | `3` | Cargo's own docs note explicitly: higher levels "may also change and rearrange the compiled code which may make it harder to use with a debugger" — that's a hardening property stated in the official reference, not a claim from this skill. |
| `overflow-checks` | `bool` | `true` | `false` | Leaving this `false` in release also avoids panics (and their associated `core::panicking::panic` symbol strings) on integer overflow paths — one less predictable panic-message string to grep for. |
| `debug` | `0`/`false`/`"none"`, `"line-directives-only"`, `"line-tables-only"`, `1`/`"limited"`, `2`/`true`/`"full"` | `true` (`"full"`) | `false` (`"none"`) | The named variants need Rust **1.71+**. `"none"` is already release's default — setting it explicitly just documents intent. |
| `debug-assertions` | `bool` | `true` | `false` | Off in release means any `debug_assert!`/`cfg(debug_assertions)` branches — which often carry the most human-readable diagnostic strings in a codebase — never make it into the shipped binary at all. |
| `split-debuginfo` | platform-specific string | — | platform default (`"unpacked"` on macOS when debug info is enabled) | Only matters if `debug` isn't `"none"`. If you ship debug info at all, verify you're not also shipping the split debug archive (`.dSYM` on macOS, a `.pdb` on Windows) alongside the binary. |
| `incremental` | `bool` | `true` | `false` | No hardening effect; listed for completeness. Incremental artifacts only apply to workspace/path members. |

## `panic = "abort"` tradeoffs: unwind tables and backtraces

`panic = "abort"` is listed in the source research as a hardening lever, and it is one —
but the mechanism is subtler than "smaller binary," and the exact current default
behavior is worth verifying rather than assuming:

- With `panic = "unwind"` (the default), the compiler emits **unwind tables**
  (`.eh_frame`/`.eh_frame_hdr` on ELF, `.gcc_except_table` for landing pads) so a panic
  can walk the stack and run `Drop` impls on the way up. These tables are, structurally, a
  **per-function map of stack-frame layout and code ranges** — exactly the kind of
  metadata a disassembler uses to recover function boundaries even from a fully stripped
  symbol table.
- With `panic = "abort"`, Rust has historically **not** generated that unwind info by
  default, because there's nothing to unwind to — this is a real, useful side effect: no
  `.eh_frame`, less free structure handed to the disassembler. Rust added
  `-C force-unwind-tables=yes` specifically as a way to *restore* tables under
  `panic=abort` when you still want readable backtraces for crash reporting.
- **Verify this before relying on it**: this exact default has been under active
  discussion in rustc (see `rust-lang/rust#143613`, "Fix backtraces with `-C
  panic=abort` on Linux; emit unwind tables by default," 2026) — the precise default for
  your target and toolchain version may not match older writeups. Check with `readelf -S
  target/release/mybin | grep eh_frame` (or `objdump -h`) on your actual build rather than
  assuming; if you need to force the tables off explicitly regardless of default, pass it
  via `RUSTFLAGS` or `.cargo/config.toml`:

```toml
# .cargo/config.toml
[build]
rustflags = ["-C", "force-unwind-tables=no"]
```

- Other real costs of `panic = "abort"`: `std::panic::catch_unwind` becomes unusable (a
  panic just aborts the process — there's nothing to catch), and if any part of your
  workspace builds a `cdylib`/`staticlib` consumed from C or another language, `abort`
  changes what a caller can assume about exception safety across the FFI boundary. Don't
  flip this globally without checking every crate in the workspace actually tolerates it.

## Beyond Cargo: post-build stripping with `objcopy`/`strip`

Cargo's `strip = "symbols"` removes the symbol table and (with `"debuginfo"`/`"symbols"`)
debug info — it does **not** necessarily remove `.comment` (compiler version string),
`.eh_frame`/`.eh_frame_hdr`/`.gcc_except_table` (unwind metadata, still present under
`panic="unwind"` or if force-unwind-tables is on), or `.note.*` (build-id, ABI tags) —
none of those are "symbols" or "debuginfo" in the strict ELF sense. A determined hardening
pass runs GNU `strip`/`objcopy` (or LLVM's `llvm-strip`/`llvm-objcopy`, matching your
target's toolchain) as an explicit step **after** `cargo build --release`:

```bash
# GNU binutils; swap for llvm-strip if you're on the LLVM toolchain
strip --strip-all \
      --remove-section='.comment' \
      --remove-section='.eh_frame*' \
      --remove-section='.gcc_except_table' \
      --remove-section='.note.*' \
      target/release/mybin
```

`--remove-section` accepts wildcards (`.eh_frame*` matches `.eh_frame` and
`.eh_frame_hdr`; `.note.*` matches every `.note.*` section), and you can exclude a
specific match with a leading `!` (e.g. `--remove-section='!.note.gnu.build-id'` to keep
just the build-id note if you rely on it for crash-report correlation). Script this as a
post-build step in CI (a `cargo xtask` target, a `Makefile` rule, or a shell script run
right after `cargo build --release --locked`) — don't fold it into `build.rs`, since
`build.rs` runs *before* the final binary is linked and can't see the artifact it's part
of producing (this exact bootstrap problem comes back in
`references/self-integrity-checks.md`).

## Per-target notes: macOS and Windows

- **macOS**: `split-debuginfo` defaults to `"unpacked"` when debug info is enabled,
  meaning debug info lands in loose `.o`-derived files rather than a single `.dSYM`
  bundle by default for some configurations — either way, with `debug = false` in
  release there's nothing to split out. If you ever run `dsymutil` manually or build with
  debug info on for a diagnostic build, remember the `.dSYM` is a separate artifact you
  must consciously choose not to ship.
- **Windows (MSVC)**: debug info goes to a `.pdb` file that is **already separate** from
  the `.exe` — `strip`/Cargo's `strip` field affects the PE's own symbol/debug directory,
  but the real control is simply: don't distribute the `.pdb` alongside the release
  binary. Treat the `.pdb` the same way you'd treat a source map for minified JS — useful
  for your own crash triage, a gift to an attacker if shipped.

## Verifying it worked

Don't trust the profile block — check the actual artifact:

```bash
file target/release/mybin                     # confirm "stripped" appears (ELF/Mach-O)
nm target/release/mybin 2>&1 | head            # expect "no symbols" after strip
objdump -h target/release/mybin                # list remaining sections; look for eh_frame/note/comment
strings target/release/mybin | wc -l           # compare before/after a hardening pass
```

A useful habit: run `strings target/release/mybin | wc -l` (or diff the full `strings`
output) before and after each hardening change lands in CI, and fail the build if the
count regresses upward past a threshold — it's a cheap, concrete regression test for
"did someone accidentally reintroduce debug info or an unobfuscated literal." `cargo
bloat --release` (a separate, commonly-used dev-dependency tool) is also worth running
periodically to see which symbols/crates dominate the binary — verify its current API on
crates.io before scripting against it, since it's a third-party tool outside Cargo itself.
