# DVUI — pure immediate-mode Zig GUI

Repo: [`david-vanderson/dvui`](https://github.com/david-vanderson/dvui) · License: MIT · Verified
2026-07-19: **1,573★**, 135 forks, ~76 contributors, 91 open issues, `main` last pushed
**2026-07-18**. `main` is "Tested with Zig v0.16.0"; the tagged `v0.4.0` release (2026-04-16)
targets the previous stable, Zig 0.15.2 — use the `zig15` branch or that tag if you're not yet
on 0.16.0. This is the most actively developed and most widely adopted Zig GUI library today.

## Install

```sh
zig fetch --save git+https://github.com/david-vanderson/dvui#main
```

In `build.zig` (SDL3 backend shown; swap `.sdl3` for any backend from the matrix below):

```zig
const dvui_dep = b.dependency("dvui", .{ .target = target, .optimize = optimize, .backend = .sdl3 });
exe.root_module.addImport("dvui", dvui_dep.module("dvui_sdl3"));
```

The [`dvui-demo`](https://github.com/david-vanderson/dvui-demo/) repo is a ready-made template
with `build.zig`/`build.zig.zon` already wired and every example included — faster to start
from than wiring the dependency by hand. For ZLS autocomplete on the backend module itself
(not just `dvui`), also import the backend module directly:

```zig
exe.root_module.addImport("sdl-backend", dvui_dep.module("sdl3"));
```
```zig
const SDLBackend = @import("sdl-backend");
```

## Backend matrix

DVUI separates *how you drive the main loop* from *which renderer draws pixels*. Each backend
supports up to three modes — run `zig build --help` in a DVUI checkout to see the exact step
names, which follow `<backend>-<mode>`:

| Backend | As app (`dvui` runs the loop) | Standalone (you run the loop) | On top (debug HUD over existing app) |
|---|---|---|---|
| SDL3 | `sdl3-app` | `sdl3-standalone` | `sdl3-ontop` |
| SDL3GPU (SDL's own GPU API) | todo | `sdl3gpu-standalone` | `sdl3gpu-ontop` |
| SDL2 | `sdl2-app` | `sdl2-standalone` | `sdl2-ontop` |
| Raylib (C API) | `raylib-app` | `raylib-standalone` | `raylib-ontop` |
| Raylib ([`raylib-zig`](https://github.com/raylib-zig/raylib-zig) bindings) | `raylib-zig-app` | `raylib-zig-standalone` | `raylib-zig-ontop` |
| DirectX 11 | `dx11-app` | `dx11-standalone` | `dx11-ontop` |
| OpenGL + GLFW | `glfw-app` | todo | `glfw-opengl-ontop` |
| [`wio`](https://github.com/ypsvlq/wio) (OpenGL) | `wio-app` | `wio-standalone` | `wio-ontop` |
| Web (WASM) | `web-app` | none | none |

"As app" (`dvui.App`, shown below) is the easiest entry point for a whole new UI. "Ontop" is
the one that matters if you're adding a debug/telemetry overlay to an *existing* game or app —
DVUI hooks into your existing render loop instead of owning it, which is the use case the
source research plan specifically calls out ("debugging windows in existing apps/games").

Two backend-specific gotchas worth knowing before you hit them: Raylib on Linux/Wayland needs
`-Dlinux_display_backend=X11` if you see a `No Wayland` error; the web backend's output
(`./zig-out/bin/web-app/`) must be served through an actual web server (`zig build
serve-web-app -Dbackend=web`, or `python -m http.server`, or Caddy) — opening the HTML file
directly with `file://` will not work.

## Minimal example — the `dvui.App` declarative entry point

Adapted and trimmed from the real `examples/app.zig` in the repo (verified against `main` on
2026-07-19; see the full file for the demo-window toggle, menu, and window-state buttons this
omits):

```zig
const std = @import("std");
const dvui = @import("dvui");

// Declaring `dvui_app` (plus exposing the backend's main/panic/logFn) is the whole
// entry point — no manual window/event-loop setup needed for the "app" mode.
pub const dvui_app: dvui.App = .{
    .config = .{
        .options = .{
            .size = .{ .w = 800.0, .h = 600.0 },
            .min_size = .{ .w = 250.0, .h = 350.0 },
            .title = "My DVUI App",
        },
    },
    .frameFn = appFrame,
    .initFn = appInit,
    .deinitFn = appDeinit,
};
pub const main = dvui.App.main;
pub const panic = dvui.App.panic;
pub const std_options: std.Options = .{ .logFn = dvui.App.logFn };

// Runs once, between win.begin()/win.end(), before the first frame.
pub fn appInit(win: *dvui.Window) !void {
    _ = win;
    // e.g. try dvui.addFont("NOTO", @embedFile("fonts/NotoSansKR-Regular.ttf"), null);
}

pub fn appDeinit(win: *dvui.Window) void {
    _ = win; // free anything allocated with win.gpa here
}

// Runs every frame. This function *is* the UI: no persistent widget tree to sync.
pub fn appFrame() !dvui.App.Result {
    var scroll = dvui.scrollArea(@src(), .{}, .{ .expand = .both, .style = .window });
    defer scroll.deinit();

    dvui.label(@src(), "Hello, DVUI!", .{}, .{ .font = .theme(.title) });

    if (dvui.button(@src(), "Open debug window", .{}, .{})) {
        dvui.toggleDebugWindow();
    }

    return .ok;
}
```

Every widget's first argument is `@src()` — Zig's builtin that captures the call site's
`std.builtin.SourceLocation` at compile time. DVUI uses that source location, not a manually
assigned string ID, as the widget's stable per-frame identity (see
`references/immediate-vs-retained-mode.md` for why identity even matters in an immediate-mode
model). Composing widgets is just wrapping functions — DVUI's own README shows this pattern for
building a compound "3 sliders = one Color" widget out of three `sliderEntry` calls inside a
horizontal `box`, which is the idiomatic way to build a reusable component: write a normal Zig
function that takes `@src()` and calls other widget functions inside it.

## Built-in widget catalogue

Text entry (single/multi-line, touch selection draggables), number entry (any int/float type),
text layout (clickable/individually-styled parts), floating windows, menus, popup/context
windows, scroll areas, buttons, multi-line clickable labels (for links), tooltips, sliders,
slider-entry combos, checkboxes, radio buttons, toasts, draggable-sash panes, dropdowns, combo
boxes, reorderable lists (drag to reorder/remove/add), data grids, and group boxes (fieldsets).
Docking is the one widget still listed as "to be implemented" as of this verification.

Extras baked in: [TinyVG](https://tinyvg.tech/) vector icons, raster images via `stb_image`,
fonts via FreeType or `stb_truetype`, pinch-zoom scaling, native file dialogs
(`tinyfiledialogs`), animations, and FPS throttling.

## Theming and accessibility

Built-in themes are selected on the `dvui.Window`, e.g. `dvui.Theme.builtin.dracula` or the
light/dark pair `dvui.Theme.builtin.adwaita_light` / `dvui.Theme.builtin.adwaita_dark`, applied
via `win.themeSet(theme)`. To follow the OS's own light/dark preference instead of hardcoding
one, the backend exposes it: `win.backend.preferredColorScheme() orelse .light`. Custom fonts
are embedded and registered with `dvui.addFont("NAME", @embedFile("path/to/font.ttf"), null)`
during `appInit` — see `references/theming-fonts-and-ecosystem-landscape.md` for the general
byte-embedding pattern shared across Zig UI libraries. Accessibility is opt-in via
[AccessKit](https://accesskit.dev/): add `-Daccesskit` to your `zig build` invocation.

## Debugging an existing app with the HUD pattern

Because DVUI can run "ontop" of an existing render loop, you can drop `dvui.toggleDebugWindow()`
behind a hotkey in a game or app you didn't build with DVUI, and get an inspectable overlay
without adopting DVUI as your primary UI layer — this is the specific niche the source research
plan flags DVUI for ("debugging windows in existing apps/games"), distinct from Capy/Zylix which
only make sense as your primary UI.

## Real apps built on it (evidence it's actually used, not just a demo)

Fizzy (pixel art editor), the Graphl visual programming language demo, `recastnavigation`
tooling (K4leri/recastnavigation), a podcast player (david-vanderson/podcast), a graphical
Janet REPL, a FIDO2/Passkey authenticator for Linux (r4gus/keypass), a QEMU frontend
(AnErrupTion/ZigEmu), a static-site-generator GUI (nhanb/webmaker2000), a kanji flashcard app,
and a micro-mouse maze-solver simulator. Community support lives on the Zig Discord's `#dvui`
and `#dvui-help` channels and Libera IRC's `#dvui`.

## When to reach for it

Default choice for a new Zig GUI as of this verification: internal tools, editors, debuggers,
game-engine debug overlays, or any app where a self-drawn (non-OS-native) visual style is
acceptable. It's the only one of the four main contenders with a broad (~76) contributor base
and a real track record of shipped third-party apps — see `SKILL.md`'s decision table for how
it stacks up against Capy, Zylix, and Knots.
