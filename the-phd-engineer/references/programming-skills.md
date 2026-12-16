# Programming & data-stack expertise — the bundled skill family

31 skills ship inside this package under [`programming/`](../programming/).

## Read this file, then ONE topic — not the family

This is a **router**, and it indexes every skill down to its individual topic files.
Use it that way:

1. Scan the groups below for the skill that matches the problem.
2. Under it, pick the **one topic file** whose line describes what you need.
3. Open that path only — e.g. `programming/<skill>/references/<topic>.md`.
4. Open the skill's own `SKILL.md` only if you need its overall conventions, and read
   a second topic only when the first genuinely didn't cover it.

**Never read the whole family, and don't read a skill end-to-end to find one answer.**
That is the entire reason this index exists: it is a few hundred lines so the ~2 MB
behind it stays unread until one file of it is actually needed.

## How to use them

The PhD Engineer skill decides *how well* you build — these decide *what's idiomatic*
for the stack.

Read the skill for the language or store you're actually touching before writing
non-trivial code in it. These carry the idioms, the failure modes, and the API shapes
that change between versions — the things that look fine in review and bite in
production (ownership and lifetimes, async cancellation, allocator discipline, index
design, migration safety, model/gateway contracts).

They complement the reference shelf rather than replace it: *Clean Code* and *Pragmatic*
say what good structure is in general, these say what good looks like **in this
language**. When they conflict on a language specific, the language skill wins.

More stack guides, written in this package, are in [`stack-skills.md`](stack-skills.md).

If a skill of the same name is also installed on the machine (`~/.claude/skills/<name>`),
prefer that copy: it is refreshed monthly and may be newer than this bundle.

## The family

### Rust

#### `anti-debugging-rust-lang`

Detect and repel a live debugger attached to your own compiled Rust binary, per OS, so a cracker can't step through your license or decryption logic. Covers Linux ptrace(PTRACE_TRACEME) self-trace plus /proc/self/status TracerPid polling…

_Topics — open only what you need:_
  - `programming/anti-debugging-rust-lang/references/bypass-techniques-and-honest-limits.md` — **How each check gets defeated, and the honest limits**: Contents: [The framing: T1622 and MASTG](#the-framing-t1622-and-mastg) ·
  - `programming/anti-debugging-rust-lang/references/debugoff-crate-and-rolling-your-own.md` — **The `debugoff` crate, and rolling your own**: Contents: [What it is](#what-it-is) · [Full public API](#full-public-api) ·
  - `programming/anti-debugging-rust-lang/references/key-folding-decryption-pattern.md` — **Folding detection into a decryption key**: Contents: [Why branching is the wrong shape](#why-branching-is-the-wrong-shape) ·
  - `programming/anti-debugging-rust-lang/references/linux-ptrace-traceme-and-proc-status.md` — **Linux: self-`ptrace` and `/proc/self/status`**: Contents: [The single-tracer invariant](#the-single-tracer-invariant) ·
  - `programming/anti-debugging-rust-lang/references/macos-deny-attach-sysctl-mach-ports.md` — **macOS: `PT_DENY_ATTACH`, `sysctl`/`P_TRACED`, and Mach exception ports**: Contents: [Three independent signals](#three-independent-signals) ·
  - `programming/anti-debugging-rust-lang/references/windows-peb-ntglobalflag-ntquery.md` — **Windows: `IsDebuggerPresent`, the PEB, and `NtQueryInformationProcess`**: Contents: [Layering, weakest to strongest](#layering-weakest-to-strongest) ·

#### `binary-hardening-antitamper-rust-lang`

Harden a Rust release binary against reverse-engineering, patching, and piracy of your own commercial software — legitimate defense-in-depth for a binary shipped to a hostile, fully-controlled machine, the same goal as Arxan/VMProtect for…

_Topics — open only what you need:_
  - `programming/binary-hardening-antitamper-rust-lang/references/control-flow-obfuscation.md` — **Opaque predicates and control-flow flattening**: Contents: [Why naive predicates die at opt-level = 3](#why-naive-predicates-die-at-opt-level--3) ·
  - `programming/binary-hardening-antitamper-rust-lang/references/llvm-optimization-and-decompilation.md` — **LLVM optimization vs. decompilers: what release mode already buys you for free**: Contents: [The pipeline](#the-pipeline) · [Monomorphization: generics vs. dyn Trait](#monomorphization-generics-vs-dyn-trait) ·
  - `programming/binary-hardening-antitamper-rust-lang/references/release-profile-hardening.md` — **Release-profile hardening: `[profile.release]`, and what Cargo doesn't strip for you**: Contents: [The hardened profile block](#the-hardened-profile-block) ·
  - `programming/binary-hardening-antitamper-rust-lang/references/self-integrity-checks.md` — **Self-integrity checks: hashing `.text`, and the bootstrap problem nobody mentions**: Contents: [The goal](#the-goal) · [The bootstrap problem](#the-bootstrap-problem) ·
  - `programming/binary-hardening-antitamper-rust-lang/references/string-and-constant-obfuscation.md` — **String and constant obfuscation: `obfstr` and the ecosystem around it**: Contents: [Why plaintext .rodata is a liability](#why-plaintext-rodata-is-a-liability) ·
  - `programming/binary-hardening-antitamper-rust-lang/references/threat-model-and-limits.md` — **Threat model and realistic limits: what this doesn't achieve, and when to escalate**: Contents: [What still defeats all of this](#what-still-defeats-all-of-this) ·

#### `cargo-workspaces-rust-lang`

Structure a multi-crate Rust project with Cargo workspaces so dependency versions can't silently drift apart. Covers the root [workspace] table, the shared Cargo.lock/target/, [workspace.package]/[workspace.dependencies] plus…

_Topics — open only what you need:_
  - `programming/cargo-workspaces-rust-lang/references/build-performance-and-target-directory.md` — **Build performance: the shared `target/`, profiles, and workspace-hack**: Profile scoping verified against
  - `programming/cargo-workspaces-rust-lang/references/dependency-skew-worked-example.md` — **A real dependency-skew failure — and its one-line fix**: Every command and error message on this page is copied verbatim from an actual
  - `programming/cargo-workspaces-rust-lang/references/publishing-and-versioning-workspace-members.md` — **Publishing and versioning workspace members**: Verified against…
  - `programming/cargo-workspaces-rust-lang/references/resolver-versions-and-feature-unification.md` — **Resolver versions (v1/v2/v3) and feature unification**: Syntax and behavior verified against
  - `programming/cargo-workspaces-rust-lang/references/workspace-dependencies-and-package-inheritance.md` — **`[workspace.package]` and `[workspace.dependencies]` — inheritance, verified key by key**: Syntax verified against [doc.rust-lang.org/cargo/reference/workspaces.html](https://doc.rust-lang.org/cargo/reference/workspaces.html)
  - `programming/cargo-workspaces-rust-lang/references/workspace-root-and-member-layout.md` — **The `[workspace]` table — virtual vs. root-package, members, and layout**: Syntax verified against [doc.rust-lang.org/cargo/reference/workspaces.html](https://doc.rust-lang.org/cargo/reference/workspaces.html)

#### `concurrency-rust-lang`

Write fearless concurrent Rust: the Send/Sync marker traits let the compiler prove thread safety at compile time. Covers thread::spawn, sharing state via Arc-wrapped Mutex/RwLock, message passing, atomics and memory Ordering, borrowing…

_Topics — open only what you need:_
  - `programming/concurrency-rust-lang/references/arc-mutex-rwlock-poisoning.md` — **`Arc<Mutex<T>>` / `RwLock<T>`: shared state, poisoning, and deadlocks**: Contents: [The happy path](#the-happy-path-a-shared-counter) ·
  - `programming/concurrency-rust-lang/references/atomics-and-memory-ordering.md` — **Atomics and memory `Ordering`**: Contents: [Atomic types and the lock-free guarantee](#atomic-types-and-the-lock-free-guarantee) ·
  - `programming/concurrency-rust-lang/references/bare-metal-lock-free-no-std.md` — **Bare metal: MMIO, `no_std`, and lock-free shared memory**: Contents: [What no_std still gives you](#what-no_std-still-gives-you) ·
  - `programming/concurrency-rust-lang/references/channels-mpsc-and-crossbeam.md` — **Message passing: `std::sync::mpsc` and `crossbeam-channel`**: Contents: [std::sync::mpsc basics](#stdsyncmpsc-basics) ·
  - `programming/concurrency-rust-lang/references/scoped-threads-and-rayon.md` — **Scoped threads, `rayon` data parallelism, and threads vs. async**: Contents: [std::thread::scope: borrowing across threads](#stdthreadscope-borrowing-across-threads) ·
  - `programming/concurrency-rust-lang/references/send-sync-and-threads.md` — **`Send`, `Sync`, and spawning OS threads**: Contents: [The two traits that make concurrency safe](#the-two-traits-that-make-concurrency-safe) ·

#### `egui-immediate-gui-rust-lang`

Build native and web GUIs in Rust with egui and eframe's immediate-mode paradigm: the whole UI is re-emitted as function calls every frame, so the interface is always a direct function of your state, with no retained widget tree to sync.…

_Topics — open only what you need:_
  - `programming/egui-immediate-gui-rust-lang/references/app-skeleton-and-lifecycle.md` — **App skeleton and lifecycle — `eframe::App`, `CreationContext`, `run_native`, persistence**: Contents: [Verified against](#verified-against) ·
  - `programming/egui-immediate-gui-rust-lang/references/custom-fonts-and-typography.md` — **Custom fonts and typography — `FontDefinitions`, `include_bytes!`, fallback chains**: Contents: [Verified against](#verified-against) ·
  - `programming/egui-immediate-gui-rust-lang/references/multipass-layout-and-performance.md` — **Multi-pass layout and performance — `request_discard`, repaint control, animation, profiling**: Contents: [Verified against](#verified-against) ·
  - `programming/egui-immediate-gui-rust-lang/references/rendering-backends-glow-wgpu.md` — **Rendering backends: glow vs. wgpu — feature flags, `Renderer`, custom 3D via `PaintCallback`**: Contents: [Verified against](#verified-against) ·
  - `programming/egui-immediate-gui-rust-lang/references/theming-visuals-and-palettes.md` — **Theming, `Visuals`, and palettes — dark/light mode, `WidgetVisuals`, Catppuccin/Nord/Dracula**: Contents: [Verified against](#verified-against) ·
  - `programming/egui-immediate-gui-rust-lang/references/widgets-layout-and-state.md` — **Widgets, layout, and state — `Response`, panels, `Grid`/`ScrollArea`, `Id`**: Contents: [Verified against](#verified-against) ·

#### `error-handling-rust-lang`

Idiomatic, production-grade Rust error handling: Result/Option, the ? operator's automatic From conversion, panic! vs recoverable errors, when unwrap/expect are acceptable, and implementing std::error::Error by hand. Covers the thiserror…

_Topics — open only what you need:_
  - `programming/error-handling-rust-lang/references/anyhow-for-applications.md` — **`anyhow` — type-erased, contextual errors for application crates**: Version 1.0.103, MSRV 1.68 (verified via crates.io/docs.rs,
  - `programming/error-handling-rust-lang/references/custom-errors-and-std-error-trait.md` — **Hand-implementing `std::error::Error`**: Source: [std::error::Error](https://doc.rust-lang.org/std/error/trait.Error.html),
  - `programming/error-handling-rust-lang/references/panics-unwrap-expect-and-validated-types.md` — **`panic!` vs `Result`, `unwrap`/`expect`, and validated newtypes**: Source: [The Rust Programming Language, ch. 9.1 and 9.3](https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html),
  - `programming/error-handling-rust-lang/references/result-option-and-the-question-mark.md` — **`Result`, `Option`, and the `?` operator**: The mechanics in this file are the foundation everything else in this
  - `programming/error-handling-rust-lang/references/thiserror-for-libraries.md` — **`thiserror` — typed, matchable errors for library crates**: Version 2.0.18, MSRV 1.68 (verified via crates.io/docs.rs,
  - `programming/error-handling-rust-lang/references/workspace-error-architecture.md` — **Error-type design across a Cargo workspace**: Syntax verified against [doc.rust-lang.org/cargo/reference/workspaces.html](https://doc.rust-lang.org/cargo/reference/workspaces.html)

#### `gui-frameworks-rust-lang`

Choose the right Rust GUI framework by understanding the rendering architecture underneath it: webview-hosted, retained-mode via a compiled DSL, retained Elm-style message-passing, and immediate-mode. Covers the decision matrix that…

_Topics — open only what you need:_
  - `programming/gui-frameworks-rust-lang/references/emerging-contenders-dioxus-gpui-xilem-freya.md` — **Emerging contenders — Dioxus, GPUI, Xilem/Masonry, and Freya**: Contents: [Why these are grouped together](#why-these-are-grouped-together) ·
  - `programming/gui-frameworks-rust-lang/references/iced-elm-architecture.md` — **Iced — The Elm Architecture, `Task`, rendering, and testing**: Contents: [The Elm Architecture](#the-elm-architecture) ·
  - `programming/gui-frameworks-rust-lang/references/rendering-architectures-and-decision-matrix.md` — **Rendering architectures and the full decision matrix**: Contents: [The four architectures](#the-four-rendering-architectures) ·
  - `programming/gui-frameworks-rust-lang/references/slint-declarative-dsl.md` — **Slint — the `.slint` DSL, backends/renderers, licensing, and embedded targets**: Contents: [Two ways to load .slint](#two-ways-to-load-slint) ·
  - `programming/gui-frameworks-rust-lang/references/tauri-webview-architecture.md` — **Tauri — webview architecture, IPC, capabilities, mobile, and plugins**: Contents: [Core architecture](#core-architecture) ·

#### `hardware-fingerprinting-rust-lang`

Derive a stable, reproducible Hardware ID in Rust and bind a signed software license to one purchaser's machine, so a license can't be copied elsewhere. Covers per-OS identifier sources — Windows registry MachineGuid and the…

_Topics — open only what you need:_
  - `programming/hardware-fingerprinting-rust-lang/references/binding-hwid-to-license-runtime-assertion.md` — **Binding the HWID into a license and asserting it at runtime**: Contents: [Where this fits](#where-this-fits) ·
  - `programming/hardware-fingerprinting-rust-lang/references/mac-address-antipattern-and-stability.md` — **Why MAC addresses are a bad HWID input, and a real stability ranking**: Contents: [The temptation](#the-temptation) ·
  - `programming/hardware-fingerprinting-rust-lang/references/machine-uid-hardware-id-mid-crates.md` — **The `machine-uid`, `hardware-id`, and `mid` crates — verified APIs and verdicts**: Contents: [How this was verified](#how-this-was-verified) ·
  - `programming/hardware-fingerprinting-rust-lang/references/sha256-fingerprint-construction.md` — **Building the fingerprint: concatenation, SHA-256, and keyed HMAC**: Contents: [Why hash at all](#why-hash-at-all) ·
  - `programming/hardware-fingerprinting-rust-lang/references/unix-hardware-identifiers.md` — **Linux, macOS, and BSD hardware identifiers**: Contents: [Linux: /etc/machine-id](#linux-etcmachine-id) ·
  - `programming/hardware-fingerprinting-rust-lang/references/windows-hardware-identifiers.md` — **Windows hardware identifiers — `MachineGuid`, SMBIOS UUID, and WMI**: Contents: [MachineGuid in the registry](#machineguid-in-the-registry) ·

#### `observability-tracing-rust-lang`

Instrument production Rust with the tracing ecosystem instead of println!/log lines: structured, contextual spans and events that compose into real distributed traces. Covers span-vs-event, #[instrument], structured fields via %/? sigils…

_Topics — open only what you need:_
  - `programming/observability-tracing-rust-lang/references/opentelemetry-otlp-distributed-tracing.md` — **`tracing-opentelemetry` + OTLP: exporting real distributed traces**: Contents: [The pieces and how they fit](#the-pieces-and-how-they-fit) ·
  - `programming/observability-tracing-rust-lang/references/performance-and-compile-time-filtering.md` — **Performance: the interest check, lazy fields, and compile-time filtering**: Contents: [The claim, and why it's usually true](#the-claim-and-why-its-usually-true) ·
  - `programming/observability-tracing-rust-lang/references/production-subscriber-init-recipes.md` — **Production `main()` recipes: dev vs. prod, panic hook, graceful shutdown**: Contents: [Full Cargo.toml](#full-cargotoml) ·
  - `programming/observability-tracing-rust-lang/references/spans-events-and-instrument.md` — **Spans, events, `#[instrument]`, and structured fields**: Contents: [Spans vs events](#spans-vs-events) ·
  - `programming/observability-tracing-rust-lang/references/tracing-subscriber-layers-and-filtering.md` — **`tracing-subscriber`: `Layer`/`Registry` composition, `fmt`, `EnvFilter`, JSON**: Contents: [The composition model](#the-composition-model) ·
  - `programming/observability-tracing-rust-lang/references/tracing-vs-log-and-interop.md` — **`tracing` vs. plain `log`, and bidirectional interop**: Contents: [Why log can't represent a trace](#why-log-cant-represent-a-trace) ·

#### `offline-licensing-ed25519-rust-lang`

Implement fully-offline, cryptographically sound license validation for one-time-purchase Rust desktop software using Ed25519 signatures via ed25519-dalek. Covers generating the vendor keypair and keeping the private key off the shipped…

_Topics — open only what you need:_
  - `programming/offline-licensing-ed25519-rust-lang/references/client-verification-and-tamper-resistance.md` — **Client-side verification: verify vs verify_strict, and why one flipped byte fails**: This is the reference for what actually runs inside the shipped product
  - `programming/offline-licensing-ed25519-rust-lang/references/end-to-end-workspace-example.md` — **End-to-end example: a full 3-crate workspace**: This reference is one complete, compiling Cargo workspace tying every other
  - `programming/offline-licensing-ed25519-rust-lang/references/expiry-and-clock-tampering.md` — **Expiry enforcement and resisting clock tampering**: A signature proves the payload is authentic and unmodified; it says nothing
  - `programming/offline-licensing-ed25519-rust-lang/references/hardware-binding-composition.md` — **Composing hardware binding into the license**: Signature verification proves a license file is authentic and unmodified.
  - `programming/offline-licensing-ed25519-rust-lang/references/keypair-generation-and-key-management.md` — **Keypair generation and private-key custody**: Everything in this collection's licensing scheme rests on one asymmetry: the
  - `programming/offline-licensing-ed25519-rust-lang/references/license-payload-design-and-signing.md` — **License payload design and the offline signer**: This reference covers designing the JSON structure that actually gets

#### `ownership-borrowing-rust-lang`

Teach and apply Rust's ownership model — move vs Copy semantics, the borrow checker's shared & vs exclusive &mut rules and why they exist, non-lexical lifetimes, two-phase borrows, lifetime parameters and elision, deterministic Drop/RAII…

_Topics — open only what you need:_
  - `programming/ownership-borrowing-rust-lang/references/common-errors-and-fixes.md` — **Common borrow-check errors and idiomatic fixes**: A fast-lookup reference: paste the error code, jump to the fix. Every example is the
  - `programming/ownership-borrowing-rust-lang/references/drop-raii-and-scope.md` — **Drop, RAII, and scope**: When a String's owner goes out of scope, "Rust calls a special function for us. This
  - `programming/ownership-borrowing-rust-lang/references/lifetimes-and-elision.md` — **Lifetimes and elision**: A lifetime is not a runtime concept — it does not exist as data, it costs nothing at
  - `programming/ownership-borrowing-rust-lang/references/move-and-copy-semantics.md` — **Move and Copy semantics**: Straight from The Book (ch. 4.1), and worth internalizing verbatim because everything
  - `programming/ownership-borrowing-rust-lang/references/references-borrowing-and-slices.md` — **References, borrowing, aliasing, and slices**: A reference is "like a pointer in that it's an address we can follow to access data stored
  - `programming/ownership-borrowing-rust-lang/references/smart-pointers-and-interior-mutability.md` — **Smart pointers and interior mutability**: handle to it. Per The Book, boxes earn their keep in three situations: (1) a type whose

#### `secret-zeroization-rust-lang`

Give Rust code proper secret hygiene for passwords, API keys, license data, and session tokens: why naive zeroing (buf = [0u8; N]) gets deleted by LLVM dead-store elimination, zeroize's Zeroize/ZeroizeOnDrop derives and Zeroizing, secrecy's…

_Topics — open only what you need:_
  - `programming/secret-zeroization-rust-lang/references/constant-time-subtle.md` — **Constant-time comparison with `subtle`**: Verified against subtle 2.6.1 (confirmed current — 29 published versions
  - `programming/secret-zeroization-rust-lang/references/dead-store-elimination-and-manual-zeroing.md` — **Dead-store elimination, and what `zeroize` actually does about it**: All Rust/version facts below were re-verified 2026-07-19 by compiling against
  - `programming/secret-zeroization-rust-lang/references/secrecy-secret-types.md` — **`secrecy`'s secret-holding types — `SecretBox`, redacted `Debug`, and no `Display`**: Verified against secrecy 0.10.3 (confirmed newest release — the full
  - `programming/secret-zeroization-rust-lang/references/threat-model-cold-boot-coredumps-and-limits.md` — **The threat model: cold boot, core dumps, swap, and what zeroize/secrecy don't cover**: overwrite survive the optimizer, and making accidental exposure through
  - `programming/secret-zeroization-rust-lang/references/worked-example-license-secret-handling.md` — **Worked example: decrypt a license, hold its secrets, check in, wipe on drop**: This is a single, complete, compiled-and-run example combining all three
  - `programming/secret-zeroization-rust-lang/references/zeroize-derive-and-patterns.md` — **`zeroize`'s derive macros in practice**: Every example in this file was compiled and run against zeroize = { version

#### `testing-rust-lang`

Use the production Rust testing toolchain end to end: built-in cargo test; cargo-nextest for per-test-process isolation, automatic retries, filterset selection, CI --partition sharding, and JUnit output; mockall's…

_Topics — open only what you need:_
  - `programming/testing-rust-lang/references/cargo-nextest-runner.md` — **`cargo-nextest` — a faster, process-isolated, retry-capable test runner**: Version 0.9.140 (released 2026-07-05), verified via crates.io and a
  - `programming/testing-rust-lang/references/cargo-test-fundamentals.md` — **`cargo test` fundamentals — unit, integration, and doc tests**: Everything else in this skill (cargo-nextest, mockall, proptest,
  - `programming/testing-rust-lang/references/insta-snapshot-testing.md` — **`insta` — snapshot testing for serialized state and UI output**: Version 1.48.0 (2026-06-11), MSRV 1.66.0; the cargo-insta CLI is
  - `programming/testing-rust-lang/references/mockall-mocking-traits.md` — **`mockall` — trait-based mocking for dependency injection**: Version 0.15.0 (2026-06-28), MSRV 1.77.0, verified via crates.io
  - `programming/testing-rust-lang/references/proptest-property-testing.md` — **`proptest` — property-based / generative testing**: Version 1.11.0 (2026-03-24), MSRV 1.85 (the highest MSRV of the

#### `traits-generics-rust-lang`

Write and debug Rust's trait/generic system: defining and implementing traits, default methods, supertraits, and disambiguation; generics across functions, structs, enums, and methods, trait bounds, where clauses, and const generics;…

_Topics — open only what you need:_
  - `programming/traits-generics-rust-lang/references/associated-types-vs-generics.md` — **Associated types vs. generic type parameters**: Source of truth: [The Book ch20.2 "Advanced Traits" — Associated Types](https://doc.rust-lang.org/book/ch20-02-advanced-traits.html),
  - `programming/traits-generics-rust-lang/references/blanket-impls-and-derive.md` — **Blanket impls and `#[derive(...)]`**: Source of truth: [The Book ch10.2 — "Using Trait Bounds to Conditionally Implement
  - `programming/traits-generics-rust-lang/references/dispatch-and-dyn-compatibility.md` — **Static vs. dynamic dispatch, and dyn compatibility**: Source of truth: [The Book ch18.2 "Using Trait Objects"](https://doc.rust-lang.org/book/ch18-02-trait-objects.html),
  - `programming/traits-generics-rust-lang/references/generics-and-bounds.md` — **Generics and bounds — functions, structs, methods, `where`, const generics, monomorphization**: Source of truth: [The Book ch10.1 "Generic Data Types"](https://doc.rust-lang.org/book/ch10-01-syntax.html),
  - `programming/traits-generics-rust-lang/references/orphan-rule-and-coherence.md` — **Coherence and the orphan rule**: Source of truth: [Reference: Implementations — Trait Implementation
  - `programming/traits-generics-rust-lang/references/trait-basics.md` — **Trait basics — defining, implementing, default methods, supertraits, disambiguation**: Source of truth: [The Book ch10.2 "Traits: Defining Shared Behavior"](https://doc.rust-lang.org/book/ch10-02-traits.html),

### Zig

#### `anti-debugging-zig-lang`

Detect and repel a live debugger attached to your own compiled Zig binary, per OS, via one switch (builtin.os.tag) dispatcher, so crackers can't step through license or decryption logic. Covers Linux ptrace(PTRACE_TRACEME) self-trace and…

_Topics — open only what you need:_
  - `programming/anti-debugging-zig-lang/references/bypass-techniques-and-honest-limits.md` — **Setting expectations honestly — MITRE/OWASP framing and what a real attacker does next**: Every technique in this skill is a value living in your own process's address space, or a
  - `programming/anti-debugging-zig-lang/references/key-folding-decryption-pattern.md` — **Folding detection into a decryption key — verified on Zig 0.16.0**: Every check in this skill boils down to a boolean you could write as:
  - `programming/anti-debugging-zig-lang/references/linux-ptrace-traceme-and-proc-status.md` — **Linux: self-`ptrace` and `/proc/self/status` — verified on Zig 0.16.0**: Linux's ptrace(2) enforces a single-tracer invariant: at most one process may be the
  - `programming/anti-debugging-zig-lang/references/macos-deny-attach-sysctl-cimport.md` — **macOS: `PT_DENY_ATTACH` and `sysctl`/`P_TRACED` via C interop — verified on Zig 0.16.0**: macOS inherits BSD's ptrace(2) but adds a Darwin-only, deliberately-undocumented request:
  - `programming/anti-debugging-zig-lang/references/release-gating-and-build-integration.md` — **Gating checks to release builds, and wiring into `build.zig`**: Two concrete failure modes if you don't:
  - `programming/anti-debugging-zig-lang/references/windows-peb-ntglobalflag-ntquery.md` — **Windows: `IsDebuggerPresent`, the PEB, and `NtQueryInformationProcess` — verified on Zig 0.16.0**: Confirmed by grepping the entire lib/std tree: IsDebuggerPresent appears nowhere —

#### `binary-integrity-zeroization-zig-lang`

Harden a commercial Zig binary against static byte-patching and secret-scraping using only std.crypto. Covers runtime self-integrity checks: opening the running executable, parsing its own .text/__text code section with std.elf or…

_Topics — open only what you need:_
  - `programming/binary-integrity-zeroization-zig-lang/references/build-time-hash-embedding.md` — **The bootstrap problem: embedding a build-time hash in the binary it hashes**: Everything on this page was compiled and run through a real zig build
  - `programming/binary-integrity-zeroization-zig-lang/references/constant-time-comparison.md` — **Constant-time comparison: `std.crypto.timing_safe`**: Confirmed against lib/std/crypto/timing_safe.zig (Zig 0.16.0) and compiled
  - `programming/binary-integrity-zeroization-zig-lang/references/secure-zeroization.md` — **Secure zeroization: why `@memset` isn't enough, and what is**: All disassembly below is real: otool -tV (ARM64, aarch64-macos) output
  - `programming/binary-integrity-zeroization-zig-lang/references/self-integrity-text-hashing.md` — **Self-integrity hashing: reading and hashing your own `.text`/`__text`**: All code on this page was compiled and executed against Zig 0.16.0
  - `programming/binary-integrity-zeroization-zig-lang/references/threat-model-and-memory-locking.md` — **Threat model: what zeroization actually protects against, and `std.process.lockMemory`**: "Secure zeroization" (references/secure-zeroization.md) and constant-time

#### `build-modes-zig-lang`

Choose and correctly wire Zig's four build modes — Debug, ReleaseSafe, ReleaseFast, ReleaseSmall — so safety checks stay on for untrusted-input code while hot paths still get full LLVM optimization. Covers std.builtin.OptimizeMode, the…

_Topics — open only what you need:_
  - `programming/build-modes-zig-lang/references/releasesmall-embedded-and-firmware.md` — **`ReleaseSmall` for embedded and firmware**: payload-size-constrained targets (microcontroller flash, bootloaders, WASM shipped
  - `programming/build-modes-zig-lang/references/safety-checks-and-undefined-behavior.md` — **What safety-off actually removes, and why it's UB, not just "unchecked"**: Every transcript in this file is real output from compiling and running small
  - `programming/build-modes-zig-lang/references/set-runtime-safety-scoped-control.md` — **`@setRuntimeSafety` — per-scope safety overrides**: overrides the ambient build-mode safety setting for the remainder of the lexical
  - `programming/build-modes-zig-lang/references/setting-optimization-modes.md` — **Setting the optimization mode**: All commands and output below were run against a real, locally installed Zig
  - `programming/build-modes-zig-lang/references/shipping-releasesafe-for-untrusted-input.md` — **Shipping `ReleaseSafe` for untrusted input**: Any code path an attacker's bytes reach — a network protocol parser, a file-format

#### `build-system-zig-lang`

Write, wire, and debug build.zig and build.zig.zon for real Zig 0.16.0 projects — Zig's build system is Zig code executed by the compiler to construct an in-memory build graph, not a CMake/Make/Ninja DSL. Covers the std.Build API,…

_Topics — open only what you need:_
  - `programming/build-system-zig-lang/references/build-graph-and-custom-steps.md` — **The build graph and custom steps — DAG mechanics, wiring, and codegen**: call your function once per step or re-invoke it as work progresses. Concretely:
  - `programming/build-system-zig-lang/references/build-zig-zon-and-dependencies.md` — **build.zig.zon and dependencies — manifest schema, fingerprints, fetch, b.dependency**: Every claim in this file was checked against a real 0.16.0 compiler: zig init's actual
  - `programming/build-system-zig-lang/references/cli-flags-and-troubleshooting.md` — **zig build CLI flags, caching, and real error transcripts**: The flag list below is transcribed directly from zig build --help run against a real
  - `programming/build-system-zig-lang/references/modules-and-artifacts.md` — **Modules and artifacts — addModule, createModule, addExecutable, addLibrary, addTest**: All field tables below were extracted directly from the installed Zig 0.16.0 standard
  - `programming/build-system-zig-lang/references/multi-artifact-workspace.md` — **Multi-artifact workspaces — a core library plus cli and gui executables**: Zig has no Cargo-workspace or npm-workspace equivalent: there is no root manifest that

#### `cross-compilation-zig-lang`

Cross-compile Zig — and, via zig cc/zig c++, any C/C++/Go/Rust code — to another OS/arch from one host, no sysroot needed, using Zig's bundled glibc, musl, macOS SDK, and MinGW-w64. Covers -target arch-os-abi triples, pinning a glibc floor…

_Topics — open only what you need:_
  - `programming/cross-compilation-zig-lang/references/build-zig-cross-target-setup.md` — **`build.zig` cross-target setup**: Contents: [The mandatory root_module shape](#the-mandatory-root_module-shape) ·
  - `programming/cross-compilation-zig-lang/references/static-musl-and-tiny-binaries.md` — **Static musl binaries and `-O ReleaseSmall`**: Contents: [Why musl is static by default and glibc isn't](#why-musl-is-static-by-default-and-glibc-isnt) ·
  - `programming/cross-compilation-zig-lang/references/target-triples-and-versioning.md` — **Target triples, `zig targets`, and version pinning**: Everything else in this skill collection depends on getting the -target
  - `programming/cross-compilation-zig-lang/references/windows-macos-platform-gotchas.md` — **Windows and macOS: where "frictionless" needs an asterisk**: Zig's bundled-sysroot story is genuinely batteries-included for targets
  - `programming/cross-compilation-zig-lang/references/zig-cc-drop-in-compiler-and-ci.md` — **`zig cc`/`zig c++` as a drop-in cross compiler, and CI patterns**: Contents: [What zig cc actually is](#what-zig-cc-actually-is) ·

#### `error-handling-defer-zig-lang`

Write and review Zig error handling as explicit, visible control flow, not hidden exceptions: error sets (error{Foo,Bar}), error union types (E!T, inferred !T), try, every catch form (catch |err| {...}, catch unreachable, a default-value…

_Topics — open only what you need:_
  - `programming/error-handling-defer-zig-lang/references/defer-and-errdefer-mechanics.md` — **`defer` and `errdefer` mechanics**: Verified against the Zig 0.16.0 language reference
  - `programming/error-handling-defer-zig-lang/references/error-return-traces-and-debugging.md` — **Error return traces and debugging**: Verified against the Zig 0.16.0 language reference
  - `programming/error-handling-defer-zig-lang/references/error-sets-and-error-unions.md` — **Error sets and error unions**: Verified against the Zig 0.16.0 language reference
  - `programming/error-handling-defer-zig-lang/references/resource-acquisition-and-cleanup-patterns.md` — **Resource acquisition and cleanup patterns**: Real multi-resource init-style constructors, the count-based rollback
  - `programming/error-handling-defer-zig-lang/references/switch-inferred-sets-and-builtins.md` — **`switch` on errors, inferred error sets, and the error builtins**: Verified against the Zig 0.16.0 language reference (#Inferred-Error-Sets)
  - `programming/error-handling-defer-zig-lang/references/try-catch-and-orelse.md` — **`try`, every `catch` form, and `if`/`else |err|`**: Verified against the Zig 0.16.0 language reference

#### `hardware-fingerprinting-zig-lang`

Derive a stable Hardware ID in Zig and bind a signed software license to one purchaser's machine, so a license can't be copied elsewhere. Covers per-OS identifier sources — Windows registry MachineGuid and SMBIOS UUID via WMI, read through…

_Topics — open only what you need:_
  - `programming/hardware-fingerprinting-zig-lang/references/cimport-and-c-interop-patterns.md` — **C interop in Zig 0.16.0 — `@cImport` vs `b.addTranslateC` vs hand-written `extern`**: Zig has always had three ways to call a C/OS API, and 0.16.0 changed which one is
  - `programming/hardware-fingerprinting-zig-lang/references/embedding-hwid-in-signed-license.md` — **Embedding the HWID in a signed license and asserting it at runtime**: This skill derives a HWID; it does not sign or verify anything. The sibling skill
  - `programming/hardware-fingerprinting-zig-lang/references/mac-address-antipattern-and-stability.md` — **Why MAC addresses are a bad HWID input, and a real stability ranking**: A MAC address fails as HWID material for four unrelated reasons — it isn't one weak
  - `programming/hardware-fingerprinting-zig-lang/references/sha256-blake3-fingerprint-construction.md` — **Building the fingerprint — `Sha256`/`Blake3` composition, delimiters, and hex encoding**: Both verified directly against lib/std/crypto/sha2.zig and lib/std/crypto/blake3.zig
  - `programming/hardware-fingerprinting-zig-lang/references/unix-hardware-identifiers.md` — **Linux and macOS hardware identifiers — `machine-id` under `std.Io`, and `gethostuuid`/IOKit**: a trailing newline, generated once at install/first-boot time by
  - `programming/hardware-fingerprinting-zig-lang/references/windows-hardware-identifiers.md` — **Windows hardware identifiers — `MachineGuid`, SMBIOS UUID, and why you must hand-declare the registry API in 0.16.0**: None of these three is sufficient alone: MachineGuid is the easiest to read but is

#### `memory-safety-allocators-zig-lang`

Production-grade command of Zig's memory model: spatial safety versus Zig's deliberate rejection of temporal safety, and how explicit Allocator parameters eliminate hidden allocation. Covers the allocator zoo — DebugAllocator,…

_Topics — open only what you need:_
  - `programming/memory-safety-allocators-zig-lang/references/allocator-interface-and-philosophy.md` — **The `Allocator` interface and the "explicit, not hidden" philosophy**: Verified against Zig 0.16.0 (lib/std/mem/Allocator.zig, lib/std/heap.zig, doc/langref/test_allocator.zig).
  - `programming/memory-safety-allocators-zig-lang/references/allocator-zoo-production-guide.md` — **The allocator zoo, production-rated**: Verified against Zig 0.16.0 source: lib/std/heap.zig,…
  - `programming/memory-safety-allocators-zig-lang/references/defer-errdefer-cleanup-patterns.md` — **`defer`/`errdefer` for deterministic allocation cleanup**: Verified against Zig 0.16.0 (doc/langref/test_defer.zig, test_errdefer_capture.zig, test_invalid_defer.zig).
  - `programming/memory-safety-allocators-zig-lang/references/spatial-safety-and-optionals.md` — **Spatial safety, optionals, and pointers**: Verified against Zig 0.16.0 (lib/std/mem.zig, doc/langref/.zig official examples).
  - `programming/memory-safety-allocators-zig-lang/references/temporal-safety-uaf-double-free.md` — **Use-after-free and double-free: the reality, not the theory**: Verified against Zig 0.16.0 source (lib/std/heap/debug_allocator.zig, lib/std/mem/Allocator.zig, lib/std/start.zig) and empirically, by compiling and…

#### `offline-licensing-zig-lang`

Implement fully-offline, cryptographically sound license validation for one-time-purchase Zig desktop software using Ed25519 signatures via Zig's own std.crypto.sign.Ed25519 — no FFI needed. Covers…

_Topics — open only what you need:_
  - `programming/offline-licensing-zig-lang/references/client-verification-and-tamper-resistance.md` — **Client-side verification and tamper resistance**: Everything in this file runs on the customer's machine, on a file you do not
  - `programming/offline-licensing-zig-lang/references/end-to-end-workspace-example.md` — **A full compiling project: build.zig, signer, verifier, and tests**: A single package, one build.zig, three modules: license_core (shared logic,
  - `programming/offline-licensing-zig-lang/references/expiry-and-clock-tampering.md` — **Expiry enforcement and clock-tampering resistance**: If you've written Zig before 2026, your instinct is std.time.timestamp().
  - `programming/offline-licensing-zig-lang/references/json-parsing-and-base64-encoding.md` — **JSON parsing and base64 encoding in depth**: Both modules below are exercised twice in this skill's flow — once for the
  - `programming/offline-licensing-zig-lang/references/keypair-generation-and-key-management.md` — **Vendor keypair generation and private-key custody**: All source referenced below is read directly from the real ziglang/zig 0.16.0
  - `programming/offline-licensing-zig-lang/references/license-payload-design-and-signing.md` — **Designing the signed JSON payload and the offline signer**: Keep the payload a flat, explicit struct — no optional fields you'd forget to

#### `testing-leak-detection-zig-lang`

Write and debug Zig's built-in tests: test "name" { ... } blocks colocated with code, run via zig test or wired into build.zig with b.addTest/root_module/b.addRunArtifact and a test step; the assertion surface expect, expectEqual,…

_Topics — open only what you need:_
  - `programming/testing-leak-detection-zig-lang/references/assertions-and-comparisons.md` — **Assertions — `expect`, `expectEqual`, `expectError`, and the comparison family**: Contents: [Quick reference](#quick-reference) · [expect](#expect) ·
  - `programming/testing-leak-detection-zig-lang/references/build-zig-test-wiring.md` — **Wiring tests into `build.zig` — `addTest`, `addRunArtifact`, and the `test` step**: Contents: [The mandatory shape: root_module](#the-mandatory-shape-root_module) ·
  - `programming/testing-leak-detection-zig-lang/references/check-all-allocation-failures.md` — **`std.testing.checkAllAllocationFailures` — fuzzing your own error paths**: Contents: [What it's for](#what-its-for) · [Signature](#signature) ·
  - `programming/testing-leak-detection-zig-lang/references/testing-allocator-leak-detection.md` — **`std.testing.allocator` — leak detection, mechanics, and its one big gotcha**: Contents: [What testing.allocator actually is](#what-testingallocator-actually-is) ·
  - `programming/testing-leak-detection-zig-lang/references/zig-test-fundamentals.md` — **Test blocks, `zig test`, and test discovery**: Contents: [Two ways to write a test block](#two-ways-to-write-a-test-block) ·

#### `ui-frameworks-zig-lang`

Choose and implement a Zig GUI stack by weighing immediate-mode against retained-mode architecture and each contender's maintenance state: DVUI (david-vanderson/dvui, immediate-mode, MIT, tracks current Zig), Capy (capy-ui/capy,…

_Topics — open only what you need:_
  - `programming/ui-frameworks-zig-lang/references/capy-cross-platform-native.md` — **Capy — cross-platform native-OS-control abstraction**: Repo: [capy-ui/capy](https://github.com/capy-ui/capy) · License: MPL-2.0 · Verified
  - `programming/ui-frameworks-zig-lang/references/dvui-immediate-mode.md` — **DVUI — pure immediate-mode Zig GUI**: Repo: [david-vanderson/dvui](https://github.com/david-vanderson/dvui) · License: MIT · Verified
  - `programming/ui-frameworks-zig-lang/references/immediate-vs-retained-mode.md` — **Immediate vs retained mode — the architecture decision underneath every Zig GUI choice**: Every trade-off in SKILL.md's decision table traces back to one question: does the library
  - `programming/ui-frameworks-zig-lang/references/knots-gpu-spirv-immediate-mode.md` — **Knots — GPU-accelerated immediate mode, Zig-authored shaders compiled to SPIR-V**: Repo: [codeberg.org/shahwali/knots](https://codeberg.org/shahwali/knots) — note this is
  - `programming/ui-frameworks-zig-lang/references/theming-fonts-and-ecosystem-landscape.md` — **Theming, fonts, and the rest of the Zig UI landscape**: How much "theming" even means depends entirely on which architecture from
  - `programming/ui-frameworks-zig-lang/references/zylix-central-brain-wrapper.md` — **Zylix — the "central brain" native wrapper**: Repo: [kotsutsumi/zylix](https://github.com/kotsutsumi/zylix) · License: Apache-2.0 · Verified

### TypeScript · Node · React · Next.js

#### `nextjs`

Use this when building, reviewing, or debugging a Next.js application — especially anything on the modern App Router (the app/ directory, React Server Components, 'use client'/'use server', layouts/pages, route handlers, Server Actions, use…

_Topics — open only what you need:_
  - `programming/nextjs/references/app-router-and-routing.md` — **App Router: file conventions, routing topologies & navigation**: The App Router is file-system-based: nested directories in app/ define the
  - `programming/nextjs/references/config-turbopack-and-security.md` — **Configuration, Turbopack, data security & debugging**: headers. The options you'll reach for most:
  - `programming/nextjs/references/optimization-metadata-and-seo.md` — **Asset optimization, CSS, metadata & SEO**: Next ships built-in primitives that protect the Core Web Vitals — Largest
  - `programming/nextjs/references/pages-router-and-migration.md` — **Pages Router (legacy), static exports & migration**: The App Router is the modern default, but the Pages Router (pages/) is fully
  - `programming/nextjs/references/rendering-data-and-caching.md` — **Rendering, data fetching, mutations & the caching architecture**: This is where App Router differs most from a React SPA and from the old

#### `nodejs`

Deep, production-grade Node.js expertise — the server-side JavaScript runtime (V8 + libuv). Covers the event loop and async model (EventEmitter, timers, process.nextTick vs microtasks, graceful shutdown), modules (CommonJS vs ESM,…

_Topics — open only what you need:_
  - `programming/nodejs/references/concurrency-and-scaling.md` — **Concurrency & multi-core scaling: child_process, cluster, worker_threads**: an args array. If you truly need shell features (pipes, globs), validate
  - `programming/nodejs/references/diagnostics-testing-and-native.md` — **Diagnostics, the built-in test runner, profiling, native addons**: import { test, describe, mock } from "node:test";
  - `programming/nodejs/references/event-loop-and-runtime.md` — **Event loop, events, timers, process lifecycle, path & URL**: One main thread runs your JS on V8; libuv hands blocking work (fs, DNS,
  - `programming/nodejs/references/http-networking-and-tls.md` — **HTTP servers & clients, TLS, crypto**: A Node server exposed without limits is a DoS target. Configure explicitly:
  - `programming/nodejs/references/modules-and-packages.md` — **Modules: CommonJS vs ESM, resolution, package.json**: Modern Node also syntax-detects ESM in extensionless/ambiguous entry points,
  - `programming/nodejs/references/security.md` — **Production security: permissions, sandbox reality, supply chain, app-layer**: Least-privilege for the runtime itself:
  - `programming/nodejs/references/versions-and-updates.md` — **Node.js versions — live state + this skill's monthly update protocol**: 2029-04-30). Highlights: Temporal API enabled by default; V8 14.6

#### `nodejs-expert`

Comprehensive architectural, security, and implementation best practices for building production-grade applications with Node.js. Use this whenever you are writing Node.js code, making architectural decisions regarding concurrency (cluster…

_Topics — open only what you need:_
  - `programming/nodejs-expert/references/concurrency-scaling.md` — **Concurrency, Parallelism, and Multi-Core Architectures**
  - `programming/nodejs-expert/references/core-runtime.md` — **Core Runtime Mechanisms and Modules**
  - `programming/nodejs-expert/references/diagnostics-extensibility.md` — **Diagnostics, Profiling, and Extensibility**
  - `programming/nodejs-expert/references/networking-http.md` — **Network Infrastructure and HTTP Interfaces**
  - `programming/nodejs-expert/references/security-paradigms.md` — **Production-Grade Security Paradigms**

#### `react`

Use this when writing, reviewing, refactoring, or debugging React code — components, JSX, hooks (useState/useEffect/useMemo/useRef/useTransition…), state management, props, context, refs, effects, Suspense, error boundaries, forms,…

_Topics — open only what you need:_
  - `programming/react/references/describing-ui.md` — **Describing the UI: components, JSX, purity, lists & keys**: React UIs are built from components — reusable functions that return JSX
  - `programming/react/references/dom-rendering-and-server.md` — **react-dom: client rendering, server rendering, forms & resources**: React splits the core reconciler (react) from the web renderer (react-dom).
  - `programming/react/references/escape-hatches-refs-and-effects.md` — **Escape hatches: refs, Effects & performance**: Most logic fits React's declarative model. When you must step outside it — touch a
  - `programming/react/references/hooks-and-apis-reference.md` — **Hooks & top-level API reference (index)**: A compact lookup for which built-in hook or API to reach for, and the official
  - `programming/react/references/managing-state.md` — **Managing state: structure, lifting, Context, reducers, reset**: As an app grows, where state lives and how it's shaped matter more than any
  - `programming/react/references/state-and-interactivity.md` — **Interactivity: events, the render lifecycle & state**: State is how a component remembers things across renders. Getting three mechanics

#### `typescript`

Deep, production-grade TypeScript expertise — the typed superset of JavaScript. Covers the type system, compiler configuration, modules & Node interop, runtime-boundary validation (unknown + schema validation), and production-grade scale…

_Topics — open only what you need:_
  - `programming/typescript/references/advanced-types-and-patterns.md` — **Advanced types & patterns: unions, conditional/mapped types, satisfies, branding, runtime boundaries**: In production, never model complex state with optional boolean flags (isLoading, isError). Always use discriminated unions to make illegal states…
  - `programming/typescript/references/modules-and-node-interop.md` — **Modules & Node interop: resolution modes, ESM/CJS in TS, type stripping, publishing types**: extensions, and you write .js even from .ts files
  - `programming/typescript/references/production-architecture.md` — **Production Architecture & Scale: TS 7 Monorepos, AI-Native Typing, and Domain Boundaries**: As of 2026, TypeScript has evolved from a simple developer productivity tool into a foundational layer for large-scale production architecture. This…
  - `programming/typescript/references/tsconfig-and-compiler.md` — **tsconfig & the compiler: strictness, TS 7 Go-native compiler, TS 6.0 defaults, migration**: types. array.find(), index signatures (noUncheckedIndexedAccess adds
  - `programming/typescript/references/type-system-essentials.md` — **Type-system essentials: structural typing, uncertainty, narrowing, generics, utility types**: types. No inheritance declaration needed. The rules that surprise people:
  - `programming/typescript/references/versions-and-updates.md` — **TypeScript versions — live state + this skill's monthly update protocol**: compiler ("tsgo"): complete rewrite from JS to Go. 8×–12× faster

### AI integration

#### `ai-model-gateway`

Build a dynamic, multi-provider AI model gateway — auto-fetch the LIVE model list from each provider, read real capabilities from each provider's OWN metadata (never regex the model id), normalize everything into one UnifiedModel shape, and…

_Topics — open only what you need:_
  - `programming/ai-model-gateway/references/auth-and-byok.md` — **Authentication & BYOK**: Two questions decide the whole auth design: who is allowed to use a model,
  - `programming/ai-model-gateway/references/orchestration.md` — **Orchestration, normalization & SDKs**: How to turn N different /models responses into one predictable list, fetch
  - `programming/ai-model-gateway/references/providers.md` — **Provider auto-fetch cheat sheet**: Per-provider recipe for the live model fetch: endpoint · auth · response shape
  - `programming/ai-model-gateway/references/versions-and-updates.md` — **Versions & monthly update protocol**: This skill documents a fast-moving domain: providers ship, rename, and

---

_Generated by `scripts/sync-skills.mjs` on 2026-12-16,
from the folders bundled in this package (`--from-package`). Run it without the flag on a machine that has the skills to refresh them._
