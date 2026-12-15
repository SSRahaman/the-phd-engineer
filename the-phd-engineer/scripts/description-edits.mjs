/**
 * Hand edits to the descriptions of mirrored skills, applied by scripts/sync-skills.mjs before the
 * mechanical fitting in lib/skillDescription.mjs.
 *
 * Each entry is `skill name: [[old text, new text], ...]`. Every `old` is replaced by its `new` in
 * the BUNDLED copy only; the original under `~/.claude/skills` is never changed.
 *
 * >>> WHY hand edits at all: two things a rule cannot do well. (1) Angle brackets: Claude refuses a
 * description that holds `<` or `>`, and only a person can say that `Arc<Mutex<T>>` should read
 * "`Arc`-wrapped `Mutex`". (2) A description still over 1,024 characters after its example lists are
 * dropped needs a sentence reworded, and which words can go is a judgement.
 *
 * >>> RULE: an `old` text that is no longer in the original is reported by the sync as "no longer
 * matches". That means the original was rewritten: read the new description and fix or delete the
 * entry. The best fix is always to shorten the original itself, then delete the entry here.
 */
export const DESCRIPTION_EDITS = {
  "sre-slo-error-budgets-devops": [
    ["(<50% cap)", "(under 50% cap)"],
  ],
  "gcp-compute-networking-devops": [
    [" instead of legacy scopes like `storage-ro`", ""],
  ],
  "ai-model-gateway": [
    ["add support for <provider>", "add support for another provider"],
  ],
  "build-modes-zig-lang": [
    ["`-Doptimize=<mode>`", "`-Doptimize=`"],
  ],
  "concurrency-rust-lang": [
    ["`Arc<Mutex<T>>`/`RwLock<T>`", "`Arc`-wrapped `Mutex`/`RwLock`"],
  ],
  "error-handling-rust-lang": [
    ["`Result<T, E>`/`Option<T>`", "`Result`/`Option`"],
  ],
  "ownership-borrowing-rust-lang": [
    ["`Rc<RefCell<T>>`", "`Rc`-wrapped `RefCell`"],
  ],
  "secret-zeroization-rust-lang": [
    ["`Zeroizing<T>`", "`Zeroizing`"],
    ["`Secret<T>`→`SecretBox<T>`", "`Secret`→`SecretBox`"],
  ],
  "testing-leak-detection-zig-lang": [
    ["`test <decl> { ... }`", "`test some_decl { ... }`"],
  ],
  "traits-generics-rust-lang": [
    ["`Box<T>`", "`Box`"],
  ],
  "react": [
    ["`<Activity>`, `<ViewTransition>`", "the Activity and ViewTransition components"],
    ["(`createRoot`/`hydrateRoot`, streaming SSR, `prerender`)", "(`createRoot`/`hydrateRoot`, streaming SSR)"],
    ["`useState`/`useEffect`/`useMemo`/`useReducer`/ `useContext`/`useRef`/`useTransition`/`useOptimistic`/`useActionState`…", "`useState`/`useEffect`/`useMemo`/`useRef`/`useTransition`…"],
    ["Prefer this skill over improvising from memory, because React's rules (purity, immutable state updates, when NOT to use an Effect) are exactly where subtle, hard-to-debug bugs come from.", "Prefer this skill over improvising from memory: React's rules (purity, immutable state updates, when NOT to use an Effect) are where subtle bugs come from."],
    ["For Next.js-specific App Router / Server Components / caching questions, use the `nextjs` skill instead (or alongside this one).", "For Next.js App Router, Server Components or caching questions, use the `nextjs` skill instead or alongside this one."],
  ],
  "anti-debugging-rust-lang": [
    ["; the Linux-only `debugoff` crate's randomized ptrace-loop pattern", "; the Linux-only `debugoff` crate"],
    [" flag checks, and Mach exception-port inspection via `libc`/`mach2`", ", and Mach exception ports via `libc`/`mach2`"],
    ["the PEB `BeingDebugged`/`NtGlobalFlag` fields", "PEB `BeingDebugged`/`NtGlobalFlag`"],
  ],
  "anti-debugging-zig-lang": [
    ["`NtQueryInformationProcess`'s `ProcessDebugPort`/`ProcessDebugObjectHandle`/`ProcessDebugFlags`", "`NtQueryInformationProcess`"],
    ["via a single `switch (builtin.os.tag)` dispatcher", "via one `switch (builtin.os.tag)` dispatcher"],
    [" on 0.16.0's `std.Io` file API", " via 0.16.0's `std.Io`"],
  ],
  "binary-integrity-zeroization-zig-lang": [
    ["with `std.elf.Header.iterateSectionHeadersBuffer` (Linux) or `std.macho.LoadCommandIterator` (macOS)", "with `std.elf` (Linux) or `std.macho` (macOS)"],
    ["opening the running executable via `std.process.openExecutable`/`std.process.Init`, ", "opening the running executable, "],
    [" — including the chicken-and-egg bootstrap problem and a verified `build.zig` placeholder-patch pattern", " — including a verified `build.zig` placeholder-patch pattern for the bootstrap problem"],
    ["constant-time comparison with `std.crypto.timing_safe.eql`/ `compare`", "constant-time comparison with `std.crypto.timing_safe`"],
    [", and the cold-boot/core-dump/swap threat model plus `std.process.lockMemory`", ", and the cold-boot/core-dump/swap threat model"],
  ],
  "cargo-workspaces-rust-lang": [
    ["— compile-verified rules for which extra keys are allowed vs. silently ignored vs. hard errors — ", "— with compile-verified rules for which extra keys are ignored or rejected — "],
    ["the whole-workspace feature-unification default `cargo-hakari` works around, ", "feature unification and `cargo-hakari`, "],
    [" Includes a real, compiled `rand` 0.8-vs-0.9 dependency-skew failure and its fix.", " Includes a real `rand` 0.8-vs-0.9 skew failure and its fix."],
    ["and publishing/versioning members with `cargo publish --workspace` and `cargo-release`/`release-plz`", "and publishing members with `cargo publish --workspace` or `cargo-release`/`release-plz`"],
    ["resolver v1/v2/v3 and edition 2024's MSRV-aware resolving", "resolver v1/v2/v3 and MSRV-aware resolving"],
  ],
  "hardware-fingerprinting-rust-lang": [
    [" by current version and maintenance status", " by version and maintenance status"],
  ],
  "hardware-fingerprinting-zig-lang": [
    [", read through hand-declared `advapi32`/COM externs since Zig 0.16.0 dropped `std.os.windows.advapi32`", ", read through hand-declared `advapi32`/COM externs"],
    [" via `gethostuuid(3)` or IOKit's `IOPlatformExpertDevice`", " via `gethostuuid(3)` or IOKit"],
    ["`@cImport` versus the now-current `b.addTranslateC` C-interop path, hand-written `extern`/`callconv(.winapi)` declarations, ", "`@cImport` versus `b.addTranslateC`, hand-written `extern` declarations, "],
  ],
  "memory-safety-allocators-zig-lang": [
    ["Give Claude production-grade command of Zig's memory model", "Production-grade command of Zig's memory model"],
    [" silently skip", " skip"],
  ],
  "observability-tracing-rust-lang": [
    [" Plus `tracing-subscriber`'s `Layer`/`Registry` composition", " Plus `Layer`/`Registry` composition"],
    [" instead of unstructured `println!`/`log` lines", " instead of `println!`/`log` lines"],
  ],
  "offline-licensing-zig-lang": [
    [" — no FFI to `ed25519-dalek` or libsodium needed", " — no FFI needed"],
    [", why a single flipped byte fails verification", ""],
  ],
};
