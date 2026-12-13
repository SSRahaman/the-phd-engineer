# App skeleton and lifecycle — `eframe::App`, `CreationContext`, `run_native`, persistence

Contents: [Verified against](#verified-against) ·
[A minimal compilable app](#a-minimal-compilable-app) ·
[The `App` trait in full](#the-app-trait-in-full) ·
[Migrating `update` → `logic`/`ui`](#migrating-update--logicui) ·
[`CreationContext` in depth](#creationcontext-in-depth) ·
[`NativeOptions` and `ViewportBuilder`](#nativeoptions-and-viewportbuilder) ·
[`run_native` and `run_native_ext`](#run_native-and-run_native_ext) ·
[Persistence](#persistence) ·
[Pitfalls](#pitfalls)

## Verified against

Everything in this file was checked directly against the `crates/egui/src` and
`crates/eframe/src` source at the **`0.35.0`** git tag of `emilk/egui` (released
2026-06-25) — not against blog posts or older docs.rs snapshots, which are the
number-one source of stale `App::update` examples. Re-check `docs.rs/eframe` for
your pinned version before shipping; the trait has changed shape twice in the last
two releases (0.34.0, then again in the 0.35.0 deprecation-removal pass).

## A minimal compilable app

This is eframe's own `run_native` doc example (from `crates/eframe/src/lib.rs`),
reproduced verbatim in structure:

```rust
use eframe::egui;

fn main() -> eframe::Result {
    let native_options = eframe::NativeOptions::default();
    eframe::run_native(
        "MyApp",
        native_options,
        Box::new(|cc| Ok(Box::new(MyEguiApp::new(cc)))),
    )
}

#[derive(Default)]
struct MyEguiApp {}

impl MyEguiApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        // Customize egui here with cc.egui_ctx.set_fonts and cc.egui_ctx.set_global_style.
        // Restore app state using cc.storage (requires the "persistence" feature).
        // Use cc.gl (a glow::Context) to create graphics shaders/buffers for
        // e.g. egui::PaintCallback — only present when compiled with the "glow" feature.
        Self::default()
    }
}

impl eframe::App for MyEguiApp {
    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        egui::CentralPanel::default().show(ui, |ui| {
            ui.heading("Hello World!");
        });
    }
}
```

Four moving parts, always in this shape:

1. **`AppCreator`** — the `Box::new(|cc| Ok(Box::new(MyEguiApp::new(cc))))` closure.
   Its real type is `Box<dyn FnOnce(&CreationContext<'_>) -> Result<Box<dyn App>, DynError>>`
   — note it returns a `Result`, so app construction can fail (e.g. a font file
   fails to parse) and `run_native` propagates that as `eframe::Result`'s `Err`
   instead of panicking.
2. **`NativeOptions`** — window/backend configuration, built once, handed to `run_native`.
3. **`run_native(app_name, native_options, app_creator) -> eframe::Result`** — owns
   the window/event loop for the process's lifetime; on native this call does not
   return until the window closes (or `run_and_return` semantics allow it to).
4. **`impl App`** — your state plus the `ui`/`logic` callbacks eframe invokes every pass.

## The `App` trait in full

The exact trait, `#[cfg(...)]` gates included, from `crates/eframe/src/epi.rs`:

```rust
pub trait App {
    /// Called once before each call to `Self::ui`, and additionally when the UI
    /// is hidden but `egui::Context::request_repaint` was called.
    /// You may NOT show any ui or do any painting during `logic`.
    fn logic(&mut self, ctx: &egui::Context, frame: &mut Frame) { /* no-op */ }

    /// Called each time the UI needs repainting — many times per second.
    /// REQUIRED. The given `egui::Ui` has NO margin or background color.
    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut Frame);

    /// wasm-only: needed so JS can downcast `Box<dyn App>` back to your type.
    #[cfg(target_arch = "wasm32")]
    fn as_any_mut(&mut self) -> Option<&mut dyn std::any::Any> { None }

    /// Called on shutdown, and perhaps at regular intervals. Only fires when the
    /// "persistence" feature is enabled.
    fn save(&mut self, _storage: &mut dyn Storage) {}

    /// Called once on shutdown, after `save`. Signature depends on the `glow` feature.
    #[cfg(feature = "glow")]
    fn on_exit(&mut self, _gl: Option<&glow::Context>) {}
    #[cfg(not(feature = "glow"))]
    fn on_exit(&mut self) {}

    fn auto_save_interval(&self) -> std::time::Duration {
        std::time::Duration::from_secs(30)
    }

    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        // egui itself paints an opaque background via CentralPanel, so this is
        // mostly seen briefly on startup / when a panel doesn't cover the area.
        egui::Rgba::TRANSPARENT.to_array()
    }

    fn persist_egui_memory(&self) -> bool { true }

    fn raw_input_hook(&mut self, _ctx: &egui::Context, _raw_input: &mut egui::RawInput) {}
}
```

Only `ui` is required — everything else has a default. Notes worth internalizing:

- **`ui` gets no margin.** eframe's own doc comment says it outright: *"The given
  `egui::Ui` has no margin or background color."* If you `ui.label(...)` directly
  inside `fn ui` without a panel, the text is flush against the window edge with
  the wrong background. Wrap the body in `egui::CentralPanel::default().show(ui,
  |ui| { ... })` (see [Widgets, layout, and state](widgets-layout-and-state.md))
  — this is not optional polish, it is how every real eframe app is structured.
- **`logic` cannot paint.** It exists for work you need to do once per pass before
  layout starts (e.g. polling a channel and mutating state) without accidentally
  drawing anything twice. Most apps never need it.
- **`on_exit`'s signature is feature-conditional.** With the `glow` feature active
  (default feature set includes `wgpu`, not `glow` — see
  [Rendering backends](rendering-backends-glow-wgpu.md)) it takes
  `Option<&glow::Context>` so you can free GL resources; without `glow` compiled in
  it takes no arguments at all. Don't copy-paste one shape into a project compiled
  with the other feature set — it won't match the trait and you'll get a confusing
  "method not found in this scope" rather than a helpful missing-arg error.
- **`clear_color`'s default is transparent**, not opaque — egui expects your own
  `CentralPanel`/`Frame` to paint the real background. Overriding it mostly matters
  if you're doing custom OpenGL/wgpu clearing outside egui's own paint path.

## Migrating `update` → `logic`/`ui`

This is the single most common compile break coming from pre-2026 tutorials, and
its exact history (confirmed from `CHANGELOG.md`) is:

- **0.34.0** (2026-03-26): *"we switch from having `Context` be the main entrypoint,
  and instead provide whole-app `Ui`. In `eframe` we've deprecated `App::update`
  [and] replaced it with `App::ui` (which provides a `&mut Ui` instead of a
  `&Context`)"* — PR [#7775](https://github.com/emilk/egui/pull/7775). From this
  release on, `ui` is a **required** trait method, so any `impl App` that only
  provides `update` fails to compile with "not all trait items implemented,
  missing: `ui`" regardless of whether a deprecated `update` shim still exists.
- **0.35.0** (2026-06-25): a general *"Remove everything that was marked
  `#[deprecated]`"* pass (PR [#8105](https://github.com/emilk/egui/pull/8105))
  deleted the leftover `update` trait item entirely. As of 0.35.0 there is no
  `update` symbol on `App` at all — not even a deprecated one.

Mechanical fix, old vs. new:

```rust
// OLD — compiles against pre-0.34 egui only:
impl eframe::App for MyApp {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.label("hi");
        });
    }
}
```

```rust
// NEW — 0.34+:
impl eframe::App for MyApp {
    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        // `ctx: &egui::Context` uses become `ui.ctx()` — or just use `ui`
        // directly, since `Ui: Deref<Target = Context>` for anything that's
        // actually a Context method (e.g. `ui.ctx().request_repaint()` and
        // `ui.request_repaint()` are both valid; prefer the shorter form).
        egui::CentralPanel::default().show(ui, |ui| {
            ui.label("hi");
        });
    }
}
```

Three-step checklist for a mechanical port:
1. Rename `fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame)` to
   `fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame)`.
2. Anywhere the old body called `some_panel.show(ctx, |ui| ...)`, change the
   receiver argument from `ctx` to `ui` (panels now take `&mut Ui` — see
   [Widgets, layout, and state](widgets-layout-and-state.md) for the full,
   separately-verified story on `Panel`/`CentralPanel`/`show`/`show_inside`).
3. Anywhere the old body used a bare `ctx` for something panel-unrelated (e.g.
   `ctx.request_repaint()`, `ctx.set_visuals(...)`), either call `ui.ctx()` first
   or call the method straight on `ui` — both work because `Ui` derefs to `Context`.

## `CreationContext` in depth

Passed once to your `AppCreator` closure, from `crates/eframe/src/epi.rs`:

```rust
pub struct CreationContext<'s> {
    pub egui_ctx: egui::Context,
    pub integration_info: IntegrationInfo,
    pub storage: Option<&'s dyn Storage>,

    // Only present when compiled with the "glow" feature:
    pub gl: Option<std::sync::Arc<glow::Context>>,
    pub get_proc_address: Option<std::sync::Arc<dyn Fn(&std::ffi::CStr) -> *const std::ffi::c_void + Send + Sync>>,

    // Only present when compiled with the "wgpu"/"wgpu_no_default_features" feature:
    pub wgpu_render_state: Option<egui_wgpu::RenderState>,
    // ...plus a native-only winit_window() accessor method.
}
```

This is the one place to do one-time setup — fonts, theme, restoring persisted
state — because it runs exactly once, before the first `ui` pass:

```rust
impl MyEguiApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        cc.egui_ctx.set_fonts(build_fonts()); // see custom-fonts-and-typography.md
        cc.egui_ctx.set_theme(egui::ThemePreference::Dark); // see theming-visuals-and-palettes.md

        if let Some(storage) = cc.storage {
            return eframe::get_value(storage, eframe::APP_KEY).unwrap_or_default();
        }
        Default::default()
    }
}
```

`cc.gl` (glow) and `cc.wgpu_render_state` (wgpu) are how you reach into the
underlying graphics API to set up resources (shaders, buffers, textures) for a
custom `egui::PaintCallback` — see
[Rendering backends: glow vs. wgpu](rendering-backends-glow-wgpu.md).

## `NativeOptions` and `ViewportBuilder`

Key `NativeOptions` fields (native/desktop only; `WebOptions` is the analogous,
smaller struct for the wasm target), from `crates/eframe/src/epi.rs`:

```rust
pub struct NativeOptions {
    pub viewport: egui::ViewportBuilder,     // window title, size, icon, decorations...
    pub renderer: Renderer,                  // Glow | Wgpu — gated on which feature(s) you enabled
    pub multisampling: u16,                  // MSAA sample count, 0 = off (default)
    pub depth_buffer: u8,
    pub stencil_buffer: u8,
    pub run_and_return: bool,                // true: fn main() can keep running after window close
    pub centered: bool,
    pub glow_options: egui_glow::GlowConfiguration,   // only with "glow"
    pub wgpu_options: egui_wgpu::WgpuConfiguration,   // only with "wgpu"/"wgpu_no_default_features"
    pub persist_window: bool,                // persist window pos/size (needs "persistence")
    pub persistence_path: Option<std::path::PathBuf>,
    pub dithering: bool,                     // true by default; reduces color-banding
    // ...event_loop_builder / window_builder platform hooks, android_app on Android.
}
```

`ViewportBuilder` is a separate, chainable builder (from `egui::viewport`) for the
things people usually reach for first:

```rust
let native_options = eframe::NativeOptions {
    viewport: egui::ViewportBuilder::default()
        .with_inner_size([1000.0, 700.0])
        .with_min_inner_size([400.0, 300.0])
        .with_title("My App")
        .with_icon(icon_data), // egui::IconData; falls back to a default egui icon if unset
    ..Default::default()
};
```

`Renderer` itself (from `crates/eframe/src/epi.rs`):

```rust
pub enum Renderer {
    #[cfg(feature = "glow")] Glow,
    #[cfg(feature = "wgpu_no_default_features")] Wgpu,
}
```

Its `Default` impl picks `Wgpu` whenever the `wgpu` feature is enabled (which it is
by default — see [Rendering backends](rendering-backends-glow-wgpu.md)), and fails
to compile outright (`compile_error!`) if you disable both `glow` and `wgpu`
features — there's no silent "no renderer" state.

## `run_native` and `run_native_ext`

```rust
pub fn run_native(
    app_name: &str,
    native_options: NativeOptions,
    app_creator: AppCreator<'_>,
) -> Result;

pub fn run_native_ext(
    app_name: &str,
    native_options: NativeOptions,
    egui_ctx: Option<egui::Context>, // Some(ctx): reuse a pre-existing Context instead of creating one
    app_creator: AppCreator<'_>,
) -> Result;
```

`app_name` is used both as the persistence-storage identifier and (on Wayland) as
the application id / window title fallback — see the App ID conventions link in
eframe's own doc comment (freedesktop.org's Desktop Entry Spec) if you're shipping
on Linux and care about `.desktop` file matching.

## Persistence

Persistence needs three things wired together: the `"persistence"` Cargo feature,
an `App::save` implementation, and reading `cc.storage` back in your constructor.
The feature gate matters — SKILL.md's checklist item ("persistence silently
no-ops") is real and easy to hit, because nothing *errors* if you forget the
feature; `save` just never gets called and `cc.storage` is always `None`.

```toml
# Cargo.toml
eframe = { version = "0.35", features = ["persistence"] }
serde = { version = "1", features = ["derive"] }
```

```rust
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct MyApp {
    name: String,
    count: i32,
}

impl MyApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        cc.storage
            .and_then(|storage| eframe::get_value(storage, eframe::APP_KEY))
            .unwrap_or_default()
    }
}

impl eframe::App for MyApp {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        egui::CentralPanel::default().show(ui, |ui| {
            ui.text_edit_singleline(&mut self.name);
        });
    }

    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        eframe::set_value(storage, eframe::APP_KEY, self);
    }
}
```

`eframe::get_value`/`set_value` (from `crates/eframe/src/epi.rs`) serialize through
[RON](https://github.com/ron-rs/ron) (Rusty Object Notation), gated on the `ron`
Cargo feature that `"persistence"` pulls in transitively. `eframe::APP_KEY` is just
`pub const APP_KEY: &str = "app"` — a conventional storage key, not a magic value;
use additional keys via `storage.set_string`/`get_string` directly (the underlying
`Storage` trait) if you want to persist more than one logical blob.

- **Web**: backed by `localStorage`.
- **Native**: backed by the filesystem, path from `eframe::storage_dir(app_name)` by
  default, overridable via `NativeOptions::persistence_path`.
- **When it actually fires**: on shutdown, and periodically at
  `App::auto_save_interval()` (default 30s) — not on every frame.

## Pitfalls

- **Missing `ui` is the #1 compile error** ported-in code hits — see
  [Migrating `update` → `logic`/`ui`](#migrating-update--logicui) above.
- **Calling a panel's old `.show(ctx, ...)` shape.** `Panel`/`CentralPanel` methods
  take `&mut Ui`, not `&Context`, in current egui — full detail and the
  `show`-vs-`show_inside` naming history is in
  [Widgets, layout, and state](widgets-layout-and-state.md).
- **Forgetting the bare `ui` in `App::ui` has no margin.** First-time eframe users
  reliably ask "why is my text touching the window edge" — the answer is always
  "you didn't wrap it in a panel."
- **`on_exit`'s arity depends on the `glow` feature** — code that compiles in a
  `wgpu`-only project will not compile if you flip on `glow` (and vice versa)
  without adjusting the signature.
- **Persistence needs the feature flag, not just the trait method.** Implementing
  `save` with the `"persistence"` feature off compiles fine and silently does
  nothing at runtime.
- **`AppCreator` returns a `Result`.** If your app's constructor can fail (parsing
  a bundled font, opening a database), return `Err(...)` from the closure instead
  of panicking — `run_native` surfaces it as an `eframe::Result` `Err` your `main`
  can report cleanly.
