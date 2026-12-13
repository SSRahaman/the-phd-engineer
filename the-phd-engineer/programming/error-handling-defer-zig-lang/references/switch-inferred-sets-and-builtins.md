# `switch` on errors, inferred error sets, and the error builtins

Verified against the Zig 0.16.0 language reference (`#Inferred-Error-Sets`)
and the 0.16.0 release notes' "switch" language-change entry, consulted
2026-07-19.

## Exhaustive `switch` on a closed error set needs no `else`

A `switch` over an error union behaves like a `switch` over an enum: if
the switched set is **closed** (explicitly named, not `anyerror`) and
every member has a prong, `else` is not required — the compiler proves
exhaustiveness for you, and a new error name added to the set later
becomes a compile error at every switch that doesn't yet handle it
(exactly the safety property you want from adding a new failure mode).

```zig
const ConfigError = error{ MissingKey, InvalidPort, ScratchTooLarge };

fn describe(err: ConfigError) []const u8 {
    return switch (err) {
        error.MissingKey => "a required key was missing",
        error.InvalidPort => "the port value did not parse",
        error.ScratchTooLarge => "the requested buffer exceeds the cap",
    };
    // no `else` needed — the three prongs above are the entire set
}
```

## Narrowing: handle some, re-propagate the rest

When a function only wants to *handle* a subset of the errors it can see
and pass the rest straight through, capture the switch's `else` prong —
that capture's type is automatically narrowed to "whatever's left":

```zig
fn parseWithFallback(raw: []const u8) error{InvalidPort}!u16 {
    return parsePort(raw) catch |err| switch (err) {
        error.MissingKey => 8080, // handled here, doesn't need to propagate
        else => |leftover| return leftover, // narrowed to error{InvalidPort}
    };
}
```

The return type only has to name `InvalidPort` — the compiler already
knows `MissingKey` can't reach the `else` arm's `return leftover;`,
because it was matched (and handled) by the explicit prong above it.

## New in 0.16.0: an out-of-set prong marked `comptime unreachable`

Previously, naming an error in a switch prong that the switched set
provably could not contain was a compile error. As of 0.16.0, a prong is
allowed to name such an error as long as its body is exactly `=>
comptime unreachable` — a statically-provable dead branch, not a runtime
assertion:

```zig
const NarrowError = error{ KeyMissing, TypeMismatch };

// Reused across call sites where the concrete error set differs; Overflow
// isn't a member of NarrowError, but the shared arm list stays complete
// and self-documenting instead of needing a second, trimmed-down copy.
fn describe(err: NarrowError) []const u8 {
    return switch (err) {
        error.KeyMissing => "a required key was missing",
        error.TypeMismatch => "a value had the wrong type",
        error.Overflow => comptime unreachable,
    };
}
```

The same release also generalized the "unreachable `else` prong" rule
(previously special-cased to one specific switch form) to apply to
**any** switch on an error, and fixed several issues with switching on
single-possible-value error sets — if you're targeting pre-0.16 Zig,
verify these forms compile there before relying on them.

## Inferred error sets: what actually gets inferred, and their limits

Prepending `!` with nothing on its left (`!T`, as opposed to `Error!T`)
asks the compiler to compute the function's error set from its body —
effectively the union of every `error.Name` literal it returns and every
error set propagated in from a callee via `try`/`catch |err| return
err`/a bare `return callee_result;`. This is why the language reference
recommends starting new functions with a bare `!T` and letting compile
errors — "did you forget to handle `error.X`" at each call site — guide
you toward an explicit set once the function's shape has settled.

Inference has two documented, concrete costs:

- **The function becomes generic**, which makes it harder to take a
  plain, stable function-pointer type from it, and its inferred set can
  in principle differ across build targets if the body branches on
  `comptime` target information.
- **Inferred error sets are incompatible with recursion.** A function
  can't infer its own error set from a body that calls itself, because
  the set would depend on itself before it's known:

  ```zig
  // Does not compile — factorial's own inferred error set depends on
  // calling factorial, which depends on the set being known already.
  fn factorial(n: u64) !u64 {
      if (n == 0) return 1;
      const prev = try factorial(n - 1);
      const product = @mulWithOverflow(n, prev);
      if (product[1] != 0) return error.Overflow;
      return product[0];
  }
  ```

  The fix is always the same: give the function an explicit, named error
  set so there's nothing left to infer:

  ```zig
  const MathError = error{Overflow};

  fn factorial(n: u64) MathError!u64 {
      if (n == 0) return 1;
      const prev = try factorial(n - 1);
      const product = @mulWithOverflow(n, prev);
      if (product[1] != 0) return error.Overflow;
      return product[0];
  }
  ```

The language reference notes both limitations "may be overcome in a
future version of Zig" — treat them as current, not permanent.

## The error builtins

All four signatures below are copied from the 0.16.0 language reference's
builtin-function list; `@Int(.unsigned, @bitSizeOf(anyerror))` just means
"the smallest unsigned integer type wide enough to hold `anyerror`" —
`u16` under the default `--error-limit`.

| Builtin | Signature | Use it for |
|---|---|---|
| `@errorName` | `@errorName(err: anyerror) [:0]const u8` | Turning an error into a human-readable string for logs — `"TypeMismatch"`, not a number. Free if never called with a runtime value. |
| `@errorCast` | `@errorCast(value: anytype) anytype` | Narrowing an error set or error union across a boundary that plain coercion refuses (superset→subset) — e.g. accepting `anyerror!T` at a boundary and casting down to your own closed set. Safety-checked Illegal Behavior if the runtime value isn't actually a member of the destination set. |
| `@intFromError` | `@intFromError(err: anytype) @Int(.unsigned, @bitSizeOf(anyerror))` | Getting the raw integer tag — accepts the global set, a specific set, or a whole error union. |
| `@errorFromInt` | `@errorFromInt(value: @Int(.unsigned, @bitSizeOf(anyerror))) anyerror` | The inverse of `@intFromError`. Safety-checked Illegal Behavior if `value` doesn't correspond to any known error. |

```zig
const err: anyerror = error.MissingKey;
std.debug.print("{s}\n", .{@errorName(err)}); // "MissingKey"

// Safe: MissingKey really is a member of ConfigError, so the runtime
// assertion @errorCast inserts succeeds. Casting an anyerror value that
// ISN'T actually a ConfigError member here would panic in Debug/ReleaseSafe.
const narrowed: ConfigError = @errorCast(err);
```

Both integer-conversion builtins carry the same explicit caveat in the
docs: **the integer representation of an error is not stable across
source code changes** — a rebuild can renumber every error in the
compilation. Never serialize `@intFromError`'s result to a file, a
network payload, or a saved test fixture and read it back later, even
against the "same" program; compare/store `@errorName`'s string instead,
or the error value itself within a single process's lifetime.

## Gotchas

- **`@errorCast` and `catch unreachable` share the same risk profile.**
  Both are safety-checked panics in Debug/ReleaseSafe and real undefined
  behavior in ReleaseFast/ReleaseSmall if your assumption is wrong. Treat
  either as "I have already proven this elsewhere," not as a generic
  escape hatch.
- **A `switch` on `anyerror` can never be exhaustive without `else`** —
  there is always a theoretical unlisted member, by definition. If you
  find yourself wanting an exhaustive switch, that's a signal the
  function should return a closed, explicit set instead of `anyerror`
  (see "The decision, compressed" in `SKILL.md`).
- **The `comptime unreachable` out-of-set prong is not a suppression
  mechanism.** It only compiles when the compiler can *prove* the named
  error can't occur given the switched value's static type — it will not
  silence a genuine missing-case error for a value that really can be
  that error.
