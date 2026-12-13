# Assertions — `expect`, `expectEqual`, `expectError`, and the comparison family

Contents: [Quick reference](#quick-reference) · [`expect`](#expect) ·
[`expectEqual`](#expectequal) ·
[The gotcha: `expectEqual` on slices compares pointers, not content](#the-gotcha-expectequal-on-slices-compares-pointers-not-content) ·
[`expectError`](#expecterror) · [`expectEqualStrings`](#expectequalstrings) ·
[`expectEqualSlices`](#expectequalslices) · [`expectEqualDeep`](#expectequaldeep) ·
[Argument order: `(expected, actual)`](#argument-order-expected-actual) ·
[The rest of the family, briefly](#the-rest-of-the-family-briefly)

All signatures and output below are transcribed from `lib/std/testing.zig`
and real `zig test` runs on **Zig 0.16.0**. Every code example assumes the
conventional prelude `const std = @import("std"); const testing =
std.testing;` unless it shows its own imports.

## Quick reference

| You're asserting... | Reach for | Because |
|---|---|---|
| A boolean condition | `testing.expect(cond)` | Simplest possible check; no diagnostic beyond "unexpected result" on failure. |
| Two scalars, enums, optionals, error unions, or structs/arrays/vectors *of* those | `testing.expectEqual(expected, actual)` | Recurses field-by-field for aggregates; prints both sides on mismatch. |
| Two `[]const u8` byte slices as **text** | `testing.expectEqualStrings(expected, actual)` | Content comparison with a line-oriented diff, not a pointer comparison. |
| Two slices of any `T` as **binary/structured data** | `testing.expectEqualSlices(T, expected, actual)` | Content comparison; hex-dump diff for `u8`, bracketed-index diff otherwise. |
| Two values equal all the way through nested pointers/slices/unions | `testing.expectEqualDeep(expected, actual)` | Recurses *through* pointers (`expectEqual` does not); the general-purpose "these are the same data" check. |
| A call returns a specific error | `testing.expectError(error.Foo, call())` | Fails loudly if the call succeeds *or* returns a different error. |
| Two floats are close enough | `testing.expectApproxEqAbs`/`expectApproxEqRel` | Exact float equality is almost never the right check. |

If you only remember one rule from this page: **`expectEqual` on a slice
compares the slice header (pointer + length), not the bytes it points at.**
See [the gotcha](#the-gotcha-expectequal-on-slices-compares-pointers-not-content)
below — it is the single most common misuse of this API.

## `expect`

```zig
pub fn expect(ok: bool) !void {
    if (!ok) return error.TestUnexpectedResult;
}
```

The simplest possible assertion — genuinely just `if (!ok) return
error.TestUnexpectedResult;`. On failure you get `error.TestUnexpectedResult`
and a stack trace pointing at the `expect(...)` call, but no diagnostic about
*why* the condition was false. Reach for one of the more specific functions
below whenever you can, purely for better failure output — `expect(a == b)`
and `expectEqual(a, b)` fail on exactly the same condition, but only the
second one tells you what `a` and `b` actually were.

## `expectEqual`

```zig
pub inline fn expectEqual(expected: anytype, actual: anytype) !void
```

`expected` and `actual` are coerced to a common type via **peer type
resolution** (`@TypeOf(expected, actual)`) before comparing — the same rule
the compiler uses for things like `if`-branch or `switch`-prong result types.
In practice this means a comptime-known literal usually just works:

```zig
try testing.expectEqual(4, add(2, 2)); // 4 : comptime_int peer-resolves with i32 fine
```

and, perhaps less obviously, two *runtime* integers of the same signedness
but different width also peer-resolve fine — Zig widens toward the larger
type, since that's always lossless:

```zig
var small: u8 = 200;
var big: u32 = 200;
_ = &small;
_ = &big;
try testing.expectEqual(small, big); // compiles: u8 widens to u32, then compares — passes (both 200)
```

What peer resolution refuses is mixing **signedness** — there's no common
type a negative-capable `i32` and a `u32` can both losslessly become, so
this is a compile error, not a silent truncation or sign-reinterpretation
(verified, exact compiler output on 0.16.0):

```zig
var a: i32 = 5;
var b: u32 = 5;
_ = &a;
_ = &b;
try testing.expectEqual(a, b); // compile error — see below
```

```text
std/testing.zig:82:15: error: incompatible types: 'i32' and 'u32'
    const T = @TypeOf(expected, actual);
              ^~~~~~~~~~~~~~~~~~~~~~~~~
std/testing.zig:82:23: note: type 'i32' here
std/testing.zig:82:33: note: type 'u32' here
your_file.zig:9:28: note: called inline here
    try testing.expectEqual(a, b);
        ~~~~~~~~~~~~~~~~~~~^~~~~~
```

Cast explicitly to resolve it — `testing.expectEqual(@as(u32, @intCast(a)), b)`
(or compare through whichever type is actually meaningful for what you're
asserting; a blind cast that silences the error isn't necessarily the
*correct* fix if the sign mismatch reflects a real bug).

`expectEqual` recurses through structs, arrays, vectors, optionals, and
error unions, comparing field-by-field/element-by-element and reporting the
first mismatch. For scalars, enums, and single/many/C pointers it's a plain
`==`. For **slices**, it is not — see next.

## The gotcha: `expectEqual` on slices compares pointers, not content

Straight from the source (`lib/std/testing.zig`, the `.pointer` arm of
`expectEqualInner`):

```zig
.slice => {
    if (actual.ptr != expected.ptr) {
        print("expected slice ptr {*}, found {*}\n", .{ expected.ptr, actual.ptr });
        return error.TestExpectedEqual;
    }
    if (actual.len != expected.len) { ... }
},
```

`expectEqual` treats a slice like any other pointer-shaped value: it checks
whether the two slices point at the **same memory**, not whether the bytes
they point at are equal. Two independently-allocated buffers holding
identical bytes are, correctly by this definition, "not equal":

```zig
test "expectEqual on equal-content slices from different allocations FAILS" {
    const a = try testing.allocator.dupe(u8, "same-bytes");
    defer testing.allocator.free(a);
    const b = try testing.allocator.dupe(u8, "same-bytes");
    defer testing.allocator.free(b);

    try testing.expectEqual(a, b); // compares a.ptr vs b.ptr, NOT the bytes
}
```

```text
$ zig test gotcha.zig
1/1 gotcha.test.expectEqual on equal-content slices...expected slice ptr u8@1011c0000, found u8@1011c0010
FAIL (TestExpectedEqual)
/opt/homebrew/.../std/testing.zig:133:25: 0x10107989f in expectEqualInner__anon_36284 (test)
                        return error.TestExpectedEqual;
                        ^
...
0 passed; 0 skipped; 1 failed.
```

Two allocations, same content, different addresses — `expectEqual` fails,
correctly by its own definition, unhelpfully by yours if what you actually
wanted was "do these hold the same text." (Two string *literals* with
identical contents often *do* pass `expectEqual`, because Zig's compiler
commonly interns identical literals to the same `.rodata` address — which
makes this gotcha worse in practice, not better: it "works" in a quick
literal-vs-literal test and then fails the moment one side comes from an
allocation, a `slice[a..b]`, or anything else that isn't the exact same
backing memory.)

The fix is simply: use a content-comparing function instead. All three of
these pass on the exact same buffers as above:

```zig
try testing.expectEqualSlices(u8, a, b);  // content, element-by-element
try testing.expectEqualStrings(a, b);     // content, string-oriented diagnostics
try testing.expectEqualDeep(a, b);        // content, recursing through the pointer
```

## `expectError`

```zig
pub fn expectError(expected_error: anyerror, actual_error_union: anytype) !void
```

```zig
fn mightFail(x: i32) !i32 {
    if (x < 0) return error.NegativeInput;
    return x * 2;
}

test "expectError checks the error tag" {
    try testing.expectError(error.NegativeInput, mightFail(-1));
}
```

Fails two different ways, each with its own message: if `actual_error_union`
turns out to hold a **success** value, you get `expected error.X, found
<value>`; if it holds a **different** error, you get `expected error.X,
found error.Y`. Both cases return `error.TestExpectedError`/
`error.TestUnexpectedError` respectively — check the source if you need to
distinguish them programmatically, but for an ordinary test either failure
mode is exactly what you want to see.

## `expectEqualStrings`

```zig
pub fn expectEqualStrings(expected: []const u8, actual: []const u8) !void
```

Content comparison for text, with a line-oriented diagnostic on mismatch —
finds the first differing byte, prints both full strings with a visible
end-of-text marker (`␃`) so trailing whitespace/newline differences are
obvious, then points a caret at the exact byte on the differing line:

```text
$ zig test strdiff.zig
1/1 strdiff.test...
====== expected this output: =========
hello world␃

======== instead found this: =========
hello there␃

======================================
First difference occurs on line 1:
expected:
hello world
      ^ ('\x77')
found:
hello there
      ^ ('\x74')
FAIL (TestExpectedEqual)
```

Use this specifically for human-readable text — config output, formatted
messages, JSON/YAML you're comparing as strings. For arbitrary byte buffers
that aren't meant to be read as text, `expectEqualSlices(u8, ...)` (next)
gives a more appropriate hex dump instead of trying to render raw bytes as
characters.

## `expectEqualSlices`

```zig
pub fn expectEqualSlices(comptime T: type, expected: []const T, actual: []const T) !void
```

Content comparison, element-by-element, for **any** element type — not just
`u8`. The diagnostic format depends on `T`:

- **`T == u8`**: a hex dump (offset, 16 bytes per row in hex, ASCII column on
  the right), which is the right shape for binary data:

  ```text
  slices differ. first difference occurs at index 6 (0x6)

  ============ expected this output: =============  len: 11 (0xB)

  68 65 6C 6C 6F 20 77 6F  72 6C 64                 hello world

  ============= instead found this: ==============  len: 11 (0xB)

  68 65 6C 6C 6F 20 74 68  65 72 65                 hello there
  ```

- **Any other `T`** (e.g. `i32`, a struct, an enum): a bracketed
  `[index]: value` list for each side:

  ```text
  slices differ. first difference occurs at index 1 (0x1)

  ============ expected this output: =============  len: 3 (0x3)

  [0]: 10
  [1]: 20
  [2]: 30

  ============= instead found this: ==============  len: 3 (0x3)

  [0]: 10
  [1]: 99
  [2]: 30
  ```

Both diagnostic forms window down to at most 16 items/rows around the first
difference for very large slices (with a `... truncated ...` marker), rather
than dumping the entire content.

## `expectEqualDeep`

```zig
pub inline fn expectEqualDeep(expected: anytype, actual: anytype) error{TestExpectedEqual}!void
```

`expectEqual`'s aggregate recursion stops at a pointer — it compares the
pointer itself (or, for a `one`-size pointer to a non-opaque/non-function
type, actually does deref-and-recurse *one level*, per its `.pointer` arm;
for `slice`, it explicitly does not, as shown above). `expectEqualDeep`
recurses through **all** of it: slices compare element-by-element, single
pointers deref and recurse, structs/unions/optionals/error-unions recurse
field-by-field just like `expectEqual`. It is the right default whenever
"are these two values the same data" is really the question, and you don't
want to think about which fields happen to be pointers or slices:

```zig
const TestStruct = struct { s: []const u8 };
try testing.expectEqualDeep(
    TestStruct{ .s = "abc" },
    TestStruct{ .s = "abc" },
); // passes: recurses into `.s` and compares content, not the []const u8 header
```

Trade-off: because it recurses through arbitrary pointer graphs, a
self-referential structure can recurse indefinitely (the doc comment calls
this out explicitly — self-referential structs like `std.SinglyLinkedList`
are "supported" but can stack-overflow if you're not careful about what
you're comparing).

## Argument order: `(expected, actual)`

Every function on this page takes `(expected, actual)` in that order — check
any signature above. This is only a *convention*, not something the type
system enforces (`anytype`/matching types accept either order silently), so
swapping the two arguments compiles and runs, it just **swaps the labels in
the diagnostic**: `expectEqual(x, y)` failing prints `expected {x}, found
{y}`; `expectEqual(y, x)` on the same mismatch prints `expected {y}, found
{x}`. Neither call errors — you just get a confusing message pointing you in
the wrong direction while debugging. When in doubt, the *known/hardcoded*
value goes first (`expected`) and the *computed* value goes second
(`actual`), mirroring how you'd say the assertion out loud.

## The rest of the family, briefly

Not this skill's focus, but worth knowing exist:

- **`expectApproxEqAbs(expected, actual, tolerance)`** /
  **`expectApproxEqRel(expected, actual, tolerance)`** — float comparison
  within an absolute or relative tolerance (`std.math.approxEqAbs`/
  `approxEqRel` under the hood). Use these for any floating-point assertion;
  exact `==`/`expectEqual` on floats is almost always the wrong check once
  any arithmetic is involved.
- **`expectStringStartsWith`/`expectStringEndsWith`** — prefix/suffix checks
  on `[]const u8` with the same visible-newline diagnostic style as
  `expectEqualStrings`.
- **`expectEqualSentinel(T, sentinel, expected, actual)`** — like
  `expectEqualSlices`, but also asserts the sentinel value in memory matches
  the type's sentinel (for sentinel-terminated slices/arrays, e.g. `[:0]const
  u8`).
- **`expectFmt(expected, template, args)`** — formats `template`/`args` with
  `std.fmt` and compares the result to `expected` via `expectEqualStrings`;
  handy for asserting a `format`/logging call produces exact text without
  manually building the expected string first.
