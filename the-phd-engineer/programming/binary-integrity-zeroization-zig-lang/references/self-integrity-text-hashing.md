# Self-integrity hashing: reading and hashing your own `.text`/`__text`

All code on this page was compiled and executed against **Zig 0.16.0**
(`zig version` confirmed) on `aarch64-macos`. The Mach-O path was verified by
actually running the compiled binary against *itself*. The ELF path was
verified by cross-compiling a real `x86_64-linux-gnu` binary with
`zig build-exe -target x86_64-linux-gnu` and parsing it with both this Zig
code and an independent, from-scratch Python ELF parser — offsets, sizes,
and the resulting SHA-256 digest matched byte-for-byte. The Windows/PE
section is **not** locally verified (no Windows machine available) and is
labeled accordingly.

## Table of contents

1. [Why hash `.text` specifically, not the whole file](#why-text-only)
2. [Getting an `Io` and your own executable's `File` handle](#getting-a-file-handle)
3. [ELF: `std.elf.Header` and section iteration](#elf)
4. [Mach-O: `std.macho.LoadCommandIterator`](#macho)
5. [Windows/PE — not verified, here's what exists](#windows)
6. [Putting it together: one dispatcher function](#dispatcher)
7. [BLAKE3 as an alternative to SHA-256](#blake3)

<a id="why-text-only"></a>
## 1. Why hash `.text` specifically, not the whole file

A tempting shortcut is `Sha256.hash(entire_file_bytes, &out, .{})`. Don't —
for two reasons:

- **The bootstrap problem.** The expected-hash constant has to live
  *somewhere* in the shipped binary. If you hash the whole file, the hash
  necessarily includes the hash constant itself, so there is no value you
  could embed that would make the check pass (full treatment, with the
  section-placement trick that solves it, is in
  `references/build-time-hash-embedding.md`).
- **Legitimate, expected file changes shouldn't trip it.** Debug symbols,
  the code-signature blob (macOS), or PE resource sections can legitimately
  differ between what got hashed at build time and what's on disk later
  (re-signing, for instance — see the codesign note in
  `references/build-time-hash-embedding.md`). The actual *machine code* an
  attacker would patch to bypass your license check lives in one specific
  section; that's the thing worth hashing.

<a id="getting-a-file-handle"></a>
## 2. Getting an `Io` and your own executable's `File` handle

Zig 0.16.0's headline change is **"I/O as an Interface"**: essentially every
I/O operation now takes an explicit `std.Io` value instead of reaching for
ambient global state. The idiomatic way to get one in a normal executable is
to accept `std.process.Init` as `main`'s parameter — this is exactly what
`zig init`'s generated template does:

```zig
const std = @import("std");

pub fn main(init: std.process.Init) !void {
    const io = init.io;             // the Io instance
    const gpa = init.gpa;           // a default general-purpose allocator
    const arena = init.arena.allocator(); // process-lifetime arena

    var exe_file = try std.process.openExecutable(io, .{});
    defer exe_file.close(io);

    // ... read exe_file, see below
}
```

`std.process.Init` (confirmed, `lib/std/process.zig`) has these fields:

```zig
pub const Init = struct {
    minimal: Minimal,              // .environ, .args
    arena: *std.heap.ArenaAllocator,
    gpa: Allocator,
    io: Io,
    environ_map: *Environ.Map,
    preopens: Preopens,
};
```

**Note on the old API:** `std.fs.selfExePath` — the pre-0.16 way to do this
— no longer exists anywhere in std (confirmed by grepping the entire std
tree). The replacement family lives on `std.process` and all of it now takes
`Io`:

```zig
pub fn openExecutable(io: Io, flags: File.OpenFlags) OpenExecutableError!File
pub fn executablePath(io: Io, out_buffer: []u8) ExecutablePathError!usize
pub fn executablePathAlloc(io: Io, allocator: Allocator) ExecutablePathAllocError![:0]u8
pub fn executableDirPath(io: Io, out_buffer: []u8) ExecutablePathError!usize
```

`openExecutable` is what you want here — it hands you an already-open
`File` for the running binary directly, no path round-trip needed. Read the
whole thing into memory with `stat` + `readPositionalAll` (both on
`Io.File`, confirmed in `lib/std/Io/File.zig`):

```zig
fn readWholeExecutable(gpa: std.mem.Allocator, io: Io, file: Io.File) ![]u8 {
    const st = try file.stat(io);                    // Stat{ .size, ... }
    const buf = try gpa.alloc(u8, st.size);
    errdefer gpa.free(buf);
    const n = try file.readPositionalAll(io, buf, 0); // read st.size bytes from offset 0
    if (n != buf.len) return error.ShortRead;
    return buf;
}
```

For a large binary, reading the whole file just to throw most of it away is
wasteful — `Io.File.MemoryMap` (mmap) is the production upgrade once you've
got the basic version working; it wasn't needed for these (small) test
binaries so it isn't exercised here, but it's a real, present API worth
knowing about for a multi-hundred-MB binary.

<a id="elf"></a>
## 3. ELF: `std.elf.Header` and section iteration

Zig ships a real ELF parser in `std.elf` — you don't hand-roll header
offsets. The two building blocks:

```zig
pub const Header = struct {
    is_64: bool,
    endian: Endian,
    // ...
    shoff: u64,
    shnum: u16,
    shstrndx: u16,   // index of the section-header string table

    pub fn read(r: *Io.Reader) ReadError!Header
    pub fn iterateSectionHeadersBuffer(h: *const Header, buf: []const u8) SectionHeaderBufferIterator
};
```

`iterateSectionHeadersBuffer` hands back an iterator whose `.next()` returns
`!?Elf64_Shdr` — **normalized to 64-bit regardless of whether the source
file is 32- or 64-bit, and byte-order-corrected regardless of the file's
endianness.** You don't need separate 32/64-bit code paths.

Section *names* are not stored next to the section header — they're
offsets into a separate string-table section, itself referenced by
`header.shstrndx`. You have to find that section first:

```zig
const elf = std.elf;
const Io = std.Io;
const Sha256 = std.crypto.hash.sha2.Sha256;

fn hashElfText(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    var reader: Io.Reader = .fixed(buf);       // wrap an in-memory buffer as an Io.Reader
    const header = try elf.Header.read(&reader);

    // Section names live in the section-header string table -- itself one
    // of the sections, at index header.shstrndx. Find it first.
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

**Verification.** Cross-compiled a trivial program for Linux with:

```bash
zig build-exe cross_target.zig -O ReleaseSafe -target x86_64-linux-gnu -femit-bin=cross_target_elf
```

then ran the Zig parser above against `cross_target_elf` alongside a
from-scratch Python ELF parser using only `struct`/`hashlib` (no
`pyelftools`). Both agreed exactly:

```
found .text at file offset=148784 (0x24530) size=367705 (0x59c59)
sha256(.text) = 1cea1abcb954836038e5e488a9fca94159853864423fb05f0c0940aab7197842

python found .text at offset=148784 (0x24530) size=367705 (0x59c59)
python sha256(.text) = 1cea1abcb954836038e5e488a9fca94159853864423fb05f0c0940aab7197842
```

<a id="macho"></a>
## 4. Mach-O: `std.macho.LoadCommandIterator`

macOS binaries are Mach-O, not ELF. `std.macho` gives you the real struct
layouts (`mach_header_64`, `load_command`, `segment_command_64`,
`section_64`) and a high-level `LoadCommandIterator`, so — like the ELF
path — you're not hand-decoding a byte format from scratch.

```zig
const macho = std.macho;

fn hashMachOText(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    if (buf.len < @sizeOf(macho.mach_header_64)) return error.NotMachO;
    const header = std.mem.bytesToValue(
        macho.mach_header_64,
        buf[0..@sizeOf(macho.mach_header_64)],
    );
    if (header.magic != macho.MH_MAGIC_64) return error.NotMachO;

    var it = try macho.LoadCommandIterator.init(&header, buf[@sizeOf(macho.mach_header_64)..]);
    while (try it.next()) |lc| {
        if (lc.hdr.cmd != .SEGMENT_64) continue;
        const seg = lc.cast(macho.segment_command_64) orelse continue;
        if (!std.mem.eql(u8, seg.segName(), "__TEXT")) continue;
        for (lc.getSections()) |sect| {
            if (std.mem.eql(u8, sect.sectName(), "__text")) {
                const start: usize = sect.offset;          // u32 in section_64
                const len: usize = @intCast(sect.size);    // u64 in section_64
                Sha256.hash(buf[start..][0..len], out, .{});
                return;
            }
        }
    }
    return error.TextSectionNotFound;
}
```

Notes on the API, all confirmed by reading `lib/std/macho.zig`:

- `LoadCommandIterator.init(hdr: *const mach_header_64, cmds_buf_overlong: []const u8) error{InvalidMachO}!LoadCommandIterator` — `cmds_buf_overlong` just needs to be *at least* `hdr.sizeofcmds` bytes; passing "the rest of the file" is fine, it slices internally.
- `.next()` returns `?LoadCommand{ hdr: load_command, data: []const u8 }`.
- `LoadCommand.cast(comptime Cmd: type) ?Cmd` reinterprets `.data` as the
  requested command struct (asserts nothing — returns `null` if too short).
- `LoadCommand.getSections() []align(1) const section_64` — only valid to
  call when `.hdr.cmd == .SEGMENT_64`; walks the `section_64` array that
  immediately follows the `segment_command_64` header inside the same load
  command.
- `segment_command_64.segName()` / `section_64.sectName()` parse the fixed
  16-byte, NUL-padded name fields into a clean `[]const u8` for you — don't
  hand-roll the NUL-scan.
- `section_64.offset` is `u32` (Mach-O limitation: a single section can't
  start past the 4 GiB mark in the file) while `.size` is `u64` — cast
  accordingly, as above.

**Verification.** This is the one piece of the whole skill verified as a
genuine *self*-check, not against an external file: compiled the function
above into a real executable, ran it, and it read, parsed, and hashed
**its own running binary's** `__TEXT,__text`:

```
$ zig build-exe t5_selfhash.zig -O Debug -femit-bin=t5_selfhash_debug
$ ./t5_selfhash_debug
self .text/__text hash = 33b5f30d44a80794f619ad4f0e4196cc32ab425fe764edf7373afb20f318a03f
```

and cross-checked the located section against `otool -l`:

```
$ otool -l t6_check | grep -A6 'sectname __text$'
  sectname __text
   segname __TEXT
      addr 0x0000000100000768
      size 0x000000000004372c
    offset 1896
```

— `offset 1896` matched what the Zig parser found exactly.

<a id="windows"></a>
## 5. Windows/PE — not verified, here's what exists

**This section was not compiled or run** — there is no Windows machine in
this environment. Two things *were* confirmed by reading the actual Zig
0.16.0 std source (`lib/std/os/windows.zig`, `lib/std/os/windows/kernel32.zig`):

- There is **no `std.pe`** module analogous to `std.elf`/`std.macho`. Zig
  ships zero PE/COFF struct definitions.
- `std.os.windows.kernel32` does **not** bind `GetModuleFileNameW` or
  `GetModuleHandle` — confirmed absent by grep. `std.process.executablePath`
  presumably reaches Windows's equivalent internally (its own doc comment
  mentions WTF-8 encoding specifically for the Windows case), but that
  implementation isn't exposed as a low-level primitive to build on.

So a Windows implementation of this technique needs you to:

1. Use `std.process.openExecutable(io, .{})` — this part **is** documented
   as cross-platform and should work unchanged.
2. Hand-declare the PE/COFF structures yourself as `extern struct`s
   following the public Microsoft PE format spec — at minimum
   `IMAGE_DOS_HEADER` (to find `e_lfanew`, the offset to the NT header),
   `IMAGE_NT_HEADERS64` (magic, `FileHeader`, `OptionalHeader`), and
   `IMAGE_SECTION_HEADER` (an 8-byte `Name` field — compare against
   `".text\x00\x00\x00"` — plus `PointerToRawData`/`SizeOfRawData`, which
   are this format's analogue of Mach-O's `offset`/`size`).
3. Or use `@cImport` on `<windows.h>`/`<winnt.h>` via `b.addTranslateC` (see
   the `build-system-zig-lang` skill for the current C-interop path) to get
   the struct definitions from the Windows SDK instead of hand-transcribing
   them.

Treat this section as "here is exactly what's real and what you'd need to
write," not as tested guidance — verify against an actual Windows build
before shipping it.

<a id="dispatcher"></a>
## 6. Putting it together: one dispatcher function

```zig
const builtin = @import("builtin");

pub fn hashTextSectionFromBuffer(buf: []const u8, out: *[Sha256.digest_length]u8) !void {
    return switch (builtin.os.tag) {
        .macos => hashMachOText(buf, out),
        .linux => hashElfText(buf, out),
        else => error.UnsupportedOs, // see the Windows/PE note above
    };
}

fn hashOwnTextSection(
    gpa: std.mem.Allocator,
    io: Io,
    file: Io.File,
    out: *[Sha256.digest_length]u8,
) !void {
    const st = try file.stat(io);
    const buf = try gpa.alloc(u8, st.size);
    defer gpa.free(buf);
    const n = try file.readPositionalAll(io, buf, 0);
    if (n != buf.len) return error.ShortRead;
    return hashTextSectionFromBuffer(buf, out);
}
```

`out: *[Sha256.digest_length]u8` (an out-parameter) rather than
`![Sha256.digest_length]u8` (a by-value return) matches the convention
`Sha256.hash`/`.final` themselves use, and avoids copying a 32-byte array
through several stack frames for no reason — good practice on its own
terms. It does **not**, by itself, fix the comparison gotcha documented in
`references/build-time-hash-embedding.md` (that was tested directly: adding
out-parameters alone did not change the outcome) — the fix there is a
separate, additional volatile re-read on the *expected*-hash side. Read
that reference before assuming out-parameters alone make this pattern
safe.

<a id="blake3"></a>
## 7. BLAKE3 as an alternative to SHA-256

`std.crypto.hash.Blake3` is a drop-in alternative — same shape, faster on
large inputs, and it supports a **keyed mode** that SHA-256 doesn't, which
is a genuinely useful obfuscation lever here:

```zig
pub const Options = struct { key: ?[key_length]u8 = null };
pub fn hash(b: []const u8, out: []u8, options: Options) void
pub fn init(options: Options) Blake3
pub fn initKdf(context: []const u8, options: KdfOptions) Blake3
```

Confirmed in `lib/std/crypto/blake3.zig`. Using
`Blake3.hash(text_bytes, &out, .{ .key = build_specific_key })` means the
expected digest an attacker recovers by disassembling your comparison logic
is *keyed* — useless without also recovering the 32-byte key, which you can
independently obfuscate (string-literal obfuscation is out of scope here;
see the `binary-hardening-antitamper-rust-lang` skill's `obfstr` coverage
for the equivalent idea, or split/derive the key at multiple call sites in
Zig rather than storing it as one contiguous constant). This raises the bar
over plain unkeyed SHA-256/BLAKE3 without changing anything else about the
approach above — swap `Sha256.hash(slice, out, .{})` for
`Blake3.hash(slice, out, .{ .key = your_key })` and adjust
`out`'s size to `Blake3`'s (also 32 bytes by default).
