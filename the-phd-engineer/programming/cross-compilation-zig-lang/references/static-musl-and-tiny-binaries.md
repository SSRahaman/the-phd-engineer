# Static musl binaries and `-O ReleaseSmall`

Contents: [Why musl is static by default and glibc isn't](#why-musl-is-static-by-default-and-glibc-isnt) ·
[Building a static musl binary](#building-a-static-musl-binary) ·
[`-O ReleaseSmall` and the strip/thread flags](#-o-releasesmall-and-the-stripthread-flags) ·
[musl vs glibc trade-offs](#musl-vs-glibc-trade-offs) ·
[Shipping into scratch/distroless containers](#shipping-into-scratchdistroless-containers) ·
[Verifying what you actually built](#verifying-what-you-actually-built)

## Why musl is static by default and glibc isn't

musl was designed for static linking from day one: it doesn't rely on
runtime `dlopen`-based NSS modules for name/user/group resolution the way
glibc does, so there's no dynamic-loading behavior baked into the libc
itself that a static binary would lose. Point Zig at a `-musl` target and
you get a fully self-contained, statically-linked executable with **no
extra flags required** — this is the normal, well-trodden path, not a
special mode you have to opt into.

glibc is architecturally the opposite: NSS (Name Service Switch) is
implemented as dynamically-`dlopen`ed modules resolved at runtime based on
`/etc/nsswitch.conf` on the machine actually running the binary, which is
fundamentally in tension with static linking (there's no way to statically
link a plugin the runtime host hasn't decided on yet). Zig's own 0.15.1
release notes describe static-linking native glibc as something the
toolchain now *permits*, explicitly calling it a **niche** capability with
dynamic linking still the recommendation. Don't reach for `-linux-gnu
-static` as your default; reach for `-linux-musl` instead.

## Building a static musl binary

```bash
zig build-exe app.zig -target x86_64-linux-musl -O ReleaseSafe
file zig-out/bin/app
# app: ELF 64-bit LSB pie executable, x86-64, ... statically linked, ...
```

No `-static` flag needed — that's the point. Verify it actually is static
rather than trusting the claim:

```bash
ldd zig-out/bin/app
# "not a dynamic executable" (or equivalent) confirms static linking
```

Cross-architecture is the same pattern:

```bash
zig build-exe app.zig -target aarch64-linux-musl -O ReleaseSafe -mcpu baseline
zig build-exe app.zig -target riscv64-linux-musl -O ReleaseSafe
```

## `-O ReleaseSmall` and the strip/thread flags

Four build modes, one flag:

| Mode | Runtime safety checks | Speed | Size | When |
|---|---|---|---|---|
| `Debug` (default) | on | slowest | largest | local iteration |
| `ReleaseSafe` | on | fast | medium | production default — crash loudly on a bug instead of exploiting it |
| `ReleaseFast` | off | fastest | medium | hot numerical/algorithmic code, after you trust the bounds proofs |
| `ReleaseSmall` | off | fast | smallest | embedded/firmware, or minimizing container image / download size |

`ReleaseSmall` alone gets you most of the size win; two more flags sharpen
it further for a binary you know is single-threaded and don't need debug
info in:

```bash
zig build-exe app.zig \
  -target x86_64-linux-musl \
  -O ReleaseSmall \
  -fstrip \
  -fsingle-threaded
```

- **`-fstrip`** removes debug symbols from the output explicitly, rather
  than relying on a separate post-build `strip` invocation.
- **`-fsingle-threaded`** tells the compiler your program never spawns
  threads, which lets it drop atomic-operation overhead and
  thread-safety bookkeeping it would otherwise have to assume it needs.
  **Only pass this if it's actually true** — using threads (including via
  a library you didn't audit) in a `-fsingle-threaded` binary is undefined
  behavior, not a graceful error.

A minimal "hello world"-class Zig program built this way has been reported
at roughly 9.8 KiB for `x86_64-linux` with debug symbols stripped and
single-threaded mode on — treat that as an illustrative order of magnitude,
not a promise; your actual program's size depends entirely on what std
library surface and dependencies it pulls in.

Through `build.zig`, the equivalent is the `optimize` field on the module
plus an explicit `.strip = true` on the module (see the release-matrix
example in `references/build-zig-cross-target-setup.md`, which sets
`.strip = optimize != .Debug`):

```bash
zig build -Doptimize=ReleaseSmall
```

## musl vs glibc trade-offs

| | musl | glibc |
|---|---|---|
| Static linking | First-class, default, no extra flags | Possible but "niche" per Zig's own docs; NSS fights it |
| Binary portability | One binary, any kernel-compatible Linux, no libc version to match | Must match or exceed the target's glibc version (see `references/target-triples-and-versioning.md`) |
| DNS/NSS resolution | Simpler built-in resolver; no `/etc/nsswitch.conf` plugin model | Full NSS: LDAP/`sssd`/custom modules, matches whatever the deploy host is configured for |
| Locale support | Reduced compared to glibc | Full |
| Typical use here | Containers, static release binaries, CLI tools, CI-built artifacts | Matching an existing glibc-based fleet, needing full NSS behavior |

For a typical server or CLI tool shipped as a container image or a
downloadable release binary, musl is almost always the better default:
fewer moving parts at the deploy target, one artifact instead of "which
glibc do they have."

## Shipping into scratch/distroless containers

A static musl binary needs nothing else in the image — not even a libc —
which is what makes `FROM scratch` viable:

```dockerfile
FROM scratch
COPY app /app
ENTRYPOINT ["/app"]
```

If your program needs TLS root certificates (outbound HTTPS) or timezone
data, those still have to be copied in explicitly — a static libc doesn't
carry `/etc/ssl/certs` or `/usr/share/zoneinfo` with it:

```dockerfile
FROM scratch
COPY --from=alpine:3 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY app /app
ENTRYPOINT ["/app"]
```

See `references/zig-cc-drop-in-compiler-and-ci.md` for the full
multi-stage Dockerfile that builds the binary and then copies it into a
`scratch` final stage.

## Verifying what you actually built

Cheap sanity checks worth running in CI right after the build, before
shipping the artifact anywhere:

```bash
file zig-out/bin/app          # confirms arch/os/PIE/static-vs-dynamic
ldd zig-out/bin/app 2>&1      # "not a dynamic executable" for true static
du -h zig-out/bin/app         # size sanity check against expectations
```

A static binary that `ldd` still reports as dynamically linked, or a
`ReleaseSmall` build that came out unexpectedly large, is worth catching
here rather than after it's already deployed.
