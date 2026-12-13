# Slint — the `.slint` DSL, backends/renderers, licensing, and embedded targets

Contents: [Two ways to load `.slint`](#two-ways-to-load-slint) ·
[A complete minimal example](#a-complete-minimal-example) ·
[Backends and renderers](#backends-and-renderers) ·
[The licensing model, precisely](#the-licensing-model-precisely) ·
[Native-ish styling](#native-ish-styling) ·
[Embedded and MCU targets](#embedded-and-mcu-targets) ·
[Mobile and WebAssembly](#mobile-and-webassembly) ·
[Tooling](#tooling) ·
[Pitfalls](#pitfalls)

Verified against `slint` **1.17.1** (2026-07-07). Slint is one toolkit with four language
bindings (Rust, C++, JavaScript/Node, Python) sharing one `.slint` compiler and runtime —
this reference covers the Rust binding.

## Two ways to load `.slint`

Slint's central idea is a strict separation between UI (declared in the `.slint`
language) and business logic (Rust). You choose *when* the `.slint` → renderable-scene
translation happens:

- **Compile-time (the common path).** `slint-build` runs inside your crate's `build.rs`,
  compiles one or more `.slint` files into generated Rust code (structs, generated
  getter/setter methods per property, generated callback-registration methods), and
  `slint::include_modules!()` in your `main.rs` pulls that generated code in via
  `include!`. This gets you compile-time errors for typos in property/callback names and
  zero runtime parsing cost.
- **Runtime (dynamic loading).** The `slint-interpreter` crate parses and evaluates
  `.slint` files at runtime instead — useful for loading UI definitions the app didn't
  ship with at compile time (a plugin system, a design tool, hot-swappable themes). This
  is also what powers SlintPad's in-browser preview and the LSP's live-preview feature.

Most application code should default to compile-time; reach for `slint-interpreter`
specifically when the UI genuinely needs to be data, not code.

## A complete minimal example

`ui/app-window.slint` — a verified minimal component from Slint's own getting-started
guide:

```slint
export component MainWindow inherits Window {
    Text {
        text: "hello world";
        color: green;
    }
}
```

`src/main.rs`:

```rust
slint::include_modules!();

fn main() -> Result<(), slint::PlatformError> {
    let main_window = MainWindow::new()?;
    main_window.run()
}
```

`build.rs` (compiles the `.slint` file the `include_modules!()` macro above pulls in):

```rust
fn main() {
    slint_build::compile("ui/app-window.slint").unwrap();
}
```

Extending that with a **property** (two-way state) and a **callback** (UI → Rust event) —
the idiom every real Slint app uses to wire logic to UI:

```slint
// ui/app-window.slint
import { Button, VerticalBox } from "std-widgets.slint";

export component AppWindow inherits Window {
    in-out property <int> counter: 0;
    callback request-increase-value();

    VerticalBox {
        Text { text: "Counter: \{counter}"; }
        Button {
            text: "Increase";
            clicked => { request-increase-value(); }
        }
    }
}
```

```rust
// src/main.rs
slint::include_modules!();

fn main() -> Result<(), slint::PlatformError> {
    let ui = AppWindow::new()?;

    // Weak handle avoids a reference cycle: the callback closure must not keep
    // the window alive forever just to be able to talk back to it.
    let ui_handle = ui.as_weak();
    ui.on_request_increase_value(move || {
        let ui = ui_handle.unwrap();
        ui.set_counter(ui.get_counter() + 1);
    });

    ui.run()
}
```

The compiler generates `set_counter`/`get_counter` from the `in-out property <int>
counter` declaration and `on_request_increase_value` from the `callback
request-increase-value()` declaration (kebab-case in `.slint` becomes snake_case in the
generated Rust API). This getter/setter/callback codegen is the entire Rust↔`.slint`
boundary — there's no other way data crosses it.

## Backends and renderers

Slint picks a **backend** (how it talks to the OS: windowing, event loop, sometimes
rendering) and, independently, a **renderer** (how it turns the scene into pixels). The
backend selection order is Qt → Winit → LinuxKMS, and it's overridable at runtime via the
`SLINT_BACKEND` environment variable (e.g. `SLINT_BACKEND=winit-software`):

| Backend | What it provides | Notes |
|---|---|---|
| **Qt** | Windowing + native-widget-style rendering via `QPainter` | Selected automatically on Linux if Qt is installed; requires linking Qt |
| **Winit** | Windowing via the `winit` crate | The universal default/fallback; pairs with any of the renderers below |
| **LinuxKMS** | Direct framebuffer rendering, no compositor/X11/Wayland required | For kiosks/embedded Linux without a desktop environment |

| Renderer | Feature flag | Acceleration | Best for |
|---|---|---|---|
| **Software** | `renderer-software` | None (pure CPU) | Microcontrollers/embedded, `no_std`; smallest footprint, supports partial/dirty-region redraws |
| **FemtoVG** | `renderer-femtovg` | OpenGL | Default general-purpose renderer; good balance of quality and footprint |
| **FemtoVG-wgpu** | `renderer-femtovg-wgpu` | Metal/Vulkan/Direct3D via `wgpu` | Same FemtoVG quality, modern GPU API instead of OpenGL |
| **Skia** | `renderer-skia` (or `renderer-skia-opengl` to force GL) | OpenGL/Metal/Vulkan/Direct3D | Highest visual quality/text rendering; heaviest binary and build (vendors a large C++ codebase) |

If no renderer is explicitly selected at compile time, the Winit backend tries Skia first
(when compiled in), then falls back. For most desktop apps, the shipped default (Winit +
FemtoVG) is the right starting point; reach for Skia when text/path rendering quality
matters more than binary size, and for the software renderer only on truly
resource-constrained or headless-framebuffer targets.

## The licensing model, precisely

Slint is dual/triple-licensed — you pick whichever license fits your situation, not the
project as a whole:

1. **Royalty-free license** (`LicenseRef-Slint-Royalty-free-2.0`) — free of charge for
   proprietary **desktop, mobile, or web** applications, on the condition that you
   visibly disclose you use Slint (the built-in `AboutSlint` widget, or a Slint badge).
   **Embedded systems are explicitly excluded** from this license.
2. **GNU GPLv3** — free for open-source applications (desktop, mobile, embedded, or web),
   under normal GPL copyleft terms.
3. **Commercial license** — a paid license that removes the Royalty-free tier's
   attribution requirement, and is required for **embedded** proprietary use. Embedded
   commercial pricing is per-device, starting around **$1.00/device** with volume
   discounts.

The practical decision: a normal proprietary desktop app can ship free of charge as long
as it visibly credits Slint; remove the attribution requirement, or ship on embedded
hardware, and you need the paid Commercial license. Re-check `slint.dev/pricing` and the
`LICENSES/` directory in the repo before finalizing a commercial ship decision — license
terms are exactly the kind of fact that's cheap to get wrong and expensive to unwind.

## Native-ish styling

Slint ships three built-in style presets that approximate (not replicate) a platform's
native widget appearance, selectable at compile time or via `SLINT_STYLE`:

- **Cupertino** — iOS/macOS-flavored.
- **Material** — Android-flavored.
- **Fluent** — Windows-flavored.

These are Slint's own custom-drawn widgets skinned to resemble the target platform, not
actual native controls (that's only true of the Qt backend). For most business/internal
apps this reads as "native enough"; pixel-perfect platform fidelity is not the goal.

## Embedded and MCU targets

This is Slint's most differentiated axis versus every other framework in this collection:
it runs with **no operating system at all**. The runtime footprint is documented at
**under 300 KiB of RAM**, and supported hardware spans MCU-class chips (ARM Cortex-M,
ESP32, STM32) up to MPU-class (ARM Cortex-A, x86) — using the software renderer, with
partial/dirty-region redraws to keep frame costs low on hardware with no GPU at all. This
is the axis to reach for Slint on when nothing else in this collection is even a
candidate (none of Tauri/Iced/egui/Dioxus/GPUI/Xilem run `no_std`).

## Mobile and WebAssembly

- **Android** has a dedicated Slint backend built on the `android-activity` crate,
  interfacing with the Android NDK directly, and defaults to the Material style.
- **iOS** has a Cupertino-styled native appearance, but — as of this writing — iOS/Android
  support is **Rust-only**; the C++/JS/Python bindings don't have it scheduled yet. Verify
  current status if you need mobile from a non-Rust binding.
- **WebAssembly** works via the Winit backend compiled to wasm, or via the dedicated
  `slint-wasm-interpreter` (what SlintPad itself runs on) for dynamic loading in-browser.

## Tooling

- **SlintPad** (slint.dev's in-browser IDE) — a Monaco-editor-based playground running the
  Slint compiler/interpreter compiled to WASM; supports permalink sharing and a
  drag-and-drop "design mode" for visually placing widgets.
- **VS Code extension** (`Slint.slint` on the marketplace) — bundles native LSP server
  binaries per platform, a custom `.slint` editor, and `slint.showPreview` for live
  preview with the same design-mode drag-and-drop as SlintPad.
- **`slint-viewer`** — a standalone CLI to preview a `.slint` file without writing any
  Rust; pass `--auto-reload` to re-render on file save when the LSP's live preview isn't
  in use (e.g. editing in a non-LSP editor).

## Pitfalls

- **"Royalty-free" is not "no obligations."** Forgetting the `AboutSlint`/badge
  attribution on a proprietary desktop app puts you outside the Royalty-free license's
  terms — decide and document which license you're operating under at project start, and
  add attribution to your release checklist if you're on the free tier.
- **Embedded is excluded from the Royalty-free license, full stop.** If your target is a
  device (not a general-purpose desktop/mobile/web app), the Royalty-free tier does not
  apply to you regardless of attribution — you're choosing between GPLv3 and the paid
  per-device Commercial license.
- **Renderer choice is a build-time feature flag, not a runtime toggle** (though
  `SLINT_BACKEND`/`SLINT_STYLE` let you pick among renderers/styles *compiled in* at
  runtime). Decide your renderer(s) before you're deep into a project — swapping later
  means re-testing every custom widget's visual output.
- **The Qt backend requires Qt installed on the build and target machine.** Unless you
  specifically want native Qt-widget rendering, prefer the Winit backend for a
  dependency-free build — Qt licensing and installation is its own can of worms most
  Slint users don't need to open.
- **Generated getter/setter/callback names follow a mechanical kebab-to-snake-case
  rule.** A `.slint` property named `my-value` becomes `set_my_value`/`get_my_value` in
  Rust; a callback `request-increase-value` becomes `on_request_increase_value`. Typos on
  either side of the boundary show up as Rust compile errors, not runtime surprises — this
  is one of the DSL's biggest practical wins over stringly-typed UI binding schemes.
