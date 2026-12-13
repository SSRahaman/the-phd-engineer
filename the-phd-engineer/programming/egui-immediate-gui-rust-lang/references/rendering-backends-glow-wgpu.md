# Rendering backends: glow vs. wgpu — feature flags, `Renderer`, custom 3D via `PaintCallback`

Contents: [Verified against](#verified-against) ·
[Architecture: tessellation is backend-agnostic](#architecture-tessellation-is-backend-agnostic) ·
[Feature flags — the exact names](#feature-flags--the-exact-names) ·
[Choosing at runtime: `NativeOptions::renderer`](#choosing-at-runtime-nativeoptionsrenderer) ·
[Why wgpu is the default now](#why-wgpu-is-the-default-now) ·
[Web/WASM implications](#webwasm-implications) ·
[Embedding custom 3D/GPU content via `PaintCallback`](#embedding-custom-3dgpu-content-via-paintcallback) ·
[Pitfalls](#pitfalls)

## Verified against

Feature names checked directly against `crates/eframe/Cargo.toml` at the
`0.35.0` git tag (not a summary of it — the actual `[features]` table, quoted
below). `Renderer`/`NativeOptions`/`WebOptions` checked against
`crates/eframe/src/epi.rs`. `PaintCallback` checked against
`crates/epaint/src/shapes/paint_callback.rs`. `CallbackFn`/`CallbackTrait`
checked against `crates/egui_glow/src/painter.rs` and
`crates/egui-wgpu/src/renderer.rs` respectively.

## Architecture: tessellation is backend-agnostic

egui's rendering pipeline has a hard split, and understanding where the split
falls explains why swapping backends is a `Cargo.toml`/`NativeOptions` change and
not a rewrite:

1. **Layout and tessellation (backend-independent).** Every widget call in
   `App::ui` ultimately produces `epaint::Shape`s (rects, text, paths...). At the
   end of a pass, `egui::Context` tessellates the accumulated shapes into flat
   arrays of textured triangles (`epaint::Mesh` — vertex positions, UVs, colors,
   indices) plus texture deltas for the font/image atlas. None of this code knows
   or cares what will eventually rasterize it.
2. **Rasterization (backend-specific).** `egui_glow` and `egui-wgpu` each take
   those same tessellated meshes and texture deltas and turn them into actual
   pixels, one via OpenGL (through the `glow` crate's thin GL bindings), the other
   via `wgpu` (Vulkan/Metal/DX12/GL/WebGPU/WebGL, depending on platform and
   `wgpu`'s own backend selection).

This is why `NativeOptions::renderer` is a single enum flip rather than a
different app structure — your `App::ui` code, every widget, every layout call,
is identical either way. What changes is which crate eframe hands the
tessellated output to.

## Feature flags — the exact names

From `crates/eframe/Cargo.toml`'s `[features]` table, verbatim:

```toml
[features]
default = [
  "accesskit", "default_fonts", "wayland",
  "web_screen_reader", "wgpu", "winit/default", "x11",
]

glow = ["dep:egui_glow", "dep:glow", "dep:glutin-winit", "dep:glutin"]

# Pulls in a default set of wgpu backends (Vulkan/Metal/DX12/GL as appropriate).
wgpu = ["wgpu_no_default_features", "egui-wgpu/default"]

# Same as `wgpu`, but WITHOUT wgpu's own default backends — you enable the
# specific ones you want yourself, e.g.:
#   wgpu = { version = "*", features = ["dx12", "metal", "webgl"] }
wgpu_no_default_features = ["dep:wgpu", "dep:egui-wgpu", "dep:pollster"]
```

Practical Cargo.toml recipes:

```toml
# glow only — smallest, simplest, OpenGL everywhere:
eframe = { version = "0.35", default-features = false, features = ["glow", "default_fonts", "x11", "wayland"] }

# wgpu only (the eframe default renderer, but trimmed to just what you need):
eframe = { version = "0.35", default-features = false, features = ["wgpu", "default_fonts", "x11", "wayland"] }

# Both compiled in, pick at runtime via NativeOptions::renderer:
eframe = { version = "0.35", features = ["glow", "wgpu"] }
```

`renderer`'s field itself is feature-gated: it only exists on `NativeOptions`/
`WebOptions` `#[cfg(any(feature = "glow", feature = "wgpu_no_default_features"))]`
— and `Renderer::default()` hard **`compile_error!`s** if neither feature is
enabled. There's no silent "no renderer" state; you get a build failure, not a
runtime surprise, if you disable both.

## Choosing at runtime: `NativeOptions::renderer`

```rust
pub enum Renderer {
    #[cfg(feature = "glow")] Glow,
    #[cfg(feature = "wgpu_no_default_features")] Wgpu,
}
```

If both features are compiled in, pick explicitly:

```rust
let native_options = eframe::NativeOptions {
    renderer: eframe::Renderer::Glow,
    ..Default::default()
};
```

`Renderer` also implements `FromStr` (`"glow"`/`"wgpu"`, case-insensitive) and
`Display` — handy for a `--renderer glow` CLI flag without hand-rolling the
parsing. If you enable both features and don't set `renderer` explicitly,
`Renderer::default()` resolves to `Wgpu` — the doc comment on the impl literally
says *"It's weird that the user has enabled both glow and wgpu, but let's pick the
better of the two (wgpu)."*

## Why wgpu is the default now

Confirmed by two independent sources: the `wgpu` feature's own doc comment in
`Cargo.toml`, and the CHANGELOG's 0.34.0 entry. The doc comment states it plainly:

> "Switching from `wgpu (the default)` to `glow` can significantly reduce your
> binary size (including the `.wasm` of a web app). See
> [emilk/egui#5889](https://github.com/emilk/egui/issues/5889) for more details."

So: `wgpu` is default (has been since 0.34.0, per the CHANGELOG's "renderer
defaults to wgpu" framing this skill's snapshot table already notes), and the
project itself acknowledges the size trade-off runs the *other* direction from
what the default suggests — `glow` is the smaller-binary choice. Reasons wgpu
became the default anyway despite that trade-off: modern GPU API coverage
(Vulkan/Metal/DX12 instead of only desktop GL), a healthier long-term maintenance
story than hand-rolled OpenGL bindings, and a real WebGPU path for the web target
(see below) as browser WebGPU support matures. If binary size is your overriding
constraint (embedded-adjacent, a CLI tool with an optional tiny GUI, extremely
fast cold-start requirements), explicitly switch to `glow`:

```toml
eframe = { version = "0.35", default-features = false, features = ["glow", "default_fonts", "x11", "wayland", "accesskit"] }
```

## Web/WASM implications

`WebOptions` mirrors `NativeOptions` for the wasm32 target, with web-specific
knobs: `webgl_context_option` (`WebGl1`/`WebGl2`/`BestFirst`/`CompatibilityFirst`,
`glow`-only) and `max_fps` (throttle below vsync to save battery/CPU on a page
that doesn't need 60fps). The `wgpu` feature's doc comment is explicit about web
behavior too: *"By default, eframe will prefer WebGPU over WebGL, but you can
configure this at run-time with `WebOptions::wgpu_options`."* Practically:

- **`wgpu` on web** tries WebGPU first (where the browser supports it), falling
  back toward WebGL-backed `wgpu` where it doesn't — configurable, not hard-coded,
  via `WebOptions::wgpu_options`.
- **`glow` on web** always goes through WebGL (1 or 2, per
  `webgl_context_option`) — the older, more universally-supported path, at the
  cost of the newer API's headroom.
- **`.wasm` size** follows the same direction as native binary size: `glow`
  produces a smaller `.wasm` payload, which matters more on web than on desktop
  because users download it on every visit (absent aggressive caching).

## Embedding custom 3D/GPU content via `PaintCallback`

Both backends support dropping raw 3D/custom GPU rendering into an egui region,
via `epaint::Shape::Callback` (from `crates/epaint/src/shapes/paint_callback.rs`):

```rust
pub struct PaintCallback {
    pub rect: Rect,                             // becomes PaintCallbackInfo::viewport
    pub callback: Arc<dyn std::any::Any + Send + Sync>, // backend-specific — see below
}
```

The doc comment is explicit that the concrete callback type is
backend-dependent, and a mismatch is silently dropped rather than a compile
error: *"The concrete value of `callback` depends on the rendering backend used
[...] If the type cannot be downcast to the type expected by the current backend
the callback will not be drawn."* — meaning a glow-shaped callback registered
under a wgpu-configured app paints nothing, with no panic, no log by default.
Build and test against whichever single backend you've actually shipped.

**glow** — a plain closure wrapped in `egui_glow::CallbackFn`, from
`crates/egui_glow/src/painter.rs`:

```rust
impl CallbackFn {
    pub fn new<F>(callback: F) -> Self
    where
        F: Fn(egui::PaintCallbackInfo, &egui_glow::Painter) + Sync + Send + 'static;
}
```

```rust
ui.painter().add(egui::PaintCallback {
    rect,
    callback: std::sync::Arc::new(egui_glow::CallbackFn::new(move |_info, painter| {
        // painter.gl() -> &glow::Context: issue raw GL draw calls here.
    })),
});
```

**wgpu** — a three-phase `CallbackTrait` (not a single closure), from
`crates/egui-wgpu/src/renderer.rs`, because wgpu's command-buffer model needs a
prepare/paint split:

```rust
pub trait CallbackTrait: Send + Sync {
    /// Runs before egui's main render pass. Record setup commands, return any
    /// extra `wgpu::CommandBuffer`s that should run before painting.
    fn prepare(&self, device: &wgpu::Device, queue: &wgpu::Queue,
               screen: &egui_wgpu::ScreenDescriptor, encoder: &mut wgpu::CommandEncoder,
               resources: &mut egui_wgpu::CallbackResources) -> Vec<wgpu::CommandBuffer> { Vec::new() }

    /// Runs after ALL callbacks' `prepare` are done.
    fn finish_prepare(&self, /* ... */) -> Vec<wgpu::CommandBuffer> { Vec::new() }

    /// Runs during egui's main render pass — issue draw calls into the SAME
    /// wgpu::RenderPass egui itself uses.
    fn paint(&self, info: egui::PaintCallbackInfo,
             render_pass: &mut wgpu::RenderPass<'static>,
             resources: &egui_wgpu::CallbackResources);
}
```

```rust
let callback = egui_wgpu::Callback::new_paint_callback(rect, MyCustomTriangle { /* ... */ });
ui.painter().add(callback);
```

Persistent GPU resources (pipelines, buffers, textures your callback reuses
across frames) live in `egui_wgpu::CallbackResources`, a type-map you seed once —
typically by inserting into `CreationContext::wgpu_render_state` at app startup —
and both read and mutate from `prepare`/`paint` each frame, rather than
recreating GPU objects every call. **For a complete worked example**, the egui
project ships one: `crates/egui_demo_app/src/apps/custom3d_wgpu.rs` in the
`emilk/egui` repo (linked directly from `CallbackTrait`'s own doc comment) — read
that alongside this section rather than reconstructing the pattern from
scratch, since it covers pipeline/buffer setup this reference intentionally
doesn't duplicate.

## Pitfalls

- **Enabling both `glow` and `wgpu` "just in case."** Legal, but doubles your
  dependency tree and binary size for a choice a single-target desktop app
  virtually never needs at runtime — pick one via `default-features = false` +
  an explicit feature list unless you specifically ship a `--renderer` flag.
- **A `PaintCallback` built for the wrong backend paints nothing, silently.**
  There's no compile-time or default-runtime check tying your callback's
  concrete type to the backend actually configured — see the doc-comment quote
  above. If custom 3D content renders as a blank rect, check the backend first.
- **Assuming wgpu is smaller.** It's the *opposite* of glow's size trade-off —
  wgpu is the default for capability/maintenance reasons, not footprint. If
  you're optimizing binary/`.wasm` size, `glow` is the lever to pull (tracked
  upstream in [emilk/egui#5889](https://github.com/emilk/egui/issues/5889)).
- **Recreating wgpu pipelines/buffers inside `paint` every frame** instead of
  caching them in `CallbackResources` via `prepare` — works, but defeats the
  point of a persistent-GPU-resource callback and will show up immediately in a
  profiler (see
  [Multi-pass layout and performance](multipass-layout-and-performance.md)).
- **Assuming WebGPU is guaranteed on web.** `wgpu` prefers WebGPU but falls back
  where the browser lacks support; if you need deterministic behavior across a
  fleet of browsers, pin the fallback explicitly via `WebOptions::wgpu_options`
  rather than assuming.
