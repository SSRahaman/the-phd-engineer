# Theming, fonts, and the rest of the Zig UI landscape

## Theming patterns

How much "theming" even means depends entirely on which architecture from
`references/immediate-vs-retained-mode.md` you picked:

- **Self-drawn libraries (DVUI, Knots) own theming completely** — every pixel is drawn by the
  library, so it has to expose color palettes, stroke widths, corner radii, and per-state
  (hover/active/disabled) style overrides as first-class configuration, or you're stuck with
  whatever it ships. DVUI ships this as swappable `Theme` values applied to the whole
  `dvui.Window`:

  ```zig
  // at appInit or anytime after:
  win.themeSet(dvui.Theme.builtin.dracula);
  // or follow the OS's own light/dark preference instead of hardcoding one:
  const theme = switch (win.backend.preferredColorScheme() orelse .light) {
      .light => dvui.Theme.builtin.adwaita_light,
      .dark => dvui.Theme.builtin.adwaita_dark,
  };
  win.themeSet(theme);
  ```

  Individual widgets take a `.{ .style = ... }` or per-call option struct to override the
  active theme locally (seen throughout the DVUI examples: `.{ .style = .window }`, `.{ .font
  = .theme(.title) }`) — the general shape is "global theme, per-call override," the same
  pattern most immediate-mode toolkits (egui, Dear ImGui) converge on independently, because
  it's the natural fit for a "redraw everything every frame" model: the theme is just more
  state your frame function reads.

- **Native-abstraction libraries (Capy) get theming for free, and can't override it much.**
  Because a Capy `Button` is a real OS `Button`, it already inherits the OS's own light/dark
  mode, accent color, and DPI scaling with zero code from you — that's the whole point of
  wrapping native controls. The trade is the inverse of DVUI's: you gain "matches the OS
  perfectly, automatically," and lose "pixel-perfect custom branding," because you're not the
  one drawing the pixels.

- **Central-brain wrappers (Zylix) inherit whichever model the native shell uses per platform**
  — SwiftUI theming rules on iOS/macOS, Compose theming on Android, GTK4 theming on Linux, and
  so on. There's no single cross-platform theming API to learn because the Zig core doesn't
  draw anything; see `references/zylix-central-brain-wrapper.md`.

## Font and typography loading

The mechanism that recurs across every self-drawn Zig GUI library is the same one Rust's egui
uses (see `gui-frameworks-rust-lang`'s font-embedding notes): load font bytes into memory once
at startup via Zig's `@embedFile`, so the binary carries its own fonts and never depends on
whatever's installed on the host OS — critical for consistent rendering across a Linux box with
no proprietary fonts, a fresh Windows install, and a browser sandbox (wasm) that has no
filesystem at all. DVUI's real API for this, called from `appInit`:

```zig
try dvui.addFont("NOTO", @embedFile("../src/fonts/NotoSansKR-Regular.ttf"), null);
```

then reference `"NOTO"` by name wherever a font family is expected in a widget's style options.
DVUI can rasterize with either FreeType or `stb_truetype` (`dvui.useFreeType` reports which is
active at comptime/runtime) — FreeType gives more accurate hinting and complex-script shaping;
`stb_truetype` is the lighter, dependency-free fallback. This is also exactly the axis Knots is
currently weakest on: it renders UTF-8/codepoint text without HarfBuzz shaping or IME
composition, so correctness on ligature-heavy or right-to-left scripts, and CJK input methods,
isn't there yet (see `references/knots-gpu-spirv-immediate-mode.md`) — a concrete example of
why "immediate mode" and "production-grade text rendering" are two separate bars to clear, not
one.

Capy and Zylix's native-shell targets don't need this pattern for standard text at all — a real
`NSTextField`/`GtkLabel`/`TextView` already renders through the OS's own font stack, IME, and
accessibility pipeline. You'd only reach for manual font embedding on those if you were drawing
custom vector content (e.g. Capy's `Canvas` component) rather than using a built-in text
control.

## The rest of the landscape

`SKILL.md` deep-dives DVUI, Capy, Zylix, and Knots because they're the four distinct
*architectures* worth knowing. Two more names come up constantly in practice and deserve real
coverage, not a footnote:

### zig-webui — browser as the renderer

Repo: [`webui-dev/zig-webui`](https://github.com/webui-dev/zig-webui) · MIT · Verified
2026-07-19: **822★**, 35 forks, 8 open issues, pushed **2026-06-22**. `build.zig.zon` pins
`minimum_zig_version = "0.14.0"` as a **floor** — the README confirms explicitly: *"The same
package builds against every supported stable Zig release"* (0.14.0 / 0.15.1 / 0.16.0), while
warning that **nightly is not recommended** since the build-system API can change between dev
builds and break the binding without warning.

This is architecturally a fifth pattern, distinct from all four above: zig-webui wraps the
[WebUI](https://github.com/webui-dev/webui) C library, which opens the user's **already-
installed web browser** (or an OS WebView) pointed at a small local server, and bridges it back
to your Zig process over a lightweight binary protocol. Unlike Tauri (see
`gui-frameworks-rust-lang`), there's no bundled WRY/webview-runtime dependency baked into your
binary — it needs a browser to already exist on the machine, in exchange for a genuinely tiny
library and full reuse of HTML/CSS/JS for the actual UI. Reach for it when you want a web-tech
frontend with zero custom rendering code and can accept "whatever the user's default browser
is" as your rendering engine — a very different bet from DVUI/Capy/Zylix/Knots, all of which
render themselves.

### zgui — Dear ImGui bindings, not a from-scratch toolkit

Repo: [`zig-gamedev/zgui`](https://github.com/zig-gamedev/zgui) · MIT · Verified 2026-07-19:
**148★**, 70 forks, 20 open issues, 130 commits on `main`. `build.zig.zon` pins
`minimum_zig_version = "0.16.0"` — **fully current with stable Zig**, the strongest version
compatibility of every option in this document. Bundled versions are themselves current:
[Dear ImGui](https://github.com/ocornut/imgui) `1.92.1-docking`, ImGui Test Engine `1.91.8`,
[ImPlot](https://github.com/epezent/implot) `0.17`, [ImGuizmo](https://github.com/CedricGuillemet/ImGuizmo)
`1.92.5 WIP`, plus an ImGui Node Editor and imgui-knobs integration.

```zig
const zgui = b.dependency("zgui", .{
    .shared = false,
    .with_implot = true,
});
exe.root_module.addImport("zgui", zgui.module("root"));
exe.linkLibrary(zgui.artifact("imgui"));
```

zgui is hand-crafted Zig bindings (default arguments, named parameters, Zig-style formatting)
over the GLFW+WGPU rendering backend, not a Zig-native reimplementation — you're buying into
Dear ImGui's enormous, battle-tested (in the C++ game-dev world) widget and plugin ecosystem,
at the cost of Dear ImGui's own recognizable "gamey" immediate-mode look. Related, narrower
forks worth knowing exist rather than reinventing: `machlibs/imgui` (a zgui fork retargeted
specifically at the [Mach](https://machengine.org) game engine's WebGPU stack) and
`fjebaker/zig-imgui-implot` (ImGui + ImPlot bindings with a Mach-oriented backend). If you're
already in the zig-gamedev/Mach orbit and want a proven, huge widget corpus over a from-scratch
Zig toolkit, zgui is the better-verified bet today than any of DVUI/Capy/Zylix/Knots on the
"Zig-version currency" axis specifically — though it targets game-tooling/debug-UI use cases,
not a general application GUI (no native OS look, no accessibility tree the way DVUI's AccessKit
integration or Capy's native controls provide).

### zigistry.dev — the registry, not a framework

[zigistry.dev](https://zigistry.dev/) is a live, community-run package and program registry for
the Zig ecosystem (backing repo [`zigistry/zigistry`](https://github.com/zigistry/zigistry),
606★, operated by Rohan Vashisht — not an official Zig Foundation property). It's organized
around "Recently Released," "Recently Updated," "Most Used," and topic sections including a
dedicated **"Famous GUI libs"** category, with star counts and last-updated timestamps shown
per package. Use it as the starting point for re-surveying this exact landscape, not this
document alone — new entrants and abandonments both happen fast in a pre-1.0 ecosystem, and a
community registry updates faster than any single skill file can.

## How to re-verify this document on your monthly refresh

1. `zig version` — confirm current stable hasn't moved past 0.16.0 (check
   [ziglang.org/download](https://ziglang.org/download/) if so).
2. For each framework, check its repo's last-push date and open a fresh look at
   `build.zig.zon`'s `minimum_zig_version` — this is the single fact most likely to have
   changed, and it's the one that will break your build if you don't catch it.
3. Re-browse zigistry.dev's "Famous GUI libs" section for anything new.
4. Search Ziggit's [Showcase category](https://ziggit.dev/c/showcase) for new GUI-library
   threads — this is where Knots itself first appeared, and where the next one will too.
5. For Capy specifically, check whether it has returned to tracking a
   [Nominated Zig version](https://machengine.org/docs/nominated-zig/) as its README says is
   the plan — that would be a material status change worth updating `SKILL.md` for.
6. For Zylix specifically, recheck the contributor count — a jump from 2 real contributors to
   several would be the concrete signal that "solo project" is no longer an accurate caveat.
