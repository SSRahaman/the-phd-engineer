# LLVM optimization vs. decompilers: what release mode already buys you for free

Contents: [The pipeline](#the-pipeline) · [Monomorphization: generics vs. `dyn Trait`](#monomorphization-generics-vs-dyn-trait) ·
[Inlining erases call boundaries](#inlining-erases-call-boundaries) ·
[Dead-code elimination is double-edged](#dead-code-elimination-is-double-edged) ·
[LTO merges across crate boundaries](#lto-merges-across-crate-boundaries) ·
[What a 2026 decompilation study actually found](#what-a-2026-decompilation-study-actually-found) ·
[Practical takeaways](#practical-takeaways)

## The pipeline

`rustc` lowers your code through MIR into LLVM IR, then hands it to LLVM's optimizer
before final codegen. Debug builds (`opt-level = 0`) run almost none of LLVM's
optimization passes, so debug binaries tend to preserve a near-1:1 mapping between source
functions and compiled functions — which is exactly why decompiled debug builds look
readable and decompiled release builds don't. Everything in this reference is about
`opt-level = 2`/`3` (release's default is `3`) plus `lto = "fat"` and `codegen-units = 1`
— the same settings from `references/release-profile-hardening.md`, examined here for
*why* they hurt a decompiler specifically, not just why they help performance.

## Monomorphization: generics vs. `dyn Trait`

Rust generics are compiled via **monomorphization**: `fn validate<L: License>(x: &L)`
doesn't exist as one function in the binary — the compiler generates a fully separate,
independently-optimized copy for every concrete `L` it's ever called with. Three license
types instantiate the same generic function into three differently-shaped compiled
functions, each inlined and optimized in the context of its specific call sites. From a
decompiler's perspective there is no single "the license validator" to locate — there are
several, none obviously related to each other once names are stripped, and each shaped by
whatever else got inlined around it at that particular call site.

The inverse is `dyn Trait`: dynamic dispatch compiles to **one** shared implementation
called indirectly through a vtable. That's easier to locate (one function, referenced from
a predictable-looking table of function pointers) and easier to hook (an attacker can
overwrite a single vtable entry to redirect every call site at once, rather than needing
to find and patch N separately-inlined copies). **For code on the sensitive path
specifically** — the actual license/integrity check, not your whole codebase — prefer
static dispatch (generics, `impl Trait`) over `dyn Trait`, purely for this property. This
is a narrow, targeted recommendation: don't rewrite an entire architecture away from trait
objects for this reason alone, since `dyn Trait` remains the right tool for most
plugin/polymorphism use cases (see `traits-generics-rust-lang` for the general static-vs-
dynamic-dispatch tradeoffs, which are about API design, not hardening).

```rust
trait License {
    fn is_valid(&self, hwid: &[u8]) -> bool;
}
struct OfflineLicense { /* fields */ }
struct TrialLicense { /* fields */ }
# impl License for OfflineLicense { fn is_valid(&self, _hwid: &[u8]) -> bool { true } }
# impl License for TrialLicense { fn is_valid(&self, _hwid: &[u8]) -> bool { true } }

// Static dispatch: `validate_static::<OfflineLicense>` and
// `validate_static::<TrialLicense>` are monomorphized into two independent,
// differently-inlined compiled functions — no shared symbol, no vtable to hook.
fn validate_static<L: License>(license: &L, hwid: &[u8]) -> bool {
    license.is_valid(hwid)
}

// Dynamic dispatch: exactly ONE compiled function body, called through a
// vtable for every license type — one location to find, one vtable slot an
// attacker can overwrite to redirect every call site at once.
fn validate_dyn(license: &dyn License, hwid: &[u8]) -> bool {
    license.is_valid(hwid)
}
```

## Inlining erases call boundaries

LLVM's inliner, at `opt-level >= 2`, aggressively substitutes small function bodies
directly into their callers — recursively, across several levels, especially under fat
LTO where it can inline across what used to be crate boundaries. The practical effect: a
call graph that in source code has ten clearly-named functions can compile down to one or
two large basic blocks with no trace of the original boundaries once symbols are
stripped. This is, again, a genuine decompilation study finding and not a marketing claim
— see below.

You don't need to hint inlining manually for most code; the default heuristics already do
this. Where it matters is *not undoing it* — see `#[inline(never)]`'s tradeoffs in
`references/control-flow-obfuscation.md` for why forcing a sensitive function to stay
separate can be counterproductive in a shipped binary.

## Dead-code elimination is double-edged

DCE removes anything LLVM can *prove* is unreachable. For your own hardening code this
cuts both ways: it's a free win when it deletes debug/diagnostic scaffolding you gated
behind `cfg(debug_assertions)` (already off in release — see
`references/release-profile-hardening.md`), but it's a liability for hand-rolled
obfuscation — a decoy branch, a fake unreachable-looking block, or an opaque predicate
that LLVM can actually prove dead gets deleted before it ever reaches the shipped binary,
buying you nothing. This is the same fact discussed from the predicate side in
`references/control-flow-obfuscation.md`: anything you want preserved *as noise* has to
be genuinely unprovable-dead to LLVM, typically via `std::hint::black_box` or a value
that depends on real runtime state (like the self-integrity hash) rather than a
compile-time-visible constant.

## LTO merges across crate boundaries

`lto = "fat"` (vs. the `false` default, which only does "thin local" LTO within a single
crate's own codegen units) performs cross-crate inlining and optimization across your
entire dependency graph at final link time. In a workspace split into `core`/`cli`/`gui`
crates (a structure the source research recommends for exactly this kind of project),
fat LTO means the *linked* binary no longer has clean crate seams — logic that was
neatly separated in your source for engineering reasons gets reshaped and merged at
link time, further eroding the module-level structure a reverse engineer would otherwise
use to navigate a large, unstripped-symbol binary. `codegen-units = 1` amplifies this
within each crate by giving LLVM one full-crate optimization unit instead of up to 16
(release's default) independently-optimized chunks.

## What a 2026 decompilation study actually found

["Decompiling Rust: An Empirical Study of Compiler Optimizations and Reverse Engineering
Challenges"](https://arxiv.org/html/2507.18792v1) benchmarked decompiler output (Ghidra-
class tooling) against five ~200–300 line Rust programs, each built in both debug and
release configuration, and scored the decompiled output against the original source on
several dimensions. Concrete, citable findings:

- **Overall decompilation fidelity scored 1.2–1.4 out of 8** across the release-mode
  benchmarks — a genuinely low score, consistent with the qualitative "release mode
  wrecks decompiler output" claim actually being measured rather than assumed.
- **Generic type information is "almost completely lost"** in decompiled release output
  — `Option<T>`/`Result<T, E>` semantics don't survive monomorphization into something a
  decompiler can reconstruct as the original generic type.
- **Trait method dispatch loses context** — calls through a trait become inlined,
  anonymous logic with no visible trace of which trait or method was originally involved.
- **`match`-heavy code scored 0.8–1.2 points *lower*** (i.e., harder to decompile
  faithfully) than equivalent logic written as if-else chains. This is a genuinely
  actionable, slightly counter-intuitive result: writing your sensitive validation logic
  in idiomatic `match`-over-`Result`/`Option`/custom-enum style isn't just better Rust
  style — it measurably produces *worse* decompiler output than the naive if-else
  equivalent, for free.
- **Custom error enums collapse into meaningless integer codes.** The study's own example:
  a `ValidationError::InvalidChar` variant becomes an unlabeled numeric return code in
  decompiled output — the semantic meaning of *why* validation failed is gone, not just
  obfuscated. (This is also just good error-handling practice independent of hardening —
  see `error-handling-rust-lang` and its `thiserror`-for-libraries guidance.)
- **Function and variable names are the most-destroyed dimension** — even variable naming,
  the *best-preserved* dimension in the study, only scored ~1.2 out of 2.0; function
  naming fared worse. This is `strip`'s effect compounding with monomorphization/inlining:
  even where a decompiler recovers a function boundary, it usually can't recover what it
  was called.

The `match`/rich-enum recommendation, concretely — both versions below behave
identically, but only the second is what the study measured as harder to decompile:

```rust
enum ValidationError { InvalidChar, Expired, HwidMismatch }

// Scored BETTER for a decompiler (i.e. worse for you) per the study: an
// if-else chain over discrete bool checks.
fn validate_loose(ok_chars: bool, expired: bool, hwid_ok: bool) -> Result<(), i32> {
    if !ok_chars { return Err(1); }
    if expired { return Err(2); }
    if !hwid_ok { return Err(3); }
    Ok(())
}

// Scored WORSE for a decompiler (i.e. better for you): idiomatic match over a
// real error enum — also just better Rust, independent of hardening.
fn validate_idiomatic(ok_chars: bool, expired: bool, hwid_ok: bool) -> Result<(), ValidationError> {
    match (ok_chars, expired, hwid_ok) {
        (false, _, _) => Err(ValidationError::InvalidChar),
        (_, true, _) => Err(ValidationError::Expired),
        (_, _, false) => Err(ValidationError::HwidMismatch),
        _ => Ok(()),
    }
}
```

Treat this paper the way you'd treat any single empirical study — five small benchmark
programs is a real but limited sample, and decompiler tooling improves continuously
(Ghidra 12.1 as of 2026-05-13 is meaningfully more capable than versions from a few years
prior) — but it's real, current (2026), and directly on-topic measured evidence for a
claim the source research otherwise states as received wisdom.

## Practical takeaways

- Prefer generics/`impl Trait` over `dyn Trait` on the specific functions implementing
  license/integrity checks — not your whole codebase.
- Write validation logic with `match` over rich `Result`/custom error enums, the way
  you'd want to anyway for maintainability — it happens to score worse for decompiler
  fidelity per the study above.
- Don't force `#[inline(never)]` onto sensitive functions in the shipped build; let LLVM's
  default inlining fold them into their callers.
- Keep `lto = "fat"` and `codegen-units = 1` specifically because they erode crate/module
  seams, not only because they improve runtime performance.
- Don't write obfuscation you expect DCE to leave alone unless it's gated behind
  `std::hint::black_box` or genuine runtime-observed data — see
  `references/control-flow-obfuscation.md`.
