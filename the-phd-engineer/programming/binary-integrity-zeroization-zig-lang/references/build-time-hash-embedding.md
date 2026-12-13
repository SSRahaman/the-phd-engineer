# The bootstrap problem: embedding a build-time hash in the binary it hashes

Everything on this page was compiled and run through a real `zig build`
pipeline (Zig 0.16.0, `aarch64-macos`) — not just individually-tested
snippets. The full three-file project (`build.zig`, `src/main.zig`,
`tools/patch_hash.zig`) is reproduced at the end and was verified to:
build, patch, (re-sign on macOS), run and report "integrity OK", then
correctly report "INTEGRITY CHECK FAILED" once a byte inside `.text` was
flipped in a copy.

## The paradox, precisely

Your shipped binary needs to contain a "known-good hash" constant that the
running program compares its own freshly-computed hash against. But you
can't know that hash until *after* the binary is fully built — and baking
the hash in changes the binary's bytes, which changes the hash, which no
longer matches what you baked in. Hashing "the whole file" makes this
unsolvable in one compile.

The fix used throughout this skill: **scope the runtime hash to exactly the
`.text`/`__text` code section**, and put the expected-hash constant
somewhere else — a different section entirely (`.rodata`/`__const`). As
long as the constant never lands inside the region you hash, there's no
paradox: the code doesn't change when you overwrite 32 bytes of data
elsewhere.

This is a claim worth not taking on faith, so it was checked directly.

## Verifying the constant actually lands outside `.text`

Compiled a binary with `var expected_text_hash: [32]u8 = PLACEHOLDER;`
(32 repeated bytes) and inspected it with `otool -l` (macOS's Mach-O
load-command dumper — `objdump`/`readelf` are the Linux/ELF equivalents):

```
$ otool -l t6_check | grep -A6 'sectname __text$'
  sectname __text
   segname __TEXT
      addr 0x0000000100000768
      size 0x000000000004372c
    offset 1896
     ...

$ otool -l t6_check | grep -A6 'sectname __const$'
Section
  sectname __const
   segname __TEXT
      addr 0x0000000100044840
      size 0x0000000000003290
    offset 280640
```

So `__text` occupies file bytes `[1896, 278164)` and `__const` occupies
`[280640, 293584)`. Then searched the raw file for the 32-byte placeholder
pattern directly:

```python
data = open("t6_check", "rb").read()
idx = data.find(bytes([0xAA] * 32))
# idx == 0x458d0 == 284880
```

`284880` falls inside `[280640, 293584)` — **`__TEXT,__const`, not
`__text`.** Confirmed, not assumed: a small (32-byte) `var` array constant
is placed by the compiler as addressable static data, never inlined as
instruction immediates, at least at this size. If you change the constant's
size or type, re-run this check — nothing here is a language guarantee, it's
observed codegen behavior on this compiler version.

## Choosing the placeholder pattern

Don't use `0x00` (looks like unrelated zeroed padding — a `find` for it
could match spuriously) — pick something distinctive. This skill uses 32
repeated `0x37` bytes. **One hypothesis that was tested and ruled out:**
Zig's Debug/ReleaseSafe builds poison `undefined`-initialized memory with
the byte `0xAA` specifically, so an early version of this pattern used
`0xAA` as the placeholder on the theory that it might collide with that
poisoning and explain a bug described in the next section. Swapping the
placeholder to `0x37` and re-testing showed **the exact same failure**, so
that theory is wrong — but keeping a non-`0xAA`, non-`0x00` pattern is still
good hygiene, and costs nothing.

The patcher must refuse to run if the placeholder isn't found **exactly
once** in the file — otherwise you might silently patch the wrong bytes.
This isn't a theoretical concern: **a `Debug` build of the exact same source
tripped this check for real**, because `Debug` (no cross-constant-folding)
kept the placeholder as two separate, un-deduplicated copies where
`ReleaseSafe` merged them into one:

```
$ ./patch_hash t6dbg_Debug_patched
computed real .text hash: e27f9251180bf67d789199235fd9324bcc8752e4ad503973b372d14ff4d004b6
ERROR: placeholder pattern is not unique - refusing to patch
```

This is also a reminder that this whole scheme targets release builds —
verify with `-Doptimize=ReleaseSafe` (or `ReleaseFast`/`ReleaseSmall`), not
`Debug`.

## A verified, reproducible comparison gotcha — and its fix

This is the most important thing on this page. It cost significant
investigation time and the exact mechanism was **not** fully isolated, so
it's reported as directly observed behavior with a tested mitigation, not
as a diagnosed root cause.

**What was observed**, reproduced across multiple independent fresh
rebuilds on Zig 0.16.0, `aarch64-macos`, `-O ReleaseSafe`:

```zig
var expected_hash: [32]u8 = PLACEHOLDER;
// ... build, patch expected_hash's on-disk bytes to a real computed hash,
// ad-hoc re-sign, run ...

const actual: [32]u8 = /* freshly computed at runtime */;
std.debug.print("expected: {x}\n", .{expected_hash});
std.debug.print("actual:   {x}\n", .{actual});
std.mem.eql(u8, &actual, &expected_hash); // => false
```

printed **identical hex for both values** (independently verified with a
byte-level Python diff of the captured output — not an eyeballing mistake),
and yet `std.mem.eql` — and `std.crypto.timing_safe.eql` — both reported
`false`. This was reproduced on 3 separate fresh `zig build-exe` invocations
of unmodified source, so it isn't build-cache flakiness or a one-off
environment glitch. It was **not** reproduced:

- In a fully in-process minimal repro (a global mutated by the *same*
  running process, no file patching involved) — that compared correctly in
  all four build modes.
- When the "expected" value was assigned in-process after a real file read
  through `std.process.Init`/`openExecutable` (`expected_hash = actual;`)
  — also compared correctly.

So the failure is specific to: a `var` global whose **on-disk initial
value was modified by a separate process after compilation**, then read
back by the compiled program and compared without any other intervening
write to it. Investigated and ruled out as causes: the `0xAA` poison-byte
pattern (see above), `const` vs `var` (both fail), and macOS code-signing
altering the hashed bytes (checked directly — `.text` hashed identically
before and after `codesign --sign - --force`, only the file's *total size*
changed, from the appended signature blob, confirming `.text` itself is
untouched by signing).

**The fix**, verified reliable across repeated fresh rebuilds: re-read the
global through an explicit `volatile` pointer immediately before comparing.

```zig
const expected: [32]u8 =
    @as(*const volatile [32]u8, &expected_hash).*;

if (!std.crypto.timing_safe.eql([32]u8, actual, expected)) {
    // ...
}
```

This is the same mechanism `secureZero` relies on for writes (see
`references/secure-zeroization.md`) applied to a read instead: a volatile
access is a side effect the optimizer must actually perform, in program
order, rather than something it's free to treat as equivalent to a value it
thinks it already knows. Treat this line as **mandatory** in any code that
compares a value patched into the binary after the compiler last saw it —
not an optional defensive flourish. It costs one extra load.

## The macOS codesign gotcha

Byte-patching a Mach-O file invalidates its ad-hoc code signature. Apple
Silicon macOS enforces signature validation at launch even for
self-distributed, non-notarized binaries — an unsigned (or
signature-mismatched) patched binary doesn't reach your integrity check at
all, it gets killed by the kernel first:

```
$ ./t6_check_patched     # patched but not re-signed
zsh: killed     ./t6_check_patched
$ echo $?
137                      # 128 + SIGKILL(9)
```

The fix is a mandatory extra step after patching, before shipping:

```bash
codesign --sign - --force /path/to/patched/binary
```

(`-` means ad-hoc: no Apple Developer identity required, just enough of a
signature for the kernel's loader to accept the file. This is a build-time
concern, unrelated to and not a substitute for your own runtime check — an
attacker can re-sign their tampered copy too; ad-hoc signing proves nothing
about *content*, only that *some* signature is present.) Linux and Windows
have no equivalent gate at this layer.

## The full, verified `build.zig` wiring

Three files, wired so plain `zig build -Doptimize=ReleaseSafe` produces an
already-patched `zig-out/bin/secure_app`.

**`build.zig`**

```zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const exe = b.addExecutable(.{
        .name = "secure_app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });

    // The patcher always runs ON THE BUILD MACHINE (b.graph.host), even when
    // cross-compiling `exe` for a different target.
    const patcher = b.addExecutable(.{
        .name = "patch_hash",
        .root_module = b.createModule(.{
            .root_source_file = b.path("tools/patch_hash.zig"),
            .target = b.graph.host,
            .optimize = .ReleaseSafe,
        }),
    });

    const patch_step = b.addRunArtifact(patcher);
    patch_step.addArtifactArg(exe); // argv[1]: path to the just-built exe (input)
    // Prefix "" matters: addPrefixedOutputFileArg glues `prefix` directly
    // onto the generated path with NO separator (it's designed for flags
    // like `-o<path>`, not filename tagging) -- a non-empty prefix here
    // silently produces a broken path. Empty prefix + basename "secure_app"
    // gives argv[2] a clean, standalone path.
    const patched_bin = patch_step.addPrefixedOutputFileArg("", "secure_app");

    const install_patched = b.addInstallFile(patched_bin, "bin/secure_app");
    b.getInstallStep().dependOn(&install_patched.step);
}
```

**`tools/patch_hash.zig`** — reads the built exe, computes the real
`.text`/`__text` hash, finds-and-replaces the unique placeholder, writes a
patched copy, and restores the executable bit (a plain `createFile` is not
executable by default):

```zig
const std = @import("std");
const builtin = @import("builtin");
const macho = std.macho;
const elf = std.elf;
const Io = std.Io;
const Sha256 = std.crypto.hash.sha2.Sha256;

const PLACEHOLDER = [_]u8{0x37} ** Sha256.digest_length;

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const arena = init.arena.allocator();
    const gpa = init.gpa;

    const args = try init.minimal.args.toSlice(arena);
    if (args.len != 3) {
        std.debug.print("usage: patch_hash <in-path> <out-path>\n", .{});
        std.process.exit(2);
    }
    const in_path = args[1];
    const out_path = args[2];

    var in_file = try Io.Dir.cwd().openFile(io, in_path, .{});
    defer in_file.close(io);
    const st = try in_file.stat(io);
    const buf = try gpa.alloc(u8, st.size);
    defer gpa.free(buf);
    const n = try in_file.readPositionalAll(io, buf, 0);
    if (n != buf.len) return error.ShortRead;

    var real_hash: [Sha256.digest_length]u8 = undefined;
    try hashTextSectionFromBuffer(buf, &real_hash);
    std.debug.print("computed real .text hash: {x}\n", .{real_hash});

    const idx = std.mem.indexOf(u8, buf, &PLACEHOLDER) orelse {
        std.debug.print("ERROR: placeholder pattern not found in {s}\n", .{in_path});
        std.process.exit(1);
    };
    if (std.mem.indexOfPos(u8, buf, idx + 1, &PLACEHOLDER) != null) {
        std.debug.print("ERROR: placeholder pattern is not unique - refusing to patch\n", .{});
        std.process.exit(1);
    }
    @memcpy(buf[idx..][0..real_hash.len], &real_hash);

    if (std.fs.path.dirname(out_path)) |dir| {
        try Io.Dir.cwd().createDirPath(io, dir);
    }
    var out_file = try Io.Dir.cwd().createFile(io, out_path, .{});
    defer out_file.close(io);
    try out_file.writePositionalAll(io, buf, 0);
    try out_file.setPermissions(io, .fromMode(0o755));

    std.debug.print("patched {s} -> {s} (hash at offset 0x{x})\n", .{ in_path, out_path, idx });
}

pub fn hashTextSectionFromBuffer(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    return switch (builtin.os.tag) {
        .macos => hashMachOText(buf, out),
        .linux => hashElfText(buf, out),
        else => error.UnsupportedOs,
    };
}

fn hashMachOText(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    if (buf.len < @sizeOf(macho.mach_header_64)) return error.NotMachO;
    const header = std.mem.bytesToValue(macho.mach_header_64, buf[0..@sizeOf(macho.mach_header_64)]);
    if (header.magic != macho.MH_MAGIC_64) return error.NotMachO;

    var it = try macho.LoadCommandIterator.init(&header, buf[@sizeOf(macho.mach_header_64)..]);
    while (try it.next()) |lc| {
        if (lc.hdr.cmd != .SEGMENT_64) continue;
        const seg = lc.cast(macho.segment_command_64) orelse continue;
        if (!std.mem.eql(u8, seg.segName(), "__TEXT")) continue;
        for (lc.getSections()) |sect| {
            if (std.mem.eql(u8, sect.sectName(), "__text")) {
                const start: usize = sect.offset;
                const len: usize = @intCast(sect.size);
                Sha256.hash(buf[start..][0..len], out, .{});
                return;
            }
        }
    }
    return error.TextSectionNotFound;
}

fn hashElfText(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    var reader: Io.Reader = .fixed(buf);
    const header = try elf.Header.read(&reader);

    var shstrtab: []const u8 = &.{};
    {
        var sh_it = header.iterateSectionHeadersBuffer(buf);
        var count: u16 = 0;
        while (try sh_it.next()) |shdr| : (count += 1) {
            if (count == header.shstrndx) {
                shstrtab = buf[shdr.sh_offset..][0..shdr.sh_size];
                break;
            }
        }
    }

    var sh_it = header.iterateSectionHeadersBuffer(buf);
    while (try sh_it.next()) |shdr| {
        const name = std.mem.sliceTo(shstrtab[shdr.sh_name..], 0);
        if (std.mem.eql(u8, name, ".text")) {
            const start: usize = @intCast(shdr.sh_offset);
            const len: usize = @intCast(shdr.sh_size);
            Sha256.hash(buf[start..][0..len], out, .{});
            return;
        }
    }
    return error.TextSectionNotFound;
}
```

**`src/main.zig`** — the shipped app. Note the volatile re-read from the
previous section; this exact file is what produced the verified run below.

```zig
const std = @import("std");
const builtin = @import("builtin");
const macho = std.macho;
const elf = std.elf;
const Io = std.Io;
const Sha256 = std.crypto.hash.sha2.Sha256;

const PLACEHOLDER = [_]u8{0x37} ** Sha256.digest_length;
var expected_text_hash: [Sha256.digest_length]u8 = PLACEHOLDER;

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const gpa = init.gpa;

    var exe_file = try std.process.openExecutable(io, .{});
    defer exe_file.close(io);

    var actual: [Sha256.digest_length]u8 = undefined;
    try hashOwnTextSection(gpa, io, exe_file, &actual);

    const expected: [Sha256.digest_length]u8 =
        @as(*const volatile [Sha256.digest_length]u8, &expected_text_hash).*;

    if (!std.crypto.timing_safe.eql([Sha256.digest_length]u8, actual, expected)) {
        std.debug.print("INTEGRITY CHECK FAILED - binary has been modified\n", .{});
        std.process.exit(1);
    }
    std.debug.print("integrity OK\n", .{});
}

fn hashOwnTextSection(gpa: std.mem.Allocator, io: Io, file: Io.File, out: *[Sha256.digest_length]u8) !void {
    const st = try file.stat(io);
    const buf = try gpa.alloc(u8, st.size);
    defer gpa.free(buf);
    const n = try file.readPositionalAll(io, buf, 0);
    if (n != buf.len) return error.ShortRead;
    return hashTextSectionFromBuffer(buf, out);
}

pub fn hashTextSectionFromBuffer(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    return switch (builtin.os.tag) {
        .macos => hashMachOText(buf, out),
        .linux => hashElfText(buf, out),
        else => error.UnsupportedOs,
    };
}

// hashMachOText / hashElfText: identical to tools/patch_hash.zig above.
```

**The verified run:**

```
$ zig build -Doptimize=ReleaseSafe --summary all
Build Summary: 5/5 steps succeeded
$ file zig-out/bin/secure_app
zig-out/bin/secure_app: Mach-O 64-bit executable arm64

$ ./zig-out/bin/secure_app        # not yet re-signed after patching
zsh: killed     ./zig-out/bin/secure_app     # exit 137, see codesign note above

$ codesign --sign - --force zig-out/bin/secure_app
zig-out/bin/secure_app: replacing existing signature
$ ./zig-out/bin/secure_app
integrity OK

$ cp zig-out/bin/secure_app secure_app_tampered
$ python3 -c "
d = bytearray(open('secure_app_tampered','rb').read())
d[1896 + 200000] ^= 0xFF   # flip one byte, well inside __text (offset 1896, size 0x436a8)
open('secure_app_tampered','wb').write(d)"
$ codesign --sign - --force secure_app_tampered
$ ./secure_app_tampered
INTEGRITY CHECK FAILED - binary has been modified
```

Both outcomes reproduced twice in a row on separate runs. On Linux, drop the
`codesign` steps entirely (no equivalent enforcement) — everything else is
unchanged; the `.zon`/module wiring only needs `-target x86_64-linux-gnu`
(or your real target) added to `standardTargetOptions` usage as usual.
