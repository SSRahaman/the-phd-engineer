# Target triples, `zig targets`, and version pinning

Everything else in this skill collection depends on getting the `-target`
string right. This reference is the grammar, straight from the compiler
source, plus the practical pinning decisions that actually matter in
production.

Contents: [Anatomy of a triple](#anatomy-of-a-triple) ·
[Two-component vs three-component triples](#two-component-vs-three-component-triples) ·
[`zig targets`: reading the full inventory](#zig-targets-reading-the-full-inventory) ·
[Pinning a glibc floor version](#pinning-a-glibc-floor-version) ·
[Android API level](#android-api-level) ·
[OS/kernel version ranges](#oskernel-version-ranges) ·
[`-mcpu`: CPU baseline selection](#-mcpu-cpu-baseline-selection) ·
[The `native` keyword per component](#the-native-keyword-per-component) ·
[Worked examples](#worked-examples)

## Anatomy of a triple

Zig's own parser (`lib/std/Target/Query.zig`, the `ParseOptions` doc comment)
describes the grammar like this, verbatim:

> This is sometimes called a "triple". It looks roughly like this:
> `riscv64-linux-musl`. The fields are, respectively: CPU Architecture,
> Operating System (and optional version range), C ABI (optional, with
> optional glibc version or Android API level).

Formally:

```
<cpu_arch>-<os>[.<os_version_min>[...<os_version_max>]][-<abi>[.<abi_version>]]
```

- **`cpu_arch`** — `x86_64`, `aarch64`, `arm`, `riscv64`, `wasm32`,
  `loongarch64`, `powerpc64le`, `s390x`, etc. Run `zig targets` for the
  authoritative, current list (this list has grown — 0.16.0 added native CI
  coverage for `loongarch64-linux`, `powerpc64le-linux`, and `s390x-linux`).
- **`os`** — `linux`, `windows`, `macos`, `freebsd`, `netbsd`, `openbsd`,
  `wasi`, `freestanding`, `uefi`, etc.
- **`abi`** — `gnu`, `musl`, `msvc`, `gnueabihf`, `musleabi`, `android`,
  `macabi`, `none`, etc. Optional on some OSes (see below).

## Two-component vs three-component triples

You'll see both forms in real code:

```
aarch64-macos            # arch-os, no ABI needed — macOS only has one C ABI
x86_64-windows            # arch-os, ABI defaults for you
x86_64-linux-gnu          # arch-os-abi, explicit
x86_64-linux-musl         # arch-os-abi, explicit
```

On Linux, omitting the ABI resolves to a default rather than erroring —
but **don't rely on that default in anything you ship**. Which libc you get
changes the deployment story completely (dynamic glibc vs static musl), and
Zig's own default has not been perfectly stable release to release. Always
write `-linux-gnu` or `-linux-musl` explicitly in build scripts, CI configs,
and Dockerfiles. The two extra characters cost nothing; the ambiguity costs
a debugging session six months later when someone upgrades the compiler.

## `zig targets`: reading the full inventory

```bash
zig targets > targets.json
```

The output is one large JSON document — genuinely large, don't paste it
into a chat window or CI log. Pipe it to a file or straight into `jq`. The
top-level shape (confirmed against the compiler source) is:

```json
{
  "arch": ["arm", "aarch64", "x86_64", "riscv64", "wasm32", "..."],
  "os": ["linux", "windows", "macos", "freestanding", "wasi", "..."],
  "abi": ["gnu", "musl", "msvc", "eabi", "android", "..."],
  "libc": ["x86_64-linux-gnu", "aarch64-linux-musl", "x86_64-windows-gnu", "..."],
  "glibc": ["2", "2.1", "2.2", "...", "2.43"],
  "cpus": {
    "x86_64": { "sandybridge": ["..."], "skylake": ["..."] },
    "aarch64": { "cortex_a53": ["fpao", "v8a"], "apple_m1": ["..."] }
  }
}
```

Practical recipes:

```bash
# Every architecture this zig binary can target
zig targets | jq -r '.arch[]'

# Every fully-supported arch-os-abi libc combination — the safest set to
# pick from if you want "definitely works, definitely tested"
zig targets | jq -r '.libc[]'

# Every glibc version Zig has runtime data for — the valid values for the
# ".VERSION" suffix on a -gnu triple
zig targets | jq -r '.glibc[]'

# Every named CPU model for one architecture — valid -mcpu values
zig targets | jq -r '.cpus.x86_64 | keys[]'
```

If you specify a triple that isn't in `.libc` at all (e.g. a nonsense
arch/os/abi combination), `zig build-exe`/`zig cc` errors immediately at
argument parsing — it doesn't silently fall back to something else.

## Pinning a glibc floor version

Dynamic linking against glibc is **forward-compatible only**: a binary
built against glibc 2.34's symbol versions will refuse to run on a system
whose glibc is older than 2.34, because the dynamic linker can't find the
newer versioned symbols (`GLIBC_2.34` etc.) it needs. This is the single
most common "works on my machine, segfaults/refuses to start in prod"
failure for cross-compiled Linux binaries — and it's exactly what glibc
version pinning in the triple is for.

```bash
# Float on whatever glibc version this Zig release defaults to — risky
zig build-exe app.zig -target x86_64-linux-gnu

# Pin explicitly to glibc 2.17 — the manylinux2014 / CentOS 7 baseline,
# a common "run on almost any Linux from the last decade" floor
zig build-exe app.zig -target x86_64-linux-gnu.2.17

# Pin to a more modern floor if you don't need ancient-distro compatibility
zig build-exe app.zig -target x86_64-linux-gnu.2.28
zig build-exe app.zig -target x86_64-linux-gnu.2.34
```

Zig bundles glibc headers and per-symbol-version metadata up through
**2.43** as of 0.16.0 (this ceiling moves with every Zig release — check
`zig targets | jq '.glibc'` rather than trusting a number from memory).
Requesting a version Zig has no data for is a hard error, not a silent
clamp.

**Why not just always use musl and skip this entirely?** You can, and for
CLI tools and servers that's usually the right call — see
`references/static-musl-and-tiny-binaries.md`. glibc pinning matters when
you specifically need glibc (NSS-based user/group/DNS resolution, an
existing fleet standardized on glibc, or a dependency that assumes it).

## Android API level

The ABI-version slot doubles as the Android API level when the ABI is
`android`:

```bash
zig build-exe app.zig -target aarch64-linux-android.21   # API level 21 (Lollipop) floor
zig build-exe app.zig -target aarch64-linux-android.33   # API level 33 floor
```

Same mechanism as glibc versioning syntactically (`.` after the ABI name),
different meaning — Android's NDK API levels rather than glibc symbol
versions.

## OS/kernel version ranges

The OS component also accepts a version, and — less commonly used, but
real and parsed by the compiler — a **range** with `...`:

```
aarch64-linux.3.10...4.4.1-gnu.2.27
```

That reads as: Linux kernel version between 3.10 and 4.4.1 (inclusive),
glibc ABI version 2.27. Windows triples use the same `...` range syntax
with `WindowsVersion` values on the OS component. In practice you'll pin a
**minimum** kernel version far more often than a full range — it matters
if your code depends on a syscall or `/proc` behavior that only exists
above a specific kernel version, and you want the build to document that
assumption in the triple itself rather than a comment.

## `-mcpu`: CPU baseline selection

The triple picks arch/os/abi; `-mcpu` picks which instructions the compiler
is allowed to emit for that architecture:

```bash
# Safest default for anything you redistribute to unknown hardware —
# the lowest common denominator for the architecture
zig build-exe app.zig -target x86_64-linux-musl -mcpu baseline

# Named microarchitecture — narrower compatibility, better codegen
zig build-exe app.zig -target x86_64-linux-gnu -mcpu sandybridge
zig build-exe app.zig -target aarch64-macos -mcpu apple_m1

# Exactly the CPU the *build* host has — only correct when you know the
# run host matches, e.g. building and deploying on identical cloud instance
# types
zig build-exe app.zig -mcpu native
```

`zig targets | jq '.cpus.<arch>'` is ground truth for valid model names on
a given architecture — don't guess a model name, confirm it against the
inventory for the Zig version you're actually running.

## The `native` keyword per component

Each triple component independently accepts the literal string `native`,
meaning "use the host's value for this one component, whatever else the
triple says." This lets you mix cross-compilation with host-specific
tuning:

```bash
# Target x86_64 explicitly, but let the OS component resolve to whatever
# the build host actually is (useful in generic build scripts invoked on
# either Linux or macOS x86_64 hosts)
zig build-exe app.zig -target x86_64-native
```

`zig build-exe app.zig` with no `-target` at all is shorthand for
`-target native-native-native` — full host detection.

## Worked examples

```bash
# Static Linux binary, portable back to ~2017-era distros, baseline CPU
zig build-exe server.zig \
  -target x86_64-linux-musl \
  -mcpu baseline \
  -O ReleaseSafe

# Windows binary from a Mac or Linux CI runner, MinGW ABI (see
# references/windows-macos-platform-gotchas.md for -gnu vs -msvc)
zig build-exe tool.zig -target x86_64-windows-gnu -O ReleaseSmall

# Apple Silicon macOS binary, native M-series instructions
zig build-exe app.zig -target aarch64-macos -mcpu apple_m1 -O ReleaseFast

# Old-distro-compatible dynamically-linked Linux binary
zig build-exe daemon.zig -target aarch64-linux-gnu.2.17 -O ReleaseSafe
```
