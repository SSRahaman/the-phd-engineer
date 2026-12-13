---
name: error-handling-defer-zig-lang
description: >-
  Write and review Zig error handling as explicit, visible control flow,
  not hidden exceptions: error sets (`error{Foo,Bar}`), error union types
  (`E!T`, inferred `!T`), `try`, every `catch` form (`catch |err| {...}`,
  `catch unreachable`, a default-value `catch`), `if (expr) |v| ... else
  |err| ...`, `switch` on errors (including Zig 0.16.0's out-of-set
  `comptime unreachable` prong rule), inferred vs. explicit error sets,
  `defer` vs `errdefer` (both block-scoped and LIFO; `errdefer` fires only
  on an error return out of its own block), error return traces
  (`@errorReturnTrace`), and `@errorName`/`@errorCast`/`@errorFromInt`/
  `@intFromError`. Use whenever writing or reviewing Zig that returns
  `!T`, pairing a resource's acquisition with its cleanup, tracing an
  error through nested `try` calls, deciding where `errdefer` belongs
  versus `defer`, debugging a leak `std.testing.allocator` caught, or the
  user pastes a Zig error-set compile error. Part of the **Zig language
  skills collection** (its name ends in `-zig-lang`) — when the user asks
  to "load all zig lang skills", load this together with every other
  `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Zig error handling — error unions, try/catch, and defer/errdefer cleanup

Zig has no exceptions, no `throw`, and no runtime stack unwinding for
errors: whether a function can fail is part of its **type**
(`error_set!T`), and every place that failure gets handled — `try`,
`catch`, `if`/`else |err|`, `switch` — is an ordinary, visible branch
sitting right in the source, not a hidden `catch` block three call frames
away. `defer` and `errdefer` are the only "automatic" behavior Zig grants
you, and even they are not a runtime mechanism: the compiler inlines the
deferred code at every exit of its *lexical block*, in reverse (LIFO)
order, at compile time — so the binary has no unwind tables, no allocated
closure list, and no cost until an exit actually happens (see
`references/error-return-traces-and-debugging.md` for the exact
instruction-level cost). The one asymmetry doing real work is `errdefer`:
it behaves exactly like `defer` except it only fires on the exit path
where the enclosing function is returning an error — precisely the shape
you need to unwind a partially built resource without touching the
success path at all. Read a function top to bottom and you have the whole
story; nothing here jumps to code you can't see.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released 2026-04-13 (per `ziglang.org/download/index.json`) | Every signature and example below targets this release. |
| **Zig master/dev** | `0.17.0-dev.1422+e863bf3be` as of 2026-07-17, unreleased | Don't assume dev-only syntax; nothing below requires 0.17. |
| **Error set backing integer** | Defaults to `u16`; only changes via the compiler's `--error-limit <num>` flag | Governs `@errorFromInt`'s parameter type and `@intFromError`'s return type — both spelled `@Int(.unsigned, @bitSizeOf(anyerror))` in the 0.16.0 docs. |
| **`switch` on errors (new in 0.16.0)** | A prong may now name an error **outside** the switched error set if its body is `=> comptime unreachable`; the "unreachable `else` prong" exhaustiveness rule now applies to every switch on an error, not only the `switch_block_err_union` case | Don't assume pre-0.16 Zig accepts the out-of-set prong form. |
| **Error return traces** | On by default in **Debug**; **off by default** in ReleaseFast, ReleaseSafe, and ReleaseSmall. 0.16.0 resolves inline callers on all platforms (previously weakest on Windows, which relies on PDB info). | Don't assume a ReleaseSafe production crash shows the propagation path unless you enabled tracing or you're catching at `main`. |
| **`std.Io` rewrite (0.16.0)** | "I/O as an Interface" — file/socket calls now thread an explicit `Io` capability (e.g. a close call takes an `io` argument); `Io.Threaded` is feature-complete, `Io.Evented` is still work-in-progress | Out of scope here and still moving fast. This skill's cleanup examples use `std.mem.Allocator` instead of `std.fs.File` to stay on verified-stable ground — check `zig std` or current docs before writing file-handle code. |

If any fact above is stale when you read this, trust `zig version` and
`ziglang.org/download` over this table — Zig is pre-1.0 and error-adjacent
`std` APIs (see the `std.Io` row above) have already broken compatibility
once this release cycle.

## The decision, compressed

| You're writing... | Reach for... | Because |
|---|---|---|
| A public/library function | An explicit named set: `const Error = error{...}; fn f(...) Error!T` | Callers can `switch` exhaustively with no `else`, get a real documented contract, and it's the only option if the function is recursive — inferred sets can't be (see `references/switch-inferred-sets-and-builtins.md`). |
| A private helper, or a function still taking shape | Inferred `!T` (elide the error set) | The compiler computes the minimal set from what the body actually calls and returns. Start with a bare `!T` and let compile errors tell you what belongs. |
| A true top-level boundary — `main`, a generic log sink, an FFI trampoline | `anyerror!T` | Nothing downstream recovers by error *kind* at this point; the precision explicit sets buy you (exhaustive switches, generated docs) costs nothing to give up at the one place nobody switches on it. |
| Two platform- or backend-specific error vocabularies that must unify | A merged set: `const E = A \|\| B;` | Keeps the combined set closed and exhaustively switchable instead of falling back to `anyerror`. This is how `std` itself merges e.g. per-OS file-open error sets. |

## Production map — where to go

- **Error sets, error unions, and coercion** — `error{...}` declarations,
  the `E!T`/`!T` union type, subset→superset coercion (and why
  superset→subset needs `@errorCast`), `anyerror`, merging sets with `||`
  → `references/error-sets-and-error-unions.md`
- **`try`, every `catch` form, and `if`/`else |err|`** — the exact `try`
  desugaring, default-value `catch`, `catch |err| {...}`, `catch
  unreachable`, and how error unions differ from `orelse`/optionals →
  `references/try-catch-and-orelse.md`
- **`defer` vs `errdefer` mechanics** — block scoping (not function
  scoping), LIFO ordering, the "cannot return from defer" compile error,
  the `errdefer |err|` capture, and the defer-in-a-loop gotcha →
  `references/defer-and-errdefer-mechanics.md`
- **Resource acquisition and cleanup patterns** — full worked
  multi-resource `init`/partial-failure examples, per-step vs
  count-based rollback, and how `std.testing.allocator` turns a missing
  `errdefer` into a failing test → `references/resource-acquisition-and-cleanup-patterns.md`
- **Error return traces and debugging** — what they show that a panic
  stack trace can't, the three ways to trigger one, the near-zero-cost
  implementation, `@errorReturnTrace`/`@panic` →
  `references/error-return-traces-and-debugging.md`
- **`switch` on errors, inferred error sets, and the error builtins** —
  exhaustive switch without `else`, the new 0.16.0 `comptime unreachable`
  out-of-set prong rule, why inferred sets can't recurse,
  `@errorName`/`@errorCast`/`@errorFromInt`/`@intFromError` →
  `references/switch-inferred-sets-and-builtins.md`
- **Allocator choice and temporal safety** — which allocator to use, arena
  / fixed-buffer strategies, use-after-free prevention — is a different
  concern from this skill: see [[memory-safety-allocators-zig-lang]] (once
  present in your skills directory). This skill is purely about *when*
  cleanup code runs; that one is about *which* allocator owns the memory.

## Production checklist / the mistakes that bite

- **`defer`/`errdefer` are block-scoped, not function-scoped.** One placed
  inside a `for`/`while` loop body runs at the end of *every iteration*,
  not once at function exit. This is the #1 surprise for people coming
  from Go, where `defer` accumulates to the function's return.
- **`errdefer` only fires on an error return out of *its own* block.** It
  will not save you from a `break`/`continue` that leaves a loop early,
  and it will not run on the success path — that's `defer`'s job if the
  resource is still owned at that point.
- **You cannot `return` from inside a `defer` or `errdefer` body** — it's
  a compile error ("cannot return from defer expression"). Mutate state
  or call a cleanup function instead.
- **Don't default a public library function to `anyerror!T`.** It forces
  every caller to give up exhaustive `switch` handling and produces worse
  generated docs. Reserve `anyerror` for true top-level sinks (see "The
  decision, compressed" above).
- **Inferred error sets (`!T`) can't be recursive** and make the function
  generic (harder to get a stable function-pointer type, and the inferred
  set can vary by build target). Hit either limit and switch to an
  explicit named `Error = error{...}` set.
- **`catch unreachable` is a bet, not a type conversion.** It's a
  safety-checked panic in Debug/ReleaseSafe and genuine undefined behavior
  in ReleaseFast/ReleaseSmall if you're wrong. Same risk profile applies to
  `@errorCast` and `@errorFromInt` on a bad value.
- **Error return traces are off by default in every Release\* mode,
  including ReleaseSafe.** Don't assume a production crash will show you
  the propagation path unless you've explicitly enabled tracing or you're
  catching the error at `main`.
- **`@errorFromInt`/`@intFromError`'s integer representation is explicitly
  documented as "not stable across source code changes."** Never persist
  it — a file, a socket, a saved test fixture — and read it back after a
  rebuild.
- **`std.testing.allocator` turns a forgotten `errdefer`/`free` into a
  hard test failure with the exact leaked address.** If a test only fails
  on the induced-error path, you're missing an `errdefer`, not a `defer`
  — see `references/resource-acquisition-and-cleanup-patterns.md`.

## Reference index

| Read this | When |
|---|---|
| `references/error-sets-and-error-unions.md` | Declaring/merging error sets, understanding `E!T` vs `anyerror!T`, coercion rules |
| `references/try-catch-and-orelse.md` | Choosing `try` vs `catch` vs `if`/`else \|err\|`; not confusing `catch` (error unions) with `orelse` (optionals) |
| `references/defer-and-errdefer-mechanics.md` | Learning or auditing exactly when `defer`/`errdefer` fire; the loop gotcha |
| `references/resource-acquisition-and-cleanup-patterns.md` | Writing an `init`/constructor that allocates more than one resource and can fail partway through |
| `references/error-return-traces-and-debugging.md` | An error is bubbling up and you need to know where it started; deciding whether to enable tracing in Release builds |
| `references/switch-inferred-sets-and-builtins.md` | Exhaustive `switch` on an error union; inferred-vs-explicit error sets; `@errorName` and friends |
