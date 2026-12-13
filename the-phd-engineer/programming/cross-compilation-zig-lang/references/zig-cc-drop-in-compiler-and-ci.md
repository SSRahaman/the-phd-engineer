# `zig cc`/`zig c++` as a drop-in cross compiler, and CI patterns

Contents: [What `zig cc` actually is](#what-zig-cc-actually-is) ·
[Plain C/C++ cross-compilation](#plain-cc-cross-compilation) ·
[Cross-compiling Go with cgo](#cross-compiling-go-with-cgo) ·
[Cross-compiling Rust with cargo-zigbuild](#cross-compiling-rust-with-cargo-zigbuild) ·
[Cross-compiling Rust by hand (no cargo-zigbuild)](#cross-compiling-rust-by-hand-no-cargo-zigbuild) ·
[GitHub Actions: one runner, every target](#github-actions-one-runner-every-target) ·
[Dockerfile pattern](#dockerfile-pattern)

## What `zig cc` actually is

`zig cc` and `zig c++` are Clang-argv-compatible frontends bundled inside
the `zig` binary — the same bundled sysroots (glibc, musl, macOS SDK,
MinGW-w64) that `zig build-exe` uses for Zig code are what `zig cc` uses for
C/C++ code. They accept `-target`, `--sysroot`, and the general surface of
Clang flags, which is exactly what makes them work as a drop-in `CC`/`CXX`
for *other* languages' build systems that just shell out to "a C compiler"
without caring what it's implemented in.

```bash
zig cc --version    # reports a Clang-compatible version banner
zig cc -target x86_64-linux-musl -c foo.c -o foo.o
```

Since **0.15.1**, `zig cc` properly respects Clang's `-static`/`-dynamic`
flags (previously silently ignored) — this is what makes static-linking
native glibc (an explicitly "niche" capability per Zig's own release notes)
and dynamic-linking cross-compiled musl both possible from the same
invocation surface.

## Plain C/C++ cross-compilation

```bash
# Cross-compile a C program from any host to aarch64 macOS
zig cc -target aarch64-macos -O2 -o app app.c

# Cross-compile C++ to a static musl Linux binary
zig c++ -target x86_64-linux-musl -static -O2 -std=c++20 -o app app.cpp

# As a CMake toolchain's compiler
cmake -B build -S . \
  -DCMAKE_C_COMPILER="zig;cc;-target;aarch64-linux-musl" \
  -DCMAKE_CXX_COMPILER="zig;c++;-target;aarch64-linux-musl"
```

The CMake case needs the semicolon-list form (`zig;cc;-target;...`) because
CMake treats `CMAKE_C_COMPILER` as a single executable path, not a command
line — the semicolons are how you smuggle `zig cc`'s two-word invocation
plus a fixed `-target` through that single-executable assumption.

## Cross-compiling Go with cgo

This is the canonical example of Zig's cross-compilation story paying off
for a completely different language's toolchain — Go's own cross-compiler
is excellent for pure Go, but the moment `cgo` is involved (any package
that imports "C"), Go needs an actual C cross compiler and linker, which is
exactly the gap `zig cc`/`zig c++` fill.

```bash
# Go 1.18+
CGO_ENABLED=1 GOOS=linux GOARCH=amd64 \
  CC="zig cc -target x86_64-linux" \
  CXX="zig c++ -target x86_64-linux" \
  go build ./...
```

For Go versions before 1.18 (which didn't accept a `CC` value containing
spaces/arguments), wrap it in a script instead:

```bash
# zcc
#!/bin/sh
exec zig cc -target x86_64-linux "$@"
```

```bash
chmod +x zcc
CGO_ENABLED=1 GOOS=linux GOARCH=amd64 CC="./zcc" go build ./...
```

**The naming trap:** Go's `GOARCH` and Zig's `-target` arch component are
different vocabularies for the same architectures. Translate, don't
copy-paste:

| Go `GOARCH` | Zig arch |
|---|---|
| `amd64` | `x86_64` |
| `arm64` | `aarch64` |
| `386` | `x86` |
| `arm` | `arm` |
| `riscv64` | `riscv64` |

A full cross matrix, one host:

```bash
build() {
  local goos=$1 goarch=$2 zigos=$3 zigarch=$4 zigabi=$5 ext=$6
  CGO_ENABLED=1 GOOS="$goos" GOARCH="$goarch" \
    CC="zig cc -target ${zigarch}-${zigos}${zigabi:+-$zigabi}" \
    CXX="zig c++ -target ${zigarch}-${zigos}${zigabi:+-$zigabi}" \
    go build -o "dist/app-${goos}-${goarch}${ext}" ./...
}

build linux   amd64 linux   x86_64  musl ""
build linux   arm64 linux   aarch64 musl ""
build windows amd64 windows x86_64  gnu  ".exe"
build darwin  arm64 macos   aarch64 ""   ""
```

## Cross-compiling Rust with cargo-zigbuild

[`cargo-zigbuild`](https://github.com/rust-cross/cargo-zigbuild) wires
`zig cc` in as Cargo's linker/C-compiler for a target, and is the easiest
path for Rust:

```bash
pip install ziglang        # or install zig standalone and put it on PATH
cargo install cargo-zigbuild

# Build for a target with a specific glibc floor (manylinux2014-compatible)
cargo zigbuild --target x86_64-unknown-linux-gnu.2.17 --release

# musl, fully static, no glibc floor question at all
cargo zigbuild --target x86_64-unknown-linux-musl --release

# macOS from Linux CI
cargo zigbuild --target aarch64-apple-darwin --release
```

Notes verified against the project's own docs:

- `cargo zigbuild` always passes `zig cc` the `-nostdinc` flag, excluding
  the host's own `/usr/include` from the search path — this is precisely
  what prevents host headers from leaking into a cross build.
- If you request a glibc version Zig has no data for, `zig cc` falls back
  to a nearby version and emits a warning — but `cargo zigbuild` does not
  currently relay that warning to you. Cross-check `zig targets | jq
  '.glibc'` yourself if the exact floor matters.
- `-C target-feature=+crt-static` (Rust's usual way to ask for a fully
  static CRT) is **not supported** against `*-gnu` targets through this
  path — upstream `zig cc` doesn't support it. Use a `*-musl` target
  instead when you want a fully static Rust binary.
- Currently Linux and macOS targets only — no Windows support in
  `cargo-zigbuild` itself as of this writing.

## Cross-compiling Rust by hand (no cargo-zigbuild)

For cases where you don't want the `cargo-zigbuild` subcommand wrapper (or
need finer control), wire `zig cc` in directly as Cargo's linker via
`.cargo/config.toml`. Cargo's `linker` key takes a single executable path,
not a command line, so — same trick as the Go pre-1.18 case — use a tiny
wrapper script:

```bash
# zigcc (on PATH, executable)
#!/bin/sh
exec zig cc -target x86_64-linux-musl "$@"
```

```toml
# .cargo/config.toml
[target.x86_64-unknown-linux-musl]
linker = "zigcc"
```

```bash
rustup target add x86_64-unknown-linux-musl
cargo build --target x86_64-unknown-linux-musl --release
```

## GitHub Actions: one runner, every target

Instead of a matrix of `ubuntu-latest`/`windows-latest`/`macos-latest`
runners, install Zig once on a single Linux runner and cross-compile
everything — faster (no per-OS runner boot/cache cold-start) and cheaper
(Linux runner-minutes are the least expensive tier on most CI providers).
[`mlugg/setup-zig`](https://github.com/mlugg/setup-zig) is the current
actively-maintained action for this (the older `goto-bus-stop/setup-zig`
points users to it as its successor):

```yaml
name: release
on: [push]
jobs:
  cross-build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: mlugg/setup-zig@v2
        with:
          version: "0.16.0"
      - run: zig build release -Doptimize=ReleaseSafe
      - uses: actions/upload-artifact@v4
        with:
          name: dist
          path: zig-out/
```

(pointing `zig build release` at the multi-target matrix pattern in
`references/build-zig-cross-target-setup.md`.) Verify the action's current
release tag against its own releases page — pin a specific tag, not a
floating branch, for a CI step that runs unattended.

## Dockerfile pattern

Build the release matrix in a throwaway Zig-equipped stage, then copy only
the target binary you need into a minimal final image — this composes
directly with the static-musl pattern in
`references/static-musl-and-tiny-binaries.md`:

```dockerfile
FROM alpine:3 AS build
RUN apk add --no-cache xz
ARG ZIG_VERSION=0.16.0
RUN wget -qO- https://ziglang.org/download/${ZIG_VERSION}/zig-x86_64-linux-${ZIG_VERSION}.tar.xz \
    | tar -xJ -C /usr/local && \
    ln -s /usr/local/zig-x86_64-linux-${ZIG_VERSION}/zig /usr/local/bin/zig
WORKDIR /src
COPY . .
RUN zig build -Dtarget=x86_64-linux-musl -Doptimize=ReleaseSafe

FROM scratch
COPY --from=build /src/zig-out/bin/myapp /myapp
ENTRYPOINT ["/myapp"]
```

Confirm the exact download filename/tarball naming against
`ziglang.org/download` for the Zig version you pin — it has changed shape
across releases before, and a wrong URL fails the build loudly rather than
producing a bad binary, but it's still worth checking rather than assuming.
