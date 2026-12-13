# Knots — GPU-accelerated immediate mode, Zig-authored shaders compiled to SPIR-V

Repo: [`codeberg.org/shahwali/knots`](https://codeberg.org/shahwali/knots) — **note this is
hosted on Codeberg, not GitHub**; if the brief you're working from says "verify on GitHub,"
this is the one exception. License: a `LICENSE.md` file is present in the repo (exact SPDX
identifier not independently re-confirmed here — check the file directly before relying on the
license). Verified 2026-07-19 via the project's own `ziggit.dev` showcase thread and its
`build.zig.zon`: **46★**, 153 commits across 2 branches, most recent commit **2026-07-14** —
only 5 days before this verification, currently the most freshly-committed-to of the four main
contenders despite being the smallest by every other measure.

## Status: explicitly pre-alpha, by its own author's words

This is the one framework in this collection where the maintainer's own public statements are
unambiguous, so quote them rather than paraphrase. Posting on Ziggit (the Zig community forum)
starting 2026-04-30 with updates through 2026-07-12, author `shahwali` wrote:

> "This library is in very early stages" ... "far from being usable for production apps."

Treat that as the operative fact, not the polish of the README. Everything below documents a
genuinely interesting architecture that is, by design intent as much as by current state, not
ready to ship on.

## The architecture: shaders written in Zig, compiled to SPIR-V at build time

Knots's distinguishing idea, in the author's own words from the same thread: *"I can write my
fragment and vertex shaders in Zig, and compiling them at build time using the Zig build
system."* Concretely, this means Knots does not shell out to `glslc` or another external shader
compiler as part of your build — the shader source is Zig code, and `zig build` itself produces
SPIR-V bytecode from it, using Zig's own compiler as the one and only toolchain dependency for
the entire pipeline (app code and GPU shader code both). The rendering backend is dual:

- **WebGPU** — the primary, cross-platform backend, targeting Windows, macOS, Linux, and Web
  through the author's own [`wgpu-zig`](https://codeberg.org/shahwali/wgpu-zig) bindings fork.
- **Vulkan 1.3** — an optional native-performance path using Vulkan's dynamic rendering
  (`VK_KHR_dynamic_rendering`), for when you want to bypass the WebGPU abstraction layer.

## Verified dependency pin (`build.zig.zon`)

This is the single most load-bearing fact for deciding whether Knots fits your toolchain today
— fetched directly, not paraphrased:

```zig
.{
    .name = .knots,
    .version = "0.0.5",
    .minimum_zig_version = "0.17.0-dev.1267+300116b02",
    .dependencies = .{
        .wgpu = .{
            .url = "git+https://codeberg.org/shahwali/wgpu-zig.git#b61e7d3ab52001cb4a596532973bd0755bdbe0a3",
            .hash = "wgpu-0.0.3-Z1CB1nh2AQCkwNLkZ6DWaoFvK6imy-TmN_-GsMXQfHV0",
        },
        .vulkan = .{
            .url = "git+https://github.com/Snektron/vulkan-zig#cea0568d1a5bab102ad0b538d11f2fc734949a1e",
            .hash = "vulkan-0.0.0-r7Ytx-eDAwBGr8v_cNfrpVWcH1em2lMFbhpzQDAVbVK9",
        },
        .vulkan_headers = .{
            .url = "git+https://github.com/KhronosGroup/Vulkan-Headers#8d6039a455a7ecc7d2a592ff97f62db4e59b70bf",
            .hash = "N-V-__8AAPdJewI-Ti5p45KnTAAngGBG3aURyXJXXTKmPvKW",
        },
        .zig_objc = .{
            .url = "git+https://github.com/ali-shahwali/zig-objc.git#ca3bf1015c8afc57267dcdb4dc4b7bdd65b6849b",
            .hash = "zig_objc-0.0.0-Ir_Sp8MsAQBJdJ3BuaBUHn3-oS1Tol_OVmc-exswHJHR",
        },
        // ...additional dependencies continue in the manifest
    },
}
```

Read this table carefully — it inverts the usual Zig-UI-library risk:

| | Typical pattern (e.g. Capy) | Knots |
|---|---|---|
| Direction of lag | **Behind** stable (targets an old release) | **Ahead** of stable (targets a specific `0.17.0-dev.*` nightly commit) |
| Risk | Won't build on current Zig until someone ports it | May stop building on the *next* nightly with zero warning — nightly Zig makes no compatibility promise between builds at all |
| Who else depends on this | Zig's own release process | The same solo author's own `wgpu-zig` fork, plus `vulkan-zig` (Snektron), `Vulkan-Headers` (KhronosGroup), and `zig-objc` (for Metal/Cocoa interop on macOS — needed because WebGPU's macOS backend rides on Metal) |

Practically: don't try to build Knots against your stable `0.16.0` install — it wants a specific
`0.17.0-dev` snapshot, and even that pin will need bumping regularly as the author tracks Zig
`master`. The thread itself confirms this cost is real: recent updates included patches
specifically to keep pace with breaking changes on Zig's `master` branch.

## Recent progress (per the author, as of the 2026-07-12 thread update)

- Eliminated all C/C++ build-time dependencies — no more `glslc`, `emscripten`, FreeType, or
  HarfBuzz in the toolchain, leaving `zig build` as the sole dependency end to end.
- Web/WASM binary size down to **1.93 MB** (900 KB compressed).
- Added snapshot testing, multiple-window support, floating panels, tooltips, and context
  menus.

## Known current gaps (per the author)

- **Linux: Wayland-only.** No X11 support as of this verification.
- **Text rendering is UTF-8/codepoint-based**, without HarfBuzz text shaping or IME composition
  support — meaning complex scripts (ligatures, right-to-left reordering, combining marks) and
  CJK/IME input are not yet handled the way a mature toolkit like DVUI (which does integrate
  HarfBuzz-adjacent shaping tooling) handles them.

## Install

```sh
zig fetch --save git+https://codeberg.org/shahwali/knots.git
```

Expect this to require the pinned `0.17.0-dev` nightly above, not stable 0.16.0, until the
project's own `build.zig.zon` says otherwise — check it fresh before running this command.

## On the widget-call API itself

This reference deliberately does not reproduce a "minimal Knots app" widget-call example the
way the DVUI and Capy references do. The reason is accuracy, not laziness: Knots is changing
fast enough — a fresh commit every few days, pinned to a moving nightly Zig target — that any
specific function signature quoted today has a real chance of being wrong by the time you read
this. If you want to try it, read the actual example code in the repository at the commit you
fetch, rather than trusting a snippet frozen at this skill's verification date.

## When to look at it

Worth reading the source of if you're specifically curious how build-time Zig-to-SPIR-V shader
compilation works, or want a small WebGPU/Vulkan immediate-mode codebase to learn from or fork
for your own experiment. Its own author is explicit that you should not ship a product on it
yet. If you want GPU-accelerated immediate mode with a real maintenance track record instead,
DVUI's SDL3GPU backend (still partial, but backed by DVUI's much larger contributor base) is
the safer bet — see `references/dvui-immediate-mode.md`.
