# JSON parsing and base64 encoding in depth

Both modules below are exercised twice in this skill's flow — once for the
outer `LicenseFile` envelope, once for the inner `LicensePayload` — so getting
their options and error handling right matters more here than in a typical
one-off JSON read. Everything is verified against the real `0.16.0`
`lib/std/json/` and `lib/std/base64.zig`.

## `std.json.parseFromSlice`

```zig
pub fn parseFromSlice(
    comptime T: type,
    allocator: Allocator,
    s: []const u8,
    options: ParseOptions,
) ParseError(Scanner)!Parsed(T)
```

`Parsed(T)` is a small wrapper, not the raw `T`:

```zig
pub fn Parsed(comptime T: type) type {
    return struct {
        arena: *ArenaAllocator,
        value: T,
        pub fn deinit(self: @This()) void { ... } // frees the whole arena
    };
}
```

Every allocation `parseFromSlice` makes on `T`'s behalf (copied strings,
slices, nested structs) lives in that arena, so `Parsed(T).deinit()` is the
**only** cleanup call you need, regardless of how deeply nested `T` is — you
do not walk the struct freeing fields individually. This is why
`checkLicense` in `references/client-verification-and-tamper-resistance.md`
calls `defer parsed.deinit()` once and is done. The flip side: `payload.value`
and everything it points to becomes dangling the instant you call `deinit()`
— if you need `customer_id` or `entitlements` to outlive the `Parsed` wrapper,
`dupe`/copy them into your own allocator first.

If you already have an arena around the whole call (say, `init.arena` from
`std.process.Init`) and don't want a second nested one, use
`parseFromSliceLeaky(T, allocator, s, options) ParseError(Scanner)!T` instead
— it skips the wrapper and returns `T` directly, at the cost of the caller
being responsible for the allocator's lifetime instead of a scoped `deinit()`.

### `ParseOptions`, field by field, and the right default for a license file

```zig
pub const ParseOptions = struct {
    duplicate_field_behavior: enum { use_first, @"error", use_last } = .@"error",
    ignore_unknown_fields: bool = false,
    max_value_len: ?usize = null,
    allocate: ?AllocWhen = null,
    parse_numbers: bool = true,
};
```

- **`duplicate_field_behavior` (default `.@"error"`)** — if the JSON has
  `"expires_at"` twice, parsing fails outright rather than silently picking
  one. **Keep the default for license files.** A license format with two
  `expires_at` keys where one implementation reads the first and another
  reads the last is exactly the kind of ambiguity a forger can exploit —
  craft a payload where a naive checker reads a far-future `expires_at` but a
  stricter one would read an already-expired real value, or vice versa. There
  is no legitimate reason your own signer would ever emit a duplicate key, so
  refusing to guess is free safety.
- **`ignore_unknown_fields` (default `false`)** — an unrecognized JSON field
  makes parsing fail. This is a real trade-off, not a clear-cut "keep the
  default": setting it `true` gives you forward compatibility (an old binary
  can parse a payload a newer signer added fields to, ignoring what it
  doesn't understand), which matters if you expect to ship new entitlement
  metadata over the product's lifetime without forcing every customer to
  upgrade before their next activation. Setting/leaving it `false` is
  stricter but means a payload schema change requires a coordinated binary
  update. For most one-time-purchase desktop products, forward compatibility
  wins — **set `.ignore_unknown_fields = true` when parsing the inner
  `LicensePayload`**, but note this is a readability/compatibility decision,
  not a security one: unknown fields were already covered by the signature
  either way, since you verify the raw bytes before parsing them at all (see
  `references/client-verification-and-tamper-resistance.md`).
- **`max_value_len`** — caps how long any single string/number token is
  allowed to be before `error.ValueTooLong`. `parseFromSlice`'s default (the
  length of the whole input slice) means this never triggers spuriously for a
  license file that's already been through the `Io.Limit` cap on
  `readFileAlloc` — you're not usually setting this yourself here, but it's
  the mechanism that stops a single absurd string field from being an
  amplification vector if you ever do feed this a larger, less-trusted
  stream.
- **`allocate`** — controls whether string fields get copied into the arena
  (`.alloc_always`) or referenced back into the original input slice when
  possible (`.alloc_if_needed`, the `parseFromSlice` default). For a license
  file, the input slice you passed in typically already outlives the `Parsed`
  result in your call structure (it's the buffer you read the whole file
  into), so the default is fine — just be conscious that `payload.value.customer_id`
  may be a **slice into your original file buffer**, not an independent
  allocation, until you free that buffer.
- **`parse_numbers`** — only affects parsing into the dynamic `std.json.Value`
  type (below), not into a concrete struct like `LicensePayload`; irrelevant
  here since `expires_at`/`issued_at` are typed `i64` fields.

### The error surface

`parseFromSlice`'s real return type is `ParseError(Scanner)!Parsed(T)`, where
(verified from `json/static.zig` and `json/Scanner.zig`):

```zig
ParseError(Scanner) = ParseFromValueError || Scanner.NextError || Scanner.PeekError || Scanner.AllocError
ParseFromValueError = std.fmt.ParseIntError || std.fmt.ParseFloatError || Allocator.Error || error{
    UnexpectedToken, InvalidNumber, Overflow, InvalidEnumTag,
    DuplicateField, UnknownField, MissingField, LengthMismatch,
}
Scanner.Error = error{ SyntaxError, UnexpectedEndOfInput }
Scanner.AllocError = Scanner.Error || Allocator.Error || error{ValueTooLong}
```

As with the signature-verification error set in
`references/client-verification-and-tamper-resistance.md`, **you don't need a
`catch` branch per error** for a license file — every one of these means "this
file is not a well-formed license," full stop:

```zig
const parsed = std.json.parseFromSlice(LicensePayload, gpa, payload_bytes, .{
    .ignore_unknown_fields = true,
}) catch return error.InvalidLicenseFile;
```

The individual names are worth knowing for *diagnosing* a bad license during
development (`MissingField` vs `SyntaxError` vs `Overflow` on a too-large
`expires_at` tell you very different things about what went wrong building
the file), not for branching client-side behavior on.

## `std.json.Value` — the escape hatch you probably don't need here

`std.json.parseFromSlice(std.json.Value, gpa, bytes, .{})` parses into a
dynamically-typed tree (`.object.get("key")`, `.array.items`, `.string`,
`.integer`, …) instead of a fixed struct. This skill's `LicensePayload` is
stable enough that you don't need it — a fixed struct with
`ignore_unknown_fields = true` already gets you the forward compatibility
`Value` would otherwise buy you, with far less code at every call site. Reach
for `Value` only if you need to branch parsing behavior on a field *before*
you know which struct shape to parse the rest into (e.g. a hypothetical
`"schema_version"` field selecting between `LicensePayloadV1` and
`LicensePayloadV2`) — not as a default.

## `std.json.Stringify` — the serialization half

Already covered in `references/license-payload-design-and-signing.md` for the
signer side (`Stringify.valueAlloc`). One more piece worth knowing here:
`Stringify.Options.whitespace` is the only formatting knob relevant to this
skill (`.minified` for the canonical signed bytes, `.indent_2` for the
human-readable outer envelope) — `emit_strings_as_arrays`,
`escape_unicode`, and `emit_nonportable_numbers_as_strings` exist for other
use cases (embedded byte arrays, strict-ASCII transport, JS `Number`
precision limits) that don't apply to this skill's plain string/i64 payload
fields.

## `std.base64` — the full codec surface

```zig
pub const Error = error{ InvalidCharacter, InvalidPadding, NoSpaceLeft };

pub const standard         = Codecs{ ... }; // RFC 4648 §4,   '+' '/', '=' padded
pub const standard_no_pad  = Codecs{ ... }; // RFC 4648 §3.2, '+' '/', no padding
pub const url_safe         = Codecs{ ... }; // RFC 4648 §5,   '-' '_', '=' padded
pub const url_safe_no_pad  = Codecs{ ... }; // RFC 4648 §3.2, '-' '_', no padding

pub const Codecs = struct {
    alphabet_chars: [64]u8,
    pad_char: ?u8,
    Encoder: Base64Encoder,
    Decoder: Base64Decoder,
    ...
};
```

Use `std.base64.standard` for this skill — the license file is JSON text on
disk, not a URL component, so there's no reason to reach for `url_safe`.

**Encoding:**

```zig
pub fn calcSize(encoder: *const Base64Encoder, source_len: usize) usize
pub fn encode(encoder: *const Base64Encoder, dest: []u8, source: []const u8) []const u8
```

```zig
fn base64Encode(gpa: std.mem.Allocator, bytes: []const u8) ![]const u8 {
    const buf = try gpa.alloc(u8, std.base64.standard.Encoder.calcSize(bytes.len));
    return std.base64.standard.Encoder.encode(buf, bytes); // returns buf, sliced to actual length
}
```

`encode`'s return value is always `dest[0..calcSize(source.len)]` — with
standard (padded) base64 that's always exactly `calcSize`'s value, so the
returned slice and `buf` are the same length here; the return value exists
mainly so callers using a larger scratch `dest` can find the used portion.

**Decoding** — two-step, size-then-decode, same shape as encoding:

```zig
pub fn calcSizeForSlice(decoder: *const Base64Decoder, source: []const u8) Error!usize
pub fn decode(decoder: *const Base64Decoder, dest: []u8, source: []const u8) Error!void
```

```zig
fn base64Decode(gpa: std.mem.Allocator, encoded: []const u8) ![]u8 {
    const size = try std.base64.standard.Decoder.calcSizeForSlice(encoded);
    const buf = try gpa.alloc(u8, size);
    errdefer gpa.free(buf);
    try std.base64.standard.Decoder.decode(buf, encoded);
    return buf;
}

/// For the fixed-size 64-byte signature specifically — no allocation needed.
fn decodeFixed(dest: *[64]u8, encoded: []const u8) !void {
    const size = try std.base64.standard.Decoder.calcSizeForSlice(encoded);
    if (size != dest.len) return error.InvalidCharacter; // wrong-length signature
    try std.base64.standard.Decoder.decode(dest, encoded);
}
```

These are the two helpers referenced from
`references/client-verification-and-tamper-resistance.md`'s `checkLicense`.
Note `decodeFixed` treats a wrong decoded length as `error.InvalidCharacter`
— reusing the base64 module's own error rather than inventing a new one,
since "this isn't a validly-shaped signature" and "this isn't validly-shaped
base64" get treated identically by the caller (reject) anyway.

**The three-member `Error` set:**

| Error | Meaning |
|---|---|
| `error.InvalidCharacter` | A byte in the input isn't in the base64 alphabet (or, in `decodeFixed` above, a length mismatch reused for the same "reject, malformed" outcome). |
| `error.InvalidPadding` | The `=` padding is present but the wrong length/position for the input. |
| `error.NoSpaceLeft` | `dest` was smaller than what `decode` needed to write — shouldn't happen if you size `dest` with `calcSizeForSlice`/`calcSize` first, which is why the helpers above always do. |

All three, like every JSON/signature error in this skill, mean the same thing
to a license checker: **reject, don't try to partially trust or repair the
input.** A license file is either a byte-for-byte match for something your
signer produced, or it isn't; there's no valid intermediate state to recover.

## Cross-references

- Where `payload_bytes`/`sig_bytes` (the inputs to the base64 helpers above)
  come from — `references/client-verification-and-tamper-resistance.md`.
- Where the signer builds the base64 strings in the first place —
  `references/license-payload-design-and-signing.md`.
- `std.Io.Dir.readFileAlloc`/`Io.Limit` for getting `license_json` off disk in
  the first place — `references/end-to-end-workspace-example.md`.
