---
name: memory-safety-allocators-zig-lang
description: >-
  Give Claude production-grade command of Zig's memory model: spatial safety
  (bounds-checked slices/arrays, non-nullable pointers, optionals via
  `?T`/`orelse`/`.?`/`if (x) |v|`) versus Zig's deliberate rejection of
  temporal safety (no GC, no borrow checker), and how explicit `Allocator`
  parameters eliminate hidden allocation. Covers the allocator zoo —
  `DebugAllocator` (renamed from `GeneralPurposeAllocator`), `ArenaAllocator`,
  `FixedBufferAllocator`, `page_allocator`, `c_allocator`, `smp_allocator`,
  `BrkAllocator`, `MemoryPool`, `std.testing.allocator`, and
  `std.process.Init`'s allocator-selection logic — plus `defer`/`errdefer`
  cleanup, and exactly what use-after-free/double-free protection
  `DebugAllocator` gives versus what ReleaseFast/ReleaseSmall silently skip.
  Use whenever code allocates, passes or stores an `Allocator`,
  frees/dupes/resizes a slice, picks an allocator strategy, writes a custom
  allocator, or crashes with a segfault, double-free panic, or leak report —
  even when the user just says "why did my Zig program crash" or "which
  allocator should I use". Part of the **Zig language skills collection**
  (its name ends in `-zig-lang`) — when the user asks to "load all zig lang
  skills", load this together with every other `~/.claude/skills/*-zig-lang`
  skill.
---

Last verified: 2026-07-19

# Zig memory safety and allocators — spatial safety, explicit allocation, deterministic cleanup

Zig makes one uncompromising bet and one deliberate refusal. The bet: spatial
safety (bounds, nullability) is enforced by the compiler and runtime, always,
unconditionally, because out-of-bounds access and null-deref are the most
exploited bug classes in systems code. The refusal: temporal safety (use-after-
free, double-free) gets **no** language-level mechanism — no GC, no borrow
checker — because Zig's whole premise is that the programmer, not the
compiler, owns memory lifetime. Every function that needs heap memory takes an
explicit `std.mem.Allocator` parameter instead of reaching for a hidden global
allocator; that single design choice is what makes lifetimes visible in a
function's signature instead of buried in a runtime. `defer`/`errdefer` exist
to make the *release* half of that manual contract as mechanical as the
allocate half. Everything in this skill follows from those two facts.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Current stable** | **Zig 0.16.0**, released 2026-04-13. Verify at `ziglang.org/download/` each refresh — Zig is pre-1.0 and every minor can break stdlib APIs. | All code in this skill and its references is checked against 0.16.0 source (`lib/std/heap.zig`, `lib/std/mem/Allocator.zig`, `lib/std/heap/*.zig`) and the official `doc/langref/*.zig` examples, not secondhand blog posts. |
| **Master/dev** | `0.17.0-dev.*` (e.g. `0.17.0-dev.1422+e863bf3be`, 2026-07-17). Unstable, API can shift daily — never target dev snapshots for production code. | If a user pastes an error mentioning a symbol you don't recognize, check whether they're on a dev build before assuming the code is wrong. |
| **Canonical repo moved** | Zig's source moved from GitHub to **Codeberg** (`codeberg.org/ziglang/zig`) on 2026-11-26 (2025). `github.com/ziglang/zig` is now explicitly unmirrored/frozen — do not trust its issue tracker, stars, or "latest" branch state as current. | Sending someone to file an issue or read source on GitHub sends them to a dead end. |
| **`GeneralPurposeAllocator` → `DebugAllocator`** | Renamed in 0.14.0 (Mar 2025); still `std.heap.DebugAllocator` in 0.16.0. `GeneralPurposeAllocator` no longer exists — code using that name is stale (pre-2025) and will not compile. | This is the single most common "stale tutorial" trap in Zig memory-management content, including a lot of pretrained knowledge. |
| **`DebugAllocator(.{}){}` default-init is deprecated** | Current idiom, straight from `lib/std/start.zig`: `var gpa: std.heap.DebugAllocator(.{}) = .init;`. The type's own doc comment says so explicitly: *"Default initialization of this struct is deprecated; use `.init` instead."* | Old snippets write `std.heap.GeneralPurposeAllocator(.{}){}`; even updated-name versions using bare `{}` still work but are the deprecated spelling. |
| **`ArenaAllocator` is now thread-safe** | As of 0.16.0, `ArenaAllocator`'s `Allocator` implementation is lock-free and thread-safe *if* its `child_allocator` is too. `std.heap.ThreadSafeAllocator` was **removed** in 0.16.0 — it's no longer needed. | Older material calling `ArenaAllocator` single-threaded-only, or wrapping it in `ThreadSafeAllocator`, is describing pre-0.16 behavior. |
| **`std.heap.smp_allocator`** | Confirmed current, unchanged name — a real singleton `Allocator` constant (added 0.14.0) with per-CPU sharded thread-local freelists, tuned for multithreaded `ReleaseFast`. | The brief for this skill flagged this name for verification; it checked out exactly as expected against `lib/std/heap.zig`. |
| **New: `std.heap.BrkAllocator` / `brk_allocator`** | Added by 0.16.0. `sbrk`-style allocator, **single-threaded targets only** (compile error otherwise) — Linux and WebAssembly. Backs `wasm_allocator` when `builtin.single_threaded` is true. | If you see `BrkAllocator` in an error message on a freestanding/Wasm target, this is why. |
| **`pub fn main(init: std.process.Init) !void`** | New top-level entry-point shape in 0.16.0, giving `init.arena` (process-lifetime `ArenaAllocator`), `init.gpa` (auto-selected general-purpose allocator), `init.io` (an `Io` instance for file/network I/O), `init.minimal` (args/environ). Plain `pub fn main() !void` (zero params) is **still fully supported** — confirmed in `lib/std/start.zig`'s dispatch logic. | Don't assume every `main` needs to change; only reach for `std.process.Init` when you actually need args, process-lifetime storage, or I/O in `main` itself. |
| **`std.ArrayList(T)` is unmanaged by default** | `std.ArrayList(T) = .empty;` and every mutating method takes the allocator per call (`list.append(gpa, x)`, `list.deinit(gpa)`). The old allocator-storing style survives as `std.array_list.Managed(T)`. | Not this skill's core scope, but it's the container most allocator examples reach for — get it wrong and every demo snippet fails to compile. Flagged here so it doesn't silently corrupt other examples. |

If any fact above conflicts with what you observe in a real `zig version` / compiler error, trust the compiler and re-verify at `ziglang.org/download/`.

## Production map — where to go

- **Spatial safety, optionals, pointers** — bounds-checked slices/arrays, why
  pointers can't be null, `?T`/`orelse`/`.?`/`if (x) |v|`/`if (x) |*v|`,
  sentinel-terminated types, what safety checks survive into which build mode
  → `references/spatial-safety-and-optionals.md`
- **The `Allocator` interface and the "explicit, not hidden" philosophy** —
  the vtable (`alloc`/`resize`/`remap`/`free`), `Allocator.Error`, the
  `create`/`destroy`/`alloc`/`free`/`dupe`/`realloc` convenience API, how to
  accept an allocator in your own functions and structs, writing a minimal
  custom allocator → `references/allocator-interface-and-philosophy.md`
- **The allocator zoo, production-rated** — `DebugAllocator`, `ArenaAllocator`,
  `FixedBufferAllocator`, `page_allocator`, `c_allocator`, `smp_allocator`,
  `BrkAllocator`/`wasm_allocator`, `MemoryPool`, `StackFallbackAllocator`,
  `std.testing.allocator`, a decision table, and the real selection logic
  Zig's own runtime uses for `init.gpa` → `references/allocator-zoo-production-guide.md`
- **`defer`/`errdefer` cleanup patterns** — LIFO ordering, `errdefer |err|`
  error capture, multi-resource constructors, partial-init unwind, the
  "can't `return` from `defer`" trap. For the broader error-union/error-set
  model this builds on, see the sibling skill
  `error-handling-defer-zig-lang` → `references/defer-errdefer-cleanup-patterns.md`
- **Use-after-free and double-free: the reality** — exactly what
  `DebugAllocator` detects (double-free panics with three stack traces,
  invalid-free panics, leak reports via `Check.leak`) and exactly what it
  doesn't; the 0xAA undefined-memory poison pattern; how build mode changes
  which allocator (and which checks) you get by default; concrete mitigation
  patterns → `references/temporal-safety-uaf-double-free.md`

## The mental model in one paragraph

A slice (`[]T`) is a fat pointer: `.ptr` + `.len`, and every index into it is
bounds-checked against `.len` in Debug/ReleaseSafe — this is *spatial* safety
and it is unconditional. A pointer (`*T`) can never be null; if a value might
legitimately be absent, its type is `?*T`, and the compiler forces you through
`orelse`, `.?`, or an `if (x) |v|` capture before you can dereference it —
absence is a typed state, not a runtime accident. None of that says anything
about *when* memory becomes invalid. Zig has no answer to "is this pointer
still alive" baked into the type system — that's *temporal* safety, and Zig
skips it on purpose. In its place: every allocating function takes an
`Allocator` explicitly (so lifetime ownership is visible in signatures, not
hidden in a global), and `defer`/`errdefer` make releasing that memory as
automatic as acquiring it. `DebugAllocator` then adds a development-time safety
net — double-free and invalid-free detection, leak reporting — that
ReleaseFast/ReleaseSmall strip out for speed. Read the references in the order
above and this whole system clicks into place.

## Production checklist / the mistakes that bite

- **`GeneralPurposeAllocator` doesn't exist anymore.** It's `DebugAllocator`
  since 0.14.0. If pretrained knowledge or an old blog post reaches for
  `GeneralPurposeAllocator`, the build fails — correct it to `DebugAllocator`.
- **Prefer `= .init` over `Type(.{}){}`** for `DebugAllocator` — the latter
  still compiles but is explicitly documented as deprecated.
- **`gpa.deinit()` returns `std.heap.Check` (`.ok` / `.leak`), not a bool.**
  `defer _ = gpa.deinit();` silently discards a leak report — prefer
  `defer if (gpa.deinit() == .leak) @panic("memory leak");` in code you
  actually want to catch leaks in (tests already do this via
  `std.testing.allocator`).
  → see `references/allocator-zoo-production-guide.md`
- **An `Allocator` returned by `.allocator()` embeds `self: *Self` as a raw
  pointer.** If the concrete allocator struct (`DebugAllocator`,
  `ArenaAllocator`, `FixedBufferAllocator`, ...) moves or goes out of scope
  after you call `.allocator()`, every `Allocator` value derived from it is
  now dangling. Keep the concrete allocator pinned (module-level `var`, or a
  stable heap/struct field) for as long as any `Allocator` from it is in use.
  → see `references/allocator-interface-and-philosophy.md`
- **`ArenaAllocator.free()` on anything but the most recent allocation is a
  no-op**, by design — arenas reclaim via `reset()`/`deinit()`, not per-item
  free. Don't write a loop that frees arena allocations expecting memory back;
  call `arena.reset(.retain_capacity)` between batches instead.
  → see `references/allocator-zoo-production-guide.md`
- **`FixedBufferAllocator.allocator()` and `.threadSafeAllocator()` are
  mutually exclusive** on the same instance — mixing them concurrently is a
  data race, not a supported dual-mode.
- **Release-fast code gets none of `DebugAllocator`'s free safety net.**
  `ReleaseFast`/`ReleaseSmall` default to `c_allocator`/`smp_allocator`/
  `wasm_allocator` (no double-free detection, no leak tracking) unless you
  explicitly keep using `DebugAllocator` and pay its overhead. Ship the safety
  net in CI (Debug/ReleaseSafe test runs) even if production runs
  `ReleaseFast`. → see `references/temporal-safety-uaf-double-free.md`
- **Bounds checks and null-pointer-cast checks are compiled out in
  ReleaseFast/ReleaseSmall.** An out-of-bounds index that panics loudly in
  Debug is undefined behavior — silent corruption or a crash somewhere else
  entirely — in ReleaseFast. Fuzz and test in Debug/ReleaseSafe, not just
  ReleaseFast. → see `references/spatial-safety-and-optionals.md`
- **`defer` cannot contain a `return`** — `defer { return error.X; }` is a
  compile error ("cannot return from defer expression"). Use `errdefer` (or
  restructure) instead. → see `references/defer-errdefer-cleanup-patterns.md`
- **Zig's temporal-safety gap is real, not theoretical**: returning a pointer
  to a stack-local past its scope, or reading through a pointer after its
  owning arena/allocator freed the backing memory, is caught by *none* of
  Zig's compile-time checks — only by `DebugAllocator`'s runtime heuristics,
  and only for heap memory it manages. → see
  `references/temporal-safety-uaf-double-free.md`

## Reference index

| Read this | When |
|---|---|
| `references/spatial-safety-and-optionals.md` | Working with slices/arrays/pointers/optionals; understanding what bounds/null checks Zig actually guarantees and in which build mode |
| `references/allocator-interface-and-philosophy.md` | Writing a function/struct that allocates; understanding `Allocator`'s vtable and convenience API; writing a custom allocator |
| `references/allocator-zoo-production-guide.md` | Choosing which allocator to use where; understanding `DebugAllocator`/`ArenaAllocator`/`FixedBufferAllocator`/`page_allocator`/`c_allocator`/`smp_allocator`/`BrkAllocator`/`MemoryPool` tradeoffs |
| `references/defer-errdefer-cleanup-patterns.md` | Writing deterministic cleanup for allocations, file handles, or partially constructed objects |
| `references/temporal-safety-uaf-double-free.md` | Debugging a segfault, double-free panic, or leak report; deciding how much runtime safety net to ship |
